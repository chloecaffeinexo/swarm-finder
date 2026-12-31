import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {buildEdition,buildRecoveryPackage} from '../../lib/edition.mjs';
import {listing} from '../../lib/catalog.mjs';
import {BOOKKEEPING_FEEDS} from '../../lib/collection-ledger.mjs';

const snapshot=[process.env.SF_SNAPSHOT_PATH,'data/cloudflare-trial.json.gz'].find(p=>p&&existsSync(p));
const feeds=JSON.parse(gunzipSync(readFileSync(snapshot)).toString('utf8'));
const now=Math.max(...Object.values(feeds).map(f=>f.fetchedAt||0))+60000;
const root=mkdtempSync(join(tmpdir(),'sf-browser-search-'));
const edition=join(root,'edition');
const {manifest}=buildEdition({feeds,outDir:edition,editionId:'browser-test',now,generateModelHtmlPages:false});
const read=rel=>readFileSync(join(edition,rel));

test('Generated catalogue pages include browser search; Sources remains unchanged in purpose',()=>{
  for(const page of ['index.html','popular/index.html','at-risk/index.html']){
    const html=read(page).toString();
    assert.ok(html.includes('/'+manifest.browserSearch.clientPath),page);
    assert.ok(html.includes('/'+manifest.browserSearch.runtimePath),page);
    assert.ok(html.includes('id="sf-search-form"'),page);
  }
  assert.ok(!read('sources/index.html').toString().includes('id="sf-search-form"'));
  const recovery=buildRecoveryPackage(edition,join(root,'recovery'));
  for(const rel of Object.values(manifest.browserSearch))assert.ok(existsSync(join(recovery.recoveryDir,rel)));
});

test('Generated search worker preserves catalogue ranking and downloads only saved data',async()=>{
  const requests=[];
  let handler={};
  const self={
    location:new URL('https://mirror.example/assets/search.js'),
    crypto:webcrypto,
    postMessage(message){handler.resolve(message);},
  };
  handler={};
  let receive;
  Object.defineProperty(self,'onmessage',{set(fn){receive=fn;},get(){return receive;}});
  const context=vm.createContext({
    self,URL,TextDecoder,Uint8Array,Array,Set,Map,JSON,
    fetch:async url=>{
      requests.push(String(url));
      return new Response(read(new URL(url).pathname.slice(1)));
    },
  });
  vm.runInContext(read(manifest.browserSearch.runtimePath).toString(),context);
  let id=0;
  const run=(query,extra={})=>new Promise(resolve=>{
    handler.resolve=resolve;
    receive({data:{id:++id,url:'/'+manifest.searchIndexPath,editionId:manifest.editionId,
      sha256:manifest.digests[manifest.searchIndexPath],query,...extra}});
  });
  const rows=Object.entries(feeds).filter(([k])=>!BOOKKEEPING_FEEDS.has(k)).flatMap(([,f])=>f.rows||[]);
  const cases=[
    {view:'browse',q:'qwen 3'},
    {view:'browse',q:'llama',format:'gguf'},
    {view:'popular',page:2},
    {view:'at-risk',availability:'low'},
    {view:'browse',sort:'minSizeBytes',dir:'asc'},
    {view:'browse',sort:'trackerCount',dir:'desc'},
  ];
  for(const query of cases){
    const actual=await run(query);
    assert.equal(actual.ok,true,actual.error);
    const expected=listing(rows,query,now);
    assert.equal(actual.result.total,expected.total,JSON.stringify(query));
    assert.deepEqual(Array.from(actual.result.items,x=>x.repo),expected.items.map(x=>x.repo),JSON.stringify(query));
  }
  assert.equal(requests.length,1);
  assert.ok(requests.every(u=>u.includes('/data/search-index.')));
  const wrong=await run({view:'browse'},{editionId:'different'});
  assert.equal(wrong.ok,false);
  const corrupt=await run({view:'browse'},{sha256:'0'.repeat(64)});
  assert.equal(corrupt.ok,false);
});
