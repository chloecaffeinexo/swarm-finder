import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');

test('publisher marks use exact case-insensitive accounts and keep repacks neutral',()=>{
  const start=js.indexOf('const publisherMarks =');
  const end=js.indexOf('function row(',start);
  assert.ok(start >= 0 && end > start);
  const ctx=vm.createContext({});
  vm.runInContext(js.slice(start,end),ctx);
  const qwen=ctx.publisherMark('Qwen/Qwen3');
  const fallback=ctx.publisherMark('unknown/model');
  assert.equal(qwen,ctx.publisherMark('qwen/another-model'));
  assert.notEqual(qwen,fallback);
  assert.notEqual(ctx.publisherMark('Tencent/model'),fallback);
  assert.notEqual(ctx.publisherMark('unsloth/model'),fallback);
  assert.notEqual(ctx.publisherMark('openai/model'),fallback);
  assert.notEqual(ctx.publisherMark('poolside/model'),fallback);
  assert.notEqual(ctx.publisherMark('ggml-org/model'),fallback);
  assert.notEqual(ctx.publisherMark('amazon/model'),fallback);
  assert.notEqual(ctx.publisherMark('nomic-ai/model'),fallback);
  assert.notEqual(ctx.publisherMark('AtomicChat/model'),fallback);
  assert.notEqual(ctx.publisherMark('Systran/model'),fallback);
  assert.notEqual(ctx.publisherMark('deepset/model'),fallback);
  assert.notEqual(ctx.publisherMark('Zyphra/model'),fallback);
  assert.notEqual(ctx.publisherMark('bosonai/model'),fallback);
  assert.notEqual(ctx.publisherMark('pyannote/model'),fallback);
  assert.notEqual(ctx.publisherMark('prism-ml/model'),fallback);
  assert.notEqual(ctx.publisherMark('Falconsai/model'),fallback);
  assert.notEqual(ctx.publisherMark('weightspacelabs/model'),fallback);
  assert.notEqual(ctx.publisherMark('RadixArk/model'),fallback);
  assert.notEqual(ctx.publisherMark('circulus/model'),fallback);
  assert.notEqual(ctx.publisherMark('maya-research/model'),fallback);
  assert.notEqual(ctx.publisherMark('nokeepai/model'),fallback);
  assert.notEqual(ctx.publisherMark('Blackfrost-Research/model'),fallback);
  assert.notEqual(ctx.publisherMark('abliterant/model'),fallback);
  assert.equal(ctx.publisherMark('ibm-research/model'),ctx.publisherMark('ibm-granite/model'));
  assert.equal(ctx.publisherMark('HuggingFaceFW/model'),ctx.publisherMark('huggingface/model'));
  assert.equal(ctx.publisherMark('Wan-AI/model'),ctx.publisherMark('Alibaba-NLP/model'));
  assert.equal(ctx.publisherMark('FunAudioLLM/model'),ctx.publisherMark('Alibaba-NLP/model'));
  assert.equal(ctx.publisherMark('meta-models/model'),ctx.publisherMark('meta-llama/model'));
  assert.equal(ctx.publisherMark('repacker/Qwen3'),fallback);
  assert.equal(ctx.publisherMark('Qwen-extra/model'),fallback);
  assert.equal(ctx.publisherMark('constructor/model'),fallback);
  for (const owner of ['cognitivecomputations','codellama','vmo247'])
    assert.equal(ctx.publisherMark(owner+'/model'),fallback);
  assert.notEqual(ctx.publisherMark('Helsinki-NLP/model'),fallback);
  assert.equal(ctx.publisherMark('Helsinki-NLP/model'),ctx.publisherMark('helsinki-nlp/other'));
  assert.notEqual(ctx.publisherMark('thinkingmachines/model'),fallback);

  assert.match(qwen,/aria-hidden="true"/);
});

test('saved results retain rating controls without inventing zero counts',()=>{
  const start=js.indexOf('function voteCell('),end=js.indexOf('function noteRate(',start);
  const context=vm.createContext({myVotes:{},esc:String,count:value=>value == null ? '–' : String(value)});
  vm.runInContext(js.slice(start,end),context);
  const html=context.voteCell('org/model',{unavailable:true});
  assert.equal((html.match(/data-rate=/g)||[]).length,2);
  assert.match(html,/count unavailable/);
  assert.match(html,/▲ –/);
  assert.doesNotMatch(html,/▲ 0/);
});

test('catalogue requests serve cached results during Retry-After without another API call',async()=>{
  let now=0;
  let calls=0;
  const context=vm.createContext({
    Date:{now:()=>now}, Response, URLSearchParams, AbortSignal,
    caches:{match:async url=>Response.json({lastFetch:1,items:[{repo:url}]})},
    fetch:async()=>{
      calls++;
      return calls===1 ? new Response(null,{status:429,headers:{'Retry-After':'45'}})
        : new Response('{}');
    },
  });
  const helper=js.slice(js.indexOf('let catalogueRetryAt'),js.indexOf('// The intro paragraph'));
  vm.runInContext(helper,context);
  assert.equal((await (await context.fetchCatalogue('view=sources')).json()).degraded,true);
  now=44000;
  const cached=await (await context.fetchCatalogue('model=org%2Fmodel')).json();
  assert.equal(cached.items[0].repo,'/api/catalog?model=org%2Fmodel');
  assert.equal(calls,1);
  now=45000;
  assert.equal((await context.fetchCatalogue('model=org%2Fmodel')).status,200);
  assert.equal(calls,2);
});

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
  assert.match(html,/Refresh targets hourly/);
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
  assert.ok(css.includes('html.home #intro:empty { display:block!important }'));
  assert.ok(css.includes('@media(max-width:590px) { html.home #intro { min-height:6em } }'));
  assert.match(css,/html\.home #sort \{ min-width:15\.8em \}/);
});

