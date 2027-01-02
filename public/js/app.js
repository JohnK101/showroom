import { icon, paintIcons } from './icons.js';
import { parseSource, createVideoPlayer, createYouTubePlayer, createVimeoPlayer, createSoundCloudPlayer, createTwitchPlayer, createEmbed } from './player.js';
import { createLibrary } from './library.js';
import { createSettings } from './settings.js';
import { richText, el } from './text.js';
import { createCall } from './call.js';
import { createBubbles } from './bubbles.js';
import { recordNight, initNights } from './nights.js';

const $ = id => document.getElementById(id);
const store = (area) => ({
  get(key) { try { return window[area].getItem(key); } catch { return null; } },
  set(key, value) { try { window[area].setItem(key, value); } catch { /* private mode */ } },
});
const local = store('localStorage');
const session = store('sessionStorage');

const ROOM_ID = /^[a-z0-9]{6,32}$/;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alike characters
const randomId = length => Array.from(crypto.getRandomValues(new Uint8Array(length)), n => ALPHABET[n % ALPHABET.length]).join('');

// One identity per tab, kept across reloads, so a reconnect is recognised.
const clientId = session.get('showroom.client') || randomId(20);
session.set('showroom.client', clientId);

// Follows this browser, so moderator rights and bans survive a new tab.
const userKey = local.get('showroom.user') || randomId(24);
local.set('showroom.user', userKey);

const LEVELS = { member: 0, moderator: 1, owner: 2 };

const app = {
  room: { title: '', accent: 'amber', saved: false, perms: { chat: 'member', webcam: 'member', player: 'owner', playlist: 'member', colors: 'moderator' } },
  uploadLimit: 0,
  roomId: null,
  name: '',
  mustExist: false,
  joined: false,     // welcomed by the server on the current connection
  inRoom: false,     // the room screen is showing
  isHost: false,
  syncKey: '',
  people: [],
  shared: { url: '', meta: null, playing: false, stalled: false, time: 0, at: 0, rev: -1 },
  clockOffset: 0,    // server time minus local time
};

const myRank = () => (app.isHost ? 2 : LEVELS[app.people.find(p => p.id === clientId)?.role] || 0);
const can = what => myRank() >= LEVELS[app.room.perms[what]];
const canPlay = () => app.joined && can('player');

const serverNow = () => Date.now() + app.clockOffset;
const expected = () => {
  const s = app.shared;
  return s.time + (s.playing && !s.stalled ? Math.max(0, serverNow() - s.at) / 1000 : 0);
};

/* =====================================================================
   Connection
   ===================================================================== */
let socket = null;
let retryTimer = null;
let retries = 0;
let lastHeard = 0;
let bestRtt = Infinity;
let closedForGood = false;

const send = message => {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
};
const ping = () => send({ type: 'ping', clientTime: Date.now() });

