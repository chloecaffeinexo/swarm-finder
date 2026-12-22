import test from 'node:test';
import assert from 'node:assert/strict';
import { pack, unpack, publish } from '../lib/store.mjs';

const row = (repo, over = {}) => ({ site: 'hfmeta', repo, quant: 'BF16', at: 123, failed: false, fails: 0, ...over });
const many = () => Array.from({ length: 600 }, (_, i) => row(`${String.fromCharCode(97 + i % 26)}rg/model${i}`));

test('bookkeeping rows bucket by repository and round-trip with their timestamps', () => {
  // 600 rows without infohash: before the fix these collapsed into one bucket,
  // so a single changed entry rewrote the whole feed every cycle.
  const rows = many();
  const { chunks, health } = pack({ hfmeta: { rows } });
  const buckets = [...chunks.keys()];
  assert.ok(buckets.length >= 20, `expected repo-spread buckets, got ${buckets.length}`);
  const unpacked = unpack(health, [...chunks].map(([b, { body }]) => [b, body]));
  const restored = unpacked.hfmeta.rows;
  assert.equal(restored.length, 600);
  const sample = restored.find(r => r.repo === 'arg/model26');
  assert.equal(sample.at, 123);
  assert.equal(sample.quant, 'BF16');
});

test('a changed timestamp rewrites no bucket, changed content rewrites one', () => {
  const rows = many();
  const { chunks, health } = pack({ hfmeta: { rows } });
  // Same rows, only 'at' bumped: every bucket body must be byte-identical.
  const again = pack({ hfmeta: { rows: rows.map(r => ({ ...r, at: r.at + 1 })) } });
  for (const [bucket, { key }] of again.chunks) {
    assert.equal(key, chunks.get(bucket).key, `bucket ${bucket} rewrote on a timestamp bump`);
  }
  // Changed content on one entry: exactly its own bucket changes.
  const changed = rows.slice();
  changed[3] = { ...changed[3], quant: 'F32' };
  const third = pack({ hfmeta: { rows: changed } });
  const moved = [...third.chunks].filter(([b, { key }]) => key !== chunks.get(b).key).map(([b]) => b);
  assert.equal(moved.length, 1);
});

const fakeCache = () => {
  const map = new Map();
  return { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v), map };
};

test('publish warns past the steady guard and refuses at the hard cap', async () => {
  const cache = fakeCache();
  const feeds = { openface: { rows: [{ site: 'openface', repo: 'a/b', infohash: 'a'.repeat(40), seeders: 1, observedAt: 1, at: 5 }] } };
  const first = await publish(feeds, cache);
  assert.ok(first.unitsToday > 0);
  assert.ok(first.updatedChunks >= 1);
  // A second publish of unchanged feeds writes only the manifest.
  const second = await publish(feeds, cache);
  assert.equal(second.updatedChunks, 0);
  // A manifest already past the steady guard still publishes, with the warning.
  const spent = JSON.parse(JSON.stringify(await cache.get('swarm-v4')));
  spent.units = 5000;
  await cache.set('swarm-v4', spent);
  const third = await publish(feeds, cache);
  assert.ok(third.unitsToday > 5000);
  // Past the hard cap the publish is refused, with the breakdown in the message.
  spent.units = 12500;
  await cache.set('swarm-v4', spent);
  await assert.rejects(publish(feeds, cache), /Daily write budget reached.*units today/);
});
