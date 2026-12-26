import test from 'node:test';
import assert from 'node:assert/strict';
import { listing, sourceSummaries } from '../lib/catalog.mjs';
import { openFaceRow, parseNostrface, parseScrape } from '../lib/sources.mjs';

const now = Date.now();
const row = (site, hash, seeders, leechers, age = 0) => ({
  site, repo: 'org/model', seeders, leechers, infohash: hash.repeat(40),
  magnet: 'magnet:?xt=urn:btih:' + hash.repeat(40), fetchedAt: now, observedAt: now - age
});
const list = (rows, view, extra = {}) => listing(rows, {view, ...extra}, now).items;

test('preserve observation times and unknowns', () => {
  assert.equal(openFaceRow({tracker_scraped_at: new Date(now).toISOString()}).observedAt, now);
  assert.equal(parseNostrface({archives:[{modelId:'x',type:'model',infoHashHex:'a'.repeat(40),scrapedAt:1234567890}]})[0].observedAt,1234567890000);
  assert.equal(parseScrape(Buffer.from('d5:filesde e'.replace(' ', ''))).size, 0);
});

test('popular leads with the busiest pack of the model, ignoring missing counts and stale reports', () => {
  const rows = [row('a','a',2,11),row('b','a',10,2),row('c','b',12,2),row('d','c',35,null),row('e','e',50,100,3600001)];
  const [item] = list(rows,'popular');
  assert.equal(item.packCount,4);
  assert.deepEqual([item.seeders,item.leechers],[12,2]);
});

test('risk leads with the dying pack, seeded packs stay inside the row', () => {
  const rows = [row('a','a',0,3),row('b','b',2,3),row('c','b',0,2),row('d','c',null,5),row('e','e',0,6,3700000)];
  const [item] = list(rows,'at-risk');
  assert.equal(item.seeders,0);
  assert.equal(item.magnet,'magnet:?xt=urn:btih:'+'a'.repeat(40)+'&dn=org%2Fmodel'+
    '&tr=udp%3A%2F%2Fswarmfinder.qcai.uk%3A6969%2Fannounce');
  assert.equal(item.packCount,4);
  assert.equal(item.packs.some(p=>p.peak===2),true);
  assert.deepEqual(list(rows,'at-risk',{availability:'low'}).map(x=>x.seeders),[2]);
});

test('at risk reads a six hour window of reports', () => {
  const deadNow = { ...row('openface','a',0,3), repo:'org/now' };
  const seeded2h = { ...row('openface','b',7,1,2*3600000), repo:'org/now' };
  const contradicted = { ...row('openface','e',0,3), repo:'org/mixed' };
  const mixedPositive = { ...row('openface','e',9,1,2*3600000), repo:'org/mixed' };
  const zero5h = { ...row('openface','c',0,2,5*3600000), repo:'org/old' };
  const zero7h = { ...row('openface','d',0,2,7*3600000), repo:'org/gone' };
  const items = list([deadNow,seeded2h,contradicted,mixedPositive,zero5h,zero7h],'at-risk');
  assert.deepEqual(items.map(x=>x.repo).sort(),['org/now','org/old']);
  // a pack seeded two hours ago does not rescue the model's dying pack,
  // and a positive two hours old disqualifies its own pack's fresh zero
  const now2 = items.find(x=>x.repo==='org/now');
  assert.equal(now2.seeders,0);
  assert.equal(items.some(x=>x.repo==='org/mixed'),false);
});

test('packs of one model fold into a single row led by its best pack', () => {
  const dead = { ...row('a','a',0,0) };
  const alive = { ...row('b','b',9,4) };
  const [item] = list([dead, alive], 'browse');
  assert.equal(item.packCount, 2);
  assert.equal(item.seeders, 9);           // the healthy pack leads the row
  assert.equal(item.packs[1].current, 0);  // the dying pack sits inside
  const [riskItem] = list([dead, alive], 'at-risk');
  assert.equal(riskItem.seeders, 0);      // on At risk the dying pack leads
  assert.equal(riskItem.packs.some(p=>p.current===9), true);
});

