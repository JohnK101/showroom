'use strict';
// Showroom server: static files, room state, chat, reactions and WebRTC signalling.
// Room state lives in memory only. A restart closes every room.

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');
const extras = require('./lib/extras');
const { createActions } = require('./lib/actions');

const env = process.env;
const number = (value, fallback) => (Number.isFinite(Number(value)) && value !== undefined && value !== '' ? Number(value) : fallback);

const CONFIG = {
  port: number(env.PORT, 3000),
  maxPeople: number(env.MAX_PARTICIPANTS, 10),
  maxRooms: number(env.MAX_ROOMS, 500),
  emptyRoomTtl: number(env.EMPTY_ROOM_TTL_MS, 6 * 60 * 60 * 1000),
  hostGrace: number(env.HOST_GRACE_MS, 30 * 1000),
  heartbeat: number(env.HEARTBEAT_MS, 15 * 1000),
};

const REACTIONS = ['❤️', '😂', '😮', '🥺', '👏', '🍿'];
const ROOM_ID = /^[a-z0-9]{6,32}$/;
const KEY = /^[a-zA-Z0-9_-]{8,64}$/;
const MAX_MEDIA_SECONDS = 24 * 60 * 60 * 30;

/* ---------- ICE (STUN/TURN) ---------- */

const list = value => String(value || '').split(',').map(s => s.trim()).filter(Boolean);

function iceServers() {
  const stun = list(env.STUN_URLS === undefined ? 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302' : env.STUN_URLS);
  const servers = stun.length ? [{ urls: stun }] : [];
  const turn = list(env.TURN_URLS);
  if (!turn.length) return servers;
  if (env.TURN_SECRET) {
    // Short-lived credentials (coturn "use-auth-secret").
    const username = `${Math.floor(Date.now() / 1000) + number(env.TURN_TTL_SECONDS, 12 * 60 * 60)}:showroom`;
    const credential = crypto.createHmac('sha1', env.TURN_SECRET).update(username).digest('base64');
    servers.push({ urls: turn, username, credential });
  } else if (env.TURN_USERNAME && env.TURN_CREDENTIAL) {
    servers.push({ urls: turn, username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL });
  }
  return servers;
}

/* ---------- Static files ---------- */

const PUBLIC = path.join(__dirname, 'public');
const FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/showroom-sync.zip', ['showroom-sync.zip', 'application/zip']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/js/app.js', ['js/app.js', 'text/javascript; charset=utf-8']],
  ['/js/player.js', ['js/player.js', 'text/javascript; charset=utf-8']],
  ['/js/call.js', ['js/call.js', 'text/javascript; charset=utf-8']],
  ['/js/bubbles.js', ['js/bubbles.js', 'text/javascript; charset=utf-8']],
  ['/js/icons.js', ['js/icons.js', 'text/javascript; charset=utf-8']],
  ['/js/library.js', ['js/library.js', 'text/javascript; charset=utf-8']],
  ['/js/settings.js', ['js/settings.js', 'text/javascript; charset=utf-8']],
  ['/js/text.js', ['js/text.js', 'text/javascript; charset=utf-8']],
  ['/font.woff2', ['font.woff2', 'font/woff2']],
  ['/display.woff2', ['display.woff2', 'font/woff2']],
  ['/js/nights.js', ['js/nights.js', 'text/javascript; charset=utf-8']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/icon-192.png', ['icon-192.png', 'image/png']],
  ['/icon-512.png', ['icon-512.png', 'image/png']],
  ['/apple-touch-icon.png', ['apple-touch-icon.png', 'image/png']],
]);

