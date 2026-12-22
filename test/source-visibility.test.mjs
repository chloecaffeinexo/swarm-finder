import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('a compact row keeps the leading counts and links to the model page',()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const source=js.slice(js.indexOf('function row('),js.indexOf('const narrow='));
  const context={esc:s=>String(s??''),count:n=>String(n??'–'),bytes:()=>'',age:()=>'',exact:()=>''};
  vm.createContext(context);vm.runInContext(source,context);
  const html=context.row({repo:'org/model',hash:'a'.repeat(40),seeders:5,leechers:2,packCount:2});
  assert.match(html,/href="\/model\/org%2Fmodel"/);
  assert.match(html,/>org\/model</);
  assert.match(html,/>5<\/strong>/);
  assert.match(html,/2 torrents/);
  // The inline dropdown is gone: a model opens its own page instead.
  assert.doesNotMatch(html,/aria-expanded|data-i|class="expanded"/);
});

test('opening a model names sources from every torrent, including Pirate Face',()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const source=js.slice(js.indexOf('function sourceLinks('),js.indexOf('function sourceDetails('));
  const details=js.slice(js.indexOf('function details('),js.indexOf('function torrentAction('));
  const context={label:s=>s,esc:s=>String(s??''),count:n=>String(n??'–'),bytes:()=>'',age:()=>'',watchButton:()=>'',torrentAction:()=>'',packDetails:()=>'',voteCell:()=>'',watchedPacks:new Set(),legendBlock:()=>'<details class="legend"></details>'};
  vm.createContext(context);vm.runInContext(source+details,context);
  const lead={repo:'org/model',sites:[{site:'openface'},{site:'nostrface'},{site:'opentrackr'}],hash:'a'.repeat(40),packCount:2};
  lead.packs=[{sites:lead.sites},{sites:[{site:'pirateface'}]}];
  const html=context.details(lead);
  assert.match(html,/openface \+ nostrface \+ opentrackr \+ pirateface/);
});

test('expanded torrents describe quantisation and revision instead of numbered packs',()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const source=js.slice(js.indexOf('function details('),js.indexOf('function torrentAction('));
  const context={esc:s=>String(s??''),bytes:()=>'',count:String,age:()=>'',sourceLinks:()=>'',
    packDetails:()=>'',torrentAction:()=>'',voteCell:()=>'',watchButton:()=>'',watchPackButton:()=>'',watchedPacks:new Set(),legendBlock:()=>'<details class="legend"></details>'};
  vm.createContext(context);vm.runInContext(source,context);
  const html=context.details({repo:'org/model',packs:[{hash:'a'.repeat(40),quant:'Q4_K_M',sites:[{revision:'abcdef1234567890',format:'GGUF'}]}]});
  assert.match(html,/Q4_K_M/);
  assert.match(html,/Revision abcdef123456…/);
  assert.match(html,/GGUF/);
  assert.doesNotMatch(html,/Pack 1|Torrent 1/);
  const unknown=context.details({repo:'org/model',packs:[{sites:[]}]});
  assert.match(unknown,/Quantisation unknown/);
  assert.doesNotMatch(unknown,/Revision unknown/);
});

test('at-risk rows carry the streak beside the trend, in words not colour',()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const source=js.slice(js.indexOf('function row('),js.indexOf('const narrow='));
  const context={esc:s=>String(s??''),count:n=>String(n??'–'),bytes:()=>'',age:()=>'',exact:()=>''};
  vm.createContext(context);vm.runInContext(source,context);
  const falling=context.row({repo:'org/model',hash:'a'.repeat(40),seeders:0,leechers:0,packCount:1,
    trend:{direction:'falling',delta:-4},streak:5});
  assert.match(falling,/↓ Falling/);
  assert.match(falling,/5 days at risk/);
  assert.match(falling,/Consecutive days at two seeders or fewer/); // the tooltip explains it
  const fresh=context.row({repo:'org/model',hash:'a'.repeat(40),seeders:1,leechers:0,packCount:1,streak:1});
  assert.match(fresh,/1 day at risk/);
  const none=context.row({repo:'org/model',hash:'a'.repeat(40),seeders:3,leechers:0,packCount:1});
  assert.doesNotMatch(none,/at risk<\/small>/); // no streak field, no streak words
});
