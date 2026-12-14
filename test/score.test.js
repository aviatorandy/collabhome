import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankListings, fitScore } from '../public/score.js';

const L = (id, o = {}) => ({ id, votes: [], reviews: [], amenities: [], ...o });
const up = (user) => ({ user, value: 1 });
const down = (user) => ({ user, value: -1 });

test('a place everyone thumbs-up (a Match) ranks first', () => {
  const ls = [L(1, { votes: [up('A')] }), L(2, { votes: [up('A'), up('B')] }), L(3, { votes: [up('A'), down('B')] })];
  const r = rankListings(ls, { criteria: {}, members: ['A', 'B'], rankings: {} });
  assert.deepEqual(r.map((x) => x.l.id), [2, 1, 3]);
  assert.equal(r[0].match, true);
  assert.deepEqual(r[1].waitingOn, ['B']);
});

test('one person alone never makes a Match', () => {
  const r = rankListings([L(1, { votes: [up('A')] })], { criteria: {}, members: ['A'], rankings: {} });
  assert.equal(r[0].match, false);
});

test('criteria: cheaper and dog-friendly wins; must-have failures sink', () => {
  const ls = [
    L(1, { price: 4000, amenities: ['Dogs allowed'] }),
    L(2, { price: 3000, amenities: ['Dogs allowed'] }),
    L(3, { price: 2500, amenities: ['No pets'] }),
  ];
  const criteria = { price: { weight: 3 }, dogs: { weight: 3, must: true } };
  const r = rankListings(ls, { criteria, members: [], rankings: {} });
  assert.deepEqual(r.map((x) => x.l.id), [2, 1, 3]);
  assert.deepEqual(r[2].fails, ['Dogs allowed']);
});

test('budget must-have uses the threshold; unknown values are neutral, not failures', () => {
  const ls = [L(1, { price: 3200 }), L(2, { price: 2800 }), L(3, {})];
  const f = fitScore(ls[0], { price: { weight: 1, must: true, value: 3000 } }, ls);
  assert.deepEqual(f.fails, ['Max $/mo $3,000']);
  const unknown = fitScore(ls[2], { price: { weight: 1, must: true, value: 3000 } }, ls);
  assert.deepEqual(unknown.fails, []);
  assert.equal(unknown.fit, 50);
});

test('drag rankings feed group opinion', () => {
  const ls = [L(1), L(2)];
  const r = rankListings(ls, { criteria: {}, members: ['A', 'B'], rankings: { A: [2, 1], B: [2, 1] } });
  assert.equal(r[0].l.id, 2);
  assert.equal(r[0].avgPos, 1);
});

test('meh counts as voted but blocks a Match; passed places sink', () => {
  const ls = [L(1, { votes: [up('A'), { user: 'B', value: 0 }] }), L(2, { stage: 'passed', votes: [up('A'), up('B')] }), L(3)];
  const r = rankListings(ls, { criteria: {}, members: ['A', 'B'], rankings: {} });
  assert.equal(r[0].l.id, 1);
  assert.equal(r[0].match, false);
  assert.deepEqual(r[0].waitingOn, []);
  assert.equal(r.at(-1).l.id, 2);
});
