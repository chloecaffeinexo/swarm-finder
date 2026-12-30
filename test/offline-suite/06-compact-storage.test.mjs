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

function details(f, r) {
  const extra = r.reportPath && existsSync(r.reportPath) ? readFileSync(r.reportPath, 'utf8') : '';
  return JSON.stringify(r) + '\n' + extra;
}

import { readdirSync, statSync, renameSync, symlinkSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { readStoredJson, storedJsonPath } from '../../lib/storage/compressed-json.mjs';
import { runCollection } from '../../lib/collection-ledger.mjs';
import { DailyTransport } from '../../lib/daily-sources.mjs';
import { reusePreviousEditionFiles } from '../../lib/storage/shared-edition.mjs';

function walk(dir, prefix = '') {
  const out = [];
  for (const name of readdirSync(join(dir, prefix))) {
    const rel = prefix ? join(prefix, name) : name;
    if (statSync(join(dir, rel)).isDirectory()) out.push(...walk(dir, rel));
    else out.push(rel);
  }
  return out.sort();
}
const hashes = dir => Object.fromEntries(walk(dir).map(p => [p, readFileSync(join(dir, p)).toString('base64')]));

test('daily editions share immutable files and preserve rollback, recovery and independent backups', async () => {
  const f = fixture();
  const first = await f.run({ generateModelHtmlPages: true });
  assert.equal(first.status, 'published', details(f, first));
  const store = f.store();
  const firstDir = store.getEditionDir(first.editionId);
  const stage = join(f.root, 'collection/staging', first.editionId);
  assert.deepEqual(hashes(stage), hashes(firstDir));
  assert.equal(statSync(join(stage, 'index.html')).ino, statSync(join(firstDir, 'index.html')).ino);
  const before = hashes(firstDir);

  const ledgerPath = join(f.root, 'collection/ledgers', `${first.editionId}.json`);
  assert.equal(existsSync(ledgerPath), false);
  assert.equal(readStoredJson(ledgerPath).completeness, 'complete');
  const responses = walk(join(f.root, 'collection/windows/2026-12-30/responses'));
  assert.ok(responses.some(p => p.endsWith('.json.gz')));
  assert.ok(!responses.some(p => /^[a-f0-9]{64}\.json$/.test(p)));

  f.now += 86400000;
  f.flags.omitOpen = true;
  const failed = await f.run();
  assert.equal(failed.published, false);
  assert.equal(store.getPointer().currentEditionId, first.editionId);
  assert.deepEqual(hashes(firstDir), before);
  delete f.flags.omitOpen;
  f.flags.keepOther = true;
  const second = await f.run();
  assert.equal(second.status, 'published', details(f, second));
  assert.deepEqual(hashes(firstDir), before);
  assert.match(readFileSync(join(first.recoveryDir, 'index.html'), 'utf8'), /data-recovery="true"/);

  store.rollbackEdition();
  assert.equal(store.getPointer().currentEditionId, first.editionId);
  const backup = join(ROOT, `backup-${seq}`);
  store.exportBackup(backup);
  const restored = new LocalEditionStore(join(ROOT, `restored-${seq}`));
  restored.restoreBackup(backup);
  assert.deepEqual(hashes(restored.getCurrentEditionDir()), before);
  assert.notEqual(statSync(join(backup, 'editions', first.editionId, 'index.html')).ino,
    statSync(join(firstDir, 'index.html')).ino);

  const manual = store.stageEdition('manual-copy', stage);
  assert.deepEqual(hashes(manual), before);
  assert.notEqual(statSync(join(manual, 'index.html')).ino, statSync(join(stage, 'index.html')).ino);
});

test('daily collection continues from earlier uncompressed ledgers across a rollback', async () => {
  const f = fixture();
  const first = await f.run();
  assert.equal(first.status, 'published', details(f, first));
  f.now += 86400000;
  f.flags.newOpen = true;
  const second = await f.run();
  assert.equal(second.status, 'published', details(f, second));
  for (const id of [first.editionId, second.editionId]) {
    const p = join(f.root, 'collection/ledgers', `${id}.json`);
    writeFileSync(p, gunzipSync(readFileSync(p + '.gz')));
    renameSync(p + '.gz', p + '.saved');
  }
  f.store().rollbackEdition();
  f.now += 86400000;
  f.flags.newOpen = false;
  const missing = await f.run();
  assert.equal(missing.published, false, 'a listing discovered by a later edition must still be checked');
  assert.equal(f.store().getPointer().currentEditionId, first.editionId);
  f.flags.newOpen = true;
  const third = await f.run();
  assert.equal(third.status, 'published', details(f, third));
  assert.ok(existsSync(join(f.root, 'collection/ledgers', `${third.editionId}.json.gz`)));
});

test('a corrupt compressed ledger blocks publication and keeps the previous catalogue', async () => {
  const f = fixture();
  const first = await f.run();
  assert.equal(first.status, 'published', details(f, first));
  const p = join(f.root, 'collection/ledgers', `${first.editionId}.json.gz`);
  renameSync(p, p + '.saved');
  writeFileSync(p, 'corrupt');
  f.now += 86400000;
  const result = await f.run();
  assert.equal(result.published, false);
  assert.equal(f.store().getPointer().currentEditionId, first.editionId);
});

test('compressed and earlier cached responses retain original times and can be invalidated', async () => {
  const cacheDir = mkdtempSync(join(ROOT, 'cache-'));
  let now = Date.parse('2026-12-30T01:00:00Z');
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(JSON.stringify({ calls })); };
  const make = compressCache => new DailyTransport({ fetchImpl, cacheDir, clock: () => now, paceMs: 0, compressCache });
  const start = now;
  await make(false).json('openface', 'https://openface.co/test');
  now += 1000;
  const legacy = await make(true).json('openface', 'https://openface.co/test');
  assert.equal(legacy.at, start);
  assert.equal(calls, 1);
  make(true).invalidate(['openface']);
  const fresh = await make(true).json('openface', 'https://openface.co/test');
  assert.equal(fresh.at, now);
  assert.equal(calls, 2);
  now += 1000;
  const cached = make(true);
  const again = await cached.json('openface', 'https://openface.co/test');
  assert.equal(again.at, fresh.at);
  assert.equal(cached.cacheHits, 1);
  cached.invalidate(['openface']);
  await make(true).json('openface', 'https://openface.co/test');
  assert.equal(calls, 3);
  assert.equal(readdirSync(cacheDir).filter(p => p.includes('.invalid.')).length, 2);
});

