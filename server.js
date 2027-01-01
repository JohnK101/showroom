const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 3000;
const page = path.join(__dirname, 'index.html');
const rooms = new Map();

const server = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  if (p !== '/' && p !== '/index.html') { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  fs.createReadStream(page).pipe(res);
});

const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });

function getRoom(id) {
  let r = rooms.get(id);
  if (!r) {
    r = { url: '', playing: false, time: 0, at: Date.now(), chat: [], users: new Set(), timer: null };
    rooms.set(id, r);
  }
  clearTimeout(r.timer);
  return r;
}
const position = r => r.time + (r.playing ? (Date.now() - r.at) / 1000 : 0);
const snapshot = r => ({ url: r.url, playing: r.playing, time: position(r) });
const send = (ws, msg) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));
const broadcast = (r, msg, except) => r.users.forEach(u => u !== except && send(u, msg));
const people = r => broadcast(r, { type: 'people', names: [...r.users].map(u => u.name) });
function say(r, entry) {
  r.chat.push(entry);
  if (r.chat.length > 100) r.chat.shift();
  broadcast(r, { type: 'chat', ...entry });
}

wss.on('connection', ws => {
  let room = null;
  ws.alive = true;
  ws.on('pong', () => (ws.alive = true));
  ws.on('error', () => {});
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'join') {
      if (room || !/^[a-z0-9]{6,32}$/.test(m.room)) return;
      room = getRoom(m.room);
      ws.name = String(m.name || 'Guest').slice(0, 24);
      room.users.add(ws);
      send(ws, { type: 'welcome', state: snapshot(room), chat: room.chat });
      people(room);
      return;
    }
    if (!room) return;
    const t = Number.isFinite(m.time) && m.time >= 0 ? m.time : position(room);
    if (m.type === 'load') {
      const url = String(m.url || '').slice(0, 4000);
      if (!/^(https?:\/\/|local:)/i.test(url)) return;
      Object.assign(room, { url, playing: false, time: 0, at: Date.now() });
      broadcast(room, { type: 'state', state: snapshot(room), by: ws.name });
    } else if (['play', 'pause', 'seek'].includes(m.type)) {
      if (m.url !== room.url) return; // ignore events from an old video
      if (m.type !== 'seek') room.playing = m.type === 'play';
      room.time = t;
      room.at = Date.now();
      broadcast(room, { type: 'state', state: snapshot(room), by: ws.name }, ws);
    } else if (m.type === 'chat') {
      const text = String(m.text || '').trim().slice(0, 500);
      if (text) say(room, { name: ws.name, text });
    } else if (m.type === 'react') {
      broadcast(room, { type: 'react', emoji: String(m.emoji || '').slice(0, 4) });
    } else if (m.type === 'countdown') {
      broadcast(room, { type: 'countdown' });
    } else if (m.type === 'ping') {
      send(ws, { type: 'pong' });
    }
  });
  ws.on('close', () => {
    if (!room) return;
    room.users.delete(ws);
    people(room);
    if (!room.users.size) {
      // if everyone leaves, freeze the movie where it was
      room.time = position(room);
      room.playing = false;
      const id = [...rooms].find(([, r]) => r === room)?.[0];
      room.timer = setTimeout(() => rooms.delete(id), 6 * 60 * 60 * 1000);
    }
  });
});

setInterval(() => wss.clients.forEach(ws => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false;
  ws.ping();
}), 30000);

server.listen(PORT, () => console.log(`Movie room running on http://localhost:${PORT}`));
