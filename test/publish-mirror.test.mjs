import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeBackoffDelayMs,
  countHealthyCatalogueSources,
  detectMassDrop,
  listGenerations,
  publishMirror,
  rollbackMirror,
  validateOperatorIdentity,
  verifyMirrorOutput,
  withRetry429,
} from '../tools/publish-mirror.mjs';

const NOW = Date.parse('2026-12-26T08:00:00Z');

function makeHash(n) {
  return n.toString(16).padStart(40, 'a');
}

function makeFeedSet(modelCount, { now = NOW, healthySources = 3 } = {}) {
  const feeds = {};
  const sourceNames = ['openface', 'pirateface', 'nostrface', 'aiseedbank'];
  for (let s = 0; s < sourceNames.length; s++) {
    const site = sourceNames[s];
    const healthy = s < healthySources;
    const rows = [];
    if (healthy) {
      for (let i = 0; i < modelCount; i++) {
        // Spread models across sources so all models are present
        if (i % healthySources === s || s === 0) {
          const hash = makeHash(i + 1);
          rows.push({
            site,
            repo: `org${i % 3}/Model-${i + 1}-GGUF`,
            title: `Model ${i + 1} Q4_K_M`,
            infohash: hash,
            magnet: `magnet:?xt=urn:btih:${hash}&dn=Model-${i + 1}`,
            quant: 'Q4_K_M',
            format: 'gguf',
            sizeBytes: 4_000_000_000,
            seeders: 5 + (i % 7),
            leechers: 1,
            observedAt: now - 5 * 60_000,
          });
        }
      }
    }
    feeds[site] = {
      fetchedAt: healthy ? now - 5 * 60_000 : null,
      attemptedAt: now - 5 * 60_000,
      failed: !healthy,
      rows,
    };
  }
  // Bookkeeping feeds must not count toward the 3-source floor.
  feeds.worthsaving = { fetchedAt: now - 5 * 60_000, rows: [{ repo: 'org0/Model-1-GGUF', section: 'historic' }] };
  feeds.hfmeta = { fetchedAt: now - 5 * 60_000, rows: [{ repo: 'org0/Model-1-GGUF', license: 'apache-2.0' }] };
  feeds.opentrackr = { fetchedAt: now - 5 * 60_000, rows: [{ infohash: makeHash(1), seeders: 10 }] };
  return feeds;
}

test('validateOperatorIdentity enforces independent operator name, origin and signer', () => {
  assert.throws(
    () => validateOperatorIdentity({ operator: '', origin: 'https://mirror.example.org' }),
    /operator identity/i,
  );
  assert.throws(
    () => validateOperatorIdentity({ operator: 'Original Swarm Finder', origin: 'https://mirror.example.org' }),
    /reserved/i,
  );
  assert.throws(
    () => validateOperatorIdentity({ operator: 'Alice Mirror', origin: 'https://swarm.qcai.uk' }),
    /canonical origin/i,
  );
  assert.throws(
    () => validateOperatorIdentity({ operator: 'Alice Mirror', origin: 'https://mirror.example.org', signerId: 'root-1' }),
    /original project/i,
  );
  const ok = validateOperatorIdentity({
    operator: 'Alice Mirror',
    origin: 'https://mirror.example.org/',
    signerId: 'alice-release-2026',
  });
  assert.equal(ok.operator, 'Alice Mirror');
  assert.equal(ok.origin, 'https://mirror.example.org');
  assert.equal(ok.signerId, 'alice-release-2026');
});

