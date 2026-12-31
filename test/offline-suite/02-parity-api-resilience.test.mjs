// Offline verification suite — Part 2: Search Parity (>=100 queries), API & Exports,
// Accessibility, Concurrency, Backup/Restore, and Complete Offline Operation.
// Covers required tests 13 through 18 against data/cloudflare-trial.json.gz.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { listing } from '../../lib/catalog.mjs';
import { buildSearchIndex, querySearchIndex } from '../../lib/search-index.mjs';
import { buildEdition, buildRecoveryPackage } from '../../lib/edition.mjs';
import { seedLedgerFromSnapshot } from '../../lib/collection-ledger.mjs';
import { LocalEditionStore } from '../../lib/storage/local-edition-store.mjs';
import { LocalMutableStore } from '../../lib/storage/local-mutable-store.mjs';
import { createQueryApi } from '../../lib/query-api.mjs';
import { createLocalServer } from '../../tools/serve-local.mjs';
import { classifyFreshness } from '../../lib/freshness.mjs';

const SNAPSHOT_PATH = [process.env.SF_SNAPSHOT_PATH, 'data/cloudflare-trial.json.gz'].find(p => p && existsSync(p));
const RUN_ROOT = join(tmpdir(), 'sf-test-runs', `suite02-${Date.now()}-${randomUUID().slice(0, 6)}`);
mkdirSync(RUN_ROOT, { recursive: true });
function freshDir(label) {
  const d = join(RUN_ROOT, `${label}-${randomUUID().slice(0, 6)}`);
  mkdirSync(d, { recursive: true });
  return d;
}

const snapshotBytes = readFileSync(SNAPSHOT_PATH);
const snapshotSha256 = createHash('sha256').update(snapshotBytes).digest('hex');
// Fixed fixture expectations keyed by snapshot SHA-256; newer snapshots are verified
// against independent reference results from lib/catalog.mjs at the same simulated time.
const KNOWN_FIXTURES = {
  '39dec9f5193551307542281493dafc5c3cf892c82495c95b05b80c2eca352dbd': {
    label: '2026-12-28',
    browse: 3997,
    groupedExport: 4008,
    swarms: 5030,
    sampleRepo: 'Qwen/Qwen2.5-7B-Instruct',
  },
};
const fixtureExpectation = KNOWN_FIXTURES[snapshotSha256] || null;
const feeds = JSON.parse(gunzipSync(snapshotBytes).toString('utf8'));
const BOOKKEEPING = new Set(['worthsaving', 'hfmeta', 'family', 'pings']);
const rows = Object.entries(feeds).filter(([k]) => !BOOKKEEPING.has(k)).flatMap(([, f]) => f.rows || []);
const lastFetch = Math.max(0, ...Object.values(feeds).map(f => f.fetchedAt || 0));
const FROZEN_NOW = lastFetch + 60_000;
const REFERENCE_BROWSE = listing(rows, { view: 'browse' }, FROZEN_NOW);
const REFERENCE_ALL = listing(rows, { all: true }, FROZEN_NOW);
const SAMPLE_REPO = fixtureExpectation?.sampleRepo || REFERENCE_BROWSE.items[0]?.repo || 'Qwen/Qwen2.5-7B-Instruct';

// Build one full production-scale edition from current.gz (with ALL static model HTML pages!)
const fullEdDir = join(freshDir('full-ed'), 'ed-2026-12-28-partial');
const tBuild0 = performance.now();
const built = buildEdition({
  feeds,
  outDir: fullEdDir,
  editionId: 'ed-2026-12-28-partial',
  completeness: 'partial',
  now: FROZEN_NOW,
  generateModelHtmlPages: true,
});
const buildElapsedMs = performance.now() - tBuild0;

console.log('[METRICS] Full edition build:', JSON.stringify({
  buildElapsedMs: Math.round(buildElapsedMs),
  searchIndexGzipBytes: built.manifest.searchIndexGzipBytes,
  searchIndexRawBytes: built.manifest.searchIndexRawBytes,
  counts: built.manifest.counts,
  limits: built.manifest.limits,
  rssMiB: Number((process.memoryUsage().rss / 1048576).toFixed(1)),
}));

