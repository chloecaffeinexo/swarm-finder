import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import {webcrypto, createHash} from 'node:crypto';
import vm from 'node:vm';
import {buildEdition, buildRecoveryPackage} from '../../lib/edition.mjs';
import {evaluateAlerts} from '../../public/alerts.mjs';

const snapshot=[process.env.SF_SNAPSHOT_PATH,'data/cloudflare-trial.json.gz'].find(p=>p&&existsSync(p));
const original=JSON.parse(gunzipSync(readFileSync(snapshot)));
const DAY=86400000;
const now=Date.parse('2026-12-31T03:00:00Z');
const day=n=>new Date(now-n*DAY).toISOString().slice(0,10);
const root=mkdtempSync(join(tmpdir(),'sf-watch-alerts-'));
const base=original.pirateface.rows.find(r=>r.repo&&!r.gated);
const gatedBase=original.pirateface.rows.find(r=>r.repo&&r.gated);

function row(name,i,extra={}) {
  return {...structuredClone(base),repo:'AlertTest/'+name,title:'AlertTest/'+name,
    infohash:createHash('sha1').update(name).digest('hex'),
    magnet:'magnet:?xt=urn:btih:'+createHash('sha1').update(name).digest('hex'),
    seeders:2,fetchedAt:now,observedAt:now,...extra};
}
const rows=[
  row('Falling',0),
  row('Quiet',1,{fetchedAt:now-2*DAY,observedAt:now-2*DAY}),
  row('Unknown',2,{seeders:null}),
  row('Gap',3),
  row('Rising',4),
];
if(gatedBase) rows.push({...structuredClone(gatedBase),fetchedAt:now,observedAt:now});
const history=values=>values.map((seeders,i)=>({day:day(2-i),seeders}));
const previousHistory={entries:{
  'AlertTest/Falling':history([8,5]).slice(0,2),
  'AlertTest/Quiet':history([2,2]).slice(0,2),
  'AlertTest/Unknown':history([8,5]).slice(0,2),
  'AlertTest/Gap':history([8,null]).slice(0,2),
  'AlertTest/Rising':history([0,1]).slice(0,2),
}};
function build(id,feeds={pirateface:{fetchedAt:now,rows}},prev=previousHistory,at=now) {
  const dir=join(root,id);
  const {manifest}=buildEdition({feeds,outDir:dir,editionId:id,now:at,previousHistory:prev});
  return {dir,manifest};
}
const first=build('alerts-first');
const read=(ed,path)=>JSON.parse(readFileSync(join(ed.dir,path),'utf8'));
function models(ed) {
  return Object.assign(Object.create(null),...readdirSync(join(ed.dir,'data/models'))
    .map(f=>read(ed,'data/models/'+f).models));
}

