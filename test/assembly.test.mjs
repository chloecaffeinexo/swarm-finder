// Unit tests for the pure parts of lib/sources.mjs.
//
//   npm test
//
// No network, no fixtures: every case is a value the real sites have produced or could
// produce. The tests lock the behaviours the page depends on: token matching, ranking,
// infohash clustering across differently named listings, neutral magnet composition, and
// the orphan path for rows with no repository id.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matches, tokens, relevance, widestToken, health, assemble,
  bdecode, bencode, parseScrape, torrentFacts, parseSizeText,
  parseModelregistry, joinSeedbankStats, libreagiRow, parseLibreagi,
  parseNostrface, mapLimit,
} from '../lib/sources.mjs';
import { readFileSync } from 'node:fs';

const H1 = 'aa'.repeat(20);
const H2 = 'bb'.repeat(20);
const H3 = 'cc'.repeat(20);

test('tokens: splits on non-alphanumerics, keeps digits and underscore tokens', () => {
  assert.deepEqual(tokens('Qwen 3.8 next'), ['qwen', '3', '8', 'next']);
  assert.deepEqual(tokens('q x next'), ['next']);
  assert.deepEqual(tokens('Q4_K_M gguf'), ['q4_k_m', 'gguf']);
  assert.deepEqual(tokens(''), []);
});

test('matches: whole string or every token, order free, case free', () => {
  assert.equal(matches('Qwen/Qwen3.8-Flash-Next', 'qwen next'), true);
  assert.equal(matches('Qwen/Qwen3.8-Flash-Next', 'next flash'), true);
  assert.equal(matches('Qwen/Qwen3.8-Flash-Next', 'qwen llama'), false);
  assert.equal(matches('foo/bar', ''), false);
  assert.equal(matches('', 'qwen'), false);
});

test('matches: generation numbers are whole numbers, not substrings', () => {
  // Measured bug, 18 December 2026: "qwen 3" matched Qwen4, and "Q4_K_M" matched Q4_K_S.
  assert.equal(matches('Qwen/Qwen4-35B-A3B', 'qwen 3'), false);
  assert.equal(matches('Qwen/Qwen3-8B', 'qwen 3'), true);
  assert.equal(matches('unsloth/Qwen3.8-27B-GGUF-Q4_K_S', 'Q4_K_M'), false);
  assert.equal(matches('unsloth/Qwen3.8-27B-GGUF-Q4_K_M', 'Q4_K_M'), true);
  assert.equal(matches('unsloth/Qwen3.8-27B-GGUF-Q4_K_M', 'qwen 3.8 27b'), true);
});

test('widestToken: the longest token is the retry term', () => {
  assert.equal(widestToken('llama 70b gguf'), 'llama');
  assert.equal(widestToken('llama'), 'llama');
});

test('relevance: exact > tail > prefix > substring > anywhere > floor', () => {
  assert.equal(relevance('qwen/qwen', 'qwen/qwen'), 100);
  assert.equal(relevance('qwen/Qwen3.8-Flash', 'qwen3.8-flash'), 90);
  assert.equal(relevance('qwen/Qwen3.8', 'qwen'), 70);
  assert.equal(relevance('qwen/myqwen', 'qwen'), 50);
  assert.equal(relevance('myqwenorg/thing', 'qwen'), 30);
  assert.equal(relevance('unrelated/thing', 'qwen'), 10);
});

test('health: bands and the not-published case', () => {
  assert.equal(health(0).label, 'dead');
  assert.equal(health(2).label, 'endangered');
  assert.equal(health(4).label, 'vulnerable');
  assert.equal(health(9).label, 'healthy');
  assert.equal(health(10).label, 'immortal');
  assert.equal(health(null).label, 'not published');
  assert.equal(health(undefined).label, 'not published');
});

