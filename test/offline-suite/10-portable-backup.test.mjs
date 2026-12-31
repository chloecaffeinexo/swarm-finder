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

import { DatabaseSync } from 'node:sqlite';
import { cpSync, readdirSync, statSync, symlinkSync, renameSync } from 'node:fs';
import { cloudflareMirror } from '../../lib/hosting/cloudflare-d1.mjs';
import { editionFiles, listFiles } from '../../lib/hosting/packed-storage.mjs';
import { readStoredJson } from '../../lib/storage/compressed-json.mjs';
import { backupLocal, backupRemote, restoreLocal, restoreRemote, verifyBackup } from '../../lib/hosting/portable-backup.mjs';

const project = fileURLToPath(new URL('../..', import.meta.url));
const pathFor = name => join(ROOT, `${name}-${++seq}`);

function cloudflare(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(project, 'deploy/cloudflare/collector.sql'), 'utf8'));
  t.databases ||= [];
  const d = { db, fail: false, writes: 0 };
  t.databases.push(d);
  d.mirror = () => cloudflareMirror(async (sql, params) => {
    if (!/^\s*SELECT/i.test(sql)) {
      d.writes++;
      if (d.fail) throw new Error('simulated Cloudflare write failure');
    }
    return db.prepare(sql).all(...params).map(r => ({ ...r }));
  }, 'production', () => t.f.now);
  return d;
}

async function threeDays(t, cf) {
  const ids = [];
  for (let day = 0; day < 3; day++) {
    if (day) t.f.now += 86400000;
    if (day === 2) t.f.flags.newOpen = true;
    const r = await t.run({ generateModelHtmlPages: false, ...(cf ? { mirror: cf.mirror() } : {}) });
    assert.equal(r.status, 'published', details(r));
    ids.push(r.editionId);
  }
  return ids;
}

async function sameRemote(t, source, target, local) {
  const s = (await source.read()).value;
  for (const [id, ref] of Object.entries(target ? (await target.read()).value.editions : {})) {
    const dir = pathFor('compare');
    await target.editions.restore(ref, dir);
    const original = pathFor('original');
    await source.editions.restore(s.editions[id], original);
    const a = editionFiles(original, id), b = editionFiles(dir, id);
    assert.deepEqual([...b.keys()], [...a.keys()]);
    for (const [p, v] of a) assert.deepEqual(b.get(p), v, p);
  }
  if (target) {
    const v = (await target.read()).value;
    assert.deepEqual(v.pointer, s.pointer);
    const a = new Map(), b = new Map();
    const index = await source.private.index(s.progress || s.checkpoint);
    for (const p of Object.keys(index.files)) a.set(p, await source.private.file(s.progress || s.checkpoint, p));
    const ix = await target.private.index(v.progress || v.checkpoint);
    for (const p of Object.keys(ix.files)) b.set(p, await target.private.file(v.progress || v.checkpoint, p));
    assert.deepEqual(b, a);
  }
  if (local) {
    assert.deepEqual(JSON.parse(readFileSync(join(local, 'store/current.json'), 'utf8')), s.pointer);
    for (const id of readdirSync(join(local, 'store/editions'))) {
      const original = pathFor('original');
      await source.editions.restore(s.editions[id], original);
      assert.deepEqual(editionFiles(join(local, 'store/editions', id), id), editionFiles(original, id));
    }
  }
}

