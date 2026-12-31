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
import { DailyTransport } from '../../lib/daily-sources.mjs';
import { refreshDailyWorthSaving } from '../../lib/daily-worth-saving.mjs';

function optional(u, opts = {}) {
  if (u.hostname === 'pirateface.co' && u.pathname === '/worth-rescuing') {
    if (opts.failHistoric) return new Response('', { status: 503 });
    return new Response('<script src="/assets/WorthRescuingPage-test.js"></script>');
  }
  if (u.hostname === 'pirateface.co' && u.pathname === '/assets/WorthRescuingPage-test.js') {
    return new Response('const picks=' + JSON.stringify(['outside/known', 'outside/gated', 'outside/new-gate', 'outside/only-source']) + '; async function load() {}');
  }
  if (u.hostname === 'pirateface.co' && u.pathname === '/api/models/unseeded-in-demand') {
    return Response.json({ items: opts.emptyNeeds ? [] : [{ repoId: 'outside/known', leechers: 5 }] });
  }
  if (u.hostname === 'artificialanalysis.ai') {
    if (opts.failRanking) return new Response('', { status: 503 });
    return new Response('Artificial Analysis Intelligence Index v5.1.1 "initialModels":' +
      JSON.stringify([{ name: 'Open model', intelligenceIndex: 40, modelWeightsSourceUrl: 'https://huggingface.co/test/open-model' }]));
  }
  if (u.hostname === 'pirateface.co' && u.pathname === '/api/torrents' && u.searchParams.has('repos')) {
    if (opts.failTorrents) return Response.json({}, { status: 429, headers: { 'retry-after': '120' } });
    return Response.json({ torrents: {
      'outside/known': { infohash: H(10), magnet: magnet(H(10)), seeders: 0, leechers: 2, servedSpec: 'v1.1' },
      'outside/gated': { infohash: H(99), magnet: magnet(H(99)), seeders: 8 },
      'outside/new-gate': { gated: true, terms: { name: 'New terms' } },
      'outside/only-source': { infohash: H(40), magnet: magnet(H(40)), seeders: null },
      'test/open-model': { infohash: H(1), magnet: 'javascript:alert(1)', seeders: 3 },
    } });
  }
  if (u.hostname === 'pirateface.co' && u.pathname === '/api/models/cards') {
    return Response.json([{ id: 'outside/known', downloads: 123, sizeBytes: 2000000 }]);
  }
  return null;
}

function current(f) {
  const dir = f.store().getCurrentEditionDir();
  return {
    dir,
    feed: readSnapshot(join(dir, 'exports/snapshot.json.gz')).worthsaving,
    html: readFileSync(join(dir, 'worth-saving/index.html'), 'utf8'),
    data: JSON.parse(readFileSync(join(dir, 'data/worth-saving.json'), 'utf8')),
    status: JSON.parse(readFileSync(join(dir, 'data/status.json'), 'utf8')),
  };
}

test('daily mirrors refresh Worth saving lists, preserve licence gates and show unavailable downloads honestly', async () => {
  const f = fixture();
  f.flags.hook = u => optional(u);
  const r = await f.run({ generateModelHtmlPages: true });
  assert.equal(r.status, 'published', details(f, r));
  const c = current(f);
  assert.equal(c.feed.state, 'live');
  assert.deepEqual(c.data.sections.historic.map(x => x.repo),
    ['outside/known', 'outside/gated', 'outside/new-gate', 'outside/only-source']);
  const known = c.data.sections.historic[0];
  assert.equal(known.seeders, 0);
  assert.equal(known.downloads, 123);
  assert.equal(known.magnet, magnet(H(10)));
  for (const repo of ['outside/gated', 'outside/new-gate']) {
    const row = c.feed.rows.find(x => x.repo === repo);
    assert.equal(row.gated, true);
    assert.equal(row.magnet, null);
    assert.equal(row.infohash, null);
    assert.equal(row.url, `https://pirateface.co/${repo}`);
  }
  assert.ok(!JSON.stringify(c.feed).includes(H(99)));
  const invalid = c.data.sections.ranking[0];
  assert.equal(invalid.magnet, null);
  assert.ok(!c.html.includes('javascript:'));
  assert.match(c.html, /Review licence terms on Pirate Face/);
  assert.match(c.html, /href="https:\/\/pirateface.co\/outside\/only-source"/);
  assert.match(c.html, /href="\/model\/outside\/known\/"/);
  assert.match(c.html, /Seeders: 0/);
  const sources = JSON.parse(readFileSync(join(c.dir, 'data/sources.json'), 'utf8'));
  assert.equal(sources.sources.find(x => x.site === 'worthsaving').count, c.feed.rows.length);
  const ledger = f.store();
  assert.equal(ledger.getPointer().currentEditionId, r.editionId);
});

