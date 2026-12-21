import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {modelHtml, modelView, escapeHtml} from '../lib/views.mjs';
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
  assert.doesNotMatch(html,/class="hero"/);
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
