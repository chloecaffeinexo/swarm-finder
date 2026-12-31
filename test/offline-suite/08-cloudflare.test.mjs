import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDailyPipeline, readSnapshot } from '../../lib/daily-pipeline.mjs';
import { DAILY_SOURCE_IDS } from '../../lib/daily-sources.mjs';
import * as S from '../../lib/sources.mjs';
import { LocalEditionStore } from '../../lib/storage/local-edition-store.mjs';
import { acquireCollectionLock, releaseCollectionLock } from '../../lib/collection-ledger.mjs';

const ROOT = mkdtempSync(join(tmpdir(), 'sf-daily-test-'));
const H = n => n.toString(16).padStart(40, '0');
const magnet = h => `magnet:?xt=urn:btih:${h}`;
let seq = 0;

function fixture() {
  const base = join(ROOT, String(++seq));
  mkdirSync(base);
  const root = join(base, 'data');
  const snapshotPath = join(base, 'initial.json');
  const initial = {
    openface: {
      fetchedAt: Date.parse('2026-12-29T00:00:00Z'),
      rows: [{
        site: 'openface', repo: 'test/open-model', infohash: H(1), magnet: magnet(H(1)),
        listed: true, revision: 'a'.repeat(40), quant: 'Q4_K_M', hfMeta: true,
        seeders: 2, fetchedAt: Date.parse('2026-12-29T00:00:00Z'),
      }],
    },
    pirateface: {
      rows: [
        { site: 'pirateface', repo: 'outside/known', infohash: H(10), magnet: magnet(H(10)),
          quantId: 'base', spec: 'v1.0', listed: true, gated: false },
        { site: 'pirateface', repo: 'outside/known', infohash: H(11), magnet: magnet(H(11)),
          quantId: 'quant-two', quant: 'Q8_0', spec: 'v1.0', listed: true, gated: false },
        { site: 'pirateface', repo: 'outside/gated', infohash: null, magnet: null,
          listed: true, gated: true, spec: 'v1.0', termsName: 'Test terms', url: 'https://pirateface.co/outside/gated' },
      ],
    },
    worthsaving: {
      fetchedAt: Date.parse('2026-12-29T00:00:00Z'),
      rows: [{ site: 'worthsaving', repo: 'outside/gated', gated: true, infohash: null, magnet: null,
        url: 'https://pirateface.co/outside/gated', section: 'needs' }],
    },
  };
  // Keep individual changes within the existing publication thresholds.
  for (let i = 100; i < 200; i++) {
    initial.openface.rows.push({ site: 'openface', repo: `test/stable-${i}`, infohash: H(i),
      magnet: magnet(H(i)), listed: true, seeders: 1 });
  }
  writeFileSync(snapshotPath, JSON.stringify(initial));
  const f = {
    root, snapshotPath, now: Date.parse('2026-12-30T01:00:00Z'),
    calls: [], flags: {}, sleeps: [],
  };
  const json = (v, init = {}) => new Response(JSON.stringify(v), { status: 200, ...init });
  const torrent = S.bencode({ info: { name: 'model', length: 10, 'piece length': 10, pieces: 'x' } });
  f.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    f.calls.push(u.href);
    assert.equal(opts.headers?.authorization, undefined);
    if (f.flags.hook) {
      const override = await f.flags.hook(u, opts);
      if (override) return override;
    }
    const host = u.hostname;
    const p = u.pathname;
    if (host === 'huggingface.co' && p === '/api/models') {
      if (u.searchParams.get('page') === '2') {
        return json([{ id: 'AtomicChat/Second', siblings: [{ rfilename: 'Second-Q4_K_M.magnet' }] }]);
      }
      return json([{ id: 'AtomicChat/First', siblings: [{ rfilename: 'First-Q4_K_M.magnet' }] }], {
        headers: { link: '<https://huggingface.co/api/models?page=2>; rel="next"' },
      });
    }
    if (host === 'huggingface.co' && p.endsWith('/tree/main')) return json([]);
    if (host === 'huggingface.co' && p.includes('/raw/main/')) {
      return new Response(magnet(p.includes('/First/') ? H(2) : H(3)));
    }
    if (host === 'openface.co') {
      const entries = [{
        manifest: { repo_type: 'model', repo_id: 'test/open-model', revision: 'a'.repeat(40),
          infohash_v1: H(1), magnet_uri: magnet(H(1)) },
        seeder_count: 3, tracker_scraped_at: Date.parse('2026-12-30T00:00:00Z'),
      }];
      for (let i = 100; i < 200; i++) entries.push({
        manifest: { repo_type: 'model', repo_id: `test/stable-${i}`, infohash_v1: H(i), magnet_uri: magnet(H(i)) },
        seeder_count: 1,
      });
      if (f.flags.massDiscovery) {
        for (let i = 1000; i < 1030; i++) entries.push({
          manifest: { repo_type: 'model', repo_id: `test/discovered-${i}`, infohash_v1: H(i), magnet_uri: magnet(H(i)) },
        });
      }
      if (f.flags.newOpen) entries.push({
        manifest: { repo_type: 'model', repo_id: 'test/new-model', infohash_v1: H(30), magnet_uri: magnet(H(30)) },
        seeder_count: null,
      });
      if (f.flags.omitOpen) {
        entries.splice(0, 1, {
          manifest: { repo_type: 'model', repo_id: 'test/other-model', infohash_v1: H(31), magnet_uri: magnet(H(31)) },
        });
      } else if (f.flags.keepOther) {
        entries.push({
          manifest: { repo_type: 'model', repo_id: 'test/other-model', infohash_v1: H(31), magnet_uri: magnet(H(31)) },
        });
      }
      const text = entries.map(e => JSON.stringify(e)).join('\n');
      return new Response(text + (f.flags.badOpen ? '\n{broken' : ''));
    }
    if (host === 'nostrface.co') {
      return json({ archives: [{ type: 'model', modelId: 'test/nostr', infoHashHex: H(4),
        seeders: null, scrapedAt: Date.parse('2026-12-30T00:00:00Z') }] });
    }
    if (host === 'aiseedbank.org') {
      return new Response(`<table><tr data-name="Seedbank" data-provider="test"><td>${magnet(H(5))}</td></tr></table>`);
    }
    if (host === 'votes.aiseedbank.org') {
      return json({ generated_at: f.now, hashes: { [H(5)]: { display: { seeders: 1, leechers: 0 } } } });
    }
    if (host === 'drforbin.ai') {
      return new Response(`<h3>Doctor Q4_K_M</h3><button data-copy="${magnet(H(6))}&amp;tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337"></button>`);
    }
    if (host === 'modelregistry.io' && p === '/') {
      return new Response('<div class="card bg-card"><a class="card-title" title="test/registry"></a><a href="https://modelregistry.io/models/test/registry/a.torrent">torrent</a>2 seeds</div>');
    }
    if (host === 'modelregistry.io' && p.endsWith('.torrent')) return new Response(torrent);
    if (host === 'libreagi.com') {
      return json({ models: [{ source_repo: 'test/private', name: 'private', info_hash_v1: H(7) }] });
    }
    if (host === 'pirateface.co' && p === '/api/catalog/search') {
      return json([{ repoId: 'pirate/discovered', type: 'model' }]);
    }
    if (host === 'pirateface.co' && p === '/api/torrents') {
      const repo = u.searchParams.get('repo');
      const q = u.searchParams.get('quant');
      if (repo === 'outside/known') {
        if (f.flags.removeKnown) return new Response('', { status: 404 });
        if (q === 'quant-two') {
          if (f.flags.failQuant) return new Response('unavailable', { status: 503 });
          return json({ infohash: H(11), magnet: magnet(H(11)), servedSpec: 'v1.0', seeders: 1 });
        }
        return json({ infohash: H(10), magnet: magnet(H(10)), servedSpec: 'v1.0', quant: 'base',
          seeders: 2, quants: [{ quant: 'quant-two', files: [{ path: 'Q8_0/model.gguf' }] }] });
      }
      if (repo === 'outside/gated') {
        if (f.flags.gateRestricted) return json({ gated: true, infohash: H(99), magnet: magnet(H(99)),
          servedSpec: 'v1.0', terms: { name: 'Test terms' } });
        return json({ terms: { name: 'Test terms' }, error: 'licence required', servedSpec: 'v1.0' });
      }
      if (repo === 'pirate/discovered') {
        return json({ infohash: H(12), magnet: magnet(H(12)), servedSpec: 'v1.0', seeders: 4 });
      }
      return new Response('', { status: 404 });
    }
    if (host === 'tracker.opentrackr.org') {
      const files = {};
      // URLSearchParams decoding can replace binary bytes; decode raw query bytes.
      for (const part of u.search.slice(1).split('&')) {
        const hex = part.slice('info_hash='.length).replaceAll('%', '');
        if (f.flags.omitTracker === hex) continue;
        const key = Buffer.from(hex, 'hex').toString('latin1');
        files[key] = { complete: 3, incomplete: 1, downloaded: 2 };
      }
      return new Response(S.bencode({ files }));
    }
    throw new Error(`Unexpected test request: ${url}`);
  };
  f.run = (extra = {}) => runDailyPipeline({
    root, snapshotPath, fetchImpl: f.fetch, clock: () => f.now,
    sleep: async ms => { f.sleeps.push(ms); f.now += ms; },
    paceMs: 0, generateModelHtmlPages: false, ...extra,
  });
  f.store = () => new LocalEditionStore(join(root, 'store'));
  return f;
}
import { pathToFileURL } from 'node:url';
import { buildCloudflare, isCloudflarePreview } from '../../lib/hosting/cloudflare-build.mjs';
import { cloudflareMirror, d1Http } from '../../lib/hosting/cloudflare-d1.mjs';
import { triggerCloudflareBuild } from '../../deploy/cloudflare/scheduler.mjs';
import { listFiles, sha } from '../../lib/hosting/packed-storage.mjs';
import { createQueryApi } from '../../lib/query-api.mjs';
import { LocalMutableStore } from '../../lib/storage/local-mutable-store.mjs';

