'use strict';
// Rooms features beyond playback: playlists, history, permissions, moderation,
// saved rooms, uploads, search and title lookup.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const env = process.env;
const number = (v, fallback) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);

const DATA_DIR = path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'));
const UPLOADS = path.join(DATA_DIR, 'uploads');
const STORE = path.join(DATA_DIR, 'rooms.json');
const MB = 1024 * 1024;
const LIMITS = {
  upload: number(env.UPLOAD_MAX_MB, 500) * MB,
  uploadTotal: number(env.UPLOAD_TOTAL_MB, 2000) * MB,
  playlists: 12,
  items: 100,
  history: 100,
};

// Content types come from this list only, so an upload can never be served as a web page.
const MEDIA_TYPES = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac',
};

const LEVELS = ['member', 'moderator', 'owner'];
const DEFAULT_PERMS = { chat: 'member', webcam: 'member', player: 'owner', playlist: 'member', colors: 'moderator' };
const ACCENTS = ['amber', 'blue', 'green', 'coral', 'pink'];
const MODES = ['normal', 'shuffle', 'voting'];

const newId = () => crypto.randomBytes(6).toString('base64url');
const clean = (text, max) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, max);
const validUrl = url => typeof url === 'string' && url.length <= 4000 && /^https?:\/\/./i.test(url);

function defaults() {
  return {
    title: '',
    accent: 'amber',
    saved: false,
    perms: { ...DEFAULT_PERMS },
    mods: new Set(),
    bans: new Set(),
    playlists: [{ id: 'main', name: 'Playlist', mode: 'normal', autoplay: true, items: [] }],
    activeList: 'main',
    history: [],
  };
}

/* ---------- Permissions ---------- */

function rank(room, ws) {
  if (ws.clientId === room.hostId || ws.owner) return 2;
  return room.mods.has(ws.userKey) ? 1 : 0;
}
const can = (room, ws, what) => rank(room, ws) >= LEVELS.indexOf(room.perms[what]);

const roomInfo = room => ({
  title: room.title,
  accent: room.accent,
  saved: room.saved,
  perms: room.perms,
});

const library = (room, ws) => ({
  active: room.activeList,
  playlists: room.playlists.map(list => ({
    ...list,
    items: list.items.map(({ votes, ...item }) => ({ ...item, votes: votes.length, voted: votes.includes(ws.userKey) })),
  })),
  history: room.history,
});

/* ---------- Title lookup (fixed hosts only) ---------- */

