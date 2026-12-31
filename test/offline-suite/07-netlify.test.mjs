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

import { gunzipSync } from 'node:zlib';
import { netlifyObjects, sha } from '../../lib/hosting/packed-storage.mjs';
import { RemoteMirror, runRemoteDaily } from '../../lib/hosting/remote-daily.mjs';
import { createRemoteReader } from '../../lib/hosting/remote-reader.mjs';
import { createNetlifyHandlers, netlifyRuntime } from '../../lib/hosting/netlify.mjs';
import { createQueryApi } from '../../lib/query-api.mjs';

function details(r) { return JSON.stringify(r); }

function blobStore() {
  const map = new Map();
  let version = 0;
  const s = {
    map, reads: 0, writes: 0, failPut: null, unavailable: false,
    async getWithMetadata(key) {
      if (s.unavailable) throw new Error('storage unavailable');
      s.reads++;
      const v = map.get(key);
      if (!v) return null;
      const bytes = Buffer.from(v.bytes);
      return { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), etag: v.etag, metadata: {} };
    },
    async getMetadata(key) {
      if (s.unavailable) throw new Error('storage unavailable');
      const v = map.get(key);
      return v ? { etag: v.etag, metadata: {} } : null;
    },
    async set(key, value, opts = {}) {
      if (s.unavailable) throw new Error('storage unavailable');
      if (s.failPut && s.failPut(key)) throw new Error('simulated upload failure');
      const old = map.get(key);
      if (opts.onlyIfNew && old) return { modified: false };
      if (opts.onlyIfMatch && (!old || old.etag !== opts.onlyIfMatch)) return { modified: false };
      const bytes = Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value instanceof ArrayBuffer ? new Uint8Array(value) : value);
      map.set(key, { bytes, etag: String(++version) });
      s.writes++;
      return { modified: true, etag: String(version) };
    },
  };
  return s;
}

function setup() {
  const f = fixture();
  const stores = new Map();
  const getStore = ({ name, consistency }) => {
    assert.equal(consistency, 'strong');
    if (!stores.has(name)) stores.set(name, blobStore());
    return stores.get(name);
  };
  const editions = getStore({ name: 'swarm-finder-production-editions', consistency: 'strong' });
  const state = getStore({ name: 'swarm-finder-production-state', consistency: 'strong' });
  const visitors = getStore({ name: 'swarm-finder-production-visitors', consistency: 'strong' });
  // Every cycle creates a new adapter instance, as a new serverless invocation would.
  const mirror = () => new RemoteMirror({ editions: netlifyObjects(editions), state: netlifyObjects(state), clock: () => f.now });
  const work = join(ROOT, `work-${seq}`);
  mkdirSync(work);
  const run = (extra = {}) => runRemoteDaily({
    mirror: mirror(), workParent: work, initialSnapshotPath: f.snapshotPath,
    fetchImpl: f.fetch, clock: () => f.now, sleep: async ms => { f.now += ms; },
    paceMs: 0, ...extra,
  });
  const reader = (extra = {}) => createRemoteReader({
    mirror: mirror(), mutable: netlifyObjects(visitors), clock: () => f.now, ...extra,
  });
  return { f, stores, getStore, editions, state, visitors, mirror, work, run, reader };
}

const req = (path, init) => new Request('https://mirror.example' + path, init);
async function getJson(handler, path, init) {
  const r = await handler(req(path, init), { ip: '192.0.2.1' });
  return { status: r.status, headers: r.headers, body: await r.json() };
}

