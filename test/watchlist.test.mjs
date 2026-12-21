import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('old model watchlists remain usable alongside watched torrent hashes',()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const source=js.slice(js.indexOf('let watches;'),js.indexOf('function watchButton('));
  const old=new Map([['sf-watch',JSON.stringify(['owner/model'])],['sf-watch-packs',JSON.stringify(['A'.repeat(40)])]]);
  const context={localStorage:{getItem:k=>old.get(k),setItem:(k,v)=>old.set(k,v)}};
  vm.createContext(context);vm.runInContext(source,context);
  assert.equal(vm.runInContext("isWatched({repo:'owner/model',packs:[]})",context),true);
  assert.equal(vm.runInContext("isWatched({repo:'another/model',packs:[{hash:'"+'a'.repeat(40)+"'}]})",context),true);
  assert.equal(vm.runInContext("isWatched({repo:'another/model',packs:[]})",context),false);
});
