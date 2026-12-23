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

test('The footer Data and feeds section is closed by default and names the CLI',()=>{
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  // Every expandable opens only by the visitor's choice, for as long as they
  // stay; nothing ships open and nothing remembers an open state.
  assert.match(html,/<details id="data-feeds"><summary>/);
  assert.doesNotMatch(html,/<details[^>]* open>/);
  assert.match(html,/node tools\/cli\.mjs health/);
});

test('The verification summary wears the shared badge treatment, words first',()=>{
  const start=js.indexOf('function verifyLine(');
  const code=js.slice(start,js.indexOf('function sourceDetails',start));
  const ctx={esc:s=>String(s),count:String};
  vm.createContext(ctx);
  vm.runInContext(code,ctx);
  const match=vm.runInContext('verifyBadge({status:"match",packFiles:12})',ctx);
  assert.match(match,/class="vbadge ok"/);
  assert.match(match,/<span aria-hidden="true">✓<\/span>/);
  assert.match(match,/Files match the Hugging Face repo \(12 files\)/);
  const subset=vm.runInContext('verifyBadge({status:"subset",packFiles:12})',ctx);
  assert.match(subset,/class="vbadge ok"/);
  assert.match(subset,/All 12 pack files are in the Hugging Face repo/);
  const foreign=vm.runInContext('verifyBadge({status:"foreign",packFiles:12,extraCount:2,extra:["x.bin"]})',ctx);
  assert.match(foreign,/class="vbadge warn"/);
  assert.match(foreign,/<span aria-hidden="true">⚠<\/span>/);
  assert.match(foreign,/2 of 12 pack files are not in the Hugging Face repo/);
  // The glyph only echoes the words: it is hidden from screen readers, and no
  // verification still renders nothing.
  assert.equal(vm.runInContext('verifyBadge(null)',ctx),'');
});

test('Trend and streak notes reach screen readers, not only hover',()=>{
  // The seven-day delta and the streak threshold stay in title attributes for
  // hover users and are duplicated as screen-reader-only text in the row.
  assert.match(js,/<span class="sr">\. '\+esc\(note\)\+'<\/span>/);
  assert.match(js,/<span class="sr"> at two seeders or fewer<\/span>/);
});

test('The model page paints from the embedded item before any fetch',()=>{
  assert.match(js,/getElementById\('modelData'\)/);
  // The embed is trusted only when it names the model the URL asks for.
  assert.match(js,/parsed\.item\?\.repo\?\.toLowerCase\(\)===model\.toLowerCase\(\)/);
  // A ?match URL still fetches: that filter narrows packs server-side.
  assert.match(js,/!automatic && !modelItem && !params\.get\('match'\)/);
});

test('Form controls carry the modern radius and rows ease their hover tint',()=>{
  const css=readFileSync(new URL('../public/listing.css',import.meta.url),'utf8');
  assert.match(css,/border:1px solid var\(--muted\); border-radius:6px/);
  // The search bar is one rounded card: field and gold button inside it, the
  // card's own focus ring as the keyboard indicator.
  assert.match(css,/#f \{ border:1px solid var\(--muted\); border-radius:10px; padding:\.3rem; background:var\(--card\); gap:\.35rem \}/);
  assert.match(css,/#f:focus-within \{ outline:3px solid var\(--gold\); outline-offset:2px \}/);
  assert.match(css,/#f button \{ border-radius:8px \}/);
  assert.match(css,/transition:background-color 80ms ease/);
  assert.match(css,/\.vbadge \{/);
  // Row hover is a warm wash, not the 2006 pixel dither.
  assert.match(css,/tr\.entry:hover,tr\.entry:focus-within \{ background:color-mix\(in srgb, var\(--gold\) 7%, var\(--paper\)\) \}/);
  // The results table is one rounded card with the header rules on its cells.
  assert.match(css,/\.browse-table,\.source-table \{ border:1px solid var\(--line\); border-radius:12px; border-collapse:separate; border-spacing:0 \}/);
  // First-paint reserves, measured live 23 December 2026 (computed styles,
  // headless Chrome at 320-1280px, catalogue held then released): the loading
  // state holds the first screenful; the intro holds its line height, doubled
  // on the narrowest phones where the at-risk line wraps; the fresh line holds
  // its wrapped two-row height on phones; the empty pager holds the own line
  // the filled one wraps to below 430px; and the sort select is pinned at its
  // populated width so the deferred module cannot re-wrap the controls row.
  // The global :empty rules are spelled out selector by selector because a
  // :is() selector adopts its ID argument's specificity and silently outranked
  // the pager reserve for its whole life.
  assert.match(css,/@media\(max-width:430px\) \{\n  html\.home \.fresh \{ min-height:4\.4em \}\n\}/);
  assert.match(css,/@media\(max-width:430px\) \{\n  html\.home \.fresh \{ align-content:flex-start \}\n  html\.home \.fresh #status,html\.home \.fresh #freshness \{ align-self:flex-start \}\n\}/);
  assert.match(css,/@media\(max-width:680px\) \{\n  html\.home \.controls \.pager:empty \{ display:block!important; min-height:42px; flex-basis:100% \}\n\}/);
  assert.doesNotMatch(css,/:empty:is\(/);
  assert.match(css,/#out:empty,#out:has\(> \.empty\.loading\) \{ min-height:60vh \}/);
  assert.match(css,/html\.home #intro:empty \{ display:block!important; min-height:1\.5em \}/);
  assert.match(css,/@media\(max-width:380px\) \{\n  html\.home #intro:empty \{ min-height:3em \}\n\}/);
  assert.match(css,/html\.home #sort \{ min-width:15\.8em \}/);
});
