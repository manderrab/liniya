// Сервер сигналинга: помогает участникам найти друг друга.
// Сам звук идёт напрямую между браузерами (WebRTC), через сервер он не проходит.
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const MAX_PEOPLE = 3;
const PORT = process.env.PORT || 3000;
const STUN = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/r/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// Список серверов для соединения. Если заданы METERED_DOMAIN и METERED_API_KEY,
// добавляется TURN-сервер: он нужен тем, у кого прямое соединение невозможно (например, мобильный интернет).
let iceCache = { at: 0, servers: null, region: '' };
async function fetchTurn(domain, key, region) {
  const url = `https://${domain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(key)}` + (region ? `&region=${encodeURIComponent(region)}` : '');
  const r = await fetch(url);
  if (!r.ok) throw new Error('status ' + r.status);
  const j = await r.json();
  if (!Array.isArray(j) || !j.length) throw new Error('пустой ответ');
  return j;
}
app.get('/ice', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const domain = process.env.METERED_DOMAIN;
  const key = process.env.METERED_API_KEY;
  if (!domain || !key) return res.json({ iceServers: STUN, turn: false });
  try {
    if (!iceCache.servers || Date.now() - iceCache.at > 10 * 60 * 1000) {
      // Все участники должны использовать ОДИН И ТОТ ЖЕ TURN-сервер, иначе звук между ними не пройдёт.
      // Поэтому вместо «ближайшего к каждому» (global) просим фиксированный регион (по умолчанию standard).
      const env = process.env.METERED_REGION;
      const wanted = env === 'default' ? '' : (env || 'standard');
      let servers, used = wanted || 'default';
      try {
        servers = await fetchTurn(domain, key, wanted);
      } catch (e) {
        if (!wanted) throw e;
        console.warn(`Регион ${wanted} не подошёл (${e.message}), беру настройки по умолчанию`);
        servers = await fetchTurn(domain, key, '');
        used = 'default';
      }
      iceCache = { at: Date.now(), servers, region: used };
    }
    res.json({ iceServers: iceCache.servers, turn: true, region: iceCache.region });
  } catch (e) {
    console.warn('Не удалось получить TURN:', e.message);
    res.json({ iceServers: STUN, turn: false });
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// roomId -> { peers: Map(peerId -> { ws, name, clientId }), hostId, banned: Set(clientId) }
const rooms = new Map();

const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
const broadcast = (room, obj, exceptId) => {
  for (const [pid, p] of room.peers) if (pid !== exceptId) send(p.ws, obj);
};

// Убрать участника из комнаты (выход, обрыв, исключение). Если уходил хозяин, хозяином становится следующий.
function detach(roomId, peerId) {
  const room = rooms.get(roomId);
  if (!room) return;
  const p = room.peers.get(peerId);
  if (!p) return;
  room.peers.delete(peerId);
  p.ws.roomId = null;
  broadcast(room, { type: 'peer-left', id: peerId });
  if (room.peers.size === 0) { rooms.delete(roomId); return; }
  if (room.hostId === peerId) {
    room.hostId = room.peers.keys().next().value;
    broadcast(room, { type: 'host', id: room.hostId });
  }
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }

    if (m.type === 'join') {
      if (ws.roomId) return;
      const roomId = String(m.room || '');
      if (!/^[a-z0-9-]{3,40}$/.test(roomId)) return send(ws, { type: 'error', reason: 'bad-room' });
      const name = String(m.name || 'Гость').trim().slice(0, 24) || 'Гость';
      const clientId = /^[a-z0-9-]{8,64}$/.test(String(m.clientId || ''))
        ? m.clientId : crypto.randomBytes(12).toString('hex');

      let room = rooms.get(roomId);
      if (room && room.banned.has(clientId)) return send(ws, { type: 'banned' });

      // Тот же человек вошёл снова (обновил страницу, сменил сеть): старое «призрачное» соединение убираем сразу.
      let wasHost = false;
      if (room) {
        for (const [pid, p] of room.peers) {
          if (p.clientId === clientId) {
            wasHost = room.hostId === pid;
            const oldWs = p.ws;
            detach(roomId, pid);
            oldWs.terminate();
            break;
          }
        }
        room = rooms.get(roomId); // комната могла исчезнуть, если он был один
      }
      if (!room) { room = { peers: new Map(), hostId: null, banned: new Set() }; rooms.set(roomId, room); }
      if (room.peers.size >= MAX_PEOPLE) return send(ws, { type: 'full' });

      const id = crypto.randomBytes(6).toString('hex');
      ws.peerId = id;
      ws.roomId = roomId;
      const peers = [...room.peers.entries()].map(([pid, p]) => ({ id: pid, name: p.name, muted: !!p.muted }));
      room.peers.set(id, { ws, name, clientId, muted: false });
      const hostChanged = wasHost || room.peers.size === 1 || !room.hostId;
      if (hostChanged) room.hostId = id;

      send(ws, { type: 'joined', id, peers, hostId: room.hostId });
      broadcast(room, { type: 'peer-joined', id, name }, id);
      if (hostChanged && room.peers.size > 1) broadcast(room, { type: 'host', id: room.hostId }, id);

    } else if (m.type === 'signal') {
      const room = rooms.get(ws.roomId);
      const target = room && room.peers.get(m.to);
      if (target) send(target.ws, { type: 'signal', from: ws.peerId, data: m.data });

    } else if (m.type === 'mute') {
      const room = rooms.get(ws.roomId);
      const me = room && room.peers.get(ws.peerId);
      if (!me) return;
      me.muted = !!m.muted;
      broadcast(room, { type: 'mute', id: ws.peerId, muted: me.muted }, ws.peerId);

    } else if (m.type === 'kick') {
      const roomId = ws.roomId;
      const room = rooms.get(roomId);
      if (!room || room.hostId !== ws.peerId) return;      // убирать может только хозяин
      const target = room.peers.get(m.id);
      if (!target || m.id === ws.peerId) return;
      room.banned.add(target.clientId);                    // вернуться в эту комнату он не сможет
      send(target.ws, { type: 'kicked' });
      detach(roomId, m.id);
      setTimeout(() => target.ws.close(), 300);
    }
  });

  ws.on('close', () => { if (ws.roomId) detach(ws.roomId, ws.peerId); });
});

// Проверка живых соединений: оборванные (например, после смены сети) убираются за 10-20 секунд
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 10000);

server.listen(PORT, () => console.log(`Линия запущена: http://localhost:${PORT}`));
