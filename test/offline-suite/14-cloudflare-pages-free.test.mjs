// Offline regression suite — Cloudflare Pages Free static-first edition,
// route audit, disabled visitor/view writes, quota exhaustion behaviour,
// build-storm prevention, hook retry limits, and build timeout budgets.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { buildEdition } from '../../lib/edition.mjs';
import { writeCloudflareSite, buildCloudflare } from '../../lib/hosting/cloudflare-build.mjs';
import { createCloudflareWorker } from '../../lib/hosting/cloudflare-worker.mjs';
import { editionFiles } from '../../lib/hosting/packed-storage.mjs';
import { triggerCloudflareBuild } from '../../deploy/cloudflare/scheduler.mjs';

const RUN_ROOT = join(tmpdir(), 'sf-test-runs', `suite14-${Date.now()}-${randomUUID().slice(0, 6)}`);
mkdirSync(RUN_ROOT, { recursive: true });
const ACCOUNT = 'a'.repeat(32);

function makeSqliteD1(schemaPath) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(schemaPath, 'utf8'));
  const binding = {
    queries: 0,
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async all() {
              binding.queries++;
              return { success: true, results: db.prepare(sql).all(...params) };
            },
            async first() {
              binding.queries++;
              return db.prepare(sql).get(...params) ?? null;
            },
            async run() {
              binding.queries++;
              db.prepare(sql).run(...params);
              return { success: true };
            },
          };
        },
      };
    },
  };
  return { db, binding };
}

function makeFixtureFeeds(now) {
  const H = n => n.toString(16).padStart(40, '0');
  return {
    pirateface: {
      fetchedAt: now,
      rows: [
        {
          site: 'pirateface', repo: 'org/alpha-7b', infohash: H(1),
          magnet: `magnet:?xt=urn:btih:${H(1)}`, listed: true, seeders: 10, leechers: 2,
          sizeBytes: 4_200_000_000, format: 'gguf', quant: 'Q4_K_M', license: 'mit',
          observedAt: now - 300_000, fetchedAt: now - 300_000,
        },
        {
          site: 'pirateface', repo: 'org/beta-14b', infohash: H(2),
          magnet: `magnet:?xt=urn:btih:${H(2)}`, listed: true, seeders: 0, leechers: 0,
          sizeBytes: 8_400_000_000, format: 'safetensors', quant: 'FP8', license: 'apache-2.0',
          observedAt: now - 300_000, fetchedAt: now - 300_000,
        },
      ],
    },
    opentrackr: {
      fetchedAt: now,
      rows: [
        { site: 'opentrackr', repo: 'org/alpha-7b', infohash: H(1), seeders: 10, leechers: 2, observedAt: now - 120_000, fetchedAt: now - 120_000 },
      ],
    },
    worthsaving: {
      fetchedAt: now,
      rows: [
        { site: 'worthsaving', repo: 'org/beta-14b', section: 'needs', downloads: 12345 },
      ],
    },
  };
}

function makeAssetsBinding(outDir) {
  return {
    async fetch(req) {
      const url = new URL(typeof req === 'string' ? req : req.url);
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      if (!rel || rel.endsWith('/')) rel += 'index.html';
      const target = join(outDir, rel);
      if (!existsSync(target)) return new Response('Not found', { status: 404 });
      return new Response(readFileSync(target), { status: 200 });
    },
  };
}

