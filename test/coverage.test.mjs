import test from 'node:test';
import assert from 'node:assert/strict';
import { auditCoverage, compareCoverage, formatCoverageReport } from '../lib/coverage.mjs';
import { enrichRows, reviseRows } from '../lib/hf-meta.mjs';
import { USER_AGENT } from '../lib/sources.mjs';
import { STALE_MS, EXPIRED_MS } from '../lib/dht.mjs';

const HOUR = 3600000;
const NOW = 1_800_000_000_000;
const h = (n) => String(n).padStart(40, '0');
const h2 = (n) => String(n).padStart(64, 'a');

const beforeSnapshot = {
  generatedAt: NOW - 2 * HOUR,
  feeds: {
    openface: {
      fetchedAt: NOW - 30 * 60000,
      attemptedAt: NOW - 30 * 60000,
      rows: [
        { site: 'openface', repo: 'Org/ModelA', infohash: h(1), seeders: 12, fetchedAt: NOW - 30 * 60000 },
        { site: 'openface', repo: 'Org/ModelB', infohash: h(2), seeders: 1, revision: 'abc1234', fetchedAt: NOW - 30 * 60000 },
        { site: 'openface', repo: 'Org/ModelV2', infohashV2: h2(1), seeders: 5, fetchedAt: NOW - 30 * 60000 },
      ],
    },
    pirateface: {
      fetchedAt: NOW - 90 * 60000,
      attemptedAt: NOW - 15 * 60000,
      failed: true,
      failureReason: 'timeout',
      rows: [
        { site: 'pirateface', repo: 'Org/ModelA', infohash: h(1), quant: 'Q4_K_M', sizeBytes: 4e9, license: 'apache-2.0', seeders: 12, fetchedAt: NOW - 90 * 60000 },
        { site: 'pirateface', repo: 'Org/ModelC', infohash: h(3), quant: 'Q8_0', revision: 'def5678', seeders: 0, fetchedAt: NOW - 90 * 60000 },
      ],
    },
    hfmeta: {
      fetchedAt: NOW - 45 * 60000,
      checked: 2,
      pending: 1,
      partial: true,
      rows: [
        { site: 'hfmeta', repo: 'Org/ModelA', quant: 'Q4_K_M', failed: false, at: NOW - 45 * 60000 },
        { site: 'hfmeta', repo: 'Org/ModelB@abc1234', quant: null, failed: true, at: NOW - 45 * 60000 },
      ],
    },
    worthsaving: { fetchedAt: NOW - 30 * 60000, rows: [{ site: 'worthsaving', list: 'historic', repo: 'Org/ModelA' }] },
  },
};

const beforeDht = {
  generatedAt: NOW - 4 * HOUR,
  hashes: {
    [h(1)]: { peers: 14, at: NOW - 4 * HOUR },
    [h(2)]: { peers: 1, at: NOW - STALE_MS - 2 * HOUR },
    [h(99)]: { peers: 2, at: NOW - 4 * HOUR },
  },
};

test('auditCoverage measures per-feed unique hashes, gaps, sampling age, enrichment and DHT expiry', () => {
  const report = auditCoverage(beforeSnapshot, { dht: beforeDht, now: NOW });

  assert.deepEqual(report.feeds.map(f => f.site), ['openface', 'pirateface']);
  assert.equal(report.totals.rows, 5);
  assert.equal(report.totals.uniqueHashes, 4);
  assert.equal(report.totals.v1Hashes, 3);
  assert.equal(report.totals.v2OnlyHashes, 1);

  const of = report.feeds.find(f => f.site === 'openface');
  assert.equal(of.uniqueHashes, 3);
  assert.equal(of.exclusiveHashes, 2);
  assert.equal(of.sharedHashes, 1);
  assert.equal(of.unknownQuant, 3);
  assert.equal(of.revisionPresent, 1);
  assert.equal(of.ageMinutes, 30);
  assert.equal(of.retained, false);

  const pf = report.feeds.find(f => f.site === 'pirateface');
  assert.equal(pf.exclusiveHashes, 1);
  assert.equal(pf.retained, true);
  assert.equal(pf.failed, true);
  assert.equal(pf.failureReason, 'timeout');
  assert.equal(pf.ageMinutes, 90);

  assert.equal(report.enrichment.modelEntries, 1);
  assert.equal(report.enrichment.modelSucceeded, 1);
  assert.equal(report.enrichment.revisionEntries, 1);
  assert.equal(report.enrichment.revisionFailed, 1);
  assert.equal(report.enrichment.pending, 1);

  assert.equal(report.dht.eligibleV1Hashes, 3);
  assert.equal(report.dht.skippedV2OnlyHashes, 1);
  assert.equal(report.dht.liveEstimates, 1);
  assert.equal(report.dht.staleEstimates, 1);
  assert.equal(report.dht.expiredEstimates, 0);
  assert.equal(report.dht.unmeasuredV1Hashes, 1);
  assert.equal(report.dht.orphanedHashes, 1);
  assert.equal(report.dht.qualifiedAtRisk, 2);
  assert.equal(report.dht.qualifiedDue, 2);
  assert.equal(report.dht.carriedFresh, 1);

  const text = formatCoverageReport(report);
  assert.match(text, /Swarm Finder coverage and metadata gap audit/);
  assert.match(text, /pirateface:.*retained/);
});

