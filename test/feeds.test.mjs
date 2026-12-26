import test from 'node:test';
import assert from 'node:assert/strict';
import { atomFeed, jsonFeed, updateFeedState } from '../lib/atom.mjs';
import { readFileSync } from 'node:fs';
import { feedSnapshot, readPublishedFeeds, publishFeeds } from '../lib/feed-snapshot.mjs';

const now = Date.UTC(2026, 11, 22, 4);

test('feed preserves entry identity across ranking changes and replaces it on return', () => {
  const a={key:'a',repo:'owner/a'}, b={key:'b',repo:'owner/b'};
  const first=updateFeedState(null,[a,b],1000);
  const sorted=updateFeedState(first,[b,a],2000);
  assert.deepEqual(sorted.entries.a,first.entries.a);
  assert.deepEqual(sorted.entries.b,first.entries.b);
  const gone=updateFeedState(sorted,[b],3000);
  const back=updateFeedState(gone,[a,b],4000);
  assert.equal(back.entries.a.entered,4000);
  assert.equal(back.entries.b.entered,1000);
});

const row=(repo,hash,seeders,leechers)=>({repo,site:'openface',infohash:hash.repeat(40),seeders,leechers,
  observedAt:now,magnet:`magnet:?xt=urn:btih:${hash.repeat(40)}`});
const feeds=()=>({openface:{rows:[row('org/active','a',3,2),row('org/risk','b',0,1)],fetchedAt:now},
  hfmeta:{rows:[],fetchedAt:now}, pings:{rows:[{name:'openface',ok:true}]},
  worthsaving:{rows:[{section:'historic',repo:'org/choice',order:1}],fetchedAt:now}});

test('snapshot uses the catalogue ranking, skips non-source feeds, and retains state', () => {
  const first=feedSnapshot(feeds(),{},now);
  assert.match(first.xml.popular,/org\/active/);
  assert.match(first.xml['at-risk'],/org\/risk/);
  assert.match(first.xml['worth-saving'],/org\/choice/);
  // The enrichment and ping feeds are not source sites: no model rows of theirs exist.
  assert.ok(!first.xml.popular.includes('hfmeta'));
  // The self link points at the site's own feed URL.
  assert.match(first.xml.popular,/rel="self" href="https:\/\/swarm\.qcai\.uk\/feeds\/popular\.atom"/);
  const again=feedSnapshot(feeds(),first.state,now+1000);
  assert.equal(again.state.popular.entries['org/active'].entered,now);
  assert.throws(()=>feedSnapshot({worthsaving:{rows:[]}}, {}, now),/Incomplete snapshot|Empty snapshot/);
  assert.throws(()=>feedSnapshot(feeds(),first.state,now+3600000),/too old/);
});

test('feed escapes names and URLs and never adds more than 50 entries', () => {
  const items=Array.from({length:60},(_,i)=>({key:String(i),repo:'x/a&b',title:'<title>'}));
  const state=updateFeedState(null,items,1000);
  const xml=atomFeed({view:'popular',title:'Popular & active',items,state,updated:2000});
  assert.match(xml,/Popular &amp; active/);
  assert.match(xml,/&lt;title&gt;/);
  assert.equal((xml.match(/<entry>/g)||[]).length,50);
  assert.throws(()=>atomFeed({view:'browse',items,state,updated:2000}));
});

test('published feeds round-trip through a cache item and no-op without a cache', async () => {
  const map=new Map();
  const cache={get:async k=>map.get(k)??null,set:async(k,v)=>map.set(k,v)};
  const result=feedSnapshot(feeds(),{},now);
  assert.equal(await publishFeeds(cache,{state:result.state,xml:result.xml,updated:now}),true);
  const back=await readPublishedFeeds(cache);
  assert.equal(back.updated,now);
  assert.match(back.xml.popular,/org\/active/);
  assert.equal(await publishFeeds(null,{}),false);
  assert.equal(await readPublishedFeeds(null),null);
});