function handleRequest(req, res) {
  const [pathname, query = ''] = String(req.url).split('?');
  if (req.method === 'POST' && pathname === '/upload') return extras.upload(req, res, rooms, new URLSearchParams(query));
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  if (pathname.startsWith('/media/')) return extras.serveMedia(req, res, pathname);
  if (pathname === '/api/search') return extras.search(res, rooms, new URLSearchParams(query));
  const entry = FILES.get(pathname);
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, {
    'Content-Type': entry[1],
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    // YouTube refuses embeds with no referrer; send the origin only.
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(self), microphone=(self)',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(path.join(PUBLIC, entry[0])).on('error', () => res.destroy()).pipe(res);
}

const tls = env.SSL_KEY_FILE && env.SSL_CERT_FILE;
const server = tls
  ? https.createServer({ key: fs.readFileSync(env.SSL_KEY_FILE), cert: fs.readFileSync(env.SSL_CERT_FILE) }, handleRequest)
  : http.createServer(handleRequest);

/* ---------- Rooms ---------- */

const rooms = new Map();

function createRoom(id) {
  const room = {
    id,
    members: new Map(), // clientId -> socket
    syncKeys: new Map(), // clientId -> key that lets the browser extension act for them
    companions: new Set(), // extension sockets; not people
    ownerKey: null,     // lets the room's creator take the controls back
    hostId: null,
    media: { url: '', meta: null },
    playing: false,
    stalled: false,     // host is buffering: playing, but the clock is held
    time: 0,
    at: Date.now(),
    rev: 0,
    chat: [],
    chatSeq: 0,
    joinSeq: 0,
    emptyTimer: null,
    hostTimer: null,
    mediaId: 0,
    autostart: false,
    ...extras.defaults(),
  };
  rooms.set(id, room);
  return room;
}

const position = (room, now = Date.now()) =>
  room.time + (room.playing && !room.stalled ? Math.max(0, now - room.at) / 1000 : 0);

const snapshot = room => {
  const now = Date.now();
  return {
    url: room.media.url,
    meta: room.media.meta,
    mediaId: room.mediaId,
    autostart: room.autostart,
    playing: room.playing,
    stalled: room.stalled,
    time: position(room, now),
    at: now,
    rev: room.rev,
  };
};

const send = (ws, message) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };
const broadcast = (room, message, except) => {
  const data = JSON.stringify(message);
  for (const ws of room.members.values()) if (ws !== except && ws.readyState === WebSocket.OPEN) ws.send(data);
};

const people = room => [...room.members.values()].map(ws => ({
  id: ws.clientId,
  name: ws.name,
  host: ws.clientId === room.hostId,
  role: ws.owner || ws.clientId === room.hostId ? 'owner' : room.mods.has(ws.userKey) ? 'moderator' : 'member',
  session: ws.session,
  mic: ws.mic,
  cam: ws.cam,
  screen: ws.screen && ws.clientId === room.hostId,
}));
const publishPeople = room => broadcast(room, { type: 'people', people: people(room) });

function publishState(room, action, sender) {
  room.rev += 1;
  const message = { type: 'state', state: snapshot(room), action, by: sender?.clientId };
  broadcast(room, message);
  for (const ws of room.companions) send(ws, { ...message, own: ws === sender, isHost: ws.clientId === room.hostId });
}

function addChat(room, entry) {
  entry.id = ++room.chatSeq;
  entry.at = Date.now();
  room.chat.push(entry);
  if (room.chat.length > 150) room.chat.shift();
  broadcast(room, { type: 'chat', entry });
}
const notice = (room, text) => addChat(room, { system: true, text });

function setPaused(room) {
  room.time = position(room);
  room.at = Date.now();
  room.playing = false;
  room.stalled = false;
}

function setHost(room, id) {
  clearTimeout(room.hostTimer);
  room.hostTimer = null;
  room.hostId = id;
  for (const c of room.companions) send(c, { type: 'host', isHost: c.clientId === id });
  const ws = id && room.members.get(id);
  if (!ws) return;
  send(ws, { type: 'host', you: true });
  for (const other of room.members.values()) if (other !== ws) send(other, { type: 'host', you: false });
}

function scheduleHostHandover(room, delay) {
  clearTimeout(room.hostTimer);
  room.hostTimer = setTimeout(() => {
    room.hostTimer = null;
    if (room.members.has(room.hostId)) return;
    const next = room.members.keys().next().value;
    if (!next) return;
    setHost(room, next);
    notice(room, `${room.members.get(next).name} is now controlling playback`);
    publishPeople(room);
  }, delay);
}