test('compareCoverage captures before/after metadata and DHT improvements', () => {
  const afterSnapshot = structuredClone(beforeSnapshot);
  afterSnapshot.feeds.openface.rows[0].quant = 'Q4_K_M';
  afterSnapshot.feeds.openface.rows[0].hfMeta = true;
  afterSnapshot.feeds.openface.rows[1].quant = 'Q6_K';
  afterSnapshot.feeds.openface.rows[1].hfMeta = true;

  const afterDht = {
    generatedAt: NOW - HOUR,
    hashes: {
      [h(1)]: { peers: 14, at: NOW - 4 * HOUR },
      [h(2)]: { peers: 2, at: NOW - HOUR },
      [h(3)]: { peers: 0, at: NOW - HOUR },
    },
  };

  const before = auditCoverage(beforeSnapshot, { dht: beforeDht, now: NOW });
  const after = auditCoverage(afterSnapshot, { dht: afterDht, now: NOW });
  const delta = compareCoverage(before, after);

  assert.equal(delta.hfMetaFilledDelta, 2);
  assert.ok(delta.unknownQuantShareDelta < 0);
  assert.equal(delta.dhtLiveDelta, 2);
  assert.ok(delta.dhtCoverageDelta > 0);
  assert.equal(after.dht.coverage, 1);
  assert.equal(after.dht.orphanedHashes, 0);
});

test('auditCoverage distinguishes expired DHT observations past EXPIRED_MS', () => {
  const expiredDht = {
    generatedAt: NOW - EXPIRED_MS - HOUR,
    hashes: {
      [h(1)]: { peers: 10, at: NOW - EXPIRED_MS - HOUR },
    },
  };
  const report = auditCoverage(beforeSnapshot, { dht: expiredDht, now: NOW });
  assert.equal(report.dht.expired, true);
  assert.equal(report.dht.expiredEstimates, 1);
  assert.equal(report.dht.liveEstimates, 0);
  assert.equal(report.dht.coverage, 0);
});

test('hf-meta enrichRows and reviseRows stop early on consecutive upstream failures', async () => {
  let calls = 0;
  const feeds = {
    openface: {
      rows: Array.from({ length: 8 }, (_, i) => ({
        site: 'openface',
        repo: 'Org/Model' + i,
        revision: 'rev' + i,
        seeders: 10 - i,
      })),
    },
  };
  const failing = async () => { calls++; throw Error('429 rate limited'); };

  const enriched = await enrichRows(feeds, {}, failing, 8, { maxConsecutiveFailures: 2 });
  assert.equal(enriched.stoppedEarly, true);
  assert.ok(calls <= 4, 'expected early stop, got ' + calls + ' calls');
  assert.ok(enriched.pending > 0);

  let revCalls = 0;
  const revFailing = async () => { revCalls++; throw Error('503 unavailable'); };
  const revised = await reviseRows(feeds, enriched, revFailing, 8, { maxConsecutiveFailures: 2 });
  assert.equal(revised.stoppedEarly, true);
  assert.ok(revCalls <= 4, 'expected early stop on reviseRows, got ' + revCalls + ' calls');
});

test('outgoing USER_AGENT identifies Swarm Finder 0.10 consistently', () => {
  assert.match(USER_AGENT, /^swarm-finder\/0\.10 /);
  assert.match(USER_AGENT, /swarm\.qcai\.uk/);
});