test('optional failures retain saved lists and dates while publishing the required catalogue', async () => {
  const f = fixture();
  f.flags.hook = u => optional(u);
  const first = await f.run();
  assert.equal(first.status, 'published', details(f, first));
  const before = current(f).feed;

  f.now += 86400000;
  f.flags.hook = u => optional(u, { failHistoric: true, emptyNeeds: true });
  const second = await f.run({ snapshotPath: null });
  assert.equal(second.status, 'published', details(f, second));
  const partial = current(f);
  assert.equal(partial.feed.sectionsMeta.historic.state, 'retained');
  assert.equal(partial.feed.sectionsMeta.historic.observedAt, before.sectionsMeta.historic.observedAt);
  assert.equal(partial.feed.sectionsMeta.ranking.state, 'live');
  assert.deepEqual(partial.data.sections.needs, []);
  assert.equal(partial.feed.sectionsMeta.needs.state, 'live');
  assert.match(partial.html, /This list could not be refreshed/);

  f.now += 86400000;
  const start = f.calls.length;
  const requestedNight = f.now;
  f.flags.hook = u => {
    if (['/worth-rescuing', '/api/models/unseeded-in-demand'].includes(u.pathname) ||
        u.hostname === 'artificialanalysis.ai' || u.pathname === '/api/models/cards' ||
        (u.pathname === '/api/torrents' && u.searchParams.has('repos'))) {
      return new Response('', { status: 503 });
    }
    return null;
  };
  const third = await f.run({ snapshotPath: null });
  assert.equal(third.status, 'published', details(f, third));
  const failed = current(f);
  assert.equal(failed.feed.failed, true);
  assert.equal(failed.feed.fetchedAt, partial.feed.fetchedAt);
  assert.equal(failed.feed.sectionsMeta.historic.observedAt, before.sectionsMeta.historic.observedAt);
  assert.ok(failed.feed.attemptedAt >= requestedNight);
  assert.equal(f.calls.slice(start).filter(u => u === 'https://pirateface.co/worth-rescuing').length, 1);
  const kept = failed.feed.rows.find(r => r.section === 'historic' && r.repo === 'outside/known');
  assert.equal(kept.downloadRetained, true);
  assert.equal(kept.downloadCheckedAt, partial.feed.rows.find(r => r.section === 'historic' && r.repo === 'outside/known').downloadCheckedAt);
  assert.equal(f.store().rollbackEdition().rolledBack, true);
  assert.equal(f.store().getPointer().currentEditionId, second.editionId);
});

test('optional Worth saving requests respect rate limits and cannot interrupt a completed required collection', async () => {
  const f = fixture();
  f.flags.hook = u => optional(u, { failTorrents: true });
  const r = await f.run();
  assert.equal(r.status, 'published', details(f, r));
  const c = current(f);
  assert.equal(c.feed.partial, true);
  assert.equal(c.feed.rows.find(x => x.repo === 'outside/gated').gated, true);

  let now = Date.parse('2027-01-01T01:00:00Z');
  const dir = mkdtempSync(join(ROOT, 'transport-'));
  const transport = new DailyTransport({
    cacheDir: dir, clock: () => now, sleep: async () => {}, paceMs: 0, maxDurationMs: 1000,
    fetchImpl: async () => new Response('', { status: 503 }),
  });
  now += 2000;
  const result = await refreshDailyWorthSaving({
    previous: c.feed, transport, clock: () => now,
    feeds: { pirateface: { rows: [{ repo: 'outside/only-source', gated: true, termsName: 'Changed terms' }] } },
  });
  assert.equal(transport.interrupted, false);
  assert.equal(transport.requests, 0);
  const restricted = result.rows.find(x => x.repo === 'outside/only-source');
  assert.equal(restricted.gated, true);
  assert.equal(restricted.magnet, null);
  assert.equal(restricted.infohash, null);

  await assert.rejects(transport.request('pirateface', 'https://pirateface.co/required'));
  assert.equal(transport.interrupted, true);
});
