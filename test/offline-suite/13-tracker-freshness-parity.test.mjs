// Offline regression suite — Per-report tracker freshness parity across
// search index, browser search runtime, saved-edition API, and exports.

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { listing, isRecentReport, reportTimestamp } from '../../lib/catalog.mjs';
import { buildSearchIndex, querySearchIndex } from '../../lib/search-index.mjs';
import { browserSearchAssets } from '../../lib/browser-search.mjs';
import { buildEdition } from '../../lib/edition.mjs';
import { seedLedgerFromSnapshot } from '../../lib/collection-ledger.mjs';
import { LocalEditionStore } from '../../lib/storage/local-edition-store.mjs';
import { createQueryApi } from '../../lib/query-api.mjs';

const HOUR = 3_600_000;
const NOW = 1_767_150_000_000;
const RUN_ROOT = join(tmpdir(), 'sf-test-runs', `suite13-${Date.now()}-${randomUUID().slice(0, 6)}`);
mkdirSync(RUN_ROOT, { recursive: true });

function hashHex(n) {
  return String(n).padStart(40, 'a');
}

function makePack({ repo, hash, site = 'pirateface', listed = true, seeders = 4, leechers = 1,
  observedAt = NOW - 5 * 60_000, fetchedAt = NOW - 5 * 60_000,
  format = 'gguf', quant = 'Q4_K_M', license = 'mit', sizeBytes = 4_000_000_000 }) {
  return {
    site, repo, infohash: hash, listed, seeders, leechers,
    observedAt, fetchedAt, format, quant, license, sizeBytes,
    magnet: `magnet:?xt=urn:btih:${hash}`,
  };
}

function makeTracker({ repo, hash, seeders = 3, leechers = 0, observedAt, fetchedAt }) {
  return {
    site: 'opentrackr', repo, infohash: hash, seeders, leechers,
    observedAt, fetchedAt,
  };
}

