import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {gzipSync} from 'node:zlib';
import {modelHtml, modelView, modelJsonLd, escapeHtml} from '../lib/views.mjs';
import handler from '../endpoints/page.js';

// The app shell, trimmed to the tags a model page replaces.
const shell = `<title>Swarm Finder</title>
<meta name="description" content="old">
<link rel="canonical" href="https://swarm.qcai.uk/">
<meta property="og:title" content="old">
<meta property="og:description" content="old">
<meta property="og:url" content="old">
<meta name="twitter:title" content="old">
<meta name="twitter:description" content="old">
<meta property="og:image" content="old">
<meta property="og:image:alt" content="old">
<meta name="twitter:image" content="old">
<meta name="twitter:image:alt" content="old">
<section class="hero" id="hero"><h1 id="heroTitle">x</h1></section>
<h2 id="results" tabindex="-1">Results</h2>
<p id="intro"></p>`;

test('a model page names the model in its head and uses the shared model card',()=>{
  const html=modelHtml(shell,'meta-llama/Llama-3.1-8B');
  assert.match(html,/<title>meta-llama\/Llama-3\.1-8B torrents \| Swarm Finder<\/title>/);
  assert.match(html,/rel="canonical" href="https:\/\/swarm\.qcai\.uk\/model\/meta-llama%2FLlama-3\.1-8B"/);
  assert.match(html,/og:image" content="https:\/\/swarm\.qcai\.uk\/og-model-1200x630\.png"/);
  assert.match(html,/twitter:image" content="https:\/\/swarm\.qcai\.uk\/og-model-1200x630\.png"/);
  assert.match(html,/<h1 id="results"[^>]*>meta-llama\/Llama-3\.1-8B<\/h1>/);
  assert.match(html,/class="hero"/);
  assert.match(html,/<p class="hero-title">x<\/p>/);
  assert.doesNotMatch(html,/content="old"/);
});

test('a model name is escaped in the head, never interpreted',()=>{
  const html=modelHtml(shell,'evil<script>&\'');
  assert.doesNotMatch(html,/<script>/);
  assert.match(html,/evil&lt;script&gt;&amp;&#39;/);
  // The canonical and og:url stay usable URLs of the model page.
  assert.match(html,/href="https:\/\/swarm\.qcai\.uk\/model\/evil%3Cscript%3E%26/);
});

test('an empty or oversized name serves the shell unchanged',()=>{
  assert.equal(modelHtml(shell,'   '),shell);
  assert.equal(modelHtml(shell,'x'.repeat(201)),shell);
});

test('modelView trims and caps the name the same way as search',()=>{
  assert.equal(modelView('  Qwen2.5  ').title,'Qwen2.5 torrents | Swarm Finder');
  const capped=modelView('x'.repeat(250));
  assert.ok(capped.title.startsWith('x'.repeat(200)));
});

test('the page handler redirects a bare or oversized name to the home page',async()=>{
  const res=[];
  const mock={statusCode:0,setHeader:(k,v)=>res.push(k+':'+v),end:(b)=>{res.body=b;}};
  await handler({method:'GET',url:'/?name='},mock);
  assert.equal(mock.statusCode,302);
  assert.ok(res.includes('location:/'));
  await handler({method:'GET',url:'/?name='+encodeURIComponent('x'.repeat(201))},mock);
  assert.equal(mock.statusCode,302);
  await handler({method:'POST',url:'/?name=x'},mock);
  assert.equal(mock.statusCode,405);
});

test('the page handler serves the bundled shell with the model head',async()=>{
  const cwd=process.cwd();
  process.chdir('/tmp');
  const {writeFileSync,rmSync}=await import('node:fs');
  writeFileSync('page.html',shell);
  try {
    const res=[];
    const mock={statusCode:0,setHeader:(k,v)=>res.push(k+':'+v),end:(b)=>{res.body=b;}};
    await handler({method:'GET',url:'/?name='+encodeURIComponent('org/model')},mock);
    assert.equal(mock.statusCode,200);
    assert.match(res.body,/<title>org\/model torrents \| Swarm Finder<\/title>/);
    assert.match(res.body,/og-model-1200x630\.png/);
    assert.ok(res.some(x=>x.startsWith('cache-control:')));
  } finally {
    rmSync('page.html');
    process.chdir(cwd);
  }
});

// ---- structured data: JSON-LD on model pages ----

// A tiny snapshot fixture so the handler tests resolve data hermetically, never
// over the network. One site feed, one pack, one model: org/model.
const INFO='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const observed=Date.now()-60000;
const feedRow={site:'nostrface',repo:'org/model',title:'org/model',infohash:INFO,
  magnet:'magnet:?xt=urn:btih:'+INFO+'&tr='+encodeURIComponent('udp://tracker.example:6969/announce'),
  seeders:5,leechers:2,sizeBytes:5242880,quant:'Q4_K_M',license:'mit',
  observedAt:observed,fetchedAt:observed};
{
  const {writeFileSync}=await import('node:fs');
  writeFileSync('/tmp/sf-model-page-snapshot.json.gz',
    gzipSync(JSON.stringify({nostrface:{fetchedAt:observed,rows:[feedRow]}})));
  process.env.SWARM_SNAPSHOT='/tmp/sf-model-page-snapshot.json.gz';
}

test('modelJsonLd publishes one Dataset with a DataDownload per pack',()=>{
  const item={repo:'Qwen/Qwen4-35B-A3B',license:'apache-2.0',packs:[
    {repo:'Qwen/Qwen4-35B-A3B',hash:'c342de23c6591cf6c28023815945c5b84faf374a',quant:'BF16',spec:'',
      sizeBytes:113675734170,seeders:44,leechers:9,checked:observed,
      magnet:'magnet:?xt=urn:btih:c342de23c6591cf6c28023815945c5b84faf374a',
      sites:[{site:'openface'},{site:'nostrface'}],dht:{peers:58,at:observed}}]};
  const raw=modelJsonLd('Qwen/Qwen4-35B-A3B',item,observed);
  assert.ok(raw,'expected JSON-LD for a model with packs');
  const data=JSON.parse(raw);
  assert.equal(data['@type'],'Dataset');
  assert.equal(data.name,'Qwen/Qwen4-35B-A3B');
  assert.equal(data.license,'apache-2.0');
  assert.deepEqual(data.keywords,['BF16']);
  assert.equal(data.creator.name,'Qwen');
  assert.equal(data.dateModified,new Date(observed).toISOString());
  assert.equal(data.distribution.length,1);
  const d=data.distribution[0];
  assert.equal(d['@type'],'DataDownload');
  assert.equal(d.identifier,'c342de23c6591cf6c28023815945c5b84faf374a');
  assert.equal(d.encodingFormat,'application/x-bittorrent');
  assert.match(d.contentUrl,/^magnet:\?xt=urn:btih:c342de23c6591cf6c28023815945c5b84faf374a/);
  assert.equal(d.seeders,44);
  assert.equal(d.leechers,9);
  assert.equal(d.dhtPeers,58);
  assert.deepEqual(d.sources,['openface','nostrface']);
  assert.equal(d.contentSize,'113675734170');
});

test('modelJsonLd stays null without valid packs and can never close its own script',()=>{
  assert.equal(modelJsonLd('x',null,0),null);
  assert.equal(modelJsonLd('x',{packs:[]},0),null);
  assert.equal(modelJsonLd('x',{packs:[{hash:'not-a-hash'}]},0),null);
  // A hostile repo name must not break out of the script element.
  const item={repo:'evil</script>',packs:[{repo:'evil</script>',
    hash:INFO,magnet:'magnet:?xt=urn:btih:'+INFO,sites:[{site:'openface'}],seeders:1}]};
  const raw=modelJsonLd('evil</script>',item,0);
  assert.ok(!raw.includes('</script>'),'no literal close tag');
  assert.ok(raw.includes('\\u003c'),'angle brackets escaped');
  JSON.parse(raw); // escapes round-trip to valid JSON
});

test('the embedded model item can never close its own script element',()=>{
  const item={repo:'evil</script>',packs:[{repo:'evil</script>',
    hash:INFO,magnet:'magnet:?xt=urn:btih:'+INFO,sites:[{site:'openface'}],seeders:1}]};
  const body=modelHtml(shell,'evil</script>',{item,fetchedAt:0});
  assert.match(body,/<script type="application\/json" id="modelData">/);
  const raw=body.split('<script type="application/json" id="modelData">')[1].split('</script>')[0];
  assert.ok(!raw.includes('</script>'),'no literal close tag');
  assert.ok(raw.includes('\\u003c'),'angle brackets escaped');
  // The escapes round-trip: the client reads the original value back.
  const embed=JSON.parse(raw);
  assert.equal(embed.item.repo,'evil</script>');
  assert.equal(embed.fetchedAt,0);
});

test('the page handler embeds JSON-LD from the snapshot and omits it for unknown models',async()=>{
  const cwd=process.cwd();
  process.chdir('/tmp');
  const {writeFileSync,rmSync}=await import('node:fs');
  writeFileSync('page.html',shell);
  const serve=async name=>{
    const mock={statusCode:0,setHeader:()=>{},end:(b)=>{mock.body=b;}};
    await handler({method:'GET',url:'/?name='+encodeURIComponent(name)},mock);
    return mock.body;
  };
  try {
    const body=await serve('org/model');
    assert.match(body,/<script type="application\/ld\+json">/);
    const ld=JSON.parse(body.split('<script type="application/ld+json">')[1].split('</script>')[0]);
    assert.equal(ld.name,'org/model');
    assert.equal(ld['@type'],'Dataset');
    assert.equal(ld.distribution.length,1);
    assert.equal(ld.distribution[0].identifier,INFO);
    assert.equal(ld.distribution[0].seeders,5);
    // The same item rides as plain JSON so the first paint needs no fetch:
    // the client paints the model with the page (the CLS fix, 23 December 2026).
    assert.match(body,/<script type="application\/json" id="modelData">/);
    const embed=JSON.parse(body.split('<script type="application/json" id="modelData">')[1].split('</script>')[0]);
    assert.equal(embed.item.repo,'org/model');
    assert.equal(typeof embed.fetchedAt,'number');
    assert.equal(embed.item.packs.length,1);
    assert.equal(embed.item.packs[0].hash,INFO);
    const absent=await serve('org/absent');
    assert.doesNotMatch(absent,/ld\+json/);
    assert.doesNotMatch(absent,/id="modelData"/);
  } finally {
    rmSync('page.html');
    process.chdir(cwd);
  }
});