function connect() {
  clearTimeout(retryTimer);
  closedForGood = false;
  setConnection(retries ? 'reconnecting' : 'connecting');
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/`);
  socket = ws;
  lastHeard = Date.now();

  ws.onopen = () => {
    if (ws !== socket) return;
    bestRtt = Infinity;
    ping();
    send({ type: 'join', room: app.roomId, clientId, name: app.name, mustExist: app.mustExist, userKey, ownerKey: local.get(`showroom.owner.${app.roomId}`) });
  };
  ws.onmessage = event => {
    if (ws !== socket) return;
    lastHeard = Date.now();
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    handlers[message.type]?.(message);
  };
  ws.onclose = event => {
    if (ws !== socket) return;
    socket = null;
    app.joined = false;
    if (closedForGood) return;
    if (event.code === 4000) { // same tab identity joined elsewhere
      closedForGood = true;
      setConnection('offline', 'Opened elsewhere');
      showNotice('This room was opened again in another window. Reload to use it here.');
    } else {
      setConnection(navigator.onLine ? 'reconnecting' : 'offline');
      retryTimer = setTimeout(connect, Math.min(8000, 500 * 2 ** retries++));
    }
    // Do not let this device run ahead while it cannot hear the room.
    app.shared = { ...app.shared, time: player?.ready ? player.time() : expected(), playing: false, stalled: false, rev: -1 };
    player?.ready && player.pause();
    render();
  };
}

function reconnectNow() {
  if (!app.inRoom || closedForGood) return;
  if (!socket) { retries = 0; connect(); }
  else ping();
}

setInterval(() => {
  if (!socket || !app.inRoom) return;
  ping();
  // A silent socket is dead even if the browser has not noticed yet.
  if (Date.now() - lastHeard > 13000) {
    const dead = socket;
    dead.onclose({ code: 1006 });
    dead.close();
  }
}, 4000);
addEventListener('online', reconnectNow);
addEventListener('offline', () => app.inRoom && setConnection('offline'));
document.addEventListener('visibilitychange', () => { if (!document.hidden) { reconnectNow(); requestWakeLock(); } });
addEventListener('pageshow', reconnectNow);

function setConnection(state, text) {
  const chip = $('connection');
  chip.dataset.state = state === 'online' ? 'online' : state === 'offline' ? 'offline' : 'connecting';
  $('connectionText').textContent = text || { online: 'Connected', connecting: 'Connecting', reconnecting: 'Reconnecting', offline: 'Offline' }[state];
  const down = state !== 'online';
  $('chatInput').placeholder = down ? 'Disconnected. Messages are paused' : 'Message';
  $('chatForm').querySelector('button').disabled = down;
  for (const button of $('reactions').children) button.disabled = down;
}

const handlers = {
  welcome(message) {
    app.joined = true;
    app.isHost = message.isHost;
    app.people = message.people;
    app.syncKey = message.syncKey;
    retries = 0;
    app.clockOffset = bestRtt === Infinity ? message.serverTime - Date.now() : app.clockOffset;
    if (message.ownerKey) local.set(`showroom.owner.${app.roomId}`, message.ownerKey);
    app.mustExist = false;
    app.uploadLimit = message.uploadLimit;
    enterRoom();
    applyRoom(message.room);
    library.update(message.library);
    setConnection('online');
    call.configure(message.you, message.iceServers);
    call.reset();
    call.sync(app.people);
    send({ type: 'media', ...call.state() });
    chat.replace(message.chat);
    app.shared.rev = -1;
    applyState(message.state);
    render();
  },
  pong(message) {
    const now = Date.now();
    const rtt = now - message.clientTime;
    // Keep the estimate from the quickest round trip; let it age so a new path can win.
    if (rtt <= bestRtt * 1.2 + 5) {
      bestRtt = Math.min(rtt, bestRtt);
      app.clockOffset = message.serverTime - (message.clientTime + now) / 2;
    } else bestRtt *= 1.05;
  },
  error(message) {
    closedForGood = true;
    clearTimeout(retryTimer);
    socket?.close();
    socket = null;
    showLobby({ error: message.text, keepRoom: message.code === 'room-full' });
  },
  people(message) {
    app.people = message.people;
    call.sync(app.people);
    render();
    library.render();
    settings.refresh();
    showScreen();
  },
  room(message) {
    applyRoom(message.room);
    settings.refresh();
    // A camera or mic that is no longer allowed is switched off here too.
    if (!can('webcam')) { if (call.state().mic) call.toggleMic(); if (call.state().cam) call.toggleCam(); }
    render();
    library.render();
  },
  library(message) { library.update(message.library); render(); },
  host(message) {
    if (message.you === app.isHost) return;
    app.isHost = message.you;
    if (!message.you) call.stopScreen();
    if (message.you) toast('You are now controlling playback');
    render();
    sync(true);
  },
  state(message) {
    applyState(message.state, message.action, message.by);
  },
  chat(message) { chat.add(message.entry); },
  react(message) { showReaction(message); },
  countdown() { countdown(); },
  denied(message) { toast(message.text); },
  signal(message) { call.receive(message.from, message.data); },
};

/* =====================================================================
   Playback
   ===================================================================== */
let player = null;
let loadedUrl = null;
let sourceKind = null;
let playerError = '';
let blocked = false;
let localFile = null;      // { url, name, size, forUrl }
let scrubbing = false;
let lastSeekAt = 0;
let ownCommandUntil = 0;   // the host's own echo should not seek the host's player
let stallSince = 0;
let lastTick = 0;
let loadedMedia = null;
let tickHoldUntil = 0;     // after someone else's command, do not report an old position

const savedVolume = Number(local.get('showroom.volume') ?? 1);
const sound = { volume: Number.isFinite(savedVolume) ? savedVolume : 1, muted: false };

// A stub is earned when a movie is actually playing and someone else is here.
function keepStub() {
  const withNames = app.people.filter(p => p.id !== clientId).map(p => p.name);
  if (!app.shared.playing || !withNames.length) return;
  recordNight({ room: app.roomId, title: app.shared.meta?.title, withNames });
}

function applyState(state, action, by) {
  if (state.rev < app.shared.rev) return;
  const previous = app.shared;
  app.shared = state;
  const changed = state.url !== loadedUrl || state.mediaId !== loadedMedia;
  if (changed) buildPlayer();
  // The host's player is the source of truth while it plays; only follow real commands.
  const ownEcho = app.isHost && !changed && Date.now() < ownCommandUntil && (!by || by === clientId);
  if (app.isHost && by && by !== clientId && action !== 'tick') tickHoldUntil = Date.now() + 1500;
  if (!ownEcho && !(app.isHost && action === 'tick')) {
    const jumped = action === 'seek' || previous.playing !== state.playing || action === 'reassert';
    sync(jumped);
  }
  keepStub();
  render();
}

function buildPlayer() {
  player?.destroy();
  player = null;
  $('player').textContent = '';
  playerError = '';
  blocked = false;
  stallSince = 0;
  loadedUrl = app.shared.url;
  loadedMedia = app.shared.mediaId;
  const source = parseSource(app.shared.url);
  sourceKind = source?.kind || null;
  $('stage').classList.toggle('audio', sourceKind === 'audio');
  if (!source) return;

  const events = {
    ready() {
      playerError = '';
      player?.setVolume(sound.volume, sound.muted);
      checkLocalCopy();
      sync(true);
      // Videos started from a playlist begin by themselves.
      if (app.isHost && app.shared.autostart && !app.shared.playing) command('play', 0);
      render();
    },
    ended() {
      if (app.isHost) send({ type: 'ended', mediaId: app.shared.mediaId });
    },
    change: () => render(),
    blocked() { blocked = true; render(); },
    external(playing) {
      // Play or pause that came from the device or the embedded player itself.
      if (!app.isHost) return sync(true);
      if (playing !== app.shared.playing) command(playing ? 'play' : 'pause', player.time(), { alreadyApplied: true });
    },
    jumped(time) {
      if (app.isHost && Math.abs(time - expected()) > 2) command('seek', time, { alreadyApplied: true });
    },
    error(text) { playerError = text; render(); },
  };

  if (source.kind === 'youtube') player = createYouTubePlayer($('player'), source, events);
  else if (source.kind === 'vimeo') player = createVimeoPlayer($('player'), source, events);
  else if (source.kind === 'soundcloud') player = createSoundCloudPlayer($('player'), source, events);
  else if (source.kind === 'twitch') player = createTwitchPlayer($('player'), source, events);
  else if (source.kind === 'video' || source.kind === 'hls' || source.kind === 'audio') {
    if (location.protocol === 'https:' && source.src.startsWith('http://')) playerError = 'This link is not secure (http), so the browser will not play it on an https page.';
    else player = createVideoPlayer($('player'), source, events);
  } else if (source.kind === 'sync') {
    // Played in another tab, driven by the extension; only the timeline lives here.
  } else if (source.kind === 'local') {
    if (localFile && (localFile.forUrl === app.shared.url)) player = createVideoPlayer($('player'), { kind: 'video', src: localFile.url }, events);
  } else {
    if (new URL(source.src).origin === location.origin) playerError = 'That address is Showroom itself, not a video.';
    else createEmbed($('player'), source);
  }
}

function checkLocalCopy() {
  const meta = app.shared.meta;
  if (sourceKind !== 'local' || app.isHost || !meta || !player) return;
  const lengthOff = meta.duration && Math.abs(player.duration() - meta.duration) > 2;
  const sizeOff = meta.size && localFile && meta.size !== localFile.size;
  if (lengthOff) toast('Your file is a different length from the host’s. Check you both have the same version.', 8000);
  else if (sizeOff) toast('Your file is not identical to the host’s, but the length matches.', 6000);
}

// Bring this device's player in line with the shared state.
function sync(force = false) {
  if (!player?.ready || !app.joined) return;
  const s = app.shared;
  let target = expected();
  const duration = player.duration();
  if (duration) target = Math.min(target, duration);
  const drift = target - player.time();

  if (!s.playing || (s.stalled && !app.isHost)) {
    blocked = false;
    player.setRate(1);
    if (!player.paused()) player.pause();
    if (force || Math.abs(drift) > 0.3) seekTo(target);
    return;
  }
  if (duration && target >= duration - 0.25) return;
  if (force && Math.abs(drift) > (player.canRate ? 0.15 : 0.5)) seekTo(target);
  if (player.paused() && !blocked) player.play();
}

function seekTo(time) {
  lastSeekAt = Date.now();
  player.seek(time);
}

// Gentle drift correction for guests; position reports from the host.
setInterval(() => {
  renderTimeline();
  if (!player?.ready || !app.joined) return;
  const s = app.shared;
  const now = Date.now();

  if (app.isHost) {
    if (!s.playing || player.paused() && !player.buffering()) { stallSince = 0; return; }
    const buffering = player.buffering();
    stallSince = buffering ? stallSince || now : 0;
    const stalled = stallSince > 0 && now - stallSince > 700;
    const actual = player.time();
    const changed = stalled !== s.stalled;
    const drifted = !buffering && Math.abs(actual - expected()) > 0.4;
    if (now > ownCommandUntil && now > tickHoldUntil && (changed || drifted) && now - lastTick > 800) {
      lastTick = now;
      send({ type: 'tick', url: s.url, time: actual, at: serverNow(), stalled, rev: s.rev });
    }
    return;
  }

  if (!s.playing || s.stalled) { sync(); return; }
  const duration = player.duration();
  if (duration && expected() >= duration - 0.25) return;
  if (player.paused()) { if (!blocked) { sync(true); } return; }
  if (player.buffering()) { player.setRate(1); return; } // wait; do not pile seeks onto a slow load

  const drift = expected() - player.time();
  const jumpAt = player.canRate ? 1.0 : 1.2;
  if (Math.abs(drift) > jumpAt) {
    player.setRate(1);
    // Allow time for the last seek to settle before trying another.
    if (now - lastSeekAt > 2500) seekTo(expected() + 0.15);
  } else if (player.canRate) {
    if (Math.abs(drift) > 0.08) player.setRate(1 + Math.max(-0.08, Math.min(0.08, drift * 0.12)));
    else if (Math.abs(drift) < 0.04) player.setRate(1);
  }
}, 250);

// A command from the host's controls: drive the local player, then tell the room.
function command(type, time, { alreadyApplied = false } = {}) {
  if (!canPlay() || !app.shared.url) return;
  const duration = player?.ready ? player.duration() : app.shared.meta?.duration || 0;
  const t = Math.max(0, duration ? Math.min(time, duration) : time);
  const playing = type === 'seek' ? app.shared.playing : type === 'play';
  app.shared = { ...app.shared, playing, stalled: false, time: t, at: serverNow() };
  ownCommandUntil = Date.now() + 900;
  stallSince = 0;
  if (player?.ready && !alreadyApplied) {
    // Called straight from the click, so the browser allows playback with sound.
    player.setRate(1);
    if (type === 'seek') seekTo(t);
    if (type === 'pause') { player.pause(); seekTo(t); }
    if (type === 'play') { blocked = false; if (Math.abs(player.time() - t) > 0.3) seekTo(t); player.play(); }
    if (type === 'seek' && playing && player.paused()) player.play();
  }
  send({ type, url: app.shared.url, time: t, at: app.shared.at });
  render();
}

const currentTime = () => (player?.ready ? player.time() : expected());

function togglePlay() {
  if (!canPlay()) return;
  if (app.shared.playing) return command('pause', currentTime());
  const duration = player?.ready ? player.duration() : app.shared.meta?.duration || 0;
  const t = currentTime();
  command('play', duration && t >= duration - 0.3 ? 0 : t);
}
const skip = seconds => command('seek', (scrubbing ? Number($('timeline').value) : currentTime()) + seconds);

/* =====================================================================
   Rendering
   ===================================================================== */
const timeline = $('timeline');

function format(seconds) {
  const t = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor(t / 60) % 60;
  const s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
const setIcon = (el, name) => { if (el.dataset.icon !== name) { el.dataset.icon = name; paintIcons(el.parentElement); } };
const fill = range => {
  const span = range.max - range.min;
  range.style.setProperty('--fill', `${span ? ((range.value - range.min) / span) * 100 : 0}%`);
};

function renderTimeline() {
  if (!app.inRoom) return;
  const duration = player?.ready ? player.duration() : app.shared.meta?.duration || 0;
  if (!duration) scrubbing = false;
  // Without a local player (file not chosen yet) the bar still shows the shared position.
  const time = scrubbing ? Number(timeline.value) : app.shared.url ? (app.isHost && player?.ready ? player.time() : expected()) : 0;
  const max = duration || 1000;
  if (Number(timeline.max) !== max) timeline.max = max;
  if (!scrubbing) timeline.value = duration ? Math.min(time, duration) : 0;
  fill(timeline);
  timeline.disabled = !canPlay() || !duration;
  setText($('timeNow'), sourceKind === 'embed' ? '--:--' : format(time));
  setText($('timeTotal'), duration ? format(duration) : player?.ready && sourceKind === 'hls' ? 'Live' : '--:--');
  timeline.setAttribute('aria-valuetext', `${format(time)} of ${format(duration)}`);
  renderStage();
}

function renderStage() {
  const s = app.shared;
  const source = s.url ? parseSource(s.url) : null;
  const needsFile = source?.kind === 'local' && !player;
  const synced = source?.kind === 'sync';
  const sharing = call.state().screen;
  const watching = !$('screenVideo').hidden;
  const showEmpty = !watching && (sharing || !source || needsFile || synced || !!playerError);
  $('emptyState').hidden = !showEmpty;
  if (showEmpty) {
    let title = 'Nothing playing yet';
    let text = can('player') ? 'Search above, paste a link or upload a video.' : 'The host is choosing the movie. You can add ideas to the playlist.';
    let action = can('player') ? 'Choose a movie' : '';
    if (needsFile) {
      title = 'Choose your copy of the movie';
      text = `This room is watching a local file: ${source.name}. It is not uploaded, so pick the same movie from this device.`;
      action = 'Choose file';
    } else if (playerError) {
      title = 'This video cannot play';
      text = playerError;
      action = can('player') ? 'Choose another' : '';
    } else if (sharing) {
      title = 'You are sharing your screen';
      text = synced ? 'Keep the movie tab open. This timeline controls it.' : 'Keep the movie tab open. Press play and pause there, or add the sync extension to use this timeline.';
      action = 'Sharing options';
    } else if (synced) {
      title = app.shared.meta?.title || 'Playing in another tab';
      text = app.isHost ? 'Watch in your movie tab. This timeline controls it. To show it to people without the extension, share that tab.'
        : 'Open the same movie and connect the sync extension, or ask the host to share their screen.';
      action = app.isHost ? 'Sharing options' : 'Get my sync key';
    }
    setText($('emptyTitle'), title);
    setText($('emptyText'), text);
    setText($('emptyPick'), action);
    $('emptyPick').hidden = !action;
    $('emptyPick').dataset.action = needsFile ? 'file' : 'source';
  }

  let loading = '';
  if (watching) loading = app.joined ? '' : 'Reconnecting';
  else if (app.inRoom && !app.joined) loading = 'Reconnecting';
  else if (player && !playerError && !player.ready) loading = 'Loading movie';
  else if (player?.ready && s.playing && s.stalled && !app.isHost) loading = 'Waiting for the host to buffer';
  else if (player?.ready && s.playing && !blocked && player.buffering()) loading = 'Buffering';
  $('loading').hidden = !loading;
  setText($('loadingText'), loading);

  $('tapBtn').hidden = !(watching ? $('screenVideo').paused : blocked && s.playing && player);
  setText($('tapText'), watching ? 'Tap to watch' : 'Tap to join playback');
  // Guests never drive the player directly.
  $('stage').classList.toggle('guarded', !app.isHost && !blocked && ['youtube', 'vimeo', 'soundcloud', 'twitch'].includes(sourceKind) && !playerError);
}

// Extensions only run in desktop Chromium browsers, so phones are never asked.
const canExtend = !!window.chrome && matchMedia('(pointer: fine)').matches;
const hasExtension = () => !!document.documentElement.dataset.showroomSync;

function renderExtension() {
  $('extPrompt').hidden = !(canExtend && app.isHost && !hasExtension() && !local.get('showroom.extLater'));
  $('extInstall').hidden = !canExtend || hasExtension();
  $('extReady').hidden = !hasExtension();
}
// The extension announces itself shortly after the page loads.
new MutationObserver(() => app.inRoom && renderExtension()).observe(document.documentElement, { attributeFilter: ['data-showroom-sync'] });

function render() {
  if (!app.inRoom) return;
  renderExtension();
  const s = app.shared;
  const controllable = !!s.url && sourceKind !== 'embed' && canPlay() && !playerError && (!!player?.ready || sourceKind === 'sync' && !!s.meta?.duration);

  $('playBtn').disabled = !controllable;
  setIcon($('playBtn'), s.playing ? 'pause' : 'play');
  $('playBtn').setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
  $('backBtn').disabled = $('forwardBtn').disabled = !controllable;

  const host = app.people.find(p => p.host);
  const role = sourceKind === 'embed'
    ? 'Not synchronised. Everyone presses play on the page itself.'
    : app.isHost ? 'You’re hosting. Everyone follows your timeline.'
      : can('player') ? 'You can control playback for everyone.'
      : host ? `Following ${host.name}.` : 'Waiting for the host to return.';
  setText($('roleText'), role);

  $('nextBtn').disabled = !canPlay() || !library.hasNext();
  $('micBtn').disabled = $('camBtn').disabled = !can('webcam');
  $('chatInput').disabled = !can('chat');
  if (app.joined) $('chatInput').placeholder = can('chat') ? 'Message' : 'Chat is limited in this room';
  const canChoose = app.joined && (can('player') || can('playlist') || /^(local|sync):/.test(s.url));
  $('sourceBtn').disabled = !canChoose;

  if (sourceKind === 'embed' && !playerError) {
    showNotice('This site has no player controls Showroom can use, so it cannot be synchronised. A blank screen means the site blocks embedding.', 'embed');
    if (app.isHost) showCountdownButton(true);
  } else {
    hideNotice('embed');
    showCountdownButton(false);
  }

  renderPeople();
  renderBubbles();
  renderTimeline();
}

let noticeKind = '';
function showNotice(text, kind = 'general') {
  noticeKind = kind;
  setText($('notice'), text);
  $('notice').hidden = false;
}
function hideNotice(kind) {
  if (noticeKind !== kind) return;
  $('notice').hidden = true;
  noticeKind = '';
}
let toastTimer = null;
function toast(text, ms = 4000) {
  showNotice(text, 'toast');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { hideNotice('toast'); render(); }, ms);
}

function showCountdownButton(show) {
  let button = $('countBtn');
  if (show && !button) {
    button = document.createElement('button');
    button.id = 'countBtn';
    button.type = 'button';
    button.className = 'btn compact';
    button.textContent = 'Count down 3, 2, 1';
    button.onclick = () => send({ type: 'countdown' });
    $('notice').after(button);
  } else if (!show) button?.remove();
}

let counting = false;
async function countdown() {
  if (counting) return;
  counting = true;
  for (const text of ['3', '2', '1', 'Play']) {
    $('countdown').textContent = text;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  $('countdown').textContent = '';
  counting = false;
}

let peopleKey = '';
function renderPeople() {
  const key = JSON.stringify([app.people, myRank()]);
  setText($('peopleCount'), app.people.length ? `(${app.people.length})` : '');
  if (key === peopleKey) return;
  peopleKey = key;
  $('people').replaceChildren(...app.people.map(person => {
    const row = document.createElement('li');
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = person.name;
    row.append(who);
    const tags = [person.host && ['host', 'Host'], !person.host && person.role === 'moderator' && ['', 'Mod'], person.id === clientId && ['', 'You']].filter(Boolean);
    for (const [kind, text] of tags) {
      const tag = document.createElement('span');
      tag.className = `tag ${kind}`;
      tag.textContent = text;
      row.append(tag);
    }
    const av = document.createElement('span');
    av.className = 'av';
    av.setAttribute('aria-label', `Microphone ${person.mic ? 'on' : 'off'}, camera ${person.cam ? 'on' : 'off'}`);
    av.innerHTML = `<span class="${person.mic ? 'on' : ''}">${icon(person.mic ? 'mic' : 'micOff')}</span><span class="${person.cam ? 'on' : ''}">${icon(person.cam ? 'cam' : 'camOff')}</span>`;
    const face = el('span', 'avatar', person.name.trim().charAt(0).toUpperCase() || '?');
    row.prepend(face);
    row.append(av);
    const self = person.id === clientId;
    if (self || (myRank() > LEVELS[person.role] && myRank() > 0)) {
      const more = el('button', 'icon-btn small');
      more.type = 'button';
      more.innerHTML = icon('more');
      more.title = self ? 'Change your name' : `Manage ${person.name}`;
      more.setAttribute('aria-label', more.title);
      more.onclick = () => settings.openPerson(person);
      row.append(more);
    }
    return row;
  }));
}

/* =====================================================================
   Camera, microphone, bubbles
   ===================================================================== */
const remoteStreams = new Map();
const peerStates = new Map();
const audios = new Map();
let localStream = null;
let showBubbles = true;
let callNoteTimer = null;
const bubbles = createBubbles($('bubbleLayer'));

function callNote(text, ms = 9000) {
  $('callNote').textContent = text;
  $('callNote').hidden = !text;
  clearTimeout(callNoteTimer);
  if (text && ms) callNoteTimer = setTimeout(() => { $('callNote').hidden = true; }, ms);
}

const playAudio = () => { for (const audio of audios.values()) if (audio.paused) audio.play().catch(() => {}); };
addEventListener('pointerdown', playAudio);

const screens = new Map();
function showScreen() {
  const host = app.people.find(p => p.host && p.screen && p.id !== clientId);
  const stream = host && screens.get(host.id);
  const video = $('screenVideo');
  const wanted = stream?.getVideoTracks().length ? stream : null;
  video.hidden = !wanted;
  if (video.srcObject !== wanted) {
    video.srcObject = wanted;
    // A local movie must not keep playing underneath the shared one.
    if (wanted) { video.volume = sound.volume; video.muted = sound.muted; video.play().catch(() => renderStage()); }
  }
  if (wanted) player?.setVolume(0, true); else player?.setVolume(sound.volume, sound.muted);
  renderStage();
}
$('screenVideo').addEventListener('playing', () => renderStage());

const call = createCall({
  signal: (to, data) => send({ type: 'signal', to, data }),
  onRemoteScreen(id, stream) {
    if (stream) screens.set(id, stream); else screens.delete(id);
    showScreen();
  },
  onRemoteStream(id, stream) {
    if (!stream) {
      remoteStreams.delete(id);
      const audio = audios.get(id);
      if (audio) { audio.srcObject = null; audio.remove(); audios.delete(id); }
    } else {
      remoteStreams.set(id, stream);
      let audio = audios.get(id);
      if (!audio) {
        audio = document.createElement('audio');
        audio.autoplay = true;
        $('audioSink').append(audio);
        audios.set(id, audio);
      }
      audio.srcObject = stream;
      audio.play().catch(() => callNote('Tap anywhere to hear the call.'));
    }
    renderBubbles();
  },
  onPeerState(id, state) {
    if (state) peerStates.set(id, state); else peerStates.delete(id);
    if (state === 'failed') callNote('Could not connect camera and mic between these networks. The movie and chat still work, so talk on a normal phone call.', 0);
    // Only clear the network warning; permission and device messages must stay.
    if (state === 'connected' && $('callNote').textContent.startsWith('Could not connect')) callNote('');
    renderBubbles();
  },
  onLocalChange({ mic, cam, screen, stream, busy }) {
    setText($('shareScreenText'), screen ? 'Stop sharing' : 'Share that tab with the room');
    localStream = stream;
    setToggle($('micBtn'), mic, busy.audio, mic ? 'mic' : 'micOff', mic ? 'Mic on' : 'Mic off');
    setToggle($('camBtn'), cam, busy.video, cam ? 'cam' : 'camOff', cam ? 'Camera on' : 'Camera off');
    send({ type: 'media', mic, cam, screen });
    const me = app.people.find(p => p.id === clientId);
    if (me) { me.mic = mic; me.cam = cam; }
    render();
  },
  onError: text => callNote(text),
});

function setToggle(button, pressed, busy, iconName, label) {
  button.setAttribute('aria-pressed', String(pressed));
  button.setAttribute('aria-busy', String(!!busy));
  const holder = button.querySelector('[data-icon]');
  setIcon(holder, iconName);
  setText(button.querySelector('.label'), label);
}

function renderBubbles() {
  if (!showBubbles) return bubbles.update([]);
  // Alone with everything off, there is nothing worth floating over the picture.
  const mine = call.state();
  const anyone = app.people.length > 1 || mine.cam || mine.mic;
  bubbles.update(!anyone ? [] : app.people.map(person => {
    const self = person.id === clientId;
    const state = peerStates.get(person.id);
    const media = self ? mine : person;
    return {
      id: person.id,
      self,
      name: person.name,
      label: self ? 'You' : person.name,
      mic: media.mic,
      cam: media.cam,
      stream: self ? localStream : remoteStreams.get(person.id),
      link: !self && (person.cam || person.mic) && state && state !== 'connected' ? 'Connecting.' : '',
    };
  }));
}

/* =====================================================================
   Chat and reactions
   ===================================================================== */
const chat = (() => {
  const log = $('log');
  let last = null;
  let unread = 0;
  const seen = new Set();

  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const visible = () => !$('chatPanel').hidden && getComputedStyle($('side')).display !== 'none';
  const toBottom = () => { log.scrollTop = log.scrollHeight; $('newMessages').hidden = true; };
  const setUnread = count => {
    unread = count;
    $('unread').textContent = count > 9 ? '9+' : String(count);
    $('unread').hidden = !count;
  };

  function add(entry, quiet = false) {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    const stick = nearBottom();
    const item = document.createElement('li');
    const mine = entry.from === clientId;
    if (entry.system) {
      item.className = 'sys';
      item.textContent = entry.text;
      last = null;
    } else {
      const grouped = last && last.from === entry.from && entry.at - last.at < 120000;
      item.className = `msg${mine ? ' mine' : ''}${grouped ? '' : ' start'}`;
      if (!grouped) {
        const meta = document.createElement('div');
        meta.className = 'meta';
        const name = document.createElement('b');
        name.textContent = mine ? 'You' : entry.name;
        const time = document.createElement('time');
        time.dateTime = new Date(entry.at).toISOString();
        time.textContent = new Date(entry.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        meta.append(name, time);
        item.append(meta);
      }
      if (entry.suggestion) item.append(library.suggestion(entry.suggestion));
      else item.append(richText(entry.text));
      last = entry;
    }
    log.append(item);
    while (log.children.length > 150) log.firstChild.remove();
    $('logEmpty').hidden = true;
    if (stick || mine) toBottom();
    else if (!quiet) $('newMessages').hidden = false;
    if (!quiet && !mine && !entry.system && !visible()) setUnread(unread + 1);
  }

  log.addEventListener('scroll', () => { if (nearBottom()) $('newMessages').hidden = true; }, { passive: true });
  $('newMessages').onclick = toBottom;
  new ResizeObserver(() => { if ($('newMessages').hidden) log.scrollTop = log.scrollHeight; }).observe(log);

  return {
    add,
    replace(entries) {
      log.replaceChildren();
      seen.clear();
      last = null;
      $('logEmpty').hidden = entries.length > 0;
      entries.forEach(entry => add(entry, true));
      toBottom();
    },
    opened() { setUnread(0); toBottom(); },
  };
})();

function showReaction({ emoji, name, from }) {
  const layer = $('reactionLayer');
  if (layer.children.length >= 12) layer.firstChild.remove();
  const el = document.createElement('span');
  el.className = 'reaction';
  el.style.left = `${4 + Math.random() * 16}%`;
  el.textContent = emoji;
  const who = document.createElement('small');
  who.textContent = from === clientId ? 'You' : name;
  el.append(who);
  layer.append(el);
  setTimeout(() => el.remove(), 2500);
}

/* =====================================================================
   Lobby, invitations, dialogs
   ===================================================================== */
const linkRoom = () => {
  const id = (new URLSearchParams(location.search).get('r') || '').toLowerCase();
  return ROOM_ID.test(id) ? id : null;
};
const inviteUrl = () => `${location.origin}${location.pathname}?r=${app.roomId}`;

function showLobby({ error = '', keepRoom = false } = {}) {
  app.inRoom = false;
  app.joined = false;
  player?.destroy();
  player = null;
  loadedUrl = null;
  sourceKind = null;
  call.stop();
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  if (!keepRoom && error) history.replaceState(null, '', location.pathname);
  const invited = linkRoom();
  $('room').hidden = true;
  $('lobby').hidden = false;
  $('lobbyTitle').textContent = invited ? 'You’re invited to watch together' : 'Movie night, wherever you are';
  $('lobbyText').textContent = invited
    ? `Room ${invited.toUpperCase()}. Add your name and join. Camera and microphone stay off until you turn them on.`
    : 'Open a private room, send the link, and press play once. Everyone stays on the same second. No accounts.';
  $('primaryBtn').textContent = invited ? 'Join room' : 'Create a room';
  $('primaryBtn').disabled = false;
  $('codeForm').hidden = !!invited;
  $('newRoomBtn').hidden = !invited;
  $('lobbyError').textContent = error;
  settings.renderRecent(!invited);
}

function startRoom(roomId, { mustExist = false } = {}) {
  app.name = $('nameInput').value.replace(/\s+/g, ' ').trim();
  if (!app.name) {
    $('lobbyError').textContent = 'Enter your name first.';
    $('nameInput').focus();
    return;
  }
  local.set('showroom.name', app.name);
  app.roomId = roomId;
  app.mustExist = mustExist;
  app.shared = { url: '', meta: null, playing: false, stalled: false, time: 0, at: 0, rev: -1 };
  $('lobbyError').textContent = '';
  $('primaryBtn').disabled = true;
  $('primaryBtn').textContent = 'Connecting';
  retries = 0;
  connect();
  // Surface a failure instead of leaving the button spinning.
  setTimeout(() => {
    if (!app.inRoom && app.roomId === roomId && !closedForGood) {
      closedForGood = true;
      clearTimeout(retryTimer);
      socket?.close();
      socket = null;
      showLobby({ error: 'Could not reach the server. Check your connection and try again.', keepRoom: true });
    }
  }, 10000);
}

function enterRoom() {
  if (app.inRoom) return;
  app.inRoom = true;
  history.replaceState(null, '', `?r=${app.roomId}`);
  $('lobby').hidden = true;
  $('room').hidden = false;
  $('codeText').textContent = app.roomId.toUpperCase();
  showTab('chat');
  paintIcons();
  peopleKey = '';
}

$('lobbyForm').addEventListener('submit', event => {
  event.preventDefault();
  startRoom(linkRoom() || randomId(8));
});
$('codeForm').addEventListener('submit', event => {
  event.preventDefault();
  let code = $('codeInput').value.trim();
  const fromLink = code.match(/[?&]r=([a-z0-9]{6,32})/i);
  code = (fromLink ? fromLink[1] : code.replace(/[\s-]/g, '')).toLowerCase();
  if (!ROOM_ID.test(code)) { $('lobbyError').textContent = 'That does not look like a room code or invitation link.'; return; }
  startRoom(code, { mustExist: true });
});
$('newRoomBtn').onclick = () => { history.replaceState(null, '', location.pathname); showLobby(); };

$('leaveBtn').onclick = () => {
  send({ type: 'leave' });
  closedForGood = true;
  clearTimeout(retryTimer);
  socket?.close();
  socket = null;
  history.replaceState(null, '', location.pathname);
  showLobby();
};

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Plain-http addresses have no clipboard API.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    ($('inviteDialog').open ? $('inviteDialog') : document.body).append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

function openInvite() {
  $('inviteLink').value = inviteUrl();
  $('inviteCode').textContent = app.roomId.toUpperCase();
  $('inviteStatus').textContent = '';
  $('shareBtn').hidden = !navigator.share;
  $('inviteDialog').showModal();
}
$('inviteBtn').onclick = openInvite;
$('codeBtn').onclick = openInvite;
$('copyLinkBtn').onclick = async () => {
  const ok = await copy(inviteUrl());
  if (!ok) $('inviteLink').select();
  $('inviteStatus').textContent = ok ? 'Link copied' : 'Press and hold the link above to copy it';
};
$('copyCodeBtn').onclick = async () => {
  $('inviteStatus').textContent = (await copy(app.roomId.toUpperCase())) ? 'Code copied' : 'Select the code to copy it';
};
$('shareBtn').onclick = async () => {
  try { await navigator.share({ title: 'Showroom', text: 'Watch something with me', url: inviteUrl() }); }
  catch (error) { if (error.name !== 'AbortError') $('inviteStatus').textContent = 'Sharing is not available. Copy the link instead.'; }
};

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', event => {
    if (event.target.closest('[data-close]')) return dialog.close();
    const box = dialog.getBoundingClientRect();
    const outside = event.target === dialog && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom);
    if (outside) dialog.close();
  });
}

function openSource() {
  if ($('sourceBtn').disabled) return;
  $('linkError').textContent = '';
  for (const field of $('linkForm').querySelectorAll('input, button')) field.disabled = !can('player');
  $('uploadBtn').disabled = !can('playlist');
  $('shareScreenBtn').hidden = !app.isHost || !navigator.mediaDevices?.getDisplayMedia;
  $('syncKeyStatus').textContent = '';
  $('syncKeyField').hidden = true;
  $('sourceDialog').showModal();
}
$('sourceBtn').onclick = openSource;
$('emptyPick').onclick = () => ($('emptyPick').dataset.action === 'file' ? $('fileInput').click() : openSource());

$('linkForm').addEventListener('submit', event => {
  event.preventDefault();
  if (!can('player')) return;
  let url = $('linkInput').value.trim();
  if (!url) { $('linkError').textContent = 'Paste a link first.'; return; }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
  const source = parseSource(url);
  if (!source || source.kind === 'local' || !new URL(url).hostname.includes('.') && new URL(url).hostname !== 'localhost') {
    $('linkError').textContent = 'That does not look like a web link.';
    return;
  }
  if ($('radioCheck').checked) url = `${url.split('#')[0]}#audio`;
  if (!send({ type: 'load', url })) { $('linkError').textContent = 'Still connecting. Try again in a moment.'; return; }
  $('linkInput').value = '';
  $('sourceDialog').close();
});

