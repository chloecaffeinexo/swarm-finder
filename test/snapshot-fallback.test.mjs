import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

// Import the same browser module against the source modules without running a build.
const browserSource=readFileSync(new URL('../public/catalogue-backup.mjs',import.meta.url),'utf8')
  .replace("'./catalogue-view.mjs'",JSON.stringify(new URL('../lib/catalogue-view.mjs',import.meta.url).href))
  .replace("'./catalog.mjs'",JSON.stringify(new URL('../lib/catalog.mjs',import.meta.url).href))
  .replace("'./suggestions.mjs'",JSON.stringify(new URL('../lib/suggestions.mjs',import.meta.url).href));
const moduleUrl='data:text/javascript;base64,'+Buffer.from(browserSource).toString('base64');
function fixture(now) {
  return {openface:{fetchedAt:now,rows:[{site:'openface',repo:'org/model',infohash:'a'.repeat(40),seeders:3,leechers:1,fetchedAt:now,observedAt:now,sizeBytes:2000000}]},
    worthsaving:{fetchedAt:now,rows:[{repo:'org/model',section:'historic',order:1,downloads:123}]}};
}

test('cold browser uses the live saved snapshot and labels unavailable data',async t=>{
  const now=Date.now(),calls=[];
  t.mock.method(globalThis,'fetch',async url=>{calls.push(url);return new Response(gzipSync(JSON.stringify(fixture(now))))});
  const {savedCatalogue}=await import(moduleUrl+'#current');
  const browse=await savedCatalogue(new URLSearchParams({view:'browse',q:'org/model'}));
  assert.equal(browse.items[0].repo,'org/model');assert.equal(browse.items[0].downloads,123);
  assert.equal(browse.items[0].votes,undefined);assert.equal(browse.snapshotFallback,true);
  assert.equal(browse.lastFetch,now);assert.deepEqual(calls,['/api/catalog?view=snapshot']);
  const worth=await savedCatalogue(new URLSearchParams({view:'worth-saving'}));
  assert.equal(worth.sections.historic[0].votes,undefined);
});

test('packaged snapshot is used if the current snapshot endpoint fails',async t=>{
  const now=Date.now(),calls=[];
  t.mock.method(globalThis,'fetch',async url=>{calls.push(url);return url.includes('view=snapshot')?new Response('',{status:503}):new Response(gzipSync(JSON.stringify(fixture(now))))});
  const {savedCatalogue}=await import(moduleUrl+'#packaged');
  const result=await savedCatalogue(new URLSearchParams({view:'browse'}));
  assert.equal(result.items[0].repo,'org/model');assert.equal(result.mirror,true);
  assert.equal(result.fallbackSortChanged,true);
  assert.deepEqual(calls,['/api/catalog?view=snapshot','/catalogue-backup.json.gz']);
});

test('saved exports include all matching pages',async t=>{
  const feeds=fixture(Date.now());
  feeds.openface.rows=Array.from({length:65},(_,i)=>({...feeds.openface.rows[0],
    repo:'org/model'+i,infohash:i.toString(16).padStart(40,'0')}));
  t.mock.method(globalThis,'fetch',async()=>new Response(gzipSync(JSON.stringify(feeds))));
  const {savedCatalogue}=await import(moduleUrl+'#export');
  const result=await savedCatalogue(new URLSearchParams({view:'browse',q:'org',export:'1'}));
  assert.equal(result.items.length,65);
});
