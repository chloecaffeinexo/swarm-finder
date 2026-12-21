import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('page copy deduplicates eligible magnets and reports skipped rows',async()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const source=js.slice(js.indexOf("el('copyPageMagnets').onclick="),js.indexOf('async function load('));
  const button={};let copied='',message='';
  const context={el:id=>id==='copyPageMagnets'?button:{checked:false},
    data:{items:[{magnet:'magnet:?xt=urn:btih:a'},{magnet:'magnet:?xt=urn:btih:a'},{magnet:null}]},
    navigator:{clipboard:{writeText:async text=>{copied=text;}}},noteRate:text=>{message=text;},
    window:{prompt(){throw Error('unexpected fallback');}}};
  vm.createContext(context);vm.runInContext(source,context);await button.onclick();
  assert.equal(copied,'magnet:?xt=urn:btih:a');
  assert.match(message,/1 magnet; 2 unavailable or duplicate/);
});