// Build a synthetic fixture covering every required tracker freshness edge case.
function buildFreshnessFixture() {
  const rows = [
    // 1. Stale tracker + fresh publisher on the same hash (Codex 31 Dec reproduction)
    makePack({ repo: 'org/stale-trk-fresh-pub', hash: hashHex(1), observedAt: NOW - 5 * 60_000, fetchedAt: NOW - 5 * 60_000 }),
    makeTracker({ repo: 'org/stale-trk-fresh-pub', hash: hashHex(1), seeders: 7, observedAt: NOW - 2 * HOUR, fetchedAt: NOW - 2 * HOUR }),

    // 2. Stale publisher + fresh tracker on the same hash
    makePack({ repo: 'org/stale-pub-fresh-trk', hash: hashHex(2), observedAt: NOW - 3 * HOUR, fetchedAt: NOW - 3 * HOUR, quant: 'Q8_0', format: 'safetensors' }),
    makeTracker({ repo: 'org/stale-pub-fresh-trk', hash: hashHex(2), seeders: 6, observedAt: NOW - 10 * 60_000, fetchedAt: NOW - 10 * 60_000 }),

    // 3. Missing timestamps on tracker (both null/undefined) + fresh publisher
    makePack({ repo: 'org/missing-trk-ts', hash: hashHex(3) }),
    makeTracker({ repo: 'org/missing-trk-ts', hash: hashHex(3), seeders: 5, observedAt: null, fetchedAt: null }),

    // 4. Tracker missing observedAt but having fresh fetchedAt (fallback allowed for opentrackr)
    makePack({ repo: 'org/trk-fetched-only-fresh', hash: hashHex(4) }),
    makeTracker({ repo: 'org/trk-fetched-only-fresh', hash: hashHex(4), seeders: 5, observedAt: null, fetchedAt: NOW - 15 * 60_000 }),

    // 5. Exact 1h lower boundary (NOW - HOUR -> excluded because strict >)
    makePack({ repo: 'org/boundary-exact-1h', hash: hashHex(5) }),
    makeTracker({ repo: 'org/boundary-exact-1h', hash: hashHex(5), seeders: 4, observedAt: NOW - HOUR, fetchedAt: NOW - HOUR }),

    // 6. Just inside 1h lower boundary (NOW - HOUR + 1 -> included)
    makePack({ repo: 'org/boundary-inside-1h', hash: hashHex(6) }),
    makeTracker({ repo: 'org/boundary-inside-1h', hash: hashHex(6), seeders: 4, observedAt: NOW - HOUR + 1, fetchedAt: NOW - HOUR + 1 }),

    // 7. Just outside 1h lower boundary (NOW - HOUR - 1 -> excluded)
    makePack({ repo: 'org/boundary-outside-1h', hash: hashHex(7) }),
    makeTracker({ repo: 'org/boundary-outside-1h', hash: hashHex(7), seeders: 4, observedAt: NOW - HOUR - 1, fetchedAt: NOW - HOUR - 1 }),

    // 8. Exact +60s future allowance (NOW + 60000 -> included because <=)
    makePack({ repo: 'org/boundary-future-60s', hash: hashHex(8) }),
    makeTracker({ repo: 'org/boundary-future-60s', hash: hashHex(8), seeders: 4, observedAt: NOW + 60_000, fetchedAt: NOW + 60_000 }),

    // 9. +61s future (NOW + 60001 -> excluded)
    makePack({ repo: 'org/boundary-future-61s', hash: hashHex(9) }),
    makeTracker({ repo: 'org/boundary-future-61s', hash: hashHex(9), seeders: 4, observedAt: NOW + 60_001, fetchedAt: NOW + 60_001 }),

    // 10. Zero seeder count on fresh tracker
    makePack({ repo: 'org/zero-seeders-fresh-trk', hash: hashHex(10), seeders: 0, leechers: 0 }),
    makeTracker({ repo: 'org/zero-seeders-fresh-trk', hash: hashHex(10), seeders: 0, leechers: 0, observedAt: NOW - 5 * 60_000, fetchedAt: NOW - 5 * 60_000 }),

    // 11. Unknown (null) seeder count on fresh tracker + stale publisher
    makePack({ repo: 'org/unknown-seeders-fresh-trk', hash: hashHex(11), seeders: null, leechers: null, observedAt: NOW - 2 * HOUR, fetchedAt: NOW - 2 * HOUR }),
    makeTracker({ repo: 'org/unknown-seeders-fresh-trk', hash: hashHex(11), seeders: null, leechers: null, observedAt: NOW - 5 * 60_000, fetchedAt: NOW - 5 * 60_000 }),

    // 12. Different hashes within the same model:
    //     Hash A has Pirate Face (listed: true, gguf) + stale tracker.
    //     Hash B has OpenFace (not Pirate Face, safetensors) + fresh tracker.
    makePack({ repo: 'org/split-hashes-model', hash: hashHex(12), site: 'pirateface', listed: true, format: 'gguf', quant: 'Q4_K_M', seeders: 8 }),
    makeTracker({ repo: 'org/split-hashes-model', hash: hashHex(12), seeders: 8, observedAt: NOW - 3 * HOUR, fetchedAt: NOW - 3 * HOUR }),
    makePack({ repo: 'org/split-hashes-model', hash: hashHex(13), site: 'openface', listed: false, format: 'safetensors', quant: 'FP8', seeders: 3 }),
    makeTracker({ repo: 'org/split-hashes-model', hash: hashHex(13), seeders: 3, observedAt: NOW - 5 * 60_000, fetchedAt: NOW - 5 * 60_000 }),

    // 13. Non-listed Pirate Face row + fresh tracker (listed: false must NOT satisfy 'both')
    makePack({ repo: 'org/pf-unlisted-fresh-trk', hash: hashHex(14), site: 'pirateface', listed: false, format: 'gguf', quant: 'Q4_K_M' }),
    makeTracker({ repo: 'org/pf-unlisted-fresh-trk', hash: hashHex(14), seeders: 5, observedAt: NOW - 5 * 60_000, fetchedAt: NOW - 5 * 60_000 }),

    // 14. Same-pack Pirate Face listed + fresh tracker (positive control for 'both' with combined filters)
    makePack({ repo: 'org/same-pack-both', hash: hashHex(15), site: 'pirateface', listed: true, format: 'gguf', quant: 'Q4_K_M', license: 'apache-2.0', sizeBytes: 8_000_000_000, seeders: 12 }),
    makeTracker({ repo: 'org/same-pack-both', hash: hashHex(15), seeders: 12, observedAt: NOW - 2 * 60_000, fetchedAt: NOW - 2 * 60_000 }),
  ];
  return rows;
}

