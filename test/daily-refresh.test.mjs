import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogueView } from '../lib/catalogue-view.mjs';
import { keepUncheckedRows, refreshKnownPirateRows } from '../lib/adapters/pirateface.mjs';
import { classifyCatalogueState } from '../lib/dump-status.mjs';
import { feedIsCurrent } from '../endpoints/feed.js';
import { sourceStatus } from '../lib/catalog.mjs';
import { readFileSync } from 'node:fs';

test('daily refresh keeps unchecked Pirate Face entries with their original observation time', () => {
  const rows = [{repo:'org/old',fetchedAt:1}, {repo:'org/checked',fetchedAt:1}];
  assert.deepEqual(keepUncheckedRows(rows,new Set(['org/checked'])),[rows[0]]);
});

test('bulk checks refresh only matching, accessible Pirate Face hashes', async () => {
  const rows=[{repo:'org/a',infohash:'a'.repeat(40),seeders:5,leechers:2,fetchedAt:1},
    {repo:'org/b',infohash:'b'.repeat(40),seeders:3,leechers:2,fetchedAt:1},
    {repo:'org/c',infohash:'c'.repeat(40),seeders:4,leechers:2,fetchedAt:1}];
  const out=await refreshKnownPirateRows(rows,async()=>({torrents:{
    'org/a':{infohash:'a'.repeat(40),seeders:0,leechers:1},
    'org/b':{infohash:'d'.repeat(40),seeders:9,leechers:1},
    'org/c':{infohash:'c'.repeat(40),accessDisabled:true,seeders:8,leechers:0},
  }}),()=>1000);
  assert.deepEqual([out[0].seeders,out[0].leechers,out[0].fetchedAt],[0,1,1000]);
  assert.deepEqual(out.slice(1),rows.slice(1));
  assert.deepEqual(await refreshKnownPirateRows(rows,async()=>{throw Error('offline')}),rows);
});

test('at-risk results remain visible as historical when the daily snapshot ages', () => {
  const fetchedAt = Date.UTC(2026,11,28);
  const rows = [{site:'openface',repo:'org/model',infohash:'a'.repeat(40),seeders:0,leechers:1,
    fetchedAt,observedAt:fetchedAt,magnet:'magnet:?xt=urn:btih:'+'a'.repeat(40)}];
  const result = catalogueView(rows,{view:'at-risk'},fetchedAt+23*3600000,fetchedAt);
  assert.equal(result.total,1);
  assert.equal(result.savedRanking,true);
  assert.equal(result.items[0].stale,true);
});

test('a normal daily catalogue age is not classified as delayed', () => {
  const now=Date.UTC(2026,11,28);
  assert.equal(classifyCatalogueState({fetchedAt:now-23*3600000},now),'current');
  assert.equal(classifyCatalogueState({fetchedAt:now-27*3600000},now),'delayed');
});

test('feeds and source checks remain available during a normal daily cycle', () => {
  const now=Date.UTC(2026,11,28), checked=now-23*3600000;
  assert.equal(feedIsCurrent(checked,now),true);
  assert.equal(feedIsCurrent(now-26*3600000,now),false);
  assert.equal(feedIsCurrent(now+1,now),false);
  const source={site:'openface',fetchedAt:checked,latestObservedAt:checked,count:1};
  assert.equal(sourceStatus(source,{at:checked,ok:true},now).state,'healthy');
  assert.equal(sourceStatus(source,{at:now-27*3600000,ok:true},now).state,'unchecked');
});

test('the production build schedules one refresh a day', () => {
  const build=readFileSync(new URL('../tools/build.mjs',import.meta.url),'utf8');
  assert.match(build,/schedule:'0 0 \* \* \*'/);
});
