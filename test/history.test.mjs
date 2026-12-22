import test from 'node:test';
import assert from 'node:assert/strict';
import { capture, trend, readHistory, writeHistory } from '../lib/history.mjs';

const day = 86400000;
const at = (days, hour = 0) => (days * day) + hour;
const items = repos => repos.map(([repo, seeders]) => ({ repo, seeders }));

test('capture upserts the current day and appends one column per UTC day', () => {
  const first = capture(null, items([['org/a', 3], ['org/b', null]]), at(100));
  assert.deepEqual(first.days, [100]);
  assert.deepEqual(first.series['org/a'], [3]);
  // A model with no count that day keeps a null, which is never zero.
  assert.deepEqual(first.series['org/b'], [null]);
  // Same day again: the newest observation replaces the older one. A model
  // that stays listed keeps its null, and one seen earlier today keeps that
  // observation even if a later cycle drops it from the catalogue.
  const again = capture(first, items([['org/a', 5], ['org/b', null], ['org/c', 2]]), at(100, 3600000));
  assert.deepEqual(again.days, [100]);
  assert.deepEqual(again.series['org/a'], [5]);
  assert.deepEqual(again.series['org/b'], [null]);
  assert.deepEqual(again.series['org/c'], [2]);
  const withoutC = capture(again, items([['org/a', 6]]), at(100, 7200000));
  assert.deepEqual(withoutC.series['org/c'], [2]);
  // The next UTC day appends a column. A model that left the catalogue with
  // only null values behind it is dropped rather than carried as dead weight.
  const next = capture(withoutC, items([['org/a', 4]]), at(101));
  assert.deepEqual(next.days, [100, 101]);
  assert.deepEqual(next.series['org/a'], [6, 4]);
  assert.deepEqual(next.series['org/c'], [2]);
  assert.equal(next.series['org/b'], undefined);
});

test('capture never writes a future day and prunes to thirty columns', () => {
  const early = capture(null, items([['org/a', 1]]), at(50));
  const late = capture(early, items([['org/a', 2]]), at(49));
  // A clock that moved backwards leaves the history untouched.
  assert.equal(late.days[late.days.length - 1], 50);
  let state = capture(null, items([['org/a', 1]]), at(1));
  for (let d = 2; d <= 35; d++) state = capture(state, items([['org/a', d]]), at(d));
  assert.equal(state.days.length, 30);
  assert.equal(state.days[0], 6);
  assert.deepEqual(state.series['org/a'], Array.from({ length: 30 }, (_, i) => i + 6));
});

test('a model that drops out keeps its history until the window moves past it', () => {
  let state = capture(null, items([['org/gone', 2]]), at(10));
  state = capture(state, [], at(11));
  // The row is not padded with nulls while the model is absent; it stays
  // anchored to the day it was last seen.
  state = capture(state, [], at(12));
  assert.deepEqual(state.series['org/gone'], [2]);
  assert.equal(state.days.length, 3);
  // Once that day leaves the thirty-day window, the row goes with it.
  for (let d = 13; d <= 40; d++) state = capture(state, [], at(d));
  assert.equal(state.series['org/gone'], undefined);
});

test('trend reads direction from the first and last observation in the window', () => {
  const state = { days: [100, 101, 102, 103, 104, 105, 106, 107, 108], series: {
    'org/rise': [1, 1, 2, null, 3, 3, 4, 4, 5],
    'org/fall': [9, 8, 8, 7, null, 6, 6, 5, 5],
    'org/flat': [3, 3, 3, 3, 3, 3, 3, 3, 3],
    'org/one': [null, null, null, null, null, null, null, null, 2]
  } };
  const rise = trend(state, 'org/rise', at(108, 3600000));
  assert.equal(rise.direction, 'rising');
  assert.equal(rise.delta, 4);
  assert.equal(rise.days.length, 8);
  assert.equal(rise.seeders.length, 8);
  const fall = trend(state, 'org/fall', at(108, 3600000));
  assert.equal(fall.direction, 'falling');
  assert.equal(fall.delta, -3);
  assert.equal(trend(state, 'org/flat', at(108, 3600000)).direction, 'steady');
  // One observation is honest: no direction yet.
  const one = trend(state, 'org/one', at(108, 3600000));
  assert.equal(one.direction, 'unknown');
  assert.equal(one.delta, null);
  assert.equal(trend(state, 'org/absent', at(108)), null);
  assert.equal(trend(null, 'org/rise'), null);
});

test('history storage round-trips through a cache item', async () => {
  const map = new Map();
  const cache = { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v) };
  const state = capture(null, items([['org/a', 3]]), at(100));
  assert.equal(await writeHistory(cache, { state, writtenAt: at(100) }), true);
  const back = await readHistory(cache);
  assert.equal(back.writtenAt, at(100));
  assert.deepEqual(back.state.series['org/a'], [3]);
  assert.equal(await writeHistory(null, state), false);
  assert.equal(await readHistory(null), null);
});
