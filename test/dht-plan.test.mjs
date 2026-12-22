import test from 'node:test';
import assert from 'node:assert/strict';
import { planWalk } from '../tools/dht/plan.mjs';

const hour = 3600000;
const now = 1_800_000_000_000;
const hash = (n) => String(n).padStart(40, '0');

test('planWalk walks at-risk hashes first, whatever their position in the catalogue', () => {
  const hashes = [hash(1), hash(2), hash(3), hash(4)];
  const seeders = new Map([[hash(1), 40], [hash(2), 0], [hash(3), 12], [hash(4), 1]]);
  const plan = planWalk({ hashes, seeders, now });
  assert.deepEqual(plan.todo.slice(0, 2).sort(), [hash(2), hash(4)].sort());
  assert.equal(plan.risky, 2);
  assert.equal(plan.total, 4);
});

test('planWalk re-measures at-risk hashes sooner than well-seeded ones', () => {
  const hashes = [hash(1), hash(2)];
  const seeders = new Map([[hash(1), 50], [hash(2), 0]]);
  // Eight hours ago: past the at-risk window, inside the ordinary one.
  const results = {
    [hash(1)]: { peers: 20, at: now - 8 * hour },
    [hash(2)]: { peers: 0, at: now - 8 * hour },
  };
  const plan = planWalk({ hashes, seeders, results, now });
  assert.deepEqual(plan.todo, [hash(2)]);
  assert.equal(plan.carried, 1);
});

test('planWalk walks the least recently measured first within a class', () => {
  const hashes = [hash(1), hash(2), hash(3)];
  const seeders = new Map([[hash(1), 0], [hash(2), 0], [hash(3), 0]]);
  const results = {
    [hash(1)]: { peers: 1, at: now - 10 * hour },
    [hash(2)]: { peers: 1, at: now - 30 * hour },
    [hash(3)]: { peers: 1, at: now - 7 * hour },
  };
  const plan = planWalk({ hashes, seeders, results, now });
  assert.deepEqual(plan.todo, [hash(2), hash(1), hash(3)]);
});

test('planWalk restricts to at-risk for a partial run and honours a limit', () => {
  const hashes = [hash(1), hash(2), hash(3), hash(4)];
  const seeders = new Map([[hash(1), 30], [hash(2), 0], [hash(3), 2], [hash(4), 40]]);
  const onlyRisk = planWalk({ hashes, seeders, now, only: 'at-risk' });
  assert.deepEqual(onlyRisk.todo.sort(), [hash(2), hash(3)].sort());
  assert.equal(onlyRisk.risky, 2);
  const limited = planWalk({ hashes, seeders, now, limit: 1 });
  assert.equal(limited.todo.length, 1);
  // The limit is applied after ordering, so it takes the first risky hash.
  assert.equal(limited.todo[0], hash(2));
  assert.equal(limited.total, 4);
});

test('planWalk treats a hash with no seeder report as at risk, and an empty run as empty', () => {
  const hashes = [hash(1), hash(2)];
  const seeders = new Map([[hash(1), 9]]);
  const plan = planWalk({ hashes, seeders, now });
  // No count known is closer to "perhaps dead" than to "busy".
  assert.equal(plan.todo[0], hash(2));
  assert.deepEqual(planWalk({ hashes: [], seeders: new Map(), now }).todo, []);
});
