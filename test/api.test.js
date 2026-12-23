import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';
import { FetchError } from '../server/fetcher.js';

async function start(fetcher) {
  const store = openDb('memory');
  const app = createApp({ getStore: () => store, fetcher });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, user = 'Sam') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-user': user }, body: body ? JSON.stringify({ user, ...body }) : undefined });
    return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) };
  };
  return { server, call, base };
}

test('import -> approve -> vote, note, review, rank', async (t) => {
  const { server, call, base } = await start(async () => ({ html: '<title>9 Elm St #2 in Astoria, Queens | StreetEasy</title><meta name="description" content="$2,700 1 bed 1 bath">', finalUrl: 'https://streeteasy.com/x' }));
  t.after(() => server.close());
  const board = (await call('POST', '/api/boards', { name: 'Test' })).body;
  const v0 = (await call('GET', `/api/boards/${board.id}/version`)).body.version;

  const imp = await call('POST', `/api/boards/${board.id}/import`, { url: 'https://streeteasy.com/x' });
  assert.equal(imp.status, 201);
  assert.equal(imp.body.status, 'pending');
  assert.equal(imp.body.price, 2700);
  const id = imp.body.id;

  await call('PATCH', `/api/listings/${id}`, { price: 2650, status: 'approved' });
  const manual = (await call('POST', `/api/boards/${board.id}/listings`, { address: '1 Main St, Brooklyn', title: '1 Main St' })).body;

  assert.equal((await call('PUT', `/api/listings/${id}/vote`, { value: 1 })).status, 204);
  await call('PUT', `/api/listings/${id}/vote`, { value: 0 }, 'Alex'); // meh
  await call('PATCH', `/api/listings/${id}`, { stage: 'tour_scheduled', tour_at: '2026-12-20T19:00:00Z', tour_note: 'Meet broker in lobby' });
  assert.equal((await call('PATCH', `/api/listings/${id}`, { stage: 'bogus' })).body.stage, 'tour_scheduled');
  const moved = (await call('PATCH', `/api/listings/${id}`, { tour_note: 'Meet broker in lobby' }, 'Alex')).body;
  assert.equal(moved.stage_by, 'Sam', 'editing other fields keeps who moved the stage');
  assert.ok(moved.stage_at);
  await call('POST', `/api/listings/${id}/comments`, { body: 'Ask about laundry' });
  await call('PUT', `/api/listings/${id}/review`, { rating: 4, body: 'Bright' });
  await call('PUT', `/api/boards/${board.id}/rankings`, { order: [manual.id, id] });

  const s = (await call('GET', `/api/boards/${board.id}`)).body;
  const l = s.listings.find((x) => x.id === id);
  assert.equal(l.status, 'approved');
  assert.equal(l.approved_by, 'Sam');
  assert.equal(l.price, 2650);
  assert.deepEqual(l.votes.map((v) => v.value).sort(), [0, 1]);
  assert.equal(l.stage, 'tour_scheduled');
  assert.equal(new Date(l.tour_at).toISOString(), '2026-12-20T19:00:00.000Z');
  assert.equal(l.tour_note, 'Meet broker in lobby');
  assert.equal(l.comments[0].body, 'Ask about laundry');
  assert.equal(l.reviews[0].rating, 4);
  assert.deepEqual(s.rankings.Sam, [manual.id, id]);
  assert.deepEqual(s.members, ['Sam', 'Alex']); // creator joins first; voting joins Alex
  assert.ok(s.board.version > v0, 'changes bump the version clients poll');

  await call('PATCH', `/api/boards/${board.id}`, { criteria: { price: { weight: 3, must: true, value: 3000 }, dogs: { weight: 9 }, 'bad key': { weight: 1 } } });
  const crit = (await call('GET', `/api/boards/${board.id}`)).body.board.criteria;
  assert.deepEqual(crit, { price: { weight: 3, must: true, value: 3000 }, dogs: { weight: 3, must: false, value: null } });

  // photos: upload bytes, serve them back, link external ones
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const up = await fetch(`${base}/api/listings/${id}/photos`, { method: 'POST', body: png, headers: { 'content-type': 'image/png', 'x-user': 'Sam' } });
  assert.equal(up.status, 201);
  const { src } = await up.json();
  const got = await fetch(base + src);
  assert.equal(got.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), png);
  await call('POST', `/api/listings/${id}/photos`, { urls: ['https://img.example.com/a.jpg', 'https://img.example.com/a.jpg', 'javascript:alert(1)'] });
  const photos = (await call('GET', `/api/boards/${board.id}`)).body.listings.find((x) => x.id === id).photos;
  assert.deepEqual(photos.map((p) => p.src), [src, 'https://img.example.com/a.jpg']);
  const third = await fetch(`${base}/api/listings/${id}/photos`, { method: 'POST', body: png, headers: { 'content-type': 'image/png', 'x-user': 'Sam' } });
  assert.equal(third.status, 409, 'max 2 photos per place');

  // a photo link given when the place is created is a real photo, and deleting it keeps it gone
  const withImg = (await call('POST', `/api/boards/${board.id}/listings`, { title: '9 Elm St', image: 'https://img.example.com/cover.jpg' })).body;
  let pics = (await call('GET', `/api/boards/${board.id}`)).body.listings.find((x) => x.id === withImg.id).photos;
  assert.deepEqual(pics.map((p) => p.src), ['https://img.example.com/cover.jpg']);
  assert.equal((await call('DELETE', `/api/photos/${pics[0].id}`)).status, 204);
  const after = (await call('GET', `/api/boards/${board.id}`)).body.listings.find((x) => x.id === withImg.id);
  assert.equal(after.photos.length, 0);
  assert.equal(after.image, null);

  // board-defined columns + merged per-place values
  await call('PATCH', `/api/boards/${board.id}`, { fields: [{ id: 'commute', label: 'Commute (min)', type: 'number' }, { id: 'bad id!', label: 'x' }, { id: 'lau', label: 'Laundry', type: 'weird' }] });
  await call('PATCH', `/api/listings/${id}`, { extra: { commute: 25 } });
  await call('PATCH', `/api/listings/${id}`, { extra: { lau: 'Basement' } }, 'Alex');
  let st = (await call('GET', `/api/boards/${board.id}`)).body;
  assert.deepEqual(st.board.fields, [{ id: 'commute', label: 'Commute (min)', type: 'number' }, { id: 'lau', label: 'Laundry', type: 'text' }]);
  assert.deepEqual(st.listings.find((x) => x.id === id).extra, { commute: 25, lau: 'Basement' });
  await call('PATCH', `/api/listings/${id}`, { extra: { commute: null } });
  st = (await call('GET', `/api/boards/${board.id}`)).body;
  assert.deepEqual(st.listings.find((x) => x.id === id).extra, { lau: 'Basement' });

  // only the author can delete a note
  const cid = l.comments[0].id;
  assert.equal((await call('DELETE', `/api/comments/${cid}`, null, 'Alex')).status, 403);
  assert.equal((await call('DELETE', `/api/comments/${cid}`, null, 'Sam')).status, 204);
});