test('Test 13: Search parity across >= 100 representative queries at frozen timestamp', () => {
  const idx = buildSearchIndex(rows, {
    editionId: 'ed-parity',
    generatedAt: FROZEN_NOW,
    lastFetch,
    worthSavingRows: feeds.worthsaving?.rows || [],
  });

  // Verify counting rules preserved against independent reference results and fixture-specific totals
  const browseRef = REFERENCE_BROWSE;
  const allRef = REFERENCE_ALL;
  const browseIdx = querySearchIndex(idx, { view: 'browse' });
  const allIdx = querySearchIndex(idx, { all: true });
  assert.equal(browseIdx.total, browseRef.total);
  assert.equal(browseIdx.swarms, browseRef.swarms);
  assert.equal(allIdx.total, allRef.total);
  assert.equal(allIdx.swarms, allRef.swarms);
  if (fixtureExpectation) {
    assert.equal(browseRef.total, fixtureExpectation.browse);
    assert.equal(browseIdx.total, fixtureExpectation.browse);
    assert.equal(browseIdx.swarms, fixtureExpectation.swarms);
    assert.equal(allRef.total, fixtureExpectation.groupedExport);
    assert.equal(allIdx.total, fixtureExpectation.groupedExport);
  }

  const searchTerms = [
    'qwen', 'llama', 'mistral', 'gemma', 'deepseek', 'phi', 'whisper', 'flux', 'sdxl', 'codellama',
    'yi', 'falcon', 'mixtral', 'smollm', 'olmo', 'granite', 'starcoder', 'nomic', 'bge', 'jina',
    '7b', '8b', '14b', '32b', '70b', '0.5b', '1.5b', '3b', 'instruct', 'chat',
    'gguf', 'fp8', 'awq', 'gptq', 'q4_k_m', 'q8_0', 'coder', 'vision', 'vl', 'embed',
    'audio', 'tts', 'speech', 'ocr', 'math', 'reasoning', 'r1', 'v3', '2.5', '3.1',
  ];
  const queries = [
    { view: 'browse', page: 1 },
    { view: 'browse', page: 2 },
    { view: 'browse', page: 10 },
    { view: 'popular', page: 1 },
    { view: 'popular', page: 3 },
    { view: 'at-risk', page: 1 },
    { view: 'at-risk', availability: 'low' },
    { view: 'browse', sort: 'repo', dir: 'asc' },
    { view: 'browse', sort: 'repo', dir: 'desc' },
    { view: 'browse', sort: 'seeders', dir: 'desc' },
    { view: 'browse', sort: 'leechers', dir: 'desc' },
    { view: 'browse', sort: 'sizeBytes', dir: 'desc' },
    { view: 'browse', sort: 'sizeBytes', dir: 'asc' },
    { view: 'browse', sort: 'reportedSeeds', dir: 'desc' },
    { view: 'browse', availability: 'seeded' },
    { view: 'browse', availability: 'zero' },
    { view: 'browse', availability: 'unknown' },
    { view: 'browse', availability: 'magnet' },
    { format: 'gguf' },
    { format: 'safetensors' },
    { format: 'unknown' },
    { source: 'pirateface' },
    { source: 'openface' },
    { source: 'nostrface' },
    { source: 'aiseedbank' },
    { source: 'atomicchat' },
    { source: 'modelregistry' },
    { source: 'libreagi' },
    { source: 'mistral' },
    { source: 'opentrackr' },
    { source: 'both' },
    { owner: 'Qwen' },
    { owner: 'meta-llama' },
    { owner: 'mistralai' },
    { owner: 'google' },
    { owner: 'deepseek-ai' },
    { minSize: 1e9, maxSize: 10e9 },
    { minSize: 10e9, maxSize: 50e9 },
    { minSize: 50e9 },
    { maxSize: 1e9 },
    { minSeeders: 1 },
    { minSeeders: 5 },
    { minSeeders: 20 },
    { license: 'apache-2.0' },
    { license: 'mit' },
    { license: 'unknown' },
    { quant: 'q4' },
    { quant: 'q8' },
    { quant: 'fp8' },
    { q: 'qwen', format: 'gguf' },
    { q: 'llama', format: 'safetensors', minSize: 1e9 },
    { q: 'mistral', source: 'pirateface' },
    { q: 'gemma', owner: 'google' },
    { q: 'deepseek', availability: 'magnet' },
    { q: 'qwen 7b', sort: 'seeders', dir: 'desc' },
    { q: 'llama 8b', sort: 'sizeBytes', dir: 'asc' },
    { model: 'Qwen/Qwen2.5-7B-Instruct' },
    { model: 'google/gemma-2-9b' },
    ...searchTerms.map(t => ({ q: t })),
  ];

  assert.ok(queries.length >= 100, `Expected >= 100 queries, got ${queries.length}`);

  let exactMatches = 0;
  const diffs = [];
  const tQ0 = performance.now();
  for (const opts of queries) {
    const ref = listing(rows, opts, FROZEN_NOW);
    const got = querySearchIndex(idx, opts);
    const refTop = ref.items.slice(0, 10).map(i => i.repo);
    const gotTop = got.items.slice(0, 10).map(i => i.repo);
    if (ref.total === got.total && JSON.stringify(refTop) === JSON.stringify(gotTop)) {
      exactMatches++;
    } else {
      diffs.push({ opts, refTotal: ref.total, gotTotal: got.total, refTop: refTop.slice(0, 3), gotTop: gotTop.slice(0, 3) });
    }
  }
  const avgQueryMs = (performance.now() - tQ0) / queries.length;
  console.log(`[METRICS] Search parity: ${exactMatches}/${queries.length} exact matches, avg ${avgQueryMs.toFixed(2)} ms/query`);
  assert.equal(diffs.length, 0, `Parity mismatches: ${JSON.stringify(diffs.slice(0, 3))}`);
});