import { collect } from '../lib/import.mjs';
import { publish, unpack } from '../lib/store.mjs';

test('timeouts, empty and truncated feeds keep the original successful fetch', async () => {
  const previous = {rows:[1,2,3],fetchedAt:42};
  for (const load of [()=>{throw Error('offline');},()=>[],()=>[1]]) {
    const { failureReason, retainedAt, ...result } = await collect(previous,load,()=>51);
    assert.deepEqual(result,{...previous,failed:true,attemptedAt:51});
    // The reason and retention timestamp ride alongside without changing the retained rows or fetchedAt.
    assert.ok(failureReason, 'every failure says why');
    assert.equal(retainedAt, 51, 'retained rows record when they were retained');
  }
});

test('stored reports stay attached to the right hash and a repeat reuses chunks', async () => {
  const cache = new Map();
  const feeds = {a:{rows:[row('a','b',7,2), row('a','a',3,1)],fetchedAt:now}};
  await publish(feeds,cache);
  feeds.a.rows[0].seeders=0;
  const next=await publish(feeds,cache);
  assert.equal(next.updatedChunks,0);
  const {health,parts}=cache.get('swarm-v4');
  const copy=unpack(health,Object.entries(parts).map(([k,v])=>[k,cache.get(v.key)]));
  assert.deepEqual(copy.a.rows.map(r=>[r.infohash[0],r.seeders]),[['a',3],['b',0]]);
});

test('unknown tracker time is not a current zero even after a successful catalogue fetch', () => {
  const source={...row('nostrface','f',0,3),observedAt:null};
  assert.equal(list([source],'at-risk').length,0);
});

test('tracker and hash isolation, filtering, null-last sorting and pagination', () => {
  const make=(n)=>({...row('openface','a',n,2),repo:'test/'+n,
    infohash:n.toString(16).padStart(40,'0'),magnet:'magnet:?xt=urn:btih:'+n.toString(16).padStart(40,'0')});
  const rows=Array.from({length:52},(_,i)=>make(i));
  rows[2].seeders=null;
  const page=listing(rows,{page:2,sort:'seeders',dir:'asc'},now);
  assert.equal(page.total,52);
  assert.equal(page.swarms,52);
  assert.deepEqual(page.items.map(i=>i.seeders),[51,null]);
  const all=listing(rows,{all:true,sort:'seeders',dir:'asc'},now);
  assert.equal(all.items.length,52);
  assert.deepEqual(all.items.slice(50).map(i=>i.seeders),[51,null]);
  assert.equal(list(rows,'browse',{source:'other'}).length,0);
  const mismatch={...rows[0],magnet:rows[1].magnet};
  assert.equal(list([mismatch],'browse')[0].magnet,null);
});

import { candidates, trackerFeed } from '../lib/tracker.mjs';

test('opentrackr only checks public listed hashes and never infers zero or lists a standalone hash', async () => {
  const pf={...row('pirateface','a',0,1),listed:true};
  const other=row('atomicchat','b',null,null);
  const feeds={public:{rows:[pf,other,{...pf},row('libreagi','c',null,null),{...row('x','d',1,1),gated:true}]}};
  assert.deepEqual(candidates(feeds),[pf.infohash,other.infohash]);
  const tracker=await trackerFeed(feeds,null,async ()=>new Map([[pf.infohash,{seeders:3,leechers:5,downloaded:9}]]));
  assert.equal(tracker.rows.length,1);
  const merged=[pf,other,...tracker.rows];
  assert.equal(list(merged,'at-risk').length,0);
  assert.equal(list(merged,'popular',{source:'both'})[0].activity,8);
  assert.equal(list(tracker.rows,'browse').length,0);
  assert.equal(list(merged,'browse',{source:'opentrackr'}).length,1);
});