$('fileBtn').onclick = () => $('fileInput').click();
$('extAdd').onclick = () => { openSource(); $('extInstall').scrollIntoView({ block: 'center' }); };
$('extLater').onclick = () => { local.set('showroom.extLater', '1'); renderExtension(); };
$('shareScreenBtn').onclick = () => {
  if (call.state().screen) return call.stopScreen();
  $('sourceDialog').close();
  call.shareScreen();
};
$('syncKeyBtn').onclick = async () => {
  const key = btoa(JSON.stringify({ s: location.origin, r: app.roomId, k: app.syncKey }));
  $('syncKeyField').value = key;
  const ok = await copy(key);
  $('syncKeyField').hidden = ok;
  if (!ok) $('syncKeyField').select();
  $('syncKeyStatus').textContent = ok ? 'Sync key copied. It is yours alone.' : 'Copy the key above.';
};
$('fileInput').onchange = () => {
  const file = $('fileInput').files[0];
  $('fileInput').value = '';
  if (!file) return;
  const matching = app.shared.url.startsWith('local:') && (!can('player') || app.shared.url === `local:${file.name}`);
  if (!can('player') && !matching) return toast('Only the host can change the movie.');
  if (localFile) URL.revokeObjectURL(localFile.url);
  const url = URL.createObjectURL(file);
  const forUrl = matching ? app.shared.url : `local:${file.name}`;
  localFile = { url, name: file.name, size: file.size, forUrl };
  if ($('sourceDialog').open) $('sourceDialog').close();

  if (matching) {
    loadedUrl = null;
    buildPlayer();
    render();
    return;
  }
  // Read the length first so everyone can check they have the same cut.
  const probe = document.createElement('video');
  probe.preload = 'metadata';
  const announce = () => {
    const duration = Number.isFinite(probe.duration) ? probe.duration : undefined;
    probe.onloadedmetadata = probe.onerror = null;
    probe.removeAttribute('src');
    probe.load();
    send({ type: 'load', url: forUrl, meta: { size: file.size, duration } });
  };
  probe.onloadedmetadata = announce;
  probe.onerror = () => {
    probe.onloadedmetadata = probe.onerror = null;
    toast('This browser cannot play that file. Try MP4 (H.264) or WebM.', 8000);
    URL.revokeObjectURL(url);
    localFile = null;
  };
  probe.src = url;
};