test('blocked site returns 422 with blocked flag', async (t) => {
  const { server, call } = await start(async () => { throw new FetchError('streeteasy.com blocked our server', { blocked: true }); });
  t.after(() => server.close());
  const board = (await call('POST', '/api/boards', {})).body;
  const r = await call('POST', `/api/boards/${board.id}/import`, { url: 'https://streeteasy.com/x' });
  assert.equal(r.status, 422);
  assert.equal(r.body.blocked, true);
});

test('server-side fetch refuses private addresses', async () => {
  const { fetchPage } = await import('../server/fetcher.js');
  await assert.rejects(fetchPage('http://127.0.0.1:22/'), /Private network/);
  await assert.rejects(fetchPage('file:///etc/passwd'), /http/);
});

test('finds prefixed database URLs from the Vercel Neon integration', async () => {
  const { databaseUrl } = await import('../server/db.js');
  assert.equal(databaseUrl({ STORAGE_DATABASE_URL: 'pg://a' }), 'pg://a');
  assert.equal(databaseUrl({ DATABASE_URL: 'pg://b', X_POSTGRES_URL: 'pg://c' }), 'pg://b');
  assert.equal(databaseUrl({ DATABASE_URL_UNPOOLED: 'pg://d' }), null);
});


test('importing the same unit again opens the existing place instead of copying it', async (t) => {
  const page = { html: '<title>10 Montieth St #G47 in Bushwick, Brooklyn | StreetEasy</title><meta name="description" content="$2,840 studio 1 bath">', finalUrl: 'https://streeteasy.com/a' };
  const { server, call } = await start(async () => page);
  t.after(() => server.close());
  const board = (await call('POST', '/api/boards', { name: 'Dupes' })).body;
  const first = await call('POST', `/api/boards/${board.id}/import`, { url: 'https://streeteasy.com/a' });
  assert.equal(first.status, 201);
  // Same unit through a different link (another site) is caught by address + unit.
  page.finalUrl = 'https://renthop.com/b';
  const again = await call('POST', `/api/boards/${board.id}/import`, { url: 'https://renthop.com/b' });
  assert.equal(again.status, 200);
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.existing.id, first.body.id);
  const state = (await call('GET', `/api/boards/${board.id}`)).body;
  assert.equal(state.listings.length, 1);
});