function node() {
  return {hidden:true,disabled:false,textContent:'',children:[],events:{},
    addEventListener(type,fn){this.events[type]=fn;},
    append(...items){this.children.push(...items);},
    replaceChildren(){this.children=[];},
  };
}
function browser({enabled=false,permission='default',grant='granted',watches=['AlertTest/Falling','AlertTest/Quiet'],
  recovery=false,panel=true,storage=new Map(),supported=true}={}) {
  if(enabled) storage.set('sf-alerts','1');
  if(!storage.has('sf-watch')) storage.set('sf-watch',JSON.stringify(watches));
  const elements=Object.fromEntries(['sf-watch-alerts','sf-watch-alerts-toggle','sf-watch-alerts-check',
    'sf-watch-alerts-status','sf-watch-alerts-list'].map(id=>[id,node()]));
  if(!panel) delete elements['sf-watch-alerts'];
  const state={ed:first,requests:[],notifications:[],permissionRequests:0,fail:false,corrupt:false,notificationFail:false,time:now};
  const timers=[];
  const windowEvents={},documentEvents={};
  class Clock extends Date {
    constructor(...args){super(...(args.length?args:[state.time]));}
    static now(){return state.time;}
  }
  class FakeNotification {
    static permission=permission;
    static async requestPermission(){state.permissionRequests++;this.permission=grant;return grant;}
    constructor(title,options){state.notifications.push({title,...options});}
  }
  const url=new URL('https://mirror.example/?watched=1');
  const context={
    URL,URLSearchParams,TextEncoder,Uint8Array,AbortSignal,Map,Set,JSON,Date:Clock,Promise,
    crypto:webcrypto,
    location:{protocol:recovery?'file:':'https:',hostname:url.hostname,search:url.search},
    localStorage:{
      getItem:k=>storage.has(k)?storage.get(k):null,
      setItem:(k,v)=>storage.set(k,String(v)),
    },
    document:{
      body:{dataset:{recovery:String(recovery),editionId:first.manifest.editionId}},
      getElementById:id=>elements[id]||null,
      querySelector:()=>({href:'https://mirror.example/'+first.manifest.pageAssets.iconPath}),
      createElement:()=>node(),
      createTextNode:text=>({textContent:text}),
      addEventListener:(type,fn)=>{(documentEvents[type]||=[]).push(fn);},
    },
    window:{addEventListener:(type,fn)=>{(windowEvents[type]||=[]).push(fn);}},
    navigator:{serviceWorker:{
      getRegistration:async()=>({active:true,showNotification:async(title,options)=>{
        if(state.notificationFail) throw new Error('Notification failed');
        state.notifications.push({title,...options});
      }}),
    }},
    setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},
    setInterval:(fn,ms)=>{timers.push({fn,ms});return timers.length;},
    fetch:async(input)=>{
      const u=new URL(input,url);
      state.requests.push(u.pathname+u.search);
      if(state.fail) throw new Error('Offline');
      const path=join(state.ed.dir,u.pathname.slice(1));
      if(!existsSync(path)) return new Response('',{status:404});
      const data=JSON.parse(readFileSync(path,'utf8'));
      if(state.corrupt&&u.pathname.startsWith('/data/models/')) data.editionId='different-edition';
      return new Response(JSON.stringify(data),{status:200});
    },
  };
  if(supported) context.Notification=FakeNotification;
  const source=readFileSync(join(first.dir,first.manifest.pageAssets.scriptPath),'utf8');
  const start=source.indexOf('// Local watchlist alerts for generated mirror pages.');
  assert.ok(start>=0);
  vm.runInNewContext(source.slice(start),context);
  state.storage=storage;
  state.elements=elements;
  state.timers=timers;
  state.settle=async()=>{for(let i=0;i<30;i++) await new Promise(r=>setTimeout(r,5));};
  state.toggle=async()=>{await elements['sf-watch-alerts-toggle'].events.click();await state.settle();};
  state.check=async()=>{
    if(panel) elements['sf-watch-alerts-check'].events.click();
    else timers.find(t=>t.ms===15000).fn();
    await state.settle();
  };
  return state;
}

test('Generated model shards preserve alert conditions, unknown counts and licence gates',()=>{
  const generated=models(first);
  const saved=read(first,'data/history.json').entries;
  for(const [repo,model] of Object.entries(generated)) {
    const entries=saved[repo];
    const expected=evaluateAlerts({days:entries.map(e=>e.day),seeders:entries.map(e=>e.seeders)},
      {checked:model.watchAlert.checked},now);
    assert.deepEqual(evaluateAlerts(model.watchAlert.history,model.watchAlert,now),expected,repo);
  }
  assert.deepEqual(generated['AlertTest/Falling'].watchAlert.history.seeders,[8,5,2]);
  assert.deepEqual(generated['AlertTest/Gap'].watchAlert.history.seeders,[]);
  assert.equal(generated['AlertTest/Unknown'].seeders,null);
  assert.equal(generated['AlertTest/Quiet'].watchAlert.checked,now-2*DAY);
  if(gatedBase) {
    const gated=generated[gatedBase.repo];
    assert.ok(gated.packs.every(p=>!p.gated||(!p.hash&&!p.magnet)));
    assert.deepEqual(Object.keys(gated.watchAlert).sort(),['checked','history']);
  }
  assert.deepEqual(read(first,'data/status.json').watchAlerts,{shardCount:128});
  assert.ok(readFileSync(join(first.dir,'index.html'),'utf8').includes('id="sf-watch-alerts" hidden'));
  assert.ok(!readFileSync(join(first.dir,'sources/index.html'),'utf8').includes('id="sf-watch-alerts"'));
});

