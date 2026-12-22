const el = id => document.getElementById(id);
import { evaluateAlerts } from '/alerts.mjs';
const modelMatch = location.pathname.match(/^\/model\/(.+)$/);
// The model identifier is URL-encoded in the path, including its slash when the
// repo carries one; the server page and this client agree on decodeURIComponent.
let model = '';
if (modelMatch) { try { model = decodeURIComponent(modelMatch[1]); } catch { model = modelMatch[1]; } }
const view = modelMatch ? 'model' : (location.pathname.slice(1) || 'browse');
const risk = view === 'at-risk';
const popular = view === 'popular';
const worth = view === 'worth-saving';
const sourcesView = view === 'sources';
const titles = { browse:'Model torrents', popular:'Popular models', 'at-risk':'At risk', 'worth-saving':'Worth saving', sources:'Sources' };
const params = new URLSearchParams(location.search);
const label = site => SITE_LABEL[site] || site;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n.toLocaleString('en-AU') : '–';
const format = new Intl.DateTimeFormat('en-AU',{day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
function exact(ms) {
  if (!ms || !Number.isFinite(new Date(ms).getTime())) return 'Time unknown';
  return format.format(new Date(ms));
}
function age(ms) {
  if (!ms) return 'Unknown';
  const m = Math.max(0,Math.floor((Date.now()-ms)/60000));
  return m<1 ? 'Just now' : m<60 ? m+' min ago' : m<1440 ? Math.floor(m/60)+' h ago' : Math.floor(m/1440)+' d ago';
}
function minutesAgo(ms) {
  if (!ms) return 'Unknown';
  const m = Math.max(0,Math.floor((Date.now()-ms)/60000));
  return m<1 ? 'Just now' : m+' min ago';
}
const siteOptions = Object.entries(SITE_LABEL).filter(([key])=>key!=='huggingface');
const columns = {repo:'Model',sizeBytes:'Size',seeders:'Seeders',leechers:'Leechers'};
const sortOptions = {
  '':view==='browse'?'Most viewed (24 h)':'Default order','repo.asc':'Name A–Z','repo.desc':'Name Z–A',
  'seeders.desc':'Most seeders','seeders.asc':'Fewest seeders',
  'leechers.desc':'Most leechers','leechers.asc':'Fewest leechers',
  'sizeBytes.desc':'Largest','sizeBytes.asc':'Smallest',
  'trackerCount.desc':'Most trackers','trackerCount.asc':'Fewest trackers',
  'checked.desc':'Latest check','checked.asc':'Oldest check',
  'activity.desc':'Most active'
};
function options(id,pairs) {
  for (const [key,value] of pairs) el(id).add(new Option(value,key));
  el(id).value=params.get(id) || '';
  if (el(id).selectedIndex<0) el(id).selectedIndex=0;
}
options('source',siteOptions);
options('availability',risk ? [['','No seeders'],['low','1–2 seeders']] :
  [['','Any availability'],['seeded','Seeded'],['magnet','Has magnet'],...popular?[]:[['zero','No seeders'],['unknown','Unknown or stale']]]);
options('sort',Object.entries(sortOptions));
// ---- saved controls: the last used sort and filters come back per view on this device.
// A URL that carries its own parameters always wins, so shared links stay exact. ----
const CONTROLS=['source','availability','license','quant','sizeMin','sizeMax','sort'];
const savedControls=()=>{try {return JSON.parse(localStorage.getItem('sf-controls')||'{}');}catch {return {};}};
const pendingSaved={};
if (![...params.keys()].length) {
  const saved=savedControls()[view] || {};
  for (const id of CONTROLS) {
    if (saved[id]==null) continue;
    el(id).value=saved[id];
    // Licence and quant options arrive with the first load, so a saved choice that
    // cannot land yet is retried when the facet lists are filled.
    if (el(id).tagName==='SELECT' && el(id).selectedIndex<0) {el(id).value=''; pendingSaved[id]=saved[id];}
  }
}
el('q').value=params.get('q') || '';
if (view==='model') {
  // The server page already names the model in the heading and title; the
  // catalogue controls do not apply to one model's page.
  el('controls').hidden=true;
  el('f').hidden=true;
} else {
  el('results').textContent=view==='browse'?'Results':titles[view];
  document.title=titles[view]+' | Swarm Finder';
}
document.querySelector('link[rel=canonical]').href='https://swarm.qcai.uk'+location.pathname;
document.querySelector('nav a[href="'+location.pathname+'"]')?.setAttribute('aria-current','page');
if (view!=='browse') {
  el('q').placeholder='Filter these models';
  el('f').querySelector('button').textContent='Filter';
}
if (worth) {
  // The Worth saving page mirrors Pirate Face's picks: no search, filters or pager.
  el('f').hidden=true;
  el('controls').hidden=true;
}
// The Sources route lands with the coverage list already open.
if (sourcesView) el('sources').open=true;
let page=Math.max(1,Number(params.get('page'))||1);
let query=el('q').value.trim();
let data,controller;
let announceTimer;
function sourceLinks(sites) {
  const names=[...new Set(sites.map(s=>label(s.site)))];
  return names.join(' + ');
}
// A pack's file list checked against the Hugging Face repository (the
// verification helpers): a quant pack carries a subset, so that is a healthy
// answer, while files that are not in the repo at all are the warning.
function verifyLine(v) {
  if (!v) return '';
  if (v.status==='match') return 'Files match the Hugging Face repo ('+count(v.packFiles)+' files)';
  if (v.status==='subset') return 'All '+count(v.packFiles)+' pack files are in the Hugging Face repo';
  return count(v.extraCount)+' of '+count(v.packFiles)+' pack files are not in the Hugging Face repo'+
    (v.extra && v.extra.length ? ' — e.g. <code>'+esc(v.extra[0])+'</code>' : '');
}
function sourceDetails(s) {
  const info=[s.spec,s.quant,s.fileCount ? count(s.fileCount)+' files' : '',bytes(s.sizeBytes),s.license,s.format].filter(Boolean);
  const title=s.origin || (s.gated ? 'Licence required' : s.site==='libreagi' ? 'Members only' :
    s.site==='huggingface' ? 'Files only' : s.site==='mistral' ? 'Publisher link' :
    s.site==='pirateface' && !s.listed ? 'No torrent listed' : '');
  const clock=s.site==='mistral' ? '' : s.fetchedAt ? 'Fetched '+exact(s.fetchedAt) : 'Fetch time unknown';
  const observation=s.observedAt && s.site!=='mistral'
    ? '<div>'+(s.site==='aiseedbank'?'Stats published ':'Tracker checked ')+exact(s.observedAt)+'</div>' : '';
  // Safety fields OpenFace publishes: Python files are the pickle-adjacent
  // loading risk; attestations and witnesses are positive signals.
  const safety=s.site==='openface'
    ? (s.hasPythonCode===true ? '<div><strong class="alert">Contains '+(s.pythonFiles ? count(s.pythonFiles)+' ':'')+
      'Python file'+(s.pythonFiles===1?'':'s')+' — code that can run when the weights load</strong></div>' :
      s.hasPythonCode===false ? '' : '')+
      ((s.attestations || s.verifiedWitnesses) ? '<div>'+count(s.attestations || 0)+' attestation'+(s.attestations===1?'':'s')+
      ' · '+count(s.verifiedWitnesses || 0)+' verified witnes'+(s.verifiedWitnesses===1?'s':'es')+'</div>' : '')
    : '';
  const pair=s.seeders==null && s.leechers==null ? 'No counts available' :
    count(s.seeders)+' seeders · '+(s.peers!=null ? count(s.peers)+' peers' : count(s.leechers)+' leechers');
  return `<div class="report">
    <div>${linkOrText(s.url,label(s.site))} <strong>${esc(title)}</strong>
    <div>${esc(info.join(' · '))}</div>
    ${s.torrentUrl ? linkOrText(s.torrentUrl,'Download .torrent') : ''}
    ${s.date ? '<div>Listed '+esc(new Date(s.date).toLocaleDateString('en-AU',{timeZone:'UTC'}))+'</div>':''}</div>
    <div>${pair}${s.completed!=null?'<div>'+count(s.completed)+' completed</div>':''}
    ${s.site==='drforbin'?'<div>opentrackr scrape only</div>':''}
    ${s.scrapeFailed?'<strong>Latest tracker check failed</strong>':''}
    ${s.termsName?'<div>'+esc(s.termsName)+'</div>':''}</div>
    <div>${clock}${observation}${safety}
    ${s.quantId?'<div>Quant ID <code>'+esc(s.quantId)+'</code></div>':''}
    ${s.verification?'<div>'+verifyLine(s.verification)+'</div>':''}
    ${s.revision?'<div>Revision <code>'+esc(s.revision)+'</code></div>':''}</div>
  </div>`;
}
// Icon buttons for the torrent row: the words live in the label and tooltip,
// so the row stays compact. A bell is watch, twin squares are copy, an arrow
// leaving a box hands off to the torrent app. Shapes follow the widely
// recognised stroke-icon set (Feather, MIT) so nothing needs explaining.
const ICON={
  bell:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
  bellOn:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="currentColor" stroke="none"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
  copy:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  open:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>'
};
function copyButton(text,title,context,icon) {
  return '<button class="copy'+(icon?' icon':'')+'" data-copy="'+esc(text)+'" aria-label="'+esc(title+' for '+context)+'"'+(icon?' title="'+esc(title)+'"':'')+'>'+(icon?ICON.copy:title)+'</button>';
}
function openButton(magnet,context,icon) {
  // A magnet: href lets the browser hand the link to the user's chosen torrent app.
  return '<a class="btn'+(icon?' icon':'')+'" href="'+esc(magnet)+'" aria-label="Open magnet for '+esc(context)+'"'+(icon?' title="Open magnet"':'')+'>'+(icon?ICON.open:'Open magnet')+'</a>';
}
function watchPackButton(hash) {
  const on=watchedPacks.has(hash.toLowerCase());
  return '<button type="button" class="watch-pack'+(on?' on':'')+'" data-watch-pack="'+esc(hash)+'" aria-pressed="'+on+
    '" aria-label="'+(on?'Unwatch torrent ':'Watch torrent ')+esc(hash.slice(0,9))+'" title="'+(on?'Unwatch torrent':'Watch torrent')+'">'+(on?ICON.bellOn:ICON.bell)+'</button>';
}
// ---- model feedback: one rating per model per person, ten seconds between models ----
let clientId;
try { clientId = localStorage.getItem('sf-voter'); } catch { clientId = null; }
if (!clientId) {
  clientId = crypto.randomUUID ? crypto.randomUUID()
    : 'xxxx xxxx xxxx xxxx xxxx'.replace(/x/g,()=>Math.floor(Math.random()*16).toString(16)).replace(/ /g,'');
  try { localStorage.setItem('sf-voter',clientId); } catch {}
}
let myVotes = {};
try { myVotes = JSON.parse(localStorage.getItem('sf-votes') || '{}'); } catch { myVotes = {}; }
let lastRating;
try { lastRating = JSON.parse(localStorage.getItem('sf-rating-at') || 'null'); } catch { lastRating = null; }
function saveVotes() {
  try {
    localStorage.setItem('sf-votes',JSON.stringify(myVotes));
    localStorage.setItem('sf-rating-at',JSON.stringify(lastRating));
  } catch {}
}
function voteCell(repo,votes) {
  const mine = myVotes[repo];
  const button = (dir,glyph) => '<button class="vote '+(mine===dir?'mine':'')+'" data-rate="'+dir+
    '" data-repo="'+esc(repo)+'" data-up="'+(votes?.up||0)+'" data-down="'+(votes?.down||0)+
    '" aria-label="Rate '+esc(repo)+' '+(dir==='up'?'good':'bad')+
    '"'+(mine?' disabled':'')+'>'+glyph+' '+(dir==='up'?count(votes?.up||0):count(votes?.down||0))+'</button>';
  return '<span class="votes">'+button('up','▲')+button('down','▼')+'</span>';
}
function paintVotes(repo,votes) {
  for (const b of document.querySelectorAll('.vote[data-repo="'+CSS.escape(repo)+'"]')) {
    const dir=b.dataset.rate;
    if (votes) { b.dataset.up=votes.up||0; b.dataset.down=votes.down||0; }
    b.disabled=Boolean(myVotes[repo]);
    b.classList.toggle('mine',myVotes[repo]===dir);
    b.textContent=(dir==='up'?'▲ ':'▼ ')+count(dir==='up'?+b.dataset.up:+b.dataset.down);
  }
}
function noteRate(message) {
  el('copyStatus').textContent=message;
  clearTimeout(noteRate.timer);
  noteRate.timer=setTimeout(()=>{el('copyStatus').textContent='';},2500);
}
async function handleRate(btn) {
  const repo=btn.dataset.repo, dir=btn.dataset.rate;
  if (myVotes[repo]) return noteRate('You already rated this model.');
  if (lastRating && lastRating.repo!==repo && Date.now()-lastRating.at<10000) {
    const wait=Math.ceil(10-(Date.now()-lastRating.at)/1000);
    return noteRate('Wait '+wait+'s before rating another model.');
  }
  for (const b of document.querySelectorAll('.vote[data-repo="'+CSS.escape(repo)+'"]')) b.disabled=true;
  try {
    const res=await fetch('/api/vote',{method:'POST',
      headers:{'content-type':'application/json'},
      body:JSON.stringify({repo,vote:dir,client:clientId})});
    const body=await res.json().catch(()=>null);
    if (res.status===409) {
      myVotes[repo]=body?.rated || dir;
      lastRating={repo,at:Date.now()};
      saveVotes();
      noteRate('You already rated this model.');
    } else if (!res.ok) {
      noteRate(body?.retryAfter ? 'Wait '+body.retryAfter+'s before rating another model.'
        : body?.error==='rate limit' ? 'Too many ratings from this network this hour.'
        : 'Rating failed. Select Refresh and try again.');
    } else {
      myVotes[repo]=dir;
      lastRating={repo,at:Date.now()};
      saveVotes();
      noteRate('Rated. Thanks.');
    }
    if (body && Number.isFinite(body.up)) paintVotes(repo,body);
    else paintVotes(repo);
  } catch {
    paintVotes(repo);
    noteRate('Rating failed. Select Refresh and try again.');
  }
}

// ---- watchlist: models starred on this device. It lives in localStorage only, so no
// request, log or account can follow what a visitor watches. Export and import move it
// between browsers; the two site domains keep separate lists because storage is per origin. ----
let watches;
try { watches=new Set(JSON.parse(localStorage.getItem('sf-watch')||'[]').filter(x=>typeof x==='string')); }
catch { watches=new Set(); }
let watchedPacks;
try { watchedPacks=new Set(JSON.parse(localStorage.getItem('sf-watch-packs')||'[]').filter(x=>typeof x==='string' && /^[a-f0-9]{40}$|^[a-f0-9]{64}$/i.test(x)).map(x=>x.toLowerCase())); }
catch { watchedPacks=new Set(); }
const saveWatches=()=>{try {localStorage.setItem('sf-watch',JSON.stringify([...watches]));localStorage.setItem('sf-watch-packs',JSON.stringify([...watchedPacks]));}catch {}};
// Watched-model alerts (browser-only, 22 December 2026): no accounts, no push
// server, no syncing. The page checks while it is open and the service worker
// only displays; the triggers are a seeder trend falling across two or more
// consecutive days, and no fresh seeder observation for over a day.
let alertsOn=false;
try { alertsOn=localStorage.getItem('sf-alerts')==='1'; } catch {}
let alertLog={};
try { alertLog=JSON.parse(localStorage.getItem('sf-watch-alerts')||'{}'); } catch {}
const saveAlertLog=()=>{try{localStorage.setItem('sf-watch-alerts',JSON.stringify(alertLog));}catch{}};
function syncAlertsButton() {
  const b=el('watchAlerts'); if (!b) return;
  const on=alertsOn && typeof Notification!=='undefined' && Notification.permission==='granted';
  b.textContent=on?'Alerts on':'Alerts';
  b.classList.toggle('on',on);
  b.setAttribute('aria-pressed',String(!!on));
}
async function toggleAlerts() {
  if (alertsOn) { alertsOn=false; }
  else {
    if (typeof Notification==='undefined') { noteRate('This browser does not support notifications.'); return; }
    if (Notification.permission!=='granted') {
      const granted=await Notification.requestPermission();
      if (granted!=='granted') { noteRate('Notifications were not allowed. Enable them for this site to use alerts.'); return; }
    }
    alertsOn=true;
  }
  try{localStorage.setItem('sf-alerts',alertsOn?'1':'0');}catch{}
  syncAlertsButton();
  if (alertsOn) checkWatchAlerts();
}
async function checkWatchAlerts() {
  if (!alertsOn || typeof Notification==='undefined' || Notification.permission!=='granted' || !watches.size) return;
  const today=new Date().toISOString().slice(0,10);
  const notes=[];
  for (const repo of [...watches].slice(0,25)) {
    let item=null, history=null;
    try {
      const res=await fetch('/api/catalog?q='+encodeURIComponent(repo),{signal:AbortSignal.timeout(9000)});
      const data=await res.json();
      item=(data.items||[]).find(i=>String(i.repo||'').toLowerCase()===repo.toLowerCase());
      const hres=await fetch('/api/history?repo='+encodeURIComponent(repo),{signal:AbortSignal.timeout(9000)});
      if (hres.ok) history=await hres.json();
    } catch { continue; }
    for (const a of evaluateAlerts(history,item)) {
      const log=alertLog[repo] ||= {};
      if (log[a.type]===today) continue;
      log[a.type]=today;
      notes.push(a.type==='falling'
        ? {title:repo+' is fading',body:'Seeders have fallen '+count(a.days)+' days running: '+count(a.from)+' down to '+count(a.to)+'.',tag:'swarm-'+repo+'-falling'}
        : {title:repo+' has gone quiet',body:'No fresh seeder observation for over a day; the sources may have stopped reporting it.',tag:'swarm-'+repo+'-stale'});
    }
  }
  saveAlertLog();
  if (!notes.length) return;
  const reg=await navigator.serviceWorker?.getRegistration?.().catch(()=>null);
  for (const n of notes) {
    if (reg) reg.showNotification(n.title,{body:n.body,tag:n.tag,icon:'/favicon.png',data:{url:'/'}});
    else new Notification(n.title,{body:n.body,tag:n.tag});
  }
}
const isWatched=item=>watches.has(item.repo) || (item.packs||[]).some(p=>p.hash && watchedPacks.has(p.hash.toLowerCase()));
function watchButton(repo) {
  const on=watches.has(repo);
  return '<button class="watch'+(on?' on':'')+'" data-watch="'+esc(repo)+'" aria-pressed="'+on+
    '" aria-label="'+(on?'Unwatch ':'Watch ')+esc(repo)+'" title="'+(on?'Unwatch':'Watch this model')+'">'+(on?'★':'☆')+'</button>';
}
function syncWatchButtons(repo) {
  for (const b of document.querySelectorAll('.watch[data-watch="'+CSS.escape(repo)+'"]')) {
    const on=watches.has(repo);
    b.classList.toggle('on',on);
    b.textContent=on?'★':'☆';
    b.setAttribute('aria-pressed',String(on));
    b.setAttribute('aria-label',(on?'Unwatch ':'Watch ')+repo);
    b.title=on?'Unwatch':'Watch this model';
  }
  const box=el('watchCount');
  if (box) box.textContent=watches.size || watchedPacks.size ? watches.size+' models, '+watchedPacks.size+' torrents watched' : '';
}
function exportWatches() {
  if (!watches.size && !watchedPacks.size) return noteRate('Nothing watched yet. Star a model or torrent first.');
  const payload=JSON.stringify({version:2,exported:new Date().toISOString(),watches:[...watches].sort(),packs:[...watchedPacks].sort()});
  if (!navigator.clipboard?.writeText) return window.prompt('Copy your watchlist',payload);
  navigator.clipboard.writeText(payload).then(
    ()=>noteRate('Watchlist copied ('+watches.size+' models, '+watchedPacks.size+' torrents).'),
    ()=>window.prompt('Copy your watchlist',payload));
}
function importWatches() {
  const text=window.prompt('Paste a Swarm Finder watchlist export');
  if (!text) return;
  try {
    const parsed=JSON.parse(text);
    const list=Array.isArray(parsed) ? parsed : parsed?.watches;
    const packs=Array.isArray(parsed) ? [] : parsed?.packs || [];
    if (!Array.isArray(list) || !list.every(x=>typeof x==='string' && x) || !Array.isArray(packs) || !packs.every(x=>typeof x==='string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(x))) throw 0;
    const before=watches.size+watchedPacks.size;
    for (const repo of list) watches.add(repo);
    for (const hash of packs) watchedPacks.add(hash.toLowerCase());
    saveWatches(); syncWatchButtons(); render();
    noteRate('Imported. '+(watches.size+watchedPacks.size-before)+' new entries.');
  } catch { noteRate('That is not a watchlist export.'); }
}
function clearWatches() {
  if ((!watches.size && !watchedPacks.size) || !window.confirm('Clear the watchlist saved on this device?')) return;
  watches.clear(); watchedPacks.clear(); saveWatches(); syncWatchButtons(); render();
}
el('watchExport').onclick=exportWatches;
el('watchImport').onclick=importWatches;
el('watchClear').onclick=clearWatches;
el('watched').onchange=()=>render();

// One pack's full detail: every listing of that exact swarm compared side by side.
function packDetails(item) {
  const {repo,hash,sites,trackers,magnet}=item;
  const v2=sites.find(s=>s.infohashV2)?.infohashV2;
  const trackersList=trackers.map(t=>'<div><code>'+esc(t)+'</code></div>').join('');
  const scrape=sites.find(s=>s.site==='opentrackr');
  const direct=scrape?'<p>Direct opentrackr check · '+count(scrape.seeders)+' seeders · '+count(scrape.leechers)+' leechers · '+exact(scrape.observedAt)+'</p>':'';
  const reports=sites.flatMap(s=>(s.trackerReports || []).map(t=>
    '<div class="tracker"><code>'+esc(t.tracker)+'</code><span>'+
    (t.seeders==null && t.leechers==null ? 'No response' :
    count(t.seeders)+' seeders · '+count(t.leechers)+' leechers · '+count(t.completed)+' completed')+'</span></div>')).join('');
  const client=magnet ? '# '+repo+'\n'+magnet+(trackers.length?'\n\n# Trackers\n'+trackers.join('\n'):'') : '';
  return sites.map(sourceDetails).join('')+
    (hash?'<div>Infohash <code>'+esc(hash)+'</code></div>':'')+
    (v2 && hash?.length===40?'<div>v2 <code>'+esc(v2)+'</code></div>':'')+
    '<div class="actions">'+(client?copyButton(client,'Copy client text',repo):'')+

    (hash?copyButton(hash,'Copy hash',repo):'')+
    (sites.some(s=>s.repo) ? linkOrText('https://huggingface.co/'+repo,'Hugging Face'):'')+
    (item.request?'<button data-ask="'+esc(askUrl(repo))+'">Request on Pirate Face</button>':'')+'</div>'+
    (trackersList || reports || direct ? '<details><summary>Tracker details</summary>'+direct+
      (trackersList?'<p>Listed in this magnet</p>'+trackersList:'')+
      (reports?'<p>AI Seedbank tracker reports</p>'+reports:'')+'</details>' :
      magnet?'<p>No trackers listed. This magnet uses DHT.</p>':'');
}
// Keep the magnet beside its pack even when the source reports are closed.
// The model page's own explanation of its numbers, collapsed by default so it
// never adds height to the page but is one keyboard focus away.
function legendBlock() {
  return '<details class="legend"><summary>Reading this page</summary><div>'+
    '<p><strong>Seeders and leechers</strong> come from tracker scrapes: seeders have the whole '+
    'torrent, leechers are downloading it. A dash means unknown. A check older than an hour is '+
    'marked <strong>Stale</strong>.</p>'+
    '<p><strong>DHT estimate</strong> counts the distinct peers that answered holding this '+
    'swarm in the DHT. It is measured about once a day, separate from the tracker counts and '+
    'never added to them, and it disappears after 48 hours without a fresh measurement.</p>'+
    '<p><strong>The trend</strong> is this site\'s own observation: the best known seeder count '+
    'per UTC day, drawn over the last seven days and kept for thirty. Direction needs two days '+
    'of observation before it says anything.</p>'+
    '<p><strong>Files vs Hugging Face</strong> compares the pack\'s file list with the model\'s '+
    'repository: a full match, a healthy subset, or files that are not in the repo. No line '+
    'means there is no file list to compare.</p>'+
    '<p><strong>At risk</strong> means every seeder report in the last six hours showed zero '+
    'seeders, or only one or two where the low filter is on.</p>'+
    '</div></details>';
}
function details(item) {
  const packs=item.packs.map((p,i)=>{
    const state=p.current===0 ? 'No seeders' : [1,2].includes(p.current) ? 'At risk' : '';
    const unique=values=>[...new Set(values.filter(v=>typeof v==='string' && v.trim()))];
    const quants=unique([p.quant,...p.sites.map(s=>s.quant)]);
    // A bundle pack holds the whole repository: every quantisation it offers,
    // counted from the HF tree at the exact revision the torrent was cut from.
    const quantLabel=quants.length?quants.join(' / ')+(quants.length>1?' (source labels differ)':'')
      :p.quantBundle?`All ${p.quantBundle} quantisations (repo bundle)`:'Quantisation unknown';
    const revisions=unique(p.sites.map(s=>s.revision));
    const formats=unique(p.sites.map(s=>s.format));
    const info=[quantLabel,
      formats.join(' / '),bytes(p.sizeBytes) || 'Size unknown',
      revisions.length?'Revision '+revisions.map(r=>r.length>12?r.slice(0,12)+'…':r).join(' / ')+(revisions.length>1?' (source labels differ)':''):'',
      p.hash?'Hash '+p.hash.slice(0,9):''].filter(Boolean);
    // A pack-level warning when any source of this pack reports Python code:
    // the model page's badge for the pickle-adjacent loading risk (fix 12).
    const python=p.sites.some(s=>s.hasPythonCode===true);
    const pyNote=python?'<span class="alert"> · Python files inside</span>':'';
    return `<div class="packblock">
      <details>
        <summary><strong>${esc(info.join(' · '))}</strong>${pyNote}
          <span class="health">${count(p.seeders)} seeders · ${count(p.leechers)} leechers ·
          <span class="${p.stale?'old':''}">${p.stale?'Stale · ':''}${age(p.checked)}</span>
          ${p.dht?'<span title="Distinct peers that answered holding this swarm in the DHT, measured daily"> · DHT estimate '+count(p.dht.peers)+' peers</span>':''}
          <span class="alert">${state}</span> · ${esc(sourceLinks(p.sites))} · Details &amp; hashes</span></summary>
        ${packDetails(p)}
      </details>
      <div class="rowButtons">${p.hash ? watchPackButton(p.hash) : ''}${torrentAction(p)}</div>
    </div>`;
  }).join('');
  const sources=sourceLinks(item.packs.flatMap(p=>p.sites));
  // Pirate Face lineage: this model's quants, finetunes and modified variants,
  // with the most-seeded of each group linked to their own pages.
  const familyBlock=item.family?(() => {
    const groups=[['quants','Quants'],['derived','Finetunes'],['modified','Modified']];
    const rows=groups.filter(([k])=>item.family[k] && item.family[k].total>0).map(([k,label]) => {
      const g=item.family[k];
      const links=g.top.map(t=>'<a href="/model/'+encodeURIComponent(t.repo)+'">'+esc(t.repo.split('/').pop())+'</a>'+(t.seeders!=null?' <span class="health">'+count(t.seeders)+' seeders</span>':'')).join(', ');
      return '<div><strong>'+label+': '+count(g.total)+'</strong>'+(g.seeded?' <span class="health">'+count(g.seeded)+' seeded</span>':'')+(links?'<div class="detail-note">'+links+'</div>':'')+'</div>';
    }).join('');
    return rows?'<section class="family"><h2>Family</h2>'+rows+'<p class="detail-note">Variants quantised, finetuned or modified from this model, from Pirate Face\'s lineage.</p></section>':'';
  })():'';
  return '<div class="detail-heading"><span>Sources: '+esc(sources || 'Unknown')+'</span><span>'+watchButton(item.repo)+' Watch model</span></div>'+
    '<p class="detail-note">Choose a torrent below to compare sources and file details. Different hashes may contain the same model files.</p>'+packs+familyBlock+legendBlock()+'<div class="rating">Rate this model '+voteCell(item.repo,item.votes)+'</div>';
}
function torrentAction(item) {
  const {repo,hash,sites,magnet}=item;
  const target=sites.find(s=>s.torrentUrl) || sites[0];
  const context=repo+' '+(hash||'').slice(0,9);
  return magnet ? copyButton(magnet,'Copy magnet',context,true)+openButton(magnet,context,true) :
    item.request && target.site==='huggingface' ? '<button data-ask="'+esc(askUrl(repo))+'">Request listing</button>' :
    linkOrText(target.torrentUrl || target.url,target.torrentUrl?'.torrent':target.gated?'Licence':target.site==='libreagi'?'Members only':target.site==='huggingface'?'Files':'View source','btn');
}
function row(item) {
  const {repo,seeders,leechers,checked,stale}=item;
  const text=seeders===0 ? 'No seeders' : seeders>0 && seeders<3 ? 'At risk' : '';
  // The server attaches the seven-day direction on At risk rows; the words
  // carry the meaning, the colour only echoes them, as with the ping dots.
  let trendText='';
  if (item.trend) {
    const dir=item.trend.direction;
    const label=dir==='rising'?'↑ Rising':dir==='falling'?'↓ Falling':'→ Steady';
    const note=item.trend.delta ? 'Seeders '+(item.trend.delta>0?'up ':'down ')+
      'by '+count(Math.abs(item.trend.delta))+' over the last 7 days' : 'No seeder change over the last 7 days';
    trendText='<small class="trend '+dir+'" title="'+esc(note)+'">'+label+'</small>';
  }
  // Consecutive days at two seeders or fewer: the difference between a fresh
  // drop and a week-long decline. Words, never colour alone.
  if (item.streak) trendText+='<small class="trend" title="Consecutive days at two seeders or fewer"> · '+
    count(item.streak)+(item.streak===1?' day':' days')+' at risk</small>';
  return `<tr class="entry">
    <td class="identity"><a class="disclose" href="/model/${encodeURIComponent(repo)}">${esc(repo)}</a>
    ${item.packCount>1?'<span class="variant-count">'+count(item.packCount)+' torrents</span>':''}
    </td>
    <td><span class="mobile">Size</span>${esc(bytes(item.sizeBytes) || '–')}</td>
    <td class="seeds"><span class="mobile">Seeders</span><strong>${count(seeders)}</strong>${stale?'<small class="old" title="'+esc(checked?'Last checked '+exact(checked):'Check time unknown')+'">Stale</small>':text?'<small class="alert">'+text+'</small>':''}${trendText}</td>
    <td class="leeches"><span class="mobile">Leechers</span>${count(leechers)}</td>
    </tr>`;
}
const narrow=matchMedia('(max-width:680px)');
function sizeControls() {
  if (view==='browse') el('q').placeholder=narrow.matches?'Search models':'Search models, owner/name or infohash';
}
for (const id of ['toggleFilters','toggleTools']) {
  const button=el(id);
  button.onclick=()=>{
    const panel=el(button.getAttribute('aria-controls'));
    panel.hidden=!panel.hidden;
    button.setAttribute('aria-expanded',String(!panel.hidden));
  };
}
narrow.addEventListener('change',sizeControls);
sizeControls();

// ---- Worth saving: Pirate Face's picks, this site's layout ----
function renderWorth() {
  const {sections,meta}=data;
  const pf='https://pirateface.co/';
  const getTorrent=r => r.magnet ? copyButton(r.magnet,'Copy magnet',r.repo,true)+openButton(r.magnet,r.repo,true) :
    linkOrText(pf+r.repo, r.gated ? 'Licence' : 'View on Pirate Face','btn');
  const cells=(r,cellsIn) => '<tr>'+cellsIn.map(cell =>
    '<td'+(cell.col==='Model'?' class="identity"':'')+' data-col="'+esc(cell.col)+'">'+cell.html+'</td>').join('')+'</tr>';
  // These links are built locally from an encoded repository name. Remote URLs
  // still go through safeHref.
  const model=r => '<a class="disclose" href="/model/'+encodeURIComponent(r.repo)+'">'+esc(r.name || r.repo)+'</a>';
  const tables=[
    {key:'historic',title:'Historic models',sr:'Pirate Face\'s historic shortlist',
      credit:'Shortlist by Pirate Face, read from their Worth rescuing page every cycle.',
      head:['Model','Downloads','Size','Seeders','Get torrent','Rate'],
      row:r=>cells(r,[
        {col:'Model',html:model(r)},
        {col:'Downloads',html:count(r.downloads)},
        {col:'Size',html:esc(bytes(r.sizeBytes) || '–')},
        {col:'Seeders',html:count(r.seeders)},
        {col:'Get torrent',html:getTorrent(r)},
        {col:'Rate',html:voteCell(r.repo,r.votes)}])},
    {key:'ranking',title:'Ranked by capability',sr:'Artificial Analysis ranking as shown on Pirate Face',
      credit:'Intelligence Index'+(meta.indexVersion?' v'+esc(meta.indexVersion):'')+
        ' by Artificial Analysis, the same ranking Pirate Face\'s page shows.',
      head:['#','Model','Index','Size','Seeders','Get torrent','Rate'],
      row:r=>cells(r,[
        {col:'Rank',html:count(r.rank)},
        {col:'Model',html:model(r)},
        {col:'Index',html:r.score==null?'–':esc(String(Math.round(r.score*10)/10))},
        {col:'Size',html:esc(bytes(r.sizeBytes) || '–')},
        {col:'Seeders',html:count(r.seeders)},
        {col:'Get torrent',html:getTorrent(r)},
        {col:'Rate',html:voteCell(r.repo,r.votes)}])},
    {key:'needs',title:'Needs seeders',sr:'Models being downloaded with no seeders',
      credit:'Models people are downloading with no seeders, listed by Pirate Face.',
      head:['Model','Downloading','Size','Get torrent','Rate'],
      row:r=>cells(r,[
        {col:'Model',html:model(r)},
        {col:'Downloading',html:count(r.downloading)},
        {col:'Size',html:esc(bytes(r.sizeBytes) || '–')},
        {col:'Get torrent',html:getTorrent(r)},
        {col:'Rate',html:voteCell(r.repo,r.votes)}])},
  ];
  el('out').innerHTML=tables.map(t => {
    const rows=sections[t.key] || [];
    return '<section class="pick"><h2>'+esc(t.title)+'</h2><p class="credit">'+esc(t.credit)+
      ' Mirrored '+minutesAgo(meta.fetchedAt)+'.</p>'+
      (rows.length ? '<table><caption class="sr">'+esc(t.sr)+'. A dash means unknown.</caption><thead><tr>'+
        t.head.map(h=>'<th scope="col" data-col="'+esc(h)+'">'+esc(h)+'</th>').join('')+
        '</tr></thead><tbody>'+rows.map(t.row).join('')+'</tbody></table>'
        : '<p class="empty">Nothing in this section right now.</p>')+'</section>';
  }).join('')+
    (meta.failed?'<p class="empty">Pirate Face\'s picks could not be re-read this cycle. This is the last successful mirror.</p>':'');
}

// Licence and quant options come from the catalogue's own facets, plus Unknown for
// packs that carry no label. Rebuilt only when the facet list itself changes, so an
// open select never reorders mid-interaction.
function fillFacets(id,anyLabel,values) {
  const select=el(id);
  const wanted=[['',anyLabel],...values.map(v=>[v,v]),['unknown','Unknown']];
  const current=[...select.options].map(o=>o.value);
  if (current.join('\n')===wanted.map(w=>w[0]).join('\n')) return;
  const keep=select.value;
  select.length=0;
  for (const [value,text] of wanted) select.add(new Option(text,value));
  if (pendingSaved[id]!=null) {
    select.value=pendingSaved[id];
    if (select.selectedIndex>=0) delete pendingSaved[id]; else select.value='';
  } else if ([...select.options].some(o=>o.value===keep)) select.value=keep;
}

function render() {
  const {total,items,sort,dir,sources,pings,partial,lastFetch,mirror,degraded}=data;
  page=data.page;
  if (data.licenses) fillFacets('license','Any licence',data.licenses);
  if (data.quants) fillFacets('quant','Any quant',data.quants);
  // Watched-only is a device-side view of the page already fetched: the server never
  // learns what is watched, so it cannot paginate by watchlist.
  const onlyWatched=!worth && el('watched').checked;
  // Keep original indices for the detail panel and view counter after filtering.
  const shown=(items||[]).map(item=>onlyWatched && !isWatched(item) ? '' : row(item)).filter(Boolean);
  syncWatchButtons();
  el('status').textContent=worth ? 'Pirate Face\'s picks, mirrored'
    : onlyWatched ? count(shown.length)+' watched on this page · '+count(items.length)+' listed here'
    : total ? count((page-1)*50+1)+'–'+count((page-1)*50+items.length)+' of '+count(total)+' models' : 'No matches';
  const active=CONTROLS.filter(id=>id!=='sort' && el(id).value).length;
  el('toggleFilters').textContent='Filters'+(active?' ('+active+')' : '');
  el('toggleTools').textContent=onlyWatched?'Watched only · Export':'Watchlist & export';
  if (!worth) el('intro').textContent=popular ? 'Ranked by the busiest torrent of each model: seeders plus leechers from one recent report. Only complete reports from the last hour qualify.' :
    risk ? (el('availability').value==='low'?'A torrent reported one or two seeders':'No seeder reported for a torrent in the last six hours')+'. Other torrents of the same model may still be seeded.' :
    sourcesView ? 'Every torrent site this catalogue reads, with live coverage, last-check times and whether each site answered the last ping. The catalogue below is what they produce together.' : 'Size and counts belong to the leading torrent. Open a model to compare its torrents.';
  const failures=sources.filter(s=>s.failed || s.failedScrapes || (s.site==='opentrackr' && s.partial) || (s.fetchedAt && Date.now()-s.fetchedAt>1800000));
  el('freshness').innerHTML=(Date.now()-lastFetch>1800000?'<strong class="alert">Overdue · </strong>':'')+
    'Last successful fetch <time datetime="'+new Date(lastFetch).toISOString()+'">'+minutesAgo(lastFetch)+'</time>'+(mirror?' · Backup mirror':'');
  el('warning').textContent=[
    partial?'Live lookup incomplete. Showing catalogue matches.':'',
    degraded?'Refresh unavailable. Showing saved reports.':'',
    failures.length?'Delayed or incomplete checks for '+failures.map(s=>label(s.site)).join(', ')+'. See Sources.':'',
    !total && (popular || risk) && Date.now()-lastFetch>3600000?'No recent data available for this view.':''
  ].filter(Boolean).join(' ');
  // Liveness from the refresh cycle's own pings: a dot plus the time since the
  // site last answered, so an outage is visible while it lasts and afterwards.
  const pingMap=new Map((pings||[]).map(p=>[p.name,p]));
  const pingNote=s=>{
    const p=pingMap.get(s.site);
    if (!p) return '';
    return (p.ok
      ?'<span class="ping on" aria-hidden="true">●</span><span>Site answered '+minutesAgo(p.lastOk)+'</span>'
      :'<span class="ping off" aria-hidden="true">●</span><span>'+(p.lastOk?'No answer: last answered '+minutesAgo(p.lastOk):'No answer: never answered a ping')+'</span>');
  };
  el('sourceList').innerHTML=sources.map(s=>'<div><strong>'+esc(label(s.site))+'</strong><span>'+pingNote(s)+
    '</span><span>'+count(s.count)+' listings · '+count(s.measured)+' with counts</span><span>'+
    (s.site==='mistral'?'Curated links':('Last success '+minutesAgo(s.fetchedAt)))+
    (s.attemptedAt?' · Last attempt '+minutesAgo(s.attemptedAt):'')+
    (s.latestObservedAt?' · Newest reported observation '+minutesAgo(s.latestObservedAt):' · Observation time unknown')+
    (s.site==='opentrackr'?' · '+count(s.checked)+' of '+count(s.eligible)+' public hashes checked':
      s.partial?' · Partial, '+count(s.checked)+' repos checked this batch':'')+
    (s.failed || s.failedScrapes?' · Incomplete':'')+
    (s.fetchedAt && Date.now()-s.fetchedAt>1800000?' · Last success delayed':'')+'</span></div>').join('')+
    // DHT estimator health sits beside the source pings because it is the same
    // kind of fact: is this feed of numbers alive, and how fresh is it. A
    // stopped estimator must read "no data", never "no peers".
    (data.dht ? '<div><strong>DHT estimates</strong><span>'+
      (data.dht.published && !data.dht.stale
        ?'<span class="ping on" aria-hidden="true">●</span><span>Published '+
          (data.dht.ageHours!=null ? count(data.dht.ageHours)+(data.dht.ageHours===1?' hour':' hours')+' ago' : 'recently')+'</span>'
        :'<span class="ping off" aria-hidden="true">●</span><span>'+
          (data.dht.published ? 'No fresh publication: last measured '+minutesAgo(data.dht.measuredAt)
            : 'No publication yet')+'</span>')+
      '</span><span>'+count(data.dht.hashes)+' hashes measured'+
      (data.dht.coverage!=null?' · covering '+count(Math.round(data.dht.coverage*100))+'% of listed swarms':'')+
      ' · a daily sample, separate from the tracker counts</span></div>' : '');
  el('gaps').innerHTML='<details><summary>Other sources</summary>'+data.gaps.map(g=>'<p><strong>'+esc(g.site)+'</strong> '+esc(g.reason)+'</p>').join('')+'</details>';
  if (worth) {renderWorth();return;}
  const head=Object.entries(columns).map(([key,name])=>{
    const selected=sort===key;
    const direction=dir==='asc'?'ascending':'descending';
    return '<th scope="col"'+(selected?' aria-sort="'+direction+'"':'')+'><button data-sort="'+key+'">'+name+
      '<span aria-hidden="true">'+(selected?(dir==='asc'?' ↑':' ↓'):' ↕')+'</span></button></th>';
  }).join('');
  el('out').innerHTML=total && shown.length ? '<table><caption class="sr">Models. Choose a model to see its torrents. Size and counts belong to the leading torrent. A dash means unknown.</caption><thead><tr>'+head+'</tr></thead><tbody>'+
    shown.join('')+'</tbody></table>' : '<p class="empty">'+(onlyWatched ?
    'No watched models on this page. Star a model to watch it.' :
    'No models match. Try a shorter name or reset the filters.')+'</p>';
  if (!total && !onlyWatched && data.suggestions?.length) {
    const links=data.suggestions.map(name=>'<button type="button" data-suggestion="'+esc(name)+'">'+esc(name)+'</button>').join(' ');
    el('out').insertAdjacentHTML('beforeend','<p>Did you mean: '+links+'</p>');
  }
  for (const p of document.querySelectorAll('.pager')) {
    p.innerHTML=total>50 ? '<button data-step="-1" '+(page===1?'disabled':'')+'>Previous</button><span>'+page+' / '+Math.ceil(total/50)+'</span><button data-step="1" '+(50*page>=total?'disabled':'')+'>Next</button>':'';
  }
}

// The home hero's one factual line: how much catalogue sits behind the search box.
// Set once, from the first unfiltered load, so a later search never rewrites it.
let heroFilled=false;
function fillHero(models,swarms,sites){
  const box=el('heroStats');
  if(!box||heroFilled)return;
  heroFilled=true;
  box.innerHTML='<strong>'+count(models)+'</strong> models · <strong>'+count(swarms)+
    '</strong> swarms indexed · <strong>'+count(sites)+
    '</strong> torrent sites · refreshed every 15 minutes';
}

// The footer's daily dump: upgrade the magnet link from the plain-text fallback
// to a clickable magnet URI. Silent no-op if the endpoint is unavailable.
(async()=>{
  const link=document.getElementById('dumpMagnet');
  if(!link)return;
  try{
    const response=await fetch('/api/dump',{signal:AbortSignal.timeout(9000)});
    if(!response.ok)return;
    const text=await response.text();
    const magnet=text.match(/^magnet: (magnet:\?xt=urn:btih:[^\s]+)$/m);
    const date=response.headers.get('X-Swarm-Dump-Date');
    const torrent=response.headers.get('X-Swarm-Dump-Torrent');
    if(!magnet || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      torrent!==`https://data.qcai.uk/swarmfinder-catalog-${date}.torrent`)return;
    link.href=magnet[1];
    document.getElementById('dumpTorrent').href=torrent;
    document.getElementById('dumpDate').textContent=` Dump dated ${date} UTC`;
  }catch{ /* the fallback link in the markup is good enough */ }
})();


// ---- export: the current filtered selection as JSON or spreadsheet-safe CSV, one row
// per pack. "All matching" walks the catalogue pages with the same filters; a failure
// partway through marks the export partial instead of pretending it is complete.
// The watched-only view is a device-side thing and does not change an export. ----
const GiB=1073741824;
const toBytes=v=>{const n=Number(v);return v!==''&&Number.isFinite(n)&&n>=0?Math.round(n*GiB):'';};
function apiParams(pn) {
  const url=new URLSearchParams();
  for (const [key,value] of Object.entries({q:query,source:el('source').value,
      availability:el('availability').value,license:el('license').value,quant:el('quant').value,
      sizeMin:toBytes(el('sizeMin').value),sizeMax:toBytes(el('sizeMax').value),page:pn>1?pn:''})) {
    if (value) url.set(key,value);
  }
  const [sortKey,dirKey]=el('sort').value.split('.');
  if (sortKey) {url.set('sort',sortKey);url.set('dir',dirKey);}
  url.set('view',view);
  return url;
}
const CSV_FIELDS=['model','hash','quant','spec','license','sizeBytes','seeders','leechers','checked','stale','sources'];
const csvField=v=>{
  // Spreadsheet formula injection: a leading =, +, - or @ is defused with a quote mark.
  let s=String(v ?? '');
  if (/^[=+\-@]/.test(s)) s="'"+s;
  if (/[",\n\r]/.test(s)) s='"'+s.replace(/"/g,'""')+'"';
  return s;
};
function exportRows(allItems) {
  const rows=[];
  for (const item of allItems) for (const p of (item.packs||[item])) {
    rows.push({
      model:item.repo, hash:p.hash||'', quant:p.quant||'', spec:p.spec||'',
      license:p.license||'', sizeBytes:p.sizeBytes??null,
      seeders:p.seeders??null, leechers:p.leechers??null,
      checked:p.checked?new Date(p.checked).toISOString():'',
      stale:p.stale?true:false,
      sources:(p.sites||[]).map(s=>s.site).join('|'),
    });
  }
  return rows;
}
function saveFile(name,mime,text) {
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([text],{type:mime}));
  a.download=name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),4000);
}
async function downloadExport() {
  if (worth) return;
  const format=el('exportFormat').value;
  const scope=el('exportScope').value;
  noteRate('Preparing export…');
  let rows=exportRows(data?.items||[]), partialExport=!!data?.partial || !!data?.degraded;
  if (scope==='all') {
    try {
      const params=apiParams(1);params.set('export','1');
      const res=await fetch('/api/catalog?'+params,{signal:AbortSignal.timeout(20000)});
      if (!res.ok) throw Error('Export unavailable');
      const next=await res.json();
      if (!Array.isArray(next.rows)) throw Error('Invalid export');
      rows=next.rows;partialExport=!!next.partial;
    } catch {return noteRate('Export failed. Try again or export this page.');}
  }
  const stamp=new Date().toISOString().slice(0,16).replace(/[:T]/g,'');
  const suffix=(scope==='all'?'-all':'')+(partialExport?'-partial':'');
  if (format==='csv') {
    const lines=[CSV_FIELDS.join(',')];
    for (const r of rows) lines.push(CSV_FIELDS.map(f=>csvField(r[f])).join(','));
    saveFile('swarm-finder-'+view+'-'+stamp+suffix+'.csv','text/csv;charset=utf-8','\ufeff'+lines.join('\r\n')+'\r\n');
  } else {
    saveFile('swarm-finder-'+view+'-'+stamp+suffix+'.json','application/json;charset=utf-8',JSON.stringify({
      version:1, exported:new Date().toISOString(), view,
      filters:Object.fromEntries([...apiParams(1)].filter(([k])=>k!=='view')),
      rowsExported:rows.length, partial:partialExport, rows,
    },null,1));
  }
  noteRate(partialExport ? 'Export downloaded, marked partial: some catalogue data was unavailable.'
    : 'Export downloaded. '+rows.length+' torrents.');
}
el('exportDownload').onclick=downloadExport;
el('copyPageMagnets').onclick=async()=>{
  const items=(data?.items || []).filter(item=>!el('watched').checked || isWatched(item));
  const magnets=[...new Set(items.map(item=>item.magnet).filter(m=>typeof m==='string' && m.startsWith('magnet:?')))];
  const skipped=items.length-magnets.length;
  if (!magnets.length) return noteRate('No magnets available on this page.');
  const text=magnets.join('\n');
  try {
    if (!navigator.clipboard?.writeText) throw Error('Clipboard unavailable');
    await navigator.clipboard.writeText(text);
    noteRate('Copied '+magnets.length+' '+(magnets.length===1?'magnet':'magnets')+'; '+skipped+' unavailable or duplicate.');
  } catch {
    window.prompt('Copy '+magnets.length+' '+(magnets.length===1?'magnet':'magnets')+' ('+skipped+' unavailable or duplicate)',text);
  }
};

async function load({automatic=false,focus}={}) {
  controller?.abort();
  const current=controller=new AbortController();
  const url=apiParams(page);
  if (!automatic) {
    history.replaceState(null,'',location.pathname+(url.size?'?'+url:''));
    el('status').textContent=query && view==='browse' ? 'Checking sources…' : 'Loading…';
    el('out').setAttribute('aria-busy','true');
  }
  try {
    const res=await fetch('/api/catalog?'+url,{signal:current.signal});
    const next=await res.json();
    if (!res.ok) throw Error(next.error);
    if (current.signal.aborted || (automatic && reading())) return;
    data=next;
    render();
    if (view==='browse' && !query && page===1) fillHero(next.total,next.swarms,next.sources.filter(s=>s.site!=='worthsaving').length);
    // A quiet announcement for screen readers when the page refreshes itself:
    // the polite status region, cleared again so it never stacks up.
    if (automatic) {
      el('status').textContent='Catalogue refreshed.';
      clearTimeout(announceTimer);
      announceTimer=setTimeout(()=>{ if (el('status').textContent==='Catalogue refreshed.') el('status').textContent=''; },10000);
    }
    if (focus==='results') {el('results').focus();el('results').scrollIntoView();}
    else if (focus) document.querySelector('[data-sort="'+focus+'"]')?.focus();
  } catch {
    if (current.signal.aborted) return;
    el('status').textContent='Refresh failed';
    el('warning').textContent=data?'Showing the previous results. Select Refresh to retry.':'The catalogue could not load. Select Refresh to retry.';
  } finally {
    if (!current.signal.aborted) el('out').removeAttribute('aria-busy');
  }
}
function reading() {
  return document.hidden || el('sources').open || el('out').contains(document.activeElement) ||
    document.querySelector('.pager :focus') || window.getSelection()?.toString();
}
el('f').onsubmit=e=>{
  e.preventDefault();
  const term=el('q').value.trim();
  if (view==='model') { location.assign('/?q='+encodeURIComponent(term)); return; }
  query=term;page=1;load();
};
for (const id of CONTROLS) el(id).onchange=()=>{
  page=1;
  try { const all=savedControls(); all[view]=Object.fromEntries(CONTROLS.map(x=>[x,el(x).value]));
    localStorage.setItem('sf-controls',JSON.stringify(all)); } catch {}
  load();
};
el('reset').onclick=()=>{
  for (const id of ['q',...CONTROLS]) {
    el(id).value='';
    delete pendingSaved[id];
  }
  try {
    const all=savedControls();
    delete all[view];
    localStorage.setItem('sf-controls',JSON.stringify(all));
  } catch {}
  el('watched').checked=false;
  query='';page=1;load();
};
el('refresh').onclick=()=>view==='model'?loadModel():load();
// A details panel opening is one view of that model; counted once per page load,
// the server keeps it to one per person per model per day.
const seenViews = new Set();
function trackView(repo) {
  if (!repo || seenViews.has(repo)) return;
  seenViews.add(repo);
  fetch('/api/view',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({repo,client:clientId})}).catch(()=>{});
}
document.addEventListener('click',async e=>{
  const btn=e.target.closest('button');
  if (!btn) return;
  const {copy,ask,sort,step,rate,watch,watchPack,suggestion}=btn.dataset;
  if (suggestion) {
    if (view==='model') { location.assign('/?q='+encodeURIComponent(suggestion)); return; }
    query=suggestion;el('q').value=suggestion;page=1;load({focus:'results'});return;
  }
  if (watchPack) {
    const hash=watchPack.toLowerCase();
    if (watchedPacks.has(hash)) watchedPacks.delete(hash); else watchedPacks.add(hash);
    saveWatches(); syncWatchButtons();
    const on=watchedPacks.has(hash);
    btn.setAttribute('aria-pressed',String(on));
    btn.classList.toggle('on',on);
    btn.innerHTML=on?ICON.bellOn:ICON.bell;
    btn.setAttribute('aria-label',(on?'Unwatch torrent ':'Watch torrent ')+watchPack.slice(0,9));
    btn.title=on?'Unwatch torrent':'Watch torrent';
    if (el('watched').checked) render();
    return;
  }
  if (rate) {handleRate(btn);return;}
  if (btn.id==='watchAlerts') {toggleAlerts();return;}
  if (watch!=null) {
    if (watches.has(watch)) watches.delete(watch); else watches.add(watch);
    saveWatches(); syncWatchButtons(watch);
    if (el('watched').checked) render();
    return;
  }
  if (ask) window.open(ask,'_blank','noopener');
  if (copy && btn.textContent!=='Copied') {
    try {await navigator.clipboard.writeText(copy);}
    catch {
      const temp=document.createElement('textarea');
      temp.value=copy; document.body.append(temp);temp.select();
      const ok=document.execCommand('copy');temp.remove();btn.focus();
      if (!ok) {window.prompt('Copy this text',copy);return;}
    }
    const old=btn.textContent;
    const icon=btn.classList.contains('icon');
    if (icon) btn.classList.add('copied');
    else btn.textContent='Copied';
    el('copyStatus').textContent=icon ? (btn.dataset.copyLabel || 'Magnet')+' copied.' : old.replace(/^Copy /,'')+' copied';
    setTimeout(()=>{
      if (icon) btn.classList.remove('copied'); else btn.textContent=old;
      el('copyStatus').textContent='';
    },1600);
  }
  if (step) {page+=Number(step); load({focus:'results'});}
  if (sort) {
    el('sort').value=sort+'.'+(data.sort===sort ? (data.dir==='asc'?'desc':'asc') : sort==='repo'?'asc':'desc');
    page=1;load({focus:sort});
  }
});
// A model page fetches the catalogue's search for that model and renders its
// torrents; with no exact match it falls back to the matching search results.
async function loadModel() {
  el('status').textContent='Loading…';
  el('out').setAttribute('aria-busy','true');
  try {
    const res=await fetch('/api/catalog?q='+encodeURIComponent(model));
    const next=await res.json();
    if (!res.ok) throw Error(next.error);
    data=next;
    const item=(next.items||[]).find(it=>it.repo && it.repo.toLowerCase()===model.toLowerCase());
    if (item) {
      el('out').innerHTML='<div class="model-page">'+details(item)+'</div>';
      el('status').textContent='';
      trackView(item.repo);
      loadModelHistory(item.repo);
    } else {
      query=model; el('q').value=model;
      el('status').textContent='No exact model match; showing search results.';
      render();
    }
  } catch {
    el('status').textContent='Refresh failed';
    el('warning').textContent='The catalogue could not load. Select Refresh to retry.';
  } finally { el('out').removeAttribute('aria-busy'); }
}
setInterval(()=>{
  if (!reading() && !el('out').hasAttribute('aria-busy')) view==='model'?loadModel():load({automatic:true});
},300000);
view==='model'?loadModel():load();
// Alerts: register the service worker (it only displays), sync the toggle,
// then check on load and every fifteen minutes while the page is open.
syncAlertsButton();
if ('serviceWorker' in navigator && (location.protocol==='https:' || ['localhost','127.0.0.1'].includes(location.hostname)))
  navigator.serviceWorker.register('/sw.js').catch(()=>{});
setTimeout(checkWatchAlerts,15000);
setInterval(checkWatchAlerts,15*60000);

// ---- seeder history on the model page: the refresh cycle's own daily
// observations, one point per UTC day, drawn as a plain SVG polyline so no
// chart library is needed. The page is complete without it. ----
function sparkline(history) {
  const values=history.seeders;
  const observed=values.map((v,i)=>v==null?null:[i,v]).filter(Boolean);
  if (observed.length<2) return '';
  const max=Math.max(...observed.map(([,v])=>v));
  const W=150,H=36,P=3;
  const x=i=>P+(W-2*P)*(i/(values.length-1));
  const y=v=>max>0 ? H-P-(H-2*P)*(v/max) : H-P;
  const line=observed.map(([i,v])=>Math.round(x(i))+','+Math.round(y(v))).join(' ');
  const [li,lv]=observed[observed.length-1];
  return '<svg class="spark" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Best known seeders per day over the last '+
    count(history.days.length)+' days: '+(history.direction==='unknown'?'too early to tell':history.direction)+'">'+
    '<polyline points="'+line+'"/><circle cx="'+x(li).toFixed(1)+'" cy="'+y(lv).toFixed(1)+'" r="2.5"/></svg>';
}
async function loadModelHistory(repo) {
  try {
    const res=await fetch('/api/history?repo='+encodeURIComponent(repo),{signal:AbortSignal.timeout(9000)});
    if (!res.ok) return;
    const history=await res.json();
    const box=document.querySelector('.model-page');
    if (!box || !history.seeders?.some(v=>v!=null)) return;
    const label=history.direction==='rising' ? 'Rising' : history.direction==='falling' ? 'Falling' :
      history.direction==='steady' ? 'Steady' : 'First days of observation';
    const note=history.delta==null?'':' ('+(history.delta>0?'+':'')+count(history.delta)+' over 7 days)';
    box.insertAdjacentHTML('afterbegin','<div class="history"><strong>Best known seeders, last '+
      count(history.days.length)+' days</strong>'+sparkline(history)+'<span>'+label+note+'</span></div>');
  } catch { /* the model page is complete without the trend */ }
}
