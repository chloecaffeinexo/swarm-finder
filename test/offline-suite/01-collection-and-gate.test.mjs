// Offline verification suite — Part 1: Collection, Reconciliation & Publication Gate
// Covers required tests 1 through 12 using fresh uniquely named temp directories (zero rm -rf).

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  RECORD_STATES,
  acquireCollectionLock,
  extractListingIdentity,
  releaseCollectionLock,
  runCollection,
  seedLedgerFromSnapshot,
} from '../../lib/collection-ledger.mjs';
import { validateCandidateEdition } from '../../lib/publication-gate.mjs';
import { buildEdition } from '../../lib/edition.mjs';
import { LocalEditionStore } from '../../lib/storage/local-edition-store.mjs';
import { LocalMutableStore } from '../../lib/storage/local-mutable-store.mjs';

const RUN_ROOT = join(tmpdir(), 'sf-test-runs', `suite01-${Date.now()}-${randomUUID().slice(0, 6)}`);
mkdirSync(RUN_ROOT, { recursive: true });
function freshDir(label) {
  const d = join(RUN_ROOT, `${label}-${randomUUID().slice(0, 6)}`);
  mkdirSync(d, { recursive: true });
  return d;
}

const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
const H3 = 'c'.repeat(40);
const H4 = 'd'.repeat(40);
const H5 = 'e'.repeat(40);
const T0 = Date.parse('2026-12-27T09:00:00Z');
const T1 = Date.parse('2026-12-28T09:00:00Z');

function makeBaselineSnapshot() {
  return {
    openface: {
      fetchedAt: T0,
      attemptedAt: T0,
      rows: [
        { site: 'openface', repo: 'Qwen/Qwen2.5-7B-Instruct', infohash: H1, magnet: `magnet:?xt=urn:btih:${H1}`, seeders: 12, leechers: 2, sizeBytes: 4e9, format: 'safetensors', license: 'apache-2.0', fetchedAt: T0, observedAt: T0 },
        { site: 'openface', repo: 'meta-llama/Llama-3.1-8B', infohash: H2, magnet: `magnet:?xt=urn:btih:${H2}`, seeders: 8, leechers: 1, sizeBytes: 5e9, format: 'safetensors', license: 'llama3.1', fetchedAt: T0, observedAt: T0 },
      ],
    },
    pirateface: {
      fetchedAt: T0,
      attemptedAt: T0,
      rows: [
        { site: 'pirateface', repo: 'Qwen/Qwen2.5-7B-Instruct', infohash: H1, magnet: `magnet:?xt=urn:btih:${H1}`, quantId: 'base', spec: 'v1.0', seeders: 12, leechers: 2, sizeBytes: 4e9, listed: true, gated: false, url: 'https://pirateface.co/Qwen/Qwen2.5-7B-Instruct', fetchedAt: T0, observedAt: T0 },
        { site: 'pirateface', repo: 'Qwen/Qwen2.5-7B-Instruct', infohash: H3, magnet: `magnet:?xt=urn:btih:${H3}`, quantId: 'Q4_K_M', spec: 'v1.1', seeders: 6, leechers: 1, sizeBytes: 4.5e9, listed: true, gated: false, url: 'https://pirateface.co/Qwen/Qwen2.5-7B-Instruct', fetchedAt: T0, observedAt: T0 },
        { site: 'pirateface', repo: 'outside-cursor/Rare-Model-14B', infohash: H4, magnet: `magnet:?xt=urn:btih:${H4}`, quantId: 'base', spec: 'v1.0', seeders: 3, leechers: 0, sizeBytes: 9e9, listed: true, gated: false, url: 'https://pirateface.co/outside-cursor/Rare-Model-14B', fetchedAt: T0, observedAt: T0 },
        { site: 'pirateface', repo: 'google/gemma-2-9b', infohash: null, magnet: null, quantId: null, seeders: null, leechers: null, listed: true, gated: true, termsName: 'Gemma Terms of Use', url: 'https://pirateface.co/google/gemma-2-9b', fetchedAt: T0, observedAt: T0 },
      ],
    },
    opentrackr: {
      fetchedAt: T0,
      attemptedAt: T0,
      rows: [
        { site: 'opentrackr', infohash: H1, seeders: 12, leechers: 2, fetchedAt: T0, observedAt: T0 },
        { site: 'opentrackr', infohash: H2, seeders: 8, leechers: 1, fetchedAt: T0, observedAt: T0 },
        { site: 'opentrackr', infohash: H3, seeders: 6, leechers: 1, fetchedAt: T0, observedAt: T0 },
        { site: 'opentrackr', infohash: H4, seeders: 3, leechers: 0, fetchedAt: T0, observedAt: T0 },
      ],
    },
    worthsaving: { fetchedAt: T0, attemptedAt: T0, rows: [] },
    pings: { fetchedAt: T0, attemptedAt: T0, rows: [{ name: 'openface', ok: true }, { name: 'pirateface', ok: true }] },
  };
}

