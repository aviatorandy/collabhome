import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';

async function start() {
  const store = openDb('memory');
  const app = createApp({ getStore: () => store });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  // A "person": keeps their own cookie, like a browser.
  const person = (name) => {
    let cookie = '';
    const call = async (method, path, body) => {
      const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-user': name || '', cookie }, body: body ? JSON.stringify(body) : undefined });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) };
    };
    call.signIn = async (email, useLink) => {
      const s = await call('POST', '/api/auth/start', { email });
      assert.equal(s.status, 200);
      const v = await call('POST', '/api/auth/verify', useLink ? { token: s.body.dev.token } : { email, code: s.body.dev.code });
      assert.equal(v.status, 200);
      if (name) await call('PATCH', '/api/me', { name });
      return v.body.user;
    };
    return call;
  };
  return { server, person };
}

test('sign in with code or link; wrong codes fail', async (t) => {
  const { server, person } = await start();
  t.after(() => server.close());
  const a = person('Andy');
  const s = await a('POST', '/api/auth/start', { email: 'Andy@Example.com' });
  assert.equal((await a('POST', '/api/auth/verify', { email: 'andy@example.com', code: '000000' === s.body.dev.code ? '111111' : '000000' })).status, 400);
  assert.equal((await a('POST', '/api/auth/verify', { email: 'andy@example.com', code: s.body.dev.code })).status, 200);
  assert.equal((await a('POST', '/api/auth/verify', { email: 'andy@example.com', code: s.body.dev.code })).status, 400, 'codes work once');
  await a('PATCH', '/api/me', { name: 'Andy' });
  assert.equal((await a('GET', '/api/me')).body.user.email, 'andy@example.com');
  const b = person('Bo');
  await b.signIn('bo@example.com', true);
  assert.equal((await b('GET', '/api/me')).body.user.name, 'Bo');
  await b('POST', '/api/auth/logout');
  assert.equal((await b('GET', '/api/me')).body.user, null);
});

test('owner, editor, viewer and strangers', async (t) => {
  const { server, person } = await start();
  t.after(() => server.close());
  const owner = person('Andy'); await owner.signIn('andy@example.com');
  const board = (await owner('POST', '/api/boards', { name: 'Brooklyn' })).body;
  const st = (await owner('GET', `/api/boards/${board.id}`)).body;
  assert.equal(st.access.role, 'owner');
  assert.ok(st.access.invite);
  assert.equal(st.board.invite_token, undefined, 'token never leaks in the board row');
  assert.deepEqual((await owner('GET', '/api/me')).body.boards.map((b) => b.role), ['owner']);

  // A stranger with the plain link can look but not touch.
  const stranger = person('Zed');
  const seen = (await stranger('GET', `/api/boards/${board.id}`)).body;
  assert.equal(seen.access.invite, null);
  const add = await stranger('POST', `/api/boards/${board.id}/listings`, { title: 'x' });
  assert.equal(add.status, 403);
  assert.equal(add.body.needLogin, true);

  // Invite link makes a signed-in person an editor.
  const sam = person('Sam'); await sam.signIn('sam@example.com');
  assert.equal((await sam('POST', `/api/boards/${board.id}/members`, { invite: 'wrong' })).status, 403);
  assert.equal((await sam('POST', `/api/boards/${board.id}/members`, { invite: st.access.invite })).status, 204);
  const l = (await sam('POST', `/api/boards/${board.id}/listings`, { title: '9 Elm' })).body;
  assert.equal(l.added_by, 'Sam');
  assert.equal((await sam('PUT', `/api/listings/${l.id}/vote`, { value: 1 })).status, 204);

  // Only the owner changes roles. A viewer can't edit.
  assert.equal((await sam('PATCH', `/api/boards/${board.id}/members/Andy`, { role: 'viewer' })).status, 403);
  assert.equal((await owner('PATCH', `/api/boards/${board.id}/members/Sam`, { role: 'viewer' })).status, 204);
  assert.equal((await sam('PUT', `/api/listings/${l.id}/vote`, { value: -1 })).status, 403);
  assert.equal((await owner('PATCH', `/api/boards/${board.id}/members/Andy`, { role: 'viewer' })).status, 400, 'owner can’t demote themselves');

  // Hand over ownership.
  assert.equal((await owner('PATCH', `/api/boards/${board.id}/members/Sam`, { role: 'owner' })).status, 204);
  const people = (await owner('GET', `/api/boards/${board.id}`)).body.access.people;
  assert.deepEqual(people.map((p) => [p.name, p.role]), [['Andy', 'editor'], ['Sam', 'owner']]);
  assert.equal((await sam('DELETE', `/api/boards/${board.id}/members/Andy`)).status, 204);
  assert.equal((await owner('POST', `/api/boards/${board.id}/listings`, { title: 'y' })).status, 403, 'removed people lose edit');
});

test('an open board keeps working until someone protects it; renaming carries votes', async (t) => {
  const { server, person } = await start();
  t.after(() => server.close());
  const guest = person('Andy');
  const board = (await guest('POST', '/api/boards', { name: 'Old board' })).body;
  const l = (await guest('POST', `/api/boards/${board.id}/listings`, { title: '1 Main' })).body;
  await guest('PUT', `/api/listings/${l.id}/vote`, { value: 1 });
  assert.equal((await guest('GET', `/api/boards/${board.id}`)).body.access.owned, false);

  const andy = person('Andy'); await andy.signIn('andy@example.com');
  assert.equal((await andy('POST', `/api/boards/${board.id}/claim`)).status, 204);
  assert.equal((await andy('POST', `/api/boards/${board.id}/claim`)).status, 409);
  assert.equal((await guest('PUT', `/api/listings/${l.id}/vote`, { value: -1 })).status, 403, 'name-only guests are view-only now');

  await andy('PATCH', '/api/me', { name: 'Andrew' });
  const s = (await andy('GET', `/api/boards/${board.id}`)).body;
  assert.deepEqual(s.members, ['Andrew']);
  assert.deepEqual(s.listings[0].votes.map((v) => [v.user, v.value]), [['Andrew', 1]]);
  assert.equal(s.listings[0].added_by, 'Andrew');
});
