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

import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';


test('Free daily builds output the compacted active edition on consecutive days', async () => {
  const t = setup();
  t.env.SF_CLOUDFLARE_PROFILE = 'free';
  mkdirSync(t.dataDir);
  writeFileSync(join(t.dataDir, 'initial-snapshot.json.gz'), gzipSync(readFileSync(t.f.snapshotPath)));
  const ids = [];
  for (let day = 0; day < 5; day++) {
    if (day) t.f.now = Date.parse('2026-12-30T01:00:00Z') + day * 86400000;
    const site = await t.build();
    const mirror = t.mirror();
    const state = (await mirror.read()).value;
    assert.equal(site.collection.status, 'published');
    assert.equal(site.editionId, state.pointer.currentEditionId);
    const saved = await mirror.editions.file(state.editions[site.editionId], 'manifest.json');
    assert.deepEqual(readFileSync(join(site.out, 'manifest.json')), saved);
    const catalog = await mirror.editions.file(state.editions[site.editionId], 'exports/catalog.json');
    assert.deepEqual(readFileSync(join(site.out, 'exports/catalog.json')), catalog);
    ids.push(site.editionId);
    for (const id of Object.keys(state.editions)) {
      await mirror.verifyEdition(state.editions[id], id);
    }
    assert.equal(Object.keys(state.editions).length, Math.min(day + 1, 2));
  }
  const mirror = t.mirror();
  const result = await mirror.rollback();
  assert.equal(result.editionId, ids[3]);
  const rolled = await t.build({
    env: { ...t.env, SF_CLOUDFLARE_BUILD_MODE: 'restore' },
    sourceFetch: async () => { throw new Error('Restore must not collect'); },
  });
  assert.equal(rolled.editionId, ids[3]);
});

test('Free build refuses output when another edition replaces the catalogue after retention', async () => {
  const t = setup();
  t.env.SF_CLOUDFLARE_PROFILE = 'free';
  mkdirSync(t.dataDir);
  writeFileSync(join(t.dataDir, 'initial-snapshot.json.gz'), gzipSync(readFileSync(t.f.snapshotPath)));
  await t.build();
  t.f.now += 86400000;
  await t.build();
  t.f.now += 86400000;

  let wroteRetention = false;
  let changed = false;
  const out = join(t.base, 'concurrent-build');
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const sql = body.sql.trim();
    if (sql.startsWith('DELETE FROM sf_collector_objects')) wroteRetention = true;
    if (wroteRetention && !changed && sql.startsWith('SELECT') && body.params.includes('control.json')) {
      const state = (await t.mirror().read()).value;
      if (!state.lease) {
        changed = true;
        await t.mirror().rollback();
      }
    }
    return t.apiFetch(url, opts);
  };
  await assert.rejects(t.build({ out, fetchImpl }), /changed during retention|changed while preparing/);
  assert.equal(changed, true);
  assert.equal(existsSync(out), false);
});