test('Test 14: Full API, export parity, retired voting (410), unified 26h/48h freshness & DB-offline fallback', () => {
  const store = new LocalEditionStore(freshDir('t14-store'));
  store.stageEdition('ed-2026-12-28-partial', fullEdDir);
  const ledger = seedLedgerFromSnapshot(feeds, { now: FROZEN_NOW });
  const pub = store.publishEdition({ editionId: 'ed-2026-12-28-partial', candidateLedger: ledger, allowPartialLegacy: true, now: FROZEN_NOW });
  assert.equal(pub.published, true);

  // API without mutable DB -> degrades gracefully, history still available from saved edition!
  const apiNoDb = createQueryApi({ editionStore: store, mutableStore: null, allowLive: false });

  const voteRes = apiNoDb.handleRequest({ method: 'POST', path: '/api/vote', body: { repo: 'Qwen/Qwen2.5-7B-Instruct', vote: 'up' } }, FROZEN_NOW);
  assert.equal(voteRes.status, 410);
  assert.equal(JSON.parse(voteRes.body).error, 'voting_retired');

  const statusRes = apiNoDb.handleRequest({ method: 'GET', path: '/api/status' }, FROZEN_NOW);
  assert.equal(statusRes.status, 200);
  const st = JSON.parse(statusRes.body);
  assert.equal(st.state, 'current');
  assert.equal(st.completeness, 'partial');
  assert.equal(st.votingRetired, true);

  // Verify 26h overdue and 48h prominent warning freshness thresholds
  const f25 = classifyFreshness({ lastSuccessfulEditionAt: lastFetch }, lastFetch + 25 * 3600 * 1000);
  const f27 = classifyFreshness({ lastSuccessfulEditionAt: lastFetch }, lastFetch + 27 * 3600 * 1000);
  const f49 = classifyFreshness({ lastSuccessfulEditionAt: lastFetch }, lastFetch + 49 * 3600 * 1000);
  assert.equal(f25.state, 'current');
  assert.equal(f27.state, 'overdue');
  assert.equal(f49.state, 'critical_stale');
  assert.equal(f49.severity, 'warning_prominent');

  // History fallback when mutable DB is unavailable
  const histRes = apiNoDb.handleRequest({ method: 'GET', path: '/api/history', query: { repo: SAMPLE_REPO } }, FROZEN_NOW);
  assert.equal(histRes.status, 200);
  const hist = JSON.parse(histRes.body);
  assert.equal(hist.source, 'saved_edition_fallback');
  assert.equal(hist.days.length, 1);

  // Model detail & related versions
  const modelRes = apiNoDb.handleRequest({ method: 'GET', path: '/api/catalog', query: { model: SAMPLE_REPO } }, FROZEN_NOW);
  assert.equal(modelRes.status, 200);
  const modelBody = JSON.parse(modelRes.body);
  assert.equal(modelBody.item.repo, SAMPLE_REPO);
  assert.ok(modelBody.item.packs.length >= 1);

  // JSON & CSV exports
  const jsonExp = apiNoDb.handleRequest({ method: 'GET', path: '/api/catalog', query: { export: '1', format: 'json' } }, FROZEN_NOW);
  assert.equal(jsonExp.status, 200);
  const jsonTotal = JSON.parse(jsonExp.body).total;
  assert.equal(jsonTotal, REFERENCE_ALL.total);
  if (fixtureExpectation) assert.equal(jsonTotal, fixtureExpectation.groupedExport);

  const csvExp = apiNoDb.handleRequest({ method: 'GET', path: '/api/catalog', query: { export: '1', format: 'csv' } }, FROZEN_NOW);
  assert.equal(csvExp.status, 200);
  const csvLines = csvExp.body.trim().split('\n');
  assert.equal(csvLines.length, REFERENCE_ALL.total + 1); // header + grouped items
  if (fixtureExpectation) assert.equal(csvLines.length, fixtureExpectation.groupedExport + 1);
});