test('assemble: same infohash under different repo ids merges into one card', () => {
  const pf = {
    site: 'pirateface', repo: 'mistralai/NemoChonk-Nano', infohash: H1, seeders: 5, leechers: 1,
    listed: true, license: 'mit', sizeBytes: 100,
    magnet: `magnet:?xt=urn:btih:${H1}&tr=udp%3A%2F%2Ft1%2Fannounce`,
  };
  const of = {
    site: 'openface', repo: 'scene/NemoChonk.Nano.MXFP4', infohash: H1, seeders: null,
    listed: true,
    magnet: `magnet:?xt=urn:btih:${H1}&tr=udp%3A%2F%2Ft2%2Fannounce`,
  };
  const out = assemble('nemochonk', [[pf, of]]);
  assert.equal(out.results.length, 1);
  const g = out.results[0];
  assert.equal(g.repo, 'mistralai/NemoChonk-Nano');            // majority name wins
  assert.ok(g.primaryMagnet.includes('t1') && g.primaryMagnet.includes('t2'), 'both trackers carried');
  // Two source trackers plus the site tracker the composer appends (UDP only,
  // since the plain-HTTP announce was dropped in the 22 December 2026 audit).
  assert.equal(g.primaryTrackers.length, 3);
  assert.equal(g.bestKnownSeeders, 5);
  assert.ok(g.sites.every((s) => s.sameSwarm && s.sameSwarm.length === 1), 'rows name the other site');
  assert.equal(g.primarySwarm.seeders, 5);
  assert.equal(g.primarySwarm.reportCount, 1);
  assert.deepEqual(g.primarySwarm.reports, [{ site: 'pirateface', seeders: 5 }]);
});

test('assemble: two swarms for one repo stay separate; primary needs a magnet', () => {
  const withMagnet = { site: 'pirateface', repo: 'x/model', infohash: H2, seeders: 1, listed: true, magnet: `magnet:?xt=urn:btih:${H2}` };
  const betterNoMagnet = { site: 'nostrface', repo: 'x/model', infohash: H3, seeders: 50, listed: true };
  const out = assemble('x', [[withMagnet], [betterNoMagnet]]);
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].swarms.length, 2);
  assert.equal(out.results[0].primarySwarm.infohash, H2);
});

test('assemble: rows with no repo id go to indexOnly, not results', () => {
  const orphan = {
    site: 'drforbin', repo: null, title: 'Weird Pack v2', infohash: H3, seeders: null,
    listed: true, magnet: `magnet:?xt=urn:btih:${H3}`,
  };
  const out = assemble('weird', [[orphan]]);
  assert.equal(out.results.length, 0);
  assert.equal(out.indexOnly.length, 1);
  assert.equal(out.indexOnly[0].sites.length, 1);
});

test('assemble: hasSwarm outranks relevance in ordering', () => {
  const swarmed = { site: 'pirateface', repo: 'a/model', infohash: H1, listed: true, magnet: `magnet:?xt=urn:btih:${H1}`, seeders: 1 };
  const filesOnly = { site: 'huggingface', repo: 'b/model', seeders: null, listed: true, downloads: 1e6 };
  const out = assemble('model', [[swarmed], [filesOnly]]);
  assert.equal(out.results[0].repo, 'a/model');
});

test('assemble: generatedAt is ISO and gaps ride along', () => {
  const out = assemble('anything', [[]]);
  assert.ok(!Number.isNaN(Date.parse(out.generatedAt)));
  assert.ok(Array.isArray(out.gaps) && out.gaps.length > 0);
});

// ---- bencode, scrape, metainfo: the values below are the shapes the real sites answer.

const u8 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

test('bdecode/bencode round trip, and bytes stay bytes', () => {
  const raw = u8('d3:bar4:spam3:fooi42ee');
  const [v, next] = bdecode(raw);
  assert.equal(next, raw.length);
  assert.equal(v.foo, 42);
  assert.ok(v.bar instanceof Uint8Array);
  const back = bencode(v);
  assert.equal(new TextDecoder().decode(back), 'd3:bar4:spam3:fooi42ee');
});