$('uploadBtn').onclick = () => $('uploadInput').click();
$('uploadInput').onchange = () => {
  const file = $('uploadInput').files[0];
  $('uploadInput').value = '';
  if (!file) return;
  const status = $('uploadStatus');
  if (app.uploadLimit && file.size > app.uploadLimit) { status.textContent = `Files can be up to ${Math.round(app.uploadLimit / 1048576)} MB.`; return; }
  const request = new XMLHttpRequest();
  const bar = $('uploadBar');
  const done = text => { status.textContent = text; bar.hidden = true; $('uploadBtn').disabled = false; };
  request.open('POST', '/upload?' + new URLSearchParams({ room: app.roomId, key: app.syncKey, name: file.name }));
  request.upload.onprogress = e => { if (e.lengthComputable) { bar.value = e.loaded / e.total; status.textContent = `Uploading ${Math.round(bar.value * 100)}%`; } };
  request.onerror = () => done('The upload was interrupted. Try again.');
  request.onload = () => {
    let reply = {};
    try { reply = JSON.parse(request.responseText); } catch { /* not ours */ }
    if (request.status !== 200) return done(reply.error || 'The upload failed.');
    const url = location.origin + reply.path;
    send({ type: 'pl:add', url, title: reply.title });
    if (can('player') && !app.shared.url) send({ type: 'load', url, meta: { title: reply.title } });
    done(`${reply.title} is in the playlist.`);
  };
  bar.hidden = false;
  bar.value = 0;
  $('uploadBtn').disabled = true;
  request.send(file);
};