const project = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const ACCOUNT = 'a'.repeat(32);
const COLLECTOR = '11111111-1111-1111-1111-111111111111';
const VISITORS = '22222222-2222-2222-2222-222222222222';

function database(kind) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(project, 'deploy/cloudflare', kind === 'collector' ? 'collector.sql' : 'visitors.sql'), 'utf8'));
  const state = { db, unavailable: false, queries: 0, fail: null };
  function query(sql, params = []) {
    if (state.unavailable) throw new Error('simulated database outage');
    if (state.fail && state.fail(sql, params)) throw new Error('simulated database write failure');
    state.queries++;
    const rows = db.prepare(sql).all(...params).map(r => ({ ...r }));
    return { success: true, results: rows, meta: {} };
  }
  state.query = query;
  state.binding = {
    prepare(sql) {
      function bind(params) {
        return {
          bind: (...values) => bind(values),
          all: async () => query(sql, params),
          first: async () => query(sql, params).results[0] || null,
          run: async () => query(sql, params),
          execute: () => query(sql, params),
        };
      }
      return bind([]);
    },
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(s => s.execute());
        db.exec('COMMIT');
        return results;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
  return state;
}

function setup() {
  const f = fixture();
  const base = f.root + '-cf';
  mkdirSync(base);
  const collector = database('collector');
  const visitors = database('visitor');
  const dataDir = join(base, 'initial');
  const env = {
    SF_CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    SF_CLOUDFLARE_COLLECTOR_DB: COLLECTOR,
    SF_CLOUDFLARE_VISITOR_DB: VISITORS,
    SF_CLOUDFLARE_D1_TOKEN: 'simulated-token',
    SF_CLOUDFLARE_COLLECTION_ENABLED: 'true',
    SF_CLOUDFLARE_PRODUCTION_BRANCH: 'main',
    CF_PAGES: '1', CF_PAGES_BRANCH: 'main',
    SF_PACE_MS: '0',
  };
  let apiCalls = 0;
  const apiFetch = async (url, opts) => {
    apiCalls++;
    const u = new URL(url);
    assert.equal(u.origin, 'https://api.cloudflare.com');
    assert.equal(opts.headers.Authorization, 'Bearer simulated-token');
    const db = u.pathname.includes(COLLECTOR) ? collector : u.pathname.includes(VISITORS) ? visitors : null;
    assert.ok(db);
    const body = JSON.parse(opts.body);
    try {
      return Response.json({ success: true, result: [db.query(body.sql, body.params)] });
    } catch {
      return Response.json({ success: false, errors: [{ message: 'simulated failure' }] }, { status: 500 });
    }
  };
  let n = 0;
  async function build(extra = {}) {
    const out = join(base, `build-${++n}`);
    return buildCloudflare({
      env, out, dataDir, fetchImpl: apiFetch, sourceFetch: f.fetch,
      clock: () => f.now, sleep: async ms => { f.now += ms; },
      workParent: base, generateModelHtmlPages: false, ...extra,
    });
  }
  return { f, base, collector, visitors, dataDir, env, apiFetch, build,
    apiCalls: () => apiCalls,
    mirror: () => cloudflareMirror(async (sql, params) => collector.query(sql, params).results, 'production', () => f.now) };
}

