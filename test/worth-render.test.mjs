import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('Worth saving renders when its response has sections instead of items',()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const render=js.slice(js.indexOf('function render() {'),js.indexOf('// The home hero'));
  const elements=new Map();
  const ctx={data:{sections:{},sources:[],gaps:[],lastFetch:Date.now()},worth:true,popular:false,risk:false,sourcesView:false,
    el:id=>{if(!elements.has(id))elements.set(id,{value:'',checked:false,textContent:'',innerHTML:''});return elements.get(id);},
    CONTROLS:[],syncWatchButtons(){},setFreshness(){},minutesAgo:()=>'',label:s=>s,count:String,esc:s=>String(s),
    renderWorth(){ctx.rendered=true;},Date};
  vm.createContext(ctx);vm.runInContext(render+';render();',ctx);
  assert.equal(ctx.rendered,true);
});

test('Worth saving links every model to its page and marks the model cell in every table',()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const start=js.indexOf('function renderWorth()');
  const render=js.slice(start,js.indexOf('// Licence and quant options',start));
  const out={innerHTML:''};
  const signalLine=js.match(/const seedSignal = [^\n]+/)?.[0];
  assert.ok(signalLine, 'seedSignal helper should exist in listing.js');
  const pos={repo:'owner/model',name:'Model <test>',rank:1,seeders:12,magnet:'magnet:?xt=example'};
  const zero={repo:'owner/zero',name:'Zero',rank:2,seeders:0,magnet:'magnet:?xt=example'};
  const missing={repo:'owner/missing',name:'Missing',rank:3,seeders:null,magnet:'magnet:?xt=example'};
  const ctx={
    data:{sections:{historic:[pos],ranking:[zero],needs:[missing]},meta:{fetchedAt:1}},
    el:()=>out,esc:s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),
    count:n=> n==null ? '–' : String(n),bytes:()=>null,minutesAgo:()=> 'Just now',publisherMark:()=>'<svg aria-hidden="true"></svg>',
    copyButton:()=>'<button>Copy</button>',openButton:()=>'<a>Open</a>',voteCell:()=>'',linkOrText:()=> ''
  };
  vm.runInNewContext(signalLine+';'+render+';renderWorth();',ctx);
  assert.equal((out.innerHTML.match(/class="identity" data-col="Model"/g)||[]).length,3);
  assert.equal((out.innerHTML.match(/href="\/model\/owner%2Fmodel"/g)||[]).length,1);
  assert.equal((out.innerHTML.match(/Model &lt;test&gt;/g)||[]).length,1);
  assert.equal((out.innerHTML.match(/<svg aria-hidden="true"><\/svg>/g)||[]).length,3);
  assert.equal((out.innerHTML.match(/class="seed-signal"/g)||[]).length,1, 'only positive reported seeders should show the decorative signal mark');
});
