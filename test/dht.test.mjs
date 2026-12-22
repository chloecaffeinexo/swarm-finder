import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDht, readDht, ingestDht, estimate } from '../lib/dht.mjs';

const hash = 'a'.repeat(40);
const other = 'b'.repeat(40);
const publication = { generatedAt: 1700000000000, hashes: {
  [hash]: { peers: 7, at: Date.now() - 3600000 },
  [other]: { peers: 0, at: Date.now() - 3600000 },
} };

function fakeCache(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    async get(key) { return store.get(key); },
    async set(key, value) { store.set(key, value); },
  };
}

test('parseDht accepts a valid publication and normalises entries', () => {
  const state = parseDht(publication);
  assert.equal(Object.keys(state.hashes).length, 2);
  assert.equal(state.hashes[hash].peers, 7);
});

test('parseDht rejects malformed publications whole', () => {
  assert.equal(parseDht(null), null);
  assert.equal(parseDht({}), null);
  assert.equal(parseDht({ generatedAt: 1, hashes: {} }), null);
  // A bad hash or entry poisons the publication, so none of it is trusted.
  assert.equal(parseDht({ generatedAt: 1, hashes: { zz: { peers: 1, at: 1 } } }), null);
  assert.equal(parseDht({ generatedAt: 1, hashes: { [hash]: { peers: -1, at: 1 } } }), null);
  assert.equal(parseDht({ generatedAt: 1, hashes: { [hash]: { peers: 1 } } }), null);
  assert.equal(parseDht({ generatedAt: 'x', hashes: { [hash]: { peers: 1, at: 1 } } }), null);
});

test('estimate returns the count and expires stale entries', () => {
  const state = parseDht(publication);
  assert.deepEqual(estimate(state, hash.toUpperCase()), { peers: 7, at: state.hashes[hash].at });
  assert.equal(estimate(state, other).peers, 0);
  assert.equal(estimate(state, 'c'.repeat(40)), null);
  assert.equal(estimate(null, hash), null);
  const stale = { hashes: { [hash]: { peers: 5, at: Date.now() - 49 * 3600000 } } };
  assert.equal(estimate(stale, hash), null);
});

test('ingestDht fetches at most hourly and keeps the last good copy on failure', async () => {
  const cache = fakeCache();
  let calls = 0;
  const fetcher = async () => { calls++; return { ok: true, json: async () => publication }; };
  const first = await ingestDht(cache, fetcher, 1000);
  assert.equal(calls, 1);
  assert.equal(Object.keys(first.hashes).length, 2);
  // Within the hour: served from cache, no fetch.
  await ingestDht(cache, fetcher, 1000 + 60000);
  assert.equal(calls, 1);
  // A failing fetch keeps the stored state.
  const failing = async () => { throw Error('network'); };
  const kept = await ingestDht(cache, failing, 1000 + 2 * 3600000);
  assert.equal(Object.keys(kept.hashes).length, 2);
  // A malformed publication is rejected and the stored state survives.
  const garbage = async () => ({ ok: true, json: async () => ({ hashes: { nope: 1 } }) });
  const stillKept = await ingestDht(cache, garbage, 1000 + 3 * 3600000);
  assert.equal(Object.keys(stillKept.hashes).length, 2);
});

test('readDht returns null without a cache or with a bad entry', async () => {
  assert.equal(await readDht(null), null);
  assert.equal(await readDht(fakeCache({ 'swarm-dht-v1': 'not-base64-gzip' })), null);
});