test('compressed and earlier checkpoints resume without repeating completed sources', async () => {
  for (const firstCompressed of [false, true]) {
    const stateDir = mkdtempSync(join(ROOT, 'checkpoint-'));
    const calls = [];
    const source = id => ({
      id, mandatory: true,
      async fetchBulk() { calls.push(id); return { rows: [], paginationComplete: true, truncated: false }; },
    });
    const previousLedger = { records: {}, tombstones: {}, sourceStatus: {}, unresolved: [] };
    const opts = {
      windowId: '2026-12-30', previousLedger, stateDir,
      sources: [source('openface'), source('nostrface')],
      trackerAdapter: { async checkBatch() { return { results: new Map() }; } },
    };
    const first = await runCollection({ ...opts, compressCheckpoints: firstCompressed, interruptAfterSource: 'openface' });
    assert.equal(first.status, 'interrupted');
    assert.ok(existsSync(first.checkpointPath));
    const second = await runCollection({ ...opts, compressCheckpoints: true });
    assert.equal(second.status, 'completed', second.error);
    assert.deepEqual(calls, ['openface', 'nostrface']);
    assert.ok(second.checkpointPath.endsWith('.json.gz'));
    assert.equal(storedJsonPath(join(stateDir, 'checkpoint-2026-12-30.json')), second.checkpointPath);
  }
});

test('only identical edition files are shared across editions', () => {
  const base = mkdtempSync(join(ROOT, 'share-'));
  const old = join(base, 'old'), next = join(base, 'next');
  mkdirSync(old); mkdirSync(next);
  writeFileSync(join(old, 'same.txt'), 'unchanged');
  writeFileSync(join(next, 'same.txt'), 'unchanged');
  writeFileSync(join(old, 'changed.txt'), 'old');
  writeFileSync(join(next, 'changed.txt'), 'new');
  symlinkSync(join(old, 'same.txt'), join(old, 'linked.txt'));
  writeFileSync(join(next, 'linked.txt'), 'unchanged');
  writeFileSync(join(old, 'manifest.json'), '{}');
  writeFileSync(join(next, 'manifest.json'), '{}');
  assert.equal(reusePreviousEditionFiles(next, [old]).reused, 2);
  assert.equal(statSync(join(old, 'same.txt')).ino, statSync(join(next, 'same.txt')).ino);
  assert.equal(readFileSync(join(old, 'changed.txt'), 'utf8'), 'old');
  assert.equal(readFileSync(join(next, 'changed.txt'), 'utf8'), 'new');
  assert.notEqual(statSync(join(old, 'same.txt')).ino, statSync(join(next, 'linked.txt')).ino);
});