function leaveRoom(ws, deliberate) {
  const room = ws.room;
  if (!room) return;
  ws.room = null;
  if (room.members.get(ws.clientId) !== ws) return; // already replaced by a reconnect
  room.members.delete(ws.clientId);
  if (deliberate) {
    room.syncKeys.delete(ws.clientId);
    for (const c of room.companions) if (c.clientId === ws.clientId) c.close(4001, 'left');
  }

  if (room.hostId === ws.clientId) {
    // Freeze the movie so nobody runs ahead of a host who has vanished.
    if (room.playing) { setPaused(room); publishState(room, 'host-left'); }
    if (deliberate) {
      room.hostId = null;
      scheduleHostHandover(room, 0);
    } else if (room.members.size) {
      scheduleHostHandover(room, CONFIG.hostGrace);
    }
  }

  if (room.members.size) {
    notice(room, `${ws.name} ${deliberate ? 'left the room' : 'disconnected'}`);
    publishPeople(room);
  } else {
    setPaused(room);
    clearTimeout(room.hostTimer);
    room.hostTimer = null;
    expireRoom(room);
  }
}

// Saved rooms stay; temporary ones and their uploads go after a while.
function expireRoom(room) {
  clearTimeout(room.emptyTimer);
  if (room.saved) return;
  room.emptyTimer = setTimeout(() => {
    for (const c of room.companions) c.close(4001, 'closed');
    rooms.delete(room.id);
    extras.removeUploads(room.id);
  }, CONFIG.emptyRoomTtl);
  room.emptyTimer.unref?.();
}

function join(ws, message) {
  if (ws.room) return;
  const roomId = String(message.room || '');
  const clientId = String(message.clientId || '');
  if (!ROOM_ID.test(roomId) || !KEY.test(clientId)) return send(ws, { type: 'error', code: 'bad-request', text: 'That room code is not valid.' });

  let room = rooms.get(roomId);
  if (!room) {
    // Typed codes must match an open room, so a typo does not create an empty one.
    if (message.mustExist) return send(ws, { type: 'error', code: 'no-room', text: 'No open room has that code. Check it, or create a new room.' });
    if (rooms.size >= CONFIG.maxRooms) return send(ws, { type: 'error', code: 'server-full', text: 'The server has no space for another room right now.' });
    room = createRoom(roomId);
  }

  const previous = room.members.get(clientId);
  if (!previous && room.members.size >= CONFIG.maxPeople) {
    return send(ws, { type: 'error', code: 'room-full', text: `This room is full (${CONFIG.maxPeople} people).` });
  }
  // One key per browser, never sent to others: moderators and bans follow it.
  const userKey = KEY.test(String(message.userKey || '')) ? String(message.userKey) : clientId;
  if (room.bans.has(userKey) && message.ownerKey !== room.ownerKey) {
    return send(ws, { type: 'error', code: 'banned', text: 'You have been banned from this room.' });
  }
  clearTimeout(room.emptyTimer);

  ws.userKey = userKey;
  ws.clientId = clientId;
  ws.name = String(message.name || '').replace(/\s+/g, ' ').trim().slice(0, 24) || 'Guest';
  ws.session = ++room.joinSeq;
  ws.mic = false;
  ws.cam = false;
  ws.screen = false;
  ws.room = room;
  if (previous) {
    previous.room = null;
    previous.close(4000, 'replaced');
  }
  room.members.set(clientId, ws);

  const ownerKey = KEY.test(String(message.ownerKey || '')) ? String(message.ownerKey) : null;
  let issuedKey = null;
  if (!room.ownerKey) {
    // First person into a new (or restarted) room owns it.
    room.ownerKey = ownerKey || crypto.randomBytes(18).toString('base64url');
    issuedKey = room.ownerKey;
    room.hostId = clientId;
    ws.owner = true;
  } else if (ownerKey === room.ownerKey) {
    issuedKey = room.ownerKey;
    ws.owner = true;
    if (room.hostId !== clientId) setHost(room, clientId);
  }
  if (!room.hostId || (!room.members.has(room.hostId) && !room.hostTimer)) {
    // Nobody is in charge: either reserve the seat for the old host or take it.
    if (room.hostId) scheduleHostHandover(room, CONFIG.hostGrace);
    else if (!room.hostId) room.hostId = clientId;
  }
  if (room.hostId === clientId) { clearTimeout(room.hostTimer); room.hostTimer = null; }

  if (!room.syncKeys.has(clientId)) room.syncKeys.set(clientId, crypto.randomBytes(18).toString('base64url'));
  send(ws, {
    type: 'welcome',
    syncKey: room.syncKeys.get(clientId),
    you: clientId,
    isHost: room.hostId === clientId,
    ownerKey: issuedKey,
    state: snapshot(room),
    chat: room.chat,
    people: people(room),
    iceServers: iceServers(),
    serverTime: Date.now(),
    maxPeople: CONFIG.maxPeople,
    room: extras.roomInfo(room),
    library: extras.library(room, ws),
    uploadLimit: extras.LIMITS.upload,
  });
  publishPeople(room);
  if (!previous && room.members.size > 1) notice(room, `${ws.name} joined`);
}