function makeMockSources({
  omitOpenfaceRepo = null,
  failQuantId = null,
  pfBulkOmitsOutsideCursor = false,
  malformedBulk = false,
  incompletePagination = false,
  truncatedBulk = false,
  simulate429Count = 0,
  injectGatedMagnet = false,
  discoverNewRow = null,
} = {}) {
  const base = makeBaselineSnapshot();
  let remaining429 = simulate429Count;

  return [
    {
      id: 'openface',
      mandatory: true,
      async fetchBulk() {
        if (remaining429 > 0) {
          remaining429--;
          const err = new Error('HTTP 429 Too Many Requests');
          err.status = 429;
          err.retryAfter = '0';
          throw err;
        }
        if (malformedBulk) return { malformed: true, rows: null };
        if (incompletePagination) return { paginationComplete: false, rows: base.openface.rows };
        if (truncatedBulk) return { truncated: true, rows: base.openface.rows.slice(0, 1) };
        const rows = omitOpenfaceRepo
          ? base.openface.rows.filter(r => r.repo !== omitOpenfaceRepo)
          : base.openface.rows;
        return { rows, paginationComplete: true };
      },
      async discoverNew() {
        return { rows: discoverNewRow ? [discoverNewRow] : [] };
      },
    },
    {
      id: 'pirateface',
      mandatory: true,
      async fetchBulk() {
        let rows = base.pirateface.rows.map(r => ({ ...r }));
        if (pfBulkOmitsOutsideCursor) {
          rows = rows.filter(r => r.repo !== 'outside-cursor/Rare-Model-14B');
        }
        if (failQuantId) {
          rows = rows.filter(r => r.quantId !== failQuantId);
        }
        if (injectGatedMagnet) {
          rows = rows.map(r => r.gated ? { ...r, magnet: `magnet:?xt=urn:btih:${H5}`, infohash: H5 } : r);
        }
        return { rows, paginationComplete: true };
      },
      async resolveIdentity(rec) {
        if (failQuantId && rec.quantId === failQuantId) {
          return { status: 'unresolved', reason: `quant ${failQuantId} lookup timed out` };
        }
        const match = base.pirateface.rows.find(r => extractListingIdentity('pirateface', r) === rec.id);
        if (match) return { status: 'present', rows: [{ ...match, seeders: match.seeders }] };
        return { status: 'unresolved', reason: 'not found without removal proof' };
      },
    },
  ];
}

function makeMockTracker({ failHash = null } = {}) {
  return {
    batchSize: 2,
    async checkBatch(hashes) {
      if (failHash && hashes.includes(failHash)) {
        const err = new Error(`tracker batch failed for ${failHash}`);
        err.retryable = false;
        throw err;
      }
      const results = {};
      for (const h of hashes) results[h] = { seeders: 10, leechers: 1, completed: 50, observedAt: T1 };
      return { results };
    },
  };
}

