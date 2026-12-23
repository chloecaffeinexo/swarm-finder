import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHealth } from '../tools/cli.mjs';

const now = 1_800_000_000_000;
const minute = 60000;
const healthy = {
  total: 100,
  lastFetch: now - 5 * minute,
  sources: [{ site: 'openface', count: 90, measured: 88, failed: false }],
  pings: [{ name: 'openface', ok: true, lastOk: now - minute }],
  dht: { published: true, hashes: 90, ageHours: 2, coverage: 0.9, stale: false, expired: false },
};

test('a healthy site produces no problems, so a cron run stays silent', () => {
  assert.deepEqual(evaluateHealth(healthy, now), []);
});

test('a stale catalogue is reported in minutes, with the schedule interval', () => {
  const problems = evaluateHealth({ ...healthy, lastFetch: now - 300 * minute }, now);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /not refreshed for 300 minutes/);
  assert.match(problems[0], /every 15/);
  // Past the site's own 30-minute freshness flag, before it is an outage.
  const late = evaluateHealth({ ...healthy, lastFetch: now - 50 * minute }, now);
  assert.match(late[0], /50 minutes old, past its 30-minute freshness flag/);
  // A response with no fetch time at all is a problem, not a pass.
  assert.match(evaluateHealth({ ...healthy, lastFetch: null }, now)[0], /never reported a fetch time/);
});

test('dead sources, failed sources and silent pings are each named', () => {
  const problems = evaluateHealth({
    ...healthy,
    sources: [
      { site: 'openface', count: 0, measured: 0 },
      { site: 'nostrface', count: 50, measured: 40, failed: true },
    ],
    pings: [{ name: 'aiseedbank', ok: false, lastOk: null }],
  }, now);
  assert.match(problems.join('\n'), /openface returned no listings/);
  assert.match(problems.join('\n'), /nostrface failed its last fetch/);
  // Never answered at all reads differently from answered once and stopped.
  assert.match(problems.join('\n'), /aiseedbank did not answer its last ping and never has/);
});

test('a stopped estimator is a problem; a merely old one is not yet', () => {
  assert.match(
    evaluateHealth({ ...healthy, dht: { ...healthy.dht, expired: true, stale: true, ageHours: 90 } }, now)[0],
    /DHT estimator has stopped/);
  assert.match(
    evaluateHealth({ ...healthy, dht: { published: false } }, now)[0],
    /No DHT estimate publication/);
  // Stale but inside the grace window: the estimates are withdrawn, but the
  // estimator has not been declared dead.
  assert.deepEqual(evaluateHealth({ ...healthy, dht: { ...healthy.dht, stale: true, expired: false } }, now), []);
});

test('a degraded response is reported because the numbers are not live', () => {
  assert.match(evaluateHealth({ ...healthy, degraded: true }, now)[0], /retained data/);
});

// A source that holds every row it ever had and still reports "failed" is the shape
// of issue #1 (23 December 2026): OpenFace outgrew an 8 MiB body cap, so each fetch
// threw, the feed retained its 2,081 rows and the only signal was the word "failed".
// The reason has to reach the person reading the issue, or the next investigation
// starts at the source site instead of at the cap.
test('a failed source carries its reason into the problem line', () => {
  const problems = evaluateHealth({
    ...healthy,
    sources: [{ site: 'openface', count: 2081, measured: 2081, failed: true, failureReason: 'upstream body too large' }],
  }, now);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /openface failed its last fetch and is serving retained rows/);
  assert.match(problems[0], /upstream body too large/);
  // A source that recovers drops the reason rather than leaving a stale one behind.
  assert.deepEqual(evaluateHealth({
    ...healthy,
    sources: [{ site: 'openface', count: 2081, measured: 2081, failed: false }],
  }, now), []);
});
