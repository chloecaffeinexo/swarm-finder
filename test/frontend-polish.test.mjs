import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');

test('The browse empty state offers Reset filters as its action',()=>{
  const start=js.indexOf('function render() {');
  const render=js.slice(start,js.indexOf('// The home hero',start));
  const elements=new Map();
  const el=id=>{let e=elements.get(id);if(!e){e={value:'',checked:false,hidden:false,textContent:'',innerHTML:'',
    className:'',insertAdjacentHTML(_pos,html){e.innerHTML+=html;},querySelectorAll:()=>[]};elements.set(id,e);}return e;};
  const ctx={data:{total:0,items:[],sort:'',dir:'',sources:[],suggestions:['Meta/Llama-4'],page:1},
    el,CONTROLS:[],syncWatchButtons(){},setFreshness(){},isWatched:()=>false,
    query:'',view:'browse',risk:false,popular:false,worth:false,sourcesView:false,page:1,homeRisk:null,
    help:()=>'',esc:s=>String(s),count:String,
    document:{querySelectorAll:()=>[]}};
  vm.createContext(ctx);
  vm.runInContext(render+';render();',ctx);
  const out=elements.get('out').innerHTML;
  assert.match(out,/No models match\./);
  assert.match(out,/data-empty-reset/);
  assert.match(out,/>Reset filters<\/button>/);
  // Zero-result search still shows the suggestion after the action line.
  assert.match(out,/Did you mean:/);
});

test('Sources opens with a one-line status strip for refresh, DHT and dump',()=>{
  const start=js.indexOf('function renderSources(');
  const render=js.slice(start,js.indexOf('let dumpStatusText',start));
  const elements=new Map();
  const el=id=>{let e=elements.get(id);if(!e){e={textContent:'',innerHTML:'',
    querySelectorAll:()=>[]};elements.set(id,e);}return e;};
  const ctx={data:{},el,label:s=>s,help:()=>'',esc:s=>String(s),count:String,
    age:()=>'12 minutes ago',exact:()=>'',
    fillDumpStatus(){ctx.filled=true;}};
  vm.createContext(ctx);
  const next={lastFetch:Date.now(),degraded:false,pings:[],
    dht:{published:true,stale:false,measuredAt:Date.now(),hashes:4021},sources:[],gaps:[]};
  vm.runInContext(render+';renderSources('+JSON.stringify(next)+');',ctx);
  const html=elements.get('out').innerHTML;
  assert.match(html,/class="status-line"/);
  assert.match(html,/Catalogue updated 12 minutes ago/);
  assert.match(html,/Refresh targets every 15 minutes/);
  assert.match(html,/DHT estimates published 12 minutes ago · 4021 hashes/);
  assert.match(html,/id="dumpStatus"/);
  assert.match(html,/A dash means unknown/);
  assert.equal(ctx.filled,true);
});

test('The status strip says when the DHT has no publication and the cycle is degraded',()=>{
  const start=js.indexOf('function renderSources(');
  const render=js.slice(start,js.indexOf('let dumpStatusText',start));
  const elements=new Map();
  const el=id=>{let e=elements.get(id);if(!e){e={textContent:'',innerHTML:'',
    querySelectorAll:()=>[]};elements.set(id,e);}return e;};
  const ctx={data:{},el,label:s=>s,help:()=>'',esc:s=>String(s),count:String,
    age:()=>'3 hours ago',exact:()=>'',fillDumpStatus(){}};
  vm.createContext(ctx);
  const next={lastFetch:null,degraded:true,pings:[],dht:{published:false},sources:[],gaps:[]};
  vm.runInContext(render+';renderSources('+JSON.stringify(next)+');',ctx);
  const html=elements.get('out').innerHTML;
  assert.match(html,/Catalogue update time unknown/);
  assert.match(html,/Refresh currently unavailable/);
  assert.match(html,/DHT estimates not published yet/);
});

test('The history label states its direction in words beside the sparkline',()=>{
  const start=js.indexOf('function sparkline(');
  const code=js.slice(start,js.indexOf('async function loadModelHistory',start));
  const elements=new Map();
  const el=id=>{if(!elements.has(id))elements.set(id,{innerHTML:''});return elements.get(id);};
  const ctx={el,esc:s=>String(s),count:String};
  vm.createContext(ctx);
  const history={seeders:[3,4,2,5],days:['a','b','c','d'],direction:'rising'};
  vm.runInContext(code+';paintHistory('+JSON.stringify(history)+');',ctx);
  const html=elements.get('modelHistory').innerHTML;
  assert.match(html,/class="trend rising"/);
  assert.match(html,/>Rising · last 4 days</);
  // The aria-label still carries the meaning for screen readers.
  assert.match(html,/role="img" aria-label="Best known seeders per day/);
});

test('Loading, failure and DHT wording are calm and labelled (source checks)',()=>{
  // First-visit loading line appears before the catalogue arrives.
  assert.match(js,/Loading the catalogue…/);
  // A load with nothing to fall back on states itself in place with its action.
  assert.match(js,/The catalogue could not load just now\. Select Retry above, or refresh the page\./);
  assert.match(js,/The model could not load just now\. Select Retry above, or refresh the page\./);
  // DHT figures are labelled as estimates, distinct from tracker counts.
  assert.match(js,/DHT peer estimate /);
  assert.match(js,/separate from the tracker counts/);
  // The empty state's Reset button runs the controls' own reset.
  assert.match(js,/closest\('\[data-empty-reset\]'\)/);
});

test('The footer Data and feeds section is open by default and names the CLI',()=>{
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.match(html,/<details id="data-feeds" open>/);
  assert.match(html,/node tools\/cli\.mjs health/);
});