test('parseScrape: complete/incomplete per raw infohash key; empty files dict is a real zero answer', () => {
  // opentrackr's actual answer shape, measured 18 December 2026.
  const hexHash = '6505b448ff71f38ff9b5a8025cf29cd6d2073b39';
  const hash = String.fromCharCode(...hexHash.match(/../g).map((b) => parseInt(b, 16)));
  const body = `d5:filesd20:${hash}d8:completei0e10:downloadedi0e10:incompletei5eeee`;
  const out = parseScrape(u8(body));
  assert.equal(out.get(hexHash).seeders, 0);
  assert.equal(out.get(hexHash).leechers, 5);
  const empty = parseScrape(u8('d5:filesdee'));
  assert.equal(empty.size, 0);
});

test('torrentFacts: both infohashes and exact size from a metainfo file', async () => {
  // A minimal hybrid-shaped metainfo built through bencode itself, so the fixture is
  // well-formed by construction; the hashes are then checked against an independent
  // digest of the same info dict.
  const info = {
    files: [{ length: 5, path: u8('name') }, { length: 7, path: u8('name2') }],
    name: u8('test'),
    'piece length': 16384,
    pieces: u8('a'.repeat(20)),
  };
  const meta = bencode({ info });
  const facts = torrentFacts(meta);
  assert.equal(facts.name, 'test');
  assert.equal(facts.sizeBytes, 12);
  assert.equal(facts.fileCount, 2);
  assert.match(facts.infohash, /^[0-9a-f]{40}$/);
  assert.match(facts.infohashV2, /^1220[0-9a-f]{64}$/);
  // The v1 infohash is the sha1 of the canonical info dict, the v2 the truncated sha256.
  const { createHash } = await import('node:crypto');
  const infoBytes = bencode(info);
  assert.equal(facts.infohash, createHash('sha1').update(infoBytes).digest('hex'));
  assert.equal(facts.infohashV2, '1220' + createHash('sha256').update(infoBytes).digest('hex').slice(0, 64));
});

test('parseSizeText: decimal units, as modelregistry.io prints them', () => {
  assert.equal(parseSizeText('20.2 GB'), 20200000000);
  assert.equal(parseSizeText('6.7 GB'), 6700000000);
  assert.equal(parseSizeText('113.7 GB'), 113700000000);
  assert.equal(parseSizeText('5 MB'), 5000000);
  assert.equal(parseSizeText('nonsense'), null);
});

test('parseModelregistry: card fields, singular and plural counts, missing peers tolerated', () => {
  const html = `<div class="card bg-card">
      <div class="card-title" title="Qwen/Qwen4-35B-A3B">Qwen/Qwen4-35B-A3B</div>
      <div class="card-info-item"><svg></svg> 113.7 GB </div>
      <div class="card-info-item"><svg></svg> 0 seeds </div>
      <div class="card-info-item"><svg></svg> 11 peers </div>
      <div class="card-info-item" title="License"><svg></svg> apache-2.0 </div>
      <a class="btn" href="https://modelregistry.io/models/qwen/qwen4-35b-a3b/Qwen4-35B-A3B.torrent">Download</a>
    </div>
    <div class="card bg-card">
      <div class="card-title" title="baidu/Unlimited-SVG">baidu/Unlimited-SVG</div>
      <div class="card-info-item"><svg></svg> 6.7 GB </div>
      <div class="card-info-item"><svg></svg> 1 seed </div>
      <div class="card-info-item"><svg></svg> 7 peers </div>
      <a class="btn" href="https://modelregistry.io/models/baidu/unlimited-svg/Unlimited-SVG.torrent">Download</a>
    </div>`;
  const rows = parseModelregistry(html);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].repo, 'Qwen/Qwen4-35B-A3B');
  assert.equal(rows[0].seeders, 0);
  assert.equal(rows[0].peers, 11);
  assert.equal(rows[0].leechers, null);
  assert.equal(rows[0].license, 'apache-2.0');
  assert.equal(rows[0].sizeBytes, 113700000000);
  assert.equal(rows[1].seeders, 1);          // "1 seed", singular
  assert.equal(rows[1].license, null);       // no licence item on the card
});