test('History selector switches 7/30-day window, keeps missing days as gaps and marks sparse history unknown', () => {
  const start = js.indexOf('function sparkline(');
  const code = js.slice(start, js.indexOf('async function loadModelHistory', start));
  const elements = new Map();
  const el = id => { if (!elements.has(id)) elements.set(id, { innerHTML: '' }); return elements.get(id); };
  const ctx = { el, esc: s => String(s), count: String };
  vm.createContext(ctx);

  // 30-day window with a gap in the middle -> two separate polylines, never bridged.
  const withGap = {
    window: 30,
    days: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'],
    seeders: [8, 6, null, 4, 3],
    observed: 4,
    direction: 'falling',
    delta: -5,
    streak: 0,
  };
  vm.runInContext(code + ';paintHistory(' + JSON.stringify(withGap) + ', true);', ctx);
  const html = elements.get('modelHistory').innerHTML;
  assert.match(html, /data-history-days="7" aria-pressed="false"/);
  assert.match(html, /data-history-days="30" aria-pressed="true"/);
  assert.match(html, /Change: -5 seeders/);
  assert.match(html, /4 of 5 days observed/);
  assert.match(html, /Gaps mark days with no observation \(unknown, not zero\)/);
  assert.equal((html.match(/<polyline /g) || []).length, 2);

  // Sparse history (1 observation) stays unknown instead of inventing a direction.
  const sparse = {
    window: 7,
    days: ['2026-12-20', '2026-12-21', '2026-12-22'],
    seeders: [null, 5, null],
    observed: 1,
    direction: 'unknown',
    delta: null,
    streak: 0,
  };
  vm.runInContext('paintHistory(' + JSON.stringify(sparse) + ');', ctx);
  const sparseHtml = elements.get('modelHistory').innerHTML;
  assert.match(sparseHtml, /class="trend unknown"/);
  assert.match(sparseHtml, /Too early to tell/);
  assert.match(sparseHtml, /Change: unknown/);
  assert.match(sparseHtml, /1 of 3 days observed/);
});

test('Q1 accessibility: reduced motion, focus survival on model refresh, live regions and 320px wrapping', () => {
  const css = readFileSync(new URL('../public/listing.css', import.meta.url), 'utf8');
  assert.ok(css.includes('prefers-reduced-motion:reduce'));
  assert.ok(css.includes('animation:none!important; scroll-behavior:auto!important'));
  assert.ok(css.includes('#filters input,#filters select { max-width:100%; min-width:0 }'));
  assert.ok(css.includes('overflow-wrap:anywhere'));
  assert.ok(js.includes('modelFocusKey(activeEl)'));
  assert.ok(js.includes('restoreModelFocus(out,focusKey)'));
  assert.ok(js.includes("noteRate(days+'-day history loaded: '"));
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="alertPanel"') && html.includes('aria-live="polite"'));
  assert.ok(html.includes('id="copyStatus"') && html.includes('role="status"'));
});

test('Popular and At risk views rename button[type=submit] without touching #toggleFilters', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const formMatch = html.match(/<form[^>]*id="f"[^>]*>([\s\S]*?)<\/form>/);
  assert.ok(formMatch, 'form#f exists in public/index.html');
  const buttons = [...formMatch[1].matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)];
  assert.ok(buttons.length >= 2, 'form#f has both the Filters toggle and the submit button');
  assert.match(buttons[0][1], /id="toggleFilters"/, 'first button in form#f is #toggleFilters');
  assert.match(buttons[0][2], /<svg\b[\s\S]*<span class="filter-label">Filters<\/span>/);
  const submitBtn = buttons.find(([, attrs]) => /type="submit"/.test(attrs));
  assert.ok(submitBtn, 'form#f has an explicit button[type="submit"]');

  const branchMatch = js.match(/if \(view!=='browse'\) \{[\s\S]*?\n\}/);
  assert.ok(branchMatch, 'non-browse view branch exists in public/listing.js');
  for (const routeView of ['popular', 'at-risk']) {
    const q = { placeholder: 'Model, owner or hash' };
    const toggle = { id: 'toggleFilters', type: 'button', textContent: 'Filters', hasSvg: true };
    const submit = { type: 'submit', textContent: 'Search' };
    const form = {
      querySelector(sel) {
        if (sel === 'button') return toggle;
        if (sel === 'button[type=submit]' || sel === 'button[type="submit"]') return submit;
        return null;
      },
    };
    const ctx = {
      view: routeView,
      el: (id) => (id === 'q' ? q : id === 'f' ? form : null),
    };
    vm.createContext(ctx);
    vm.runInContext(branchMatch[0], ctx);
    assert.equal(q.placeholder, 'Filter these models');
    assert.equal(submit.textContent, 'Filter');
    assert.equal(toggle.textContent, 'Filters');
    assert.equal(toggle.hasSvg, true);
  }
});