const OEMBED = [
  [/^https?:\/\/((www|m|music)\.)?(youtube\.com|youtu\.be)\//i, 'https://www.youtube.com/oembed?format=json&url='],
  [/^https?:\/\/(www\.)?vimeo\.com\//i, 'https://vimeo.com/api/oembed.json?url='],
  [/^https?:\/\/(www\.|m\.)?soundcloud\.com\//i, 'https://soundcloud.com/oembed?format=json&url='],
];

async function lookup(url) {
  if (env.TITLE_LOOKUP === '0' || typeof fetch !== 'function') return null;
  const found = OEMBED.find(([pattern]) => pattern.test(url));
  if (!found) return null;
  try {
    const res = await fetch(found[1] + encodeURIComponent(url), { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json();
    return { title: clean(data.title, 120), thumb: validUrl(data.thumbnail_url) ? data.thumbnail_url : '' };
  } catch { return null; }
}

function fallbackTitle(url) {
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    if (u.pathname.startsWith('/media/')) return clean(last.replace(/^[\w-]{8}~/, ''), 120);
    return clean(/\.\w{2,5}$/.test(last) ? last : u.hostname.replace(/^www\./, '') + u.pathname, 120);
  } catch { return clean(url, 120); }
}

/* ---------- Saving ---------- */

let saveTimer = null;

function writeStore(rooms) {
  clearTimeout(saveTimer);
  saveTimer = null;
  const saved = [...rooms.values()].filter(r => r.saved).map(r => ({
    id: r.id, ownerKey: r.ownerKey, title: r.title, accent: r.accent, perms: r.perms,
    mods: [...r.mods], bans: [...r.bans], playlists: r.playlists, activeList: r.activeList, history: r.history,
  }));
  if (!saved.length && !fs.existsSync(STORE)) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(`${STORE}.tmp`, JSON.stringify(saved));
    fs.renameSync(`${STORE}.tmp`, STORE);
  } catch (error) { console.error('Could not save rooms:', error.message); }
}

function persist(rooms) {
  if (saveTimer) return;
  saveTimer = setTimeout(() => writeStore(rooms), 500);
  saveTimer.unref?.();
}

// Restores saved rooms, then removes uploads that belong to no restored room.
function restore(createRoom) {
  let saved = [];
  try { saved = JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch { /* nothing saved yet */ }
  const ids = new Set();
  for (const data of saved) {
    const room = createRoom(data.id);
    Object.assign(room, data, { saved: true, mods: new Set(data.mods), bans: new Set(data.bans), perms: { ...DEFAULT_PERMS, ...data.perms } });
    ids.add(data.id);
  }
  try {
    for (const name of fs.readdirSync(UPLOADS)) if (!ids.has(name)) removeUploads(name);
  } catch { /* no uploads folder */ }
}

function removeUploads(roomId) {
  if (!/^[a-z0-9]{6,32}$/.test(roomId)) return;
  fs.rm(path.join(UPLOADS, roomId), { recursive: true, force: true }, () => {});
}

/* ---------- Uploads ---------- */

let reserved = 0; // bytes promised to uploads still in progress

function usedBytes() {
  let total = 0;
  try {
    for (const room of fs.readdirSync(UPLOADS)) {
      for (const file of fs.readdirSync(path.join(UPLOADS, room))) {
        if (!file.endsWith('.part')) total += fs.statSync(path.join(UPLOADS, room, file)).size;
      }
    }
  } catch { /* none yet */ }
  return total;
}

const reply = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
};

// A request is authorised by the sync key the server gave to a person now in the room.
function member(rooms, params) {
  const room = rooms.get(String(params.get('room') || ''));
  if (!room) return {};
  const key = params.get('key');
  const entry = [...room.syncKeys].find(([, k]) => k === key);
  const ws = entry && room.members.get(entry[0]);
  return ws ? { room, ws } : {};
}

function upload(req, res, rooms, params) {
  const { room, ws } = member(rooms, params);
  const refuse = (status, error) => { reply(res, status, { error }); req.resume(); };
  if (!room || !can(room, ws, 'playlist')) return refuse(403, 'You are not allowed to add files in this room.');
  const original = clean(params.get('name'), 80);
  const ext = path.extname(original).slice(1).toLowerCase();
  if (!MEDIA_TYPES[ext]) return refuse(415, 'Choose a video or audio file (MP4, MOV, WebM, MP3 and similar).');
  const size = Number(req.headers['content-length']);
  if (!Number.isFinite(size) || size <= 0) return refuse(411, 'The file is empty.');
  if (size > LIMITS.upload) return refuse(413, `Files can be up to ${Math.round(LIMITS.upload / MB)} MB.`);
  if (usedBytes() + reserved + size > LIMITS.uploadTotal) return refuse(507, 'The server has no space left for uploads.');

  const dir = path.join(UPLOADS, room.id);
  const stem = path.basename(original, path.extname(original)).replace(/[^\p{L}\p{N} _.-]/gu, '').trim() || 'video';
  const name = `${crypto.randomBytes(6).toString('base64url')}~${stem.slice(0, 60)}.${ext}`;
  const file = path.join(dir, name);
  let out;
  try {
    fs.mkdirSync(dir, { recursive: true });
    out = fs.createWriteStream(`${file}.part`);
  } catch { return refuse(500, 'The server could not store the file.'); }

  reserved += size;
  let done = false;
  const finish = ok => {
    if (done) return;
    done = true;
    reserved -= size;
    if (!ok) { out.destroy(); fs.rm(`${file}.part`, { force: true }, () => {}); }
  };
  req.on('aborted', () => finish(false));
  req.on('error', () => finish(false));
  out.on('error', () => { finish(false); if (!res.headersSent) refuse(500, 'The server could not store the file.'); });
  out.on('finish', () => {
    if (done) return;
    if (out.bytesWritten !== size) return finish(false);
    fs.rename(`${file}.part`, file, error => {
      finish(!error);
      if (error) return reply(res, 500, { error: 'The server could not store the file.' });
      reply(res, 200, { path: `/media/${room.id}/${encodeURIComponent(name)}`, title: `${stem}.${ext}` });
    });
  });
  req.pipe(out);
}

function serveMedia(req, res, pathname) {
  const notFound = () => { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); };
  const match = pathname.match(/^\/media\/([a-z0-9]{6,32})\/([^/]+)$/);
  let name;
  try { name = match && decodeURIComponent(match[2]); } catch { return notFound(); }
  if (!name || name !== path.basename(name) || name.startsWith('.') || name.includes('\\')) return notFound();
  const type = MEDIA_TYPES[path.extname(name).slice(1).toLowerCase()];
  if (!type) return notFound();
  const file = path.join(UPLOADS, match[1], name);
  fs.stat(file, (error, stat) => {
    if (error || !stat.isFile()) return notFound();
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' };
    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
      else start = Math.max(0, stat.size - Number(range[2]));
      if (start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    }
    headers['Content-Length'] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
}

/* ---------- YouTube search (needs YOUTUBE_API_KEY) ---------- */

const searches = new Map(); // room id -> recent request times

async function search(res, rooms, params) {
  const { room } = member(rooms, params);
  if (!room) return reply(res, 403, { error: 'Join a room to search.' });
  if (!env.YOUTUBE_API_KEY) return reply(res, 501, { error: 'no-key' });
  const q = clean(params.get('q'), 100);
  if (!q) return reply(res, 200, { results: [] });
  const recent = (searches.get(room.id) || []).filter(t => Date.now() - t < 60000);
  if (recent.length >= 12) return reply(res, 429, { error: 'Too many searches. Wait a minute.' });
  searches.set(room.id, [...recent, Date.now()]);
  try {
    const url = 'https://www.googleapis.com/youtube/v3/search?' + new URLSearchParams({
      part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: '12', q, key: env.YOUTUBE_API_KEY,
    });
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return reply(res, 502, { error: 'YouTube refused the search. Check the API key and its quota.' });
    const data = await response.json();
    const decode = t => String(t).replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    reply(res, 200, {
      results: (data.items || []).map(item => ({
        url: `https://www.youtube.com/watch?v=${item.id.videoId}`,
        title: clean(decode(item.snippet.title), 120),
        by: clean(decode(item.snippet.channelTitle), 60),
        thumb: item.snippet.thumbnails?.medium?.url || '',
      })),
    });
  } catch { reply(res, 502, { error: 'Could not reach YouTube.' }); }
}

module.exports = {
  LIMITS, LEVELS, ACCENTS, MODES, DEFAULT_PERMS, defaults, rank, can, roomInfo, library, lookup, fallbackTitle,
  persist, writeStore, restore, removeUploads, upload, serveMedia, search, newId, clean, validUrl,
};