test('Test 15: Accessibility, responsive layout, static limits (<20k files, <25 MiB) & zero vendor dependency', () => {
  assert.equal(built.manifest.limits.within20kFileLimit, true);
  assert.equal(built.manifest.limits.within25MiBFileLimit, true);
  assert.ok(built.manifest.searchIndexGzipBytes < 500 * 1024, `Search index gzip ${built.manifest.searchIndexGzipBytes} must be < 500 KB`);

  const html = readFileSync(join(fullEdDir, 'index.html'), 'utf8');
  assert.ok(html.includes('lang="en-AU"'));
  assert.ok(html.includes('class="skip-link"'));
  assert.ok(html.includes('<main id="main-content">'));
  assert.ok(html.includes('aria-label="Primary navigation"'));
  assert.ok(html.includes('role="search"'));
  assert.ok(html.includes('aria-live="polite"'));
  assert.ok(html.includes('<th scope="col" role="columnheader">'));
  const css = readFileSync(join(fullEdDir, built.manifest.pageAssets.stylePath), 'utf8');
  assert.ok(html.includes('/' + built.manifest.pageAssets.stylePath));
  assert.ok(css.includes('min-height:44px'));
  assert.ok(css.includes('@media (max-width: 640px)'));
  assert.ok(css.includes('@media (forced-colors: active)'));
  assert.ok(!html.includes('data-rate='), 'No voting buttons in HTML');
  assert.ok(!html.includes('vercel.app') && !html.includes('github.com') && !html.includes('swarm.qcai.uk'), 'Zero runtime dependency on Vercel, GitHub, or canonical site');
});

test('Test 16: Local concurrency testing (atomic writes to mutable SQLite store)', async () => {
  const dbPath = join(freshDir('t16-db'), 'concurrent.sqlite');
  const storeA = new LocalMutableStore(dbPath, { mirrorId: 'mirror-a' });
  const storeB = new LocalMutableStore(dbPath, { mirrorId: 'mirror-a' });

  const ops = [];
  for (let i = 0; i < 60; i++) {
    const s = i % 2 === 0 ? storeA : storeB;
    ops.push(Promise.resolve().then(() => {
      s.recordView({ repo: 'Qwen/Qwen2.5-7B-Instruct', client: `client-${i}`, ip: `10.0.0.${i}` }, FROZEN_NOW);
      s.recordVisit({ ip: `10.0.0.${i % 20}`, userAgent: 'test-ua' }, FROZEN_NOW);
      s.allowRateLimit('concurrency-key', { limit: 1000, windowMs: 60000 }, FROZEN_NOW);
    }));
  }
  await Promise.all(ops);

  const counts = storeA.counts24(FROZEN_NOW);
  assert.equal(counts['Qwen/Qwen2.5-7B-Instruct'], 60);
  const visits = storeA.visitStats(FROZEN_NOW);
  assert.equal(visits.totals.pageViews, 60);
  assert.equal(visits.totals.uniqueVisitors, 20);
  storeA.close();
  storeB.close();
});

