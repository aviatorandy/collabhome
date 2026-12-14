import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findDupes, buildingKey, unitKey } from '../public/dedupe.js';

test('address and unit normalize', () => {
  assert.equal(buildingKey('206 Scholes Street, Apt 3B, Brooklyn, NY'), '206 scholes st');
  assert.equal(buildingKey('206 Scholes St #3B'), '206 scholes st');
  assert.equal(buildingKey('812 Riverside Drive #57A'), '812 riverside dr');
  assert.equal(buildingKey('330 East 38th Street'), '330 e 38 st');
  assert.equal(buildingKey('Sunny loft in Bushwick'), null);
  assert.equal(unitKey({ unit: '#3b' }), '3B');
  assert.equal(unitKey({ address: '206 Scholes St Apt. 3B' }), '3B');
  assert.equal(unitKey({ title: '206 Scholes St' }), null);
});

test('same unit, other unit, unit unknown, same link', () => {
  const board = [
    { id: 1, title: '206 Scholes St #3B', address: '206 Scholes Street, Brooklyn, NY', url: 'https://www.apartments.com/206-scholes/abc/' },
    { id: 2, title: '206 Scholes St', unit: '5A' },
    { id: 3, title: '131 Eldridge St' },
  ];
  const same = findDupes({ address: '206 Scholes St, Apt 3B, Brooklyn' }, board);
  assert.equal(same.same.id, 1);
  assert.deepEqual(same.building.map((l) => l.id), [2]);
  assert.equal(findDupes({ title: '206 Scholes St #7C' }, board).same, null);
  assert.deepEqual(findDupes({ title: '206 Scholes St #7C' }, board).building.map((l) => l.id), [1, 2]);
  assert.equal(findDupes({ title: '206 Scholes St' }, board).maybe.id, 1);
  assert.deepEqual(findDupes({ title: '206 Scholes St' }, board).maybes.map((l) => l.id), [1, 2], 'no unit: every unit there is a candidate');
  assert.equal(findDupes({ title: 'Nice 1BR', url: 'https://apartments.com/206-scholes/abc?utm=x' }, board).same.id, 1);
  assert.equal(findDupes(board[0], board).same, null, 'a place never matches itself');
  assert.equal(findDupes({ title: '131 Eldridge St' }, board).maybe.id, 3);
});
