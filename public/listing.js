const el = id => document.getElementById(id);
import { evaluateAlerts, describeAlertState } from '/alerts.mjs';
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
let catalogueRetryAt = 0;
const RETRYABLE_HTTP = new Set([502, 503, 504]);
async function fetchWithRetry(url, options = {}, maxRetries = 2) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, options);
      if (!RETRYABLE_HTTP.has(response.status) || attempt >= maxRetries) return response;
    } catch (error) {
      if (error?.name === 'AbortError' || options?.signal?.aborted || attempt >= maxRetries) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(2000, 250 * (2 ** attempt))));
  }
}
async function fetchCatalogue(queryString, options) {
  if (Date.now() >= catalogueRetryAt) {
    const response = await fetchWithRetry('/api/catalog?' + queryString, options, 2);
    if (response.status !== 429) return response;
    const seconds = Number(response.headers.get('Retry-After'));
    const wait = Number.isFinite(seconds) && seconds > 0 ? seconds : 60;
    catalogueRetryAt = Math.max(catalogueRetryAt, Date.now() + wait * 1000);
  }
  const retryAfter = Math.max(1, Math.ceil((catalogueRetryAt - Date.now()) / 1000));
  throw Object.assign(Error('Catalogue busy. Try again in ' + retryAfter + ' seconds.'), { retryAfter });
}
// The intro paragraph each view is served with. Render keeps it unless the
// view has something live to say, so the page never shrinks under a visitor
// (the touch-up pass measured that swap as a whole-screen layout shift).
const introServed = el('intro').innerHTML;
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
const sortOptions = {
  '':view==='browse'?(params.get('q')?'Relevance':'Most viewed'):'Default order','repo.asc':'Name A–Z','repo.desc':'Name Z–A',
  ...(view==='browse' ? {'reportedSeeds.desc':'Most reported seeds','reportedSeeds.asc':'Fewest reported seeds',
    'minSizeBytes.asc':'Smallest download','minSizeBytes.desc':'Largest minimum download'} :
    {'seeders.desc':'Most seeders','seeders.asc':'Fewest seeders'}),
  'leechers.desc':'Most leechers','leechers.asc':'Fewest leechers',
  ...(view==='browse' ? {} : {'sizeBytes.desc':'Largest','sizeBytes.asc':'Smallest'}),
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
const CONTROLS=['source','availability','owner','format','license','quant','hash','minSeeders','sizeMin','sizeMax','sort'];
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
for (const id of ['sizeMin','sizeMax']) if (params.has(id)) el(id).value=params.get(id);
for (const id of ['format','license','quant']) if (params.has(id)) pendingSaved[id]=params.get(id);
if (view==='model') {
  // The server page already names the model in the heading and title; the
  // catalogue controls do not apply to one model's page.
  el('controls').hidden=true;
  el('f').hidden=true;
} else {
  if (view!=='browse') el('results').textContent=titles[view];
  if (view==='browse') {
    el('results').classList.add('sr');
  } else {
    // The shell ships #status inside the fresh line so the home page holds its
    // slot from the first paint; every other view moves it back beside the
    // heading while it is still empty, which paints as an appearance, not a shift.
    document.querySelector('.heading')?.append(el('status'));
  }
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
if (sourcesView) {el('f').hidden=true;el('controls').hidden=true;}
let page=Math.max(1,Number(params.get('page'))||1);
let query=el('q').value.trim();
let data,controller;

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
// The verification badge (parked in HANDOFF-reliability until this pass set
// the visual language): the same words the line always carried, now wearing
// the page's shared treatment, hairline edge and status colour, so a checked
// pack reads at a glance without expanding further. Words carry the meaning;
// the glyph and colour only echo them.
function verifyBadge(v) {
  if (!v) return '';
  const foreign=v.status==='foreign';
  return '<p class="vbadge '+(foreign?'warn':'ok')+'"><span aria-hidden="true">'+(foreign?'⚠':'✓')+
    '</span>'+verifyLine(v)+' <small class="verify-note">Filename check only; does not prove file contents or safety.</small></p>';
}
function sourceDetails(s) {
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
    ${s.torrentUrl ? linkOrText(s.torrentUrl,'Download .torrent') : ''}
    ${s.date ? '<div>Listed '+esc(new Date(s.date).toLocaleDateString('en-AU',{timeZone:'UTC'}))+'</div>':''}</div>
    <div>${pair}${s.completed!=null?'<div>'+count(s.completed)+' completed</div>':''}
    ${s.site==='drforbin'?'<div>opentrackr scrape only</div>':''}
    ${s.scrapeFailed?'<strong>Latest tracker check failed</strong>':''}
    ${s.termsName?'<div>'+esc(s.termsName)+'</div>':''}</div>
    <div>${clock}${observation}${safety}
    ${s.quantId?'<div>Quant ID <code>'+esc(s.quantId)+'</code></div>':''}
    ${s.verification?verifyBadge(s.verification):''}
    </div>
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
// A magnet is the only scheme this button should ever emit. Anything else (a
// hostile upstream magnet_uri of "javascript:…") renders as a copy button,
// not a live link (22 December 2026 audit, fix 5).
const safeMagnet = (u) => (/^magnet:\?/i.test(String(u || '')) ? esc(u) : null);
function openButton(magnet,context,icon) {
  // A magnet: href lets the browser hand the link to the user's chosen torrent app.
  const href = safeMagnet(magnet);
  if (!href) return copyButton(magnet, 'Copy magnet', context, icon);
  return '<a class="btn'+(icon?' icon':'')+'" href="'+href+'" aria-label="Open magnet for '+esc(context)+'"'+(icon?' title="Open magnet"':'')+'>'+(icon?ICON.open:'Open magnet')+'</a>';
}
function watchPackButton(hash,variant=hash.slice(0,9)) {
  const on=watchedPacks.has(hash.toLowerCase());
  return '<button type="button" class="watch-pack'+(on?' on':'')+'" data-watch-pack="'+esc(hash)+'" data-variant="'+esc(variant)+'" aria-pressed="'+on+
    '" aria-label="'+(on?'Unwatch torrent ':'Watch torrent ')+esc(variant)+'" title="'+(on?'Unwatch torrent':'Watch torrent')+'">'+(on?ICON.bellOn:ICON.bell)+'</button>';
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
    '" aria-label="'+glyph+' '+count(dir==='up'?votes?.up||0:votes?.down||0)+' Rate '+esc(repo)+' '+(dir==='up'?'good':'bad')+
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
    b.setAttribute('aria-label',b.textContent+' Rate '+repo+' '+(dir==='up'?'good':'bad'));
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
let alertLastChecked=null;
try { const v=Number(localStorage.getItem('sf-alerts-last-check')); if (Number.isFinite(v) && v>0) alertLastChecked=v; } catch {}
const saveAlertLog=()=>{try{localStorage.setItem('sf-watch-alerts',JSON.stringify(alertLog));}catch{}};
function syncAlertsButton() {
  const b=el('watchAlerts'); if (!b) return;
  const supported=typeof Notification!=='undefined';
  const permission=supported ? Notification.permission : 'denied';
  const state=describeAlertState({alertsOn,permission,supported,lastChecked:alertLastChecked,watchedCount:watches.size});
  b.textContent=state.active?'Alerts on':'Alerts';
  b.classList.toggle('on',state.active);
  b.setAttribute('aria-pressed',String(state.active));
  const offBtn=el('watchAlertsOff');
  if (offBtn) offBtn.hidden=!alertsOn;
  const st=el('alertStatus');
  if (st) st.textContent=state.statusText+' · Permission: '+state.permissionLabel+'.'+state.watchNote;
  const lc=el('alertLastCheck');
  if (lc) lc.textContent=state.lastCheckedText;
  const tr=el('alertTriggers');
  if (tr) tr.textContent=state.triggersText;
  const rec=el('alertRecovery');
  if (rec) { rec.textContent=state.recoveryText; rec.hidden=!state.recoveryText; }
}
function turnAlertsOff() {
  alertsOn=false;
  try{localStorage.setItem('sf-alerts','0');}catch{}
  syncAlertsButton();
  noteRate('Local browser alerts turned off.');
}
async function toggleAlerts() {
  if (alertsOn) { turnAlertsOff(); return; }
  if (typeof Notification==='undefined') { syncAlertsButton(); noteRate('This browser does not support notifications.'); return; }
  if (Notification.permission!=='granted') {
    const granted=await Notification.requestPermission();
    if (granted!=='granted') { syncAlertsButton(); noteRate('Notifications are blocked. Open browser site settings to allow them, then try again.'); return; }
  }
  alertsOn=true;
  try{localStorage.setItem('sf-alerts','1');}catch{}
  syncAlertsButton();
  checkWatchAlerts();
}
async function checkWatchAlerts() {
  if (!alertsOn || typeof Notification==='undefined' || Notification.permission!=='granted' || !watches.size) return;
  const today=new Date().toISOString().slice(0,10);
  const notes=[];
  for (const repo of [...watches].slice(0,25)) {
    let item=null, history=null;
    try {
      const res=await fetchCatalogue(new URLSearchParams({model:repo}),{signal:AbortSignal.timeout(9000)});
      const data=await res.json();
      item=(data.items||[]).find(i=>String(i.repo||'').toLowerCase()===repo.toLowerCase());
      const hres=await fetch('/api/history?repo='+encodeURIComponent(repo),{signal:AbortSignal.timeout(9000)});
      if (hres.ok) history=await hres.json();
    } catch (error) {
      if (error.retryAfter) break;
      continue;
    }
    for (const a of evaluateAlerts(history,item)) {
      const log=alertLog[repo] ||= {};
      if (log[a.type]===today) continue;
      log[a.type]=today;
      notes.push(a.type==='falling'
        ? {title:repo+' is fading',body:'Seeders have fallen '+count(a.days)+' days running: '+count(a.from)+' down to '+count(a.to)+'.',tag:'swarm-'+repo+'-falling'}
        : {title:repo+' has gone quiet',body:'No fresh seeder observation for over a day; the sources may have stopped reporting it.',tag:'swarm-'+repo+'-stale'});
    }
  }
  alertLastChecked=Date.now();
  try{localStorage.setItem('sf-alerts-last-check',String(alertLastChecked));}catch{}
  saveAlertLog();
  syncAlertsButton();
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
    '" aria-label="'+(on?'Unwatch ':'Watch ')+esc(repo)+'" title="'+(on?'Unwatch':'Watch this model')+'">'+(on?'★ Unwatch':'☆ Watch')+'</button>';
}
function syncWatchButtons(repo) {
  for (const b of document.querySelectorAll('.watch[data-watch="'+CSS.escape(repo)+'"]')) {
    const on=watches.has(repo);
    b.classList.toggle('on',on);
    b.textContent=on?'★ Unwatch':'☆ Watch';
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
    const validRepo=x=>typeof x==='string' && x.trim().length<=200 && /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._+-]+$/.test(x.trim());
    if (!Array.isArray(list) || !list.every(validRepo) || !Array.isArray(packs) || !packs.every(x=>typeof x==='string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(x.trim()))) throw 0;
    const before=watches.size+watchedPacks.size;
    for (const repo of list) watches.add(repo.trim());
    for (const hash of packs) watchedPacks.add(hash.trim().toLowerCase());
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
el('watched').checked=params.get('watched')==='1';
el('watched').onchange=()=>{
  const url=new URL(location.href);
  if (el('watched').checked) url.searchParams.set('watched','1');
  else url.searchParams.delete('watched');
  history.replaceState(history.state,'',url);
  if(data) render();
};

// One pack's full detail: every listing of that exact swarm compared side by side.
function packDetails(item, variant) {
  const {repo,hash,sites,trackers=[],magnet}=item;
  const v2=sites.find(s=>s.infohashV2)?.infohashV2;
  const trackersList=trackers.map(t=>'<div><code>'+esc(t)+'</code></div>').join('');
  const scrape=sites.find(s=>s.site==='opentrackr');
  const direct=scrape?'<p>Direct opentrackr check · '+count(scrape.seeders)+' seeders · '+count(scrape.leechers)+' leechers · '+exact(scrape.observedAt)+'</p>':'';
  const reports=sites.flatMap(s=>(s.trackerReports || []).map(t=>
    '<div class="tracker"><code>'+esc(t.tracker)+'</code><span>'+
    (t.seeders==null && t.leechers==null ? 'No response' :
    count(t.seeders)+' seeders · '+count(t.leechers)+' leechers · '+count(t.completed)+' completed')+'</span></div>')).join('');
  const client=magnet ? '# '+repo+'\n'+magnet+(trackers.length?'\n\n# Trackers\n'+trackers.join('\n'):'') : '';
  const metadata = [
    ['Revision', sites.map(s=>s.revision), true],
    ['Licence', sites.map(s=>s.license), false],
    ['Pack version', sites.map(s=>s.spec), false],
    ['Files', sites.filter(s=>s.fileCount!=null).map(s=>count(s.fileCount)), false],
  ].map(([name,values,code])=>{
    const unique=[...new Set(values.filter(Boolean))];
    return unique.length ? '<div>'+name+(name==='Revision'?' '+help('revision'):'')+' '+
      unique.map(v=>code?'<code>'+esc(v)+'</code>':esc(v)).join(' · ')+'</div>' : '';
  }).join('');
  return metadata+sites.map(sourceDetails).join('')+
    (hash?'<div>Infohash <code>'+esc(hash)+'</code></div>':'')+
    (v2 && hash?.length===40?'<div>v2 <code>'+esc(v2)+'</code></div>':'')+
    '<div class="actions">'+(client?copyButton(client,'Copy client text',variant):'')+

    (hash?copyButton(hash,'Copy hash',variant):'')+
    (sites.some(s=>s.repo) ? linkOrText('https://huggingface.co/'+repo,'Hugging Face'):'')+
    (item.request?'<button data-ask="'+esc(askUrl(repo))+'">Request on Pirate Face</button>':'')+'</div>'+
    (trackersList || reports || direct ? '<details><summary>Tracker details</summary>'+direct+
      (trackersList?'<p>Listed in this magnet</p>'+trackersList:'')+
      (reports?'<p>AI Seedbank tracker reports</p>'+reports:'')+'</details>' :
      magnet?'<p>No trackers listed. This magnet uses DHT.</p>':'');
}
function countNote(item, metric = 'seeds') {
  const parts = [];
  if (item.allReportsStale) parts.push('Last known · '+age(item.oldestReportAt));
  else if (item.hasStaleReports) parts.push('Includes data '+age(item.oldestReportAt).replace(/ ago$/, ' old'));
  if (item.unknownReportAge) parts.push('Age unknown');
  if (metric === 'seeds' ? item.partialCounts : item.partialLeechers) parts.push('Partial');
  return parts.length ? '<small class="count-note">'+esc(parts.join(' · '))+'</small>' : '';
}

const HELP = {
  seeds: ['How are seeds counted?', 'We add the latest known counts from torrent sites and direct trackers. The same person can appear in several reports or seed several torrents.'],
  leechers: ['How are leechers counted?', 'Reported downloads in progress. Reports can overlap. A dash means the count is unknown.'],
  size: ['What does size mean?', 'Download size on disk. Your computer may need more memory to run the model. Browse sorts by the smallest known download.'],
  variant: ['What is a variant?', 'Each row is a separate torrent. A quantised version can use less memory. Check its file size and format.'],
  dht: ['What are DHT peers?', 'An estimate of clients on the network. Some may still be downloading. It is an estimate only, separate from the tracker counts and the reported seeds and leechers.'],
  revision: ['What is a revision?', 'The version of the model files used to build this torrent.'],
  status: ['How are source statuses decided?', 'A successful check and complete import are Healthy. Incomplete data is Partial. No answer means the last check received no reply. Checks expire after one hour.'],
};
let helpId = 0;
function help(key) {
  const [title,message] = HELP[key];
  const id = 'help-note-'+(++helpId);
  return '<button type="button" class="help-button" data-help="'+key+'" aria-label="'+esc(title)+
    '" aria-describedby="'+id+'" aria-expanded="false">?</button><span class="sr" id="'+id+'">'+esc(message)+'</span>';
}

function countTable(reports, total, bySource = false) {
  const rows = reports.map(report => {
    const name = label(report.source)+(report.source === 'opentrackr' ? ' · tracker' : '');
    const source = bySource ? esc(name) : linkOrText(report.url, name);
    const when = report.at ? (report.timeKind === 'fetch' ? 'Fetched ' : '')+age(report.at)
      : 'Age unknown'+(report.fetchAt ? ' · Fetched '+age(report.fetchAt) : '');
    const links = bySource ? '<ul class="pack-links">'+report.packs.map(({id,variant}) =>
      '<li><a href="#'+esc(id)+'" data-show-pack="'+esc(id)+'">'+esc(variant)+'</a></li>').join('')+'</ul>' : '';
    return '<tr><th scope="row">'+source+links+'</th><td>'+count(report.seeders)+'</td><td>'+
      count(report.leechers)+'</td>'+(bySource ? '' : '<td>'+esc(when)+(report.retained ? ' · Saved' : '')+'</td>')+'</tr>';
  }).join('');
  if (!rows) return '<p class="count-note">No verified counts available.</p>';
  // Reports that stepped back to last known (older than a day beside a fresher
  // check) are shown for transparency but are not in the total.
  const retired = (!bySource && Array.isArray(total.lastKnown) && total.lastKnown.length)
    ? '<p class="count-note">Not counted · last known: '+total.lastKnown.map(report => {
        const name = label(report.source)+(report.source === 'opentrackr' ? ' · tracker' : '');
        return esc(name)+' '+count(report.seeders)+' seeds, '+esc(report.at ? age(report.at) : 'age unknown');
      }).join(' · ')+'</p>'
    : '';
  return '<table class="contributions"><caption class="sr">Included count reports</caption><thead><tr>'+
    '<th scope="col">Source</th><th scope="col">Seeds</th><th scope="col">Leechers</th>'+
    (bySource?'':'<th scope="col">Age</th>')+'</tr></thead><tbody>'+rows+'</tbody>'+
    '<tfoot><tr><th scope="row">Total</th><td>'+count(total.reportedSeeds)+'</td><td>'+
    count(total.reportedLeechers)+'</td>'+(bySource?'':'<td></td>')+'</tr></tfoot></table>'+retired;
}

function variants(packs) {
  const unique = values => [...new Set(values.filter(Boolean))];
  const rows = packs.map((pack,index) => {
    const format = unique(pack.sites.map(s => s.format)).join(' / ');
    const quant = unique([pack.quant,...pack.sites.map(s => s.quant)]).join(' / ');
    const variant = [quant || (pack.quantBundle ? 'Bundle · '+pack.quantBundle+' quants' : 'Quant unknown'),format].filter(Boolean).join(' · ');
    return { pack, variant, id:'torrent-'+(pack.hash || 'listing-'+index) };
  });
  const collisions = () => {
    const groups = new Map();
    for (const row of rows) {
      const key = row.variant+' '+row.pack.sizeBytes;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return [...groups.values()].filter(group => group.length > 1);
  };
  for (const distinguish of [
    row => row.pack.spec,
    row => row.pack.sites.find(s => s.revision)?.revision.slice(0,9),
    (row, group) => {
      if (!row.pack.hash) return label(row.pack.sites[0].site);
      let length = 9;
      while (group.some(other => other !== row && other.pack.hash?.startsWith(row.pack.hash.slice(0,length)))) length++;
      return row.pack.hash.slice(0,length);
    },
  ]) {
    for (const group of collisions()) for (const row of group) {
      const suffix = distinguish(row, group);
      if (suffix) row.variant += ' · '+suffix;
    }
  }
  return rows;
}

function relatedLinks(entries) {
  return entries.map(entry => '<li><a href="/model/'+encodeURIComponent(entry.repo)+'">'+esc(entry.repo)+
    '</a><span>'+count(entry.reportedSeeds)+' reported seeds'+countNote(entry)+'</span></li>').join('');
}

function relatedVersions(item, open) {
  const headings = {quants:'Quants',derived:'Finetunes',modified:'Modified'};
  const groups = Object.entries(item.related || {}).filter(([key,group]) => headings[key] && group.total);
  if (!groups.length) return '';
  return '<details class="related" data-disclosure="related"'+(open.has('related')?' open':'')+'><summary>'+
    (groups.some(([,g])=>g.sampled) ? 'Available related versions' : 'Related versions')+
    '</summary>'+groups.map(([key,group]) => '<section><h2>'+headings[key]+' · '+count(group.total)+'</h2>'+
      (group.available < group.total ? '<p class="count-note">'+count(group.available)+' available here</p>' : '')+
      '<ul class="related-list">'+relatedLinks(group.entries)+'</ul>'+
      (group.more ? '<button type="button" data-related="'+key+'" data-page="2">Show more '+headings[key].toLowerCase()+'</button>' : '')+
      '<span class="related-status" role="status"></span></section>').join('')+'</details>';
}

function details(item, next, open) {
  const eligible = item.packs.filter(p => p.hash && !p.junk);
  const separate = item.packs.filter(p => !p.hash || p.junk);
  const rank = (a,b) => (b.reportedSeeds ?? -1) - (a.reportedSeeds ?? -1) ||
    Number(a.hasStaleReports || a.unknownReportAge) - Number(b.hasStaleReports || b.unknownReportAge) ||
    Number(a.unknownReportAge) - Number(b.unknownReportAge) ||
    (b.oldestReportAt ?? 0)-(a.oldestReportAt ?? 0) ||
    (a.quant || '').localeCompare(b.quant || '') || (a.hash || '').localeCompare(b.hash || '');
  const choices = variants([...eligible.sort(rank),...separate]);
  const sourceGroups = new Map();
  for (const {pack,variant,id} of choices) for (const report of pack.contributions || []) {
    const group = sourceGroups.get(report.source) || {source:report.source, seeders:null, leechers:null, packs:[]};
    if (report.seeders != null) group.seeders = (group.seeders ?? 0) + report.seeders;
    if (report.leechers != null) group.leechers = (group.leechers ?? 0) + report.leechers;
    group.packs.push({variant,id});
    sourceGroups.set(report.source, group);
  }
  const sourceTotals = [...sourceGroups.values()].sort((a,b) => (b.seeders ?? -1)-(a.seeders ?? -1) || a.source.localeCompare(b.source));
  const packRow = ({pack:p,variant,id}) => {
    const python = p.sites.some(s => s.hasPythonCode === true);
    const gated = p.sites.find(s=>s.gated);
    const warning = [python ? 'Python files inside' : '', gated && !p.magnet ? (gated.termsName || 'Licence required') : '',
      !p.magnet ? 'No magnet' : '', p.peak === 0 ? 'No seeds observed in six hours' :
        p.peak > 0 && p.peak <= 2 ? 'At risk' : ''].filter(Boolean).join(' · ');
    const counts = p.reportedSeeds === undefined
      ? '<span>'+count(p.seeders)+'<small class="count-note">Leading report</small></span>'
      : '<span><span class="sr">Reported seeds </span>'+count(p.reportedSeeds)+countNote(p)+'</span>';
    return '<div class="torrent-row" id="'+esc(id)+'"><details data-disclosure="'+esc(id)+'"'+(open.has(id)?' open':'')+'>'+
      '<summary class="torrent-grid"><span class="variant"><span class="chevron" aria-hidden="true">▸</span> '+esc(variant)+
      (warning?'<small class="alert">'+esc(warning)+'</small>':'')+'</span><span><span class="sr">Size </span>'+
      esc(bytes(p.sizeBytes) || '–')+'</span>'+counts+'<span><span class="sr">Leechers </span>'+
      count(p.reportedLeechers)+ (p.partialLeechers && p.reportedLeechers != null ? '<small class="count-note">Partial</small>' : '')+
      '</span></summary><div class="torrent-details">'+countTable(p.contributions || [],p)+
      '<div class="actions">'+(p.hash ? watchPackButton(p.hash,variant) : '')+
      (p.magnet ? openButton(p.magnet,variant) : '')+'</div>'+
      '<details data-disclosure="'+esc(id)+'-technical"'+(open.has(id+'-technical')?' open':'')+'><summary>Technical details</summary>'+
      (p.dht ? '<p>DHT peer estimate '+help('dht')+' '+count(p.dht.peers)+' · separate from the tracker counts</p>' : '')+
      packDetails(p,variant)+'</details></div></details>'+
      (()=>{
        const revs=[...new Set((p.sites||[]).map(s=>s.revision).filter(Boolean))];
        const specs=[...new Set([p.spec,...(p.sites||[]).map(s=>s.spec)].filter(Boolean))];
        const bits=[];
        if (p.hash) bits.push('<span class="pack-hash-note">Hash <code>'+esc(p.hash)+'</code></span>');
        if (specs.length) bits.push('<span>Packing '+esc(specs.join(' / '))+'</span>');
        if (revs.length===1) bits.push('<span>Rev <code>'+esc(revs[0].slice(0,12))+'</code></span>');
        else if (revs.length>1) bits.push('<span class="alert">Different revisions reported ('+revs.map(r=>esc(r.slice(0,9))).join(', ')+')</span>');
        return bits.length ? '<div class="pack-id-meta">'+bits.join(' · ')+'</div>' : '';
      })()+
      '<div class="torrent-copy">'+
      (p.magnet ? copyButton(p.magnet,'Copy magnet',variant) : torrentAction(p,variant))+
      '</div></div>';
  };
  const isLegacy = item.reportedSeeds === undefined;
  const headline = isLegacy ? 'Leading torrent · '+count(item.seeders)+' seeds' : count(item.reportedSeeds)+' reported seeds '+help('seeds');
  const baseline = openingBaseline;
  const changed = liveBaseline != null && liveBaseline !== String(item.reportedSeeds);
  return '<div class="model-meta"><span>'+headline+' · '+count(eligible.length)+
    (item.matchingPacks ? ' matching torrents · <a data-show-all href="/model/'+encodeURIComponent(item.repo)+'">Show all</a>' : ' torrents')+
    ' · <a href="/docs#packing">Packing &amp; verification guide</a>'+
    (next.lastFetch ? ' · Updated '+age(next.lastFetch) : '')+countNote(item)+'</span>'+
    '<span class="model-watch">'+watchButton(item.repo)+'</span></div>'+
    (changed ? '<p class="count-note">Updated from '+count(liveBaseline === 'null' ? null : Number(liveBaseline))+
      ' reported seeds since '+(baseline === liveBaseline ? 'the results you opened' : 'the last check')+'.</p>' :
      item.liveCountsChanged ? '<p class="count-note">Live lookup updated the total from '+count(item.previousReportedSeeds)+
      ' reported seeds'+(item.liveReportAt ? ' · Updated '+age(item.liveReportAt) : '')+'.</p>' : '')+
    (sourceTotals.length ? '<details class="by-source" data-disclosure="by-source"'+(open.has('by-source')?' open':'')+
      '><summary>By source</summary>'+countTable(sourceTotals,item,true)+'</details>' : '')+
    '<div class="torrent-grid torrent-head"><span>Variant '+help('variant')+'</span><span>Size '+help('size')+'</span>'+
      '<span>Reported seeds '+help('seeds')+'</span><span>Leechers '+help('leechers')+'</span></div>'+
    choices.slice(0,eligible.length).map(packRow).join('')+
    (separate.length ? '<details class="other-listings" data-disclosure="other"'+(open.has('other')?' open':'')+
      '><summary>Other listings · '+count(separate.length)+'</summary><p class="count-note">Excluded from the reported total.</p>'+
      choices.slice(eligible.length).map(packRow).join('')+'</details>' : '')+
    relatedVersions(item,open)+'<div id="modelHistory"></div>'+
    '<details data-disclosure="rating"'+(open.has('rating')?' open':'')+'><summary>Rate this model</summary>'+voteCell(item.repo,item.votes)+'</details>';
}
function torrentAction(item,variant) {
  const {repo,hash,sites,magnet}=item;
  const target=sites.find(s=>s.torrentUrl) || sites[0];
  const context=variant || repo+' '+(hash||'').slice(0,9);
  return magnet ? copyButton(magnet,'Copy magnet',context,true)+openButton(magnet,context,true) :
    item.request && target.site==='huggingface' ? '<button data-ask="'+esc(askUrl(repo))+'">Request listing</button>' :
    linkOrText(target.torrentUrl || target.url,target.torrentUrl?'.torrent':target.gated?'Licence':target.site==='libreagi'?'Members only':target.site==='huggingface'?'Files':'View source','btn');
}
function row(item, usesTotals, seedsLabel) {
  const {repo,seeders,leechers,checked,stale}=item;
  const text=seeders===0 ? 'No seeders' : seeders>0 && seeders<3 ? 'At risk' : '';
  // The server attaches the seven-day direction on At risk rows; the words
  // carry the meaning, the colour only echoes them, as with the ping dots.
  // The hover note is also read out as hidden text: a title alone never
  // reaches a screen reader on an unfocusable element, or a phone without
  // hover (the accessibility pass, 23 December 2026).
  let trendText='';
  if (item.trend) {
    const dir=item.trend.direction;
    const label=dir==='rising'?'↑ Rising':dir==='falling'?'↓ Falling':'→ Steady';
    const note=item.trend.delta ? 'Seeders '+(item.trend.delta>0?'up ':'down ')+
      'by '+count(Math.abs(item.trend.delta))+' over the last 7 days' : 'No seeder change over the last 7 days';
    trendText='<small class="trend '+dir+'" title="'+esc(note)+'">'+label+
      '<span class="sr">. '+esc(note)+'</span></small>';
  }
  const target = new URLSearchParams();
  if (item.searchScope) target.set('match', item.searchScope);
  const baseline = usesTotals ? ' data-reported="'+esc(item.reportedSeeds ?? 'null')+'"' : '';
  const link = '/model/'+encodeURIComponent(repo)+(target.size?'?'+target:'')+(risk && item.hash?'#torrent-'+item.hash:'');
  const size = bytes(item.minSizeBytes);
  // Compare the figures, not the bytes: two torrents a few bytes apart both
  // format to the same size, and "59 GiB–59 GiB" reads as a fault rather than
  // a range (23 December 2026 mobile feedback).
  const maxSize = bytes(item.maxSizeBytes);
  const sizeRange = size && maxSize && maxSize!==size ? size+'–'+maxSize : size;
  const action = item.magnet ? copyButton(item.magnet,'Copy magnet',repo,true)+openButton(item.magnet,repo,true) :
    (item.sites?.length ? torrentAction(item,repo) : '–');
  return `<tr class="entry">
    <td class="identity" data-col="Model"><a class="disclose" data-repo="${esc(repo)}"${baseline} href="${esc(link)}">${esc(repo).replace('/','/<wbr>')}</a>
    ${item.matchingPacks?'<small class="scope">Matching torrents</small>':''}</td>
    <td data-col="Downloads">${count(item.downloads)}</td>
    <td data-col="Size">${esc((usesTotals?sizeRange:bytes(item.sizeBytes)) || '–')}${usesTotals && size && item.partialSizes ? '<small>Known sizes</small>' : ''}</td>
    <td data-col="Seeders">${count(usesTotals?item.reportedSeeds:seeders)}${usesTotals ? countNote(item) : stale ? '<small class="old">Stale</small>' : text?'<small class="alert">'+text+'</small>':''}${trendText}</td>
    ${risk ? '<td data-col="Days at risk" title="Consecutive days at two seeders or fewer">'+count(item.streak)+'<span class="sr"> days at risk</span><span class="sr"> at two seeders or fewer</span></td>' : ''}
    <td data-col="Get torrent">${action}</td><td data-col="Rate">${voteCell(repo,item.votes)}</td>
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
        {col:'Model',html:model(r)+(r.rank != null ? '<small>Rank '+count(r.rank)+(r.score != null ? ' · Index '+esc(String(Math.round(r.score*10)/10)) : '')+'</small>' : '')+(r.downloading != null ? '<small>'+count(r.downloading)+' downloading</small>' : '')},
        {col:'Downloads',html:count(r.downloads)},
        {col:'Size',html:esc(bytes(r.sizeBytes) || '–')},
        {col:'Seeders',html:count(r.seeders)},
        {col:'Get torrent',html:getTorrent(r)},
        {col:'Rate',html:voteCell(r.repo,r.votes)}])},
    {key:'ranking',title:'Ranked by capability',sr:'Artificial Analysis ranking as shown on Pirate Face',
      credit:'Intelligence Index'+(meta.indexVersion?' v'+esc(meta.indexVersion):'')+
        ' by Artificial Analysis, the same ranking Pirate Face\'s page shows.',
      head:['Model','Downloads','Size','Seeders','Get torrent','Rate'],
      row:r=>cells(r,[
        {col:'Model',html:model(r)+(r.rank != null ? '<small>Rank '+count(r.rank)+(r.score != null ? ' · Index '+esc(String(Math.round(r.score*10)/10)) : '')+'</small>' : '')+(r.downloading != null ? '<small>'+count(r.downloading)+' downloading</small>' : '')},
        {col:'Downloads',html:count(r.downloads)},
        {col:'Size',html:esc(bytes(r.sizeBytes) || '–')},
        {col:'Seeders',html:count(r.seeders)},
        {col:'Get torrent',html:getTorrent(r)},
        {col:'Rate',html:voteCell(r.repo,r.votes)}])},
    {key:'needs',title:'Needs seeders',sr:'Models being downloaded with no seeders',
      credit:'Models people are downloading with no seeders, listed by Pirate Face.',
      head:['Model','Downloads','Size','Seeders','Get torrent','Rate'],
      row:r=>cells(r,[
        {col:'Model',html:model(r)+(r.rank != null ? '<small>Rank '+count(r.rank)+(r.score != null ? ' · Index '+esc(String(Math.round(r.score*10)/10)) : '')+'</small>' : '')+(r.downloading != null ? '<small>'+count(r.downloading)+' downloading</small>' : '')},
        {col:'Downloads',html:count(r.downloads)},
        {col:'Size',html:esc(bytes(r.sizeBytes) || '–')},
        {col:'Seeders',html:count(r.seeders)},
        {col:'Get torrent',html:getTorrent(r)},
        {col:'Rate',html:voteCell(r.repo,r.votes)}])},
  ];
  const totalPicks=tables.reduce((n,t)=>n+((sections[t.key] || []).length),0);
  const worthState=meta.state || (!totalPicks && meta.failed ? 'unavailable' : (meta.retained || meta.failed ? 'retained' : 'live'));
  if (worthState==='unavailable' || (!totalPicks && meta.state==='unavailable')) {
    el('out').innerHTML='<section class="pick"><h2>Worth saving unavailable</h2>'+
      '<p class="empty">Pirate Face\'s Worth saving picks are currently unavailable. Swarm Finder does not invent replacement picks.</p></section>';
    return;
  }
  const observed=meta.observedAt || meta.fetchedAt;
  const retained=meta.retainedAt || meta.attemptedAt;
  const statusBanner=(worthState==='retained' || meta.retained || meta.failed)
    ? '<p class="empty" role="status">Showing retained picks from Pirate Face'+
      (observed ? ' (last observed '+esc(minutesAgo(observed))+(retained ? ', retained '+esc(minutesAgo(retained)) : '')+')' : '')+
      '. Live refresh could not be read this cycle.</p>'
    : '';
  el('out').innerHTML=statusBanner+tables.map(t => {
    const rows=sections[t.key] || [];
    const secMeta=meta.sections && meta.sections[t.key];
    const secObserved=(secMeta && secMeta.observedAt) || observed;
    const secNote=secMeta && secMeta.state==='retained' && secMeta.retainedAt
      ? ' Retained '+minutesAgo(secMeta.retainedAt)+' (observed '+minutesAgo(secObserved)+').'
      : ' Mirrored '+minutesAgo(secObserved)+'.';
    const emptyMsg=secMeta && secMeta.state==='unavailable'
      ? 'This section is currently unavailable from the upstream source.'
      : 'Nothing in this section right now.';
    return '<section class="pick"><h2>'+esc(t.title)+'</h2><p class="credit">'+esc(t.credit)+
      secNote+'</p>'+
      (rows.length ? '<table><caption class="sr">'+esc(t.sr)+'. A dash means unknown.</caption><thead><tr>'+
        t.head.map(h=>'<th scope="col" data-col="'+esc(h)+'">'+esc(h)+'</th>').join('')+
        '</tr></thead><tbody>'+rows.map(t.row).join('')+'</tbody></table>'
        : '<p class="empty">'+esc(emptyMsg)+'</p>')+'</section>';
  }).join('');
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

function setFreshness(next) {
  // "Serving cached data" says in words what the monitor's live flag says in
  // JSON: this is the last successful refresh, not a fresh one.
  el('freshness').textContent=next.lastFetch
    ? (next.degraded?'Serving cached data · updated ':'Updated ')+age(next.lastFetch)+(next.mirror?' · Backup mirror':'')
    : 'Update time unknown';
  el('warning').textContent=[
    next.partial?'Live lookup incomplete. Showing catalogue matches.':'',
    next.degraded?'Refresh unavailable. Showing saved reports.':'',
  ].filter(Boolean).join(' ');
}

function renderSources(next) {
  const pings=new Map((next.pings || []).map(p=>[p.name,p]));
  const states={
    healthy:['✓','Healthy'], partial:['◐','Partial'], offline:['×','No answer'], unchecked:['·','Unchecked'],
  };
  const opened=new Set([...el('out').querySelectorAll('details[open]')].map(d=>d.id));
  const rows=next.sources.filter(s=>s.site!=='worthsaving').map(s=>{
    const ping=pings.get(s.site);
    const id='source-'+s.site;
    const state=Object.hasOwn(states,s.state) ? s.state : 'unchecked';
    const [symbol,title]=states[state];
    const prior=ping?.ok === true ? 'Answered' : ping?.ok === false ? 'No answer' : 'Unknown';
    return '<tr><th scope="row"><details id="'+esc(id)+'"'+(opened.has(id)?' open':'')+'>'+
      '<summary>'+esc(label(s.site))+'</summary><dl>'+
      '<dt>Last result</dt><dd>'+prior+(ping?.at ? ' · '+age(ping.at) : '')+'</dd>'+
      '<dt>Last answer</dt><dd>'+exact(ping?.lastOk)+'</dd>'+
      '<dt>Last import success</dt><dd>'+exact(s.fetchedAt)+'</dd>'+
      '<dt>Last import attempt</dt><dd>'+exact(s.attemptedAt)+'</dd>'+
      '<dt>Latest observation</dt><dd>'+exact(s.latestObservedAt)+'</dd>'+
      '<dt>Last failed check</dt><dd>'+exact(ping?.lastFail)+(ping?.fails ? ' · '+count(ping.fails)+' consecutive' : '')+'</dd>'+
      '</dl><a href="/?source='+encodeURIComponent(s.site)+'">Browse this source</a></details></th>'+
      '<td><span class="mobile">Status</span><span class="ping '+state+'"><span aria-hidden="true">'+symbol+
      '</span> '+title+'</span>'+(s.reason && state==='partial'?'<small>'+esc(s.reason)+'</small>':'')+
      '</td><td><span class="mobile">Checked</span>'+age(ping?.at)+'</td>'+
      '<td><span class="mobile">Listings</span>'+count(s.count)+'</td>'+
      '<td><span class="mobile">With counts</span>'+count(s.measured)+'</td></tr>';
  }).join('');
  const dht=next.dht;
  // The one-line status strip answers "is this thing alive right now" before the
  // per-source table does: refresh cycle, DHT publication, dump age.
  const strip=[
    next.lastFetch?'Catalogue updated '+age(next.lastFetch):'Catalogue update time unknown',
    next.degraded?'Refresh currently unavailable':'Refresh targets hourly',
    dht ? (dht.published ? 'DHT estimates published '+age(dht.measuredAt)+(dht.stale?' · no fresh publication':'')+
      ' · '+count(dht.hashes)+' hashes' : 'DHT estimates not published yet') : '',
    '<span id="dumpStatus"></span>',
  ].filter(Boolean);
  el('out').innerHTML='<p class="status-line">'+strip.join(' · ')+'</p>'+
    '<table class="source-table"><caption class="sr">Source coverage and checks. A dash means unknown.</caption>'+
    '<thead><tr><th scope="col">Source</th><th scope="col">Status '+help('status')+'</th><th scope="col">Checked</th>'+
    '<th scope="col">Listings</th><th scope="col">With counts</th></tr></thead><tbody>'+rows+'</tbody></table>'+
    (dht ? '<details><summary>DHT estimates</summary><p>'+
      (dht.published ? 'Published '+age(dht.measuredAt)+(dht.stale?' · No fresh publication':'') : 'No publication yet')+
      ' · '+count(dht.hashes)+' hashes</p></details>' : '')+
    '<details><summary>Coverage and refresh schedule</summary><p>Checks target hourly. Each site updates at its own pace. Pirate Face is sampled in batches. The tracker check covers independently listed public hashes.</p>'+
    (next.gaps||[]).map(g=>'<p><strong>'+esc(g.site)+'</strong> '+esc(g.reason)+'</p>').join('')+'</details>'+
    '<details id="recentChanges"><summary>Recent changes</summary><span id="recentList" class="count-note">Loading…</span>'+
    '<p><a href="https://github.com/chloecaffeinexo/swarm-finder/blob/main/CHANGELOG.md" rel="noopener">Full changelog on GitHub</a></p></details>';
  fillDumpStatus();
  fillRecentChanges();
}
// The build generates /recent.json from the changelog headings, so this is one
// static-file read, fetched once and remembered across renders.
let recentEntries;
async function fillRecentChanges() {
  const paint=()=>{const list=el('recentList');if (!list)return;
    list.innerHTML=(recentEntries||[]).slice(0,3).map(e=>'<div>'+esc(e.title)+'</div>').join('')||
    '<span>The changelog could not be read just now.</span>';};
  if (recentEntries) return paint();
  try {
    const res=await fetch('/recent.json',{signal:AbortSignal.timeout(9000)});
    if (!res.ok) throw Error('unavailable');
    const next=await res.json();
    recentEntries=Array.isArray(next.entries)?next.entries:[];
  } catch { recentEntries=[]; }
  paint();
}
// Dump age for the Sources status strip. The endpoint is cached for 15 minutes,
// so the result is remembered rather than re-fetched on every render.
let dumpStatusText;
async function fillDumpStatus() {
  const set=text=>{const span=el('dumpStatus');if (span)span.textContent=text;};
  if (document.documentElement.dataset.notice==='dump') return set('daily dump unavailable');
  if (dumpStatusText!=null) return set(dumpStatusText);
  try {
    const res=await fetch('/api/dump',{signal:AbortSignal.timeout(9000)});
    const date=res.ok?res.headers.get('X-Swarm-Dump-Date'):null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(date||'')) {dumpStatusText='daily dump dated '+date+' UTC';set(dumpStatusText);}
  } catch { /* the strip is fine without dump age */ }
}

function render() {
  const {total,items,sort,dir,sources}=data;
  setFreshness(data);
  if (worth) {
    el('status').textContent='';
    renderWorth();
    return;
  }
  if (sourcesView) {
    el('status').textContent='';
    renderSources(data);
    return;
  }
  page=data.page;
  if (data.formats) fillFacets('format','Any format',data.formats);
  if (data.licenses) fillFacets('license','Any licence',data.licenses);
  if (data.quants) fillFacets('quant','Any quant',data.quants);
  const onlyWatched=el('watched').checked;
  const shown=(items||[]).filter(item=>!onlyWatched || isWatched(item));
  const usesTotals=!risk && !popular && (shown.length===0 || shown.every(item=>item.reportedSeeds!==undefined));
  syncWatchButtons();
  el('status').textContent=onlyWatched ? count(shown.length)+' watched on this page'
    : total ? count(total)+' models' : 'No matches';

  const active=CONTROLS.filter(id=>id!=='sort' && el(id).value).length;
  el('toggleFilters').textContent='Filters'+(active?' ('+active+')' : '');
  el('toggleTools').textContent=onlyWatched?'Watched only · Export':'Watchlist & export';
  el('reset').hidden=!(active || el('sort').value || query || onlyWatched);
  const notice=el('sourceNotice');
  const delayed=(sources||[]).filter(s=>!['worthsaving','mistral','atomicchat'].includes(s.site) && s.state && s.state!=='healthy');
  notice.hidden=!delayed.length;
  notice.textContent=count(delayed.length)+(delayed.length===1?' source delayed':' sources delayed');
  notice.className=delayed.some(s=>s.state==='offline')?'ping offline':
    delayed.some(s=>s.state==='partial')?'ping partial':'ping unchecked';
  el('intro').innerHTML=popular ? 'Ranked by activity from one recent torrent report.' :
    risk ? (el('availability').value==='low'?'One or two seeds observed in six hours.':introServed) :
    view==='browse' ? (homeRisk!=null && !query ? '<a href="/at-risk">'+count(homeRisk)+' '+(homeRisk===1?'model is':'models are')+
      ' at risk right now</a> &middot; seeders welcome' : '') :
    introServed;
  el('intro').innerHTML+=' <span class="count-note">'+(usesTotals?'Seeders add reported counts across torrents and sources; the same seeder can appear more than once.':risk?'Seeders are from the at-risk torrent.':'Seeders are from the leading torrent.')+' Downloads are shown where available.</span>';
  const head=['Model','Downloads','Size','Seeders',...(risk?['Days at risk']:[]),'Get torrent','Rate']
    .map(name=>'<th scope="col" data-col="'+esc(name)+'">'+esc(name)+'</th>').join('');
  el('out').innerHTML=total && shown.length ? '<div class="pick"><table class="model-list"><caption class="sr">Models. Choose a model to compare its torrents. A dash means unknown. Seeders are '+(usesTotals?'summed reports':'from the leading torrent')+'.</caption><thead><tr>'+head+'</tr></thead><tbody>'+shown.map(item=>row(item,usesTotals)).join('')+'</tbody></table></div>' :
    '<p class="empty">'+(onlyWatched?'No watched models on this page.':'No models match. Try a shorter name or reset the filters. '+
      '<button type="button" data-empty-reset>Reset filters</button>')+'</p>';
  if (!total && !onlyWatched && data.suggestions?.length) {
    const links=data.suggestions.map(name=>'<button type="button" data-suggestion="'+esc(name)+'">'+esc(name)+'</button>').join(' ');
    el('out').insertAdjacentHTML('beforeend','<p>Did you mean: '+links+'</p>');
  }
  for (const p of document.querySelectorAll('.pager')) {
    p.innerHTML=total>50 ? '<button data-step="-1" '+(page===1?'disabled':'')+'>Previous</button><span>'+page+' / '+
      Math.ceil(total/50)+'</span><button data-step="1" '+(50*page>=total?'disabled':'')+'>Next</button>':'';
  }
}

// The home hero was replaced by the live result count beside freshness.

// Home social proof: how many models need seeders right now. One read of the
// cached At risk view; if it is unavailable the intro line simply stays empty.
let homeRisk;
(async()=> {
  if (view!=='browse' || !document.documentElement.classList.contains('home')) return;
  try {
    const res=await fetchCatalogue('view=at-risk',{signal:AbortSignal.timeout(9000)});
    if (!res.ok) return;
    const next=await res.json();
    if (!Number.isFinite(next?.total) || next.total<0) return;
    homeRisk=next.total;
    if (!query) el('intro').insertAdjacentHTML('afterbegin','<a href="/at-risk">'+count(homeRisk)+' '+(homeRisk===1?'model is':'models are')+
      ' at risk right now</a> &middot; seeders welcome');
  } catch { /* the intro line is optional */ }
})();

// Visit metrics: one cookieless ping per tab per five minutes, so the
// auto-refresh, pagination and detail expansions never inflate the count.
// Counted only as daily aggregates; see /privacy for exactly what that means.
(function visitPing() {
  try {
    const last=Number(sessionStorage.getItem('sf-visit-ping'));
    if (Number.isFinite(last) && Date.now()-last<300000) return;
    sessionStorage.setItem('sf-visit-ping',String(Date.now()));
  } catch { /* private mode: the server-side cap is the throttle here */ }
  // keepalive survives the page going away; the same-origin JSON POST is the
  // same shape the vote and view calls use, so nothing new is reachable.
  try {
    fetch('/api/visit',{method:'POST',headers:{'content-type':'application/json'},
      body:'{}',keepalive:true}).catch(()=>{});
  } catch { /* metrics are optional */ }
})();

// The footer's daily dump: upgrade the magnet link from the plain-text fallback
// to a clickable magnet URI. Silent no-op if the endpoint is unavailable.
(async()=>{
  const link=document.getElementById('dumpMagnet');
  if(!link)return;
  if(document.documentElement.dataset.notice==='dump'){
    el('dumpLinks').hidden=true;
    el('dumpUnavailable').hidden=false;
    return;
  }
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
      availability:el('availability').value,owner:el('owner')?.value.trim()||'',
      format:el('format')?.value || pendingSaved.format || '',
      license:el('license').value || pendingSaved.license,quant:el('quant').value || pendingSaved.quant,
      hash:el('hash')?.value.trim()||'',
      minSeeders:el('minSeeders')?.value.trim()||'',
      sizeMin:toBytes(el('sizeMin').value),sizeMax:toBytes(el('sizeMax').value),page:pn>1?pn:''})) {
    if (value) url.set(key,value);
  }
  const [sortKey,dirKey]=el('sort').value.split('.');
  if (sortKey) {url.set('sort',sortKey);url.set('dir',dirKey);}
  url.set('view',view);
  return url;
}
const CSV_FIELDS=['model','hash','format','quant','spec','license','sizeBytes','seeders','leechers','checked','stale','sources'];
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
      model:item.repo, hash:p.hash||'', format:p.format||'', quant:p.quant||'', spec:p.spec||'',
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
      const res=await fetchCatalogue(params,{signal:AbortSignal.timeout(20000)});
      if (!res.ok) throw Error('Export unavailable');
      const next=await res.json();
      if (!Array.isArray(next.rows)) throw Error('Invalid export');
      rows=next.rows;partialExport=!!next.partial || !!next.truncated;
    } catch (error) {
      return noteRate(error.retryAfter ? error.message+' You can still export this page.'
        : 'Export failed. Try again or export this page.');
    }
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
    clearUpdate();
    const browserUrl=new URLSearchParams(url);
    browserUrl.delete('view');
    for (const [key,id] of [['sizeMin','sizeMin'],['sizeMax','sizeMax']]) {
      if (el(id).value) browserUrl.set(key,el(id).value);
    }
    if (el('sort').value) browserUrl.set('sort',el('sort').value);
  if (el('watched').checked) browserUrl.set('watched','1');
    browserUrl.delete('dir');
    history.replaceState(history.state,'',location.pathname+(browserUrl.size?'?'+browserUrl:'')+location.hash);
    el('status').textContent=query && view==='browse' ? 'Checking sources…' : 'Loading…';
    el('out').setAttribute('aria-busy','true');
    // A first visit starts from a blank page: a calm line beats an empty hole while
    // the catalogue arrives. Results already on screen are never covered up.
    if (!el('out').children.length) el('out').innerHTML='<p class="empty loading">Loading the catalogue…</p>';
  }
  try {
    const res=await fetchCatalogue(url,{signal:current.signal});
    const next=await res.json();
    if (!res.ok) throw Error(next.error);
    if (current.signal.aborted) return;
    const apply=()=>{
      closeHelp();
      data=next;
      render();
      el('refresh').textContent='Refresh';
      restorePosition();
      if (focus==='results') {el('results').focus();el('results').scrollIntoView();}
      else if (focus) document.querySelector('[data-sort="'+focus+'"]')?.focus();
    };
    if (automatic && reading()) offerUpdate(apply);
    else apply();
  } catch (error) {
    if (current.signal.aborted) return;
    el('status').textContent=error.retryAfter?'Catalogue busy':'Refresh failed';
    el('refresh').textContent='Retry';
    el('warning').textContent=error.retryAfter?error.message
      : data?'Showing the previous results. Select Retry.':'The catalogue could not load. Select Retry.';
    // With nothing to fall back on, the failure is stated in place with its action.
    if (!data && !el('out').querySelector('.entry,.source-table,.pick'))
      el('out').innerHTML='<p class="empty">The catalogue could not load just now. Select Retry above, or refresh the page.</p>';
  } finally {
    if (!current.signal.aborted) el('out').removeAttribute('aria-busy');
  }
}
let pendingUpdate;
let pointerInResults = false;
el('out').addEventListener('pointerenter', e=>{ if (e.pointerType==='mouse') pointerInResults=true; });
el('out').addEventListener('pointerleave', ()=>{ pointerInResults=false; });

function offerUpdate(apply) {
  pendingUpdate=apply;
  el('applyUpdate').hidden=false;
}
el('applyUpdate').onclick=()=>{
  const apply=pendingUpdate;
  pendingUpdate=null;
  el('applyUpdate').hidden=true;
  apply?.();
  el('results').focus({preventScroll:true});
};
function clearUpdate() {
  pendingUpdate=null;
  el('applyUpdate').hidden=true;
}

function reading() {
  return pointerInResults || el('out').contains(document.activeElement) ||
    document.querySelector('.pager :focus') || window.getSelection()?.toString();
}

const initialResults = history.state?.results;
function rememberResults(link) {
  // Transfer the comparison to the next page in this tab, never into the crawlable URL.
  try {
    sessionStorage.setItem('sf-opening-model', JSON.stringify({
      href:link.href, reported:link.dataset.reported, at:Date.now()
    }));
  } catch {}
  history.replaceState({...history.state,results:{
    y:scrollY, repo:link.dataset.repo, filters:!el('filters').hidden, tools:!el('tools').hidden,
    watched:el('watched').checked,
  }},'');
}
if (initialResults && view!=='model') {
  for (const key of ['filters','tools']) {
    el(key).hidden=!initialResults[key];
    el(key==='filters'?'toggleFilters':'toggleTools').setAttribute('aria-expanded',String(!!initialResults[key]));
  }
  el('watched').checked=!!initialResults.watched;
}
let restoreResults = initialResults;
function restorePosition() {
  if (!restoreResults) return;
  const { y, repo }=restoreResults;
  restoreResults=null;
  [...el('out').querySelectorAll('a[data-repo]')].find(a=>a.dataset.repo===repo)?.focus({preventScroll:true});
  scrollTo(0,y);
}
addEventListener('pageshow',e=>{
  if (e.persisted && view!=='model') {restoreResults=history.state?.results;restorePosition();}
});
const back = el('backResults');
if (back && document.referrer) {
  const ref = new URL(document.referrer);
  if (ref.origin===location.origin && ['/','/popular','/at-risk','/worth-saving'].includes(ref.pathname)) {
    back.href=ref.pathname+ref.search;
    back.addEventListener('click',e=>{
      if (e.button===0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && history.length>1) {
        e.preventDefault();
        history.back();
      }
    });
  }
}
if (back && !document.referrer && params.get('match')) back.href='/?q='+encodeURIComponent(params.get('match'));

const tooltip=document.createElement('div');
tooltip.className='help-popover';
tooltip.hidden=true;
tooltip.setAttribute('aria-hidden','true');
document.body.append(tooltip);
let helpButton=null, pinned=false, closeHelpTimer;
function closeHelp() {
  clearTimeout(closeHelpTimer);
  helpButton?.setAttribute('aria-expanded','false');
  helpButton=null;
  tooltip.hidden=true;
  pinned=false;
}
function positionHelp() {
  if (!helpButton?.isConnected) {closeHelp();return;}
  const trigger=helpButton.getBoundingClientRect();
  const width=tooltip.offsetWidth;
  tooltip.style.left=Math.max(8,Math.min(trigger.left,document.documentElement.clientWidth-width-8))+'px';
  tooltip.style.top=(trigger.bottom+tooltip.offsetHeight+8<innerHeight ?
    trigger.bottom : Math.max(0,trigger.top-tooltip.offsetHeight))+'px';
}
function showHelp(button, pin=false) {
  if (pinned && helpButton!==button && !pin) return;
  if (helpButton!==button) closeHelp();
  clearTimeout(closeHelpTimer);
  helpButton=button;
  pinned=pin || pinned;
  tooltip.textContent=HELP[button.dataset.help][1];
  tooltip.hidden=false;
  button.setAttribute('aria-expanded','true');
  positionHelp();
}
function maybeCloseHelp() {
  clearTimeout(closeHelpTimer);
  closeHelpTimer=setTimeout(()=>{
    if (!pinned && helpButton!==document.activeElement && !helpButton?.matches(':hover') && !tooltip.matches(':hover')) closeHelp();
  },180);
}
document.addEventListener('pointerover',e=>{
  const button=e.target.closest('[data-help]');
  if (button && e.pointerType==='mouse') showHelp(button);
});
document.addEventListener('pointerout',e=>{
  if (e.target.closest('[data-help]') || e.target===tooltip) maybeCloseHelp();
});
document.addEventListener('focusin',e=>{
  if (e.target.matches('[data-help]')) showHelp(e.target);
});
document.addEventListener('focusout',maybeCloseHelp);
document.addEventListener('keydown',e=>{
  if (e.key==='Escape' && helpButton) {e.preventDefault();closeHelp();}
});
document.addEventListener('click',e=>{
  const button=e.target.closest('[data-help]');
  if (!button) { if (!tooltip.contains(e.target)) closeHelp(); return; }
  e.preventDefault();
  if (pinned && button===helpButton) closeHelp();
  else showHelp(button,true);
});
addEventListener('resize',()=>{if(helpButton) positionHelp();});
addEventListener('scroll',()=>{if(helpButton) positionHelp();},true);

function openTorrent(id, focus=true) {
  const row=el(id);
  if (!row?.classList.contains('torrent-row')) return;
  const outer=row.closest('.other-listings');
  if (outer) outer.open=true;
  const details=row.firstElementChild;
  details.open=true;
  if (focus) details.querySelector('summary')?.focus({preventScroll:true});
  row.scrollIntoView({block:'start'});
}

function followFooterLink() {
  const target=el(location.hash.slice(1));
  if (!target || target.classList.contains('torrent-row')) return;
  for (let node=target;node;node=node.parentElement) if (node.tagName==='DETAILS') node.open=true;
}
addEventListener('hashchange',followFooterLink);
followFooterLink();

el('f').onsubmit=e=>{
  e.preventDefault();
  const term=el('q').value.trim();
  if (view==='model') { location.assign('/?q='+encodeURIComponent(term)); return; }
  query=term;el('sort').options[0].textContent=query?'Relevance':'Most viewed';page=1;load();
};
for (const id of CONTROLS) el(id).onchange=()=>{
  delete pendingSaved[id];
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
  query='';el('sort').options[0].textContent=view==='browse'?'Most viewed':'Default order';page=1;load();
};
// The empty state's Reset filters button does exactly what the controls' Reset does.
document.addEventListener('click',e=>{ if (e.target.closest('[data-empty-reset]')) el('reset').click(); });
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
  const showAll=e.target.closest('a[data-show-all]');
  if (showAll && e.button===0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    params.delete('match');
    params.delete('reported');
    liveBaseline=null;
    history.replaceState(history.state,'',showAll.href);
    loadModel();
    el('results').focus();
    return;
  }
  const link=e.target.closest('a[data-repo]');
  if (link && view!=='model' && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) rememberResults(link);
  const packLink=e.target.closest('a[data-show-pack]');
  if (packLink) {
    e.preventDefault();
    history.replaceState(history.state,'','#'+packLink.dataset.showPack);
    openTorrent(packLink.dataset.showPack);
    return;
  }
  const btn=e.target.closest('button');
  if (!btn || btn.dataset.help) return;
  if (btn.dataset.related) {loadRelatives(btn);return;}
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
    btn.setAttribute('aria-label',(on?'Unwatch torrent ':'Watch torrent ')+btn.dataset.variant);
    btn.title=on?'Unwatch torrent':'Watch torrent';
    if (view!=='model' && el('watched').checked) render();
    return;
  }
  if (rate) {handleRate(btn);return;}
  if (btn.id==='watchAlerts') {toggleAlerts();return;}
  if (btn.id==='watchAlertsOff') {turnAlertsOff();return;}
  if (btn.dataset.historyDays) {
    const nextDays=Number(btn.dataset.historyDays)===30?30:7;
    historyDays=nextDays;
    if (modelItem?.repo) loadModelHistory(modelItem.repo,nextDays,true,true);
    return;
  }
  if (watch!=null) {
    if (watches.has(watch)) watches.delete(watch); else watches.add(watch);
    saveWatches(); syncWatchButtons(watch);
    if (view!=='model' && el('watched').checked) render();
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
    el('sort').value=sort+'.'+(data.sort===sort ? (data.dir==='asc'?'desc':'asc') : ['repo','minSizeBytes'].includes(sort)?'asc':'desc');
    page=1;load({focus:sort});
  }
});
function openingCount() {
  const legacy=params.get('reported');
  if (!model) return null;
  try {
    const saved=JSON.parse(sessionStorage.getItem('sf-opening-model'));
    sessionStorage.removeItem('sf-opening-model');
    if (saved?.href===location.href && Date.now()-saved.at<60000) return saved.reported ?? legacy;
  } catch {}
  return legacy;
}
const openingBaseline=openingCount();
let liveBaseline=openingBaseline;
// Keyboard focus inside the model page survives a repaint. Each focusable
// control is named by what it does (its disclosure, action data or link), and
// the same control is focused again after the new markup is in place. When a
// name repeats, the occurrence that held focus is preferred.
const MODEL_FOCUSABLE='a[href],button,summary,input,select,textarea,[tabindex]';
function modelFocusName(node) {
  const d=node.dataset || {};
  if (node.tagName==='SUMMARY') {
    const disclosure=node.parentElement?.dataset?.disclosure;
    return disclosure ? 'summary:'+disclosure : 'summary-text:'+node.textContent.trim();
  }
  if (d.historyDays) return 'history:'+d.historyDays;
  if (d.watchPack) return 'watch-pack:'+d.watchPack;
  if (d.watch) return 'watch:'+d.watch;
  if (d.copy!=null) return 'copy:'+d.copy;
  if (d.rate) return 'rate:'+d.rate+':'+(d.repo || '');
  if (d.help) return 'help:'+d.help;
  if (d.related) return 'related:'+d.related;
  if (d.showPack) return 'show-pack:'+d.showPack;
  if (d.showAll!=null) return 'show-all';
  if (node.tagName==='A') return 'href:'+(node.getAttribute('href') || '');
  return 'control:'+node.tagName+':'+(node.id || node.getAttribute('aria-label') || node.textContent.trim());
}
function modelFocusKey(node) {
  if (!node || node===document.body || !node.closest?.('#out')) return null;
  const key=modelFocusName(node);
  let nth=0;
  for (const n of node.closest('#out').querySelectorAll(MODEL_FOCUSABLE)) {
    if (n===node) break;
    if (modelFocusName(n)===key) nth++;
  }
  return {key,nth};
}
function restoreModelFocus(out, saved) {
  const matches=[...out.querySelectorAll(MODEL_FOCUSABLE)].filter(n=>modelFocusName(n)===saved.key);
  const target=matches[saved.nth] || matches[0];
  if (target) target.focus({preventScroll:true});
}
let modelItem;
let modelHistory;
let historyDays=7;
function paintModel(item,next) {
  const out=el('out');
  const activeEl=out.contains(document.activeElement) ? document.activeElement : null;
  const focusKey=modelFocusKey(activeEl);

  const open=new Set([...out.querySelectorAll('details[open][data-disclosure]')].map(d=>d.dataset.disclosure));
  const related=open.has('related') ? out.querySelector('.related') : null;
  const historyOpen=open.has('history');
  if (modelItem && !(modelItem.matchingPacks && !item.matchingPacks)) liveBaseline=String(modelItem.reportedSeeds);
  const first=!modelItem;
  modelItem=item;
  closeHelp();
  out.innerHTML='<div class="model-page">'+details(item,next,open)+'</div>';
  if (related && next.lastFetch===data?.lastFetch) out.querySelector('.related')?.replaceWith(related);
  data=next;
  el('status').textContent='';
  el('refresh').textContent='Refresh';
  setFreshness(next);
  if (!next.partial && !next.degraded) el('freshness').textContent='';
  trackView(item.repo);
  if (modelHistory) paintHistory(modelHistory,historyOpen);
  if (first) {
    if (location.hash.startsWith('#torrent-')) openTorrent(location.hash.slice(1));
    loadModelHistory(item.repo);
  }
  if (focusKey) restoreModelFocus(out,focusKey);
}
async function loadModel({automatic=false}={}) {
  // First paint without the network: the page function embeds this model's own
  // item as JSON (lib/views.mjs), so the page arrives whole instead of showing
  // a loading line that the full listing then replaces (the mobile audit put
  // the model page's layout shift at 0.599 from exactly that swap). The ?match
  // filter narrows packs server-side, so it still takes the fetch path, as do
  // the manual refresh and the five-minute refresh.
  if (!automatic && !modelItem && !params.get('match')) {
    const inline=document.getElementById('modelData');
    if (inline) {
      inline.remove();
      try {
        const parsed=JSON.parse(inline.textContent);
        if (parsed.item?.repo?.toLowerCase()===model.toLowerCase()) {
          paintModel(parsed.item,{items:[parsed.item],total:1,
            lastFetch:parsed.fetchedAt,mirror:false,degraded:false,partial:false});
          return;
        }
      } catch { /* A corrupt embed falls through to the fetch. */ }
    }
  }
  controller?.abort();
  const current=controller=new AbortController();
  if (!automatic) {
    clearUpdate();
    el('status').textContent='Loading…';
    el('out').setAttribute('aria-busy','true');
    if (!el('out').children.length) el('out').innerHTML='<p class="empty loading">Loading the catalogue…</p>';
  }
  try {
    const url=new URLSearchParams({model});
    if (params.get('match')) url.set('q',params.get('match'));
    const res=await fetchCatalogue(url,{signal:current.signal});
    const next=await res.json();
    if (!res.ok) throw Error(next.error);
    if (current.signal.aborted) return;
    const item=(next.items||[]).find(it=>it.repo?.toLowerCase()===model.toLowerCase());
    const apply=()=>{
      if (item) paintModel(item,next);
      else {
        data=next;
        render();
        el('status').textContent='No exact model match';
        if (next.total>50) el('out').insertAdjacentHTML('beforeend','<p><a href="/?q='+encodeURIComponent(model)+'">See all matching results</a></p>');
        for (const p of document.querySelectorAll('.pager')) p.innerHTML='';
      }
    };
    if (automatic && reading()) offerUpdate(apply);
    else apply();
  } catch (error) {
    if (current.signal.aborted) return;
    el('status').textContent=error.retryAfter?'Catalogue busy':'Refresh failed';
    el('refresh').textContent='Retry';
    el('warning').textContent=error.retryAfter?error.message
      : modelItem?'Showing the previous results. Select Retry.':'The catalogue could not load. Select Retry.';
    if (!modelItem) el('out').innerHTML='<p class="empty">The model could not load just now. Select Retry above, or refresh the page.</p>';
  } finally {
    if (!current.signal.aborted) el('out').removeAttribute('aria-busy');
  }
}
async function loadRelatives(button) {
  const section=button.closest('section');
  const status=section.querySelector('.related-status');
  button.disabled=true;
  status.textContent='Loading…';
  try {
    const url=new URLSearchParams({model,related:button.dataset.related,relatedPage:button.dataset.page});
    const res=await fetchCatalogue(url,{signal:AbortSignal.timeout(9000)});
    if (!res.ok) throw Error('Related versions unavailable');
    const result=await res.json();
    if (!result.group || result.lastFetch!==data.lastFetch) {
      status.textContent='Related versions changed. Refresh to see the updated order.';
      return;
    }
    const list=section.querySelector('ul');
    const previous=list.lastElementChild;
    list.insertAdjacentHTML('beforeend',relatedLinks(result.group.entries));
    status.textContent='';
    (previous?.nextElementSibling || list.firstElementChild)?.querySelector('a')?.focus();
    if (result.group.more) button.dataset.page=Number(button.dataset.page)+1;
    else button.remove();
  } catch (error) {
    status.textContent=error.retryAfter?error.message:'Could not load more versions. Try again.';
  } finally {button.disabled=false;}
}
setInterval(()=>{
  if (!document.hidden && !el('out').hasAttribute('aria-busy')) {
    if (view==='model') loadModel({automatic:true});
    else load({automatic:true});
  }
},3600000);
view==='model'?loadModel():load();
// Alerts: register the service worker (it only displays), sync the toggle,
// then check on load and every fifteen minutes while the page is open.
syncAlertsButton();
if ('serviceWorker' in navigator && (location.protocol==='https:' || ['localhost','127.0.0.1'].includes(location.hostname)))
  navigator.serviceWorker.register('/sw.js').catch(()=>{});
setTimeout(checkWatchAlerts,15000);
setInterval(checkWatchAlerts,3600000);

// ---- seeder history on the model page: the refresh cycle's own daily
// observations, one point per UTC day, drawn as a plain SVG polyline so no
// chart library is needed. The page is complete without it. ----
function sparkline(history) {
  const values=history.seeders || [];
  const observed=values.map((v,i)=>v==null?null:[i,v]).filter(Boolean);
  if (!observed.length) return '';
  const max=Math.max(...observed.map(([,v])=>v));
  const W=150,H=36,P=3;
  const span=Math.max(1,values.length-1);
  const x=i=>P+(W-2*P)*(i/span);
  const y=v=>max>0 ? H-P-(H-2*P)*(v/max) : H-P;
  // Missing days stay gaps: split contiguous observed runs into separate
  // polylines instead of drawing a line across unobserved days.
  const segments=[];
  let current=[];
  for (let i=0;i<values.length;i++) {
    if (values[i]==null) {
      if (current.length) { segments.push(current); current=[]; }
    } else current.push([i,values[i]]);
  }
  if (current.length) segments.push(current);
  const shapes=segments.map(seg=>seg.length>=2
    ? '<polyline points="'+seg.map(([i,v])=>Math.round(x(i))+','+Math.round(y(v))).join(' ')+'"/>'
    : '<circle cx="'+x(seg[0][0]).toFixed(1)+'" cy="'+y(seg[0][1]).toFixed(1)+'" r="2"/>').join('');
  const [li,lv]=observed[observed.length-1];
  const obsCount=Number.isFinite(history.observed)?history.observed:observed.length;
  const hasGaps=obsCount<values.length;
  const dirWord=history.direction==='unknown' || !history.direction?'too early to tell':history.direction;
  return '<svg class="spark" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Best known seeders per day over the last '+
    count(history.days.length)+' days: '+dirWord+', '+count(obsCount)+' of '+count(history.days.length)+' days observed'+
    (hasGaps?', gaps mark missing days':'')+'">'+
    shapes+'<circle cx="'+x(li).toFixed(1)+'" cy="'+y(lv).toFixed(1)+'" r="2.5"/></svg>';
}
function paintHistory(history, open = false) {
  const box=el('modelHistory');
  const values=history?.seeders || [];
  const obsCount=Number.isFinite(history?.observed)?history.observed:values.filter(v=>v!=null).length;
  if (!box || !values.length || !obsCount) return;
  const graphic=sparkline(history);
  // The direction is words first (the sparkline only echoes it), so the label
  // reads cleanly beside the chart instead of hiding in a tooltip.
  const dir=obsCount<2?'unknown':(history.direction||'unknown');
  const word=dir==='rising'?'Rising':dir==='falling'?'Falling':
    dir==='steady'?'Steady':'Too early to tell';
  const win=history.window===30?30:7;
  const deltaText=Number.isFinite(history.delta)
    ? 'Change: '+(history.delta>0?'+':'')+count(history.delta)+' seeders'
    : 'Change: unknown (too few observed days)';
  const gapLegend=obsCount<history.days.length
    ? 'Gaps mark days with no observation (unknown, not zero).'
    : 'Missing days are shown as gaps (unknown, not zero).';
  const streakText=history.streak>0
    ? ' · At risk for '+count(history.streak)+' consecutive day'+(history.streak===1?'':'s')
    : '';
  const controls='<div class="history-controls" role="group" aria-label="History window">'+
    '<button type="button" class="hist-win'+(win===7?' on':'')+'" data-history-days="7" aria-pressed="'+(win===7)+'">7 days</button>'+
    '<button type="button" class="hist-win'+(win===30?' on':'')+'" data-history-days="30" aria-pressed="'+(win===30)+'">30 days</button>'+
    '</div>';
  box.innerHTML='<details data-disclosure="history"'+(open?' open':'')+'><summary>History</summary>'+
    '<div class="history"><strong>Best observed count</strong>'+controls+graphic+
    '<span class="trend '+esc(dir)+'">'+word+' · last '+count(history.days.length)+' days</span>'+
    '<p class="history-meta">'+esc(deltaText)+' · '+count(obsCount)+' of '+count(history.days.length)+' days observed'+esc(streakText)+'. '+esc(gapLegend)+'</p></div></details>';
}
async function loadModelHistory(repo, days = historyDays, open = false, focusButton = false) {
  try {
    const res=await fetch('/api/history?repo='+encodeURIComponent(repo)+'&days='+encodeURIComponent(String(days)),{signal:AbortSignal.timeout(9000)});
    if (!res.ok) return;
    const history=await res.json();
    if (!history.seeders?.length) return;
    modelHistory=history;
    paintHistory(history,open);
    if (focusButton) {
      el('modelHistory')?.querySelector('[data-history-days="'+days+'"]')?.focus?.();
      const word=history.direction==='rising'?'Rising':history.direction==='falling'?'Falling':
        history.direction==='steady'?'Steady':'Too early to tell';
      noteRate(days+'-day history loaded: '+word+'.');
    }
  } catch { /* Optional history. */ }
}