/* =====================================================================
   Tabs, search, room features
   ===================================================================== */
function showTab(name) {
  for (const tab of $('tabs').children) {
    const on = tab.dataset.tab === name;
    tab.setAttribute('aria-selected', String(on));
    $(`${tab.dataset.tab}Panel`).hidden = !on;
  }
  if (name === 'chat') chat.opened();
}
for (const tab of $('tabs').children) tab.onclick = () => showTab(tab.dataset.tab);

const library = createLibrary({ app, send, can, canPlay, toast, openSource });
const settings = createSettings({ app, send, can, myRank, clientId, local });

function applyRoom(room) {
  app.room = room;
  document.documentElement.dataset.accent = room.accent;
  setText($('roomTitle'), room.title || 'Showroom');
  document.title = room.title ? `${room.title} · Showroom` : 'Showroom';
  settings.remember(app.roomId, room);
}

$('nextBtn').onclick = () => send({ type: 'next' });

/* =====================================================================
   Controls
   ===================================================================== */
$('playBtn').onclick = togglePlay;
$('backBtn').onclick = () => skip(-10);
$('forwardBtn').onclick = () => skip(10);
timeline.addEventListener('input', () => { scrubbing = true; renderTimeline(); });
timeline.addEventListener('change', () => { scrubbing = false; command('seek', Number(timeline.value)); });
timeline.addEventListener('blur', () => { scrubbing = false; });
timeline.addEventListener('pointercancel', () => { scrubbing = false; });

