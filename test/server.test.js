'use strict';
const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');

Object.assign(process.env, { HOST_GRACE_MS: '150', MAX_PARTICIPANTS: '3', TURN_URLS: 'turn:turn.example:3478', TURN_SECRET: 'test-secret' });
const { server } = require('../server');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let url;
const open = new Set();

test.before(() => new Promise(done => server.listen(0, () => { url = `ws://localhost:${server.address().port}`; done(); })));
test.after(() => { for (const c of open) c.ws.terminate(); server.close(); });

async function client(room, id, extra = {}) {
  const ws = new WebSocket(url);
  const c = { ws, messages: [], send: m => ws.send(JSON.stringify(m)), last: type => c.messages.filter(m => m.type === type).at(-1) };
  open.add(c);
  ws.on('message', d => c.messages.push(JSON.parse(d)));
  await new Promise(r => ws.on('open', r));
  c.send({ type: 'join', room, clientId: `client-${id}-0000`, name: id, ...extra });
  await sleep(60);
  return c;
}
const close = async c => { c.ws.close(); await sleep(50); };

test('first person hosts, guests cannot control playback', async () => {
  const host = await client('room0001', 'a');
  const guest = await client('room0001', 'b');
  assert.equal(host.last('welcome').isHost, true);
  assert.equal(guest.last('welcome').isHost, false);
  guest.send({ type: 'load', url: 'https://example.com/a.mp4' });
  await sleep(50);
  assert.equal(guest.last('state').state.url, '');
  assert.ok(guest.last('denied'));

  host.send({ type: 'load', url: 'https://example.com/a.mp4' });
  host.send({ type: 'play', url: 'https://example.com/a.mp4', time: 10 });
  await sleep(300);
  const late = await client('room0001', 'c');
  const { state } = late.last('welcome');
  assert.equal(state.playing, true);
  assert.ok(state.time > 10.2 && state.time < 11.5, `late join position ${state.time}`);
});

test('reports only reach the room when something changed', async () => {
  const host = await client('room0002', 'a');
  const guest = await client('room0002', 'b');
  const movie = 'https://example.com/a.mp4';
  host.send({ type: 'load', url: movie });
  host.send({ type: 'play', url: movie, time: 0 });
  await sleep(100);
  const count = () => guest.messages.filter(m => m.type === 'state').length;
  const before = count();
  host.send({ type: 'tick', url: movie, time: 0.1, stalled: false });
  await sleep(50);
  assert.equal(count(), before);
  host.send({ type: 'tick', url: movie, time: 0.15, stalled: true });
  await sleep(200);
  assert.equal(guest.last('state').state.stalled, true);
});

test('a dropped host freezes playback, then hands over', async () => {
  const host = await client('room0003', 'a');
  const guest = await client('room0003', 'b');
  host.send({ type: 'load', url: 'https://example.com/a.mp4' });
  host.send({ type: 'play', url: 'https://example.com/a.mp4', time: 5 });
  await sleep(50);
  await close(host);
  assert.equal(guest.last('state').state.playing, false);
  assert.notEqual(guest.last('host')?.you, true);
  await sleep(200);
  assert.equal(guest.last('host').you, true);
});

test('the creator reclaims control with the owner key', async () => {
  const host = await client('room0004', 'a');
  const key = host.last('welcome').ownerKey;
  const guest = await client('room0004', 'b');
  assert.equal(guest.last('welcome').ownerKey, null);
  host.send({ type: 'leave' });
  await sleep(80);
  assert.equal(guest.last('host').you, true);
  const back = await client('room0004', 'z', { ownerKey: key });
  assert.equal(back.last('welcome').isHost, true);
  assert.equal(guest.last('host').you, false);
});

test('a room everyone dropped out of still gets a host', async () => {
  const host = await client('room0005', 'a');
  await close(host);
  const other = await client('room0005', 'b');
  await sleep(200);
  assert.equal(other.last('host')?.you, true);
});

test('room limit, unknown codes, signalling and TURN credentials', async () => {
  const a = await client('room0006', 'a');
  const b = await client('room0006', 'b');
  const c = await client('room0006', 'c');
  const d = await client('room0006', 'd');
  assert.equal(d.last('error').code, 'room-full');
  assert.equal((await client('nothere1', 'x', { mustExist: true })).last('error').code, 'no-room');
  a.send({ type: 'signal', to: 'client-b-0000', data: { candidate: 1 } });
  await sleep(50);
  assert.equal(b.last('signal').from, 'client-a-0000');
  assert.equal(c.last('signal'), undefined);
  const turn = a.last('welcome').iceServers.find(s => s.credential);
  assert.match(turn.username, /^\d+:showroom$/);
});

test('the extension acts only with its owner’s key and rights', async () => {
  const host = await client('room0007', 'a');
  const guest = await client('room0007', 'b');
  const attach = async key => {
    const ws = new WebSocket(url);
    const c = { ws, messages: [], send: m => ws.send(JSON.stringify(m)), last: t => c.messages.filter(m => m.type === t).at(-1) };
    open.add(c);
    ws.on('message', d => c.messages.push(JSON.parse(d)));
    await new Promise(r => ws.on('open', r));
    c.send({ type: 'companion', room: 'room0007', key });
    await sleep(60);
    return c;
  };
  assert.ok((await attach('wrong-key')).last('error'));
  const guestExt = await attach(guest.last('welcome').syncKey);
  guestExt.send({ type: 'load', url: 'sync:nope' });
  await sleep(50);
  assert.equal(guest.last('state'), undefined);

  const hostExt = await attach(host.last('welcome').syncKey);
  hostExt.send({ type: 'load', url: 'sync:film', meta: { duration: 600, title: 'A film' } });
  hostExt.send({ type: 'play', url: 'sync:film', time: 30 });
  await sleep(60);
  assert.equal(guest.last('state').state.meta.title, 'A film');
  assert.equal(guestExt.last('state').state.playing, true);
  host.send({ type: 'seek', url: 'sync:film', time: 300 });
  await sleep(60);
  assert.equal(hostExt.last('state').own, false);
  assert.ok(hostExt.last('state').state.time >= 300);
  await close(hostExt);
  assert.equal(guest.last('state').state.playing, false);
});