// The browser extension connects beside a person, using that person's key.
function companion(ws, message) {
  if (ws.room) return;
  const room = rooms.get(String(message.room || ''));
  const owner = room && [...room.syncKeys].find(([, key]) => key === message.key);
  if (!owner) {
    send(ws, { type: 'error', text: 'That sync key is not valid any more. Copy a new one from Showroom.' });
    return ws.close(4001, 'bad key');
  }
  ws.room = room;
  ws.clientId = owner[0];
  ws.companion = true;
  ws.name = room.members.get(ws.clientId)?.name || 'Host';
  room.companions.add(ws);
  send(ws, { type: 'welcome', state: snapshot(room), isHost: room.hostId === ws.clientId, serverTime: Date.now() });
}

function leaveCompanion(ws) {
  const room = ws.room;
  ws.room = null;
  room.companions.delete(ws);
  // If the host's synced tab vanishes mid-film, hold everyone where they are.
  if (ws.clientId === room.hostId && room.playing && room.media.url.startsWith('sync:')
      && ![...room.companions].some(c => c.clientId === ws.clientId)) {
    setPaused(room);
    publishState(room, 'pause');
  }
}

/* ---------- Playback commands (host only) ---------- */

function mediaMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const clean = {};
  if (Number.isFinite(meta.size) && meta.size > 0) clean.size = meta.size;
  if (Number.isFinite(meta.duration) && meta.duration > 0) clean.duration = meta.duration;
  if (typeof meta.title === 'string' && meta.title.trim()) clean.title = meta.title.trim().slice(0, 120);
  return Object.keys(clean).length ? clean : null;
}

function hostCommand(room, ws, message) {
  // The extension stays tied to the host; people follow the room's player permission.
  const allowed = ws.companion ? ws.clientId === room.hostId
    : message.type === 'tick' ? ws.clientId === room.hostId : extras.can(room, ws, 'player');
  if (!allowed) {
    send(ws, { type: 'denied', text: 'Only the host controls the movie.' });
    send(ws, { type: 'state', state: snapshot(room), action: 'reassert' });
    return;
  }

  if (message.type === 'load') {
    const url = String(message.url || '').slice(0, 4000);
    if (!/^(https?:\/\/|local:|sync:)./i.test(url)) return;
    actions.setMedia(room, url, mediaMeta(message.meta), { by: ws.name, sender: ws });
    notice(room, url.startsWith('local:') ? `${ws.name} chose a local file: ${url.slice(6)}`
      : url.startsWith('sync:') ? `${ws.name} synced a movie from another tab`
        : `${ws.name} changed the movie`);
    return;
  }

  // Commands for a movie that has since been replaced are ignored.
  if (message.url !== room.media.url || !room.media.url) return;
  if (!Number.isFinite(message.time)) return;
  const now = Date.now();
  const time = Math.max(0, Math.min(message.time, MAX_MEDIA_SECONDS));
  // The host says when it measured the position (in server time); trust it within 2s.
  const at = Number.isFinite(message.at) ? Math.max(now - 2000, Math.min(message.at, now)) : now;

  if (message.type === 'tick') {
    // Periodic report from the host's real player. Only tell the room if something changed.
    // A report measured before a newer command must not undo it.
    if (!room.playing || (message.rev !== undefined && message.rev < room.commandRev)) return;
    const stalled = message.stalled === true;
    const drift = Math.abs(position(room, at) - time);
    if (stalled === room.stalled && drift < 0.4) return;
    room.stalled = stalled;
    room.time = time;
    room.at = at;
    publishState(room, 'tick', ws);
    return;
  }

  if (message.type === 'play') room.playing = true;
  else if (message.type === 'pause') room.playing = false;
  room.stalled = false;
  room.time = time;
  room.at = at;
  room.autostart = false;
  publishState(room, message.type, ws);
  room.commandRev = room.rev;
}