test('stub packs sized in kilobytes are not model sizes', () => {
  const junk = { ...row('a','a',1,0), sizeBytes: 23083, repo: 'dealignai/junk' };
  const real = { ...row('b','b',1,0), sizeBytes: 219717563412, repo: 'dealignai/real' };
  // Excluded from Browse entirely (the junk-pack decision), still exported with
  // a nulled size rather than a misleading kilobyte figure.
  const [realItem] = list([junk, real], 'browse');
  assert.equal(realItem.sizeBytes, 219717563412);
  const [junkItem] = list([junk], 'browse', {q:'junk'});
  assert.equal(junkItem.sizeBytes, null);
});

test('browse ranks by 24 hour views first, unviewed models keep seeder order', () => {
  const hot = { ...row('a','a',1,0), repo: 'org/hot' };
  const quiet = { ...row('b','b',50,5), repo: 'org/quiet' };
  const items = listing([hot, quiet], {view:'browse', views:{'org/hot':7}}, now).items;
  assert.deepEqual(items.map(x=>x.repo), ['org/hot','org/quiet']);
  assert.equal(items[0].views, 7);
  // With no view data the old seeders order stands.
  const noViews = listing([hot, quiet], {view:'browse'}, now).items;
  assert.deepEqual(noViews.map(x=>x.repo), ['org/quiet','org/hot']);
});

test('source summaries count each site from its own rows', () => {
  const feeds = {
    openface: {
      rows: [
        {site:'openface', seeders:2,observedAt:now-5000},
        {site:'openface',observedAt:now-3000},
        {site:'openface', seeders:0, scrapeFailed:true},
      ],
      fetchedAt: now - 1000, attemptedAt: now, partial: false,
    },
    pirateface: { rows: [{site:'pirateface'}], fetchedAt: now - 2000 },
  };
  const [openface, pirateface] = sourceSummaries(feeds);
  assert.equal(openface.count, 3);
  assert.equal(openface.measured, 2);
  assert.equal(openface.failedScrapes, 1);
  assert.equal(openface.latestObservedAt, now-3000);
  assert.equal(pirateface.latestObservedAt, null);
  assert.equal(openface.attemptedAt, now);
  assert.equal(openface.partial, false);
  assert.equal(pirateface.count, 1);
  assert.equal(pirateface.measured, 0);
  assert.equal(pirateface.failedScrapes, 0);
  assert.equal('rows' in pirateface, false);
  // A feed without a rows array still summarises rather than throwing.
  const [empty] = sourceSummaries({opentrackr: {fetchedAt: now, checked: 4, eligible: 9}});
  assert.deepEqual([empty.count, empty.measured, empty.checked, empty.eligible], [0, 0, 4, 9]);
});

test('licence, quant and size filters match any pack of a model', () => {
  const GiB = 1024 ** 3;
  const rows = [
    row('openface','a',2,1),
    {...row('openface','b',2,1), quant:'Q4_K_M', license:'apache-2.0', sizeBytes: 3*GiB},
    {...row('openface','c',2,1), quant:'Q8_0', license:'mit', sizeBytes: 7*GiB},
  ];
  const run = extra => listing(rows, {view:'browse', ...extra}, now);
  assert.equal(run({license:'apache-2.0'}).total, 1);
  assert.equal(run({license:'unknown'}).total, 1);  // the base pack carries no licence
  assert.equal(run({license:'gpl-3.0'}).total, 0);
  assert.equal(run({quant:'q4'}).total, 1);          // substring, case-insensitive
  assert.equal(run({quant:'fp8'}).total, 0);
  assert.equal(run({minSize:5*GiB}).total, 1);      // only the 7 GiB pack qualifies
  assert.equal(run({maxSize:1*GiB}).total, 0);
  assert.equal(run({minSize:'', maxSize:''}).total, 1); // empty params mean no filter
  // Facets list every licence and quant in the catalogue, and keep doing so while
  // a licence filter is active, so the select never loses its own options.
  const faceted = run({license:'apache-2.0'});
  assert.deepEqual(faceted.licenses, ['apache-2.0','mit']);
  assert.deepEqual(faceted.quants, ['Q4_K_M','Q8_0']);
});

