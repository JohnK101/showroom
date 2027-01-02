// Playlists, history, search and suggestions.
import { icon } from './icons.js';
import { el } from './text.js';
import { parseSource } from './player.js';

const $ = id => document.getElementById(id);
const SERVICE = { youtube: 'YouTube', vimeo: 'Vimeo', soundcloud: 'SoundCloud', twitch: 'Twitch', audio: 'Audio', video: 'Video file', hls: 'Stream', embed: 'Web page' };
const serviceOf = url => SERVICE[parseSource(url)?.kind] || 'Link';

function iconButton(name, label, onClick) {
  const button = el('button', 'icon-btn small');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = icon(name);
  button.onclick = onClick;
  return button;
}

function textButton(label, onClick, kind = '') {
  const button = el('button', `btn compact ${kind}`, label);
  button.type = 'button';
  button.onclick = onClick;
  return button;
}

function thumb(item) {
  const box = el('span', 'thumb');
  const kind = parseSource(item.url)?.kind;
  box.innerHTML = icon(kind === 'audio' || kind === 'soundcloud' ? 'music' : 'film');
  if (/^https:\/\//.test(item.thumb)) {
    const img = el('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = item.thumb;
    img.onerror = () => img.remove();
    box.append(img);
  }
  return box;
}

function about(title, detail) {
  const box = el('span', 'about');
  box.append(el('b', '', title), el('small', '', detail));
  return box;
}

export function createLibrary({ app, send, can, canPlay, toast, openSource }) {
  let data = { active: 'main', playlists: [], history: [] };
  const active = () => data.playlists.find(l => l.id === data.active) || data.playlists[0];

  const add = item => {
    if (send({ type: 'pl:add', url: item.url, title: item.title, thumb: item.thumb })) toast('Added to the playlist', 2000);
  };
  const play = item => {
    if (!canPlay()) return toast('Only the host controls the movie.');
    send({ type: 'load', url: item.url, meta: item.title ? { title: item.title } : undefined });
  };

  function actions(item, { suggest = true } = {}) {
    const row = el('span', 'row-actions');
    if (can('player')) row.append(textButton('Play now', () => { play(item); $('searchDialog').close(); }, 'primary'));
    if (can('playlist')) row.append(textButton('Add', () => add(item)));
    if (suggest && can('chat')) row.append(textButton('Suggest', () => { send({ type: 'suggest', url: item.url, title: item.title }); $('searchDialog').close(); }, 'quiet'));
    return row;
  }

  function renderQueue() {
    const list = active();
    if (!list) return;
    const editable = can('playlist');
    const select = $('listSelect');
    select.replaceChildren(...data.playlists.map(l => new Option(`${l.name} (${l.items.length})`, l.id, false, l.id === list.id)));
    select.disabled = !editable;
    $('listMode').value = list.mode;
    $('listAutoplay').checked = list.autoplay;
    for (const id of ['listMode', 'listAutoplay', 'listNew', 'listRename', 'listImport']) $(id).disabled = !editable;
    $('listDelete').disabled = !editable || data.playlists.length < 2;

    const items = list.mode === 'voting' ? [...list.items].sort((a, b) => b.votes - a.votes) : list.items;
    $('queueEmpty').hidden = items.length > 0;
    $('queue').replaceChildren(...items.map((item, index) => {
      const row = el('li', item.id === list.current ? 'entry current' : 'entry');
      const main = el('button', 'entry-main');
      main.type = 'button';
      main.disabled = !can('player');
      main.title = main.disabled ? item.title : `Play ${item.title}`;
      main.append(thumb(item), about(item.title, `${serviceOf(item.url)}, added by ${item.by}`));
      main.onclick = () => send({ type: 'pl:play', list: list.id, item: item.id });
      row.append(main);
      const tools = el('span', 'entry-tools');
      if (list.mode === 'voting') {
        const vote = iconButton('vote', item.voted ? 'Take back your vote' : 'Vote for this', () => send({ type: 'pl:vote', list: list.id, item: item.id }));
        vote.classList.add('vote');
        vote.setAttribute('aria-pressed', String(item.voted));
        vote.append(el('span', '', String(item.votes)));
        tools.append(vote);
      }
      if (editable) {
        if (list.mode === 'normal' && index > 0) tools.append(iconButton('up', 'Move up', () => send({ type: 'pl:move', list: list.id, item: item.id, by: -1 })));
        if (list.mode === 'normal' && index < items.length - 1) tools.append(iconButton('down', 'Move down', () => send({ type: 'pl:move', list: list.id, item: item.id, by: 1 })));
        tools.append(iconButton('trash', 'Remove', () => send({ type: 'pl:remove', list: list.id, item: item.id })));
      }
      row.append(tools);
      return row;
    }));
  }

  function renderHistory() {
    $('historyEmpty').hidden = data.history.length > 0;
    $('historyClear').hidden = !data.history.length || !(app.isHost || app.people.some(p => p.role !== 'member' && p.id === app.me));
    $('history').replaceChildren(...data.history.map(item => {
      const row = el('li', 'entry');
      const main = el('div', 'entry-main');
      const time = new Date(item.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      main.append(thumb(item), about(item.title, `${item.by}, ${time}`));
      row.append(main);
      const tools = el('span', 'entry-tools');
      if (can('player')) tools.append(iconButton('play', 'Play again', () => play(item)));
      if (can('playlist')) tools.append(iconButton('plus', 'Add to playlist', () => add(item)));
      row.append(tools);
      return row;
    }));
  }

  /* ---------- Playlist controls ---------- */
  const update = change => send({ type: 'pl:update', list: active().id, ...change });
  $('listSelect').onchange = () => send({ type: 'pl:update', list: $('listSelect').value, active: true });
  $('listMode').onchange = () => update({ mode: $('listMode').value });
  $('listAutoplay').onchange = () => update({ autoplay: $('listAutoplay').checked });
  $('listNew').onclick = () => { const name = prompt('Name the new playlist'); if (name?.trim()) send({ type: 'pl:create', name }); };
  $('listRename').onclick = () => { const name = prompt('New name', active().name); if (name?.trim()) update({ name }); };
  $('listDelete').onclick = () => { if (confirm(`Delete "${active().name}" and everything in it?`)) send({ type: 'pl:delete', list: active().id }); };
  $('historyClear').onclick = () => { if (confirm('Clear the watch history for everyone?')) send({ type: 'history:clear' }); };

  // Personal playlists are kept in this browser and can be copied into any room.
  const readMine = () => { try { return JSON.parse(localStorage.getItem('showroom.playlists')) || []; } catch { return []; } };
  const writeMine = lists => { try { localStorage.setItem('showroom.playlists', JSON.stringify(lists)); return true; } catch { return false; } };
  function renderMine() {
    const mine = readMine();
    $('mineEmpty').hidden = mine.length > 0;
    $('mine').replaceChildren(...mine.map((list, index) => {
      const row = el('li', 'entry');
      const main = el('div', 'entry-main');
      main.append(about(list.name, `${list.items.length} saved`));
      const tools = el('span', 'entry-tools');
      tools.append(
        textButton('Add to room', () => { send({ type: 'pl:create', name: list.name, items: list.items }); $('mineDialog').close(); }),
        iconButton('trash', 'Delete', () => { writeMine(readMine().filter((_, i) => i !== index)); renderMine(); }),
      );
      row.append(main, tools);
      return row;
    }));
  }
  $('listImport').onclick = () => { renderMine(); $('mineDialog').showModal(); };
  $('listSave').onclick = () => {
    const list = active();
    if (!list?.items.length) return toast('Add something to the playlist first.');
    const items = list.items.map(({ url, title, thumb: image }) => ({ url, title, thumb: image }));
    const ok = writeMine([{ name: list.name, items }, ...readMine().filter(l => l.name !== list.name)].slice(0, 20));
    toast(ok ? 'Saved to My playlists on this device' : 'This browser would not save it.');
  };

  /* ---------- Search ---------- */
  function result(item) {
    const row = el('li', 'entry result');
    const main = el('div', 'entry-main');
    main.append(thumb(item), about(item.title || item.url, item.by || serviceOf(item.url)));
    row.append(main, actions(item));
    return row;
  }

  async function search(query) {
    const status = $('searchStatus');
    const out = $('results');
    const youtube = $('searchLink');
    out.replaceChildren();
    youtube.hidden = true;
    $('searchDialog').showModal();
    let url = query;
    if (!/^https?:\/\//i.test(url) && /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(url)) url = `https://${url}`;
    if (/^https?:\/\//i.test(url) && parseSource(url)) {
      status.textContent = '';
      out.append(result({ url, title: '', thumb: '' }));
      return;
    }
    status.textContent = 'Searching YouTube';
    youtube.href = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    try {
      const response = await fetch('/api/search?' + new URLSearchParams({ room: app.roomId, key: app.syncKey, q: query }));
      const body = await response.json();
      if (!response.ok) {
        youtube.hidden = false;
        status.textContent = body.error === 'no-key'
          ? 'Search inside the room is not set up on this server. Find the video on YouTube, copy its link and paste it in the search box.'
          : body.error;
        return;
      }
      status.textContent = body.results.length ? '' : 'Nothing found. Try other words.';
      out.replaceChildren(...body.results.map(result));
    } catch {
      status.textContent = 'Search failed. Check your connection.';
      youtube.hidden = false;
    }
  }

  $('searchForm').addEventListener('submit', event => {
    event.preventDefault();
    const query = $('searchInput').value.trim();
    if (!query) return openSource();
    $('searchInput').value = '';
    $('searchInput').blur();
    search(query);
  });

  const render = () => { renderQueue(); renderHistory(); };

  return {
    render,
    update(next) { data = next; render(); },
    hasNext: () => !!active()?.items.length,
    suggestion(item) {
      const card = el('div', 'suggestion');
      card.append(el('b', '', item.title), el('small', '', serviceOf(item.url)), actions(item, { suggest: false }));
      return card;
    },
  };
}
