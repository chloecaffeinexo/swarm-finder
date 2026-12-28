import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { gunzipSync } from 'node:zlib';
import catalogue from '../endpoints/catalog.js';
import { getCache } from '@vercel/functions';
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

test('budget bounds expensive listings while a cold visitor can fetch the saved snapshot', async t => {
  const cache=store(), context=Symbol.for('@vercel/request-context'), previous=globalThis[context];
  const wasVercel=process.env.VERCEL, httpFetch=globalThis.fetch;
  let originCalls=0;
  t.mock.method(globalThis,'fetch',async()=>{originCalls++;throw Error('Unexpected upstream call')});
  globalThis[context]={get:()=>({cache})}; process.env.VERCEL='1';
  const server=createServer(catalogue);
  t.after(()=>{server.close();if(previous===undefined)delete globalThis[context];else globalThis[context]=previous;
    if(wasVercel===undefined)delete process.env.VERCEL;else process.env.VERCEL=wasVercel});
  const now=Date.now();
  await publish({openface:{rows:[{site:'openface',repo:'org/model',infohash:'a'.repeat(40),seeders:3,fetchedAt:now}],fetchedAt:now},
    family:{rows:[{site:'family',repo:'org/model'}],fetchedAt:now},hfmeta:{rows:[{site:'hfmeta',repo:'org/model'}],fetchedAt:now}});
  for(let i=0;i<4;i++)await allowCatalogue(getCache(),now);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const get=(query,method='GET')=>httpFetch('http://127.0.0.1:'+server.address().port+'/api/catalog?'+query,
    {method,headers:{'x-real-ip':'203.0.113.5'}});
  const limited=await get('view=browse');assert.equal(limited.status,429);
  const varied=await get('view=snapshot&extra=1');assert.equal(varied.status,400);
  const response=await get('view=snapshot');assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/application\/gzip/);
  assert.match(response.headers.get('Vercel-CDN-Cache-Control'),/s-maxage=900/);
  const saved=JSON.parse(gunzipSync(Buffer.from(await response.arrayBuffer())));
  assert.equal(saved.openface.rows[0].repo,'org/model');assert.equal(saved.openface.fetchedAt,now);
  assert.equal('family' in saved,false);assert.equal('hfmeta' in saved,false);
  const head=await get('view=snapshot','HEAD');assert.equal(head.status,200);assert.equal(await head.text(),'');
  assert.equal(originCalls,0);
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