test('joinSeedbankStats: display counts attach by infohash; unknown hashes stay not published', () => {
  const rows = [
    { site: 'aiseedbank', repo: 'a/one', infohash: H1, seeders: null, leechers: null, note: 'x' },
    { site: 'aiseedbank', repo: 'b/two', infohash: H2, seeders: null, leechers: null },
  ];
  const stats = { hashes: { [H1]: { display: { seeders: 3, leechers: 1 } } } };
  const joined = joinSeedbankStats(rows, stats);
  assert.equal(joined[0].seeders, 3);
  assert.equal(joined[0].leechers, 1);
  assert.match(joined[0].note, /swarm stats/);
  assert.equal(joined[1].seeders, null);
  assert.equal(joinSeedbankStats(rows, null)[0].seeders, null);
});

test('libreagiRow/parseLibreagi: metadata only, infohash kept, no magnet ever', () => {
  const row = libreagiRow({
    name: 'Huihui-Qwen3.5-4B-abliterated.Q4_K_M.gguf',
    source_repo: 'mradermacher/Huihui-Qwen3.5-4B-abliterated-GGUF',
    license: 'apache-2.0', format: 'gguf', size_bytes: '2707514688',
    info_hash_v1: '18d7b3d333e6dd7e17cc35b6b492b8d2acfec2da',
    files: [{ path: 'x', size: 1, sha256: 'ab' }],
  });
  assert.equal(row.site, 'libreagi');
  assert.equal(row.repo, 'mradermacher/Huihui-Qwen3.5-4B-abliterated-GGUF');
  assert.equal(row.sizeBytes, 2707514688);
  assert.equal(row.infohash, '18d7b3d333e6dd7e17cc35b6b492b8d2acfec2da');
  assert.equal(row.magnet, null);
  assert.equal(row.seeders, null);
  assert.match(row.note, /members only/i);
  assert.equal(parseLibreagi({ models: [] }).length, 0);
  assert.equal(libreagiRow({ info_hash_v1: 'nothex' }).infohash, null);
});

test('assemble: a LibreAGI row with no magnet never becomes the primary swarm', () => {
  const la = { site: 'libreagi', repo: 'mradermacher/x-GGUF', infohash: H3, seeders: null, listed: true, magnet: null };
  const out = assemble('x', [[la]]);
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].primarySwarm, null);
  assert.equal(out.results[0].hasSwarm, false);
});

// ---------------------------------------------------------------- 0.3.1 regressions

test('bdecode: a truncated integer throws instead of scanning past the buffer', () => {
  const buf = Uint8Array.from([0x69, 0x31, 0x32]);       // "i12" with no terminating 'e'
  assert.throws(() => bdecode(buf), /bad bencode/);
});

test('bdecode: a truncated length prefix throws instead of hanging', () => {
  const buf = Uint8Array.from([0x35, 0x3a, 0x61, 0x62, 0x63]); // "5:abc", only 3 bytes of 5
  assert.throws(() => bdecode(buf), /bad bencode/);
});

test('bdecode: pathological nesting is rejected by the depth cap, promptly', () => {
  const enc = new TextEncoder();
  const deep = enc.encode('l'.repeat(200000) + 'e'.repeat(200000));
  const t0 = Date.now();
  assert.throws(() => bdecode(deep), /bad bencode/);
  assert.ok(Date.now() - t0 < 1000, 'rejected promptly, no hang');
  const ok = enc.encode('l'.repeat(10) + 'e'.repeat(10));
  const [v] = bdecode(ok);
  assert.equal(Array.isArray(v), true);
});

