import test from 'node:test';
import assert from 'node:assert/strict';
import { dhtSummary, estimate } from '../lib/dht.mjs';

const hour = 3600000;
const now = 1_800_000_000_000;
const state = {
  generatedAt: now - 2 * hour,
  hashes: {
    aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: { peers: 3, at: now - 2 * hour },
    bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: { peers: 0, at: now - 3 * hour },
  },
};

test('dhtSummary reports coverage, age and a live estimator', () => {
  const s = dhtSummary(state, 4, now);
  assert.equal(s.published, true);
  assert.equal(s.hashes, 2);
  assert.equal(s.ageHours, 2);
  // Two unexpired estimates of four listed hashes.
  assert.equal(s.coverage, 0.5);
  assert.equal(s.stale, false);
  assert.equal(s.expired, false);
});

test('dhtSummary says a stopped estimator out loud', () => {
  const old = { generatedAt: now - 100 * hour,
    hashes: { aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: { peers: 3, at: now - 100 * hour } } };
  const s = dhtSummary(old, 1, now);
  assert.equal(s.stale, true);
  assert.equal(s.expired, true);
  // Coverage counts only unexpired estimates, so a dead estimator covers nothing.
  assert.equal(s.coverage, 0);
  // The estimate itself is withdrawn from the catalogue at the same threshold.
  assert.equal(estimate(old, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', now), null);
});

test('dhtSummary handles no publication and an unknown catalogue size', () => {
  const none = dhtSummary(null, 10, now);
  assert.equal(none.published, false);
  assert.equal(none.coverage, null);
  assert.equal(none.stale, true);
  const unknown = dhtSummary(state, null, now);
  assert.equal(unknown.coverage, null);
  assert.equal(unknown.published, true);
  // Coverage never reads above 1, even when the publication outlives the listing.
  assert.equal(dhtSummary(state, 1, now).coverage, 1);
});
