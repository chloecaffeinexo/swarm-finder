import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {gzipSync} from 'node:zlib';
import {sitemapXml} from '../lib/sitemap.mjs';
import handler from '../endpoints/sitemap.js';

test('sitemapXml lists one URL per model, encoded, plus the three feeds',()=>{
  const xml=sitemapXml(['Qwen/Qwen4-35B-A3B','qwen/qwen4-35b-a3b','org/model','org/model','',
    null,'Meta&Llama <big>']);
  assert.match(xml,/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  // Case-insensitive dedupe: the same repo from two sources appears once.
  assert.equal(xml.match(/<loc>/g).length,6); // 3 models + 3 feeds
  assert.ok(xml.includes('https://swarm.qcai.uk/model/Qwen%2FQwen4-35B-A3B'));
  assert.ok(xml.includes('https://swarm.qcai.uk/model/org%2Fmodel'));
  assert.ok(xml.includes('https://swarm.qcai.uk/model/Meta%26Llama%20%3Cbig%3E'));
  for (const feed of ['popular','at-risk','worth-saving'])
    assert.ok(xml.includes(`https://swarm.qcai.uk/feeds/${feed}.atom`),feed);
});

test('the sitemap handler rejects non-GET methods',async()=>{
  const mock={statusCode:0,setHeader:()=>{},end:()=>{}};
  await handler({method:'POST'},mock);
  assert.equal(mock.statusCode,405);
});

test('the sitemap handler answers 503 when no snapshot is available',async()=>{
  process.env.SWARM_SNAPSHOT='/tmp/sf-sitemap-missing.json.gz';
  const mock={statusCode:0,setHeader:()=>{},end:(b)=>{mock.body=b;}};
  await handler({method:'GET'},mock);
  assert.equal(mock.statusCode,503);
});

test('the sitemap handler serves every model from the snapshot',async()=>{
  const {writeFileSync}=await import('node:fs');
  const observed=Date.now()-60000;
  const row=repo=>({site:'nostrface',repo,infohash:'a'.repeat(40),seeders:1,
    observedAt:observed,fetchedAt:observed});
  writeFileSync('/tmp/sf-sitemap-snapshot.json.gz',gzipSync(JSON.stringify(
    {nostrface:{fetchedAt:observed,rows:[row('Qwen/Qwen4-35B-A3B'),row('org/model')]}})));
  process.env.SWARM_SNAPSHOT='/tmp/sf-sitemap-snapshot.json.gz';
  const mock={statusCode:0,headers:{},setHeader:(k,v)=>{mock.headers[k.toLowerCase()]=v;},end:(b)=>{mock.body=b;}};
  await handler({method:'GET'},mock);
  assert.equal(mock.statusCode,200);
  assert.match(mock.headers['content-type'],/^application\/xml/);
  assert.ok(mock.body.includes('https://swarm.qcai.uk/model/Qwen%2FQwen4-35B-A3B'));
  assert.ok(mock.body.includes('https://swarm.qcai.uk/model/org%2Fmodel'));
  assert.ok(mock.body.includes('https://swarm.qcai.uk/feeds/popular.atom'));
  // The bookkeeping feeds never contribute URLs.
  assert.ok(!mock.body.includes('hfmeta'));
  await handler({method:'HEAD'},mock);
  assert.equal(mock.statusCode,200);
  assert.equal(mock.body,undefined);
});