test('Alerts stay off until requested, use private static reads and notify once per UTC day',async()=>{
  const b=browser();
  await b.check();
  assert.equal(b.requests.length,0);
  assert.equal(b.permissionRequests,0);
  await b.toggle();
  assert.equal(b.permissionRequests,1);
  assert.equal(b.storage.get('sf-alerts'),'1');
  assert.deepEqual(b.notifications.map(n=>n.tag).sort(),[
    'swarm-AlertTest/Falling-falling','swarm-AlertTest/Quiet-stale']);
  assert.ok(b.requests.length>1);
  assert.ok(b.requests.every(p=>p==='/data/status.json'||/^\/data\/models\/[a-f0-9]+\.json\?edition=/.test(p)));
  assert.equal(b.elements['sf-watch-alerts-list'].children.length,2);
  await b.check();
  assert.equal(b.notifications.length,2);
  const other=browser({storage:b.storage,permission:'granted',panel:false});
  await other.check();
  assert.equal(other.notifications.length,0);
  b.time=Date.parse('2027-01-01T00:01:00Z');
  await b.check();
  assert.equal(b.notifications.length,4);
  await b.toggle();
  assert.equal(b.storage.get('sf-alerts'),'0');
  const count=b.requests.length;
  await b.check();
  assert.equal(b.requests.length,count);
});

test('Open pages check the latest saved edition and report failed or mismatched data',async()=>{
  const b=browser({enabled:true,permission:'granted',watches:['alerttest/falling']});
  b.fail=true;
  await b.check();
  assert.equal(b.notifications.length,0);
  assert.equal(b.storage.has('sf-alerts-last-check'),false);
  assert.match(b.elements['sf-watch-alerts-status'].textContent,/could not be checked/);
  b.fail=false;b.corrupt=true;
  await b.check();
  assert.equal(b.notifications.length,0);
  assert.match(b.elements['sf-watch-alerts-status'].textContent,/could not be checked/);
  b.corrupt=false;
  const nextTime=now+DAY;
  b.ed=build('alerts-next',{pirateface:{fetchedAt:nextTime,rows:rows.map(r=>({...r,fetchedAt:nextTime,observedAt:nextTime,seeders:1}))}},
    read(first,'data/history.json'),nextTime);
  b.time=nextTime;
  await b.check();
  assert.equal(b.notifications.length,1);
  assert.equal(b.notifications[0].body,'Seeders have fallen 4 days running: 8 down to 1.');
  assert.ok(b.requests.some(p=>p.includes('edition=alerts-next')));

  b.storage.set('sf-watch',JSON.stringify(['AlertTest/Removed']));
  await b.check();
  assert.match(b.elements['sf-watch-alerts-status'].textContent,/1 watched model is not in the current saved catalogue/);
});

test('Denied, unsupported and recovery states do not notify; failed notifications can retry',async()=>{
  const denied=browser({grant:'denied'});
  await denied.toggle();
  assert.equal(denied.notifications.length,0);
  assert.equal(denied.requests.length,0);
  assert.match(denied.elements['sf-watch-alerts-status'].textContent,/mirror\.example/);
  const unsupported=browser({supported:false});
  await unsupported.toggle();
  assert.equal(unsupported.requests.length,0);
  assert.equal(unsupported.elements['sf-watch-alerts-toggle'].disabled,true);
  const recovery=browser({enabled:true,permission:'granted',recovery:true});
  assert.equal(recovery.timers.length,0);
  const destination=join(root,'recovery');
  buildRecoveryPackage(first.dir,destination);
  assert.ok(readFileSync(join(destination,'index.html'),'utf8').includes('data-recovery="true"'));
  assert.ok(existsSync(join(destination,first.manifest.pageAssets.scriptPath)));

  const retry=browser({enabled:true,permission:'granted',watches:['AlertTest/Falling']});
  retry.notificationFail=true;
  await retry.check();
  assert.equal(retry.notifications.length,0);
  assert.match(retry.elements['sf-watch-alerts-status'].textContent,/Some notifications/);
  retry.notificationFail=false;
  await retry.check();
  assert.equal(retry.notifications.length,1);
});