$('tapBtn').onclick = () => { if (!$('screenVideo').hidden) return $('screenVideo').play().then(renderStage, () => {}); blocked = false; sync(true); player?.play(); playAudio(); render(); };
$('resyncBtn').onclick = () => {
  if (!app.joined) return reconnectNow();
  blocked = false;
  if (playerError || sourceKind === 'embed') { loadedUrl = null; buildPlayer(); render(); }
  else sync(true);
  toast(app.isHost ? 'Your player is the reference' : 'Re-synced with the host', 2000);
};
// On desktop the host can click the picture to play or pause.
$('player').addEventListener('click', event => { if (event.target.tagName === 'VIDEO' && matchMedia('(pointer: fine)').matches) togglePlay(); });

function renderSound() {
  const muted = sound.muted || sound.volume === 0;
  setIconButton($('muteBtn'), muted ? 'mute' : 'volume');
  $('muteBtn').setAttribute('aria-label', muted ? 'Unmute movie' : 'Mute movie');
  $('volume').value = sound.volume;
  fill($('volume'));
  const shared = $('screenVideo');
  shared.volume = sound.volume;
  shared.muted = sound.muted;
  if (shared.hidden) player?.ready && player.setVolume(sound.volume, sound.muted);
}
function setIconButton(button, name) { button.dataset.icon = name; button.dataset.painted = name; button.innerHTML = icon(name); }
$('muteBtn').onclick = () => {
  if (sound.volume === 0) { sound.volume = 1; sound.muted = false; }
  else sound.muted = !sound.muted;
  renderSound();
};
$('volume').oninput = () => { sound.volume = Number($('volume').value); sound.muted = false; local.set('showroom.volume', sound.volume); renderSound(); };