test('Test 1: Complete successful collection using mocked source responses passes publication gate', async () => {
  const prevLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });
  assert.equal(prevLedger.completeness, 'partial');

  const newRow = { site: 'openface', repo: 'deepseek-ai/DeepSeek-V3', infohash: H5, magnet: `magnet:?xt=urn:btih:${H5}`, seeders: 42, leechers: 5, sizeBytes: 10e9, format: 'safetensors', license: 'mit' };
  const col = await runCollection({
    windowId: 'win-test1',
    previousLedger: prevLedger,
    sources: makeMockSources({ discoverNewRow: newRow }),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t1-state'),
    clock: () => T1,
    sleep: async () => {},
  });

  assert.equal(col.status, 'completed');
  assert.equal(col.ledger.completeness, 'complete');
  assert.equal(col.ledger.unresolved.length, 0);
  assert.equal(col.ledger.discoveredCount, 1);

  const edDir = join(freshDir('t1-ed'), 'ed-test1');
  buildEdition({ feeds: col.feeds, outDir: edDir, editionId: 'ed-test1', completeness: 'complete', now: T1, generateModelHtmlPages: false });

  const gate = validateCandidateEdition({
    candidateLedger: col.ledger,
    previousLedger: prevLedger,
    editionDir: edDir,
    thresholds: { maxShrinkageRatio: 0.05, maxHashChurnRatio: 0.25 },
    now: T1,
  });
  assert.equal(gate.ok, true, JSON.stringify(gate.failures));
  assert.equal(gate.status, 'accepted');
});

test('Test 2: One known listing missing blocks publication and writes failure report', async () => {
  const prevLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });
  const col = await runCollection({
    windowId: 'win-test2',
    previousLedger: prevLedger,
    sources: makeMockSources({ omitOpenfaceRepo: 'meta-llama/Llama-3.1-8B' }),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t2-state'),
    clock: () => T1,
    sleep: async () => {},
  });

  assert.equal(col.ledger.unresolved.length, 1);
  const store = new LocalEditionStore(freshDir('t2-store'));
  const edDir = join(freshDir('t2-ed'), 'ed-test2');
  buildEdition({ feeds: col.feeds, outDir: edDir, editionId: 'ed-test2', completeness: col.ledger.completeness, now: T1, generateModelHtmlPages: false });
  store.stageEdition('ed-test2', edDir);

  const pub = store.publishEdition({ editionId: 'ed-test2', candidateLedger: col.ledger, previousLedger: prevLedger, now: T1 });
  assert.equal(pub.published, false);
  assert.equal(pub.status, 'rejected');
  assert.ok(existsSync(pub.reportPath));
  assert.equal(store.getCurrentEditionDir(), null);
});

test('Test 3: One unresolved quantisation blocks publication', async () => {
  const prevLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });
  const col = await runCollection({
    windowId: 'win-test3',
    previousLedger: prevLedger,
    sources: makeMockSources({ failQuantId: 'Q4_K_M' }),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t3-state'),
    clock: () => T1,
    sleep: async () => {},
  });

  assert.equal(col.ledger.unresolved.length, 1);
  assert.match(col.ledger.unresolved[0].reason, /Q4_K_M/);
  const gate = validateCandidateEdition({ candidateLedger: col.ledger, previousLedger: prevLedger, now: T1 });
  assert.equal(gate.ok, false);
  assert.equal(gate.status, 'rejected');
});

test('Test 4: Known Pirate Face repository outside discovery cursor is individually reconciled', async () => {
  const prevLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });
  const col = await runCollection({
    windowId: 'win-test4',
    previousLedger: prevLedger,
    sources: makeMockSources({ pfBulkOmitsOutsideCursor: true }),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t4-state'),
    clock: () => T1,
    sleep: async () => {},
  });

  assert.equal(col.ledger.unresolved.length, 0);
  const outsideRec = Object.values(col.ledger.records).find(r => r.repo === 'outside-cursor/Rare-Model-14B');
  assert.ok(outsideRec, 'outside-cursor repo must be reconciled via individual lookup');
  assert.equal(outsideRec.state, RECORD_STATES.CONFIRMED_PRESENT);

  const gate = validateCandidateEdition({ candidateLedger: col.ledger, previousLedger: prevLedger, now: T1 });
  assert.equal(gate.ok, true);
});

