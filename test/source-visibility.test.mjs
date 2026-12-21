import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('a model row names sources from every torrent, including Pirate Face',()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const source=js.slice(js.indexOf('function sourceLinks('),js.indexOf('function sourceDetails('));
  const row=js.slice(js.indexOf('function row('),js.indexOf('const narrow='));
  const context={label:s=>s,esc:s=>String(s??''),count:n=>String(n??'–'),bytes:()=>'',age:()=>'',watchButton:()=>'',torrentAction:()=>''};
  vm.createContext(context);vm.runInContext(source+row,context);
  const lead={repo:'org/model',sites:[{site:'openface'},{site:'nostrface'},{site:'opentrackr'}],hash:'a'.repeat(40),packCount:2};
  lead.packs=[{sites:lead.sites},{sites:[{site:'pirateface'}]}];
  const html=context.row(lead,0);
  assert.match(html,/openface \+ nostrface \+ opentrackr \+ pirateface/);
  assert.match(html,/2 torrents/);
});

test('expanded torrents describe quantisation and revision instead of numbered packs',()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const source=js.slice(js.indexOf('function details('),js.indexOf('function torrentAction('));
  const context={esc:s=>String(s??''),bytes:()=>'',count:String,age:()=>'',sourceLinks:()=>'',
    packDetails:()=>'',torrentAction:()=>'',voteCell:()=>'',watchedPacks:new Set()};
  vm.createContext(context);vm.runInContext(source,context);
  const html=context.details({repo:'org/model',packs:[{hash:'a'.repeat(40),quant:'Q4_K_M',sites:[{revision:'abcdef1234567890',format:'GGUF'}]}]});
  assert.match(html,/Quantisation: Q4_K_M/);
  assert.match(html,/Revision: abcdef123456…/);
  assert.match(html,/Format: GGUF/);
  assert.doesNotMatch(html,/Pack 1|Torrent 1/);
  const unknown=context.details({repo:'org/model',packs:[{sites:[]}]});
  assert.match(unknown,/Quantisation unknown/);
  assert.match(unknown,/Revision unknown/);
});