test('Shared per-report freshness predicate enforces exact boundaries and missing timestamps', () => {
  assert.equal(reportTimestamp({ observedAt: 100, fetchedAt: 200 }), 100);
  assert.equal(reportTimestamp({ observedAt: null, fetchedAt: 200 }), 200);
  assert.equal(reportTimestamp({ observedAt: null, fetchedAt: null }), null);

  assert.equal(isRecentReport({ site: 'opentrackr', observedAt: NOW - HOUR }, NOW), false);
  assert.equal(isRecentReport({ site: 'opentrackr', observedAt: NOW - HOUR + 1 }, NOW), true);
  assert.equal(isRecentReport({ site: 'opentrackr', observedAt: NOW - HOUR - 1 }, NOW), false);
  assert.equal(isRecentReport({ site: 'opentrackr', observedAt: NOW + 60_000 }, NOW), true);
  assert.equal(isRecentReport({ site: 'opentrackr', observedAt: NOW + 60_001 }, NOW), false);
  assert.equal(isRecentReport({ site: 'opentrackr', observedAt: null, fetchedAt: NOW - 10_000 }, NOW), true);
  assert.equal(isRecentReport({ site: 'opentrackr', observedAt: null, fetchedAt: null }, NOW), false);
  assert.equal(isRecentReport({ site: 'openface', observedAt: null, fetchedAt: NOW - 10_000 }, NOW), false);
});

