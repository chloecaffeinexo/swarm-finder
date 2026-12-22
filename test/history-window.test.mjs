import test from 'node:test';
import assert from 'node:assert/strict';
import { windowSeries, atRiskStreak } from '../lib/history.mjs';

const day = 86400000;
const at = (days, hour = 0) => (days * day) + hour;

// A history over the thirty days ending at `endDay`, one observation per day.
function history(endDay, values, startDay = null) {
  const days = values.map((_, i) => (startDay ?? endDay - values.length + 1) + i);
  return { days, series: { 'org/a': values } };
}

test('windowSeries returns the last thirty days by default and seven on request', () => {
  const values = Array.from({ length: 30 }, (_, i) => 10 + i);
  const all = windowSeries(history(100, values), 'org/a', at(100, 3600000));
  assert.equal(all.days.length, 30);
  assert.equal(all.seeders.length, 30);
  assert.equal(all.observed, 30);
  assert.equal(all.delta, 29);
  assert.equal(all.direction, 'rising');
  const week = windowSeries(history(100, values), 'org/a', at(100, 3600000), 7);
  assert.equal(week.days.length, 7);
  assert.deepEqual(week.seeders, values.slice(-7));
  // A window longer than the store holds is the store's length, never padded.
  const tooWide = windowSeries(history(100, values), 'org/a', at(100, 3600000), 90);
  assert.equal(tooWide.days.length, 30);
});

test('windowSeries counts observations, not columns, and skips gaps in the delta', () => {
  const state = { days: [98, 99, 100], series: { 'org/a': [null, 8, null] } };
  const w = windowSeries(state, 'org/a', at(100, 3600000), 7);
  assert.equal(w.observed, 1);
  // One observation cannot produce a delta, so the direction stays unknown.
  assert.equal(w.delta, null);
  assert.equal(w.direction, 'unknown');
  assert.deepEqual(w.seeders, [null, 8, null]);
  assert.equal(windowSeries(state, 'nothing/here', at(100)), null);
});

test('atRiskStreak counts consecutive observed days in the band', () => {
  const risky = history(100, [9, 5, 2, 1, 0]);
  assert.equal(atRiskStreak(risky, 'org/a', at(100, 3600000)), 3);
  // Just entered the band: one day, not zero.
  assert.equal(atRiskStreak(history(100, [9, 5, 2]), 'org/a', at(100, 3600000)), 1);
  // Never in the band.
  assert.equal(atRiskStreak(history(100, [5, 6, 7]), 'org/a', at(100, 3600000)), 0);
  // A limit of zero is a different band.
  assert.equal(atRiskStreak(history(100, [0, 0]), 'org/a', at(100, 3600000), 0), 2);
});

test('atRiskStreak ends at a gap, a rise or a missing day', () => {
  // A gap in the series: the two zero days before it are not one run with today.
  const gap = { days: [96, 97, 99, 100], series: { 'org/a': [0, 0, 0, 0] } };
  assert.equal(atRiskStreak(gap, 'org/a', at(100, 3600000)), 2);
  // An observation above the band ends the run.
  assert.equal(atRiskStreak(history(100, [0, 0, 4, 0]), 'org/a', at(100, 3600000)), 1);
  // A missing observation ends it too: no count is not a count of zero.
  const sparse = { days: [98, 99, 100], series: { 'org/a': [0, null, 0] } };
  assert.equal(atRiskStreak(sparse, 'org/a', at(100, 3600000)), 1);
  // A future column left over from a clock skew is ignored, not counted.
  const future = { days: [99, 100, 101], series: { 'org/a': [0, 0, null] } };
  assert.equal(atRiskStreak(future, 'org/a', at(100, 3600000)), 2);
});