test('countHealthyCatalogueSources ignores bookkeeping and tracker feeds and enforces 3-source floor', async () => {
  const twoHealthy = makeFeedSet(6, { healthySources: 2 });
  const health = countHealthyCatalogueSources(twoHealthy);
  assert.equal(health.count, 2);
  assert.deepEqual(health.sources, ['openface', 'pirateface']);

  const dir = mkdtempSync(join(tmpdir(), 'sf-pub-floor-'));
  try {
    const res = await publishMirror({
      outRoot: dir,
      origin: 'https://mirror.example.org',
      operator: 'Alice Mirror',
      now: NOW,
      coldStart: true,
      collectFeeds: async () => twoHealthy,
    });
    assert.equal(res.published, false);
    assert.equal(res.action, 'rejected');
    assert.match(res.reason, /minimum required is 3/i);
    assert.equal(existsSync(join(dir, 'latest')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cold-start build, incremental build, mass-drop quarantine, retention and rollback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-pub-lifecycle-'));
  try {
    // 1. Cold-start build passes empty prior map and publishes generation 1
    let seenPriorCold = null;
    const g1 = await publishMirror({
      outRoot: dir,
      origin: 'https://mirror.example.org',
      operator: 'Alice Mirror',
      signerId: 'alice-key-1',
      now: NOW,
      coldStart: true,
      generationId: 'gen-001',
      collectFeeds: async prior => {
        seenPriorCold = prior;
        return makeFeedSet(10, { now: NOW, healthySources: 3 });
      },
    });
    assert.equal(g1.published, true);
    assert.equal(g1.mode, 'cold-start');
    assert.deepEqual(seenPriorCold, {});
    assert.equal(g1.status.models, 10);
    assert.equal(readlinkSync(join(dir, 'latest')), join('generations', 'gen-001'));
    assert.equal(verifyMirrorOutput(join(dir, 'latest')).ok, true);

    // 2. Incremental build receives prior snapshot and publishes generation 2
    let seenPriorInc = null;
    const g2 = await publishMirror({
      outRoot: dir,
      origin: 'https://mirror.example.org',
      operator: 'Alice Mirror',
      now: NOW + 3600_000,
      generationId: 'gen-002',
      collectFeeds: async prior => {
        seenPriorInc = prior;
        return makeFeedSet(12, { now: NOW + 3600_000, healthySources: 4 });
      },
    });
    assert.equal(g2.published, true);
    assert.equal(g2.mode, 'incremental');
    assert.ok(seenPriorInc && seenPriorInc.openface && seenPriorInc.openface.rows.length > 0);
    assert.equal(readlinkSync(join(dir, 'latest')), join('generations', 'gen-002'));
    assert.deepEqual(listGenerations(dir), ['gen-001', 'gen-002']);

    // 3. Mass drop (>35%: 12 -> 4 models = 67% drop) is quarantined and leaves latest on gen-002
    const q = await publishMirror({
      outRoot: dir,
      origin: 'https://mirror.example.org',
      operator: 'Alice Mirror',
      now: NOW + 7200_000,
      generationId: 'gen-003-drop',
      collectFeeds: async () => makeFeedSet(4, { now: NOW + 7200_000, healthySources: 3 }),
    });
    assert.equal(q.published, false);
    assert.equal(q.action, 'quarantined');
    assert.equal(readlinkSync(join(dir, 'latest')), join('generations', 'gen-002'));
    const qRecord = JSON.parse(readFileSync(join(q.quarantineDir, 'quarantine.json'), 'utf8'));
    assert.equal(qRecord.drop.prevModels, 12);
    assert.equal(qRecord.drop.nextModels, 4);
    assert.equal(existsSync(join(q.quarantineDir, 'catalog.json.gz')), true);

    // 4. Publish generation 3 with retain=2: prunes gen-001 and keeps at least 2 good generations
    const g3 = await publishMirror({
      outRoot: dir,
      origin: 'https://mirror.example.org',
      operator: 'Alice Mirror',
      now: NOW + 10800_000,
      generationId: 'gen-003',
      retain: 2,
      collectFeeds: async () => makeFeedSet(13, { now: NOW + 10800_000, healthySources: 3 }),
    });
    assert.equal(g3.published, true);
    assert.deepEqual(g3.retainedGenerations, ['gen-002', 'gen-003']);
    assert.equal(readlinkSync(join(dir, 'latest')), join('generations', 'gen-003'));

    // 5. Instant rollback switches latest back to gen-002
    const rb = rollbackMirror(dir);
    assert.equal(rb.current, 'gen-002');
    assert.equal(rb.models, 12);
    assert.equal(readlinkSync(join(dir, 'latest')), join('generations', 'gen-002'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('withRetry429 honours Retry-After and applies bounded exponential backoff', async () => {
  const delays = [];
  let calls = 0;
  const result = await withRetry429(
    async () => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('HTTP 429 Too Many Requests');
        err.status = 429;
        err.retryAfter = '3';
        throw err;
      }
      if (calls === 2) {
        const err = new Error('HTTP 429 Too Many Requests');
        err.status = 429;
        throw err;
      }
      return 'ok';
    },
    {
      maxRetries: 3,
      baseMs: 1000,
      maxMs: 5000,
      jitterFn: () => 0.5, // factor = 1.0
      sleep: async ms => { delays.push(ms); },
    },
  );
  assert.equal(result, 'ok');
  assert.equal(calls, 3);
  assert.deepEqual(delays, [3000, 2000]);

  // Bounded cap check
  assert.equal(
    computeBackoffDelayMs({ attempt: 10, retryAfter: '999', maxMs: 15_000 }),
    15_000,
  );
  // Mass-drop helper respects --allow-drop
  assert.equal(detectMassDrop({ nextModels: 2, prevModels: 10, allowDrop: true }).dropped, false);
});
