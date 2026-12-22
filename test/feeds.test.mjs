import test from 'node:test';
import assert from 'node:assert/strict';
import { atomFeed, jsonFeed, updateFeedState } from '../lib/atom.mjs';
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
