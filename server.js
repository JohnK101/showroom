const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 3000;
const page = path.join(__dirname, 'index.html');
const rooms = new Map();

const server = http.createServer((req, res) => {
  const pathname = req.url.split('?')[0];
  if (pathname !== '/' && pathname !== '/index.html') {
    res.writeHead(404, {'Content-Type':'text/plain'}); return res.end('Not found');
  }
  res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store'});
  fs.createReadStream(page).pipe(res);
});
const wss = new WebSocketServer({server, maxPayload:64 * 1024});

function getRoom(id) {
  let room = rooms.get(id);
  if (!room) {
    room = {url:'', playing:false, time:0, at:Date.now(), chat:[], users:new Set(), host:null, timer:null};
    rooms.set(id, room);
  }
  clearTimeout(room.timer);
  return room;
}
const position = room => room.time + (room.playing ? (Date.now() - room.at) / 1000 : 0);
const snapshot = room => ({url:room.url, playing:room.playing, time:position(room)});
const send = (ws, msg) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };
const broadcast = (room, msg, except=null) => room.users.forEach(ws => { if (ws !== except) send(ws, msg); });
function publishState(room, by) {
  broadcast(room, {type:'state', state:snapshot(room), serverAt:Date.now(), by});
}
function publishPeople(room) {
  broadcast(room, {type:'people', names:[...room.users].map(ws => ({name:ws.name, host:ws===room.host}))});
}
function publishChat(room, entry) {
  room.chat.push(entry);
  if (room.chat.length > 150) room.chat.shift();
  broadcast(room, {type:'chat', ...entry});
}

wss.on('connection', ws => {
  let room = null;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', raw => {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (!message || typeof message !== 'object') return;

    if (message.type === 'ping') {
      send(ws, {type:'pong', serverTime:Date.now(), clientTime:message.clientTime});
      return;
    }
    if (message.type === 'join') {
      if (room || !/^[a-z0-9]{6,32}$/.test(message.room)) return;
      room = getRoom(message.room);
      ws.name = String(message.name || 'Guest').trim().slice(0,24) || 'Guest';
      room.users.add(ws);
      if (!room.host) room.host = ws;
      send(ws, {type:'welcome', state:snapshot(room), serverAt:Date.now(), chat:room.chat, isHost:room.host===ws});
      publishPeople(room);
      return;
    }
    if (!room) return;

    if (message.type === 'signal') {
      // This app is designed for a private two-person room.
      const other = [...room.users].find(user => user !== ws);
      if (other && message.data && typeof message.data === 'object') send(other, {type:'signal', data:message.data});
      return;
    }
    if (message.type === 'chat') {
      const text = String(message.text || '').trim().slice(0,500);
      if (text) publishChat(room, {name:ws.name, text, at:Date.now()});
      return;
    }
    if (message.type === 'react') {
      const emoji = String(message.emoji || '').slice(0,4);
      if (emoji) broadcast(room, {type:'react', emoji});
      return;
    }
    if (message.type === 'countdown') {
      if (ws === room.host) broadcast(room, {type:'countdown'});
      return;
    }

    // Only the current host can change the shared movie state.
    if (ws !== room.host) {
      send(ws, {type:'notice', text:'Only the host controls the movie timeline.'});
      return;
    }
    if (message.type === 'load') {
      const url = String(message.url || '').slice(0,4000);
      if (!/^(https?:\/\/|local:)/i.test(url)) return;
      Object.assign(room, {url, playing:false, time:0, at:Date.now()});
      publishState(room, ws.name);
    } else if (['play','pause','seek'].includes(message.type)) {
      if (message.url !== room.url) return;
      const t = Number.isFinite(message.time) ? Math.max(0, Math.min(message.time, 24*60*60*30)) : position(room);
      if (message.type !== 'seek') room.playing = message.type === 'play';
      room.time = t;
      room.at = Date.now();
      publishState(room, ws.name);
    }
  });
  ws.on('close', () => {
    if (!room) return;
    room.users.delete(ws);
    if (room.host === ws) {
      room.host = room.users.values().next().value || null;
      broadcast(room, {type:'host', name:room.host?.name || null});
    }
    publishPeople(room);
    if (!room.users.size) {
      room.time = position(room);
      room.playing = false;
      const id = [...rooms].find(([, value]) => value === room)?.[0];
      room.timer = setTimeout(() => rooms.delete(id), 6 * 60 * 60 * 1000);
    }
  });
});

setInterval(() => {
  wss.clients.forEach(ws => {
    if (!ws.alive) return ws.terminate();
    ws.alive = false;
    ws.ping();
  });
}, 30000);

server.listen(PORT, () => console.log(`Movie Room listening on port ${PORT}`));