$('micBtn').onclick = () => { callNote(''); call.toggleMic(); };
$('camBtn').onclick = () => { callNote(''); call.toggleCam(); };
$('bubblesBtn').onclick = () => {
  showBubbles = !showBubbles;
  $('bubblesBtn').setAttribute('aria-pressed', String(showBubbles));
  renderBubbles();
};

function setChat(open) {
  $('room').classList.toggle('chat-open', open);
  $('chatToggle').setAttribute('aria-pressed', String(open));
  if (open) chat.opened();
}
$('chatToggle').onclick = () => setChat(!$('room').classList.contains('chat-open'));
$('chatClose').onclick = () => setChat(false);

$('chatForm').addEventListener('submit', event => {
  event.preventDefault();
  const text = $('chatInput').value.trim();
  if (text && app.joined && send({ type: 'chat', text })) $('chatInput').value = '';
});
// Keep the keyboard open when the send button is tapped.
$('chatForm').querySelector('button').addEventListener('pointerdown', event => event.preventDefault());
$('chatInput').addEventListener('focus', () => { if (matchMedia('(pointer: coarse)').matches) $('room').classList.add('typing'); });
$('chatInput').addEventListener('blur', () => $('room').classList.remove('typing'));

for (const button of $('reactions').children) {
  button.addEventListener('pointerdown', event => event.preventDefault());
  button.onclick = () => send({ type: 'react', emoji: button.textContent });
}