test('map pins: geocode endpoint fills lat/lng once, and an address change clears it', async (t) => {
  const store = openDb('memory');
  const asked = [];
  const app = createApp({ getStore: () => store, fetcher: async () => ({ html: '', finalUrl: 'https://x.com' }), geocoder: async (q) => { asked.push(q); return /nowhere/i.test(q) ? null : { lat: 40.69, lng: -73.94 }; } });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-user': 'Sam' }, body: body ? JSON.stringify({ user: 'Sam', ...body }) : undefined });
    return res.json().catch(() => null);
  };
  const board = await call('POST', '/api/boards', { name: 'Map' });
  const a = await call('POST', `/api/boards/${board.id}/listings`, { address: '210 Clarkson Avenue #231', neighborhood: 'Flatbush, Brooklyn' });
  await call('POST', `/api/boards/${board.id}/listings`, { title: 'Cute loft' });
  const r = await call('POST', `/api/boards/${board.id}/geocode`);
  assert.equal(r.remaining, 0);
  assert.deepEqual(asked, ['210 Clarkson Avenue, Flatbush, Brooklyn']);
  let st = await call('GET', `/api/boards/${board.id}`);
  const got = st.listings.find((l) => l.id === a.id);
  assert.equal(got.lat, 40.69);
  assert.equal(st.listings.find((l) => l.id !== a.id).lat, null, 'no street number: no lookup, no pin');
  await call('POST', `/api/boards/${board.id}/geocode`);
  assert.equal(asked.length, 1, 'looked up once');
  await call('PATCH', `/api/listings/${a.id}`, { address: '1 Nowhere Rd' });
  st = await call('GET', `/api/boards/${board.id}`);
  assert.equal(st.listings.find((l) => l.id === a.id).lat, null);
  await call('POST', `/api/boards/${board.id}/geocode`);
  assert.equal(asked.length, 2);
});

test('feedback is saved and emailed to the owner, and a mail failure does not lose it', async (t) => {
  const store = openDb('memory');
  const sent = [];
  let fail = false;
  const app = createApp({ getStore: () => store, feedbackAlert: async (m) => { if (fail) throw new Error('smtp down'); sent.push(m); } });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (text) => fetch(base + '/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': 'Sam' }, body: JSON.stringify({ user: 'Sam', text, page: '/b/x' }) });
  assert.equal((await post('The map is great')).status, 201);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, 'The map is great');
  assert.equal(sent[0].user, 'Sam');
  fail = true;
  assert.equal((await post('Second note')).status, 201);
  process.env.FEEDBACK_KEY = 'k1';
  const all = await (await fetch(base + '/api/feedback?key=k1')).json();
  delete process.env.FEEDBACK_KEY;
  assert.equal(all.length, 2);
});