test('portable backup recovers a rolled-back Cloudflare catalogue onto Netlify and Linux', async () => {
  const t = setup();
  const cf = cloudflare(t);
  const ids = await threeDays(t, cf);
  assert.equal((await cf.mirror().rollback(ids[0])).rolledBack, true);
  const before = cf.writes;
  const backup = pathFor('backup');
  const saved = await backupRemote({ mirror: cf.mirror(), out: backup, clock: () => t.f.now });
  assert.equal(cf.writes, before);
  assert.deepEqual(saved.editions, [ids[0], ids[2]]);
  assert.deepEqual(saved.omittedEditions, [ids[1]]);
  assert.equal(statSync(backup).mode & 0o777, 0o700);
  for (const p of listFiles(backup)) assert.equal(statSync(join(backup, p)).mode & 0o777, 0o600);

  const localBackup = backup;
  const local = pathFor('linux');
  await restoreLocal({ backup: localBackup, out: local });

  const restored = await restoreRemote({ backup, mirror: t.mirror() });
  assert.equal(restored.currentEditionId, ids[0]);
  await sameRemote(t, cf.mirror(), t.mirror(), local);

  // The restored destination is independent of the source.
  for (const d of t.databases) d.db.close();
  const reader = t.reader();
  const page = await reader(new Request('https://mirror.example/'), { ip: '192.0.2.1' });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('X-Swarm-Edition'), ids[0]);

  const sameDay = await t.run({ initialSnapshotPath: null });
  assert.equal(sameDay.status, 'already_published', details(sameDay));

  t.f.now += 86400000;
  const next = await t.run({ initialSnapshotPath: null });
  assert.equal(next.status, 'published', details(next));
  const localNext = await runDailyPipeline({
    root: local, fetchImpl: t.f.fetch, clock: () => t.f.now, sleep: async () => {},
    paceMs: 0, generateModelHtmlPages: false,
  });
  assert.equal(localNext.status, 'published', details(localNext));
  const localLedger = readStoredJson(join(local, 'collection/ledgers', `${localNext.editionId}.json`));
  assert.ok(Object.values(localLedger.records).some(r => r.repo === 'test/new-model'));

  // Linux can in turn produce a backup and seed an independent Cloudflare mirror.
  const linuxBackup = pathFor('linux-backup');
  await backupLocal({ root: local, out: linuxBackup, allEditions: true, clock: () => t.f.now });
  const cf2 = cloudflare(t);
  const imported = await restoreRemote({ backup: linuxBackup, mirror: cf2.mirror() });
  assert.equal(imported.currentEditionId, localNext.editionId);
  const rollback = await cf2.mirror().rollback();
  assert.equal(rollback.rolledBack, true);
  assert.equal(rollback.editionId, ids[0]);

  const { buildCloudflare } = await import('../../lib/hosting/cloudflare-build.mjs');
  const db = cf2.db;
  const visitors = new DatabaseSync(':memory:');
  visitors.exec(readFileSync(join(project, 'deploy/cloudflare/visitors.sql'), 'utf8'));
  const account = 'a'.repeat(32), collectorId = '11111111-1111-1111-1111-111111111111', visitorId = '22222222-2222-2222-2222-222222222222';
  const site = await buildCloudflare({
    env: { SF_CLOUDFLARE_ACCOUNT_ID: account, SF_CLOUDFLARE_COLLECTOR_DB: collectorId,
      SF_CLOUDFLARE_VISITOR_DB: visitorId, SF_CLOUDFLARE_D1_TOKEN: 'simulated', SF_CLOUDFLARE_BUILD_MODE: 'restore' },
    out: pathFor('pages'), workParent: ROOT, clock: () => t.f.now,
    fetchImpl: async (url, opts) => {
      const selected = new URL(url).pathname.includes(collectorId) ? db : visitors;
      const body = JSON.parse(opts.body);
      return Response.json({ success: true, result: [{ success: true, results: selected.prepare(body.sql).all(...body.params).map(r => ({ ...r })) }] });
    },
    sourceFetch: async () => { throw new Error('Recovery must not collect sources'); },
  });
  assert.equal(site.editionId, ids[0]);
  visitors.close();
  db.close();
});