function prepare(t, dir = null) {
  if (!dir) {
    // Build an initial partial edition from the saved fixture.
    throw new Error('edition directory required');
  }
  const r = spawnSync(process.execPath, ['tools/prepare-cloudflare.mjs', '--edition', dir, '--out', t.dataDir], {
    cwd: project, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
}

let workerSeq = 0;
async function worker(t, site) {
  const module = await import(pathToFileURL(join(site.out, '_worker.js')).href + `?v=${++workerSeq}`);
  // The bundled worker uses the real clock for mutable request counts.
  const assets = {
    async fetch(request) {
      const url = new URL(request.url);
      let path = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      if (path.endsWith('/')) path += 'index.html';
      if (path.split('/').some(p => p === '..')) return new Response('bad', { status: 400 });
      const file = join(site.out, path);
      if (!existsSync(file)) {
        if (existsSync(join(file, 'index.html'))) return new Response(readFileSync(join(file, 'index.html')));
        return new Response('not found', { status: 404 });
      }
      return new Response(readFileSync(file));
    },
  };
  return { assets, module: module.default };
}

async function controlledWorker(t, site) {
  const { createCloudflareWorker } = await import('../../lib/hosting/cloudflare-worker.mjs');
  const w = await worker(t, site);
  const handler = createCloudflareWorker(site.deployment, { clock: () => t.f.now });
  const env = { ASSETS: w.assets, SF_VISITORS: t.visitors.binding, SF_CLOUDFLARE_ENV: 'production' };
  return async (path, init = {}, override = {}) =>
    handler.fetch(new Request('https://mirror.example' + path, init), { ...env, ...override });
}

import { resolve } from 'node:path';
import { buildEdition } from '../../lib/edition.mjs';

function initial(t) {
  const dir = join(t.base, 'saved-edition');
  buildEdition({
    feeds: readSnapshot(t.f.snapshotPath), outDir: dir, editionId: 'initial-saved',
    completeness: 'partial', now: Date.parse('2026-12-29T00:00:00Z'),
    generateModelHtmlPages: false,
  });
  prepare(t, dir);
}
test('Cloudflare builds static editions, preserves private state and restores previous editions', async () => {
  const t = setup();
  initial(t);
  const first = await t.build();
  assert.equal(first.collection.status, 'published', JSON.stringify(first.collection));
  assert.match(readFileSync(join(first.out, 'index.html'), 'utf8'), /data-refresh-status="true"/);
  const routes = JSON.parse(readFileSync(join(first.out, '_routes.json'), 'utf8'));
  assert.deepEqual(routes.include, ['/api', '/api/*', '/refresh-status.json']);
  assert.equal(existsSync(join(first.out, 'collection')), false);
  assert.ok(!readFileSync(join(first.out, '_worker.js'), 'utf8').includes('simulated-token'));

  const bundled = await worker(t, first);
  const r = await bundled.module.fetch(new Request('https://mirror.example/api/catalog?q=open-model'), {
    ASSETS: bundled.assets, SF_VISITORS: t.visitors.binding, SF_CLOUDFLARE_ENV: 'production',
  });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal((await r.json()).editionId, first.editionId);

  t.f.now += 86400000;
  const before = t.f.calls.length;
  // Subsequent builds must restore their own state without the initial snapshot.
  const second = await t.build({ dataDir: join(t.base, 'does-not-exist') });
  assert.equal(second.collection.status, 'published', JSON.stringify(second.collection));
  assert.ok(t.f.calls.length > before);

  const calls = t.f.calls.length;
  const repeated = await t.build();
  assert.equal(repeated.collection.status, 'already_published');
  assert.equal(repeated.editionId, second.editionId);
  assert.equal(t.f.calls.length, calls);

  const rollback = await t.mirror().rollback(first.editionId);
  assert.equal(rollback.rolledBack, true);
  const restored = await t.build({ env: { ...t.env, SF_CLOUDFLARE_BUILD_MODE: 'restore' } });
  assert.equal(restored.editionId, first.editionId);
  await assert.rejects(t.build({ out: first.out }), /already exists/);
});

test('Cloudflare API matches the local API and stores concurrent D1 visitor activity', async () => {
  const t = setup();
  initial(t);
  const site = await t.build();
  const call = await controlledWorker(t, site);
  const local = LocalMutableStore.fromSerialized(null, { mirrorId: 'cloudflare-production' });
  const edition = join(t.base, 'local-edition');
  const state = (await t.mirror().read()).value;
  await t.mirror().editions.restore(state.editions[site.editionId], edition);
  const localApi = createQueryApi({
    editionStore: { getPointer: () => state.pointer, getCurrentEditionDir: () => edition },
    mutableStore: local,
  });
  try {
    const paths = [
      '/api/status', '/api/catalog?q=open-model', '/api/catalog?sort=seeders&limit=5',
      '/api/catalog?model=outside%2Fgated', '/api/catalog?related=test%2Fopen-model',
      '/api/catalog?view=sources', '/api/catalog?view=worth-saving',
      '/api/catalog?export=1', '/api/catalog?export=1&format=csv',
      '/api/catalog?live=1', '/api/history?repo=test%2Fopen-model', '/api/visits',
    ];
    for (const path of paths) {
      const u = new URL(path, 'https://mirror.example');
      const expected = localApi.handleRequest({
        method: 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), ip: 'unknown',
      }, t.f.now);
      const actual = await call(path);
      assert.equal(actual.status, expected.status, path);
      assert.deepEqual(await actual.text(), expected.body, path);
    }
    await Promise.all(Array.from({ length: 12 }, (_, i) => call('/api/view', {
      method: 'POST', body: JSON.stringify({ repo: 'test/open-model', client: `client-${i}` }),
    })));
    const duplicate = await call('/api/view', {
      method: 'POST', body: JSON.stringify({ repo: 'test/open-model', client: 'client-0' }),
    });
    assert.equal((await duplicate.json()).counted, false);
    assert.equal(t.visitors.db.prepare('SELECT COUNT(*) AS n FROM view_events').get().n, 12);

    await Promise.all(Array.from({ length: 5 }, () => call('/api/visit', { method: 'POST', body: '{}' })));
    const visits = await (await call('/api/visits')).json();
    assert.deepEqual(visits.totals, { pageViews: 5, uniqueVisitors: 1 });

    t.visitors.unavailable = true;
    const history = await (await call('/api/history?repo=test%2Fopen-model')).json();
    assert.equal(history.source, 'saved_edition_fallback');
    assert.equal((await call('/api/view', { method: 'POST', body: '{"repo":"test/open-model"}' })).status, 503);
    assert.equal((await call('/api/catalog?q=open-model')).status, 200);
    assert.equal((await call('/api/vote', { method: 'POST' })).status, 410);
    t.visitors.unavailable = false;

    const head = await call('/api/status', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal((await call('/api/view', { method: 'POST', body: '{bad' })).status, 400);
    assert.equal((await call('/api/view', { method: 'POST', body: 'x'.repeat(17000) })).status, 413);

    writeFileSync(join(site.out, 'data/sources.json'), '{"corrupt":true}');
    assert.equal((await call('/api/catalog?view=sources')).status, 503);
  } finally {
    local.close();
  }
});

test('failed Cloudflare collections leave no output and report failure through the previous deployment', async () => {
  const t = setup();
  initial(t);
  const first = await t.build();
  t.f.now += 86400000;
  t.f.flags.failQuant = true;
  await assert.rejects(t.build(), /Cloudflare collection did not publish/);
  const call = await controlledWorker(t, first);
  const status = await (await call('/refresh-status.json')).json();
  assert.equal(status.failed, true);
  assert.equal(status.editionId, first.editionId);
  assert.equal((await t.mirror().read()).value.pointer.currentEditionId, first.editionId);

  t.f.flags.failQuant = false;
  const retry = await t.build();
  assert.equal(retry.collection.status, 'published', JSON.stringify(retry.collection));
  const next = await controlledWorker(t, retry);
  assert.equal((await (await next('/refresh-status.json')).json()).failed, false);
});

test('Cloudflare previews and disabled builds do not collect or write production data', async () => {
  const t = setup();
  initial(t);
  const previewEnv = { ...t.env, CF_PAGES_BRANCH: 'feature' };
  assert.equal(isCloudflarePreview(previewEnv), true);
  assert.equal(isCloudflarePreview({ CF_PAGES: '1' }), true);
  const preview = await t.build({ env: previewEnv });
  assert.equal(preview.preview, true);
  assert.equal(t.apiCalls(), 0);
  assert.equal(t.f.calls.length, 0);
  const call = await controlledWorker(t, preview);
  assert.equal((await call('/api/view', { method: 'POST', body: '{"repo":"test/open-model"}' })).status, 503);
  assert.equal(t.visitors.queries, 0);

  await assert.rejects(t.build({ env: { ...t.env, SF_CLOUDFLARE_COLLECTION_ENABLED: 'false' } }), /disabled/);
  assert.equal(t.apiCalls(), 0);
  const cli = spawnSync(process.execPath, ['tools/build-cloudflare.mjs'], { cwd: project, encoding: 'utf8' });
  assert.equal(cli.status, 2);

  const lease = await t.mirror().acquire();
  assert.ok(lease);
  await assert.rejects(t.build(), /Another Cloudflare collection/);
  assert.equal(t.f.calls.length, 0);
  await t.mirror().release(lease.owner);
});

test('Cloudflare D1 conditional writes and scheduler prevent overlapping or unnecessary builds', async () => {
  const t = setup();
  initial(t);
  let triggers = 0;
  const env = {
    SF_CLOUDFLARE_COLLECTION_ENABLED: 'true',
    SF_COLLECTOR: t.collector.binding,
    SF_VISITORS: t.visitors.binding,
    SF_CLOUDFLARE_DEPLOY_HOOK: `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/pages/projects/swarm/deploy_hooks/simulated`,
  };
  const options = {
    clock: () => t.f.now,
    fetchImpl: async () => { triggers++; return Response.json({ success: true }); },
  };
  assert.equal((await triggerCloudflareBuild({ ...env, SF_CLOUDFLARE_COLLECTION_ENABLED: 'false' }, options)).status, 'disabled');
  assert.equal((await triggerCloudflareBuild(env, options)).status, 'triggered');
  assert.equal(triggers, 1);

  const first = await t.build();
  assert.equal((await triggerCloudflareBuild(env, options)).status, 'already_published');
  assert.equal(triggers, 1);

  const m = t.mirror();
  const store = m.state;
  const previous = await store.get('control.json');
  const writes = await Promise.all([
    store.compareAndSet('control.json', previous.bytes, previous),
    store.compareAndSet('control.json', previous.bytes, previous),
  ]);
  assert.equal(writes.filter(Boolean).length, 1);
  const after = await store.get('control.json');
  assert.equal(sha(after.bytes), sha(previous.bytes));

  t.f.now += 86400000;
  const lease = await m.acquire();
  assert.equal((await triggerCloudflareBuild(env, options)).status, 'locked');
  await m.release(lease.owner);
  await assert.rejects(triggerCloudflareBuild(env, {
    ...options, fetchImpl: async () => new Response('', { status: 503 }),
  }), /HTTP 503/);
  const call = await controlledWorker(t, first);
  assert.equal((await (await call('/refresh-status.json')).json()).failed, true);

  const ref = (await m.read()).value.editions[first.editionId];
  const index = await m.editions.index(ref);
  const pack = index.files['manifest.json'][0];
  t.collector.db.prepare("UPDATE sf_collector_chunks SET data='AAAA' WHERE kind='editions' AND object_key=?").run(pack);
  await assert.rejects(t.build({ env: { ...t.env, SF_CLOUDFLARE_BUILD_MODE: 'restore' } }), /checksum mismatch/);

  assert.throws(() => d1Http({ accountId: 'bad', databaseId: COLLECTOR, token: 'x' }), /missing or invalid/);
  assert.ok(listFiles(first.out).includes('_worker.js'));
});

import { DatabaseSync } from 'node:sqlite';