test('every composed magnet carries the site tracker, without duplicating a tracker the source already listed', () => {
  const withOwn = { site:'openface', repo:'org/model', infohash:'f'.repeat(40),
    magnet:'magnet:?xt=urn:btih:'+'f'.repeat(40)+'&tr=udp%3A%2F%2Fswarmfinder.qcai.uk%3A6969%2Fannounce',
    fetchedAt: now, observedAt: now };
  const result = listing([withOwn], {view:'browse'}, now);
  const magnet = result.items[0].magnet;
  const trackers = [...new URLSearchParams(magnet.slice(8)).getAll('tr')];
  assert.equal(trackers.filter(t=>t.includes('swarmfinder.qcai.uk')).length, 1); // udp only, since the 22 Dec 2026 audit
  assert.equal(new Set(trackers).size, trackers.length); // no duplicates
  // The infohash is unchanged: adding trackers never splits the swarm.
  assert.equal(magnet.includes('xt=urn:btih:'+'f'.repeat(40)), true);
});

test('same-snapshot totals add independent site and tracker reports before pagination', () => {
  const rows = [row('openface','a',220,4),row('pirateface','b',100,3),row('nostrface','c',29,2)];
  const [browse] = list(rows,'browse');
  const [model] = listing(rows,{model:'ORG/MODEL'},now).items;
  assert.equal(browse.seeders,220);
  assert.equal(browse.reportedSeeds,349);
  assert.equal(model.reportedSeeds,browse.reportedSeeds);
  assert.equal(model.reportedLeechers,9);
  const extra = {...row('opentrackr','c',17,0),repo:undefined};
  assert.equal(list([...rows,extra],'browse')[0].reportedSeeds,366);
  const [scope] = listing([...rows,extra],{model:'org/model',q:'c'.repeat(40)},now).items;
  assert.equal(scope.matchingPacks,true);
  assert.equal(scope.reportedSeeds,46);
});

test('reports deduplicate per site or proven tracker, retaining independent equal counts', () => {
  const tracker = {...row('opentrackr','a',17,19,1000),repo:undefined};
  const relay = {...row('drforbin','a',15,14,2000),seedersSource:'opentrackr'};
  const sites = [
    row('pirateface','a',162,22), row('pirateface','a',999,1,1500),
    {...row('nostrface','a',17,27),trackerReports:[{tracker:'udp://tracker.opentrackr.org:1337',seeders:900}]},
    tracker,relay,
  ];
  const [item] = list(sites,'browse');
  assert.equal(item.reportedSeeds,196);
  assert.equal(item.reportedLeechers,68);
  assert.deepEqual(item.packs[0].contributions.map(r=>r.source),['pirateface','nostrface','opentrackr']);
});

test('a day-old report steps back to last known when a fresher check exists', () => {
  const tracker = {...row('opentrackr','a',209,20),repo:undefined};
  const staleNf = row('nostrface','a',258,83,3*86400000);
  const [item] = list([tracker,staleNf],'browse');
  assert.equal(item.reportedSeeds,209);
  assert.equal(item.reportedLeechers,20);
  assert.equal(item.hasStaleReports,false);           // no "Includes data 3 d old"
  assert.equal(item.oldestReportAt,tracker.observedAt);
  assert.equal(item.packs[0].lastKnown.length,1);
  assert.equal(item.packs[0].lastKnown[0].source,'nostrface');
  assert.equal(item.packs[0].lastKnown[0].seeders,258);
  assert.equal(item.partialCounts,true);             // NostrFace is not currently reporting
  assert.deepEqual(item.packs[0].contributions.map(r=>r.source),['opentrackr']);
});