test('An omitted tracker measurement can remain unknown without weakening identity checks', async () => {
  const trackerAdapter = {
    batchSize: 10,
    async checkBatch() {
      return { results: new Map([[H1, { seeders: 0, leechers: 2 }]]) };
    },
  };
  const previousLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });
  const result = await runCollection({
    windowId: '2026-12-31',
    previousLedger,
    sources: makeMockSources(),
    trackerAdapter,
    allowUnknownTrackerMeasurements: true,
    stateDir: freshDir('tracker-gaps'),
    clock: () => T1,
  });
  assert.equal(result.ledger.completeness, 'complete');
  assert.equal(result.ledger.unresolved.length, 0);
  assert.equal(result.feeds.opentrackr.partial, true);
  assert.ok(result.feeds.opentrackr.unknown > 0);
  assert.equal(result.feeds.opentrackr.rows.find(r => r.infohash === H1).seeders, 0);
  assert.equal(result.feeds.opentrackr.rows.find(r => r.infohash === H2), undefined);
});

test('Test 5: Failed tracker batch blocks publication', async () => {
  const prevLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });
  const col = await runCollection({
    windowId: 'win-test5',
    previousLedger: prevLedger,
    sources: makeMockSources(),
    trackerAdapter: makeMockTracker({ failHash: H2 }),
    stateDir: freshDir('t5-state'),
    clock: () => T1,
    sleep: async () => {},
  });

  assert.ok(col.ledger.unresolved.some(u => u.site === 'opentrackr'));
  const gate = validateCandidateEdition({ candidateLedger: col.ledger, previousLedger: prevLedger, now: T1 });
  assert.equal(gate.ok, false);
  assert.equal(gate.status, 'rejected');
});

test('Test 6: Upstream timeout / HTTP 429 honours Retry-After and retry budgets', async () => {
  const prevLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });
  // Case A: Recovers within retry budget (2 retries allowed, 2x 429 then 200)
  const recovered = await runCollection({
    windowId: 'win-test6a',
    previousLedger: prevLedger,
    sources: makeMockSources({ simulate429Count: 2 }),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t6a-state'),
    maxRetries: 2,
    clock: () => T1,
    sleep: async () => {},
  });
  assert.equal(recovered.ledger.unresolved.length, 0);

  // Case B: Exhausts retry budget (4x 429 with maxRetries=2) -> marks unresolved and blocks
  const exhausted = await runCollection({
    windowId: 'win-test6b',
    previousLedger: prevLedger,
    sources: makeMockSources({ simulate429Count: 4 }),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t6b-state'),
    maxRetries: 2,
    clock: () => T1,
    sleep: async () => {},
  });
  assert.ok(exhausted.ledger.unresolved.length >= 2);
  const gate = validateCandidateEdition({ candidateLedger: exhausted.ledger, previousLedger: prevLedger, now: T1 });
  assert.equal(gate.ok, false);
});

test('Test 7: Malformed JSON and incomplete pagination both block publication', async () => {
  const prevLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });

  const malformed = await runCollection({
    windowId: 'win-test7a',
    previousLedger: prevLedger,
    sources: makeMockSources({ malformedBulk: true }),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t7a-state'),
    clock: () => T1,
    sleep: async () => {},
  });
  const g1 = validateCandidateEdition({ candidateLedger: malformed.ledger, previousLedger: prevLedger, now: T1 });
  assert.equal(g1.ok, false);

  const incomplete = await runCollection({
    windowId: 'win-test7b',
    previousLedger: prevLedger,
    sources: makeMockSources({ incompletePagination: true }),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t7b-state'),
    clock: () => T1,
    sleep: async () => {},
  });
  const g2 = validateCandidateEdition({ candidateLedger: incomplete.ledger, previousLedger: prevLedger, now: T1 });
  assert.equal(g2.ok, false);
  assert.ok(g2.failures.some(f => f.name === 'pagination_complete'));
});