test('portable backup retains interrupted collection state and all editions when requested', async () => {
  const t = setup();
  const ids = await threeDays(t);
  const firstState = (await t.mirror().read()).value;
  t.f.now += 86400000;
  // Simulate an interrupted collection that saved more recent private state.
  const scratch = pathFor('private');
  await t.mirror().private.restore(firstState.checkpoint, scratch, { privateFiles: true });
  const priv = new Map(listFiles(scratch).map(p => [p, readFileSync(join(scratch, p))]));
  const ledger = JSON.parse(gunzipSync(priv.get(`collection/ledgers/${ids[2]}.json.gz`)).toString());
  const record = Object.values(ledger.records).find(r => r.site === 'openface');
  priv.set('collection/pending-discoveries.json', Buffer.from(JSON.stringify({ interrupted: { ...record, repo: 'test/interrupted' } })));
  const m = t.mirror();
  const progress = await m.private.save(priv);
  await m.update(v => ({ ...v, progress: progress.ref }));

  const backup = pathFor('all');
  const result = await backupRemote({ mirror: t.mirror(), out: backup, allEditions: true, clock: () => t.f.now });
  assert.deepEqual(result.editions, ids);
  assert.deepEqual(result.omittedEditions, []);
  const target = cloudflare(t);
  await restoreRemote({ backup, mirror: target.mirror() });
  await sameRemote(t, t.mirror(), target.mirror());
  const state = (await target.mirror().read()).value;
  assert.equal(state.progress, null);
  const pending = JSON.parse((await target.mirror().private.file(state.checkpoint, 'collection/pending-discoveries.json')).toString());
  assert.equal(pending.interrupted.repo, 'test/interrupted');
  target.db.close();
});

