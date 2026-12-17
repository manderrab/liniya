// Сервер сигналинга: помогает участникам найти друг друга.
// Сам звук идёт напрямую между браузерами (WebRTC), через сервер он не проходит.
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const MAX_PEOPLE = 3;
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/r/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const rooms = new Map(); // roomId -> Map(peerId -> { ws, name })

const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };

function leave(ws) {
  if (!ws.roomId) return;
  const room = rooms.get(ws.roomId);
  if (!room) return;
  room.delete(ws.peerId);
  for (const peer of room.values()) send(peer.ws, { type: 'peer-left', id: ws.peerId });
  if (room.size === 0) rooms.delete(ws.roomId);
  ws.roomId = null;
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

      let room = rooms.get(roomId);
      if (!room) { room = new Map(); rooms.set(roomId, room); }
      if (room.size >= MAX_PEOPLE) return send(ws, { type: 'full' });

      const id = crypto.randomBytes(6).toString('hex');
      ws.peerId = id;
      ws.roomId = roomId;
      const peers = [...room.entries()].map(([pid, p]) => ({ id: pid, name: p.name }));
      room.set(id, { ws, name });

      send(ws, { type: 'joined', id, peers });
      for (const [pid, p] of room.entries()) {
        if (pid !== id) send(p.ws, { type: 'peer-joined', id, name });
      }
    } else if (m.type === 'signal') {
      const room = rooms.get(ws.roomId);
      const target = room && room.get(m.to);
      if (target) send(target.ws, { type: 'signal', from: ws.peerId, data: m.data });
    }
  });

  ws.on('close', () => leave(ws));
});

// Проверка живых соединений (нужно для хостингов, которые обрывают тихие соединения)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`Линия запущена: http://localhost:${PORT}`));