test('Test 8: Catalogue truncation (>5% shrinkage or >10% hash churn) quarantines candidate', async () => {
  const prevLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });
  // Simulate 25% shrinkage even WITH authoritative tombstones -> must quarantine!
  const candidateLedger = structuredClone(prevLedger);
  candidateLedger.completeness = 'complete';
  candidateLedger.unresolved = [];
  candidateLedger.sourceStatus = { openface: { id: 'openface', mandatory: true, ok: true, paginationComplete: true }, pirateface: { id: 'pirateface', mandatory: true, ok: true, paginationComplete: true } };
  const keys = Object.keys(candidateLedger.records).filter(k => candidateLedger.records[k].site !== 'opentrackr');
  const removedKey = keys[0];
  candidateLedger.tombstones[removedKey] = { id: removedKey, removedAt: T1, reason: 'authoritative 404' };
  delete candidateLedger.records[removedKey];

  const gate = validateCandidateEdition({ candidateLedger, previousLedger: prevLedger, now: T1 });
  assert.equal(gate.ok, false);
  assert.equal(gate.status, 'quarantined');
  assert.ok(gate.quarantineReasons.some(r => r.name === 'shrinkage_within_threshold'));
});

test('Test 9: Duplicate job locking and interrupted checkpoint resume work idempotently', async () => {
  const stateDir = freshDir('t9-state');
  const lockPath = join(stateDir, 'collection.lock');

  // Active lock prevents duplicate job
  const held = acquireCollectionLock(lockPath, { ownerId: 'job-A', now: () => T1 });
  assert.equal(held.acquired, true);
  const dup = await runCollection({
    windowId: 'win-dup',
    previousLedger: seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 }),
    sources: makeMockSources(),
    stateDir,
    clock: () => T1,
    sleep: async () => {},
  });
  assert.equal(dup.status, 'locked');
  releaseCollectionLock(lockPath, 'job-A');

  // Interrupted job saves checkpoint after first source; resuming completes cleanly
  const prevLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });
  const part1 = await runCollection({
    windowId: 'win-resume',
    previousLedger: prevLedger,
    sources: makeMockSources(),
    trackerAdapter: makeMockTracker(),
    stateDir,
    interruptAfterSource: 'openface',
    clock: () => T1,
    sleep: async () => {},
  });
  assert.equal(part1.status, 'interrupted');
  assert.deepEqual(part1.completedSources, ['openface']);

  const part2 = await runCollection({
    windowId: 'win-resume',
    previousLedger: prevLedger,
    sources: makeMockSources(),
    trackerAdapter: makeMockTracker(),
    stateDir,
    clock: () => T1,
    sleep: async () => {},
  });
  assert.equal(part2.status, 'completed');
  assert.equal(part2.ledger.unresolved.length, 0);
});