test('Test 17: Backup and restore from an empty local directory', () => {
  const origStoreDir = freshDir('t17-orig-store');
  const origDbPath = join(freshDir('t17-orig-db'), 'mutable.sqlite');
  const backupDir = freshDir('t17-backup');
  const restoredStoreDir = freshDir('t17-restored-store');
  const restoredDbPath = join(freshDir('t17-restored-db'), 'mutable.sqlite');

  const store = new LocalEditionStore(origStoreDir);
  store.stageEdition('ed-2026-12-28-partial', fullEdDir);
  const ledger = seedLedgerFromSnapshot(feeds, { now: FROZEN_NOW });
  store.publishEdition({ editionId: 'ed-2026-12-28-partial', candidateLedger: ledger, allowPartialLegacy: true, now: FROZEN_NOW });

  const db = new LocalMutableStore(origDbPath, { mirrorId: 'primary' });
  db.recordView({ repo: 'Qwen/Qwen2.5-7B-Instruct', client: 'c1' }, FROZEN_NOW);
  db.appendHistory([{ repo: 'Qwen/Qwen2.5-7B-Instruct', seeders: 15 }], { editionId: 'ed-2026-12-28-partial', now: FROZEN_NOW });

  store.exportBackup(backupDir);
  const dbBackup = db.backupToFile(join(backupDir, 'mutable.sqlite'));
  db.close();

  // Restore into completely empty directories
  const restoredStore = new LocalEditionStore(restoredStoreDir);
  const resEd = restoredStore.restoreBackup(backupDir);
  assert.equal(resEd.pointer.currentEditionId, 'ed-2026-12-28-partial');
  assert.ok(existsSync(join(restoredStore.getCurrentEditionDir(), 'manifest.json')));

  const restoredDb = new LocalMutableStore(restoredDbPath, { mirrorId: 'primary' });
  restoredDb.restoreFromFile(dbBackup);
  assert.equal(restoredDb.counts24(FROZEN_NOW)['Qwen/Qwen2.5-7B-Instruct'], 1);
  assert.equal(restoredDb.readHistory('Qwen/Qwen2.5-7B-Instruct').days[0].seeders, 15);
  restoredDb.close();
});

test('Test 18: Complete operation with external network access unavailable + emergency recovery package', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (!s.startsWith('http://127.0.0.1:')) {
      const err = new Error(`External network disabled in offline test: ${s}`);
      err.code = 'ENETUNREACH';
      throw err;
    }
    return realFetch(url);
  };

  const storeDir = freshDir('t18-store');
  const dbPath = join(freshDir('t18-db'), 'state.sqlite');
  const recoveryDir = join(freshDir('t18-recovery'), 'recovery-pkg');

  const store = new LocalEditionStore(storeDir);
  store.stageEdition('ed-2026-12-28-partial', fullEdDir);
  const ledger = seedLedgerFromSnapshot(feeds, { now: FROZEN_NOW });
  store.publishEdition({ editionId: 'ed-2026-12-28-partial', candidateLedger: ledger, allowPartialLegacy: true, now: FROZEN_NOW });

  const rec = buildRecoveryPackage(store.getCurrentEditionDir(), recoveryDir);
  assert.ok(existsSync(join(rec.recoveryDir, 'RECOVERY-README.txt')));
  assert.ok(existsSync(join(rec.recoveryDir, 'exports/snapshot.json.gz')));

  const app = createLocalServer({ storeRoot: storeDir, dbPath, host: '127.0.0.1', port: 0 });
  try {
    const { host, port } = await app.start();
    const base = `http://${host}:${port}`;

    const rHome = await fetch(`${base}/`);
    assert.equal(rHome.status, 200);
    assert.ok((await rHome.text()).includes('Swarm Finder'));

    const rSearch = await fetch(`${base}/api/catalog?q=qwen&format=gguf`);
    assert.equal(rSearch.status, 200);
    const body = await rSearch.json();
    assert.ok(body.total > 0);

    const rLive = await fetch(`${base}/api/catalog?q=qwen&live=1`);
    assert.equal(rLive.status, 503);

    const rVote = await fetch(`${base}/api/vote`, { method: 'POST', body: '{}' });
    assert.equal(rVote.status, 410);

    const rFeed = await fetch(`${base}/feeds/atom.xml`);
    assert.equal(rFeed.status, 200);
    assert.ok((await rFeed.text()).includes('<feed xmlns="http://www.w3.org/2005/Atom">'));

    const rCsv = await fetch(`${base}/exports/catalog.csv`);
    assert.equal(rCsv.status, 200);
  } finally {
    await app.close();
    globalThis.fetch = realFetch;
  }
});
