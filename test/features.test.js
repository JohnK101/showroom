'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'showroom-'));
Object.assign(process.env, { DATA_DIR: dir, TITLE_LOOKUP: '0', UPLOAD_MAX_MB: '1' });
const { server, rooms } = require('../server');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let base;
const open = new Set();
test.before(() => new Promise(done => server.listen(0, () => { base = `localhost:${server.address().port}`; done(); })));
test.after(() => { for (const ws of open) ws.terminate(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

async function client(room, id, extra = {}) {
  const ws = new WebSocket(`ws://${base}`);
  open.add(ws);
  const c = { ws, messages: [], send: m => ws.send(JSON.stringify(m)), last: t => c.messages.filter(m => m.type === t).at(-1) };
  ws.on('message', d => c.messages.push(JSON.parse(d)));
  await new Promise(r => ws.on('open', r));
  c.send({ type: 'join', room, clientId: `client-${id}-0000`, userKey: `user-${id}-000000`, name: id, ...extra });
  await sleep(60);
  return c;
}
const act = async (c, message) => { c.send(message); await sleep(50); };
const list = c => c.last('library').library.playlists[0];
const movie = n => `https://example.com/${n}.mp4`;

test('playlist: add, play, autoplay next, history', async () => {
  const host = await client('feat0001', 'a');
  const guest = await client('feat0001', 'b');
  await act(guest, { type: 'pl:add', url: movie('one') });
  await act(guest, { type: 'pl:add', url: movie('two') });
  assert.equal(list(host).items.length, 2);
  await act(guest, { type: 'pl:play', list: 'main', item: list(host).items[0].id });
  assert.ok(guest.last('denied'));
  await act(host, { type: 'pl:play', list: 'main', item: list(host).items[0].id });
  const { state } = guest.last('state');
  assert.equal(state.url, movie('one'));
  assert.equal(state.autostart, true);
  await act(guest, { type: 'ended', mediaId: state.mediaId });
  assert.equal(guest.last('state').state.url, movie('one'), 'only the host reports the end');
  await act(host, { type: 'ended', mediaId: state.mediaId });
  await act(host, { type: 'ended', mediaId: state.mediaId }); // a repeat must not skip
  assert.equal(guest.last('state').state.url, movie('two'));
  assert.deepEqual(guest.last('library').library.history.map(h => h.url), [movie('two'), movie('one')]);
});

test('voting plays the most wanted and removes it', async () => {
  const host = await client('feat0002', 'a');
  const guest = await client('feat0002', 'b');
  await act(host, { type: 'pl:add', url: movie('one') });
  await act(host, { type: 'pl:add', url: movie('two') });
  await act(host, { type: 'pl:update', list: 'main', mode: 'voting' });
  await act(guest, { type: 'pl:vote', list: 'main', item: list(host).items[1].id });
  assert.equal(list(guest).items[1].voted, true);
  assert.equal(list(host).items[1].voted, false);
  await act(host, { type: 'next' });
  assert.equal(guest.last('state').state.url, movie('two'));
  assert.deepEqual(list(guest).items.map(i => i.url), [movie('one')]);
});

test('owner can open up controls; moderators, removal and bans', async () => {
  const host = await client('feat0003', 'a');
  const guest = await client('feat0003', 'b');
  const third = await client('feat0003', 'c');
  await act(guest, { type: 'settings', perms: { player: 'member' } });
  assert.ok(guest.last('denied'));
  await act(host, { type: 'settings', perms: { player: 'member' } });
  await act(guest, { type: 'load', url: movie('guest') });
  assert.equal(host.last('state').state.url, movie('guest'));
  assert.equal(host.last('state').by, 'client-b-0000');

  await act(third, { type: 'moderate', id: 'client-b-0000', action: 'ban' });
  assert.ok(third.last('denied'));
  await act(host, { type: 'moderate', id: 'client-b-0000', action: 'mod' });
  assert.equal(third.last('people').people.find(p => p.name === 'b').role, 'moderator');
  await act(guest, { type: 'moderate', id: 'client-a-0000', action: 'remove' });
  assert.equal(host.ws.readyState, WebSocket.OPEN, 'a moderator cannot remove the owner');
  await act(host, { type: 'moderate', id: 'client-c-0000', action: 'ban' });
  assert.equal(third.last('error').code, 'removed');
  const again = await client('feat0003', 'c');
  assert.equal(again.last('error').code, 'banned');
});

test('chat permission, suggestions and rename', async () => {
  const host = await client('feat0004', 'a');
  const guest = await client('feat0004', 'b');
  await act(guest, { type: 'suggest', url: movie('idea') });
  assert.equal(host.last('chat').entry.suggestion.url, movie('idea'));
  await act(guest, { type: 'rename', name: 'Bee' });
  assert.ok(host.last('people').people.some(p => p.name === 'Bee'));
  await act(host, { type: 'settings', perms: { chat: 'owner' } });
  await act(guest, { type: 'chat', text: 'hello' });
  assert.ok(guest.last('denied'));
});

test('uploads need a member key, serve byte ranges and refuse other types', async () => {
  const host = await client('feat0005', 'a');
  const key = host.last('welcome').syncKey;
  const post = (name, body, k = key) => fetch(`http://${base}/upload?${new URLSearchParams({ room: 'feat0005', key: k, name })}`, { method: 'POST', body });
  assert.equal((await post('a.mov', 'abcdefghij', 'nope')).status, 403);
  assert.equal((await post('a.html', '<b>')).status, 415);
  assert.equal((await post('big.mp4', Buffer.alloc(1024 * 1024 + 1))).status, 413);
  const res = await post('My clip.mov', 'abcdefghij');
  assert.equal(res.status, 200);
  const { path: where } = await res.json();
  const part = await fetch(`http://${base}${where}`, { headers: { Range: 'bytes=2-4' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-type'), 'video/mp4');
  assert.equal(await part.text(), 'cde');
  assert.equal((await fetch(`http://${base}/media/feat0005/..%2F..%2Frooms.json`)).status, 404);
});

test('a kept room is written to disk', async () => {
  const host = await client('feat0006', 'a');
  await act(host, { type: 'settings', saved: true, title: 'Friday night', accent: 'blue' });
  await sleep(700);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'rooms.json'), 'utf8'));
  assert.equal(saved.find(r => r.id === 'feat0006').title, 'Friday night');
  assert.equal(rooms.get('feat0006').accent, 'blue');
});
