import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
test('selected facet remains selected if another filter removes it from returned choices',()=>{
  const select={options:[{value:''},{value:'Apache-2.0'}],_value:'Apache-2.0',
    get value(){return this._value},set value(v){this._value=this.options.some(o=>o.value===v)?v:''},
    set length(n){if(n===0){this.options=[];this._value=''}},
    get selectedIndex(){return this.options.findIndex(o=>o.value===this._value)},
    add(option){this.options.push(option); if(this.options.length===1)this._value=option.value}};
  const ctx=vm.createContext({el:()=>select,pendingSaved:{},Option:function(text,value){return {text,value}}});
  vm.runInContext(source.slice(source.indexOf('function fillFacets('),source.indexOf('function setFreshness(')),ctx);
  ctx.fillFacets('license','Any licence',['apache-2.0','other']);
  assert.equal(select.value,'Apache-2.0');
  assert.ok(select.options.some(o=>o.value==='Apache-2.0'));
});