test('Test 10 & Test 11: Atomic publication, instant rollback, and historical timestamps surviving failures', async () => {
  const store = new LocalEditionStore(freshDir('t10-store'));
  const mutable = new LocalMutableStore(join(freshDir('t10-db'), 'state.sqlite'));
  const baseFeeds = makeBaselineSnapshot();
  const baseLedger = seedLedgerFromSnapshot(baseFeeds, { now: T0 });

  // Publish Edition 1 (legacy baseline marked partial)
  const ed1Dir = join(freshDir('t10-ed1'), 'ed-001');
  buildEdition({ feeds: baseFeeds, outDir: ed1Dir, editionId: 'ed-001', completeness: 'partial', now: T0, generateModelHtmlPages: false });
  store.stageEdition('ed-001', ed1Dir);
  const pub1 = store.publishEdition({ editionId: 'ed-001', candidateLedger: baseLedger, allowPartialLegacy: true, now: T0 });
  assert.equal(pub1.published, true);
  mutable.appendHistory([{ repo: 'Qwen/Qwen2.5-7B-Instruct', seeders: 12 }], { editionId: 'ed-001', now: T0 });

  // Failed Edition 2 -> MUST NOT replace ed-001, MUST NOT alter ed-001 publishedAt, MUST record failed attempt
  const colFail = await runCollection({
    windowId: 'win-fail',
    previousLedger: baseLedger,
    sources: makeMockSources({ omitOpenfaceRepo: 'meta-llama/Llama-3.1-8B' }),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t10-failstate'),
    clock: () => T1,
    sleep: async () => {},
  });
  const edFailDir = join(freshDir('t10-edfail'), 'ed-fail');
  buildEdition({ feeds: colFail.feeds, outDir: edFailDir, editionId: 'ed-fail', completeness: 'partial', now: T1, generateModelHtmlPages: false });
  store.stageEdition('ed-fail', edFailDir);
  const pubFail = store.publishEdition({ editionId: 'ed-fail', candidateLedger: colFail.ledger, previousLedger: baseLedger, now: T1 });
  assert.equal(pubFail.published, false);

  const ptrAfterFail = store.getPointer();
  assert.equal(ptrAfterFail.currentEditionId, 'ed-001');
  assert.equal(ptrAfterFail.publishedAtMs, T0, 'Original accepted edition timestamp must survive failure');
  assert.equal(ptrAfterFail.lastAttempt.ok, false, 'Failed attempt must be visible immediately');
  assert.equal(mutable.readHistory('Qwen/Qwen2.5-7B-Instruct').days.length, 1, 'History must not advance on failed edition');

  // Publish Complete Edition 2 -> atomic switch -> then instant rollback to ed-001
  const colOk = await runCollection({
    windowId: 'win-ok2',
    previousLedger: baseLedger,
    sources: makeMockSources(),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t10-okstate'),
    clock: () => T1,
    sleep: async () => {},
  });
  const ed2Dir = join(freshDir('t10-ed2'), 'ed-002');
  buildEdition({ feeds: colOk.feeds, outDir: ed2Dir, editionId: 'ed-002', completeness: 'complete', now: T1, generateModelHtmlPages: false });
  store.stageEdition('ed-002', ed2Dir);
  const pub2 = store.publishEdition({ editionId: 'ed-002', candidateLedger: colOk.ledger, previousLedger: baseLedger, now: T1 });
  assert.equal(pub2.published, true);
  assert.equal(store.getPointer().currentEditionId, 'ed-002');
  assert.equal(store.getPointer().previousEditionId, 'ed-001');

  const rb = store.rollbackEdition(null, { now: T1 + 5000, reason: 'test rollback' });
  assert.equal(rb.rolledBack, true);
  assert.equal(store.getPointer().currentEditionId, 'ed-001');
  mutable.close();
});

test('Test 12: Correct handling of licence-gated listings (no direct magnets, source link preserved)', async () => {
  const prevLedger = seedLedgerFromSnapshot(makeBaselineSnapshot(), { now: T0 });
  // Even if an upstream/privileged mock tries to inject a magnet on a gated row, sanitiser strips it!
  const col = await runCollection({
    windowId: 'win-test12',
    previousLedger: prevLedger,
    sources: makeMockSources({ injectGatedMagnet: true }),
    trackerAdapter: makeMockTracker(),
    stateDir: freshDir('t12-state'),
    clock: () => T1,
    sleep: async () => {},
  });

  const gemmaRec = Object.values(col.ledger.records).find(r => r.repo === 'google/gemma-2-9b');
  assert.ok(gemmaRec);
  assert.equal(gemmaRec.gated, true);
  assert.equal(gemmaRec.row.magnet, null, 'Gated listing must never carry direct magnet');
  assert.equal(gemmaRec.row.infohash, null, 'Gated listing must never carry direct infohash');
  assert.equal(gemmaRec.row.url, 'https://pirateface.co/google/gemma-2-9b');

  const edDir = join(freshDir('t12-ed'), 'ed-gemma');
  buildEdition({ feeds: col.feeds, outDir: edDir, editionId: 'ed-gemma', completeness: 'complete', now: T1, generateModelHtmlPages: true });
  const csv = readFileSync(join(edDir, 'exports/catalog.csv'), 'utf8');
  const gemmaLine = csv.split('\n').find(l => l.startsWith('google/gemma-2-9b,'));
  assert.ok(gemmaLine, 'Gemma row must exist in CSV export');
  assert.ok(gemmaLine.includes('https://pirateface.co/google/gemma-2-9b'));
  assert.ok(!gemmaLine.includes('magnet:?'), 'CSV export must never include magnet on gated row');

  const modelHtml = readFileSync(join(edDir, 'model/google/gemma-2-9b/index.html'), 'utf8');
  assert.ok(modelHtml.includes('Licence gate'));
  assert.ok(!modelHtml.includes('magnet:?'));
});