test('a day-old report stays counted when it is the only check', () => {
  const stale = row('nostrface','a',258,83,3*86400000);
  const [item] = list([stale],'browse');
  assert.equal(item.reportedSeeds,258);
  assert.equal(item.allReportsStale,true);
  assert.equal(item.packs[0].lastKnown,undefined);
});

test('stale, partial and unknown stay distinct; a confirmed zero replaces an old positive', async () => {
  const previous = row('openface','a',40,7,3*3600000);
  const current = {...row('openface','a',null,null),observedAt:null};
  const unavailable = {...row('nostrface','a',null,null),observedAt:null};
  const retained = await collect({rows:[previous]},async()=>[current],()=>now);
  const [item] = list([...retained.rows,unavailable],'browse');
  assert.equal(item.reportedSeeds,40);
  assert.equal(item.oldestReportAt,previous.observedAt);
  assert.equal(item.allReportsStale,true);
  assert.equal(item.partialCounts,true);
  assert.equal(item.current,null);
  const zero = row('openface','a',0,0);
  assert.equal(list([previous,zero,unavailable],'browse')[0].reportedSeeds,0);
  assert.equal(list([current],'browse')[0].reportedSeeds,null);
  const [unknownAge]=list([{...previous,observedAt:null}],'browse');
  assert.equal(unknownAge.reportedSeeds,40);
  assert.equal(unknownAge.unknownReportAge,true);
  assert.equal(unknownAge.oldestReportAt,null);
  const replacement = await collect({rows:[previous]},async()=>[row('openface','b',null,null)],()=>now);
  assert.equal(replacement.rows[0].savedCounts,undefined);
});

// Issue #1, 23 December 2026: the refresh read the OpenFace snapshot through the
// 8 MiB page default instead of the snapshot budget, so every cycle threw while the
// feed still held all of its rows. The fetch has to be allowed the snapshot limit,
// and a failure has to say why instead of only "failed".
test('the openface refresh reads the snapshot under the snapshot budget', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../lib/sources.mjs', import.meta.url), 'utf8');
  // The refresh path must not inherit the small default: a bare getText(url, timeout)
  // on a snapshot is the exact call that failed.
  const snapshotReads = [...source.matchAll(/getText\(\s*OF_SNAPSHOT[^)]*\)/g)].map(m => m[0]);
  assert.ok(snapshotReads.length > 0, 'the OpenFace snapshot is still read somewhere');
  for (const call of snapshotReads) {
    assert.match(call, /TEXT_LIMIT_SNAPSHOT/,
      `every snapshot read names the snapshot budget, got: ${call}`);
  }
});

test('a failed fetch records why, and a later success clears it', async () => {
  const failed = await collect({rows:[1,2,3],fetchedAt:42},
    () => { throw Error('upstream body too large'); }, () => 51);
  assert.equal(failed.failed, true);
  assert.equal(failed.failureReason, 'upstream body too large');
  assert.deepEqual(failed.rows, [1,2,3]);
  // The reason is bookkeeping, not content: a recovery must not carry it forward.
  const recovered = await collect(failed, async () => [1,2,3,4], () => 60);
  assert.equal(recovered.failed, undefined);
  assert.equal(recovered.failureReason, undefined);
  assert.equal(recovered.rows.length, 4);
});

test('hybrid aliases count once while twins, bundles and unrelated repos stay distinct', () => {
  const hybrid = {...row('openface','a',3,2),infohashV2:'b'.repeat(64),quantBundle:4};
  const alias = {...row('nostrface','b',4,1),infohash:null,infohashV2:'1220'+'b'.repeat(64),magnet:null};
  const twin = {...row('pirateface','d',5,0),spec:'v1.1'};
  const unrelated = {...row('pirateface','e',70,0),repo:'other/model-GGUF'};
  const unidentified = {...row('pirateface','f',999,0),infohash:null,magnet:null};
  const stub = {...row('openface','c',999,0),sizeBytes:23083};
  const [item] = listing([hybrid,alias,twin,unrelated,unidentified,stub],{model:'org/model'},now).items;
  assert.equal(item.reportedSeeds,12);
  assert.equal(item.packs.find(p=>p.hash===hybrid.infohash).reportedSeeds,7);
  assert.equal(item.packs.find(p=>p.hash===hybrid.infohash).quantBundle,4);
  assert.equal(item.packs.length,4);
});

