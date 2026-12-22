import test from 'node:test';
import assert from 'node:assert/strict';
import { allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';

const store = () => {
  const map = new Map();
  return { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v), map };
};

test('read limit allows a working session and stops a flood', async () => {
  const cache = store();
  const ip = '203.0.113.9';
  // A realistic burst of navigation stays well inside the burst window.
  for (let i = 0; i < 10; i++) {
    const gate = await allowRead(cache, ip, 1000 + i * 400);
    assert.equal(gate.ok, true);
  }
  // Faster than the burst window allows: blocked, with a retry time.
  let blocked;
  for (let i = 0; i < 15; i++) blocked = await allowRead(cache, ip, 6000 + i * 100);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.retryAfter, 4);
  assert.equal(blocked.remaining, 0);
  // A different address is unaffected.
  assert.equal((await allowRead(cache, '203.0.113.10', 7000)).ok, true);
});

test('the hourly cap returns 429 guidance past the limit and resets on the hour', async () => {
  const cache = store();
  const ip = '203.0.113.11';
  const hour = 3600000;
  // Thirty batches of twenty, two minutes apart: a heavy but honest session
  // that reaches the hourly cap inside a single hour.
  let gate;
  for (let batch = 0; batch < 30; batch++) {
    for (let i = 0; i < 20; i++) {
      gate = await allowRead(cache, ip, batch * 120000 + i * 100);
      assert.equal(gate.ok, true, `batch ${batch} request ${i}`);
    }
  }
  assert.equal(gate.remaining, 0);
  gate = await allowRead(cache, ip, 29 * 120000 + 2100);
  assert.equal(gate.ok, false);
  assert.ok(gate.retryAfter > 0 && gate.retryAfter <= 3600);
  // The next hour starts clean for the same address.
  gate = await allowRead(cache, ip, hour * 2);
  assert.equal(gate.ok, true);
  assert.equal(gate.remaining, READ_LIMITS.hourly - 1);
});

test('the limiter fails open: no cache, no address, or a broken cache', async () => {
  assert.equal((await allowRead(null, '203.0.113.12')).ok, true);
  assert.equal((await allowRead(store(), '')).ok, true);
  assert.equal((await allowRead(store(), 'x'.repeat(90))).ok, true);
  const broken = { get: async () => { throw Error('cache down'); } };
  assert.equal((await allowRead(broken, '203.0.113.13')).ok, true);
});
