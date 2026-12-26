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

test('torrent row buttons are icon buttons with labels and tooltips',()=>{
  const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
  const source=js.slice(js.indexOf('const ICON='),js.indexOf('// ---- model feedback'));
  const context={esc:s=>String(s??''),watchedPacks:new Set(['b'.repeat(40)])};
  vm.createContext(context);vm.runInContext(source,context);
  // Icon mode: the shape is the button, the words live in the label and tooltip.
  const copy=context.copyButton('magnet:?xt=urn:btih:a','Copy magnet','org/model aaaa',true);
  assert.match(copy,/class="copy icon"/);
  assert.match(copy,/aria-label="Copy magnet for org\/model aaaa"/);
  assert.match(copy,/title="Copy magnet"/);
  assert.match(copy,/<svg /);
  assert.doesNotMatch(copy,/>Copy magnet<\/button>/);
  const open=context.openButton('magnet:?xt=urn:btih:a','org/model',true);
  assert.match(open,/class="btn icon"/);
  assert.match(open,/aria-label="Open magnet for org\/model"/);
  assert.match(open,/title="Open magnet"/);
  assert.match(open,/<svg /);
  // The bell shows watch state through aria-pressed and a filled shape.
  const off=context.watchPackButton('a'.repeat(40));
  assert.match(off,/aria-pressed="false"/);
  assert.match(off,/stroke="currentColor"/);
  assert.match(off,/title="Watch torrent"/);
  const on=context.watchPackButton('b'.repeat(40));
  assert.match(on,/class="watch-pack on"/);
  assert.match(on,/aria-pressed="true"/);
  assert.match(on,/fill="currentColor"/);
  // The expanded panel keeps worded copy buttons for hash and client text.
  const panel=context.copyButton('abcdef','Copy hash','org/model');
  assert.match(panel,/>Copy hash<\/button>/);
});

test('model details surface shared hash, revision/packing notes, filename-only verification caveat and guide link', () => {
  const js = readFileSync(new URL('../public/listing.js', import.meta.url), 'utf8');
  assert.ok(js.includes('Filename check only; does not prove file contents or safety.'));
  assert.ok(js.includes('href="/docs#packing"'));
  assert.ok(js.includes('pack-hash-note'));
  assert.ok(js.includes('Different revisions reported'));
});
