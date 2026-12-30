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

test('daily pipeline collects every source, preserves metadata and publishes two history days', async () => {
  const f = fixture();
  const first = await f.run();
  assert.equal(first.status, 'published', details(f, first));
  assert.equal(first.mode, 'simulated');
  let dir = f.store().getCurrentEditionDir();
  let feeds = readSnapshot(join(dir, 'exports/snapshot.json.gz'));
  for (const id of DAILY_SOURCE_IDS) assert.ok(feeds[id].rows.length > 0, id);
  assert.equal(feeds.openface.rows[0].quant, 'Q4_K_M');
  assert.equal(feeds.openface.rows[0].hfMeta, true);
  assert.equal(feeds.nostrface.rows[0].seeders, null);
  assert.equal(feeds.atomicchat.rows.length, 3);
  assert.equal(feeds.drforbin.rows[0].seeders, 3);
  assert.equal(feeds.pirateface.rows.length, 4);
  const gated = feeds.pirateface.rows.find(r => r.gated);
  assert.equal(gated.magnet, null);
  assert.equal(gated.infohash, null);
  assert.equal(feeds.worthsaving.fetchedAt, Date.parse('2026-12-29T00:00:00Z'));
  assert.equal(feeds.mistral.fetchedAt, null);
  assert.ok(!feeds.opentrackr.rows.some(r => r.infohash === H(7)), 'private hashes are not sent to the public tracker');
  assert.ok(!f.calls.some(u => new URL(u).hostname.includes('github')));
  assert.ok(existsSync(first.recoveryDir));

  const count = f.calls.length;
  const again = await f.run();
  assert.equal(again.status, 'already_published');
  assert.equal(f.calls.length, count);

  f.now += 86400000;
  const second = await f.run({ snapshotPath: null });
  assert.equal(second.status, 'published', details(f, second));
  dir = f.store().getCurrentEditionDir();
  const history = JSON.parse(readFileSync(join(dir, 'data/history.json'), 'utf8'));
  assert.deepEqual(history.entries['test/open-model'].map(e => e.day), ['2026-12-30', '2026-12-31']);
  assert.equal(f.store().rollbackEdition().rolledBack, true);
  assert.equal(f.store().getPointer().currentEditionId, first.editionId);
  assert.equal((await f.run()).status, 'already_published');
});

for (const [name, flag] of [
  ['a missing known listing', 'omitOpen'],
  ['a malformed source document', 'badOpen'],
  ['a failed known quantisation', 'failQuant'],
]) {
  test(`daily pipeline retains the previous edition after ${name} and retries successfully`, async () => {
    const f = fixture();
    const first = await f.run();
    assert.equal(first.status, 'published', details(f, first));
    f.now += 86400000;
    f.flags[flag] = true;
    f.flags.newOpen = true;
    const before = f.store().getPointer();
    const failed = await f.run();
    assert.equal(failed.published, false, details(f, failed));
    const after = f.store().getPointer();
    assert.equal(after.currentEditionId, first.editionId);
    assert.equal(after.publishedAt, before.publishedAt);
    assert.equal(after.lastAttempt.ok, false);
    assert.ok(existsSync(failed.reportPath));

    if (flag === 'omitOpen') f.flags.keepOther = true;
    delete f.flags[flag];
    f.calls = [];
    const retry = await f.run();
    assert.equal(retry.status, 'published', details(f, retry));
    if (flag === 'failQuant') {
      assert.ok(!f.calls.some(u => new URL(u).hostname === 'openface.co'), 'successful source responses are reused');
    }
    const feeds = readSnapshot(join(f.store().getCurrentEditionDir(), 'exports/snapshot.json.gz'));
    assert.ok(feeds.openface.rows.some(r => r.repo === 'test/open-model'));
  });
}

test('an interrupted run resumes cached responses with their original timestamps', async () => {
  const f = fixture();
  f.flags.hook = async u => {
    if (u.hostname === 'nostrface.co') f.now += 100000;
  };
  const firstTime = f.now;
  const interrupted = await f.run({ maxDurationMs: 50000 });
  assert.equal(interrupted.status, 'interrupted', details(f, interrupted));
  delete f.flags.hook;
  f.now += 10000;
  f.calls = [];
  const resumed = await f.run();
  assert.equal(resumed.status, 'published', details(f, resumed));
  assert.ok(!f.calls.some(u => new URL(u).hostname === 'openface.co'));
  const feeds = readSnapshot(join(f.store().getCurrentEditionDir(), 'exports/snapshot.json.gz'));
  assert.equal(feeds.openface.rows[0].fetchedAt, firstTime);
});

test('missing tracker entries remain unresolved rather than becoming zero', async () => {
  const f = fixture();
  f.flags.omitTracker = H(1);
  const result = await f.run();
  assert.equal(result.published, false);
  const report = JSON.parse(readFileSync(result.reportPath, 'utf8'));
  assert.ok(report.unresolvedRecords.some(r => r.id === `tracker:opentrackr:${H(1)}`));
});

test('rate limits preserve Retry-After and large catalogue changes are quarantined', async () => {
  const f = fixture();
  let limited = false;
  f.flags.hook = async u => {
    if (u.hostname === 'libreagi.com' && !limited) {
      limited = true;
      return new Response('', { status: 429, headers: { 'retry-after': '5' } });
    }
  };
  f.flags.gateRestricted = true;
  const first = await f.run();
  assert.equal(first.status, 'published', details(f, first));
  assert.ok(f.sleeps.includes(5000));
  const feeds = readSnapshot(join(f.store().getCurrentEditionDir(), 'exports/snapshot.json.gz'));
  const gated = feeds.pirateface.rows.find(r => r.repo === 'outside/gated');
  assert.equal(gated.gated, true);
  assert.equal(gated.infohash, null);
  assert.equal(gated.magnet, null);

  f.now += 86400000;
  f.flags.removeKnown = true;
  f.flags.massDiscovery = true;
  const removed = await f.run();
  assert.equal(removed.status, 'quarantined', details(f, removed));
  assert.equal(f.store().getPointer().currentEditionId, first.editionId);
  assert.equal((await f.run()).status, 'retry_limit');
});

test('concurrent daily runs are excluded and CLI does not start without --live', async () => {
  const f = fixture();
  const lock = acquireCollectionLock(join(f.root, 'collection', 'daily.lock'));
  try {
    assert.equal((await f.run()).status, 'locked');
    assert.equal(f.calls.length, 0);
  } finally {
    releaseCollectionLock(join(f.root, 'collection', 'daily.lock'), lock.ownerId);
  }
  const cli = fileURLToPath(new URL('../../tools/daily-collection.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--root', f.root], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /No collection started/);
});
