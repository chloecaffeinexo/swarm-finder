import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {views,viewHtml,modelHtml} from '../lib/views.mjs';
const shell=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const pages=[['browse',shell],...Object.keys(views).map(v=>[v,viewHtml(shell,v)]),['model',modelHtml(shell,'org/model')]];
for(const [name,html] of pages) test(name+' retains the shared hero and usable search with one page heading',()=>{
  assert.match(html,/<section class="hero" id="hero">/);
  assert.match(html,/<canvas id="ornament" aria-hidden="true"><\/canvas>/);
  assert.match(html,/Find a model<span>\.<\/span>/);
  assert.match(html,/<form role="search" id="f"(?![^>]*\bhidden\b)[^>]*>/);
  assert.equal((html.match(/<h1\b/g)||[]).length,1);
  if(name!=='browse') assert.match(html,/<p class="hero-title">Find a model/);
});

test('search on model, Worth saving and Sources sends the query to Browse',async()=>{
  const vm=await import('node:vm');
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const start=js.indexOf("el('f').onsubmit=e=>{");
  const end=js.indexOf('\n};',start)+3;
  assert.ok(start>=0 && end>start);
  for(const view of ['model','worth-saving','sources']){
    let dest='',prevented=false;
    const form={},input={value:'  Qwen + test  '};
    const ctx={el:id=>id==='f'?form:input,view,worth:view==='worth-saving',sourcesView:view==='sources',
      location:{assign:value=>{dest=value}},encodeURIComponent};
    vm.runInNewContext(js.slice(start,end),ctx);
    form.onsubmit({preventDefault(){prevented=true}});
    assert.ok(prevented);assert.equal(dest,'/?q=Qwen%20%2B%20test');
  }
});
