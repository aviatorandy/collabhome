import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';
import { FetchError } from '../server/fetcher.js';
import { cleanVision } from '../server/vision.js';

async function start(fetcher, vision = null) {
  const store = openDb('memory');
  const app = createApp({ getStore: () => store, fetcher, vision });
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

test('screenshot import: photo saved, details read when vision is on', async (t) => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a1a4a3e40000000049454e44ae426082', 'hex');
  let seen;
  const { server, call, base } = await start(undefined, async (buf, mime) => {
    seen = { len: buf.length, mime };
    return cleanVision({ is_listing: true, title: '', address: '12 Oak St, Brooklyn, NY', unit: '3R', neighborhood: 'Bushwick', price: 2950, beds: 2, baths: 1, sqft: 0, url: '', available: '', no_fee: true, amenities: ['Dogs allowed', 'Spaceship'], description: '' });
  });
  t.after(() => server.close());
  const board = (await call('POST', '/api/boards', { name: 'S' })).body;
  const shot = (body, type = 'image/png') => fetch(`${base}/api/boards/${board.id}/screenshot`, { method: 'POST', body, headers: { 'content-type': type, 'x-user': 'Sam' } });

  const res = await shot(png);
  assert.equal(res.status, 201);
  const l = await res.json();
  assert.deepEqual(seen, { len: png.length, mime: 'image/png' });
  assert.equal(l.status, 'pending');
  assert.equal(l.price, 2950);
  assert.equal(l.title, '12 Oak St');
  assert.deepEqual(l.amenities, ['Dogs allowed']);
  const state = (await call('GET', `/api/boards/${board.id}`)).body;
  assert.equal(state.listings[0].photos.length, 1);
  assert.equal((await shot(Buffer.from('hi'), 'text/plain')).status, 400);
});

test('screenshot import without vision still saves the photo', async (t) => {
  const { server, call, base } = await start(undefined, null);
  t.after(() => server.close());
  const board = (await call('POST', '/api/boards', { name: 'S' })).body;
  const res = await fetch(`${base}/api/boards/${board.id}/screenshot`, { method: 'POST', body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), headers: { 'content-type': 'image/jpeg', 'x-user': 'Sam' } });
  assert.equal(res.status, 201);
  const l = await res.json();
  assert.match(l.import_note, /not set up/);
  const state = (await call('GET', `/api/boards/${board.id}`)).body;
  assert.equal(state.listings[0].photos.length, 1);
});