test('Cloudflare Pages Free edition keeps normal navigation 100% static and disables visitor/view writes', async () => {
  const now = Date.parse('2026-12-31T02:00:00Z');
  const edDir = join(RUN_ROOT, 'ed-free');
  const outDir = join(RUN_ROOT, 'cf-free');
  buildEdition({
    feeds: makeFixtureFeeds(now), outDir: edDir, editionId: 'ed-cf-free-1',
    completeness: 'complete', now, generateModelHtmlPages: true,
  });
  const files = editionFiles(edDir, 'ed-cf-free-1');
  const site = writeCloudflareSite({ out: outDir, files, editionId: 'ed-cf-free-1', profile: 'free', now });

  assert.equal(site.profile, 'free');
  assert.ok(site.limits.files < 20000);
  assert.ok(site.limits.largestFileBytes < 25 * 1024 * 1024);

  // _routes.json must exclude all normal pages, feeds, exports, /refresh-status.json, /api/status, /api/visits
  const routes = JSON.parse(readFileSync(join(outDir, '_routes.json'), 'utf8'));
  assert.deepEqual(routes.include, ['/api/catalog', '/api/history', '/api/view', '/api/visit', '/api/vote', '/api/votes']);
  assert.equal(routes.include.includes('/refresh-status.json'), false);
  assert.equal(routes.include.includes('/api/*'), false);

  // Static files exist for normal navigation + precomputed endpoints
  for (const rel of [
    'index.html', 'popular/index.html', 'at-risk/index.html', 'worth-saving/index.html',
    'sources/index.html', 'docs/index.html', 'privacy/index.html',
    'feeds/atom.xml', 'feeds/feed.json', 'exports/catalog.json', 'exports/catalog.csv',
    'refresh-status.json', 'api/status', 'api/visits',
    'data/api-browse.json', 'data/api-popular.json', 'data/api-at-risk.json',
    '_headers', '_routes.json', '_worker.js', '404.html',
  ]) {
    assert.equal(existsSync(join(outDir, rel)), true, `expected static file: ${rel}`);
  }

  // HTML pages disable visitor writes and do not poll /refresh-status.json dynamically
  const homeHtml = readFileSync(join(outDir, 'index.html'), 'utf8');
  assert.match(homeHtml, /data-visitor-writes="disabled"/);
  assert.doesNotMatch(homeHtml, /data-refresh-status="true"/);

  // Static /api/status and /api/visits contain expected JSON
  const staticStatus = JSON.parse(readFileSync(join(outDir, 'api/status'), 'utf8'));
  assert.equal(staticStatus.editionId, 'ed-cf-free-1');
  assert.equal(staticStatus.votingRetired, true);
  assert.equal(staticStatus.visitorWritesDisabled, true);
  assert.equal(staticStatus.profile, 'cloudflare-pages-free');

  const staticVisits = JSON.parse(readFileSync(join(outDir, 'api/visits'), 'utf8'));
  assert.equal(staticVisits.disabled, true);
  assert.deepEqual(staticVisits.totals, { pageViews: 0, uniqueVisitors: 0 });

  const staticRefresh = JSON.parse(readFileSync(join(outDir, 'refresh-status.json'), 'utf8'));
  assert.equal(staticRefresh.failed, false);
  assert.equal(staticRefresh.editionId, 'ed-cf-free-1');

  // _headers sets JSON Content-Type for extensionless static /api/status and /api/visits
  const headersText = readFileSync(join(outDir, '_headers'), 'utf8');
  assert.match(headersText, /\/api\/status[\s\S]*Content-Type: application\/json/);
  assert.match(headersText, /\/api\/visits[\s\S]*Content-Type: application\/json/);

  // Worker in Free mode executes ZERO D1 queries and enforces documented route behaviour
  const worker = createCloudflareWorker(site.deployment, { clock: () => now });
  const assets = makeAssetsBinding(outDir);
  const env = { ASSETS: assets, SF_CLOUDFLARE_ENV: 'production' }; // Notice: NO SF_VISITORS binding at all!
  const call = (p, init = {}) => worker.fetch(new Request('https://mirror.example' + p, init), env);

  // Voting retired (410), visitor/view writes disabled (410)
  assert.equal((await call('/api/vote', { method: 'POST', body: '{}' })).status, 410);
  assert.equal((await call('/api/votes', { method: 'GET' })).status, 410);
  assert.equal((await call('/api/view', { method: 'POST', body: '{"repo":"org/alpha-7b"}' })).status, 410);
  assert.equal((await call('/api/visit', { method: 'POST', body: '{}' })).status, 410);

  // Live refresh disabled (503)
  assert.equal((await call('/api/catalog?live=1')).status, 503);

  // Exports & static views redirect cleanly to static CDN assets (302)
  const expJson = await call('/api/catalog?export=1');
  assert.equal(expJson.status, 302);
  assert.equal(expJson.headers.get('location'), '/exports/catalog.json');

  const expCsv = await call('/api/catalog?export=1&format=csv');
  assert.equal(expCsv.status, 302);
  assert.equal(expCsv.headers.get('location'), '/exports/catalog.csv');

  const srcRedir = await call('/api/catalog?view=sources');
  assert.equal(srcRedir.status, 302);
  assert.equal(srcRedir.headers.get('location'), '/data/sources.json');

  const wsRedir = await call('/api/catalog?view=worth-saving');
  assert.equal(wsRedir.status, 302);
  assert.equal(wsRedir.headers.get('location'), '/data/worth-saving.json');

  // Default views served from precomputed static JSON (200)
  const browseRes = await call('/api/catalog');
  assert.equal(browseRes.status, 200);
  assert.equal((await browseRes.json()).total, 2);

  const popRes = await call('/api/catalog?view=popular');
  assert.equal(popRes.status, 200);
  assert.equal((await popRes.json()).total, 1);

  // Single model lookup reads only its tiny shard (200)
  const modelRes = await call('/api/catalog?model=org%2Falpha-7b');
  assert.equal(modelRes.status, 200);
  assert.equal((await modelRes.json()).item.repo, 'org/alpha-7b');

  // History served from saved-edition static fallback (200, zero D1)
  const histRes = await call('/api/history?repo=org%2Falpha-7b');
  assert.equal(histRes.status, 200);
  assert.equal((await histRes.json()).source, 'saved_edition_fallback');

  // Arbitrary server-side search returns 501 with links to static search index & exports
  const arbRes = await call('/api/catalog?q=alpha&format=gguf');
  assert.equal(arbRes.status, 501);
  const arbBody = await arbRes.json();
  assert.equal(arbBody.error, 'arbitrary_query_static_only');
  assert.ok(arbBody.searchIndexUrl.startsWith('/data/search-index.'));
  assert.equal(arbBody.catalogJsonUrl, '/exports/catalog.json');
  assert.equal(arbBody.catalogCsvUrl, '/exports/catalog.csv');

  // Verify public/listing.js guards visitor/view writes when data-visitor-writes="disabled"
  const listingJs = readFileSync(join(process.cwd(), 'public/listing.js'), 'utf8');
  assert.match(listingJs, /visitorWrites === 'disabled'/);
});