test('Search index, browser search runtime, API, and exports match lib/catalog.mjs across all tracker freshness edge cases', async () => {
  const rows = buildFreshnessFixture();
  const idx = buildSearchIndex(rows, { editionId: 'ed-fresh-test', generatedAt: NOW, lastFetch: NOW });

  const queries = [
    { view: 'browse' },
    { source: 'opentrackr' },
    { source: 'both' },
    { source: 'pirateface' },
    { source: 'opentrackr', format: 'gguf' },
    { source: 'opentrackr', format: 'safetensors' },
    { source: 'both', format: 'gguf' },
    { source: 'both', format: 'safetensors' },
    { source: 'both', quant: 'q4_k_m' },
    { source: 'both', license: 'apache-2.0' },
    { source: 'both', minSize: 5_000_000_000 },
    { source: 'both', minSeeders: 5 },
    { source: 'opentrackr', availability: 'seeded' },
    { source: 'opentrackr', availability: 'zero' },
    { source: 'opentrackr', availability: 'unknown' },
    { source: 'both', availability: 'zero' },
    { source: 'both', availability: 'unknown' },
    { q: 'split', source: 'both' },
    { q: 'split', source: 'both', format: 'gguf' },
    { q: 'stale', source: 'opentrackr' },
    { q: 'boundary', source: 'opentrackr' },
    { q: 'boundary', source: 'both' },
    { all: true },
  ];

  // 1. Direct search index parity against lib/catalog.mjs
  for (const opts of queries) {
    const ref = listing(rows, opts, NOW);
    const got = querySearchIndex(idx, opts);
    assert.equal(got.total, ref.total, `total mismatch for ${JSON.stringify(opts)}`);
    assert.deepEqual(got.items.map(i => i.repo), ref.items.map(i => i.repo), `repo list mismatch for ${JSON.stringify(opts)}`);
  }

  // Explicit assertions on critical edge cases
  const trkRepos = new Set(querySearchIndex(idx, { source: 'opentrackr' }).items.map(i => i.repo));
  assert.equal(trkRepos.has('org/stale-trk-fresh-pub'), false, 'stale tracker + fresh publisher must be excluded');
  assert.equal(trkRepos.has('org/stale-pub-fresh-trk'), true, 'stale publisher + fresh tracker must be included');
  assert.equal(trkRepos.has('org/missing-trk-ts'), false, 'missing tracker timestamps must be excluded');
  assert.equal(trkRepos.has('org/trk-fetched-only-fresh'), true, 'opentrackr fetchedAt fallback must be included');
  assert.equal(trkRepos.has('org/boundary-exact-1h'), false, 'exact 1h lower bound must be excluded');
  assert.equal(trkRepos.has('org/boundary-inside-1h'), true, 'just inside 1h must be included');
  assert.equal(trkRepos.has('org/boundary-outside-1h'), false, 'just outside 1h must be excluded');
  assert.equal(trkRepos.has('org/boundary-future-60s'), true, '+60s future allowance must be included');
  assert.equal(trkRepos.has('org/boundary-future-61s'), false, '+61s future must be excluded');
  assert.equal(trkRepos.has('org/zero-seeders-fresh-trk'), true, 'zero seeder count on fresh tracker must be included');
  assert.equal(trkRepos.has('org/unknown-seeders-fresh-trk'), true, 'unknown seeder count on fresh tracker must be included');

  const bothRepos = new Set(querySearchIndex(idx, { source: 'both' }).items.map(i => i.repo));
  assert.equal(bothRepos.has('org/stale-trk-fresh-pub'), false);
  assert.equal(bothRepos.has('org/pf-unlisted-fresh-trk'), false, 'unlisted Pirate Face must not match both');
  assert.equal(bothRepos.has('org/same-pack-both'), true);

  // Combined pack filter enforces same-pack Pirate Face + fresh tracker requirement
  const splitCombined = querySearchIndex(idx, { source: 'both', format: 'gguf' });
  assert.equal(splitCombined.items.some(i => i.repo === 'org/split-hashes-model'), false,
    'different hashes within same model must not satisfy same-pack both+format filter');

  // 2. Browser search runtime parity (executing the generated browser search script)
  const { runtime } = browserSearchAssets();
  const idxJson = JSON.stringify(idx);
  const idxBytes = Buffer.from(idxJson, 'utf8');
  const idxSha = createHash('sha256').update(idxBytes).digest('hex');
  const sandbox = {
    self: {
      location: { href: 'http://127.0.0.1/', origin: 'http://127.0.0.1' },
      crypto: { subtle: { digest: async (_alg, buf) => createHash('sha256').update(Buffer.from(buf)).digest() } },
    },
    document: {},
    URL, TextDecoder, Uint8Array, Array, JSON, Promise,
    fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => idxBytes.buffer.slice(idxBytes.byteOffset, idxBytes.byteOffset + idxBytes.byteLength) }),
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(runtime, sandbox);
  const runBrowser = sandbox.self.SFSavedSearchRuntime.create();

  for (const opts of [{ source: 'opentrackr' }, { source: 'both' }, { source: 'both', format: 'gguf' }, { source: 'opentrackr', availability: 'zero' }]) {
    const ref = listing(rows, opts, NOW);
    const res = await runBrowser({ url: '/data/search-index.json', editionId: 'ed-fresh-test', sha256: idxSha, query: opts });
    assert.equal(res.total, ref.total, `browser search total mismatch for ${JSON.stringify(opts)}`);
    assert.deepEqual(Array.from(res.items, i => i.repo), ref.items.map(i => i.repo));
  }

  // 3. Edition build, Saved-Edition API, and Exports parity
  const feeds = {
    pirateface: { fetchedAt: NOW, rows: rows.filter(r => r.site === 'pirateface') },
    openface: { fetchedAt: NOW, rows: rows.filter(r => r.site === 'openface') },
    opentrackr: { fetchedAt: NOW, rows: rows.filter(r => r.site === 'opentrackr') },
  };
  const edDir = join(RUN_ROOT, 'ed-fresh-test');
  buildEdition({ feeds, outDir: edDir, editionId: 'ed-fresh-test', completeness: 'partial', now: NOW, generateModelHtmlPages: false });
  const store = new LocalEditionStore(join(RUN_ROOT, 'store'));
  store.stageEdition('ed-fresh-test', edDir);
  const ledger = seedLedgerFromSnapshot(feeds, { now: NOW });
  store.publishEdition({ editionId: 'ed-fresh-test', candidateLedger: ledger, allowPartialLegacy: true, now: NOW });
  const api = createQueryApi({ editionStore: store, mutableStore: null, allowLive: false });

  for (const q of [{ source: 'opentrackr' }, { source: 'both' }, { source: 'both', format: 'gguf' }]) {
    const ref = listing(rows, q, NOW);
    const res = api.handleRequest({ method: 'GET', path: '/api/catalog', query: q }, NOW);
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.total, ref.total, `API total mismatch for ${JSON.stringify(q)}`);
    assert.deepEqual(body.items.map(i => i.repo), ref.items.map(i => i.repo));
  }

  // Exports parity (JSON and CSV)
  const refAll = listing(rows, { all: true }, NOW);
  const apiJsonExp = api.handleRequest({ method: 'GET', path: '/api/catalog', query: { export: '1', format: 'json' } }, NOW);
  assert.equal(apiJsonExp.status, 200);
  assert.equal(JSON.parse(apiJsonExp.body).total, refAll.total);

  const staticJsonExp = JSON.parse(readFileSync(join(edDir, 'exports/catalog.json'), 'utf8'));
  assert.equal(staticJsonExp.total, refAll.total);

  const apiCsvExp = api.handleRequest({ method: 'GET', path: '/api/catalog', query: { export: '1', format: 'csv' } }, NOW);
  assert.equal(apiCsvExp.status, 200);
  assert.equal(apiCsvExp.body.trim().split('\n').length, refAll.total + 1);
  assert.equal(readFileSync(join(edDir, 'exports/catalog.csv'), 'utf8').trim().split('\n').length, refAll.total + 1);
});