test('portable recovery refuses corruption, unsafe paths and overwriting existing data', async () => {
  const t = setup();
  const first = await t.run({ generateModelHtmlPages: false });
  assert.equal(first.status, 'published', details(first));
  const backup = pathFor('backup');
  await backupRemote({ mirror: t.mirror(), out: backup, clock: () => t.f.now });

  const original = (await t.mirror().read()).obj.bytes;
  await assert.rejects(restoreRemote({ backup, mirror: t.mirror() }), /not empty/);
  assert.deepEqual((await t.mirror().read()).obj.bytes, original);
  await assert.rejects(backupRemote({ mirror: t.mirror(), out: backup, clock: () => t.f.now }), /already exists/);
  const local = pathFor('local');
  await restoreLocal({ backup, out: local });
  await assert.rejects(restoreLocal({ backup, out: local }), /already exists/);

  const corrupt = pathFor('corrupt');
  cpSync(backup, corrupt, { recursive: true });
  const pack = listFiles(corrupt).find(p => p.startsWith('private/packs/'));
  writeFileSync(join(corrupt, pack), 'corrupt');
  const target = cloudflare(t);
  await assert.rejects(restoreRemote({ backup: corrupt, mirror: target.mirror() }), /checksum mismatch/);
  assert.equal(target.writes, 0);
  const absent = pathFor('absent');
  await assert.rejects(restoreLocal({ backup: corrupt, out: absent }), /checksum mismatch/);
  assert.equal(existsSync(absent), false);

  const missing = pathFor('missing');
  cpSync(backup, missing, { recursive: true });
  renameSync(join(missing, pack), join(missing, pack) + '.removed');
  await assert.rejects(verifyBackup(missing));

  const linked = pathFor('linked');
  cpSync(backup, linked, { recursive: true });
  renameSync(join(linked, 'private'), join(linked, 'private-original'));
  symlinkSync(join(backup, 'private'), join(linked, 'private'));
  await assert.rejects(verifyBackup(linked), /Expected a directory/);

  const changed = pathFor('changed');
  cpSync(backup, changed, { recursive: true });
  const manifestPath = join(changed, 'backup.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.pointer.currentEditionId = '../escape';
  writeFileSync(manifestPath, JSON.stringify(manifest));
  await assert.rejects(verifyBackup(changed), /manifest checksum mismatch/);
  // Even with a recalculated checksum, traversal must be rejected.
  const { PackedStore } = await import('../../lib/hosting/packed-storage.mjs');
  const objects = {
    async exists(k) { return existsSync(join(changed, 'private', k)); },
    async get(k) { return existsSync(join(changed, 'private', k)) ? { bytes: readFileSync(join(changed, 'private', k)) } : null; },
    async put(k, b) { mkdirSync(join(changed, 'private', k.split('/')[0]), { recursive: true }); writeFileSync(join(changed, 'private', k), b); },
  };
  manifest.private = (await new PackedStore(objects).save(new Map([['unexpected/file', Buffer.from('x')]]))).ref;
  manifest.pointer.currentEditionId = first.editionId;
  delete manifest.checksum;
  manifest.checksum = sha(Buffer.from(JSON.stringify(manifest)));
  writeFileSync(manifestPath, JSON.stringify(manifest));
  await assert.rejects(verifyBackup(changed), /Unexpected private checkpoint path/);

  const lease = await t.mirror().acquire();
  await assert.rejects(backupRemote({ mirror: t.mirror(), out: pathFor('locked'), clock: () => t.f.now }), /running/);
  await t.mirror().release(lease.owner);

  let changedDuringRead = false;
  const source = t.mirror();
  const originalRead = source.read.bind(source);
  let reads = 0;
  source.read = async () => {
    if (++reads === 2) {
      changedDuringRead = true;
      await t.mirror().update(v => ({ ...v, testChange: true }));
    }
    return originalRead();
  };
  const incomplete = pathFor('incomplete');
  await assert.rejects(backupRemote({ mirror: source, out: incomplete, clock: () => t.f.now }), /changed during backup/);
  assert.equal(changedDuringRead, true);
  assert.equal(existsSync(join(incomplete, 'backup.json')), false);
  await assert.rejects(verifyBackup(incomplete));
  target.db.close();
});

test('interrupted remote restoration stays unavailable and can retry the same backup', async () => {
  const t = setup();
  const first = await t.run({ generateModelHtmlPages: false });
  assert.equal(first.status, 'published', details(first));
  const backup = pathFor('backup');
  await backupRemote({ mirror: t.mirror(), out: backup, clock: () => t.f.now });

  const dest = setup();
  dest.f.now = t.f.now;
  dest.editions.failPut = key => key.startsWith('packs/');
  await assert.rejects(restoreRemote({ backup, mirror: dest.mirror() }), /simulated upload failure/);
  const failed = (await dest.mirror().read()).value;
  assert.equal(failed.pointer, null);
  assert.equal(failed.lease, null);
  const unavailable = await dest.reader()(new Request('https://mirror.example/'), { ip: '192.0.2.1' });
  assert.equal(unavailable.status, 503);

  const other = pathFor('other');
  await backupRemote({ mirror: t.mirror(), out: other, allEditions: true, source: 'different', clock: () => t.f.now });
  dest.editions.failPut = null;
  await assert.rejects(restoreRemote({ backup: other, mirror: dest.mirror() }), /not empty/);
  const result = await restoreRemote({ backup, mirror: dest.mirror() });
  assert.equal(result.retried, true);
  await sameRemote(t, t.mirror(), dest.mirror());

  const cli = (...args) => spawnSync(process.execPath, ['tools/portable-backup.mjs', ...args], {
    cwd: project, encoding: 'utf8', env: { PATH: process.env.PATH },
  });
  let r = cli('verify', '--backup', backup);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).valid, true);
  const local = pathFor('cli-local');
  r = cli('restore', '--to', 'local', '--backup', backup, '--out', local);
  assert.equal(r.status, 0, r.stderr);
  r = cli('backup', '--from', 'local', '--root', local, '--out', pathFor('cli-backup'));
  assert.equal(r.status, 0, r.stderr);
  for (const args of [
    ['backup', '--from', 'cloudflare', '--out', pathFor('no')],
    ['restore', '--to', 'netlify', '--backup', backup],
  ]) {
    r = cli(...args);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /No connection made/);
  }
});