test('Scheduler enforces build-storm cooldown, daily cap, monthly cap (<500), and bounded hook retries', async () => {
  const collector = makeSqliteD1(join(process.cwd(), 'deploy/cloudflare/collector.sql'));
  const visitors = makeSqliteD1(join(process.cwd(), 'deploy/cloudflare/visitors.sql'));
  let now = Date.parse('2026-12-31T01:15:00Z');
  const hook = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/pages/projects/swarm/deploy_hooks/test-hook`;
  const env = {
    SF_CLOUDFLARE_COLLECTION_ENABLED: 'true',
    SF_CLOUDFLARE_NAMESPACE: 'production',
    SF_COLLECTOR: collector.binding,
    SF_VISITORS: visitors.binding,
    SF_CLOUDFLARE_DEPLOY_HOOK: hook,
  };

  // 1. First trigger succeeds
  let hookCalls = 0;
  const r1 = await triggerCloudflareBuild(env, {
    clock: () => now,
    sleep: async () => {},
    fetchImpl: async () => { hookCalls++; return Response.json({ success: true }); },
  });
  assert.equal(r1.status, 'triggered');
  assert.equal(hookCalls, 1);

  // 2. Immediate repeat hits cooldown (build-storm prevention)
  now += 5 * 60_000;
  const rCool = await triggerCloudflareBuild(env, {
    clock: () => now,
    sleep: async () => {},
    fetchImpl: async () => { hookCalls++; return Response.json({ success: true }); },
  });
  assert.equal(rCool.status, 'cooldown');
  assert.equal(hookCalls, 1);

  // 3. Transient 503 retries up to maxHookRetries and succeeds on retry
  now += 4 * 3600_000;
  let transient = 0;
  const rRetry = await triggerCloudflareBuild(env, {
    clock: () => now,
    sleep: async () => {},
    maxHookRetries: 2,
    fetchImpl: async () => {
      transient++;
      if (transient < 3) return new Response('', { status: 503 });
      return Response.json({ success: true });
    },
  });
  assert.equal(rRetry.status, 'triggered');
  assert.equal(rRetry.attempts, 3);

  // 4. 4xx error is NOT retried and marks refresh status failed
  now += 4 * 3600_000;
  let fourXx = 0;
  await assert.rejects(triggerCloudflareBuild(env, {
    clock: () => now,
    sleep: async () => {},
    maxHookRetries: 2,
    fetchImpl: async () => { fourXx++; return new Response('', { status: 403 }); },
  }), /HTTP 403/);
  assert.equal(fourXx, 1, '4xx must not be retried');

  // 5. Reservations are recorded before the hook is called, so the failed 403
  //    attempt above consumed the third daily slot. The next attempt is blocked.
  now += 4 * 3600_000;
  let r3Calls = 0;
  const r3 = await triggerCloudflareBuild(env, {
    clock: () => now,
    sleep: async () => {},
    maxTriggersPerDay: 3,
    fetchImpl: async () => { r3Calls++; return Response.json({ success: true }); },
  });
  assert.equal(r3.status, 'daily_limit_reached');
  assert.equal(r3Calls, 0);

  //    With the daily cap raised, the same attempt proceeds normally.
  const r3b = await triggerCloudflareBuild(env, {
    clock: () => now,
    sleep: async () => {},
    maxTriggersPerDay: 4,
    fetchImpl: async () => { r3Calls++; return Response.json({ success: true }); },
  });
  assert.equal(r3b.status, 'triggered');
  assert.equal(r3Calls, 1);

  now += 60 * 60_000;
  const rDaily = await triggerCloudflareBuild(env, {
    clock: () => now,
    sleep: async () => {},
    maxTriggersPerDay: 4,
    fetchImpl: async () => Response.json({ success: true }),
  });
  assert.equal(rDaily.status, 'daily_limit_reached');

  // 6. Monthly cap blocks before Cloudflare's 500/month limit
  const rMonthly = await triggerCloudflareBuild(env, {
    clock: () => now,
    sleep: async () => {},
    maxTriggersPerDay: 10,
    maxTriggersPerMonth: 3,
    fetchImpl: async () => Response.json({ success: true }),
  });
  assert.equal(rMonthly.status, 'monthly_limit_reached');

  // 7. Build collection budget rejects > 14 min (reserving >= 6 min of 20 min timeout)
  await assert.rejects(buildCloudflare({
    env: { SF_CLOUDFLARE_PROFILE: 'free', SF_COLLECTION_BUDGET_MS: String(16 * 60 * 1000) },
    out: join(RUN_ROOT, 'bad-budget'),
    offlinePreview: true,
  }), /Invalid setting: SF_COLLECTION_BUDGET_MS/);
});