test('the JSON feed mirrors the Atom entries with model page URLs', () => {
  const items=[{key:'org/active',repo:'org/active',magnet:'magnet:?xt=urn:btih:'+'a'.repeat(40)},
    {key:'org/quiet',repo:'org/quiet'}];
  const state=updateFeedState(null,items,now);
  const json=jsonFeed({view:'popular',title:'Popular models',items,state,updated:now});
  assert.equal(json.view,'popular');
  assert.equal(json.self,'https://swarm.qcai.uk/feeds/popular.json');
  assert.equal(json.alternate,'https://swarm.qcai.uk/feeds/popular.atom');
  assert.equal(json.entries.length,2);
  assert.equal(json.entries[0].repo,'org/active');
  assert.equal(json.entries[0].url,'https://swarm.qcai.uk/model/org%2Factive');
  assert.match(json.entries[0].magnet,/^magnet:\?xt=urn:btih:/);
  assert.equal(json.entries[1].magnet,undefined);
  assert.throws(()=>jsonFeed({view:'browse',items,state,updated:now}));
});

test('feedSnapshot publishes JSON beside the Atom and Atom advertises it', () => {
  const result=feedSnapshot(feeds(),{},now);
  assert.ok(result.json.popular);
  assert.equal(result.json.popular.view,'popular');
  assert.match(result.xml.popular,/rel="alternate" type="application\/json" href="https:\/\/swarm.qcai.uk\/feeds\/popular\.json"/);
  // The same entries, the same order.
  assert.equal(result.json['at-risk'].entries[0].repo,'org/risk');
  assert.equal(result.json['worth-saving'].entries[0].repo,'org/choice');
});

test('all three Atom feeds preserve entry IDs and timestamps across updates without duplicates', () => {
  const t1 = Date.UTC(2026, 11, 26, 1, 0, 0);
  const t2 = Date.UTC(2026, 11, 26, 2, 0, 0);
  for (const view of ['popular', 'at-risk', 'worth-saving']) {
    const firstItems = [
      { key: 'org/alpha', repo: 'org/alpha', title: 'org/alpha', summary: 'Run 1' },
      { key: 'org/beta', repo: 'org/beta', title: 'org/beta', summary: 'Run 1' },
    ];
    const state1 = updateFeedState(null, firstItems, t1);
    const xml1 = atomFeed({ view, title: view, items: firstItems, state: state1, updated: t1 });

    const secondItems = [
      { key: 'org/beta', repo: 'org/beta', title: 'org/beta', summary: 'Run 2 updated count' },
      { key: 'org/gamma', repo: 'org/gamma', title: 'org/gamma', summary: 'New entry' },
      { key: 'org/alpha', repo: 'org/alpha', title: 'org/alpha', summary: 'Run 2 updated count' },
    ];
    const state2 = updateFeedState(state1, secondItems, t2);
    const xml2 = atomFeed({ view, title: view, items: secondItems, state: state2, updated: t2 });

    const ids1 = [...xml1.matchAll(/<entry><id>([^<]+)<\/id>/g)].map(m => m[1]);
    const ids2 = [...xml2.matchAll(/<entry><id>([^<]+)<\/id>/g)].map(m => m[1]);
    assert.equal(new Set(ids2).size, 3);
    for (const id of ids1) {
      assert.ok(ids2.includes(id), `${view} preserved entry id ${id}`);
    }
    assert.equal(state2.entries['org/alpha'].entered, t1);
    assert.equal(state2.entries['org/beta'].entered, t1);
    assert.equal(state2.entries['org/gamma'].entered, t2);
  }
});

// Feed-reader compatibility: every Atom variant must be well-formed XML and
// satisfy the RFC 4287 requirements a reader relies on.
import { spawnSync } from 'node:child_process';

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function xmllintAvailable() {
  return spawnSync('xmllint', ['--version'], { encoding: 'utf8' }).error == null;
}

function assertWellFormed(xml, label) {
  if (!xmllintAvailable()) return;
  const result = spawnSync('xmllint', ['--noout', '-'], { input: xml, encoding: 'utf8' });
  assert.equal(result.status, 0, `${label} is well-formed XML: ${result.stderr}`);
}

const feedSpecial = [
  { key: 'org/a&b', repo: 'org/a&b', title: 'Tom & Jerry <b> "quoted" \'apos\'',
    summary: 'Fish & chips <tag> "q" \'s\'',
    magnet: 'magnet:?xt=urn:btih:' + 'a'.repeat(40) + '&dn=x&tr=udp://t' },
  { key: 'org/ünïcode 日本', repo: 'org/ünïcode 日本', title: 'ünïcode 日本 😀' },
  { key: 'org/ctrl', repo: 'org/ctrl', title: 'bad\u0001char\u0000' },
];