test('Netlify stores complete editions and restores independent collection state across daily runs', async () => {
  const t = setup();
  const first = await t.run();
  assert.equal(first.status, 'published', details(first));
  assert.equal(first.committed, true);
  assert.ok(first.transfers.edition.packs < first.transfers.edition.files);

  const read = t.reader();
  const page = await read(req('/'));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /data-refresh-status="true"/);

  const gated = await getJson(read, '/api/catalog?model=' + encodeURIComponent('outside/gated'));
  assert.equal(gated.status, 200);
  assert.ok(JSON.stringify(gated.body.item).includes("pirateface.co"), JSON.stringify(gated.body));
  assert.ok(!JSON.stringify(gated.body).includes('magnet:?xt='));

  // The next invocation restores from remote storage; the initial snapshot is unnecessary.
  t.f.now += 86400000;
  t.f.flags.newOpen = true;
  const second = await t.run({ initialSnapshotPath: null });
  assert.equal(second.status, 'published', details(second));

  const old = await read(req('/data/models/00.json?edition=' + encodeURIComponent(first.editionId)));
  assert.equal(old.status, 200);
  assert.equal((await old.json()).editionId, first.editionId);

  const calls = t.f.calls.length;
  const duplicate = await t.run({ initialSnapshotPath: null });
  assert.equal(duplicate.status, 'already_published', details(duplicate));
  assert.equal(t.f.calls.length, calls);

  const rollback = await t.mirror().rollback();
  assert.equal(rollback.rolledBack, true);
  assert.equal(rollback.editionId, first.editionId);
  const afterRollback = await t.run({ initialSnapshotPath: null });
  assert.equal(afterRollback.status, 'already_published', details(afterRollback));

  // Rolling back must retain knowledge of listings discovered in the later edition.
  t.f.now += 86400000;
  t.f.flags.newOpen = false;
  const third = await t.run({ initialSnapshotPath: null });
  assert.equal(third.published, false, details(third));
  const status = await getJson(t.reader(), '/refresh-status.json');
  assert.equal(status.body.failed, true);
  assert.equal(status.body.editionId, first.editionId);
  const failedPage = await t.reader()(req('/'));
  assert.match(await failedPage.text(), /data-sf-failed="runtime"/);
  const publicStatus = JSON.stringify((await getJson(t.reader(), '/api/status')).body);
  assert.ok(!publicStatus.includes('/tmp/'));
  assert.ok(!t.editions.map.has('control.json'));
});