/* ---------- WebSocket ---------- */

server.requestTimeout = 30 * 60 * 1000; // large uploads on slow connections

const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
wss.on('error', () => {});

// Simple token bucket so one client cannot flood a room.
function allow(ws, key, burst, perSecond) {
  const now = Date.now();
  const bucket = ws.buckets[key] || (ws.buckets[key] = { tokens: burst, at: now });
  bucket.tokens = Math.min(burst, bucket.tokens + ((now - bucket.at) / 1000) * perSecond);
  bucket.at = now;
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

wss.on('connection', ws => {
  ws.room = null;
  ws.alive = true;
  ws.buckets = {};
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('close', () => {
    if (ws.companion && ws.room) leaveCompanion(ws);
    else leaveRoom(ws, false);
  });

  ws.on('message', raw => {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (!message || typeof message !== 'object') return;
    ws.alive = true;

    if (message.type === 'ping') return send(ws, { type: 'pong', clientTime: message.clientTime, serverTime: Date.now() });
    if (message.type === 'join') return join(ws, message);
    if (message.type === 'companion') return companion(ws, message);

    const room = ws.room;
    if (!room) return;
    if (ws.companion) {
      if (['load', 'play', 'pause', 'seek', 'tick'].includes(message.type)) hostCommand(room, ws, message);
      return;
    }

    switch (message.type) {
      case 'leave':
        leaveRoom(ws, true);
        ws.close(1000);
        break;
      case 'signal': {
        const target = room.members.get(String(message.to));
        if (target && target !== ws && message.data && typeof message.data === 'object') {
          send(target, { type: 'signal', from: ws.clientId, data: message.data });
        }
        break;
      }
      case 'media': {
        const allowed = extras.can(room, ws, 'webcam');
        const mic = allowed && message.mic === true;
        const cam = allowed && message.cam === true;
        const screen = message.screen === true && ws.clientId === room.hostId;
        if (mic === ws.mic && cam === ws.cam && screen === ws.screen) break;
        ws.screen = screen;
        ws.mic = mic;
        ws.cam = cam;
        publishPeople(room);
        break;
      }
      case 'chat': {
        const text = String(message.text || '').trim().slice(0, 500);
        if (!text) break;
        if (!extras.can(room, ws, 'chat')) return send(ws, { type: 'denied', text: 'Chat is limited in this room.' });
        if (!allow(ws, 'chat', 8, 1)) return send(ws, { type: 'denied', text: 'You are sending messages too quickly.' });
        addChat(room, { from: ws.clientId, name: ws.name, text });
        break;
      }
      case 'react':
        if (REACTIONS.includes(message.emoji) && allow(ws, 'react', 6, 2)) {
          broadcast(room, { type: 'react', emoji: message.emoji, from: ws.clientId, name: ws.name });
        }
        break;
      case 'countdown':
        if (ws.clientId === room.hostId && allow(ws, 'countdown', 1, 0.2)) broadcast(room, { type: 'countdown' });
        break;
      case 'load':
      case 'play':
      case 'pause':
      case 'seek':
      case 'tick':
        hostCommand(room, ws, message);
        break;
      default:
        actions.handle(room, ws, message);
    }
  });
});

const actions = createActions({
  rooms, send, broadcast, publishState, publishPeople, addChat, notice, leaveRoom, mediaMeta, allow, expireRoom,
});


const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, CONFIG.heartbeat);
heartbeat.unref();

function shutdown() {
  clearInterval(heartbeat);
  extras.writeStore(rooms);
  for (const ws of wss.clients) ws.close(1012, 'restarting');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

if (require.main === module) {
  extras.restore(createRoom);
  server.listen(CONFIG.port, () => {
    console.log(`Showroom listening on ${tls ? 'https' : 'http'}://localhost:${server.address().port}`);
    if (!list(env.TURN_URLS).length) console.log('No TURN server configured: camera and mic may fail on some networks.');
  });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { server, wss, rooms, CONFIG };
