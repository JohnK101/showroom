// Room settings, people management and the list of rooms this browser has visited.
import { el } from './text.js';

const $ = id => document.getElementById(id);
const PERMS = { player: 'Play, pause, seek and change the movie', playlist: 'Edit playlists and upload', chat: 'Send chat messages', webcam: 'Use camera and microphone', colors: 'Rename and recolour the room' };

export function createSettings({ app, send, can, myRank, clientId, local }) {
  let person = null;
  app.me = clientId;

  for (const [key, label] of Object.entries(PERMS)) {
    const row = el('label', 'perm');
    const select = el('select');
    select.id = `perm-${key}`;
    select.append(new Option('Everyone', 'member'), new Option('Moderators', 'moderator'), new Option('Owner and host', 'owner'));
    select.onchange = () => send({ type: 'settings', perms: { [key]: select.value } });
    row.append(el('span', '', label), select);
    $('permList').append(row);
  }

  function refresh() {
    const owner = myRank() === 2;
    const look = can('colors');
    const title = $('titleInput');
    if (document.activeElement !== title) title.value = app.room.title;
    title.disabled = !look;
    for (const swatch of $('swatches').children) {
      swatch.disabled = !look;
      swatch.setAttribute('aria-pressed', String(swatch.dataset.accent === app.room.accent));
    }
    for (const key of Object.keys(PERMS)) {
      $(`perm-${key}`).value = app.room.perms[key];
      $(`perm-${key}`).disabled = !owner;
    }
    $('savedCheck').checked = app.room.saved;
    $('savedCheck').disabled = !owner;
    $('ownerNote').hidden = owner;
  }

  $('settingsBtn').onclick = () => { refresh(); $('settingsDialog').showModal(); };
  $('titleInput').onchange = () => send({ type: 'settings', title: $('titleInput').value });
  $('titleInput').onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); $('titleInput').blur(); } };
  for (const swatch of $('swatches').children) swatch.onclick = () => send({ type: 'settings', accent: swatch.dataset.accent });
  $('savedCheck').onchange = () => send({ type: 'settings', saved: $('savedCheck').checked });

  function openPerson(target) {
    person = target;
    const self = target.id === clientId;
    $('personTitle').textContent = self ? 'Your name' : target.name;
    $('renameForm').hidden = !self;
    $('renameInput').value = target.name;
    $('moderation').hidden = self;
    $('modBtn').hidden = myRank() < 2;
    $('modBtn').textContent = target.role === 'moderator' ? 'Remove as moderator' : 'Make moderator';
    $('personDialog').showModal();
  }
  const moderate = action => { send({ type: 'moderate', id: person.id, action }); $('personDialog').close(); };
  $('modBtn').onclick = () => moderate(person.role === 'moderator' ? 'unmod' : 'mod');
  $('kickBtn').onclick = () => moderate('remove');
  $('banBtn').onclick = () => moderate('ban');
  $('renameForm').addEventListener('submit', event => {
    event.preventDefault();
    const name = $('renameInput').value.trim();
    if (!name) return;
    send({ type: 'rename', name });
    app.name = name;
    local.set('showroom.name', name);
    $('personDialog').close();
  });

  /* ---------- Rooms visited from this browser ---------- */
  const readRooms = () => { try { return JSON.parse(local.get('showroom.rooms')) || []; } catch { return []; } };
  const writeRooms = rooms => local.set('showroom.rooms', JSON.stringify(rooms.slice(0, 6)));

  function renderRecent(show) {
    const rooms = readRooms();
    $('recent').hidden = !show || !rooms.length;
    $('recentList').replaceChildren(...rooms.map(room => {
      const row = el('li');
      const join = el('button', 'recent-room');
      join.type = 'button';
      join.append(el('b', '', room.title || `Room ${room.id.toUpperCase()}`), el('small', '', room.saved ? 'Saved room' : 'Temporary room'));
      join.onclick = () => { $('codeInput').value = room.id; $('codeForm').requestSubmit(); };
      const forget = el('button', 'btn compact quiet', 'Forget');
      forget.type = 'button';
      forget.onclick = () => { writeRooms(readRooms().filter(r => r.id !== room.id)); renderRecent(show); };
      row.append(join, forget);
      return row;
    }));
  }

  return {
    refresh,
    openPerson,
    renderRecent,
    remember(id, room) {
      writeRooms([{ id, title: room.title, saved: room.saved }, ...readRooms().filter(r => r.id !== id)]);
    },
  };
}
