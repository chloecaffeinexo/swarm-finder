import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const js=readFileSync(new URL('../public/listing.js',import.meta.url),'utf8');
function renderer(risk=false) {
  const source=js.slice(js.indexOf('function countNote('),js.indexOf('const narrow='));
  const context={risk,URLSearchParams,params:new URLSearchParams(),liveBaseline:null,openingBaseline:null,
    esc:s=>String(s??''),count:n=>String(n??'–'),bytes:n=>n ? '8 GiB' : '',
    age:()=>'',exact:()=>'',label:s=>s,linkOrText:(_url,name)=>name,
    watchButton:()=>'',watchPackButton:()=>'',voteCell:()=>'',packDetails:()=>''};
  vm.createContext(context);
  vm.runInContext(source,context);
  return context;
}

test('a last-known report is shown but kept out of the total',()=>{
  const pack={hash:'a'.repeat(40),quant:'Q4_K_M',sizeBytes:8,reportedSeeds:209,reportedLeechers:20,
    sites:[],contributions:[{source:'opentrackr',seeders:209,leechers:20,at:1,timeKind:'observation'}],
    lastKnown:[{source:'nostrface',seeders:258,leechers:83,at:2,timeKind:'observation'}]};
  const html=renderer().countTable(pack.contributions,pack);
  assert.match(html,/Total<\/th><td>209<\/td>/);
  assert.match(html,/Not counted · last known: nostrface 258 seeds/);
});

test('Browse uses reported totals and shows unavailable downloads as unknown',()=>{
  const html=renderer().row({repo:'org/model',seeders:5,reportedSeeds:19,packCount:2},true);
  assert.match(html,/data-reported="19" href="\/model\/org%2Fmodel"/);
  // Owner and model may use separate spans for responsive wrapping.
  const label=html.match(/<span class="repo-label">([\s\S]*?)<\/a>/)?.[1];
  assert.ok(label, 'model link has a visible repository label');
  assert.equal(label.replace(/<[^>]*>/g, ''), 'org/model');
  // A decorative, aria-hidden signal mark may precede a positive reported count.
  assert.match(html,/data-col="Seeders">(?:<svg class="seed-signal"[^>]*aria-hidden="true"[^>]*>.*?<\/svg>)?19/)
  assert.match(html,/class="seed-signal"/);
  assert.match(html,/data-col="Downloads">–/);
  assert.match(html,/data-col="Get torrent"/);
  assert.doesNotMatch(html,/data-col="Rate"/);
  assert.doesNotMatch(html,/aria-expanded|class="expanded"/);
});

test('model by-source disclosure reconciles every pack and keeps variants distinct',()=>{
  const a='a'.repeat(40), b='b'.repeat(40);
  const first={hash:a,quant:'Q4_K_M',sizeBytes:8,reportedSeeds:5,reportedLeechers:2,
    sites:[{revision:'abcdef1234567890',format:'GGUF'}],
    contributions:[{source:'openface',seeders:5,leechers:2}]};
  const second={...first,hash:b,spec:'v1.1',reportedSeeds:17,reportedLeechers:3,
    contributions:[{source:'pirateface',seeders:17,leechers:3}]};
  const html=renderer().details({repo:'org/model',reportedSeeds:22,reportedLeechers:5,packs:[first,second]}, {}, new Set());
  assert.match(html,/>By source</);
  assert.match(html,/22 reported seeds/);
  assert.match(html,/openface[\s\S]*pirateface|pirateface[\s\S]*openface/);
  assert.match(html,/Total<\/th><td>22<\/td><td>5/);
  assert.match(html,/Q4_K_M · GGUF · v1.1/);
  assert.ok(html.indexOf('id="torrent-'+b) < html.indexOf('id="torrent-'+a));
  assert.doesNotMatch(html,/Pack 1|Torrent 1|abcdef1234567890/);
});

test('At risk names the streak and targets the qualifying torrent',()=>{
  const hash='a'.repeat(40);
  const html=renderer(true).row({repo:'org/model',hash,seeders:0,reportedSeeds:200,leechers:0,packCount:1,
    trend:{direction:'falling',delta:-4},streak:5});
  assert.match(html,new RegExp('#torrent-'+hash));
  assert.match(html,/data-col="Seeders">0/);
  // Zero is a real report but gets no activity mark, and the digit stays the text.
  assert.doesNotMatch(html,/seed-signal/);
  assert.match(html,/↓ Falling/);
  assert.match(html,/data-col="Days at risk"[^>]*>5<span/);
  assert.match(html,/Consecutive days at two seeders or fewer/);
});