test('Netlify API matches saved-data API and preserves concurrent visitor records', async () => {
  const t = setup();
  const first = await t.run();
  assert.equal(first.published, true, details(first));
  const dirs = (await import('node:fs')).readdirSync(t.work);
  const local = new LocalEditionStore(join(t.work, dirs[0], 'run', 'store'));
  const api = createQueryApi({ editionStore: local });
  const read = t.reader({ readOnly: true });
  for (const path of [
    '/api/catalog', '/api/catalog?q=open-model', '/api/catalog?view=sources',
    '/api/catalog?view=worth-saving', '/api/catalog?model=test%2Fopen-model',
    '/api/catalog?related=test%2Fopen-model', '/api/catalog?export=1',
    '/api/catalog?live=1',
  ]) {
    const u = new URL(path, 'https://mirror.example');
    const expected = api.handleRequest({ method: 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams) }, t.f.now);
    const actual = await read(req(path));
    assert.equal(actual.status, expected.status, path);
    assert.deepEqual(await actual.json(), JSON.parse(expected.body), path);
  }

  const writable = t.reader();
  const writes = await Promise.all(['a', 'b', 'c'].map(client => getJson(writable, '/api/view', {
    method: 'POST', body: JSON.stringify({ repo: 'test/open-model', client }),
  })));
  assert.deepEqual(writes.map(w => w.status), [200, 200, 200]);
  const ranked = await getJson(t.reader(), '/api/catalog?q=open-model');
  assert.equal(ranked.body.viewingRanksAvailable, true);

  const { LocalMutableStore } = await import('../../lib/storage/local-mutable-store.mjs');
  const db = LocalMutableStore.fromSerialized(gunzipSync(t.visitors.map.get('mutable.sqlite.gz').bytes), { mirrorId: 'netlify' });
  assert.equal(db.counts24(t.f.now)['test/open-model'], 3);
  db.close();

  assert.equal((await writable(req('/api/vote', { method: 'POST' }))).status, 410);
  assert.equal((await writable(req('/api/view', { method: 'POST', body: 'x'.repeat(20000) }))).status, 413);
  const head = await writable(req('/', { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const page = await writable(req('/'));
  const cached = await writable(req('/', { headers: { 'If-None-Match': page.headers.get('etag') } }));
  assert.equal(cached.status, 304);
  const compressed = await writable(req('/exports/catalog.json', { headers: { 'Accept-Encoding': 'gzip' } }));
  if (compressed.headers.get('content-encoding') === 'gzip') {
    JSON.parse(gunzipSync(Buffer.from(await compressed.arrayBuffer())).toString());
  } else await compressed.json();

  t.visitors.unavailable = true;
  const history = await getJson(writable, '/api/history?repo=test%2Fopen-model');
  assert.equal(history.status, 200);
  assert.equal(history.body.source, 'saved_edition_fallback');
  const failedWrite = await getJson(writable, '/api/visit', { method: 'POST', body: '{}' });
  assert.equal(failedWrite.status, 503);
});

test('failed remote uploads preserve the previous edition and allow a later retry', async () => {
  const t = setup();
  const first = await t.run();
  assert.equal(first.published, true, details(first));
  t.f.now += 86400000;
  t.f.flags.newOpen = true;
  t.editions.failPut = () => true;
  const failed = await t.run();
  assert.equal(failed.status, 'upload_failed', details(failed));
  let control = (await t.mirror().read()).value;
  assert.equal(control.pointer.currentEditionId, first.editionId);
  assert.equal(control.pointer.lastAttempt.ok, false);
  assert.equal(control.lease, null);

  t.editions.failPut = null;
  const retry = await t.run();
  assert.equal(retry.status, 'published', details(retry));
  control = (await t.mirror().read()).value;
  assert.equal(control.pointer.currentEditionId, retry.editionId);
  assert.equal(control.pointer.previousEditionId, first.editionId);

  const fallbackDir = join(t.work, (await import('node:fs')).readdirSync(t.work)[0], 'run', 'store', 'editions', first.editionId);
  const read = t.reader({ fallbackDir, fallbackId: first.editionId });
  const index = await t.mirror().editions.index(control.editions[retry.editionId]);
  const key = index.files['index.html'][0];
  t.editions.map.get(key).bytes = Buffer.from('corrupt');
  const recovered = await read(req('/'));
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.get('x-swarm-fallback'), 'true');
  assert.match(await recovered.text(), /saved recovery catalogue/);
  const corruptRollback = await t.mirror().rollback();
  assert.equal(corruptRollback.rolledBack, true);
  await assert.rejects(() => t.mirror().rollback(retry.editionId));
});

test('remote leases prevent overlapping runs and fence expired collectors', async () => {
  const t = setup();
  const m = t.mirror();
  const lease = await m.acquire();
  assert.ok(lease);
  assert.equal((await t.run()).status, 'locked');
  assert.equal(t.f.calls.length, 0);
  t.f.now += 21 * 60 * 1000;
  const next = await t.mirror().acquire();
  assert.ok(next);
  await assert.rejects(() => m.update(v => { m.owned(v, lease.owner); return v; }), /lease was lost/);
  await m.release(lease.owner);
  assert.equal((await m.read()).value.lease.owner, next.owner);
  await m.release(next.owner);
});

test('remote checkpoints preserve interrupted collection responses for the next invocation', async () => {
  const t = setup();
  let savedProgress = null;
  await assert.rejects(() => t.run({
    checkpointIntervalMs: 0,
    pipeline: async options => {
      const { runDailyPipeline } = await import('../../lib/daily-pipeline.mjs');
      let n = 0;
      const wrapped = async (...args) => {
        const control = (await t.mirror().read()).value;
        if (control.progress) savedProgress = control.progress;
        if (++n === 20) throw new Error('simulated termination');
        return options.fetchImpl(...args);
      };
      await runDailyPipeline({ ...options, fetchImpl: wrapped });
      // Restore the last periodic checkpoint to represent a process killed before
      // it could record a final result.
      await t.mirror().update(v => { v.progress = savedProgress; v.checkpoint = null; v.pointer = null; return v; });
      // Keep this copy of the periodic checkpoint for inspection.
      savedProgress = (await t.mirror().read()).value.progress;
      throw new Error('simulated process loss');
    },
  }), /simulated process loss/);
  assert.ok((await t.mirror().read()).value.progress);
  const retry = await t.run();
  assert.equal(retry.status, 'published', details(retry));
  assert.ok(retry.cachedResponses > 0, details(retry));

  t.f.now = Date.parse('2026-12-31T01:00:00Z');
  t.f.flags.hook = async u => {
    if (u.hostname === 'pirateface.co') t.f.now += 11 * 60 * 1000;
    return null;
  };
  const limited = await t.run({ maxDurationMs: 10 * 60 * 1000 });
  assert.equal(limited.published, false, details(limited));
  t.f.flags.hook = null;
  const resumed = await t.run();
  assert.equal(resumed.status, 'published', details(resumed));
  assert.ok(resumed.cachedResponses > 0, details(resumed));
});

test('Netlify scheduling requires one-time jobs and isolates previews', async () => {
  const t = setup();
  const first = await t.run();
  const fallbackDir = join(t.work, (await import('node:fs')).readdirSync(t.work)[0], 'run', 'store', 'editions', first.editionId);
  const out = join(t.work, 'prepared');
  const cli = fileURLToPath(new URL('../../tools/prepare-netlify.mjs', import.meta.url));
  const prepared = spawnSync(process.execPath, [cli, '--edition', fallbackDir, '--out', out], { encoding: 'utf8' });
  assert.equal(prepared.status, 0, prepared.stderr);
  const again = spawnSync(process.execPath, [cli, '--edition', fallbackDir, '--out', out], { encoding: 'utf8' });
  assert.equal(again.status, 2);

  const runtime = netlifyRuntime({ getStore: t.getStore, env: {}, dataDir: out });
  let handlers;
  let runs = 0;
  let dispatched;
  const env = { SF_NETLIFY_COLLECTION_ENABLED: 'true', URL: 'https://mirror.example' };
  handlers = createNetlifyHandlers({
    runtime: () => runtime, env, clock: () => t.f.now,
    sourceFetch: async () => { throw new Error('No live requests in tests'); },
    dispatchFetch: async (url, init) => {
      assert.equal(String(url), 'https://mirror.example/.netlify/functions/sf-refresh-background');
      dispatched = new Request(url, init);
      return new Response(null, { status: 202 });
    },
    run: async () => { runs++; return { status: 'published', published: true }; },
  });
  const production = { deploy: { context: 'production' }, ip: '192.0.2.4' };
  const preview = { deploy: { context: 'deploy-preview' } };

  assert.equal((await handlers.scheduled(req('/'), preview)).status, 403);
  assert.equal((await handlers.background(req('/.netlify/functions/sf-refresh-background', { method: 'POST' }), production)).status, 401);

  t.visitors.unavailable = true;
  const previewPage = await handlers.site(req('/'), preview);
  assert.equal(previewPage.status, 200);
  assert.equal(previewPage.headers.get('x-swarm-fallback'), 'true');
  t.visitors.unavailable = false;

  // Advance to the next day so scheduling dispatches a new collection.
  t.f.now += 86400000;
  const scheduled = await handlers.scheduled(req('/'), production);
  assert.equal(scheduled.status, 202, await scheduled.text());
  const secondCopy = dispatched.clone();
  assert.equal((await handlers.background(dispatched, production)).status, 200);
  assert.equal((await handlers.background(secondCopy, production)).status, 401);
  assert.equal(runs, 1);
  assert.ok([...t.state.map.keys()].some(k => k.startsWith('completions/')));

  const disabled = createNetlifyHandlers({ runtime: () => { throw new Error('should not open storage'); }, env: {} });
  assert.equal((await disabled.scheduled(req('/'), production)).status, 200);
  assert.equal(typeof sha('x'), 'string');
});