test('reported seed and minimum size sorting run across the 50-model boundary', () => {
  const rows = Array.from({length:53},(_,i) => ({
    ...row('openface','a',i===51?null:i,0),repo:'org/model-'+i,
    infohash:i.toString(16).padStart(40,'0'),magnet:null,sizeBytes:(i+1)*1048576,
  }));
  rows[51].sizeBytes=null;
  const opts = {page:2,dir:'asc'};
  assert.deepEqual(listing(rows,{...opts,sort:'reportedSeeds'},now).items.map(m=>m.reportedSeeds),[50,52,null]);
  assert.deepEqual(listing(rows,{...opts,sort:'minSizeBytes'},now).items.map(m=>m.minSizeBytes),[51*1048576,53*1048576,null]);
  const [item] = listing(rows,{model:'org/model-52'},now).items;
  assert.equal(item.repo,'org/model-52');
});

test('same pack must satisfy combined owner, format, shared hash, quant and minSeeders filters', () => {
  const hashA = 'a'.repeat(40);
  const hashB = 'b'.repeat(40);
  const hashC = 'c'.repeat(40);
  const rows = [
    // Model 1: pack A is GGUF Q4_K_M with 1 seed; pack B is safetensors with 10 seeds.
    { ...row('openface', 'a', 1, 0), repo: 'Qwen/Qwen3-8B', infohash: hashA, quant: 'Q4_K_M', format: 'gguf', license: 'apache-2.0' },
    { ...row('openface', 'b', 10, 0), repo: 'Qwen/Qwen3-8B', infohash: hashB, quant: 'BF16', format: 'safetensors', license: 'apache-2.0' },
    // Model 2: different owner, GGUF with unknown seeders (null) and stale seeders.
    { ...row('openface', 'c', null, 0), repo: 'Other/Model-GGUF', infohash: hashC, quant: 'Q4_K_M', format: 'gguf' },
    { ...row('openface', 'd', 20, 0, 7200000), repo: 'Qwen/Qwen3-Stale', infohash: 'd'.repeat(40), quant: 'Q4_K_M', format: 'gguf' },
  ];

  // Combined format=gguf + minSeeders=5 must NOT match Qwen/Qwen3-8B (pack A has gguf but 1 seed; pack B has 10 seeds but safetensors).
  assert.equal(list(rows, 'browse', { owner: 'Qwen', format: 'gguf', minSeeders: 5 }).length, 0);

  // format=safetensors + minSeeders=5 matches ONLY pack B of Qwen/Qwen3-8B.
  const matched = list(rows, 'browse', { owner: 'qwen', format: 'safetensors', minSeeders: 5 });
  assert.equal(matched.length, 1);
  assert.equal(matched[0].repo, 'Qwen/Qwen3-8B');
  assert.equal(matched[0].packs.length, 1);
  assert.equal(matched[0].packs[0].hash, hashB);

  // Shared hash filter isolates the exact pack.
  const byHash = list(rows, 'browse', { hash: hashA.toUpperCase() });
  assert.equal(byHash.length, 1);
  assert.equal(byHash[0].packs.length, 1);
  assert.equal(byHash[0].packs[0].hash, hashA);

  // Unknown and stale counts are strictly distinct from zero: minSeeders=0 excludes null and stale.
  const withZero = list(rows, 'browse', { minSeeders: 0 });
  assert.deepEqual(withZero.map(x => x.repo), ['Qwen/Qwen3-8B']);
});
