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
  const problems = evaluateHealth({ ...healthy, lastFetch: now - 1700 * minute }, now);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /not refreshed for 1700 minutes/);
  assert.match(problems[0], /daily/);
  // Past the 26-hour freshness flag, before the 27-hour outage threshold.
  const late = evaluateHealth({ ...healthy, lastFetch: now - 1570 * minute }, now);
  assert.match(late[0], /1570 minutes old, past its 26-hour freshness flag/);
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

import { classifyDumpStatus, classifyCatalogueState, summariseRetained, probeDumpOrigin } from '../lib/dump-status.mjs';
import { fmtStatus } from '../tools/cli.mjs';

test('classifyDumpStatus distinguishes current, delayed (>36h), unavailable and unknown', () => {
  const t = Date.parse('2026-12-26T12:00:00Z');
  assert.equal(classifyDumpStatus({ ok: true, date: '2026-12-26', retrievedAt: t }, t).state, 'current');
  assert.equal(classifyDumpStatus({ ok: true, date: '2026-12-24', retrievedAt: t }, t).state, 'delayed');
  assert.equal(classifyDumpStatus({ ok: false, error: true }, t).state, 'unavailable');
  assert.equal(classifyDumpStatus({ ok: true, date: null, retrievedAt: t }, t).state, 'unknown');
  assert.equal(classifyDumpStatus({}, t).state, 'unknown');
});

test('probeDumpOrigin degrades to unavailable without throwing on network error', async () => {
  const result = await probeDumpOrigin(async () => { throw new Error('ECONNREFUSED'); }, Date.parse('2026-12-26T12:00:00Z'));
  assert.equal(result.state, 'unavailable');
  assert.equal(result.date, null);
});

test('evaluateHealth and fmtStatus surface dump states and retained rows separately', () => {
  assert.match(evaluateHealth({ ...healthy, dump: { state: 'unavailable' } }, now).join('\n'), /daily dump is unavailable/);
  assert.match(evaluateHealth({ ...healthy, dump: { state: 'delayed', date: '2026-12-24' } }, now).join('\n'), /over 36 hours old/);
  assert.match(evaluateHealth({ ...healthy, dump: { state: 'unknown' } }, now).join('\n'), /daily dump status is unknown/);
  assert.deepEqual(evaluateHealth({ ...healthy, dump: { state: 'current', date: '2026-12-26' } }, now), []);

  const retained = summariseRetained([
    { site: 'openface', count: 2081, failed: true, failureReason: 'body cap' },
    { site: 'pirateface', count: 500, failed: false },
  ]);
  assert.equal(retained.rows, 2081);
  assert.equal(retained.sources.length, 1);

  assert.equal(classifyCatalogueState({ fetchedAt: now - 10 * 60000, degraded: false, mirror: false }, now), 'current');
  assert.equal(classifyCatalogueState({ fetchedAt: now - 75 * 60000, degraded: false, mirror: false }, now), 'current');
  assert.equal(classifyCatalogueState({ fetchedAt: now - 1561 * 60000, degraded: false, mirror: false }, now), 'delayed');
  assert.equal(classifyCatalogueState({ fetchedAt: 0 }, now), 'unavailable');

  const statusText = fmtStatus({
    live: true, serving: 'live catalogue',
    catalogue: { lastFetch: '2026-12-26T06:00:00Z', ageMinutes: 5, mirror: false, models: 3990, swarms: 5022 },
    sources: { healthy: 7, total: 11, retained, detail: [] },
    dump: { state: 'current', date: '2026-12-26', lastRetrievedAt: '2026-12-26T06:05:00.000Z' },
    dht: null,
    offline: { dump: 'https://data.qcai.uk/latest-magnet.txt' },
  });
  assert.match(statusText, /Retained rows: 2081 listings from failed sources \(openface\)/);
  assert.match(statusText, /Daily dump: current \(dated 2026-12-26 UTC\)/);
});