// Full screen keeps the bubbles and timeline; iPhones without the API get the same layout.
const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
function setImmersive(on) {
  $('room').classList.toggle('immersive', on);
  setIconButton($('fullBtn'), on ? 'exit' : 'full');
  $('fullBtn').setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
}
$('fullBtn').onclick = async () => {
  const on = !$('room').classList.contains('immersive');
  setImmersive(on);
  const root = document.documentElement;
  try {
    if (on) await (root.requestFullscreen || root.webkitRequestFullscreen)?.call(root);
    else if (fullscreenElement()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  } catch { /* the immersive layout still applies */ }
};
for (const name of ['fullscreenchange', 'webkitfullscreenchange']) {
  document.addEventListener(name, () => { if (!fullscreenElement()) setImmersive(false); });
}

addEventListener('keydown', event => {
  if (!app.inRoom || event.ctrlKey || event.metaKey || event.altKey || event.target.closest('input, select, button, a, dialog, .bubble')) return;
  const key = event.key.toLowerCase();
  if (key === 's') { event.preventDefault(); $('searchInput').focus(); }
  else if (key === 'q') { event.preventDefault(); openSource(); }
  else if (key === 'f') $('fullBtn').click();
  else if (key === 'n') { if (!$('nextBtn').disabled) $('nextBtn').click(); }
  else if (key === 'c') { showTab('chat'); if (getComputedStyle($('chatToggle')).display !== 'none') $('chatToggle').click(); else $('chatInput').focus(); event.preventDefault(); }
  else if (event.code === 'Space' || event.key === 'k') { event.preventDefault(); togglePlay(); }
  else if (event.key === 'ArrowLeft') skip(-10);
  else if (event.key === 'ArrowRight') skip(10);
  else if (event.key === 'Escape') setImmersive(false);
});

// Follow the visible area when a phone keyboard or toolbar covers part of the page.
function fitViewport() {
  const viewport = window.visualViewport;
  if (!viewport || viewport.scale > 1.01) return;
  document.documentElement.style.setProperty('--app-height', `${Math.round(viewport.height)}px`);
  if (document.activeElement === $('chatInput')) scrollTo(0, 0);
}
window.visualViewport?.addEventListener('resize', fitViewport);
fitViewport();

let wakeLock = null;
async function requestWakeLock() {
  if (!app.inRoom || !app.shared.playing || wakeLock || !navigator.wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { wakeLock = null; }
}
setInterval(requestWakeLock, 5000);

/* ---------- start ---------- */
for (const button of document.querySelectorAll('[data-guide]')) button.onclick = () => $('guideDialog').showModal();
paintIcons();
renderSound();
$('nameInput').value = local.get('showroom.name') || '';
initNights();
showLobby();