for (const view of ['popular', 'at-risk', 'worth-saving']) {
  test(`${view} Atom feed is well-formed and meets RFC 4287 for special characters and an empty list`, () => {
    const state = updateFeedState(null, feedSpecial, now);
    const xml = atomFeed({ view, title: 'Title & <x>', items: feedSpecial, state, updated: now });
    assertWellFormed(xml, view);
    assert.match(xml, /^<\?xml version="1\.0" encoding="utf-8"\?>\n<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
    assert.match(xml, /<author><name>Swarm Finder<\/name><\/author>/);
    assert.match(xml, new RegExp(`<link rel="self" href="https://swarm\\.qcai\\.uk/feeds/${view}\\.atom"/>`));
    assert.match(xml, new RegExp(`<link href="https://swarm\\.qcai\\.uk/${view}"/>`));
    assert.match(xml, /Title &amp; &lt;x&gt;/);
    assert.match(xml, /Tom &amp; Jerry &lt;b&gt; &quot;quoted&quot; &apos;apos&apos;/);
    assert.match(xml, /Fish &amp; chips &lt;tag&gt; &quot;q&quot; &apos;s&apos;/);
    assert.match(xml, /href="magnet:\?xt=urn:btih:a{40}&amp;dn=x&amp;tr=udp:\/\/t"/);
    assert.match(xml, /<title>ünïcode 日本 😀<\/title>/);
    assert.match(xml, /<title>badchar<\/title>/);
    assert.doesNotMatch(xml, /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
    const ids = [...xml.matchAll(/<entry><id>([^<]+)<\/id>/g)].map(m => m[1]);
    assert.equal(ids.length, 3);
    assert.equal(new Set(ids).size, ids.length, 'entry ids are unique');
    for (const stamp of [...xml.matchAll(/<(?:updated|published)>([^<]+)</g)].map(m => m[1])) {
      assert.match(stamp, RFC3339);
    }
    // Every entry has the required id, title and updated elements.
    for (const entry of xml.split('<entry>').slice(1)) {
      assert.match(entry, /^<id>[^<]+<\/id><title>[^<]*<\/title>/);
      assert.match(entry, /<updated>[^<]+<\/updated>/);
    }

    const empty = atomFeed({ view, title: view, items: [], state: updateFeedState(null, [], now), updated: now });
    assertWellFormed(empty, view + ' empty');
    assert.doesNotMatch(empty, /<entry>/);
    assert.match(empty, /<author><name>Swarm Finder<\/name><\/author>/);
    assert.match(empty, /<updated>[^<]+<\/updated>/);
  });
}

test('published snapshot feeds, including retained Worth saving picks, stay valid Atom', () => {
  const retained = feeds();
  retained.worthsaving = { ...retained.worthsaving, retained: true, failed: true };
  const snap = feedSnapshot(retained, {}, now);
  for (const view of ['popular', 'at-risk', 'worth-saving']) {
    assertWellFormed(snap.xml[view], view);
    assert.match(snap.xml[view], /<author><name>Swarm Finder<\/name><\/author>/);
    assert.match(snap.xml[view], /<entry>/);
  }
  assert.match(snap.xml['worth-saving'], /org\/choice/);
});

test('the feed endpoint serves Atom with its media type, ETag and conditional 304', async () => {
  const source = readFileSync(new URL('../endpoints/feed.js', import.meta.url), 'utf8');
  assert.match(source, /application\/atom\+xml; charset=utf-8/);
  assert.match(source, /sendCached\(req, res,/);
  const { computeEtag, matchesIfNoneMatch } = await import('../lib/hot-cache.mjs');
  const xml = atomFeed({ view: 'popular', title: 'Popular models', items: feedSpecial,
    state: updateFeedState(null, feedSpecial, now), updated: now });
  const tag = computeEtag(xml);
  assert.match(tag, /^"[^"]+"$/);
  assert.equal(matchesIfNoneMatch(tag, tag), true);
  assert.equal(matchesIfNoneMatch('"other"', tag), false);
});
