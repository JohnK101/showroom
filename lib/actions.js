'use strict';
// WebSocket messages for playlists, history, room settings and moderation.

const extras = require('./extras');

const { can, rank, clean, newId, validUrl, LIMITS } = extras;

function createActions({ rooms, send, broadcast, publishState, publishPeople, addChat, notice, leaveRoom, allow, expireRoom }) {
  function publishLibrary(room) {
    for (const ws of room.members.values()) send(ws, { type: 'library', library: extras.library(room, ws) });
    if (room.saved) extras.persist(rooms);
  }

  function publishRoom(room) {
    broadcast(room, { type: 'room', room: extras.roomInfo(room) });
    publishPeople(room);
    extras.persist(rooms);
  }

  // Fill in the real title and thumbnail once the video service answers.
  function describe(room, entry) {
    extras.lookup(entry.url).then(info => {
      if (!info?.title || rooms.get(room.id) !== room) return;
      entry.title = info.title;
      entry.thumb = info.thumb || entry.thumb;
      for (const item of room.history) if (item.url === entry.url) Object.assign(item, { title: entry.title, thumb: entry.thumb });
      publishLibrary(room);
    });
  }

  // Every change of movie goes through here, so history is complete.
  function setMedia(room, url, meta, { by, sender, title, thumb, autostart = false } = {}) {
    room.media = { url, meta };
    room.mediaId += 1;
    room.autostart = autostart;
    room.playing = false;
    room.stalled = false;
    room.time = 0;
    room.at = Date.now();
    publishState(room, 'load', sender);
    room.commandRev = room.rev;
    if (!validUrl(url)) return;
    const entry = { url, title: title || meta?.title || extras.fallbackTitle(url), thumb: thumb || '', by, at: Date.now() };
    if (room.history[0]?.url === url) room.history.shift();
    room.history.unshift(entry);
    room.history.length = Math.min(room.history.length, LIMITS.history);
    publishLibrary(room);
    if (!title) describe(room, entry);
  }

  const listOf = (room, id) => room.playlists.find(l => l.id === id);
  const active = room => listOf(room, room.activeList) || room.playlists[0];

  function playItem(room, list, item, ws) {
    room.activeList = list.id;
    list.current = item.id;
    item.played = true;
    setMedia(room, item.url, null, { by: ws.name, title: item.title, thumb: item.thumb, autostart: true });
    // A voted video has had its turn, so it leaves the list.
    if (list.mode === 'voting') list.items = list.items.filter(i => i !== item);
    publishLibrary(room);
    notice(room, `Now playing: ${item.title}`);
  }

  function nextItem(list) {
    if (!list.items.length) return null;
    if (list.mode === 'voting') return [...list.items].sort((a, b) => b.votes.length - a.votes.length)[0];
    if (list.mode === 'shuffle') {
      const left = list.items.filter(i => !i.played && i.id !== list.current);
      return left.length ? left[Math.floor(Math.random() * left.length)] : null;
    }
    const index = list.items.findIndex(i => i.id === list.current);
    return list.items[index + 1] || (index < 0 ? list.items[0] : null);
  }

  const handlers = {
    'pl:add'(room, ws, m) {
      const list = listOf(room, m.list) || active(room);
      if (!validUrl(m.url) || !allow(ws, 'add', 10, 1)) return;
      if (list.items.length >= LIMITS.items) return send(ws, { type: 'denied', text: 'This playlist is full.' });
      const title = clean(m.title, 120);
      const item = { id: newId(), url: m.url, title: title || extras.fallbackTitle(m.url), thumb: validUrl(m.thumb) ? m.thumb : '', by: ws.name, votes: [] };
      list.items.push(item);
      publishLibrary(room);
      if (!title) describe(room, item);
    },
    'pl:remove'(room, ws, m) {
      const list = listOf(room, m.list);
      if (!list) return;
      list.items = list.items.filter(i => i.id !== m.item);
      publishLibrary(room);
    },
    'pl:move'(room, ws, m) {
      const list = listOf(room, m.list);
      const from = list?.items.findIndex(i => i.id === m.item);
      if (!list || from < 0) return;
      const to = Math.max(0, Math.min(list.items.length - 1, from + (m.by < 0 ? -1 : 1)));
      list.items.splice(to, 0, ...list.items.splice(from, 1));
      publishLibrary(room);
    },
    'pl:create'(room, ws, m) {
      if (room.playlists.length >= LIMITS.playlists) return send(ws, { type: 'denied', text: 'This room has enough playlists.' });
      const name = clean(m.name, 40) || `Playlist ${room.playlists.length + 1}`;
      const items = (Array.isArray(m.items) ? m.items : []).slice(0, LIMITS.items).filter(i => validUrl(i?.url))
        .map(i => ({ id: newId(), url: i.url, title: clean(i.title, 120) || extras.fallbackTitle(i.url), thumb: validUrl(i.thumb) ? i.thumb : '', by: ws.name, votes: [] }));
      const list = { id: newId(), name, mode: 'normal', autoplay: true, items };
      room.playlists.push(list);
      room.activeList = list.id;
      publishLibrary(room);
    },
    'pl:update'(room, ws, m) {
      const list = listOf(room, m.list);
      if (!list) return;
      if (m.name !== undefined) list.name = clean(m.name, 40) || list.name;
      if (extras.MODES.includes(m.mode)) {
        list.mode = m.mode;
        for (const item of list.items) item.played = false;
      }
      if (typeof m.autoplay === 'boolean') list.autoplay = m.autoplay;
      if (m.active === true) room.activeList = list.id;
      publishLibrary(room);
    },
    'pl:delete'(room, ws, m) {
      if (room.playlists.length < 2) return;
      room.playlists = room.playlists.filter(l => l.id !== m.list);
      if (!listOf(room, room.activeList)) room.activeList = room.playlists[0].id;
      publishLibrary(room);
    },
  };

  function handle(room, ws, m) {
    if (Object.hasOwn(handlers, m.type)) {
      if (!can(room, ws, 'playlist')) return send(ws, { type: 'denied', text: 'You are not allowed to change the playlist.' });
      return handlers[m.type](room, ws, m);
    }
    const denied = text => send(ws, { type: 'denied', text });

    switch (m.type) {
      case 'pl:vote': {
        const item = listOf(room, m.list)?.items.find(i => i.id === m.item);
        if (!item) return;
        const at = item.votes.indexOf(ws.userKey);
        if (at < 0) item.votes.push(ws.userKey); else item.votes.splice(at, 1);
        publishLibrary(room);
        break;
      }
      case 'pl:play': {
        if (!can(room, ws, 'player')) return denied('Only the host controls the movie.');
        const list = listOf(room, m.list);
        const item = list?.items.find(i => i.id === m.item);
        if (item) playItem(room, list, item, ws);
        break;
      }
      case 'next':
      case 'ended': {
        // "ended" comes from the host's player and only advances an autoplay list.
        if (m.type === 'ended' ? ws.clientId !== room.hostId || !active(room).autoplay || m.mediaId !== room.mediaId
          : !can(room, ws, 'player')) return;
        const item = nextItem(active(room));
        if (item) playItem(room, active(room), item, ws);
        break;
      }
      case 'history:clear':
        if (rank(room, ws) < 1) return denied('Only moderators can clear the history.');
        room.history = [];
        publishLibrary(room);
        break;
      case 'suggest': {
        if (!validUrl(m.url) || !can(room, ws, 'chat') || !allow(ws, 'chat', 8, 1)) return;
        addChat(room, { from: ws.clientId, name: ws.name, text: '', suggestion: { url: m.url, title: clean(m.title, 120) || extras.fallbackTitle(m.url) } });
        break;
      }
      case 'rename': {
        const name = clean(m.name, 24);
        if (!name || name === ws.name || !allow(ws, 'rename', 3, 0.1)) return;
        notice(room, `${ws.name} is now ${name}`);
        ws.name = name;
        publishPeople(room);
        break;
      }
      case 'settings': {
        const owner = rank(room, ws) === 2;
        if (m.accent !== undefined || m.title !== undefined) {
          if (!can(room, ws, 'colors')) return denied('You are not allowed to change how the room looks.');
          if (extras.ACCENTS.includes(m.accent)) room.accent = m.accent;
          if (m.title !== undefined) room.title = clean(m.title, 40);
        }
        if (m.perms || m.saved !== undefined) {
          if (!owner) return denied('Only the room owner can change that.');
          for (const key of Object.keys(extras.DEFAULT_PERMS)) {
            if (extras.LEVELS.includes(m.perms?.[key])) room.perms[key] = m.perms[key];
          }
          if (typeof m.saved === 'boolean') {
            room.saved = m.saved;
            if (room.saved) clearTimeout(room.emptyTimer);
            else if (!room.members.size) expireRoom(room);
          }
        }
        // Switch off cameras that are no longer allowed.
        for (const other of room.members.values()) if (!can(room, other, 'webcam')) other.mic = other.cam = false;
        publishRoom(room);
        break;
      }
      case 'moderate': {
        const target = room.members.get(String(m.id));
        if (!target || target === ws) return;
        const mine = rank(room, ws);
        if (mine < 1 || rank(room, target) >= mine) return denied('You are not allowed to do that.');
        if (m.action === 'mod' || m.action === 'unmod') {
          if (mine < 2) return denied('Only the owner can appoint moderators.');
          room.mods[m.action === 'mod' ? 'add' : 'delete'](target.userKey);
          notice(room, `${target.name} is ${m.action === 'mod' ? 'now' : 'no longer'} a moderator`);
          publishRoom(room);
        } else if (m.action === 'remove' || m.action === 'ban') {
          if (m.action === 'ban') room.bans.add(target.userKey);
          send(target, { type: 'error', code: 'removed', text: m.action === 'ban' ? 'You have been banned from this room.' : 'You were removed from the room.' });
          leaveRoom(target, true);
          target.close(4003, 'removed');
          extras.persist(rooms);
        }
        break;
      }
      default:
    }
  }

  return { handle, setMedia };
}

module.exports = { createActions };
