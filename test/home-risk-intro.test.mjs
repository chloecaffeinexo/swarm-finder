import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('late at-risk count keeps the explanation of Browse seeder counts', async () => {
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const code=js.slice(js.indexOf('let homeRisk;'),js.indexOf('// Visit metrics'));
  const intro={innerHTML:'<span class="count-note">Seeders add reported counts across torrents and sources.</span>',
    insertAdjacentHTML(where,html) { assert.equal(where,'afterbegin'); this.innerHTML=html+this.innerHTML; }};
  const ctx={view:'browse',query:'',document:{documentElement:{classList:{contains:()=>true}}},
    fetchCatalogue:async queryString=>{
      assert.equal(queryString,'view=at-risk');
      return {ok:true,json:async()=>({total:2})};
    }, AbortSignal, Number,
    el:()=>intro,count:String};
  await vm.runInNewContext(code,ctx);
  assert.match(intro.innerHTML,/2 models are at risk right now/);
  assert.match(intro.innerHTML,/Seeders add reported counts across torrents and sources/);
});
