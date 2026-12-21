// Сервер сигналинга: помогает участникам найти друг друга.
// В резервных комнатах сервер пересылает зашифрованные аудиокадры.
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
  const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error('status ' + r.status);
  const j = await r.json();
  if (!Array.isArray(j) || !j.some(hasTurn)) throw new Error('пустой ответ');
  return j;
}
function hasTurn(server) {
  return !!server?.username && !!server.credential &&
    [server.urls].flat().some(url => /^turns?:/i.test(url));
}

// Optional coturn REST credentials. Only the time-limited password goes to the browser.
function iceResponse(res, servers = STUN, region = '') {
  const { BACKUP_TURN_URLS, BACKUP_TURN_SECRET } = process.env;
  const urls = (BACKUP_TURN_URLS || '').split(',').map(s => s.trim())
    .filter(url => /^turns?:[^\s]+$/i.test(url));
  const iceServers = [...servers];
  if (urls.length && BACKUP_TURN_SECRET) {
    const username = (Math.floor(Date.now() / 1000) + 3600) + ':' + crypto.randomUUID();
    const credential = crypto.createHmac('sha1', BACKUP_TURN_SECRET).update(username).digest('base64');
    iceServers.push({ urls, username, credential });
  }
  res.json({ iceServers, turn: iceServers.some(hasTurn), region });
}

app.get('/ice', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const domain = process.env.METERED_DOMAIN;
  const key = process.env.METERED_API_KEY;
  if (!domain || !key) return iceResponse(res);
  try {
    if (!iceCache.servers || Date.now() - iceCache.at > 10 * 60 * 1000) {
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
    iceResponse(res, iceCache.servers, iceCache.region);
  } catch (e) {
    console.warn('Не удалось получить TURN:', e.message);
    iceResponse(res);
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

    if (!m || typeof m !== 'object') return;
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
      const peers = [...room.peers.entries()].map(([pid, p]) => ({ id: pid, name: p.name, muted: !!p.muted, avatar: p.avatar, adpcm: p.adpcm }));
      const free = [0,1,2].filter(slot => !peers.some(p => p.avatar === slot));
      const avatar = free.includes(m.avatar) ? m.avatar : free[0];
      const adpcm = m.adpcm === true;
      room.peers.set(id, { ws, name, clientId, avatar, adpcm, muted: false });
      const hostChanged = wasHost || room.peers.size === 1 || !room.hostId;
      if (hostChanged) room.hostId = id;

      send(ws, { type: 'joined', id, peers, avatar, hostId: room.hostId });
      broadcast(room, { type: 'peer-joined', id, name, avatar, adpcm }, id);
      if (hostChanged && room.peers.size > 1) broadcast(room, { type: 'host', id: room.hostId }, id);

    } else if (m.type === 'chat') {
      const room = rooms.get(ws.roomId);
      if (!room || room.peers.get(ws.peerId)?.ws !== ws) return;
      if (typeof m.body !== 'string' || m.body.length > 6400 ||
          typeof m.token !== 'string' || !/^[a-z0-9-]{8,40}$/.test(m.token) ||
          !Number.isInteger(m.total) || m.total < 1 || m.total > 72 ||
          !Number.isInteger(m.index) || m.index < 0 || m.index >= m.total) return;
      if (!ws.chatStart || Date.now() - ws.chatStart >= 1000) { ws.chatStart = Date.now(); ws.chunks = 0; }
      if (++ws.chunks > 40) return;
      for (const { ws: dest } of room.peers.values()) {
        if (dest !== ws && dest.bufferedAmount < 48000) send(dest, {
          type: 'chat', from: ws.peerId, token: m.token, index: m.index, total: m.total, body: m.body
        });
      }
    } else if (m.type === 'voice') {
      const room = rooms.get(ws.roomId);
      if (!room || !ws.roomId.startsWith('voice-') || room.peers.get(ws.peerId)?.ws !== ws) return;
      if (!Number.isSafeInteger(m.seq) || m.seq < 1 || typeof m.iv !== 'string' || m.iv.length !== 16 ||
          typeof m.body !== 'string' || ![1728, 456].includes(m.body.length)) return;
      const now = Date.now();
      if (!ws.windowStart || now - ws.windowStart >= 1000) { ws.windowStart = now; ws.frames = 0; }
      if (++ws.frames > 40 || room.peers.get(ws.peerId).muted) return;
      ws.voiceAt = now;
      for (const { ws: dest } of room.peers.values()) {
        if (dest !== ws && dest.bufferedAmount < 12000) {
          send(dest, { type: 'voice', from: ws.peerId, seq: m.seq, iv: m.iv, body: m.body });
        }
      }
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
    // Hidden tabs can defer their local timers. Ask for an audio check if frames stop.
    const room = rooms.get(ws.roomId);
    if (room?.peers.size > 1 && ws.roomId.startsWith('voice-') &&
        !room.peers.get(ws.peerId)?.muted && Date.now() - (ws.voiceAt || 0) > 4000) {
      send(ws, { type: 'check-audio' });
    }
  }
}, 10000);

server.listen(PORT, () => console.log(`Линия запущена: http://localhost:${PORT}`));
