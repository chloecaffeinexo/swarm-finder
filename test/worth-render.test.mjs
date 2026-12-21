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
    CONTROLS:[],syncWatchButtons(){},minutesAgo:()=>'',label:s=>s,count:String,esc:s=>String(s),
    renderWorth(){ctx.rendered=true;},Date};
  vm.createContext(ctx);vm.runInContext(render+';render();',ctx);
  assert.equal(ctx.rendered,true);
});
