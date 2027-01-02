// Holds the connection to the Showroom server and passes room state to the movie frame.
const MIN_MOVIE_SECONDS = 60;
let link = null;    // { key: {s,r,k}, tabId }
let socket = null;
let room = null;    // { state, offset, isHost, own, action, apply }
let status = 'Not connected';
let frames = new Map(); // port -> last status
let active = null;
let announce = false;
let stalledSince = 0;
let lastTick = 0;
let timer = null;

const send = m => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m)); };
const now = () => Date.now() + (room?.offset || 0);

function connect() {
  if (!link || socket) return;
  status = 'Connecting';
  const ws = new WebSocket(`${link.key.s.replace(/^http/, 'ws')}/`);
  socket = ws;
  let offset = 0;
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'ping', clientTime: Date.now() }));
    ws.send(JSON.stringify({ type: 'companion', room: link.key.r, key: link.key.k }));
  };
  ws.onmessage = event => {
    if (ws !== socket) return;
    const m = JSON.parse(event.data);
    if (m.type === 'pong') {
      offset = m.serverTime - (m.clientTime + Date.now()) / 2;
      if (room) room.offset = offset;
    } else if (m.type === 'welcome') {
      room = { state: m.state, isHost: m.isHost, offset, own: false, action: 'join', apply: true };
      status = 'Connected';
    } else if (m.type === 'state' && room) {
      Object.assign(room, { state: m.state, action: m.action, own: m.own, isHost: m.isHost });
    } else if (m.type === 'host' && room) {
      room.isHost = m.isHost;
    } else if (m.type === 'error') {
      status = m.text;
      stop(m.text);
    }
    push();
  };
  ws.onclose = event => {
    if (ws !== socket) return;
    socket = null;
    room = null;
    if (event.code === 4001) return stop('You left the room. Copy a new sync key to reconnect.');
    status = 'Cannot reach Showroom. Retrying';
    setTimeout(connect, 2000);
  };
}

function push() {
  if (!room) return;
  // The host's player is only told to follow the film this tab itself announced.
  const apply = !room.isHost || room.state.url === link?.mine;
  for (const port of frames.keys()) port.postMessage({ type: 'room', chosen: port === active, room: { ...room, apply } });
}

function choose() {
  let best = null;
  for (const [port, f] of frames) {
    const score = f ? (f.duration >= MIN_MOVIE_SECONDS ? 1e12 : 0) + f.duration * 1e6 + f.area : -1;
    if (f && (!best || score > best.score)) best = { port, score, f };
  }
  active = best && best.f.duration >= MIN_MOVIE_SECONDS ? best.port : null;
}

// The host's tab tells the room what is playing and where it is up to.
function lead(f) {
  if (!room?.isHost) return;
  const s = room.state;
  const changedFilm = s.url === link.mine && Math.abs((s.meta?.duration || 0) - f.duration) > 3;
  if (announce || changedFilm) {
    announce = false;
    const mine = `sync:${crypto.randomUUID()}`;
    link.mine = mine;
    chrome.storage.session.set({ link });
    const title = [...frames.values()].find(x => x?.title)?.title || '';
    send({ type: 'load', url: mine, meta: { duration: f.duration, title } });
    send({ type: f.paused ? 'pause' : 'play', url: mine, time: f.time, at: now() });
    return;
  }
  if (f.restoring || s.url !== link.mine || !s.playing || f.paused) { stalledSince = 0; return; }
  stalledSince = f.buffering ? stalledSince || Date.now() : 0;
  const stalled = stalledSince > 0 && Date.now() - stalledSince > 700;
  const expected = s.time + (s.stalled ? 0 : Math.max(0, now() - s.at) / 1000);
  if ((stalled !== s.stalled || (!f.buffering && Math.abs(f.time - expected) > 0.6)) && Date.now() - lastTick > 1200) {
    lastTick = Date.now();
    send({ type: 'tick', url: s.url, time: f.time, at: now(), stalled });
  }
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'frame' || port.sender?.tab?.id !== link?.tabId) { port.postMessage({ type: 'stop' }); return; }
  frames.set(port, null);
  port.onDisconnect.addListener(() => { frames.delete(port); if (active === port) active = null; });
  port.onMessage.addListener(m => {
    if (m.type === 'status') {
      frames.set(port, m);
      choose();
      if (port === active) lead(m);
    } else if (m.type === 'action' && port === active && room?.isHost && room.state.url === link.mine) {
      send({ type: m.action, url: room.state.url, time: m.time, at: now() });
    }
  });
});

const inject = () => link && chrome.scripting
  .executeScript({ target: { tabId: link.tabId, allFrames: true }, files: ['content.js'] })
  .catch(() => {});

function start() {
  clearInterval(timer);
  // Re-inject so frames that load later (a new episode, a new server) are found too.
  timer = setInterval(() => {
    inject();
    send({ type: 'ping', clientTime: Date.now() });
  }, 2000);
  inject();
  connect();
}

function stop(reason = 'Not connected') {
  clearInterval(timer);
  for (const port of frames.keys()) port.postMessage({ type: 'stop' });
  frames = new Map();
  active = null;
  link = null;
  room = null;
  const old = socket;
  socket = null;
  old?.close();
  status = reason;
  chrome.storage.session.remove('link');
}

function describe() {
  const f = active && frames.get(active);
  let detail = '';
  if (link && status === 'Connected') {
    if (!f) detail = 'No movie found yet. Press play on the page.';
    else if (f.blocked) detail = 'Click once inside the video so it can be controlled.';
    else if (room.isHost) detail = 'Your Showroom timeline now controls this movie.';
    else if (!room.state.url.startsWith('sync:')) detail = 'Waiting for the host to sync their movie.';
    else if (Math.abs((room.state.meta?.duration || 0) - f.duration) > 5) detail = 'Following the host, but your video is a different length.';
    else detail = 'Following the host.';
  }
  return { linked: !!link, status, detail };
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  if (m.type === 'start') {
    stop();
    link = { key: m.key, tabId: m.tabId };
    announce = true;
    chrome.storage.session.set({ link });
    start();
  }
  if (m.type === 'stop') stop();
  reply(describe());
});

chrome.tabs.onRemoved.addListener(id => { if (id === link?.tabId) stop('The movie tab was closed.'); });

// Restore after the browser suspends the worker.
chrome.storage.session.get('link').then(saved => { if (saved.link && !link) { link = saved.link; start(); } });
