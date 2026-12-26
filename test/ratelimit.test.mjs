import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import catalogue from '../endpoints/catalog.js';
import { publish } from '../lib/store.mjs';
import { allowCatalogue, allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';

const store = () => {
  const map = new Map();
  return { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v), map };
};

test('catalogue shares its rolling budget across concurrent requests', async () => {
  const cache = store();
  for (const now of [0, 60000, 120000]) {
    const results = await Promise.all(Array.from({length: 5}, () => allowCatalogue(cache, now)));
    assert.equal(results.filter(result => result.ok).length, 4);
  }
  assert.deepEqual(await allowCatalogue(cache, 180000), {ok:false, retryAfter:3420});
  assert.equal((await allowCatalogue(cache, 3600000)).ok, true);
  cache.set = async () => { throw Error('unavailable'); };
  assert.equal((await allowCatalogue(cache, 3660000)).ok, false);
});

test('HTTP catalogue rejects the fifth visitor before searching upstream', async t => {
  const cache = store();
  const context = Symbol.for('@vercel/request-context');
  const previous = globalThis[context];
  const wasVercel = process.env.VERCEL;
  const httpFetch = globalThis.fetch;
  let originCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    originCalls++;
    throw Error('Unexpected upstream call');
  });
  globalThis[context] = { get: () => ({ cache }) };
  process.env.VERCEL = '1';
  const server = createServer(catalogue);
  t.after(() => {
    server.close();
    if (previous === undefined) delete globalThis[context];
    else globalThis[context] = previous;
    if (wasVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = wasVercel;
  });
  await publish({ openface: { rows: [], fetchedAt: Date.now() } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const get = (query, ip, method = 'GET') => httpFetch(
    'http://127.0.0.1:' + server.address().port + '/api/catalog?' + query,
    { method, headers: { 'x-real-ip': '203.0.113.' + ip } },
  );

  const accepted = await Promise.all([1, 2, 3, 4].map(ip => get('view=sources', ip)));
  for (const response of accepted) {
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Vercel-CDN-Cache-Control'), /s-maxage=300/);
    await response.json();
  }
  const refused = await get('q=org%2Fnew-model', 5);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('Cache-Control'), 'no-store');
  assert.equal(refused.headers.has('Vercel-CDN-Cache-Control'), false);
  const body = await refused.json();
  assert.equal(Number(refused.headers.get('Retry-After')), body.retryAfter);
  assert.ok(body.retryAfter > 0 && body.retryAfter <= 60);
  assert.match(body.offline.snapshot, /^https:\/\/github\.com\//);
  assert.equal(originCalls, 0);
  const head = await get('view=sources', 6, 'HEAD');
  assert.equal(head.status, 429);
  assert.equal(await head.text(), '');
});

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
