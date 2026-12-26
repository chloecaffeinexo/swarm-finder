import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {views, viewHtml, modelHtml} from '../lib/views.mjs';
import {noticeScript} from '../tools/site-notice.mjs';

const read = file => readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
const home = read('index.html');
const site = 'https://swarm.qcai.uk';
const pages = new Map([['/',home],['/privacy',read('privacy.html')],['/docs',read('docs.html')] ]);
for (const [name, view] of Object.entries(views)) pages.set(view.path,viewHtml(home,name));

test('the static sitemap lists exactly the public page routes', () => {
  const urls = [...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(m=>m[1]);
  assert.deepEqual(urls.sort(), [...pages.keys()].filter(path=>!path.startsWith('/model/')).map(path=>site+path).sort());
});

pages.set('/model/Qwen%2FQwen4-35B-A3B',modelHtml(home,'Qwen/Qwen4-35B-A3B'));
for (const [path,html] of pages) test(path+' has a complete share card in the initial HTML', () => {
  const tag = key => {
    const matches = [...html.matchAll(new RegExp('<meta (?:property|name)="'+key+'" content="([^"]+)"','g'))];
    assert.equal(matches.length,1,key);
    return matches[0][1];
  };
  assert.equal(html.match(/<h1\b/g)?.length,1);
  assert.deepEqual([...html.matchAll(/<link rel="canonical" href="(.*?)"/g)].map(m=>m[1]),[site+path]);
  assert.equal(tag('og:url'),site+path);
  assert.equal(tag('twitter:card'),'summary_large_image');
  assert.equal(tag('twitter:site'),'@_QCAI');
  for (const name of ['title','description','image','image:alt']) assert.equal(tag('twitter:'+name),tag('og:'+name));
  const image = new URL(tag('og:image'));
  assert.equal(image.origin,site);
  const file = readFileSync(new URL('../public'+image.pathname,import.meta.url));
  assert.equal(file.toString('hex',0,8),'89504e470d0a1a0a');
  assert.equal(tag('og:image:type'),'image/png');
  assert.deepEqual([file.readUInt32BE(16),file.readUInt32BE(20)],[1200,630]);
  assert.deepEqual([tag('og:image:width'),tag('og:image:height')],['1200','630']);
});

test('snapshot summary escapes quantisations in the script-free model page',()=>{
  const html=modelHtml(home,'org/name',{item:{reportedSeeds:0,packs:[{hash:'a'.repeat(40),quant:'<img>'}]}});
  assert.match(html,/<noscript><p>1 torrent · 0 reported seeds · &lt;img&gt;<\/p>/);
});

test('opening counts are limited to the chosen model and old shared links still work',()=>{
  const js=read('listing.js');
  const src=js.slice(js.indexOf('function openingCount()'),js.indexOf('const openingBaseline='));
  const saved=JSON.stringify({href:'https://example.com/model/a',reported:'13',at:Date.now()});
  const run=(href,query='')=>vm.runInNewContext(src+';openingCount()',{
    model:'a',location:{href},params:new URLSearchParams(query),
    sessionStorage:{getItem:()=>saved,removeItem(){}}
  });
  assert.equal(run('https://example.com/model/a'),'13');
  assert.equal(run('https://example.com/model/b'),null);
  assert.equal(run('https://example.com/model/a?reported=0','reported=0'),'0');
});

test('the deployed banner script uses the selected notice without a late network request',()=>{
  const script=noticeScript();
  assert.ok(script.includes(JSON.stringify(JSON.parse(read('notices.json')))));
  assert.doesNotMatch(script,/fetch\(/);
});