test('assemble: seeder reports are never summed; the highest single report wins', () => {
  // The measured bug, 18 December 2026: NemoChonk showed 180 + 221 + 223 = 624 for one
  // shared swarm. A duplicate mirror must not be able to beat a genuinely stronger swarm.
  const weakButTriplicated = [
    { site: 'pirateface', repo: 'x/model', infohash: H1, seeders: 5, listed: true, magnet: `magnet:?xt=urn:btih:${H1}` },
    { site: 'openface', repo: 'x/model', infohash: H1, seeders: 5, listed: true, magnet: `magnet:?xt=urn:btih:${H1}` },
    { site: 'nostrface', repo: 'x/model', infohash: H1, seeders: 5, listed: true, magnet: `magnet:?xt=urn:btih:${H1}` },
  ];
  const strongButSingle = { site: 'pirateface', repo: 'y/model', infohash: H2, seeders: 8, listed: true, magnet: `magnet:?xt=urn:btih:${H2}` };
  const out = assemble('model', [[...weakButTriplicated, strongButSingle]]);
  const x = out.results.find((r) => r.repo === 'x/model');
  const y = out.results.find((r) => r.repo === 'y/model');
  assert.equal(x.primarySwarm.seeders, 5, 'three reports of 5 read as 5, never 15');
  assert.equal(x.primarySwarm.reportCount, 3);
  assert.equal(x.bestKnownSeeders, 5);
  assert.ok(y.relevance === x.relevance, 'same relevance so seeders decide');
  assert.equal(out.results[0].repo, 'y/model', 'the single 8 beats the summed-looking 5s');
  // Adding a duplicate mirror to x cannot change its winning figure.
  const out2 = assemble('model', [[...weakButTriplicated, weakButTriplicated[1], strongButSingle]]);
  const x2 = out2.results.find((r) => r.repo === 'x/model');
  assert.equal(x2.primarySwarm.seeders, 5);
});

test('assemble: pfChecked is only true for a definitively checked repo', () => {
  const row = { site: 'openface', repo: 'x/model', infohash: H1, seeders: 2, listed: true, magnet: `magnet:?xt=urn:btih:${H1}` };
  const unchecked = assemble('model', [[row]]);
  assert.equal(unchecked.results[0].pfChecked, false);
  const checked = assemble('model', [[row]], new Set(['x/model']));
  assert.equal(checked.results[0].pfChecked, true);
});

test('parseNostrface: every distinct pack is kept, revision-as-hash rows dropped', () => {
  const rev = 'd'.repeat(40);
  const doc = {
    archives: [
      { type: 'model', modelId: 'tm/Inkling-2-Mini', infoHashHex: H1, seeders: 21, revision: 'r1' },
      { type: 'model', modelId: 'tm/Inkling-2-Mini', infoHashHex: H2, seeders: 23, revision: 'r2' },
      { type: 'model', modelId: 'tm/Inkling-2-Mini', infoHashHex: H1, seeders: 19, revision: 'r1b' }, // dup pack, lower seeded
      { type: 'model', modelId: 'tm/Broken', infoHashHex: rev, seeders: 4, revision: rev }, // revision in the hash field
      { type: 'dataset', modelId: 'tm/Dataset', infoHashHex: H3, seeders: 9, revision: 'r3' },
    ],
  };
  const rows = parseNostrface(doc);
  assert.equal(rows.length, 2);
  const hashes = rows.map((r) => r.infohash).sort();
  assert.deepEqual(hashes, [H1, H2].sort());
  assert.equal(rows.find((r) => r.infohash === H1).seeders, 21, 'duplicate pack keeps the highest seeded event');
  assert.ok(!rows.some((r) => r.infohash === rev), 'revision-as-hash row dropped');
});

test('mapLimit: runs everything but never more than the cap at once', async () => {
  let live = 0;
  let peak = 0;
  const done = await mapLimit([1, 2, 3, 4, 5, 6, 7], 2, async (n) => {
    live += 1;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 5));
    live -= 1;
    return n * 2;
  });
  assert.deepEqual(done, [2, 4, 6, 8, 10, 12, 14]);
  assert.ok(peak <= 2, `concurrency peaked at ${peak}, cap is 2`);
});

test('index.html: every dynamic href goes through the scheme check', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const dynamic = html.split('\n').filter((l) => l.includes('href="${'));
  assert.equal(dynamic.length, 1, 'only the safeHref-guarded helper builds hrefs dynamically');
  assert.ok(dynamic[0].includes('${href}'), 'the one dynamic href is the safeHref-validated variable');
  assert.ok(html.includes('const safeHref = (u) => (/^https?:\\/\\//i.test'), 'scheme allowlist present');
});
