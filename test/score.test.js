import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankListings, fitScore, amenityState, setAmenities } from '../public/score.js';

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
  assert.deepEqual(r[2].fails, ['No pets']);
});

test('budget must-have uses the threshold; unknown values are neutral, not failures', () => {
  const ls = [L(1, { price: 3200 }), L(2, { price: 2800 }), L(3, {})];
  const f = fitScore(ls[0], { price: { weight: 1, must: true, value: 3000 } }, ls);
  assert.deepEqual(f.fails, ['$3,200 (max $3,000)']);
  const unknown = fitScore(ls[2], { price: { weight: 1, must: true, value: 3000 } }, ls);
  assert.deepEqual(unknown.fails, []);
  assert.deepEqual(unknown.checks, ['Low price']);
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

test('key amenities: yes/no/unknown chips round-trip, shared pet labels split', () => {
  const l = L(1, { amenities: ['Pets allowed', 'Pool', 'Dishwasher'] });
  assert.equal(amenityState(l, 'dogs'), true);
  assert.equal(amenityState(l, 'cats'), true);
  assert.equal(amenityState(l, 'laundry'), null);
  const next = setAmenities(l.amenities, { dogs: false, laundry: true, dishwasher: null });
  assert.deepEqual(next.sort(), ['Cats allowed', 'In-unit laundry', 'No dogs', 'Pool']);
  const r = fitScore(L(2, { amenities: next }), { dogs: { must: true }, ac: { must: true } }, []);
  assert.deepEqual(r.fails, ['No dogs']);
  assert.deepEqual(r.checks, ['Central A/C']);
});

test('group size must-have rules out places that allow fewer people', () => {
  const ls = [L(1, { max_occupants: 1 }), L(2, { max_occupants: 4 }), L(3, {})];
  const crit = { people: { must: true, value: 3 } };
  assert.deepEqual(fitScore(ls[0], crit, ls).fails, ["Max 1 person (we're 3)"]);
  assert.deepEqual(fitScore(ls[1], crit, ls).fails, []);
  assert.deepEqual(fitScore(ls[2], crit, ls).checks, ['Max people allowed']);
});

test('max people: 2+, no max (0) and N/A (99) never rule a place out', () => {
  const crit = { people: { must: true, value: 3 } };
  for (const v of [0, 2, 99]) {
    const r = fitScore(L(1, { max_occupants: v }), crit, []);
    assert.deepEqual(r.fails, []);
    assert.deepEqual(r.checks, []);
  }
});

test('all utilities included counts for each utility', () => {
  const l = L(1, { amenities: ['All utilities included'] });
  assert.equal(amenityState(l, 'heat'), true);
  assert.equal(amenityState(l, 'internet'), true);
  assert.deepEqual(setAmenities(l.amenities, { internet: false }).sort(), ['Electric included', 'Gas included', 'Heat & hot water included', 'Internet not included']);
});

test('income, move-in date and lease must-haves give readable reasons', () => {
  const crit = { income: { must: true, value: 80000 }, movein: { must: true, value: 20270115 }, lease: { must: true, value: 12 } };
  const r = fitScore(L(1, { price: 2300, available: '2027-02-01', lease_months: 24 }), crit, []);
  assert.deepEqual(r.fails, ['Needs $92,000/yr income (we have $80,000)', 'Available Feb 1, 2027 (we move Jan 15, 2027)', '24-month lease (max 12)']);
  const ok = fitScore(L(2, { price: 1800, income_x: 40, available: '2027-01-01', lease_months: 12 }), crit, []);
  assert.deepEqual(ok.fails, []);
});
