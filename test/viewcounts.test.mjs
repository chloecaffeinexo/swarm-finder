import test from 'node:test';
import assert from 'node:assert/strict';
import { recordView, counts24 } from '../lib/viewcounts.mjs';

const store = () => {
  const map = new Map();
  return { get: k => map.get(k) ?? null, set: (k, v) => map.set(k, v), map };
};
const viewer = n => ({ repo: 'org/model', client: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, ip: `10.9.0.${n % 256}` });

test('one view per person per model per day', async () => {
  const s = store();
  const first = await recordView(viewer(1), s, 1000);
  assert.deepEqual(first, { repo: 'org/model', views: 1, counted: true });
  const again = await recordView(viewer(1), s, 2000);
  assert.equal(again.counted, false);
  // A fresh client id on the same address is the same person: identity is the
  // IP against the UTC day, so a scripted uuid cannot manufacture viewers.
  assert.equal((await recordView({ ...viewer(3), ip: '10.9.0.1' }, s, 3000)).counted, false);
  // A different person's view still counts.
  assert.equal((await recordView(viewer(2), s, 4000)).views, 2);
});

test('views age out of the 24 hour window', async () => {
  const s = store();
  const now = 1797000000000;
  await recordView(viewer(1), s, now);
  assert.equal((await counts24(s, now + 3600000))['org/model'], 1);
  assert.equal((await counts24(s, now + 25 * 3600000))['org/model'], undefined);
  // After the window the same person may view again.
  const fresh = await recordView(viewer(1), s, now + 25 * 3600000);
  assert.equal(fresh.counted, true);
});

test('spam checks: burst, hourly cap, shapes, unknown model', async () => {
  const s = store();
  await recordView({ ...viewer(1), repo: 'a/b', ip: '10.0.0.1' }, s, 1000);
  await assert.rejects(recordView({ ...viewer(2), repo: 'c/d', ip: '10.0.0.1' }, s, 1500),
    (e) => e.status === 429 && e.code === 'too fast');
  await assert.rejects(recordView({ ...viewer(3), repo: 'no-slash' }, s, 1), (e) => e.status === 400);
  await assert.rejects(recordView({ ...viewer(3), client: 'x' }, s, 1), (e) => e.status === 400);
  const known = new Set(['known/model']);
  await assert.rejects(recordView({ ...viewer(4), repo: 'ghost/x', known }, s, 3000),
    (e) => e.status === 404);
  // Browsing many models in an hour is legitimate; a scripted flood is not.
  let n = 0;
  try {
    for (;;) {
      await recordView({ ...viewer(10 + n), repo: `o/m${n}`, ip: '10.2.2.2' }, s, 5000 + n * 3000);
      n++;
    }
  } catch (e) {
    assert.equal(e.code, 'rate limit');
  }
  assert.ok(n > 50 && n <= 120, `capped after ${n} views`);
});

test('counts24 sums hourly buckets without mutating the store', async () => {
  const s = store();
  const base = 1797000000000;
  await recordView(viewer(1), s, base);
  await recordView(viewer(2), s, base + 7200000);
  const out = await counts24(s, base + 7500000);
  assert.equal(out['org/model'], 2);
  assert.equal((await counts24(s, base + 7500000))['org/model'], 2);
  assert.equal(s.map.size, 1);
});
