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
const catalogueCache = 'sf-catalogue-v1';
async function rememberCatalogue(url, response) {
  if (!globalThis.caches) return;
  const cache = await caches.open(catalogueCache);
  await cache.put(url, response);
  const keys = await cache.keys();
  for (const key of keys.slice(0, -12)) await cache.delete(key);
}

async function fetchCatalogue(queryString, options = {}) {
  const url = '/api/catalog?' + queryString;
  const params = new URLSearchParams(queryString);
  const canFallback = !params.has('export') && !params.has('related');
  if (Date.now() >= catalogueRetryAt) {
    try {
      const timeout = AbortSignal.timeout(canFallback ? 5000 : 20000);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      const response = await fetch(url, {...options, signal});
      if (response.ok) {
        if (canFallback) rememberCatalogue(url, response.clone()).catch(()=>{});
        return response;
      }
      if (response.status === 429) {
        const wait = Number(response.headers.get('Retry-After'));
        catalogueRetryAt = Date.now() + (wait > 0 ? wait : 60) * 1000;
      } else if (response.status < 500 && response.status !== 408) return response;
    } catch (error) {
      if (options.signal?.aborted) throw error;
    }
  }
  if (canFallback) {
    let saved;
    try {
      const previous=await globalThis.caches?.match(url,{cacheName:catalogueCache});
      if (previous) saved=await previous.json();
    } catch { /* Browser storage can be unavailable. */ }
    try {
      const {savedCatalogue}=await import('/catalogue-backup.mjs');
      const snapshot=await savedCatalogue(params);
      if (saved?.lastFetch && saved.lastFetch >= snapshot.lastFetch)
        return Response.json({...saved,degraded:true});
      return Response.json(snapshot);
    } catch {
      if (saved?.lastFetch) return Response.json({...saved,degraded:true});
    }
  }
  const retryAfter = Math.max(0, Math.ceil((catalogueRetryAt-Date.now())/1000));
  throw Object.assign(Error('Catalogue temporarily unavailable.'), {retryAfter});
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
  if (view==='popular' || view==='at-risk') {
    el('q').placeholder='Filter these models';
    el('f').querySelector('button[type=submit]').textContent='Filter';
  }
}
if (worth) {
  // Worth saving keeps its own picks; the search goes to Browse.
  el('controls').hidden=true;
}
if (sourcesView) el('controls').hidden=true;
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
  return '<a class="btn'+(icon?' icon':'')+'" href="'+href+'" aria-label="Open magnet for '+esc(context)+'"'+(icon?' title="Open magnet"':'')+'>'+(icon?ICON.open+'<span class="magnet-word">Magnet</span>':'Open magnet')+'</a>';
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
  const unknown = !!votes?.unavailable;
  const up=unknown ? null : votes?.up || 0, down=unknown ? null : votes?.down || 0;
  const button = (dir,glyph) => {
    const value=dir==='up'?up:down;
    return '<button class="vote '+(mine===dir?'mine':'')+'" data-rate="'+dir+
      '" data-repo="'+esc(repo)+'" data-up="'+(up ?? '')+'" data-down="'+(down ?? '')+
      '" aria-label="'+glyph+' '+(value===null?'count unavailable':count(value))+' Rate '+esc(repo)+' '+(dir==='up'?'good':'bad')+
      '"'+(mine?' disabled':'')+'>'+glyph+' '+count(value)+'</button>';
  };
  return '<span class="votes">'+button('up','▲')+button('down','▼')+'</span>';
}
function paintVotes(repo,votes) {
  for (const b of document.querySelectorAll('.vote[data-repo="'+CSS.escape(repo)+'"]')) {
    const dir=b.dataset.rate;
    if (votes) { b.dataset.up=votes.up||0; b.dataset.down=votes.down||0; }
    b.disabled=Boolean(myVotes[repo]);
    b.classList.toggle('mine',myVotes[repo]===dir);
    const raw=dir==='up'?b.dataset.up:b.dataset.down;
    const value=raw==='' ? null : Number(raw);
    b.textContent=(dir==='up'?'▲ ':'▼ ')+count(value);
    b.setAttribute('aria-label',(dir==='up'?'▲ ':'▼ ')+(value===null?'count unavailable':count(value))+' Rate '+repo+' '+(dir==='up'?'good':'bad'));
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
  if (box) box.textContent=watches.size || watchedPacks.size ? watches.size+(watches.size===1?' model, ':' models, ')+watchedPacks.size+(watchedPacks.size===1?' torrent watched':' torrents watched') : '';
}
function exportWatches() {
  if (!watches.size && !watchedPacks.size) return noteRate('Nothing watched yet. Star a model or torrent first.');
  const payload=JSON.stringify({version:2,exported:new Date().toISOString(),watches:[...watches].sort(),packs:[...watchedPacks].sort()});
  if (!navigator.clipboard?.writeText) return window.prompt('Copy your watchlist',payload);
  navigator.clipboard.writeText(payload).then(
    ()=>noteRate('Watchlist copied ('+watches.size+(watches.size===1?' model, ':' models, ')+watchedPacks.size+(watchedPacks.size===1?' torrent':' torrents')+').'),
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
  status: ['How are source statuses decided?', 'Answered last check means the source responded and its import completed. Incomplete data is Partial. No answer means the last check received no reply. Checks expire after 26 hours.'],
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
    '</a><span>'+count(entry.reportedSeeds)+' reported seed'+(entry.reportedSeeds===1?'':'s')+countNote(entry)+'</span></li>').join('');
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
      !p.magnet ? 'No magnet' : '', p.peak === 0 ? (next.savedRanking?'No seeds in six hours before last update':'No seeds observed in six hours') :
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
  const headline = isLegacy ? 'Leading torrent · '+count(item.seeders)+(item.seeders===1?' seed':' seeds') : count(item.reportedSeeds)+' reported seed'+(item.reportedSeeds===1?'':'s')+' '+help('seeds');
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
    '<div class="torrent-panel"><div class="torrent-grid torrent-head"><span>Variant '+help('variant')+'</span><span>Size '+help('size')+'</span>'+
      '<span>Reported seeds '+help('seeds')+'</span><span>Leechers '+help('leechers')+'</span></div>'+
    choices.slice(0,eligible.length).map(packRow).join('')+'</div>'+
    (separate.length ? '<details class="other-listings" data-disclosure="other"'+(open.has('other')?' open':'')+
      '><summary>Other listings · '+count(separate.length)+'</summary><p class="count-note">Excluded from the reported total.</p>'+
      choices.slice(eligible.length).map(packRow).join('')+'</details>' : '')+
    relatedVersions(item,open)+'<div id="modelHistory"></div>'+
    '';
}
function torrentAction(item,variant) {
  const {repo,hash,sites,magnet}=item;
  const target=sites.find(s=>s.torrentUrl) || sites[0];
  const context=variant || repo+' '+(hash||'').slice(0,9);
  return magnet ? copyButton(magnet,'Copy magnet',context,true)+openButton(magnet,context,true) :
    item.request && target.site==='huggingface' ? '<button data-ask="'+esc(askUrl(repo))+'">Request listing</button>' :
    linkOrText(target.torrentUrl || target.url,target.torrentUrl?'.torrent':target.gated?'Licence':target.site==='libreagi'?'Members only':target.site==='huggingface'?'Files':'View source','btn');
}
// Only exact publisher accounts are mapped. A repacker's account is not evidence
// that it represents the company that created a model.
const publisherMarks = {
  'facebook':'M2 16Q3 0 11 11L15 17Q22 23 22 15Q20 2 14 9L8 17Q2 22 2 16Z',
  'meta-models':'M2 16Q3 0 11 11L15 17Q22 23 22 15Q20 2 14 9L8 17Q2 22 2 16Z',
  'meta-llama':'M2 16Q3 0 11 11L15 17Q22 23 22 15Q20 2 14 9L8 17Q2 22 2 16Z',
  qwen:'M12 1l3 6 7 1-4 6 1 7-7-3-7 3 1-7-4-6 7-1zM6 14l9-7 4 14',
  'deepseek-ai':'M2 9q7 5 13 1l2-5 2 3 4-1-3 5q-2 9-12 6zM8 12l3 3',
  mistralai:'M3 20V5h4l5 7 5-7h4v15h-4v-8l-5 7-5-7v8z',
  google:'M12 1Q13 11 23 12 13 13 12 23 11 13 1 12 11 11 12 1Z',
  microsoft:'M12 2l10 6v9l-10 5-10-5V8zM2 8l10 5 10-5M12 13v9'
};
// Gold marks adapted from Simple Icons 16.41.0; source and identity links are in docs/brand-icons.md.
const filledPublisherMarks = {
  'nvidia':'M8.948 8.798v-1.43a6.7 6.7 0 0 1 .424-.018c3.922-.124 6.493 3.374 6.493 3.374s-2.774 3.851-5.75 3.851c-.398 0-.787-.062-1.158-.185v-4.346c1.528.185 1.837.857 2.747 2.385l2.04-1.714s-1.492-1.952-4-1.952a6.016 6.016 0 0 0-.796.035m0-4.735v2.138l.424-.027c5.45-.185 9.01 4.47 9.01 4.47s-4.08 4.964-8.33 4.964c-.37 0-.733-.035-1.095-.097v1.325c.3.035.61.062.91.062 3.957 0 6.82-2.023 9.593-4.408.459.371 2.34 1.263 2.73 1.652-2.633 2.208-8.772 3.984-12.253 3.984-.335 0-.653-.018-.971-.053v1.864H24V4.063zm0 10.326v1.131c-3.657-.654-4.673-4.46-4.673-4.46s1.758-1.944 4.673-2.262v1.237H8.94c-1.528-.186-2.73 1.245-2.73 1.245s.68 2.412 2.739 3.11M2.456 10.9s2.164-3.197 6.5-3.533V6.201C4.153 6.59 0 10.653 0 10.653s2.35 6.802 8.948 7.42v-1.237c-4.84-.6-6.492-5.936-6.492-5.936z',
  'bytedance':'M19.8772 1.4685L24 2.5326v18.9426l-4.1228 1.0563V1.4685zm-13.3481 9.428l4.115 1.0641v8.9786l-4.115 1.0642v-11.107zM0 2.572l4.115 1.0642v16.7354L0 21.428V2.572zm17.4553 5.6205v11.107l-4.1228-1.0642V9.2568l4.1228-1.0642z',
  'moonshotai':'m1.053 16.91 9.538 2.55a21 20.981 0 0 0 .06 2.031l5.956 1.592a12 11.99 0 0 1-15.554-6.172m-1.02-5.79 11.352 3.035a21 20.981 0 0 0-.469 2.01l10.817 2.89a12 11.99 0 0 1-1.845 2.004L.658 15.918a12 11.99 0 0 1-.625-4.796m1.593-5.146L13.573 9.17a21 20.981 0 0 0-1.01 1.874l11.297 3.02a21 20.981 0 0 1-.67 2.362l-11.55-3.087L.125 10.26a12 11.99 0 0 1 1.499-4.285ZM6.067 1.58l11.285 3.016a21 20.981 0 0 0-1.688 1.719l7.824 2.091a21 20.981 0 0 1 .513 2.664L2.107 5.218a12 11.99 0 0 1 3.96-3.638M21.68 4.866 7.222 1.003A12 11.99 0 0 1 21.68 4.866',
  'apple':'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701',
  'intel':'M20.42 7.345v9.18h1.651v-9.18zM0 7.475v1.737h1.737V7.474zm9.78.352v6.053c0 .513.044.945.13 1.292.087.34.235.618.44.828.203.21.475.359.803.451.334.093.754.136 1.255.136h.216v-1.533c-.24 0-.445-.012-.593-.037a.672.672 0 0 1-.39-.173.693.693 0 0 1-.173-.377 4.002 4.002 0 0 1-.037-.606v-2.182h1.193v-1.416h-1.193V7.827zm-3.505 2.312c-.396 0-.76.08-1.082.241-.327.161-.6.384-.822.668l-.087.117v-.902H2.658v6.256h1.639v-3.214c.018-.588.16-1.02.433-1.299.29-.297.642-.445 1.044-.445.476 0 .841.149 1.082.433.235.284.359.686.359 1.2v3.324h1.663V12.97c.006-.89-.229-1.595-.686-2.09-.458-.495-1.1-.742-1.917-.742zm10.065.006a3.252 3.252 0 0 0-2.306.946c-.29.29-.525.637-.692 1.033a3.145 3.145 0 0 0-.254 1.273c0 .452.08.878.241 1.274.161.395.39.742.674 1.032.284.29.637.526 1.045.693.408.173.86.26 1.342.26 1.397 0 2.262-.637 2.782-1.23l-1.187-.904c-.248.297-.841.699-1.583.699-.464 0-.847-.105-1.138-.321a1.588 1.588 0 0 1-.593-.872l-.019-.056h4.915v-.587c0-.451-.08-.872-.235-1.267a3.393 3.393 0 0 0-.661-1.033 3.013 3.013 0 0 0-1.02-.692 3.345 3.345 0 0 0-1.311-.248zm-16.297.118v6.256h1.651v-6.256zm16.278 1.286c1.132 0 1.664.797 1.664 1.255l-3.32.006c0-.458.525-1.255 1.656-1.261zm7.073 3.814a.606.606 0 0 0-.606.606.606.606 0 0 0 .606.606.606.606 0 0 0 .606-.606.606.606 0 0 0-.606-.606zm-.008.105a.5.5 0 0 1 .002 0 .5.5 0 0 1 .5.501.5.5 0 0 1-.5.5.5.5 0 0 1-.5-.5.5.5 0 0 1 .498-.5zm-.233.155v.699h.13v-.285h.093l.173.285h.136l-.18-.297a.191.191 0 0 0 .118-.056c.03-.03.05-.074.05-.136 0-.068-.02-.117-.063-.154-.037-.038-.105-.056-.185-.056zm.13.099h.154c.019 0 .037.006.056.012a.064.064 0 0 1 .037.031c.013.013.012.031.012.056a.124.124 0 0 1-.012.055.164.164 0 0 1-.037.031c-.019.006-.037.013-.056.013h-.154Z',
  'baidu':'M9.154 0C7.71 0 6.54 1.658 6.54 3.707c0 2.051 1.171 3.71 2.615 3.71 1.446 0 2.614-1.659 2.614-3.71C11.768 1.658 10.6 0 9.154 0zm7.025.594C14.86.58 13.347 2.589 13.2 3.927c-.187 1.745.25 3.487 2.179 3.735 1.933.25 3.175-1.806 3.422-3.364.252-1.555-.995-3.364-2.362-3.674a1.218 1.218 0 0 0-.261-.03zM3.582 5.535a2.811 2.811 0 0 0-.156.008c-2.118.19-2.428 3.24-2.428 3.24-.287 1.41.686 4.425 3.297 3.864 2.617-.561 2.262-3.68 2.183-4.362-.125-1.018-1.292-2.773-2.896-2.75zm16.534 1.753c-2.308 0-2.617 2.119-2.617 3.616 0 1.43.121 3.425 2.988 3.362 2.867-.063 2.553-3.238 2.553-3.988 0-.745-.62-2.99-2.924-2.99zm-8.264 2.478c-1.424.014-2.708.925-3.323 1.947-1.118 1.868-2.863 3.05-3.112 3.363-.25.309-3.61 2.116-2.864 5.42.746 3.301 3.365 3.237 3.365 3.237s1.93.19 4.171-.31c2.24-.495 4.17.123 4.17.123s5.233 1.748 6.665-1.616c1.43-3.364-.808-5.109-.808-5.109s-2.99-2.306-4.736-4.798c-1.072-1.665-2.348-2.268-3.528-2.257zm-2.234 3.84l1.542.024v8.197H7.758c-1.47-.291-2.055-1.292-2.13-1.462-.072-.173-.488-.976-.268-2.343.635-2.049 2.447-2.196 2.447-2.196h1.81zm3.964 2.39v3.881c.096.413.612.488.612.488h1.614v-4.343h1.689v5.782h-3.915c-1.517-.39-1.59-1.465-1.59-1.465v-4.317zm-5.458 1.147c-.66.197-.978.708-1.05.928-.076.22-.247.78-.1 1.269.294 1.095 1.248 1.144 1.248 1.144h1.37v-3.34z',
  'snowflake':'M24 3.459c0 .646-.418 1.18-1.141 1.18-.723 0-1.142-.534-1.142-1.18 0-.647.419-1.18 1.142-1.18.723 0 1.141.533 1.141 1.18zm-.228 0c0-.533-.38-.951-.913-.951s-.913.38-.913.95c0 .533.38.952.913.952.57 0 .913-.419.913-.951zm-1.37-.533h.495c.266 0 .456.152.456.38 0 .153-.076.229-.19.305l.19.266v.038h-.266l-.19-.266h-.229v.266h-.266zm.495.228h-.229v.267h.229c.114 0 .152-.038.152-.114.038-.077-.038-.153-.152-.153zM7.602 12.4c.038-.151.076-.304.076-.456 0-.114-.038-.228-.038-.342-.114-.343-.304-.647-.646-.838l-4.87-2.777c-.685-.38-1.56-.152-1.94.533-.381.685-.153 1.56.532 1.94l2.701 1.56-2.701 1.56c-.685.38-.913 1.256-.533 1.94.38.685 1.256.914 1.94.533l4.832-2.777c.343-.267.571-.533.647-.876zm1.332 2.626c-.266-.038-.57.038-.837.19l-4.832 2.777c-.685.38-.913 1.256-.532 1.94.38.686 1.255.914 1.94.533l2.701-1.56v3.12c0 .8.647 1.408 1.446 1.408.799 0 1.407-.647 1.407-1.408v-5.592c0-.761-.57-1.37-1.293-1.408zm4.946-6.088c.266.038.57-.038.837-.19l4.832-2.777c.685-.38.913-1.256.532-1.94-.38-.686-1.255-.914-1.94-.533l-2.701 1.56V1.975c0-.799-.647-1.408-1.446-1.408-.799 0-1.446.609-1.446 1.408V7.53c0 .76.609 1.37 1.332 1.407zM3.265 5.97l4.832 2.777c.266.152.533.19.837.19.723-.038 1.331-.684 1.331-1.407V1.975c0-.799-.646-1.408-1.407-1.408-.799 0-1.446.647-1.446 1.408v3.12l-2.701-1.56c-.685-.38-1.56-.152-1.94.533-.419.646-.19 1.521.494 1.902zm9.093 6.011a.412.412 0 00-.114-.266l-.57-.571a.346.346 0 00-.267-.114.412.412 0 00-.266.114l-.571.57a.411.411 0 00-.114.267c0 .076.038.19.114.267l.57.57a.345.345 0 00.267.114c.076 0 .19-.038.266-.114l.571-.57a.412.412 0 00.114-.267zm1.598.533L11.94 14.53c-.039.038-.153.114-.229.114h-.608a.411.411 0 01-.267-.114L8.82 12.514a.408.408 0 01-.076-.229v-.608c0-.076.038-.19.114-.267l2.016-2.016a.41.41 0 01.267-.114h.608a.41.41 0 01.267.114l2.016 2.016a.347.347 0 01.114.267v.608c-.076.077-.114.19-.19.229zm5.593 5.44l-4.832-2.777c-.266-.152-.57-.19-.837-.152-.723.038-1.332.684-1.332 1.408v5.554c0 .8.647 1.408 1.408 1.408.799 0 1.446-.647 1.446-1.408v-3.12l2.7 1.56c.686.38 1.561.152 1.941-.533.419-.646.19-1.521-.494-1.94zm2.549-7.533l-2.701 1.56 2.7 1.56c.686.38.914 1.256.533 1.94-.38.685-1.255.913-1.94.533l-4.832-2.778a1.644 1.644 0 01-.647-.798c-.037-.153-.076-.305-.076-.457 0-.114.039-.228.039-.342.114-.343.342-.647.646-.837l4.832-2.778c.685-.38 1.56-.152 1.94.533.457.609.19 1.484-.494 1.864',
  'cloudflare':'M16.5088 16.8447c.1475-.5068.0908-.9707-.1553-1.3154-.2246-.3164-.6045-.499-1.0615-.5205l-8.6592-.1123a.1559.1559 0 0 1-.1333-.0713c-.0283-.042-.0351-.0986-.021-.1553.0278-.084.1123-.1484.2036-.1562l8.7359-.1123c1.0351-.0489 2.1601-.8868 2.5537-1.9136l.499-1.3013c.0215-.0561.0293-.1128.0147-.168-.5625-2.5463-2.835-4.4453-5.5499-4.4453-2.5039 0-4.6284 1.6177-5.3876 3.8614-.4927-.3658-1.1187-.5625-1.794-.499-1.2026.119-2.1665 1.083-2.2861 2.2856-.0283.31-.0069.6128.0635.894C1.5683 13.171 0 14.7754 0 16.752c0 .1748.0142.3515.0352.5273.0141.083.0844.1475.1689.1475h15.9814c.0909 0 .1758-.0645.2032-.1553l.12-.4268zm2.7568-5.5634c-.0771 0-.1611 0-.2383.0112-.0566 0-.1054.0415-.127.0976l-.3378 1.1744c-.1475.5068-.0918.9707.1543 1.3164.2256.3164.6055.498 1.0625.5195l1.8437.1133c.0557 0 .1055.0263.1329.0703.0283.043.0351.1074.0214.1562-.0283.084-.1132.1485-.204.1553l-1.921.1123c-1.041.0488-2.1582.8867-2.5527 1.914l-.1406.3585c-.0283.0713.0215.1416.0986.1416h6.5977c.0771 0 .1474-.0489.169-.126.1122-.4082.1757-.837.1757-1.2803 0-2.6025-2.125-4.727-4.7344-4.727',
  'mongodb':'M17.193 9.555c-1.264-5.58-4.252-7.414-4.573-8.115-.28-.394-.53-.954-.735-1.44-.036.495-.055.685-.523 1.184-.723.566-4.438 3.682-4.74 10.02-.282 5.912 4.27 9.435 4.888 9.884l.07.05A73.49 73.49 0 0111.91 24h.481c.114-1.032.284-2.056.51-3.07.417-.296.604-.463.85-.693a11.342 11.342 0 003.639-8.464c.01-.814-.103-1.662-.197-2.218zm-5.336 8.195s0-8.291.275-8.29c.213 0 .49 10.695.49 10.695-.381-.045-.765-1.76-.765-2.405z',
  'paddlepaddle':'M12.17185 4.8315c-.6339 0-1.15033.51448-1.15033 1.14833s.51643 1.15033 1.15033 1.15033 1.14833-.51643 1.14833-1.15033-.51448-1.14833-1.14833-1.14833zm9.9916 0c-.6339 0-1.15033.51448-1.15033 1.14833s.51643 1.15033 1.15033 1.15033c.6339 0 1.14833-.51643 1.14833-1.15033S22.7973 4.8315 22.16345 4.8315zM6.67238 8.00711c-.0331 0-.06258.01885-.07617.04883l-1.95298 4.29274H.75286c-.05136 0-.09805.02932-.11913.07616l-.62691 1.39832c-.02155.04809.01363.10351.0664.10351h3.85327l-2.32796 5.1208c-.02545.0559.01465.12108.07617.12108h1.6561c.0331 0 .06438-.02064.07812-.05078l4.9977-10.99134c.02529-.0559-.01481-.11913-.07617-.11913zm3.4783 0c-.02484 0-.0483.01431-.0586.0371l-.58004 1.28513c-.01905.04216.01237.08984.05859.08984h1.02334c.21703-.00312.37745.01142.55466.03906.82499.12818 1.33602.73302 1.32412 1.5351-.01124.75786-.64035 1.36123-1.39832 1.36123H7.40865c-.06245 0-.11876.03691-.14452.09374l-.60935 1.33972c-.0295.0648.0188.13671.08984.13671h4.28495c1.77679 0 3.1942-1.5331 2.99592-3.2986-.1616-1.43981-1.34012-2.56875-2.81033-2.61894-.01327-.00047-.02641.0011-.03906.0039a.06152.06152 0 0 0-.02148-.0039zm6.4762 0c-.0331 0-.06438.0187-.07812.04883l-4.9977 10.99134c-.0253.0559.01676.12108.07812.12108h1.6561c.03294 0 .06259-.0208.07617-.05078l4.9997-10.99134c.02545-.0559-.01661-.11913-.07813-.11913zm3.4783 0c-.02498 0-.04633.01431-.05664.0371l-.58005 1.28513c-.01889.04216.01058.08984.05664.08984h1.02334c.21717-.00312.37744.01142.55465.03906.825.12818 1.33782.73302 1.32612 1.5351-.0114.75786-.64034 1.36123-1.39831 1.36123h-3.66778c-.06246 0-.11876.03691-.14452.09374l-.60935 1.33972c-.02934.0648.01864.13671.08984.13671h4.28494c1.7766 0 3.1961-1.5331 2.99782-3.2986-.16159-1.43981-1.34222-2.56875-2.81233-2.61894-.01343-.00047-.02642.0011-.03906.0039a.0611.0611 0 0 0-.02148-.0039z',
  'qdrant':'m12 16.5 3.897-2.25v-4.5L12 7.5 8.103 9.75v4.5zM1.607 18 12 24l3.897-2.25v-4.5L12 19.5l-6.495-3.75v-7.5L12 4.5l6.495 3.75v15L22.393 21V6L12 0 1.607 6Z',
  'ultralytics':'m12.736 7.341-.002 2.897c.012 3.953-3.188 7.177-7.098 7.171-1.553-.003-2.967-.48-4.112-1.313 2.056 3.725 5.999 6.24 10.48 6.245 6.511-.003 11.891-5.343 11.992-11.91l-.002-.027c.006-.151 0-2.951.006-3.075-.01-3.116-2.538-5.677-5.63-5.67-3.105-.006-5.645 2.54-5.634 5.683zM5.629 4.573C2.525 4.573 0 7.118 0 10.246s2.525 5.673 5.63 5.673c3.103 0 5.629-2.545 5.629-5.673s-2.526-5.673-5.63-5.673',
  'fishaudio':'M23.12 12.13v.62c0 .24.19.44.44.44.24 0 .44-.2.44-.44v-.62c0-.24-.2-.44-.44-.44-.25 0-.44.2-.44.44m-1.77.37v1.74c0 .24.2.44.44.44.25 0 .44-.2.44-.44V12.5c0-.24-.19-.44-.44-.44-.24 0-.44.2-.44.44m-1.76.43v1.99q0 .09.03.17.04.08.1.14.07.07.15.1t.17.03c.24 0 .44-.19.44-.44v-1.99c0-.25-.2-.44-.44-.44q-.09 0-.17.03t-.15.1q-.06.06-.1.14-.03.08-.03.17m-1.76.35v1.97c0 .24.19.44.44.44.24 0 .44-.2.44-.44v-1.97c0-.24-.2-.44-.44-.44-.25 0-.44.2-.44.44m-1.77.32v1.65c0 .25.2.45.44.45s.44-.2.44-.45V13.6c0-.25-.2-.45-.44-.45s-.44.2-.44.45m-1.76 1.26v.3q.01.17.14.3.13.11.3.12.18-.01.31-.12.13-.13.14-.3v-.3q-.01-.17-.14-.3-.13-.11-.31-.12-.17.01-.3.12-.13.13-.14.3M0 9.38v.19c0 .24.2.44.44.44.25 0 .44-.2.44-.44v-.19c0-.25-.19-.44-.44-.44-.24 0-.44.19-.44.44m1.82.15v.81c0 .24.19.44.44.44.24 0 .44-.2.44-.44v-.81q0-.18-.13-.31t-.31-.13-.31.13-.13.31m1.81-.24v3.39q.01.17.14.3.13.11.3.12.18-.01.31-.12.13-.13.14-.3V9.29q-.01-.17-.14-.3-.13-.11-.31-.12-.17.01-.3.12-.13.13-.14.3m1.83-.35v.22c0 .24.19.44.44.44.24 0 .44-.2.44-.44v-.22q0-.18-.13-.31T5.9 8.5t-.31.13-.13.31m0 2.94v2.34c0 .25.19.44.44.44.24 0 .44-.19.44-.44v-2.34c0-.24-.2-.44-.44-.44-.25 0-.44.2-.44.44m15.89-3.32V11c0 .25.2.44.44.44.25 0 .44-.19.44-.44V8.56c0-.24-.19-.44-.44-.44-.24 0-.44.2-.44.44m-1.76-.39v3.28q.01.17.14.3.13.11.3.12.18-.01.31-.12.13-.13.14-.3V8.17c0-.25-.2-.44-.44-.44q-.09 0-.17.03t-.15.1q-.06.06-.1.14-.03.08-.03.17M17.83 8v3.9c0 .24.19.44.44.44.24 0 .44-.2.44-.44V8c0-.25-.2-.44-.44-.44-.25 0-.44.19-.44.44m-1.77.11v3.96c0 .25.2.44.44.44s.44-.19.44-.44V8.11c0-.25-.2-.44-.44-.44s-.44.19-.44.44m-1.76.27v5.03q.01.17.14.3.13.11.3.12.18-.01.31-.12.13-.13.14-.3V8.38c0-.25-.2-.44-.45-.44-.24 0-.44.19-.44.44m-1.8.46v5.75q.01.17.14.3.13.11.3.12.18-.01.31-.12.13-.13.14-.3V8.84c0-.25-.2-.44-.45-.44-.24 0-.44.19-.44.44m-1.76.76v5.52c0 .24.2.44.44.44.25 0 .44-.2.44-.44V9.6c0-.24-.19-.44-.44-.44-.24 0-.44.2-.44.44m-1.77 1.01v4.77q.01.17.14.3.13.11.3.12.18-.01.31-.12.13-.13.14-.3v-4.77q-.01-.17-.14-.3-.13-.11-.31-.12-.17.01-.3.12-.13.13-.14.3M23.12 9.6v1.22c0 .24.19.44.44.44.24 0 .44-.2.44-.44V9.6c0-.24-.2-.44-.44-.44-.25 0-.44.2-.44.44M7.21 11.32V16c0 .24.19.44.44.44.24 0 .44-.2.44-.44v-4.68q0-.18-.13-.31t-.31-.13-.31.13-.13.31',
  'huggingface':'M12.025 1.13c-5.77 0-10.449 4.647-10.449 10.378 0 1.112.178 2.181.503 3.185.064-.222.203-.444.416-.577a.96.96 0 0 1 .524-.15c.293 0 .584.124.84.284.278.173.48.408.71.694.226.282.458.611.684.951v-.014c.017-.324.106-.622.264-.874s.403-.487.762-.543c.3-.047.596.06.787.203s.31.313.4.467c.15.257.212.468.233.542.01.026.653 1.552 1.657 2.54.616.605 1.01 1.223 1.082 1.912.055.537-.096 1.059-.38 1.572.637.121 1.294.187 1.967.187.657 0 1.298-.063 1.921-.178-.287-.517-.44-1.041-.384-1.581.07-.69.465-1.307 1.081-1.913 1.004-.987 1.647-2.513 1.657-2.539.021-.074.083-.285.233-.542.09-.154.208-.323.4-.467a1.08 1.08 0 0 1 .787-.203c.359.056.604.29.762.543s.247.55.265.874v.015c.225-.34.457-.67.683-.952.23-.286.432-.52.71-.694.257-.16.547-.284.84-.285a.97.97 0 0 1 .524.151c.228.143.373.388.43.625l.006.04a10.3 10.3 0 0 0 .534-3.273c0-5.731-4.678-10.378-10.449-10.378M8.327 6.583a1.5 1.5 0 0 1 .713.174 1.487 1.487 0 0 1 .617 2.013c-.183.343-.762-.214-1.102-.094-.38.134-.532.914-.917.71a1.487 1.487 0 0 1 .69-2.803m7.486 0a1.487 1.487 0 0 1 .689 2.803c-.385.204-.536-.576-.916-.71-.34-.12-.92.437-1.103.094a1.487 1.487 0 0 1 .617-2.013 1.5 1.5 0 0 1 .713-.174m-10.68 1.55a.96.96 0 1 1 0 1.921.96.96 0 0 1 0-1.92m13.838 0a.96.96 0 1 1 0 1.92.96.96 0 0 1 0-1.92M8.489 11.458c.588.01 1.965 1.157 3.572 1.164 1.607-.007 2.984-1.155 3.572-1.164.196-.003.305.12.305.454 0 .886-.424 2.328-1.563 3.202-.22-.756-1.396-1.366-1.63-1.32q-.011.001-.02.006l-.044.026-.01.008-.03.024q-.018.017-.035.036l-.032.04a1 1 0 0 0-.058.09l-.014.025q-.049.088-.11.19a1 1 0 0 1-.083.116 1.2 1.2 0 0 1-.173.18q-.035.029-.075.058a1.3 1.3 0 0 1-.251-.243 1 1 0 0 1-.076-.107c-.124-.193-.177-.363-.337-.444-.034-.016-.104-.008-.2.022q-.094.03-.216.087-.06.028-.125.063l-.13.074q-.067.04-.136.086a3 3 0 0 0-.135.096 3 3 0 0 0-.26.219 2 2 0 0 0-.12.121 2 2 0 0 0-.106.128l-.002.002a2 2 0 0 0-.09.132l-.001.001a1.2 1.2 0 0 0-.105.212q-.013.036-.024.073c-1.139-.875-1.563-2.317-1.563-3.203 0-.334.109-.457.305-.454m.836 10.354c.824-1.19.766-2.082-.365-3.194-1.13-1.112-1.789-2.738-1.789-2.738s-.246-.945-.806-.858-.97 1.499.202 2.362c1.173.864-.233 1.45-.685.64-.45-.812-1.683-2.896-2.322-3.295s-1.089-.175-.938.647 2.822 2.813 2.562 3.244-1.176-.506-1.176-.506-2.866-2.567-3.49-1.898.473 1.23 2.037 2.16c1.564.932 1.686 1.178 1.464 1.53s-3.675-2.511-4-1.297c-.323 1.214 3.524 1.567 3.287 2.405-.238.839-2.71-1.587-3.216-.642-.506.946 3.49 2.056 3.522 2.064 1.29.33 4.568 1.028 5.713-.624m5.349 0c-.824-1.19-.766-2.082.365-3.194 1.13-1.112 1.789-2.738 1.789-2.738s.246-.945.806-.858.97 1.499-.202 2.362c-1.173.864.233 1.45.685.64.451-.812 1.683-2.896 2.322-3.295s1.089-.175.938.647-2.822 2.813-2.562 3.244 1.176-.506 1.176-.506 2.866-2.567 3.49-1.898-.473 1.23-2.037 2.16c-1.564.932-1.686 1.178-1.464 1.53s3.675-2.511 4-1.297c.323 1.214-3.524 1.567-3.287 2.405.238.839 2.71-1.587 3.216-.642.506.946-3.49 2.056-3.522 2.064-1.29.33-4.568 1.028-5.713-.624',
  'livekit':'M0 0v24h14.4v-4.799h4.8V24H24v-4.8h-4.799v-4.8h-4.8v4.8H4.8V0H0zm14.4 14.4V9.602h4.801V4.8H24V0h-4.8v4.8h-4.8v4.8H9.6v4.8h4.8z',
  'ollama':'M16.361 10.26a.894.894 0 0 0-.558.47l-.072.148.001.207c0 .193.004.217.059.353.076.193.152.312.291.448.24.238.51.3.872.205a.86.86 0 0 0 .517-.436.752.752 0 0 0 .08-.498c-.064-.453-.33-.782-.724-.897a1.06 1.06 0 0 0-.466 0zm-9.203.005c-.305.096-.533.32-.65.639a1.187 1.187 0 0 0-.06.52c.057.309.31.59.598.667.362.095.632.033.872-.205.14-.136.215-.255.291-.448.055-.136.059-.16.059-.353l.001-.207-.072-.148a.894.894 0 0 0-.565-.472 1.02 1.02 0 0 0-.474.007Zm4.184 2c-.131.071-.223.25-.195.383.031.143.157.288.353.407.105.063.112.072.117.136.004.038-.01.146-.029.243-.02.094-.036.194-.036.222.002.074.07.195.143.253.064.052.076.054.255.059.164.005.198.001.264-.03.169-.082.212-.234.15-.525-.052-.243-.042-.28.087-.355.137-.08.281-.219.324-.314a.365.365 0 0 0-.175-.48.394.394 0 0 0-.181-.033c-.126 0-.207.03-.355.124l-.085.053-.053-.032c-.219-.13-.259-.145-.391-.143a.396.396 0 0 0-.193.032zm.39-2.195c-.373.036-.475.05-.654.086-.291.06-.68.195-.951.328-.94.46-1.589 1.226-1.787 2.114-.04.176-.045.234-.045.53 0 .294.005.357.043.524.264 1.16 1.332 2.017 2.714 2.173.3.033 1.596.033 1.896 0 1.11-.125 2.064-.727 2.493-1.571.114-.226.169-.372.22-.602.039-.167.044-.23.044-.523 0-.297-.005-.355-.045-.531-.288-1.29-1.539-2.304-3.072-2.497a6.873 6.873 0 0 0-.855-.031zm.645.937a3.283 3.283 0 0 1 1.44.514c.223.148.537.458.671.662.166.251.26.508.303.82.02.143.01.251-.043.482-.08.345-.332.705-.672.957a3.115 3.115 0 0 1-.689.348c-.382.122-.632.144-1.525.138-.582-.006-.686-.01-.853-.042-.57-.107-1.022-.334-1.35-.68-.264-.28-.385-.535-.45-.946-.03-.192.025-.509.137-.776.136-.326.488-.73.836-.963.403-.269.934-.46 1.422-.512.187-.02.586-.02.773-.002zm-5.503-11a1.653 1.653 0 0 0-.683.298C5.617.74 5.173 1.666 4.985 2.819c-.07.436-.119 1.04-.119 1.503 0 .544.064 1.24.155 1.721.02.107.031.202.023.208a8.12 8.12 0 0 1-.187.152 5.324 5.324 0 0 0-.949 1.02 5.49 5.49 0 0 0-.94 2.339 6.625 6.625 0 0 0-.023 1.357c.091.78.325 1.438.727 2.04l.13.195-.037.064c-.269.452-.498 1.105-.605 1.732-.084.496-.095.629-.095 1.294 0 .67.009.803.088 1.266.095.555.288 1.143.503 1.534.071.128.243.393.264.407.007.003-.014.067-.046.141a7.405 7.405 0 0 0-.548 1.873c-.062.417-.071.552-.071.991 0 .56.031.832.148 1.279L3.42 24h1.478l-.05-.091c-.297-.552-.325-1.575-.068-2.597.117-.472.25-.819.498-1.296l.148-.29v-.177c0-.165-.003-.184-.057-.293a.915.915 0 0 0-.194-.25 1.74 1.74 0 0 1-.385-.543c-.424-.92-.506-2.286-.208-3.451.124-.486.329-.918.544-1.154a.787.787 0 0 0 .223-.531c0-.195-.07-.355-.224-.522a3.136 3.136 0 0 1-.817-1.729c-.14-.96.114-2.005.69-2.834.563-.814 1.353-1.336 2.237-1.475.199-.033.57-.028.776.01.226.04.367.028.512-.041.179-.085.268-.19.374-.431.093-.215.165-.333.36-.576.234-.29.46-.489.822-.729.413-.27.884-.467 1.352-.561.17-.035.25-.04.569-.04.319 0 .398.005.569.04a4.07 4.07 0 0 1 1.914.997c.117.109.398.457.488.602.034.057.095.177.132.267.105.241.195.346.374.43.14.068.286.082.503.045.343-.058.607-.053.943.016 1.144.23 2.14 1.173 2.581 2.437.385 1.108.276 2.267-.296 3.153-.097.15-.193.27-.333.419-.301.322-.301.722-.001 1.053.493.539.801 1.866.708 3.036-.062.772-.26 1.463-.533 1.854a2.096 2.096 0 0 1-.224.258.916.916 0 0 0-.194.25c-.054.109-.057.128-.057.293v.178l.148.29c.248.476.38.823.498 1.295.253 1.008.231 2.01-.059 2.581a.845.845 0 0 0-.044.098c0 .006.329.009.732.009h.73l.02-.074.036-.134c.019-.076.057-.3.088-.516.029-.217.029-1.016 0-1.258-.11-.875-.295-1.57-.597-2.226-.032-.074-.053-.138-.046-.141.008-.005.057-.074.108-.152.376-.569.607-1.284.724-2.228.031-.26.031-1.378 0-1.628-.083-.645-.182-1.082-.348-1.525a6.083 6.083 0 0 0-.329-.7l-.038-.064.131-.194c.402-.604.636-1.262.727-2.04a6.625 6.625 0 0 0-.024-1.358 5.512 5.512 0 0 0-.939-2.339 5.325 5.325 0 0 0-.95-1.02 8.097 8.097 0 0 1-.186-.152.692.692 0 0 1 .023-.208c.208-1.087.201-2.443-.017-3.503-.19-.924-.535-1.658-.98-2.082-.354-.338-.716-.482-1.15-.455-.996.059-1.8 1.205-2.116 3.01a6.805 6.805 0 0 0-.097.726c0 .036-.007.066-.015.066a.96.96 0 0 1-.149-.078A4.857 4.857 0 0 0 12 3.03c-.832 0-1.687.243-2.456.698a.958.958 0 0 1-.148.078c-.008 0-.015-.03-.015-.066a6.71 6.71 0 0 0-.097-.725C8.997 1.392 8.337.319 7.46.048a2.096 2.096 0 0 0-.585-.041Zm.293 1.402c.248.197.523.759.682 1.388.03.113.06.244.069.292.007.047.026.152.041.233.067.365.098.76.102 1.24l.002.475-.12.175-.118.178h-.278c-.324 0-.646.041-.954.124l-.238.06c-.033.007-.038-.003-.057-.144a8.438 8.438 0 0 1 .016-2.323c.124-.788.413-1.501.696-1.711.067-.05.079-.049.157.013zm9.825-.012c.17.126.358.46.498.888.28.854.36 2.028.212 3.145-.019.14-.024.151-.057.144l-.238-.06a3.693 3.693 0 0 0-.954-.124h-.278l-.119-.178-.119-.175.002-.474c.004-.669.066-1.19.214-1.772.157-.623.434-1.185.68-1.382.078-.062.09-.063.159-.012z',
  'softcatala':'M12 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0ZM8.363 3.808c.495 0 .924.088 1.286.264.361.176.661.41.9.7.238.292.413.598.523.919.11.32.165.633.165.937 0 .279-.069.53-.207.753-.137.223-.31.334-.515.334a.495.495 0 0 1-.427-.2c-.097-.135-.203-.354-.317-.659-.147-.436-.323-.776-.529-1.02-.206-.245-.536-.367-.991-.367-.423 0-.763.133-1.022.398a1.323 1.323 0 0 0-.388.958c0 .23.044.43.132.599.088.168.21.312.363.433.155.12.31.215.469.284.158.068.418.168.782.3.455.152.868.32 1.237.504.369.184.683.407.942.67.259.262.46.595.606.997.011.03.019.065.03.097a11.59 11.59 0 0 1-.036-.903c0-.931.097-1.765.293-2.502.196-.736.476-1.366.84-1.89.366-.523.793-.922 1.284-1.195a3.174 3.174 0 0 1 1.57-.411c.678 0 1.282.187 1.81.56a3.8 3.8 0 0 1 1.216 1.382c.282.55.423 1.068.423 1.556 0 .268-.069.504-.206.71-.137.204-.302.307-.496.307-.217 0-.38-.071-.489-.214-.108-.142-.23-.387-.362-.735-.22-.574-.48-1.004-.78-1.289a1.541 1.541 0 0 0-1.104-.427c-.697 0-1.252.367-1.665 1.1-.413.732-.62 1.773-.62 3.122 0 .902.092 1.651.275 2.25.183.598.441 1.044.776 1.34.335.295.727.442 1.177.442.487 0 .899-.167 1.236-.502.337-.334.59-.826.762-1.474.072-.306.162-.555.268-.747.107-.193.278-.289.514-.289.202 0 .375.098.52.293.144.195.216.437.216.726 0 .368-.065.765-.197 1.193a4.65 4.65 0 0 1-.62 1.26 3.333 3.333 0 0 1-1.078 1.003c-.438.257-.948.386-1.53.386-.442 0-.843-.057-1.205-.172a2.925 2.925 0 0 1-.984-.537 3.888 3.888 0 0 1-.813-.96 6.345 6.345 0 0 1-.564-1.22 7.816 7.816 0 0 1-.246-.887c0 .035.003.069.004.105 0 .7-.126 1.33-.378 1.887-.251.558-.62.995-1.104 1.31-.485.316-1.06.474-1.724.474-.797 0-1.454-.216-1.972-.648-.366-.31-.664-.725-.893-1.243a3.721 3.721 0 0 1-.344-1.51c0-.285.069-.528.206-.73.137-.203.313-.304.525-.304.172 0 .318.079.437.236.12.158.221.392.306.702.102.368.213.675.333.922.119.247.287.45.503.611.217.16.502.24.854.24.485 0 .878-.161 1.181-.484.303-.324.455-.727.455-1.21 0-.384-.082-.695-.245-.934a1.609 1.609 0 0 0-.634-.548 8.483 8.483 0 0 0-1.038-.402c-.58-.195-1.065-.422-1.455-.682a2.75 2.75 0 0 1-.93-1.064c-.23-.449-.344-1.007-.344-1.674 0-.636.121-1.2.363-1.694a2.609 2.609 0 0 1 1.052-1.139c.459-.265.998-.398 1.619-.398Zm9.43 12.702h.137c.04 0 .07.01.09.03a.38.38 0 0 1 .067.129l.045.118a.25.25 0 0 1 .027.083c0 .023-.014.035-.043.035a.21.21 0 0 1-.124-.04 1.136 1.136 0 0 1-.138-.168.823.823 0 0 1-.111-.166c0-.014.017-.021.051-.021zm-4.97.501a.16.16 0 0 1 .103.033c.028.022.05.05.068.086a.693.693 0 0 1 .043.111l.045.16.385 1.331c.03.101.045.175.045.221a.22.22 0 0 1-.043.132c-.029.04-.063.06-.103.06a.104.104 0 0 1-.06-.018.146.146 0 0 1-.043-.048.502.502 0 0 1-.037-.093l-.033-.11-.07-.259h-.6l-.07.265c-.027.103-.05.173-.07.209-.02.036-.051.054-.096.054-.037 0-.07-.02-.1-.058a.213.213 0 0 1-.042-.13c0-.029.003-.058.01-.088l.033-.125.377-1.34.038-.138a.831.831 0 0 1 .049-.135.244.244 0 0 1 .067-.087.16.16 0 0 1 .103-.033zm2.502 0a.16.16 0 0 1 .104.033c.027.023.05.05.067.086a.712.712 0 0 1 .043.111l.045.16.385 1.331c.03.101.045.175.045.221a.222.222 0 0 1-.043.132c-.028.04-.063.06-.103.06a.104.104 0 0 1-.06-.018.145.145 0 0 1-.043-.048.517.517 0 0 1-.036-.093 15.369 15.369 0 0 1-.033-.11l-.07-.259h-.6l-.07.265a1.208 1.208 0 0 1-.07.209.102.102 0 0 1-.096.054c-.038 0-.071-.02-.1-.058a.211.211 0 0 1-.043-.13c0-.029.003-.058.01-.088l.033-.125.377-1.34.039-.138a.831.831 0 0 1 .048-.135.24.24 0 0 1 .067-.087.161.161 0 0 1 .104-.033zm1.05 0c.045 0 .082.021.11.063a.354.354 0 0 1 .041.191v1.502h.605c.049 0 .086.017.112.05a.194.194 0 0 1 .038.123.19.19 0 0 1-.038.123c-.025.031-.063.047-.111.047h-.721c-.065 0-.112-.02-.14-.06-.029-.041-.043-.106-.043-.196v-1.59a.36.36 0 0 1 .04-.19c.028-.042.063-.063.108-.063zm1.675 0a.16.16 0 0 1 .104.033c.028.022.05.05.067.086a.712.712 0 0 1 .043.111l.045.16.385 1.331c.03.101.045.175.045.221a.222.222 0 0 1-.043.132c-.028.04-.063.06-.103.06a.104.104 0 0 1-.06-.018.145.145 0 0 1-.042-.048.502.502 0 0 1-.037-.093l-.033-.11-.07-.259h-.6l-.07.265a1.208 1.208 0 0 1-.07.209.102.102 0 0 1-.096.054c-.038 0-.07-.02-.1-.058a.213.213 0 0 1-.043-.13c0-.029.003-.058.01-.088l.033-.125.377-1.34.039-.138a.831.831 0 0 1 .048-.135.24.24 0 0 1 .068-.087.161.161 0 0 1 .103-.033zm-6.683 0c.12 0 .226.034.319.1a.674.674 0 0 1 .214.247c.05.098.074.191.074.278 0 .048-.012.09-.036.127-.024.036-.053.055-.087.055-.038 0-.067-.013-.086-.038a.566.566 0 0 1-.064-.132.62.62 0 0 0-.138-.229.27.27 0 0 0-.194-.076c-.123 0-.22.065-.293.196-.073.13-.11.316-.11.556 0 .16.017.294.049.4a.506.506 0 0 0 .137.24.302.302 0 0 0 .207.078c.086 0 .158-.03.217-.09a.568.568 0 0 0 .135-.262.54.54 0 0 1 .047-.133.096.096 0 0 1 .09-.051c.036 0 .066.017.092.052a.211.211 0 0 1 .038.13.736.736 0 0 1-.034.212.842.842 0 0 1-.11.225.592.592 0 0 1-.19.18.515.515 0 0 1-.269.069.687.687 0 0 1-.212-.031.513.513 0 0 1-.173-.097.7.7 0 0 1-.144-.172 1.134 1.134 0 0 1-.1-.217 1.484 1.484 0 0 1-.061-.257 1.938 1.938 0 0 1-.02-.29c0-.166.016-.315.051-.446.034-.131.084-.244.148-.337a.684.684 0 0 1 .227-.213.554.554 0 0 1 .276-.074zm-4.117 0c.152 0 .284.044.393.13a.8.8 0 0 1 .249.371c.056.16.084.348.084.564 0 .16-.015.304-.046.434a1.08 1.08 0 0 1-.139.34.65.65 0 0 1-.227.219.618.618 0 0 1-.308.076.614.614 0 0 1-.538-.298 1.077 1.077 0 0 1-.138-.342 1.886 1.886 0 0 1-.047-.432c0-.159.016-.304.049-.437a1.07 1.07 0 0 1 .141-.338.65.65 0 0 1 .225-.213.613.613 0 0 1 .302-.073Zm-1.493.001a.55.55 0 0 1 .235.047.528.528 0 0 1 .29.457.25.25 0 0 1-.038.135c-.025.04-.056.06-.093.06a.091.091 0 0 1-.078-.036.52.52 0 0 1-.058-.118.558.558 0 0 0-.097-.182c-.037-.044-.098-.066-.18-.066a.251.251 0 0 0-.187.071.234.234 0 0 0-.071.171.22.22 0 0 0 .09.185.378.378 0 0 0 .086.05c.029.013.077.03.143.054.083.027.158.057.226.09a.645.645 0 0 1 .172.12.485.485 0 0 1 .11.178c.026.071.04.16.04.263a.79.79 0 0 1-.07.336.537.537 0 0 1-.516.318.555.555 0 0 1-.36-.115.607.607 0 0 1-.163-.221.652.652 0 0 1-.063-.27c0-.05.013-.094.038-.13a.113.113 0 0 1 .096-.054.1.1 0 0 1 .08.042c.022.029.04.07.055.126a1 1 0 0 0 .061.164c.022.044.053.08.092.11a.26.26 0 0 0 .156.042c.089 0 .16-.029.216-.086a.3.3 0 0 0 .083-.217.284.284 0 0 0-.045-.166.292.292 0 0 0-.116-.098 1.558 1.558 0 0 0-.19-.072 1.137 1.137 0 0 1-.265-.122.495.495 0 0 1-.17-.19.642.642 0 0 1-.062-.299c0-.114.022-.215.066-.303a.47.47 0 0 1 .192-.203.592.592 0 0 1 .295-.071zm2.65.034h.704c.048 0 .083.015.106.045.023.03.035.068.035.116a.186.186 0 0 1-.035.118c-.023.03-.058.044-.105.044h-.589v.528h.492c.046 0 .08.014.102.043a.181.181 0 0 1 .034.115.176.176 0 0 1-.034.114c-.023.028-.057.042-.102.042h-.492v.68c0 .085-.013.15-.041.191-.028.042-.064.063-.107.063-.044 0-.08-.021-.108-.063a.353.353 0 0 1-.042-.192v-1.587c0-.06.006-.11.019-.147a.15.15 0 0 1 .06-.083.189.189 0 0 1 .104-.027zm1.076 0h.95c.051 0 .09.016.115.049a.198.198 0 0 1 .038.125.194.194 0 0 1-.039.125c-.025.032-.063.047-.114.047h-.326v1.498c0 .087-.014.15-.041.192-.028.042-.063.063-.107.063-.045 0-.08-.021-.109-.063a.35.35 0 0 1-.041-.192v-1.496h-.326c-.051 0-.089-.016-.114-.048a.196.196 0 0 1-.037-.125.19.19 0 0 1 .039-.127c.025-.031.063-.046.112-.046zm4.1 0h.95c.051 0 .09.016.115.049a.198.198 0 0 1 .038.125.194.194 0 0 1-.038.125c-.026.031-.064.047-.115.047h-.326v1.498c0 .087-.014.15-.041.192-.028.042-.063.063-.107.063s-.08-.021-.108-.063a.35.35 0 0 1-.042-.192v-1.496h-.326c-.05 0-.089-.016-.113-.048a.197.197 0 0 1-.038-.125.19.19 0 0 1 .039-.127c.026-.031.063-.046.112-.046zm-6.334.297a.307.307 0 0 0-.165.047.404.404 0 0 0-.13.138.767.767 0 0 0-.087.23 1.434 1.434 0 0 0-.031.315c0 .117.01.223.031.318a.767.767 0 0 0 .09.236c.038.063.082.11.132.14.05.031.105.047.164.047a.322.322 0 0 0 .21-.08.54.54 0 0 0 .154-.248c.037-.113.056-.25.056-.413a1.32 1.32 0 0 0-.052-.393.541.541 0 0 0-.149-.252.327.327 0 0 0-.223-.085Zm5.572.11-.219.85h.441zm2.502 0-.218.85h.44zm2.725 0-.218.85h.44zm-6.858 2.39h.392l-.96.96-.197-.195zm.636 0h.392l-1.279 1.279-.196-.196zm.636 0h.392l-1.597 1.596-.196-.195zm.635 0h.393l-1.915 1.915-.196-.197z',
  'suno':'M16.5 0C20.642 0 24 5.373 24 12h-9c0 6.627-3.358 12-7.5 12C3.358 24 0 18.627 0 12h9c0-6.627 3.358-12 7.5-12Z',
  'typeform':'M15.502 13.035c-.5 0-.756-.411-.756-.917 0-.505.252-.894.756-.894.513 0 .756.407.756.894-.004.515-.261.917-.756.917Zm-4.888-1.81c.292 0 .414.17.414.317 0 .357-.365.514-1.126.536 0-.442.253-.854.712-.854Zm-3.241 1.81c-.473 0-.67-.384-.67-.917 0-.527.202-.894.67-.894.477 0 .702.38.702.894 0 .537-.234.917-.702.917Zm-3.997-2.334h-.738l1.224 2.808c-.234.519-.36.648-.522.648-.171 0-.333-.138-.45-.259l-.324.43c.22.232.522.366.832.366.387 0 .685-.224.856-.626l1.413-3.371h-.725l-.738 2.012-.828-2.008Zm19.553.523c.36 0 .432.246.432.823v1.516H24v-1.914c0-.689-.473-.988-.91-.988-.386 0-.742.241-.94.688a.901.901 0 0 0-.891-.688c-.365 0-.73.232-.927.666v-.626h-.64v2.857h.64v-1.22c0-.617.324-1.114.765-1.114.36 0 .427.246.427.823v1.516h.64l-.005-1.225c0-.617.329-1.114.77-1.114Zm-5.1-.523h-.324v2.857h.639v-1.095c0-.693.306-1.163.76-1.163.118 0 .217.005.325.05l.099-.676c-.081-.009-.153-.018-.225-.018-.45 0-.774.309-.964.707V10.7h-.31Zm-2.327-.045c-.846 0-1.418.644-1.418 1.458 0 .845.58 1.475 1.418 1.475.85 0 1.431-.648 1.431-1.475-.004-.818-.594-1.458-1.431-1.458Zm-4.852 2.38c-.333 0-.581-.17-.685-.515.847-.036 1.675-.242 1.675-.988 0-.43-.423-.872-1.03-.872-.82 0-1.374.666-1.374 1.457 0 .828.545 1.476 1.36 1.476.567 0 .927-.228 1.21-.559l-.31-.42c-.329.335-.531.42-.846.42Zm-3.151-2.38c-.324 0-.648.188-.774.483v-.438h-.64v3.98h.64v-1.422c.135.205.445.34.72.34.85 0 1.3-.631 1.3-1.48-.004-.841-.445-1.463-1.246-1.463Zm-4.483-1.1H0v.622h1.18v3.38h.67v-3.38h1.166v-.622Zm9.502 1.145h-.383v.572h.383v2.285h.639v-2.285h.621v-.572h-.621v-.447c0-.286.117-.385.382-.385.1 0 .19.027.311.068l.144-.537c-.117-.067-.351-.094-.504-.094-.612 0-.972.367-.972 1.002v.393Z',
  'vultr':'M8.36 2.172A1.194 1.194 0 007.348 1.6H1.2A1.2 1.2 0 000 2.8a1.211 1.211 0 00.182.64l11.6 18.4a1.206 1.206 0 002.035 0l3.075-4.874a1.229 1.229 0 00.182-.64 1.211 1.211 0 00-.182-.642zm10.349 8.68a1.206 1.206 0 002.035 0L21.8 9.178l2.017-3.2a1.211 1.211 0 00.183-.64 1.229 1.229 0 00-.183-.64l-1.6-2.526a1.206 1.206 0 00-1.016-.571h-6.148a1.2 1.2 0 00-1.201 1.2 1.143 1.143 0 00.188.64z',
  'naver':'M16.273 12.845 7.376 0H0v24h7.726V11.156L16.624 24H24V0h-7.727v12.845Z',
  'xiaomimimo':'M12 0C8.016 0 4.756.255 2.493 2.516.23 4.776 0 8.033 0 12.012c0 3.98.23 7.235 2.494 9.497C4.757 23.77 8.017 24 12 24c3.983 0 7.243-.23 9.506-2.491C23.77 19.247 24 15.99 24 12.012c0-3.984-.233-7.243-2.502-9.504C19.234.252 15.978 0 12 0zM4.906 7.405h5.624c1.47 0 3.007.068 3.764.827.746.746.827 2.233.83 3.676v4.54a.15.15 0 0 1-.152.147h-1.947a.15.15 0 0 1-.152-.148V11.83c-.002-.806-.048-1.634-.464-2.051-.358-.36-1.026-.441-1.72-.458H7.158a.15.15 0 0 0-.151.147v6.98a.15.15 0 0 1-.152.148H4.906a.15.15 0 0 1-.15-.148V7.554a.15.15 0 0 1 .15-.149zm12.131 0h1.949a.15.15 0 0 1 .15.15v8.892a.15.15 0 0 1-.15.148h-1.949a.15.15 0 0 1-.151-.148V7.554a.15.15 0 0 1 .151-.149zM8.92 10.948h2.046c.083 0 .15.066.15.147v5.352a.15.15 0 0 1-.15.148H8.92a.15.15 0 0 1-.152-.148v-5.352a.15.15 0 0 1 .152-.147Z',
  'perplexity-ai':'M22.3977 7.0896h-2.3106V.0676l-7.5094 6.3542V.1577h-1.1554v6.1966L4.4904 0v7.0896H1.6023v10.3976h2.8882V24l6.932-6.3591v6.2005h1.1554v-6.0469l6.9318 6.1807v-6.4879h2.8882V7.0896zm-3.4657-4.531v4.531h-5.355l5.355-4.531zm-13.2862.0676 4.8691 4.4634H5.6458V2.6262zM2.7576 16.332V8.245h7.8476l-6.1149 6.1147v1.9723H2.7576zm2.8882 5.0404v-3.8852h.0001v-2.6488l5.7763-5.7764v7.0111l-5.7764 5.2993zm12.7086.0248-5.7766-5.1509V9.0618l5.7766 5.7766v6.5588zm2.8882-5.0652h-1.733v-1.9723L13.3948 8.245h7.8478v8.087z',
  'huawei-noah':'M3.67 6.14S1.82 7.91 1.72 9.78v.35c.08 1.51 1.22 2.4 1.22 2.4 1.83 1.79 6.26 4.04 7.3 4.55 0 0 .06.03.1-.01l.02-.04v-.04C7.52 10.8 3.67 6.14 3.67 6.14zM9.65 18.6c-.02-.08-.1-.08-.1-.08l-7.38.26c.8 1.43 2.15 2.53 3.56 2.2.96-.25 3.16-1.78 3.88-2.3.06-.05.04-.09.04-.09zm.08-.78C6.49 15.63.21 12.28.21 12.28c-.15.46-.2.9-.21 1.3v.07c0 1.07.4 1.82.4 1.82.8 1.69 2.34 2.2 2.34 2.2.7.3 1.4.31 1.4.31.12.02 4.4 0 5.54 0 .05 0 .08-.05.08-.05v-.06c0-.03-.03-.05-.03-.05zM9.06 3.19a3.42 3.42 0 00-2.57 3.15v.41c.03.6.16 1.05.16 1.05.66 2.9 3.86 7.65 4.55 8.65.05.05.1.03.1.03a.1.1 0 00.06-.1c1.06-10.6-1.11-13.42-1.11-13.42-.32.02-1.19.23-1.19.23zm8.299 2.27s-.49-1.8-2.44-2.28c0 0-.57-.14-1.17-.22 0 0-2.18 2.81-1.12 13.43.01.07.06.08.06.08.07.03.1-.03.1-.03.72-1.03 3.9-5.76 4.55-8.64 0 0 .36-1.4.02-2.34zm-2.92 13.07s-.07 0-.09.05c0 0-.01.07.03.1.7.51 2.85 2 3.88 2.3 0 0 .16.05.43.06h.14c.69-.02 1.9-.37 3-2.26l-7.4-.25zm7.83-8.41c.14-2.06-1.94-3.97-1.94-3.98 0 0-3.85 4.66-6.67 10.8 0 0-.03.08.02.13l.04.01h.06c1.06-.53 5.46-2.77 7.28-4.54 0 0 1.15-.93 1.21-2.42zm1.52 2.14s-6.28 3.37-9.52 5.55c0 0-.05.04-.03.11 0 0 .03.06.07.06 1.16 0 5.56 0 5.67-.02 0 0 .57-.02 1.27-.29 0 0 1.56-.5 2.37-2.27 0 0 .73-1.45.17-3.14z',
  'redhatai':'M16.009 13.386c1.577 0 3.86-.326 3.86-2.202a1.765 1.765 0 0 0-.04-.431l-.94-4.08c-.216-.898-.406-1.305-1.982-2.093-1.223-.625-3.888-1.658-4.676-1.658-.733 0-.947.946-1.822.946-.842 0-1.467-.706-2.255-.706-.757 0-1.25.515-1.63 1.576 0 0-1.06 2.99-1.197 3.424a.81.81 0 0 0-.028.245c0 1.162 4.577 4.974 10.71 4.974m4.101-1.435c.218 1.032.218 1.14.218 1.277 0 1.765-1.984 2.745-4.593 2.745-5.895.004-11.06-3.451-11.06-5.734a2.326 2.326 0 0 1 .19-.925C2.746 9.415 0 9.794 0 12.217c0 3.969 9.405 8.861 16.851 8.861 5.71 0 7.149-2.582 7.149-4.62 0-1.605-1.387-3.425-3.887-4.512',
  "telegrammessenger": "M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z",
  "dropbox-dash": "M6 1.807L0 5.629l6 3.822 6.001-3.822L6 1.807zM18 1.807l-6 3.822 6 3.822 6-3.822-6-3.822zM0 13.274l6 3.822 6.001-3.822L6 9.452l-6 3.822zM18 9.452l-6 3.822 6 3.822 6-3.822-6-3.822zM6 18.371l6.001 3.822 6-3.822-6-3.822L6 18.371z",
  "salesforce": "M10.006 5.415a4.195 4.195 0 013.045-1.306c1.56 0 2.954.9 3.69 2.205.63-.3 1.35-.45 2.1-.45 2.85 0 5.159 2.34 5.159 5.22s-2.31 5.22-5.176 5.22c-.345 0-.69-.044-1.02-.104a3.75 3.75 0 01-3.3 1.95c-.6 0-1.155-.15-1.65-.375A4.314 4.314 0 018.88 20.4a4.302 4.302 0 01-4.05-2.82c-.27.062-.54.076-.825.076-2.204 0-4.005-1.8-4.005-4.05 0-1.5.811-2.805 2.01-3.51-.255-.57-.39-1.2-.39-1.846 0-2.58 2.1-4.65 4.65-4.65 1.53 0 2.85.705 3.72 1.8",
};
// Monochrome paths from Lobe Icons 1.107.0; licence: /lobe-icons-LICENSE.txt.
const lobePublisherMarks = {
  "tencent": "<path d=\"M9.976 1L24 9.8l-10.587.015L10.723 23H5.489L8.18 9.8H3.244L1 5.4h8.077L9.976 1z\"></path>",
  "zai-org": "<path d=\"M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z\"></path>",
  "ibm-granite": "<path clip-rule=\"evenodd\" d=\"M24 16.333V17h-3.158v-.667H24zm-7.579 0V17h-3.158v-.667h3.158zm2.464 0L18.63 17l-.25-.667h.504zm-7.075 0a2.528 2.528 0 01-1.717.667h-5.04v-.667h6.757zm-7.389 0V17H0v-.667h4.421zm12-1.333v.667h-3.158V15h3.158zm2.958 0l-.246.667h-1L17.885 15h1.494zm-6.937 0c-.057.237-.148.46-.265.667H5.053V15h7.39zm-8.02 0v.667H0V15h4.421zM24 15v.667h-3.158V15H24zm-1.263-1.333v.666h-1.895v-.666h1.895zm-6.316 0v.666h-1.895v-.666h1.895zm3.453 0l-.248.666h-1.989l-.25-.666h2.487zm-7.52 0c.056.212.088.435.088.666h-2.337v-.666h2.249zm-4.143 0v.666H6.316v-.666H8.21zm-5.053 0v.666H1.263v-.666h1.895zm19.579-1.334V13h-1.895v-.667h1.895zm-6.316 0V13h-1.895v-.667h1.895zm3.948 0l-.247.667h-2.987l-.245-.667h3.48zm-8.792 0c.218.188.405.414.55.667H6.315v-.667h5.26zm-8.42 0V13H1.264v-.667h1.895zM18.456 11l.177.539.176-.539h3.929v.667h-1.895v-.613l-.215.613H16.63l-.209-.613v.613h-1.895V11h3.929zM3.158 11v.667H1.263V11h1.895zm8.968 0a2.555 2.555 0 01-.55.667h-5.26V11h5.81zm10.61-1.333v.666h-3.709l.224-.666h3.486zm-4.722 0l.224.666h-3.712v-.666h3.488zm-5.572 0c0 .23-.032.454-.088.666h-2.249v-.666h2.337zm-4.231 0v.666H6.316v-.666H8.21zm-5.053 0v.666H1.263v-.666h1.895zm14.419-1.334l.22.667h-4.534v-.667h4.314zm6.423 0V9h-4.536l.229-.667H24zm-11.823 0c.117.206.208.43.265.667h-7.39v-.667h7.125zm-7.756 0V9H0v-.667h4.421zM17.133 7l.224.667h-4.094V7h3.87zM24 7v.667h-4.089L20.13 7H24zM10.093 7c.662 0 1.264.253 1.717.667H5.053V7h5.04zM4.42 7v.667H0V7h4.421z\"></path>",
  "baai": "<path clip-rule=\"evenodd\" d=\"M0 4.68L8.61 0l3.583 2.004 3.1-1.735L24 5.14v8.701l-3.582 2.004v3.469L12.038 24l-8.482-4.52v-3.847L0 13.9V4.68zm1.284 1.472v2.934l7.936 4.098-.032 1.419-7.904-4.08v2.658l10.043 5.303V11.77L1.284 6.152zm10.741 4.532l9.791-5.33-2.63-1.47-7.398 4.137-1.251-.736 7.366-4.12-2.61-1.46-9.806 5.34 6.538 3.64zM4.2 6.328l6.709-3.606L8.61 1.436l-6.714 3.61L4.2 6.327zm11.04 14.444l-2.618 1.465V11.94l6.512-3.642v10.298l-2.61 1.46v-8.241l-1.283.682v8.277zm-10.4-4.42l6.487 3.568v2.23L4.84 18.763v-2.41zm17.876-3.23v-6.83L20.418 7.58v6.829l2.298-1.286z\"></path>",
  "stepfun-ai": "<path d=\"M12 0C5.372 0 0 5.372 0 12s5.372 12 12 12 12-5.372 12-12S18.628 0 12 0zM8.762 19.614H4.376v-4.386h4.386v4.386zm5.423 0H9.798v-4.386h4.387v4.386zm0-5.42H9.798V9.81h4.387v4.386zm0-5.418H9.798V4.39h4.387v4.386zm5.422-.004h-4.386V4.386h4.386v4.386z\"></path>",
  "minimaxai": "<path d=\"M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z\"></path>",
  "unsloth": "<path d=\"m17.404 16.57-.044.046a.15.15 0 0 1-.074.042 9.6 9.6 0 0 0-1.756.62.13.13 0 0 1-.074.012l-.081-.01c-.326-.201-.786.303-.982.56l-.77.438q-.44-.52-.676-1.451-.052-.21-.335-.204c-.353.009-.86.495-1.133.78-.23.238-.606.585-.968.49a.15.15 0 0 1-.076-.047q-.195-.226-.235-.366c-.12-.401-.539-1.577-.981-1.601q-.154-.008-.346.195-.4.425-.522.561-.231.26-.341.297c-.944.316-.704-1.595-1.412-1.537-.399.032-.352.575-.342.888a.3.3 0 0 1-.05.174.3.3 0 0 1-.144.117c-.478.194-.728-.517-.805-.849A10.9 10.9 0 0 1 5 12.63a.043.043 0 0 0-.036-.045l-.003-.001a.05.05 0 0 0-.034.007.05.05 0 0 0-.02.03c-.043.16-.097.485-.29.532-.33.08-.38-.13-.377-.405.033-2.21.648-4.29 2.037-5.93 1.264-1.493 3.145-2.515 5.113-2.576l.588-.03a.5.5 0 0 0 .176-.042c.582-.256 1.805-.599 2.402-.305a.31.31 0 0 1 .165.34q-.01.042-.131.146-.06.052-.315.232a.04.04 0 0 0-.018.043.04.04 0 0 0 .033.033q.454.101.802.253c3.696 1.622 5.106 5.641 4.024 9.407q-.135.474-.395 1.194a1.5 1.5 0 0 1-.307.527.24.24 0 0 1-.147.077.23.23 0 0 1-.159-.036c-.189-.123-.128-.381-.107-.667a.03.03 0 0 0-.017-.031.04.04 0 0 0-.037 0q-.019.014-.03.05a6.4 6.4 0 0 1-.513 1.139m-.084-5.319a2.9 2.9 0 0 0-.776-1.696q-.213-.226-.912-.662c-.613-.383-1.06-.721-1.525-1.218a.14.14 0 0 0-.104-.046.14.14 0 0 0-.103.045c-.362.385-.475.948-.667 1.572-.062.204-.165.387-.398.354-.49-.07-.482-1.176-.44-1.528a.07.07 0 0 0-.017-.054.07.07 0 0 0-.052-.023.13.13 0 0 0-.083.032c-.155.133-.55.495-.8.534-.252.038-.338-.267-.304-.488q.056-.355.18-.752a.06.06 0 0 0-.082-.074 5.6 5.6 0 0 1-1.96.447.6.6 0 0 0-.13.02A3.15 3.15 0 0 0 7.254 9.09a.034.034 0 0 0 .034.051c.972-.164 2.249-.397 2.893.603.55.855.01 1.93-.947 2.12q-.313.064-1.132-.063a7 7 0 0 0-1.145-.08.054.054 0 0 0-.054.044l.001.026c.409 1.463 1.552 2.543 2.92 3.14 2.215.966 5.037.87 6.71-1.057a.06.06 0 0 0 .003-.073l-.02-.017c-.574-.308-1.284-.456-1.804-.644-.551-.2-.92-.717-.927-1.322-.014-1.137 1.166-1.718 2.159-1.287q.63.273 1.326.751a.03.03 0 0 0 .049-.029M9.568 10.11a.5.5 0 0 0-.283-.23.693.693 0 0 0-.88.897q.044.128.14.188c.046.03.102.038.158.024a.25.25 0 0 0 .143-.098c.187-.262.287-.381.666-.312a.173.173 0 0 0 .203-.161.17.17 0 0 0-.023-.094zm5.192 1.116c-.376.208-.494.751-.132 1.032a.17.17 0 0 0 .249-.038c.07-.102.163-.245.266-.302.102-.056.273-.06.397-.065a.17.17 0 0 0 .164-.19c-.045-.457-.568-.645-.944-.437\"></path><path d=\"M12.056 11.124c-.384-.082-.759.15-.836.517-.078.367.172.73.556.81.385.082.76-.15.836-.517.078-.366-.171-.73-.556-.81m-.359 1.674c.414.089.075.438.323.572.407.218.726-.087.97-.37a.18.18 0 0 1 .2-.052c.283.104.192.354.035.534-.444.505-1.141.605-1.668.167a.1.1 0 0 0-.041-.012.2.2 0 0 0-.042-.006c-.661.181-1.256-.198-1.45-.84-.07-.23-.05-.495.251-.472a.18.18 0 0 1 .16.13c.107.357.27.768.732.737.28-.019.115-.478.53-.388\"></path><path d=\"M9.188 23.67c1.792-4.372 6.09-7.451 11.107-7.451.978 0 1.928.117 2.838.337z\" fill-opacity=\".5\"></path><path d=\"M12 0c6.627 0 12 5.373 12 12 0 1.61-.317 3.147-.893 4.55h-.002a12 12 0 0 0-4.032-.268.6.6 0 0 0 .14-.177c.2-.497.402-1.016.51-1.529.152-.715.358-1.456.405-2.17q.232-3.517-2.063-6.183-.775-.903-2.093-1.644c-.189-.106-.398-.163-.542-.252a.14.14 0 0 1-.058-.073c-.017-.05.017-.21-.003-.305q-.12-.565-.681-.718-.578-.158-.926-.134a6.3 6.3 0 0 0-1.833.423.4.4 0 0 1-.14.025 7.5 7.5 0 0 0-1.851.228 7.8 7.8 0 0 0-3.45 1.86 8.5 8.5 0 0 0-2.28 3.445c-.195.548-.31 1.232-.451 1.844-.114.49-.157 1.016-.19 1.527-.029.453.052 1.15.546 1.302q.094.03.156.057a.1.1 0 0 1 .036.029.1.1 0 0 1 .014.044c.048.94.185 1.948.59 2.76.322.644 1.198.881 1.733.306a.09.09 0 0 1 .108-.016.1.1 0 0 1 .028.028l.21.318q.007.011.015.019.694.58 1.432.17c.236-.132.489-.439.668-.672a.077.077 0 0 1 .132.02q.23.645.44 1.13c.116.265.366.494.65.57a1.27 1.27 0 0 0 1.178-.247q.265-.213.834-.76a.102.102 0 0 1 .17.057q.106.627.525 1.103a12.04 12.04 0 0 0-3.834 4.976l-.036.02C3.904 22.386 0 17.65 0 12 0 5.373 5.373 0 12 0\"></path><path d=\"M10.275 12.318a.2.2 0 0 1 .101.04.2.2 0 0 1 .06.09c.105.357.27.768.731.737.28-.018.116-.478.53-.388s.075.439.324.572c.406.218.725-.087.97-.37a.2.2 0 0 1 .091-.058.2.2 0 0 1 .108.006c.283.104.192.355.035.534-.444.505-1.141.605-1.668.167a.2.2 0 0 0-.041-.011.2.2 0 0 0-.042-.006c-.661.18-1.255-.198-1.45-.841-.07-.229-.05-.494.251-.472m1.781-1.195a.74.74 0 0 1 .452.299q.077.114.105.247a.65.65 0 0 1-.303.692.73.73 0 0 1-.79-.016.7.7 0 0 1-.3-.439.65.65 0 0 1 .303-.692.73.73 0 0 1 .533-.091\"></path><path clip-rule=\"evenodd\" d=\"M12.154 4.169c.582-.256 1.804-.598 2.402-.305a.31.31 0 0 1 .165.34q-.01.042-.131.147-.06.051-.316.231a.04.04 0 0 0-.016.043.04.04 0 0 0 .01.021q.01.009.022.012.454.102.802.253c3.696 1.622 5.106 5.642 4.024 9.407q-.136.474-.394 1.195a1.5 1.5 0 0 1-.308.526.25.25 0 0 1-.146.077.23.23 0 0 1-.16-.036c-.189-.124-.128-.381-.107-.667q.001-.01-.004-.018a.03.03 0 0 0-.014-.013.04.04 0 0 0-.018-.005.03.03 0 0 0-.018.006q-.019.012-.031.049a6.4 6.4 0 0 1-.512 1.138q-1.06.264-2.038.704c-.273-.157-.636.173-.86.432q-.464.256-.9.55-.428-.516-.659-1.429-.053-.21-.336-.204c-.352.009-.859.495-1.132.78-.23.238-.606.585-.968.49a.15.15 0 0 1-.076-.047q-.195-.226-.236-.366c-.119-.4-.538-1.577-.98-1.601q-.154-.008-.346.195-.4.424-.522.562-.231.258-.341.296c-.944.316-.704-1.595-1.412-1.536-.399.031-.352.574-.342.887a.31.31 0 0 1-.193.29c-.478.194-.73-.515-.806-.847A10.9 10.9 0 0 1 5 12.629a.05.05 0 0 0-.01-.03.04.04 0 0 0-.026-.015l-.003-.001a.05.05 0 0 0-.055.036c-.042.161-.096.485-.288.532-.33.081-.381-.13-.378-.404.033-2.21.648-4.289 2.037-5.93 1.264-1.492 3.146-2.515 5.114-2.576l.586-.03a.5.5 0 0 0 .177-.042m-.917 3.078a5.6 5.6 0 0 1-1.96.446.6.6 0 0 0-.13.02 3.15 3.15 0 0 0-1.893 1.375.04.04 0 0 0-.005.018q0 .01.005.018t.015.013a.04.04 0 0 0 .02.002c.971-.164 2.248-.397 2.892.603.55.855.01 1.93-.947 2.12q-.313.063-1.131-.063a7 7 0 0 0-1.146-.081l-.024.006a.055.055 0 0 0-.028.065c.408 1.462 1.55 2.542 2.92 3.139 2.214.966 5.036.871 6.708-1.056a.06.06 0 0 0 .014-.049l-.01-.024-.02-.018c-.574-.307-1.284-.455-1.804-.643a1.41 1.41 0 0 1-.928-1.323c-.013-1.136 1.167-1.717 2.16-1.287q.63.274 1.326.752a.03.03 0 0 0 .046-.011.03.03 0 0 0 .003-.018 2.9 2.9 0 0 0-.776-1.695q-.213-.228-.912-.663c-.612-.383-1.06-.721-1.525-1.218a.14.14 0 0 0-.047-.033.14.14 0 0 0-.057-.013.14.14 0 0 0-.104.045c-.361.385-.474.948-.666 1.572-.062.203-.165.387-.398.354-.49-.07-.482-1.176-.44-1.528a.07.07 0 0 0-.017-.054.07.07 0 0 0-.052-.022.13.13 0 0 0-.083.031c-.155.134-.55.495-.8.534-.252.038-.338-.268-.304-.488q.056-.355.181-.752a.1.1 0 0 0 0-.034.1.1 0 0 0-.017-.03.06.06 0 0 0-.032-.014.1.1 0 0 0-.034.004m4.467 4.416c-.045-.457-.567-.646-.944-.438-.376.208-.494.75-.132 1.032a.18.18 0 0 0 .133.035.2.2 0 0 0 .066-.024.2.2 0 0 0 .05-.05c.07-.101.163-.244.266-.301.102-.056.273-.06.397-.065a.2.2 0 0 0 .067-.016.2.2 0 0 0 .055-.043.17.17 0 0 0 .042-.13M9.284 9.88a.693.693 0 0 0-.88.897q.045.127.14.189.072.044.16.023a.25.25 0 0 0 .142-.097c.187-.263.287-.382.667-.313a.17.17 0 0 0 .172-.07.17.17 0 0 0 .03-.091.17.17 0 0 0-.023-.094l-.125-.215a.5.5 0 0 0-.283-.23\"></path>",
  "allenai": "<path d=\"M9.553 9.378H4.777V4.835H8.62c.513 0 .932-.42.932-.932V.058h4.544v4.777a4.542 4.542 0 01-4.544 4.543zm-4.776.467H0v4.543h3.845c.512 0 .932.42.932.932v3.845H9.32v-4.777a4.542 4.542 0 00-4.543-4.543zM20.05 9.61a.935.935 0 01-.932-.932V4.835h-4.543V9.61a4.542 4.542 0 004.543 4.544h4.777V9.612H20.05zM9.787 19.166v4.777h4.544v-3.845c0-.513.42-.932.932-.932h3.845V14.62H14.33a4.542 4.542 0 00-4.544 4.544z\"></path>",
  "jinaai": "<path d=\"M6.608 21.416a4.608 4.608 0 100-9.217 4.608 4.608 0 000 9.217zM20.894 2.015c.614 0 1.106.492 1.106 1.106v9.002c0 5.13-4.148 9.309-9.217 9.37v-9.355l-.03-9.032c0-.614.491-1.106 1.106-1.106h7.158l-.123.015z\"></path>",
  "alibaba-nlp": "<path d=\"M24 14.014c-2.8 1.512-5.62 2.896-8.759 3.524-.7.139-1.476.139-2.187.043-.678-.085-1.017-.682-.776-1.31.23-.585.536-1.181.93-1.671.852-1.065 1.814-2.034 2.678-3.088a15.75 15.75 0 001.422-2.054c.306-.511.164-1.129-.372-1.384-.897-.437-1.859-.745-2.81-1.075-.11-.043-.274.074-.492.149.273.244.47.425.743.67-2.821.48-5.49 1.16-8.08 2.098-.012.053-.033.095-.023.117.383.585.208 1.032-.35 1.394a2.365 2.365 0 00-.568.522c1.706.5 3.226.213 4.68-.735-.087-.127-.175-.244-.262-.372.546.096.874.394.918.862.011.107-.054.213-.087.32-.077-.086-.175-.17-.24-.267-.045-.064-.056-.138-.088-.245-1.728 1.15-3.587 1.438-5.632.842 0 .404-.022.745.011 1.075.022.287-.098.415-.36.564-.591.362-1.204.735-1.696 1.214-.59.585-.371 1.299.427 1.597.907.34 1.859.35 2.81.234 1.126-.139 2.23-.32 3.456-.49-1.433.67-2.844 1.14-4.33 1.33-1.04.14-2.078.214-3.106-.084-1.476-.415-2.133-1.501-1.75-2.96.361-1.363 1.236-2.449 2.176-3.45 3.139-3.332 7.108-5.024 11.7-5.365 1.072-.074 2.155.064 3.16.511 1.411.639 2.002 1.99 1.313 3.354-.448.905-1.072 1.735-1.695 2.555-.612.809-1.301 1.554-1.946 2.331-.186.234-.361.48-.503.745-.274.5-.088.83.492.778 1.213-.118 2.45-.213 3.62-.511 1.716-.437 3.389-1.054 5.084-1.597.175-.043.339-.107.492-.17z\"></path>",
  "nousresearch": "<path d=\"M5.938 12.835c.127-.039.285.02.373.143.028.038.036.092.046.14.003.014-.02.033-.04.05-.124-.098-.24-.194-.354-.291-.011-.01-.016-.027-.025-.042zM8.396 9.412c.195-.032.39-.06.588-.05a.54.54 0 01.148.026c.202.071.402.147.601.224.028.01.05.036.075.055l-.013.027a9.203 9.203 0 01-.26-.089c-.115-.038-.213-.077-.315-.098-.25-.05-.25-.046-.292-.014l.574.144c.275.139.55.276.823.417.042.022.09.057.107.098.026.06.063.076.117.072.066-.006.132-.017.213-.027l-.04.086c.051.08.142.02.216.064-.074.13-.247.09-.334.199l.061.074-.12.087c0 .106-.038.168-.306.243l.026.085-.196.042.07.124h-.25l-.007.137c-.081-.01-.161-.018-.244-.027l-.053.123c-.027-.008-.052-.011-.073-.023-.067-.038-.128-.056-.195.006-.019.017-.063.014-.093.008-.026-.006-.05-.029-.07-.042-.11.095-.11.095-.208.003-.057.046-.12.074-.186.011-.063.027-.123-.02-.178-.014-.07.007-.097-.035-.133-.07l-.13.033c-.013-.236-.194-.19-.34-.203.005-.072.05-.092.095-.094a.474.474 0 01.159.022c.164.05.32.12.496.138.203.021.405.029.601-.015.265-.059.52-.149.707-.365.049-.056.083-.127.117-.195.019-.038.02-.084-.02-.116a1.397 1.397 0 00-.382-.217c.024.12-.031.182-.115.221 0 .014-.004.025 0 .03.08.115.084.16-.007.267a1.39 1.39 0 01-.218.211.477.477 0 01-.641-.05 1.36 1.36 0 01-.133-.152c-.078-.107-.076-.108-.033-.236-.165-.08-.128-.226-.104-.364.008-.05.028-.096.049-.163-.04.014-.067.017-.087.032a.897.897 0 00-.316.357c-.007.016-.01.034-.02.047-.012.015-.034.038-.045.035-.02-.006-.037-.027-.05-.045-.008-.012-.007-.032-.012-.057h-.126l.053-.172a14.82 14.82 0 00-.039-.049l.11-.284c-.06.026-.091.044-.124.051-.03.007-.064 0-.095 0 0-.031-.01-.07.004-.092.149-.22.305-.428.593-.476z\"></path><path d=\"M8.06 10.788c-.003-.038-.004-.075.037-.062.016.006.034.048.028.067-.01.04-.038.032-.064-.005z\"></path><path clip-rule=\"evenodd\" d=\"M11.981.009c.226-.012.453-.011.679 0 .247.01.495.024.74.062.401.064.798.157 1.19.273.463.138.92.299 1.356.511a7.31 7.31 0 012.948 2.642c.292.469.536.963.739 1.479.219.556.446 1.11.623 1.683.204.654.329 1.326.458 1.997.097.504.182 1.01.29 1.511.156.722.329 1.44.494 2.16.186.812.4 1.615.63 2.415.102.355.193.713.282 1.072.11.436.202.876.254 1.323.031.278.066.557.073.837a7.56 7.56 0 01-.017.88c-.037.413-.1.818-.226 1.212a5.017 5.017 0 01-.915 1.649l-.13.156.018.023c.043-.023.088-.041.127-.068.2-.138.373-.307.531-.49.4-.46.721-.973.975-1.529a3.59 3.59 0 00.325-1.72c-.024-.424-.097-.834-.3-1.213-.013-.027-.015-.06-.03-.121.05.035.082.048.101.072.107.13.22.258.315.398.33.494.46 1.052.486 1.64a3.75 3.75 0 01-.47 1.97c-.36.655-.887 1.14-1.526 1.506-.193.111-.394.21-.595.308-.157.078-.248.211-.318.365a.522.522 0 00-.033.406.359.359 0 01.013.139c-.005.077-.077.155-.14.162-.054.006-.125-.043-.15-.116a1.206 1.206 0 01-.06-.233c-.04-.314-.155-.6-.308-.87a3.906 3.906 0 00-.73-.91 2.129 2.129 0 00-.897-.524 4.093 4.093 0 00-.692-.131c-.075-.008-.15-.04-.22.01.18.06.363.11.538.18.434.173.82.43 1.18.728.308.255.58.543.794.884.098.155.186.315.227.496.027.123.042.25.067.375.013.062-.002.109-.053.144-.047.033-.122.034-.163-.01a.455.455 0 01-.08-.14c-.03-.073-.038-.159-.078-.225a7.314 7.314 0 00-1.423-1.664c-.16-.137-.329-.26-.537-.323-.376-.114-.753-.203-1.15-.154-.213.025-.427.032-.64.053a1.6 1.6 0 00-.736.278 5.14 5.14 0 00-.834.72c-.329.342-.642.699-.955 1.055-.136.155-.264.319-.314.531a5.227 5.227 0 00-.012.051.096.096 0 01-.09.076h-.31c-.046 0-.082-.048-.072-.094.023-.108.045-.216.07-.324.075-.325.19-.635.368-.917.024-.039.04-.088.104-.08l.01.049.027.077c.28-.435.571-.834.996-1.135.283-.204.584-.378.89-.55a.196.196 0 00-.098-.002c-.162.043-.325.084-.485.134-.402.124-.764.33-1.11.566-.147.1-.298.193-.414.333a7.314 7.314 0 00-1.07 1.767.845.845 0 00-.04.12.075.075 0 01-.072.056h-.494c-.04 0-.062-.051-.036-.082.123-.14.246-.282.377-.415.275-.281.58-.532.777-.884.027-.048.063-.09.095-.135.238-.333.54-.607.818-.902.082-.086.175-.16.26-.24.029-.027.053-.057.079-.085l-.018-.025-.135.041c-.034.017-.07.031-.102.05-.248.144-.494.292-.743.433-.408.23-.825.439-1.209.711-.281.2-.591.358-.889.533-.02.012-.044.015-.08.028-.015-.135.143-.201.108-.336-.033.014-.064.02-.085.038-.111.096-.227.19-.328.296-.148.157-.284.325-.425.488-.125.143-.25.286-.373.431A.153.153 0 019.89 24H8.762a.316.316 0 00.016-.042c.028-.09.085-.172.083-.28-.091-.018-.162.001-.212.077a4.45 4.45 0 00-.136.215c-.01.016-.024.03-.042.03h-.093c-.019 0-.029-.022-.017-.037.071-.088.14-.178.209-.268.001-.002-.006-.012-.012-.024-.014.004-.03.006-.045.013-.176.09-.352.181-.527.274a.363.363 0 01-.168.042H5.202c-.026 0-.039-.036-.019-.053.21-.178.402-.374.558-.605.335-.496.538-1.047.667-1.629.004-.02-.003-.043-.006-.091-.037.048-.059.072-.076.1a1.943 1.943 0 01-.334.415c-.28.258-.59.448-.983.464-.297.012-.588 0-.865-.127-.46-.21-.722-.57-.794-1.072-.025-.17-.017-.171-.182-.219A3.513 3.513 0 011.97 20.6a2.286 2.286 0 01-.808-1.13 3.569 3.569 0 01-.16-1.245c.002-.034.016-.067.024-.1.032.023.046.043.05.066.033.153.059.308.096.46.086.355.257.664.516.92.258.256.571.419.91.532.358.118.717.138 1.07-.016a1.89 1.89 0 00.621-.452c.328-.348.533-.76.648-1.223.009-.034.005-.071.007-.11-.015.006-.026.006-.03.011-.031.05-.064.1-.093.152-.284.502-.679.887-1.196 1.135-.351.17-.718.255-1.11.159a1.607 1.607 0 01-.971-.64 2.006 2.006 0 01-.368-.924 2.903 2.903 0 01.02-.886c.05-.439.466-1.17.742-1.271-.02.063-.035.112-.053.16-.043.116-.097.227-.13.345a1.901 1.901 0 00-.05.82c.033.212.09.416.204.6.147.236.346.407.62.465.11.023.225.014.338.018a.576.576 0 00.386-.131c.164-.128.282-.292.366-.481.168-.375.24-.777.309-1.179.05-.296.093-.594.133-.893.039-.281.071-.563.104-.845.026-.232.048-.464.074-.696.024-.228.052-.455.076-.683.024-.227.047-.455.069-.683.013-.14.022-.28.034-.42l.037-.417c.022-.25.041-.5.065-.748.008-.082-.02-.132-.09-.177a2.46 2.46 0 01-.492-.418c-.1-.109-.188-.228-.282-.342-.035-.042-.056-.097-.116-.118a2.084 2.084 0 00.275.597c.06.092.131.176.196.265.063.086.182.115.234.226-.028.003-.046.01-.06.006a4.74 4.74 0 01-.22-.057 2.71 2.71 0 01-1.287-.819c-.435-.487-.656-1.076-.71-1.723a5.206 5.206 0 01.014-1.06c.072-.602.22-1.186.45-1.745.155-.376.338-.741.526-1.102.205-.393.466-.75.765-1.076.512-.559 1.104-1.024 1.726-1.448.717-.49 1.478-.898 2.277-1.233C8.244.828 8.767.632 9.31.494c.655-.166 1.31-.33 1.982-.415.229-.03.458-.058.688-.07zm-1.847 22.82c-.07.06-.147.111-.207.18-.238.27-.464.549-.668.869l-.044.108a.177.177 0 00.093-.057c.174-.19.351-.378.519-.574.104-.122.195-.255.288-.386.024-.034.03-.08.046-.12l-.027-.02zm1.65-3.695a5.51 5.51 0 00-.653.593l-.37.386a.963.963 0 01-.377.25 1.372 1.372 0 01-.467.09c-.044 0-.087.006-.151.012.028.058.043.097.064.131.15.242.301.482.45.724.136.22.276.438.399.666.068.125.105.267.156.404.077.027.14-.018.202-.048.29-.135.579-.274.867-.412.213-.101.437-.186.636-.31.347-.215.68-.455 1.018-.685.015-.01.026-.028.042-.046-.023-.019-.038-.037-.056-.044-.287-.111-.527-.3-.77-.482a5.319 5.319 0 01-.506-.42 1.757 1.757 0 01-.41-.653c-.019-.049-.045-.095-.075-.156zm-5.847.264c-.06.096-.097.194-.132.293a3.38 3.38 0 01-.555 1.01c-.2.25-.455.412-.762.493-.23.06-.464.076-.7.07-.048-.002-.097.002-.158.005.016.04.021.066.035.085.1.145.23.246.4.295.157.046.316.034.498.023.181-.037.343-.115.485-.234.238-.199.402-.454.536-.732.175-.363.264-.751.342-1.144.01-.053.008-.11.011-.164zm14.945-4.586c.008.029.016.057.027.107.024.155.051.31.072.464.03.219.067.437.078.657.017.344.027.689-.014 1.033-.037.315-.063.633-.116.946a6.153 6.153 0 01-.46 1.518c-.008.018-.01.039-.02.082.047-.03.077-.042.098-.064.085-.083.17-.167.248-.255.271-.305.458-.66.596-1.043.18-.498.228-1.011.145-1.531-.103-.65-.33-1.263-.597-1.881a9.055 9.055 0 00-.024-.055l-.033.022zM5.797 8.29a.26.26 0 00.018.153c.124.251.25.501.379.75.025.049.066.09.03.163-.284.06-.578.119-.88.255.059.038.097.06.132.087.042.032.112.058.09.12-.01.033-.075.048-.117.072.017.01.043.021.067.036.166.102.33.207.447.368.138.192.229.404.188.644-.079.469-.306.85-.69 1.132-.054.04-.106.083-.161.122a.243.243 0 00-.103.245.77.77 0 00.055.195c.083.196.22.35.375.492.083.076.159.164.222.257a.37.37 0 01.025.377c-.023.05-.05.099-.076.148-.03.06-.028.111.022.162.041.042.08.089.112.138.038.058.078.079.147.05a.486.486 0 01.333-.006c.16.046.302.126.444.21.13.077.264.149.4.219.067.035.14.05.219.026.071-.022.124.01.145.076.02.064-.003.108-.074.139-.07.03-.137.063-.209.088-.1.035-.201.073-.314.077-.013-.107.11-.088.127-.159-.206-.126-.643-.145-.801-.034.063.112.035.21-.096.313-.13-.1-.025-.202.002-.3a.209.209 0 00-.249.17c-.015.101.067.216.178.224.108.007.218-.005.326-.012.06-.005.12-.027.199 0-.103.123-.248.127-.357.19.002.05.07.086.019.131-.053.048-.095-.001-.132-.03-.08-.063-.16-.126-.231-.197a.474.474 0 01-.157-.311.52.52 0 00-.043-.172c-.032-.074-.032-.137.033-.19-.018-.03-.028-.053-.045-.072a1.222 1.222 0 01-.196-.369c-.053-.137-.046-.264.048-.381.024-.03.05-.06.064-.095a.664.664 0 00.047-.168c.017-.165-.064-.287-.182-.387-.186-.156-.36-.322-.46-.551-.005-.011-.024-.017-.037-.026-.011.017-.024.027-.025.038-.019.185-.045.37-.052.557-.014.377.058.743.162 1.104.118.41.289.798.488 1.173.267.502.537 1.002.812 1.5.055.098.13.189.208.27.198.202.452.272.724.273.202 0 .404-.006.605-.026.295-.03.59-.073.884-.113.183-.025.365-.057.548-.08.21-.026.38.073.522.21.16.156.305.327.447.5.22.265.397.56.554.867.05.098.07.1.147.03.13-.121.26-.242.394-.36.067-.059.088-.12.067-.213a3.535 3.535 0 01-.085-.796c.002-.157.006-.314.018-.471.015-.224.03-.45.06-.672a59.114 59.114 0 01.362-2.298c.087-.493.182-.984.268-1.477.06-.347.118-.694.162-1.043.034-.273.055-.55.063-.825.011-.332.003-.665.002-.998 0-.077.004-.155-.01-.23-.028-.142-.01-.155-.162-.19a5.826 5.826 0 00-.607-.107c-.146-.018-.207-.053-.221-.19-.006-.049-.025-.098-.041-.146-.009-.025-.024-.048-.046-.09l-.025.264c-.009.096-.029.116-.127.115-.055 0-.11-.008-.164-.008-.476 0-.952-.008-1.426.032-.095.008-.173-.015-.226-.103-.04-.066-.088-.126-.134-.186-.063-.084-.086-.093-.182-.06-.195.068-.388.138-.582.21a2.71 2.71 0 00-.675.394.986.986 0 01-.323.168c-.033.01-.07.008-.127.013.02-.066.024-.114.047-.15.064-.105.135-.205.205-.306.023-.033.049-.063.073-.095l-.015-.023-.201.037c-.146.04-.296.07-.437.122-.148.053-.266.023-.386-.072a3.623 3.623 0 01-.733-.786l-.093-.132zm8.592 8.963l-.147.09c-.22.134-.44.266-.659.402-.093.058-.184.12-.27.188-.085.07-.124.161-.072.272.047.1.093.2.147.294.047.08.124.138.213.147.11.01.228.012.336-.012.217-.05.372-.205.528-.357a.291.291 0 00.087-.308c-.046-.18-.079-.365-.118-.547-.011-.052-.027-.103-.045-.169zm-.257-2.409c-.12.291-.205.597-.325.91-.151.433-.294.87-.435 1.323.036-.01.054-.01.067-.018.261-.16.522-.324.785-.484.054-.033.071-.078.065-.138-.012-.13-.024-.262-.034-.393l-.068-.886c-.008-.103-.02-.206-.029-.31-.009 0-.017-.002-.026-.004zm3.081-8.13l.099.285c.08.231.159.463.24.714l.58 1.952c.187.63.372 1.262.558 1.893.114.382.235.762.343 1.146.072.257.126.519.186.799.044.206.087.413.127.64.034.106.023.226.077.325l.025-.006-.068-.362c-.038-.206-.077-.412-.113-.638-.015-.07-.029-.141-.046-.211-.095-.396-.177-.796-.29-1.187-.196-.685-.413-1.364-.618-2.046-.165-.549-.322-1.1-.488-1.648-.069-.227-.15-.45-.226-.695l-.117-.336c-.037-.107-.075-.216-.115-.322-.04-.106-.084-.21-.127-.314a7.558 7.558 0 01-.027.01zM6.225 14.304c-.063-.001-.115.014-.134.083a.35.35 0 00.41.012 4.533 4.533 0 00-.276-.095zM5.23 11.98c-.026-.027-.057-.048-.075.002-.012.032-.007.07-.01.113.082-.037.082-.037.085-.115zm.062-1.189a.135.135 0 00-.088.056.197.197 0 00-.025.11c.005.152.01.306.026.457a.751.751 0 00.066.218c.061.136.157.167.288.101.055-.027.06-.054.025-.11a4.52 4.52 0 01-.129-.211c-.015-.068-.066-.131-.033-.207.04-.09-.076-.116-.074-.19V10.874c-.003-.038-.006-.087-.056-.083zm-.017-.968a.867.867 0 00-.467.127c-.076.045-.084.07-.05.158.034.087.07.173.115.254.064.117.09.125.21.077a.657.657 0 01.336-.053c.202.022.357.136.504.264l.092.077c.007-.006.014-.013.022-.018-.019-.105-.035-.226-.149-.264-.157-.053-.324-.075-.508-.117l-.24-.005c.24-.169.452-.044.687.009-.063-.115-.153-.147-.23-.193-.082-.05-.17-.092-.25-.144-.06-.037-.12-.08-.072-.172zm10.233.325c-.23-.01-.427.08-.608.211-.034.026-.06.065-.105.117.087.026.15.046.232.065.044-.015.088-.03.13-.046.306-.114.61-.115.904.031.126.063.237.04.366-.005-.02-.031-.03-.054-.045-.071a.986.986 0 00-.448-.273c-.14-.044-.284-.024-.426-.03zM7.99 6.483a.308.308 0 00.002.133c.08.321.156.643.242.962.104.387.27.75.456 1.103.02.037.061.08.098.087a.404.404 0 00.253-.051l-.472-.84c-.23-.448-.405-.92-.579-1.394zM10.397.497c-.2-.008-.405.004-.603.034-.236.035-.47.087-.7.152-.287.08-.569.18-.852.273-.04.013-.074.038-.11.058.028.014.05.018.07.014.287-.068.58-.085.873-.09.134-.002.269.009.402.025.19.024.382.048.57.09.456.104.874.3 1.265.556.464.306.888.66 1.257 1.078.205.232.395.475.56.739.17.274.315.561.449.856.273.601.456 1.232.6 1.876.04.173.07.348.1.524.017.104.065.167.17.19.122.028.2.105.22.251-.003.102-.06.174-.129.24a1.065 1.065 0 00-.268.358.164.164 0 00.083-.039c.08-.086.162-.172.235-.265a.56.56 0 00.13-.333c.009-.05.022-.1.024-.15.007-.124-.017-.15-.143-.168-.025-.004-.049-.014-.073-.015-.082-.007-.125-.063-.137-.131-.033-.198-.004-.355.247-.408.086-.018.174-.03.26-.042.158-.023.315-.053.473-.067.14-.012.19.033.226.167.008.029.018.057.021.087.019.179-.008.225-.141.288-.027.013-.055.024-.078.042a.148.148 0 00-.051.067c-.039.144.073.382.206.445l.673.32c.023.011.05.015.075.023l.018-.026c-.015-.008-.032-.013-.044-.024a2.27 2.27 0 00-.544-.32 4.898 4.898 0 00-.173-.075.203.203 0 01-.126-.191c-.003-.085.045-.154.128-.187l.059-.025c.099-.044.118-.076.112-.187a.384.384 0 00-.008-.063c-.067-.294-.123-.59-.205-.88a9.478 9.478 0 00-.826-2.036 7.465 7.465 0 00-1.39-1.805 4.536 4.536 0 00-1.177-.824 3.656 3.656 0 00-1.016-.328 6.155 6.155 0 00-.712-.074zm6.719 5.955c.01.014.018.028.038.034l-.022-.044-.016.01zM4.103 3.917a.062.062 0 01-.03.012.455.455 0 01-.04.039c-.01.01-.02.02-.045.04l-.363.354c-.088.085-.17.178-.266.253-.284.22-.425.53-.544.855a.132.132 0 00-.007.071c.013.055.033.108.052.168l.074.026c-.017.056-.03.105-.047.152-.058.164-.118.327-.175.491-.005.015.008.036.019.077.08-.175.158-.33.225-.489.228-.544.484-1.074.819-1.561.09-.133.182-.266.283-.401.004-.006.007-.013.022-.03.001-.016.003-.032.015-.04l.008-.017zm12.976 2.408a.023.023 0 01.009.019.073.073 0 00-.006.01.188.188 0 00.007.02l.018.022c.002-.007.007-.016.005-.021-.003-.01-.012-.018-.02-.038a1.331 1.331 0 01-.013-.012zM4.199 4.48c-.003.004-.008.008-.027.014-.005.013-.011.025-.031.047a2.085 2.085 0 01-.124.167c-.048.07-.116.055-.181.041-.134-.028-.228.016-.287.143-.089.187-.187.37-.273.56-.049.108-.11.216-.118.36.081.003.154.007.228.008h.228a2.563 2.563 0 01-.079.264c-.01.052-.022.103-.033.155l.02.004c.018-.046.037-.092.067-.153.066-.142.13-.285.2-.426.02-.04.034-.1.116-.092 0 .043.004.084 0 .124-.005.045-.017.09-.028.143.141.043.086.174.115.269.102-.022.104-.195.248-.144v.205l.017.002.439-1.059c-.13 0-.246-.02-.358.033-.024.011-.058-.001-.108-.004.075-.15.139-.278.211-.417a.128.128 0 01.025-.036c0-.015-.001-.03.008-.038l.006-.02c-.005.006-.01.011-.028.017-.004.012-.009.024-.026.045a.085.085 0 01-.032.033c-.123.157-.09.164-.258.106-.079-.027-.078-.028-.047-.144.028-.046.056-.093.098-.15 0-.016-.001-.032.007-.042L4.2 4.48zm2.073-.67c-.003.006-.007.011-.027.016-.094.125-.194.246-.28.377-.155.238-.301.481-.451.723-.14.224-.345.368-.575.481-.017.008-.04.006-.079.011.012-.059.016-.109.033-.153a6.076 6.076 0 01.229-.518l-.007-.02a.138.138 0 01-.035.025c-.028.05-.055.1-.093.164-.26.424-.443.817-.442.95.024.004.048.011.073.013.177.013.188.007.26-.165.03-.07.077-.12.147-.15l.175-.07c.044-.018.085-.057.146-.032.003.05-.01.11.014.145.042.062.044.125.047.193.002.049.017.098.026.147.029-.034.039-.065.05-.097.142-.39.277-.782.428-1.17.1-.256.22-.504.33-.756.013-.03.013-.067.03-.092V3.81zm3.987-.34c0 .045.01.084.021.123.042.16.094.318.124.48.024.133.023.27.028.406 0 .033-.019.067-.032.11-.094-.058-.047-.158-.106-.215h-.125c-.015.072-.01.152-.046.2-.066.085-.155.154-.236.227-.043.038-.078.018-.103-.025l-.046-.087c-.065.035-.117.069-.172.093-.116.051-.235.095-.35.147-.085.038-.09.053-.07.147.014.075.034.148.047.223.013.072.05.109.123.124.233.05.462.115.657.265.058-.102.058-.102.168-.151.03-.014.06-.03.092-.042.08-.03.115-.017.15.06.023.048.041.098.066.158.06-.14-.042-.267.017-.416.157.18.24.39.375.567a.235.235 0 00.022-.098c.002-.124 0-.247.002-.371 0-.034.013-.067.02-.1l.032-.003c.11.155.13.354.226.52a3.036 3.036 0 00-.01-.392c-.004-.045 0-.074.05-.088.08.036.116.14.215.158-.03-.275-.423-1.137-.798-1.635-.114-.127-.2-.28-.34-.386zm-2.667.696c-.019.034-.03.05-.037.067-.061.185-.125.37-.18.556-.031.105-.087.169-.195.19-.09.019-.178.052-.268.073-.038.009-.089.015-.118-.003-.024-.016-.025-.069-.036-.106-.064.076-.082.087-.17.047-.133-.062-.262-.135-.393-.201-.048-.025-.093-.063-.17-.03-.043.12-.091.25-.137.382-.099.28-.087.242.095.453.046.048.102.03.154.023.054-.009.106-.03.16-.036.13-.013.26-.08.367-.015.204-.064.387-.122.571-.178.05-.015.089.005.114.054.022.042.034.093.082.121.038-.056-.013-.128.063-.178l.14.241-.042-1.46zm.278.358c-.096-.01-.107.01-.11.108-.002.038-.003.078.002.115.03.2.099.386.174.57.002.006.012.01.022.015l.078-.05c.052.036.081.088.153.088.205-.002.41.014.616.012.099-.001.158.042.205.12.018.03.024.077.088.066l-.08-.394c-.05-.195-.085-.395-.172-.589-.057.057-.114.068-.18.046a.72.72 0 00-.135-.028c-.22-.028-.44-.059-.66-.08zm10.254-1.727c.089.163.155.316.139.491-.016.168.026.342-.044.516-.047-.033-.088-.082-.112-.075-.117.035-.164-.057-.227-.115a4.772 4.772 0 01-.286-.29l-.104-.113a4.856 4.856 0 01-.023.019c.035.046.07.093.11.156.04.064.084.127.122.193.034.058.065.118.031.205-.082-.01-.164-.019-.246-.032-.06-.01-.101 0-.124.07-.031.098-.037.096-.15.09.02.042.036.08.057.116.041.074.03.138-.03.196-.06.06-.118.122-.178.181a.175.175 0 01-.185.046c-.222-.061-.447-.113-.67-.174-.032-.009-.063-.04-.086-.068-.03-.04-.052-.087-.08-.13-.044-.07-.09-.138-.136-.207a.18.18 0 00-.014.105c.012.127.03.253.035.38.005.1-.024.12-.121.104-.104-.017-.206-.04-.31-.058-.064-.012-.131-.028-.202.03l.081.208c.09 0 .166-.01.237.002a.819.819 0 01.458.251c.078.083.154.168.241.26l.018-.005c-.004-.006-.008-.013-.01-.04.014-.056-.062-.118.018-.178.031.03.064.057.088.09.058.078.111.159.169.257l.089.141.024-.013a2093.819 2093.819 0 01-.427-.934c.055.007.083.007.108.016.193.07.385.142.577.216.074.028.147.06.219.094.062.028.112.018.157-.033.05-.056.102-.112.154-.167.05-.051.095-.046.132.014.016.025.026.053.04.08.071.138.143.277.217.433l.159.308.025-.011c-.044-.106-.07-.218-.138-.334-.057-.182-.168-.346-.206-.545.136.034.362.326.567.732l.057.074.018-.011a1.563 1.563 0 01-.052-.127c-.046-.145-.097-.29-.136-.436-.022-.083-.036-.173.022-.26l.109.058-.026-.207.027-.016c.022.02.05.036.065.06.073.108.143.22.215.33.01.016.029.029.043.043-.036-.217-.2-.38-.229-.626l.155.112c.014-.166.012-.319.042-.465.032-.158-.023-.297-.063-.445.024.004.036.006.055.025.092.124.183.249.277.371.02.027.05.047.069.087l.04.063.019-.015a.293.293 0 01-.053-.082 27.922 27.922 0 01-.332-.49c-.221-.311-.363-.467-.485-.521zm-6.57.327c-.003.161.092.275.069.415l-.368.087c.09.139.032.237-.052.331-.05.057-.092.122-.143.178-.037.04-.046.078-.018.126l.16.275c.029.048.072.066.128.064.076-.003.152 0 .228-.001.116-.003.216.022.275.137.006.014.02.024.044.052.004-.059-.003-.098.01-.13.016-.04.04-.099.072-.108.084-.023.173-.024.26-.03.013-.001.027.018.04.029l.071.065c.019-.11-.082-.198-.024-.31l.126.04c-.026-.123-.07-.245-.071-.366 0-.123.051-.243.115-.36.107.062.16.156.234.253.183.265.36.533.494.834.165-.078.27.068.407.088-.003-.106-.133-.441-.197-.492a.142.142 0 00-.102-.028c-.06.011-.119.039-.191.063-.025-.039-.056-.078-.077-.122a3.936 3.936 0 00-.473-.783c-.076-.094-.16-.182-.228-.26l-.391.285c-.049.035-.094.03-.132-.017l-.169-.207c-.025-.03-.053-.059-.097-.108z\"></path>",
  "stabilityai": "<path d=\"M7.223 21c4.252 0 7.018-2.22 7.018-5.56 0-2.59-1.682-4.236-4.69-4.918l-1.93-.571c-1.694-.375-2.683-.825-2.45-1.975.194-.957.773-1.497 2.122-1.497 4.285 0 5.873 1.497 5.873 1.497v-3.6S11.62 3 7.293 3C3.213 3 1 5.07 1 8.273c0 2.59 1.534 4.097 4.645 4.812l.334.083c.473.144 1.112.335 1.916.572 1.59.375 1.999.773 1.999 1.966 0 1.09-1.15 1.71-2.67 1.71C2.841 17.416 1 15.231 1 15.231v3.989S2.152 21 7.223 21z\"></path><path d=\"M20.374 20.73c1.505 0 2.626-1.073 2.626-2.526 0-1.484-1.089-2.526-2.626-2.526-1.505 0-2.594 1.042-2.594 2.526 0 1.484 1.089 2.526 2.594 2.526z\"></path>",
  "liquidai": "<path d=\"M12.028 8.546l-.008.005 3.03 5.25a3.94 3.94 0 01.643 2.162c0 .754-.212 1.46-.58 2.062l6.173-1.991L11.63 0 9.304 3.872l2.724 4.674zM6.837 24l4.85-4.053h-.013c-2.219 0-4.017-1.784-4.017-3.984 0-.794.235-1.534.64-2.156l2.865-4.976-2.381-4.087L2 16.034 6.83 24h.007zM13.737 19.382h-.001L8.222 24h8.182l4.148-6.769-6.815 2.151z\"></path>",
  "coherelabs": "<path clip-rule=\"evenodd\" d=\"M8.128 14.099c.592 0 1.77-.033 3.398-.703 1.897-.781 5.672-2.2 8.395-3.656 1.905-1.018 2.74-2.366 2.74-4.18A4.56 4.56 0 0018.1 1H7.549A6.55 6.55 0 001 7.55c0 3.617 2.745 6.549 7.128 6.549z\"></path><path clip-rule=\"evenodd\" d=\"M9.912 18.61a4.387 4.387 0 012.705-4.052l3.323-1.38c3.361-1.394 7.06 1.076 7.06 4.715a5.104 5.104 0 01-5.105 5.104l-3.597-.001a4.386 4.386 0 01-4.386-4.387z\"></path><path d=\"M4.776 14.962A3.775 3.775 0 001 18.738v.489a3.776 3.776 0 007.551 0v-.49a3.775 3.775 0 00-3.775-3.775z\"></path>",
  "togethercomputer": "<path d=\"M23.197 4.503A6 6 0 0015 2.307a5.973 5.973 0 00-2.995 4.933l5.996.008v.515h-5.996c.039.937.298 1.87.8 2.74a6 6 0 1010.39-6z\"></path><path d=\"M.805 4.5A6 6 0 003 12.697a5.972 5.972 0 005.77.127L5.779 7.627l.446-.257 2.997 5.192A6 6 0 10.804 4.5z\"></path><path d=\"M12 23.894a6 6 0 005.999-6c0-2.13-1.1-3.996-2.775-5.06l-3.005 5.189-.444-.258 2.997-5.192A6 6 0 1012 23.894z\"></path>",
  "aleph-alpha": "<path d=\"M2.373 4.301L1 7.663a4.608 4.608 0 012.602 2.602c.976 2.422-.18 5.169-2.566 6.145L2.41 19.77c2.096-.867 3.723-2.494 4.554-4.59A8.346 8.346 0 002.374 4.3zM5.916 21.072L8.084 24c1.049-.759 1.988-1.699 2.783-2.71l-2.819-2.242a11.324 11.324 0 01-2.132 2.024zM14.157 12.036c0-4.699-2.277-9.144-6.073-11.928L5.916 3.036c2.891 2.096 4.59 5.458 4.626 9.036A14.81 14.81 0 0016.578 24l2.133-2.928c-2.856-2.132-4.554-5.458-4.554-9.036zM18.82 2.964L16.722 0a14.601 14.601 0 00-2.964 2.82l2.82 2.24a11.256 11.256 0 012.24-2.096zM21.277 14.06c-1.12-2.421-.036-5.313 2.386-6.433l-1.518-3.29a8.457 8.457 0 00-4.193 4.265c-1.916 4.265 0 9.29 4.301 11.17l1.482-3.29a4.862 4.862 0 01-2.458-2.422z\"></path>",
  "lightricks": "<path d=\"M19.667 13.243c.003 0 .003 0 0 0 .542-1.219.934-2.374 1.084-3.342.192-1.237.008-2.213-.552-2.903-.67-.827-1.714-1.057-2.756-1.065-.766 0-1.663.133-2.621.358C14.147 3.695 12.762 0 10.162 0 7.157 0 4.773 5.317 3.378 9.996 2.867 11.716 2 15.134 2 16.813 2 20.775 5.133 24 8.984 24c4.36 0 12.7-2.8 12.7-7.187 0-1.355-.793-2.553-2.017-3.57zm-2.23-5.72c.543.004 1.277.076 1.61.52.302.404.273 1.097.194 1.605-.138.894-.495 1.876-.845 2.7a16.88 16.88 0 00-2.71-1.325 39.005 39.005 0 00-.51-3.19c.838-.196 1.612-.31 2.262-.31zm-1.576 5.265c.65.284 1.267.596 1.872.974a32.689 32.689 0 01-1.753 3.028c.039-1.03.01-2.435-.119-4.002zm-1.783-2.317c-1.402-.42-2.801-.693-4.018-.797A30.579 30.579 0 0113.7 8.24c.149.733.274 1.485.378 2.23zM5.897 7.292c1.402-3.572 3-5.703 4.274-5.703 1.633 0 2.747 3.473 3.175 5.108A31.777 31.777 0 008.582 8.64c-1.48.744-2.966 1.738-3.97 2.573.314-1.272.98-3.137 1.285-3.922zm3.05 15.119c-2.99-.02-5.415-2.525-5.415-5.598 0-3.09 2.446-5.601 5.454-5.601 1.547 0 3.478.365 5.296.97.2 2.05.24 3.928.138 5.121-.256 3.002-2.813 5.1-5.473 5.108zm7.244-1.722c-.586.27-1.207.516-1.845.73 1.542-1.637 3.321-4.213 4.624-6.727.766.703 1.183 1.428 1.183 2.12.002 1.301-1.444 2.714-3.962 3.877z\"></path>",
  "aimlapi": "<path d=\"M16.725 1c0.91 0 1.753 0.486 2.209 1.275l4.724 8.184a2.55 2.55 0 0 1 0 2.55l-4.724 8.183a2.55 2.55 0 0 1-2.21 1.276H7.276a2.55 2.55 0 0 1-2.209-1.276L0.342 13.01a2.55 2.55 0 0 1 0-2.55l4.724-8.184A2.55 2.55 0 0 1 7.276 1z m0.97 7.307a0.83 0.83 0 0 0-1.169 0.148l-2.74 3.535-3.132-2.46a0.833 0.833 0 0 0-1.175 0.146l-3.324 4.321a0.833 0.833 0 0 0 1.32 1.016l2.812-3.654 3.13 2.46c0.175 0.136 0.395 0.2 0.617 0.17a0.83 0.83 0 0 0 0.556-0.316l3.254-4.198a0.83 0.83 0 0 0-0.149-1.168\"></path>",
  "briaai": "<path d=\"M14.879 9.74a.074.074 0 00-.053.023.076.076 0 00-.021.053v4.895a.655.655 0 01-.053.257c-.13.3-.252.543-.368.727-1.267 1.998-3.04 3.203-5.32 3.616-3.473.628-6.933-1.225-8.389-4.445-1.486-3.284-.45-7.205 2.429-9.33C7.482 2.303 13.726 4.408 15.2 9.666a.061.061 0 01-.01.052.059.059 0 01-.046.023h-.265zm-6.88 2.508c.49-.188.734-.56.73-1.119-.004-.665-.35-1.085-.964-1.304-.156-.055-.4-.082-.734-.08-1.183.002-1.996.002-2.437 0a.065.065 0 00-.045.019.063.063 0 00-.02.044v5.049c0 .011.005.023.014.03.008.01.02.014.031.014 1.024.015 1.95.013 2.777-.007.908-.022 1.573-.56 1.522-1.528-.03-.573-.32-.933-.87-1.078a.022.022 0 01-.017-.02.02.02 0 01.014-.02zm6.239 2.659a.042.042 0 00.037-.025.041.041 0 00-.006-.044l-1.51-1.699a.047.047 0 01.022-.077c.927-.266 1.345-.887 1.256-1.865-.09-.984-.96-1.465-1.87-1.456-.604.005-1.438.005-2.504 0a.075.075 0 00-.076.075v5.042c0 .013.005.026.014.035a.05.05 0 00.036.014h1.174c.01 0 .021-.004.029-.011a.04.04 0 00.012-.029v-1.639a.078.078 0 01.066-.076c.181-.03.31 0 .386.089.24.277.72.81 1.44 1.602a.195.195 0 00.145.064h1.349z\"></path><path d=\"M16.86 13.848a4.026 4.026 0 01-.741-.899.323.323 0 01-.047-.168V9.775a.035.035 0 00-.035-.035h-.34a.079.079 0 01-.076-.1c1.002-3.64 5.843-4.366 7.793-1.09 1.161 1.952.55 4.596-1.42 5.783a.08.08 0 01-.097-.01.08.08 0 01-.02-.028L19.975 9.78a.069.069 0 00-.063-.042h-1.185a.111.111 0 00-.102.068l-1.663 4.019a.065.065 0 01-.076.037.063.063 0 01-.027-.014z\"></path><path d=\"M5.794 10.851a.073.073 0 01.073-.073l1.054.003c.152 0 .298.058.405.16a.522.522 0 01.167.38v.036a.51.51 0 01-.17.38.578.578 0 01-.406.157l-1.053-.004a.073.073 0 01-.074-.073l.004-.966zM10.859 10.907a.07.07 0 01.07-.07l1.168.003c.183 0 .36.06.49.169a.53.53 0 01.202.406v.1a.49.49 0 01-.053.22.582.582 0 01-.15.187.718.718 0 01-.226.124.817.817 0 01-.265.043l-1.168-.002a.07.07 0 01-.07-.07l.002-1.11z\"></path><path d=\"M18.69 12.834l.585-1.55a.035.035 0 01.013-.016.034.034 0 01.039 0c.005.004.01.01.012.016l.596 1.546a.036.036 0 01-.004.032.037.037 0 01-.012.01.034.034 0 01-.016.005l-1.18.004a.035.035 0 01-.029-.014.034.034 0 01-.004-.033z\"></path><path d=\"M5.79 12.82a.066.066 0 01.066-.067l1.152.004c.076 0 .15.014.22.04.07.026.133.065.186.113a.516.516 0 01.124.168.47.47 0 01.043.198v.1a.49.49 0 01-.17.364.61.61 0 01-.406.149l-1.153-.004a.066.066 0 01-.066-.067l.004-.998z\"></path><path d=\"M18.03 14.62a.05.05 0 01-.03-.046.05.05 0 01.004-.019l.196-.474a.175.175 0 01.16-.107h1.97a.075.075 0 01.068.046l.322.765a.06.06 0 01-.018.071.06.06 0 01-.024.011 4.312 4.312 0 01-2.647-.247z\"></path><path d=\"M17.885 19.057a1.726 1.726 0 100-3.45 1.726 1.726 0 000 3.45z\"></path>",
  "coqui": "<path d=\"M6.014 0c1.75.242 3.099 1.083 4.047 2.522.159.24.306.574.416.778a.077.077 0 00.074.04c.975-.09 1.936-.09 2.882 0a.076.076 0 00.074-.04c.136-.25.294-.603.495-.893.95-1.37 2.273-2.171 3.966-2.407h1.15c.552.103.899.178 1.04.224 1.177.386 2.117 1.07 2.82 2.053a5.374 5.374 0 011.02 3.331c-.026 1.193-.437 2.295-1.234 3.306a.113.113 0 00-.01.126 9.426 9.426 0 011.165 3.35c.043.29.067.623.072.996.007.522.003.856-.011 1.002-.474 4.821-4.392 8.249-8.916 9.274-.657.149-1.376.259-2.157.33H11.09a49.973 49.973 0 01-1.117-.143 12.903 12.903 0 01-2.076-.465c-2.745-.858-5.214-2.641-6.659-5.149-.56-.972-.927-1.95-1.1-2.934a38.037 38.037 0 01-.138-.93v-1.456a9.735 9.735 0 011.239-3.89.103.103 0 00-.01-.117 5.254 5.254 0 01-1.12-2.35C.075 6.383.038 6.208 0 6.03V4.875c.091-.602.222-1.103.392-1.502C1.076 1.765 2.487.51 4.229.131c.212-.046.425-.09.639-.131h1.146zm3.78 5.445a4.344 4.344 0 10-8.687 0 4.344 4.344 0 008.688 0zm13.092 0a4.344 4.344 0 10-8.688 0 4.344 4.344 0 008.688 0zm-10.894 12.55c.165 0 .323-.002.473-.006a31.64 31.64 0 002.6-.183c1.218-.137 2.42-.39 3.604-.759 1.383-.431 3.435-1.327 4.064-2.735.128-.285.175-.651.142-1.097-.099-1.291-.423-2.42-.973-3.39a.036.036 0 00-.039-.017.037.037 0 00-.014.007c-1.017.717-2.076 1.084-3.177 1.1-1.16.018-2.2-.277-3.116-.887-1.41-.938-2.23-2.27-2.458-3.999-.07-.523-.025-.973.058-1.531a.058.058 0 00-.012-.046.06.06 0 00-.042-.023c-.239-.026-.608-.04-1.107-.04-.498 0-.867.014-1.105.04a.062.062 0 00-.042.022.06.06 0 00-.012.046c.082.558.127 1.008.057 1.531-.23 1.728-1.05 3.06-2.46 3.997-.918.609-1.957.904-3.118.886-1.1-.017-2.16-.385-3.176-1.103a.037.037 0 00-.03-.006.036.036 0 00-.023.017c-.55.968-.875 2.097-.974 3.388-.035.446.012.812.14 1.098.628 1.409 2.68 2.305 4.062 2.738 1.185.37 2.386.624 3.604.761.849.097 1.715.158 2.6.185.15.004.308.007.474.007zm.003 4.888c.847 0 1.576-.066 2.473-.239 3.482-.672 6.561-2.855 7.907-6.184a.019.019 0 00-.017-.025c-.004 0-.008.002-.01.004-.43.328-.898.619-1.405.87-1.801.897-3.863 1.387-5.877 1.615-.993.113-2.038.18-3.07.18s-2.076-.067-3.069-.18c-2.014-.23-4.076-.718-5.877-1.615a8.55 8.55 0 01-1.404-.872.02.02 0 00-.011-.003.019.019 0 00-.017.013.019.019 0 000 .012c1.345 3.329 4.424 5.512 7.906 6.184.897.174 1.626.24 2.472.24z\"></path><path d=\"M5.998 9.24a3.243 3.243 0 100-6.486 3.243 3.243 0 000 6.486zM17.995 9.24a3.243 3.243 0 100-6.486 3.243 3.243 0 000 6.486zM9.228 15.699a.934.934 0 100-1.867.934.934 0 000 1.867zM14.765 15.7a.935.935 0 100-1.87.935.935 0 000 1.87z\"></path>",
  "internlm": "<path d=\"M5.54 19.662s2.24-.25 2.365-.29c.125-.042 2.45.082 2.45.082l1.493.374 1.37.498.373.125 2.033-.748 2.45-.373 1.659.041 1.286.166.54.166-.042 2.242-1.12-.291-2.159-.166-1.494.124-1.286.291-1.161.374-.83.332-1.744-.664-2.116-.416H7.158l-1.618.291v-2.158z\" fill-opacity=\".5\"></path><path d=\"M13.46 23c-3.773-2.078-7.78-.832-7.82-.819l-.453.144v-2.86l.24-.078c.174-.056 4.324-1.354 8.366.871l-.333.607c-3.244-1.786-6.66-1.115-7.58-.885V21.4c1.203-.286 4.595-.834 7.913.993L13.46 23V23z\"></path><path d=\"M13.413 23l-.334-.607c3.319-1.827 6.71-1.279 7.914-.993v-1.419c-.92-.231-4.337-.9-7.58.885l-.334-.607c4.042-2.225 8.192-.927 8.366-.87l.24.077v2.862l-.452-.147c-.04-.013-4.046-1.258-7.82.819z\"></path><path d=\"M17.756 16.476a.904.904 0 00-.264-.651.822.822 0 00-.632-.255.997.997 0 00-.644.293c-.175.212-.26.433-.259.685a.874.874 0 00.256.632c.175.187.39.272.644.255.246 0 .459-.1.633-.293a.97.97 0 00.268-.667l-.002.001zM10.769 17.143a.928.928 0 00.264-.658.993.993 0 00-.262-.679.908.908 0 00-.633-.227 1.089 1.089 0 00-.644.274 1.005 1.005 0 00-.265.685c0 .25.089.465.264.643.17.187.383.271.636.255.26-.008.471-.1.639-.293z\" fill-opacity=\".5\"></path><path d=\"M13.4 19.65c-.693 0-1.374-.058-1.895-.192-1.403-.36-2.52-1.01-3.413-1.986-.929-1.017-.988-1.996-1.05-3.033-.008-.133-.016-.267-.026-.405-.083-1.147-.626-2.941-.631-2.958l-.043-.141.086-.119A6.966 6.966 0 019.44 8.441c1.128-.47 2.47-.716 4.105-.752 2.721-.159 5.688.973 7.056 2.692l.086.109-.62 2.89c-.006.155-.052.968-.276 2.63-.263 1.947-2.668 3.061-3.903 3.377-.628.162-1.57.262-2.488.262zm-6.41-8.603c.134.46.538 1.912.613 2.944.01.139.018.277.026.412.06 1.01.109 1.809.896 2.672.815.89 1.837 1.484 3.125 1.814 1.092.28 3.061.194 4.091-.071.887-.228 3.24-1.19 3.468-2.889.24-1.786.272-2.593.273-2.6v-.026l.572-2.664c-.9-1.728-1.433-2.082-2.578-2.514-1.206-.455-2.677.075-3.903.148h-.01c-3.126.068-5.418-.935-6.574 2.773h.001z\"></path><path d=\"M19.545 10.862c.223.573.317.86.526 1.386 0 0 .552-.887.727-1.522.175-.641.068-1.458-.07-2.221-.344-1.282-.612-1.381-1.647-2.14a8.668 8.668 0 00-1.565-.84 12.303 12.303 0 00-3.83-.8 12.175 12.175 0 00-3.842.57 8.258 8.258 0 00-1.602.745c-1.075.695-1.823 1.674-2.24 2.932-.112.473-.29.927-.245 1.365.2 2.01 1.512 2.893 1.422 2.409-.117-.625-.042-.994.119-1.592.304-1.13 1.025-1.965 2.163-2.497h.004c.221-.062 1.344-.7 2.834.062.396.17 1.088.629 1.434.618.347-.01.846-.345 1.21-.572.683-.428 1.33-.574 2.184-.303 1.243.39 2.005 1.274 2.418 2.401z\"></path><path d=\"M1.217 9.86l.934.274 1.071-.055.77-.522.825-.742.604-.825.77-.797.741-.467 1.016-.22-.687 1.209-.577.576-1.209 1.676-.549.825-.632.44-.907.604s-.797.165-.879.192c-.081.028-.741.138-.741.138l-.577-.028-.44-.137.412-.825.056-.604v-.714l-.001.002z\" fill-opacity=\".5\"></path><path d=\"M3.607 5.108l-.083.63-.22.441-.274.412-.688.412.825.412.907.357.934.193.412.028.99-.688 1.043-.934-.357-.11-1.29-.137-.963-.358-.687-.356-.55-.302z\" fill-opacity=\".5\"></path><path d=\"M1.521 12.399c-.29 0-.596-.018-.917-.051L0 12.278l.298-.19.159-.173c.022-.033.085-.144.19-.377v-.002c.17-.365.228-.975.177-1.813l-.036-.564.435.36c.454.376 1.024.466 1.74.272.64-.182 1.337-.78 2.068-1.774.673-.968 1.64-1.624 2.88-1.952l.116-.031.783.61-.704-.05a2.182 2.182 0 00-.191.206l-.014.017-.018.016c-.404.718-.982 1.426-1.56 2.201l-.008.014c-.089.156-.18.317-.279.477v.009l-.032.051c-.592.962-1.243 1.683-1.935 2.145-.635.445-1.49.67-2.548.67v-.001zm-.5-.505c1.194.077 2.124-.112 2.77-.567l.005-.003c.626-.417 1.223-1.078 1.773-1.964a.244.244 0 01.041-.074c.098-.159.19-.321.28-.48v-.001c.392-.75.842-1.417 1.343-1.988-.748.33-1.341.82-1.8 1.481l-.004.006c-.808 1.101-1.572 1.742-2.333 1.958-.673.182-1.263.15-1.764-.095.01.69-.068 1.207-.237 1.573-.026.058-.05.108-.072.153h-.002z\"></path><path d=\"M1.577 12.399c-.29 0-.596-.018-.917-.051l.05-.486c1.371.145 2.425-.035 3.136-.535l.006-.003c.626-.417 1.222-1.078 1.772-1.963a.277.277 0 01.079-.116l.32.37a.22.22 0 00.072-.141l-.005.058-.03.052c-.592.962-1.243 1.683-1.935 2.145-.636.445-1.49.67-2.548.67zM5.751 7.717a9.381 9.381 0 01-.311.016c-.823.029-1.7-.2-2.615-.682.792-.512 1.013-1.096.982-1.621.189.15.386.281.591.393 1.345.758 2.766.878 5.195.198l-.165-.46c-2.308.637-3.558.532-4.793-.165a3.803 3.803 0 01-.967-.759l-.033-.036-.5-.542.094.697c.014.058.3 1.417-1.01 2.08l-.398.201.383.228c1.073.638 2.114.96 3.094.96l.453-.507v-.001zM11.93 15.21a.405.405 0 01-.366-.253c-.326-.745-.582-1.055-.969-1.525-.39-.474-1.223-1.277-1.36-1.393-.184-.156-.236-.368-.126-.515.055-.072.219-.219.556.005.683.452 2.198 1.812 2.608 2.904.15.397 0 .667-.201.749a.367.367 0 01-.143.028h.001zM14.877 15.23a.37.37 0 01-.146-.03c-.201-.085-.346-.357-.192-.752.424-1.086 1.957-2.427 2.645-2.87.34-.22.502-.072.556.002.109.147.054.358-.131.512-.139.115-.982.905-1.379 1.376-.392.465-.651.772-.988 1.513a.404.404 0 01-.364.25v-.002z\"></path><path d=\"M16.382 3.316c.01-.566-.265-1.054-.827-1.462-.57-.4-1.252-.602-2.045-.608-.792-.006-1.471.189-2.031.587-.563.401-.85.884-.857 1.445.002.176.017.336.04.486 2.1-.676 3.981-.62 5.64.167.045-.21.072-.414.08-.616v.001z\" fill-opacity=\".5\"></path><path d=\"M7.6 14.716l-.01-.024a1.824 1.824 0 01-.072-.192l-.059-.189-.388.013-.03.326c.002.013.009.044.016.1v.011c.003.02.004.036.008.052a.555.555 0 01-.164.431c-.112.12-.258.172-.45.164-.24-.01-.32-.105-.358-.176-.105-.19-.112-.291-.107-.336.015-.123.04-.254.077-.385.055-.206.013-.444-.126-.708l-.143-.272a1.787 1.787 0 01-.14-.384.974.974 0 01.022-.458.641.641 0 01.264-.374.695.695 0 01.496-.1l.015.002h.015c.192 0 .349.02.469.051a2.208 2.208 0 01-.027-.58 1.5 1.5 0 00-.38-.107H6.52l-.095-.008a1.369 1.369 0 00-.826.189c-.272.16-.456.394-.544.7a1.691 1.691 0 00-.03.815c.008.041.017.09.033.136.043.135.113.285.21.446.148.243.193.323.205.35l.005.009c.018.033.022.084.01.15l-.005.023a7.4 7.4 0 01-.034.172c-.115.298-.127.574-.036.815a.964.964 0 00.486.558c.134.066.288.108.46.125.094.01.192.01.294.005a.957.957 0 00.784-.454 1.13 1.13 0 00.17-.87l-.004-.026H7.6zM21.925 12.059a1.165 1.165 0 00-.556-.697h-.001a1.325 1.325 0 00-.797-.175l-.031.003-.093.011h-.008a1.553 1.553 0 00-.528.197 1.959 1.959 0 01-.016.563l.1-.04c.128-.053.302-.095.532-.13l.013-.002a.567.567 0 01.474.103c.155.113.26.254.32.428.05.164.057.305.022.43a2.77 2.77 0 01-.144.41 9.169 9.169 0 01-.191.383.908.908 0 00-.102.57c.024.176.05.322.078.446a.608.608 0 01-.036.329l-.003.006c-.037.117-.235.18-.35.208-.263.063-.381-.033-.451-.12a.78.78 0 01-.173-.51l.004-.053a.806.806 0 01.014-.093l-.008-.337-.431.01-.046.185a1.285 1.285 0 01-.064.188l-.011.027-.005.029c-.05.307.013.598.187.868l.004.006c.19.274.463.426.787.437.087.005.17.002.25-.004.192-.018.363-.069.509-.15a.992.992 0 00.459-.567c.085-.252.068-.527-.05-.816l-.03-.171-.002-.013a.306.306 0 01.015-.18c.045-.108.106-.233.181-.375.098-.173.162-.32.196-.444a.665.665 0 00.033-.152 1.75 1.75 0 00-.053-.806l.002-.002zM16.59 3.853c.033-.185.053-.359.06-.533.012-.648-.301-1.209-.93-1.667-.609-.427-1.344-.646-2.184-.653-.843-.008-1.575.207-2.176.633-.628.45-.951 1.002-.96 1.643v.006c.002.128.01.256.026.39a.38.38 0 00-.095.23v.01c0 .216.032.433.097.643l.001.006c.09.265.245.518.46.75l.063.068.567.063c.485.282 1.132.433 1.928.447h.103c.587 0 1.1-.072 1.527-.213l.011-.004c.16-.063.316-.138.465-.224.452.043.791-.18.965-.633l.043-.046-.002-.065c.067-.205.184-.608.03-.851h.001zM11.643 2.03c.514-.365 1.149-.547 1.888-.542.74.006 1.38.196 1.903.562.497.361.735.774.727 1.255-.004.089-.01.18-.023.274a6.882 6.882 0 00-2.685-.527c-.816 0-1.67.13-2.558.39a4.038 4.038 0 01-.006-.165c.006-.482.253-.89.754-1.247zm4.513 2.293l-.165.357s-.215.311-.45.272l-.092-.015-.078.049a2.724 2.724 0 01-.454.226c-.397.13-.89.192-1.462.184-.708-.014-1.276-.14-1.688-.38l-.037-.021-.048-.03-.491-.054c-.094-.11-.226-.34-.226-.34l-.135-.392-.008-.204c1.988-.626 3.79-.574 5.355.155.002.029-.02.193-.02.193zm.147.364v-.004l.003.004h-.003z\"></path>",
  "llamaindex": "<path d=\"M15.855 17.122c-2.092.924-4.358.545-5.23.24 0 .21-.01.857-.048 1.78-.038.924-.332 1.507-.475 1.684.016.577.029 1.837-.047 2.26a1.93 1.93 0 01-.476.914H8.295c.114-.577.555-.946.761-1.058.114-1.193-.11-2.229-.238-2.597-.126.449-.437 1.49-.665 2.068a6.418 6.418 0 01-.713 1.299h-.951c-.048-.578.27-.77.475-.77.095-.177.323-.731.476-1.54.152-.807-.064-2.324-.19-2.981v-2.068c-1.522-.818-2.092-1.636-2.473-2.55-.304-.73-.222-1.843-.142-2.308-.096-.176-.373-.625-.476-1.25-.142-.866-.063-1.491 0-1.828-.095-.096-.285-.587-.285-1.78 0-1.192.349-1.811.523-1.972v-.529c-.666-.048-1.331-.336-1.712-.721-.38-.385-.095-.962.143-1.154.238-.193.475-.049.808-.145.333-.096.618-.192.76-.48C4.512 1.403 4.287.448 4.16 0c.57.077.935.577 1.046.818V0c.713.337 1.997 1.154 2.425 2.934.342 1.424.586 4.409.665 5.723 1.823.016 4.137-.26 6.229.193 1.901.412 2.757 1.25 3.755 1.25.999 0 1.57-.577 2.282-.096.714.481 1.094 1.828.999 2.838-.076.808-.697 1.074-.998 1.106-.38 1.27 0 2.485.237 2.934v1.827c.111.16.333.655.333 1.347 0 .693-.222 1.154-.333 1.299.19 1.077-.08 2.18-.238 2.597h-1.283c.152-.385.412-.481.523-.481.228-1.193.063-2.293-.048-2.693-.722-.424-1.188-1.17-1.331-1.491.016.272-.029 1.029-.333 1.875-.304.847-.76 1.347-.95 1.491v1.01h-1.284c0-.615.348-.737.523-.721.222-.4.76-1.01.76-2.212 0-1.015-.713-1.492-1.236-2.405-.248-.434-.127-.978-.047-1.203z\"></path>",
  "sensenova": "<path d=\"M23 8.333h-7.333v7.334H23V8.333z\"></path><path d=\"M1 1v14.667h7.333V8.333h7.334V1H1z\" fill-opacity=\".33\"></path><path d=\"M14.038 4.333h.17l1.459 1.456v.17l-1.63-1.626zM13.224 4.333h.17l2.273 2.268v.17l-2.443-2.438zM12.41 4.333h.17l3.087 3.08v.17l-3.257-3.25zM11.596 4.333h.17l3.9 3.892v.108h-.06l-4.01-4zM10.782 4.333h.17l4.01 4h-.17l-4.01-4zM9.968 4.333h.17l4.009 4h-.17l-4.01-4zM9.154 4.333h.17l4.009 4h-.17l-4.01-4zM8.34 4.333h.17l4.01 4h-.17l-4.01-4zM7.521 4.333h.17l4.01 4h-.17l-4.01-4zM6.707 4.333h.17l4.01 4h-.17l-4.01-4zM5.892 4.333h.17l4.009 4h-.17l-4.01-4zM5.077 4.333h.17l4.01 4h-.17l-4.01-4zM4.333 4.403v-.07h.1l4.01 4h-.11v.06l-4-3.99zM4.333 5.215v-.17l4 3.991v.17l-4-3.99zM4.333 6.027v-.17l4 3.991v.17l-4-3.99zM4.333 6.84v-.17l4 3.99v.17l-4-3.99zM4.333 7.652v-.17l4 3.99v.17l-4-3.99zM4.333 8.464v-.17l4 3.99v.17l-4-3.99zM4.333 9.276v-.17l4 3.991v.17l-4-3.991zM4.333 10.088v-.17l4 3.991v.17l-4-3.991zM4.333 10.9v-.17l4 3.991v.17l-4-3.991zM4.333 11.712v-.17l4 3.991v.134h-.036l-3.964-3.955zM4.333 12.526v-.17l3.318 3.31h-.17l-3.148-3.14zM4.333 13.34v-.169l2.502 2.496h-.17L4.333 13.34zM4.333 14.152v-.169l1.688 1.684h-.17l-1.518-1.514zM4.333 14.965v-.17l.874.872h-.17l-.704-.702zM15.667 5.146l-.815-.813h.17l.645.644v.169z\"></path><path d=\"M23 15.667h-7.333V23H23v-7.333z\" fill-opacity=\".33\"></path><path d=\"M15.667 15.667H8.333V23h7.334v-7.333z\"></path>",
  "openai": "<path d=\"M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z\"></path>",
  "meituan-longcat": "<path clip-rule=\"evenodd\" d=\"M.507 19.883a.507.507 0 01-.489-.642L4.29 3.745a1.013 1.013 0 011.533-.578l5.622 3.687a1.013 1.013 0 001.11 0L18.2 3.165a1.013 1.013 0 011.532.58l4.25 15.497a.506.506 0 01-.49.64H18.07a6.297 6.297 0 001.53-4.115v-.177a6.09 6.09 0 00-1.513-4.017l-.697-3.495a.438.438 0 00-.694-.266L14.07 9.781a.748.748 0 01-.654.121 5.156 5.156 0 00-2.833 0 .746.746 0 01-.653-.121L7.302 7.81a.435.435 0 00-.688.269l-.675 3.652a5.36 5.36 0 00-1.539 3.76v.333c0 1.474.527 2.9 1.488 4.02l.032.038H.507z\"></path><path d=\"M9.213 16.843h1.52v-3.546h-1.29l-.23 3.546zm5.573 0h-1.52v-3.546h1.29l.23 3.546z\"></path>",
  "black-forest-labs": "<path d=\"M17.113 10.248H14.56l-2.553-3.616-7.963 11.27h2.558l5.405-7.654h2.552l-5.404 7.653h2.565l5.392-7.653L24 20 19.97 20v-2.091l-2.857-4.044-2.842 4.037V20H0L12.008 3l5.105 7.249z\"></path>",
  "dphn": "<path d=\"M18.267 19.283a.068.068 0 01.021.013.064.064 0 01.015.02.056.056 0 01.005.024l-.001.21a.023.023 0 01-.007.016.024.024 0 01-.017.008h-.265l-.01-.003a.023.023 0 01-.007-.005.027.027 0 01-.007-.018v-.21a.06.06 0 01.02-.042.07.07 0 01.047-.018h.18c.009 0 .018.002.026.005zM7.755 4a.05.05 0 01.05.05v.222c0 .006.002.013.007.017.004.004.01.006.016.006h.257a.014.014 0 00.01-.004.016.016 0 00.005-.01v-.274a.01.01 0 01.002-.003l.002-.002A.012.012 0 018.108 4h.293l.004.004a.016.016 0 01.004.01v.237c0 .011.005.023.013.031s.02.013.031.013h.196a.056.056 0 00.04-.016.056.056 0 00.016-.039V4.01c0-.002 0-.005.002-.006C8.709 4 8.711 4 8.713 4h.276c.003 0 .005 0 .007.002A.01.01 0 019 4.01v.243a.043.043 0 00.042.043h.227a.044.044 0 00.03-.013.043.043 0 00.012-.03v-.224A.03.03 0 019.34 4h.215c.013 0 .025.006.035.015.01.01.014.022.014.036v.221c0 .006.003.013.007.017.004.004.01.006.016.006h.257a.015.015 0 00.01-.004.015.015 0 00.004-.01V4.01l.003-.006L9.907 4h.29c.003 0 .006.002.008.004a.014.014 0 01.004.009v.238c0 .012.005.023.013.031a.043.043 0 00.03.013h.197a.055.055 0 00.055-.055V4.01a.01.01 0 01.003-.006.009.009 0 01.006-.002h.276c.002 0 .005 0 .007.002a.01.01 0 01.003.007v.244c0 .01.004.021.011.03a.04.04 0 00.029.01h2.917c.014 0 .028.007.038.017.01.01.015.023.015.037v.545c0 .002.001.004.003.005a.009.009 0 00.005.002h.273c.003 0 .006 0 .009-.003.002-.002.003-.005.003-.008v-.256a.045.045 0 01.044-.044h.21c.011 0 .021.004.029.012a.04.04 0 01.011.028v.231c0 .011.005.022.013.03a.04.04 0 00.028.011h.216a.055.055 0 00.038-.015.057.057 0 00.017-.04v-.228c0-.004 0-.008.002-.012a.03.03 0 01.016-.016.032.032 0 01.011-.002h.216a.05.05 0 01.05.05v.221a.042.042 0 00.012.03.044.044 0 00.013.008.045.045 0 00.017.004h.214a.038.038 0 00.037-.038v-.228c0-.013.005-.025.014-.033a.048.048 0 01.033-.014h.206a.06.06 0 01.06.06v.224a.03.03 0 00.008.02.03.03 0 00.02.01h.216a.05.05 0 00.036-.014.05.05 0 00.013-.035v-.221c0-.012.005-.022.013-.03a.043.043 0 01.03-.013h.21c.011 0 .022.004.03.012a.041.041 0 01.011.029v.233c0 .01.005.02.012.027a.038.038 0 00.026.011h.22a.053.053 0 00.053-.052v-.22c0-.004 0-.01.003-.015a.044.044 0 01.023-.022.042.042 0 01.016-.003h.201a.052.052 0 01.052.053v.218c0 .011.005.021.012.029a.04.04 0 00.029.011h1.136a.02.02 0 01.012.006.017.017 0 01.005.012v.236a.04.04 0 00.04.04h.22c.014 0 .027.006.037.015.01.01.015.023.015.036v.484c0 .019-.008.037-.022.05a.072.072 0 01-.05.022h-.223a.02.02 0 00-.007 0 .016.016 0 00-.005.004.02.02 0 00-.004.006.015.015 0 000 .005v.227a.053.053 0 01-.054.053h-.194a.049.049 0 01-.034-.015.05.05 0 01-.015-.034v-.232a.015.015 0 00-.004-.01.015.015 0 00-.01-.004h-.271c-.002 0-.003 0-.005.002l-.002.006v.547a.032.032 0 01-.01.023.032.032 0 01-.022.01h-.532a.042.042 0 00-.03.011.044.044 0 00-.01.014.045.045 0 00-.002.017v.231a.04.04 0 01-.003.015.039.039 0 01-.008.012.039.039 0 01-.013.008.039.039 0 01-.014.003h-.55a.018.018 0 00-.012.005.02.02 0 00-.006.013v.553c0 .004.003.009.006.012a.018.018 0 00.013.005h.238c.007 0 .014.002.02.005a.057.057 0 01.02.012.058.058 0 01.015.039V7.6l-.292-.001a.022.022 0 00-.015.005.02.02 0 00-.006.014v.23a.047.047 0 00.047.046h.218a.046.046 0 00.032-.013.046.046 0 00.013-.032l.003-.25h.259c.004 0 .008 0 .012.002a.037.037 0 01.012.007.033.033 0 01.008.011c.002.004.002.01.002.014v.218c0 .01.005.021.013.029a.042.042 0 00.029.013h.22c.009 0 .017.003.023.01.006.005.01.013.01.022v.262l-.256-.001c-.01 0-.02.003-.026.01a.038.038 0 00-.012.027v.233c0 .011.005.022.012.03a.043.043 0 00.03.013h.21a.043.043 0 00.043-.043l-.001-.269h.278l.013.001a.034.034 0 01.01.008.036.036 0 01.008.011.035.035 0 01.003.013v.25c0 .007.003.015.008.02a.029.029 0 00.02.008h.227c.01 0 .02.004.027.012.008.007.011.017.011.027v.238c0 .005.003.01.006.013a.017.017 0 00.012.005h.261c.005 0 .008.002.011.005a.015.015 0 01.005.01v.262l.001.006c0 .002.002.004.004.006l.006.003.006.002h.243c.014 0 .027.005.037.015.01.01.015.023.016.037v.186a.074.074 0 01-.074.073h-.217a.023.023 0 00-.016.006.023.023 0 00-.007.016l.001.237c0 .01.003.019.01.026.006.006.015.01.024.01h.53c.011 0 .022.003.03.011a.042.042 0 01.012.03v.526c0 .01.003.02.01.027a.04.04 0 00.028.012h.532c.009 0 .018.003.024.01.007.006.011.015.011.024v.539c0 .004.001.007.004.01a.014.014 0 00.01.004h.237c.011 0 .022.005.03.012.008.009.013.02.013.032l.001.268h-.27l-.01.001a.026.026 0 00-.01.005.027.027 0 00-.008.018v.212a.058.058 0 00.059.059h.164c.02 0 .039-.008.053-.021a.076.076 0 00.021-.053l.001-.22h.274c.005 0 .01.002.013.005a.018.018 0 01.005.013v.883h-.273a.022.022 0 00-.014.006.02.02 0 00-.006.014v.26c0 .004 0 .007.003.009a.011.011 0 00.008.003h.273c.003 0 .005 0 .007-.002a.01.01 0 00.003-.007V12.1h.285c.007 0 .015.002.02.007a.028.028 0 01.007.02v.249c0 .004.002.008.004.01a.016.016 0 00.011.006h.237a.042.042 0 01.03.011.043.043 0 01.011.03v.84c0 .005.003.01.006.013a.018.018 0 00.012.005h.257c.005 0 .01.002.014.006.005.004.007.01.007.015v.256c0 .005-.002.009-.006.012a.018.018 0 01-.011.006h-.251a.028.028 0 00-.02.008.028.028 0 00-.008.02v.235a.034.034 0 00.033.033h.506c.008 0 .018.002.026.006a.069.069 0 01.022.014.07.07 0 01.02.049v.503a.03.03 0 01-.009.022.03.03 0 01-.021.008h-.246c-.01 0-.02.004-.026.011a.036.036 0 00-.01.025v.225c0 .007.001.014.004.02a.047.047 0 00.014.016.044.044 0 00.04.008.362.362 0 01.234.01c.006.003.01.007.013.011a.03.03 0 01.005.017v.208a.056.056 0 00.056.056h.192c.013 0 .025.005.034.014.009.01.014.022.014.035v.196a.05.05 0 01-.014.034.05.05 0 01-.035.015h-.235a.013.013 0 00-.013.012v.255a.03.03 0 00.009.02.028.028 0 00.02.01h.197c.018 0 .037.007.05.02.013.013.02.031.02.05v.222c0 .003.002.008.005.01a.016.016 0 00.01.004h.265c.004 0 .008.001.01.004.004.003.005.007.005.01v.267c0 .002 0 .003.002.005 0 .002.001.005.003.006a.021.021 0 00.005.004l.006.001h.26c.01 0 .019.003.026.01.006.006.01.016.01.025v.249l.004.005a.016.016 0 00.01.004h.208c.019 0 .037.008.05.022.014.013.021.031.021.05v.194a.027.027 0 01-.017.025.456.456 0 01-.258.008.024.024 0 01-.014-.008.025.025 0 01-.005-.015v-.245a.031.031 0 00-.008-.021.031.031 0 00-.022-.01h-.238a.044.044 0 00-.03.013.045.045 0 00-.013.031v.234c0 .005.002.01.005.014a.021.021 0 00.011.007c.09.02.166.02.228-.001a.052.052 0 01.024-.002.05.05 0 01.044.05v.26l-.302-.001a.012.012 0 00-.007.002.012.012 0 00-.003.008v.277a.01.01 0 00.003.006c.001.002.003.002.006.003h.253a.046.046 0 00.033-.014.046.046 0 00.014-.032l.002-.248.276-.002a.02.02 0 00.013-.005.019.019 0 00.005-.014v-.25a.04.04 0 01.005-.018.04.04 0 01.012-.014.04.04 0 01.016-.008.04.04 0 01.019.002l.039.013.014.002h.694a.038.038 0 00.02-.006c.03-.02.055-.01.076.029a.053.053 0 01.006.024l-.001.247-.287-.005a.01.01 0 00-.006.003.009.009 0 00-.002.005v.282a.01.01 0 00.003.006c.001.002.003.003.006.003h.247c.005 0 .01 0 .015-.003a.045.045 0 00.023-.023.042.042 0 00.003-.015l-.002-.253h.276a.02.02 0 01.014.006.02.02 0 01.005.013v.861c0 .005.001.01.004.014a.02.02 0 00.014.005h.258c.01 0 .018.004.024.01.007.007.011.016.011.025v.243l.001.006c0 .002.002.004.003.005a.016.016 0 00.005.004h.212a.074.074 0 01.073.074v.777a.052.052 0 01-.015.037.053.053 0 01-.036.014h-.204a.043.043 0 01-.03-.012.042.042 0 01-.012-.03v-.225a.028.028 0 00-.008-.02.03.03 0 00-.02-.009h-.262a.02.02 0 01-.014-.005.019.019 0 01-.005-.012l.002-.294.3-.003a.01.01 0 00.007-.003c.002-.002.002-.004.002-.007v-.27c0-.003 0-.006-.002-.007a.01.01 0 00-.007-.003h-.273a.03.03 0 00-.01.002.029.029 0 00-.01.006.029.029 0 00-.005.008.028.028 0 00-.003.011v.266l-.271-.001a.026.026 0 00-.018.007.025.025 0 00-.006.017v.25a.04.04 0 01-.04.04h-.224a.032.032 0 01-.031-.03v-.242a.04.04 0 00-.04-.04h-.254l-.006-.002-.006-.003-.003-.005a.02.02 0 010-.007v-.249a.03.03 0 00-.031-.03h-.223a.044.044 0 00-.042.043v.209a.044.044 0 01-.012.031.044.044 0 01-.032.013h-.233c-.005 0-.01 0-.015-.003a.03.03 0 01-.01-.01.032.032 0 01-.005-.028.492.492 0 00.01-.207.053.053 0 00-.017-.033.053.053 0 00-.035-.014h-.226a.031.031 0 00-.021.009.031.031 0 00-.01.021v.257l-.001.006a.009.009 0 01-.006.002h-.277a.01.01 0 01-.007-.003.01.01 0 01-.003-.006v-.268a.017.017 0 00-.005-.012.017.017 0 00-.012-.005h-.258a.019.019 0 01-.012-.006.018.018 0 01-.006-.013v-.275l.275-.003c.005 0 .009-.003.012-.006a.017.017 0 00.006-.012l.002-.292h.283a.01.01 0 00.01-.01v-.274a.01.01 0 00-.003-.007.012.012 0 00-.008-.002h-.283v-.294l.285-.002c.002 0 .004 0 .006-.002a.01.01 0 00.003-.007v-.296l-.001-.003-.002-.002-.003-.002-.003.001a.42.42 0 01-.268-.004.025.025 0 01-.012-.009.026.026 0 01-.005-.014v-.193a.076.076 0 00-.022-.052.075.075 0 00-.052-.022h-.171a.05.05 0 00-.036.014.05.05 0 00-.013.035v.22a.027.027 0 01-.006.015.026.026 0 01-.013.01.491.491 0 01-.275.002.025.025 0 01-.013-.009.026.026 0 01-.005-.014v-.243a.03.03 0 00-.009-.021.032.032 0 00-.021-.009h-.222a.044.044 0 00-.03.013.044.044 0 00-.013.031v.219c0 .005.002.01.004.014a.027.027 0 00.011.01c.065.032.15.035.258.011h.007l.006.003c.002.001.003.004.004.006a.017.017 0 01.002.007l.001.293h-.286l-.004.003-.002.002a.01.01 0 000 .004v.273l.003.009a.013.013 0 00.01.003h.259a.022.022 0 00.02-.021v-.273l.292-.003a.022.022 0 00.021-.02v-.25c0-.006.002-.011.004-.015a.035.035 0 01.01-.012.035.035 0 01.013-.007h.016a.32.32 0 00.201-.003.038.038 0 01.035.005.038.038 0 01.012.014.038.038 0 01.004.017v.274l-.284-.002a.01.01 0 00-.007.002.011.011 0 00-.003.008v.277a.01.01 0 00.003.006.01.01 0 00.007.003h.284v.293h-.262a.033.033 0 00-.023.01.033.033 0 00-.01.023v.28l-.292-.001a.018.018 0 00-.013.006.019.019 0 00-.006.012v.256a.02.02 0 01-.006.014.021.021 0 01-.014.006h-.276l.002-.295.273-.002a.023.023 0 00.015-.006.022.022 0 00.006-.015v-.276a.012.012 0 00-.004-.008.012.012 0 00-.007-.004h-.272a.011.011 0 00-.008.003.011.011 0 00-.003.008v.3h-.284a.011.011 0 00-.008.003.01.01 0 00-.003.007v.276a.01.01 0 00.003.007.01.01 0 00.007.003l.283-.001.001.25a.046.046 0 01-.012.032.045.045 0 01-.033.013h-.216a.033.033 0 01-.034-.033v-.243a.02.02 0 00-.005-.013.02.02 0 00-.013-.006h-.273a.018.018 0 00-.018.019v.258a.017.017 0 01-.005.012.02.02 0 01-.013.006h-.256a.021.021 0 00-.015.006.02.02 0 00-.006.013v.26a.032.032 0 01-.003.012.033.033 0 01-.007.01.033.033 0 01-.01.007.033.033 0 01-.013.003h-.238a.03.03 0 01-.01-.002.03.03 0 01-.01-.006.027.027 0 01-.007-.02l.005-.284h.283a.01.01 0 00.007-.002.01.01 0 00.003-.007v-.275a.011.011 0 00-.003-.007.01.01 0 00-.006-.003h-.264a.021.021 0 00-.007.002c-.003 0-.005.002-.007.004l-.004.007a.021.021 0 00-.002.007v.274h-.294a.018.018 0 00-.019.018v.286l-.001.005a.01.01 0 01-.007.003h-.278a.011.011 0 01-.007-.003.012.012 0 01-.003-.007l.003-.302h.284a.01.01 0 00.007-.003.011.011 0 00.002-.007v-.274a.01.01 0 000-.004.01.01 0 00-.002-.003.012.012 0 00-.004-.002.011.011 0 00-.004-.001h-.283v-.294l.274-.002a.02.02 0 00.013-.006.019.019 0 00.005-.013v-.289h.279a.033.033 0 01.033.033v.278h-.291a.024.024 0 00-.008.002.019.019 0 00-.006.004c-.002.002-.003.004-.003.007a.02.02 0 00-.003.006v.265a.01.01 0 00.003.007.011.011 0 00.007.003h.292a.01.01 0 00.007-.003.012.012 0 00.003-.008v-.283l.228.003a.07.07 0 00.026-.005.067.067 0 00.022-.014.07.07 0 00.02-.049v-.171c0-.02-.008-.04-.023-.055a.076.076 0 00-.053-.023h-.201a.02.02 0 01-.014-.004.02.02 0 01-.005-.014v-.268l-.003-.004-.004-.002a.01.01 0 00-.004 0h-.29a.012.012 0 00-.008.002.012.012 0 00-.003.008v.285h-.273a.019.019 0 00-.013.006.019.019 0 00-.006.013l-.001.291-.285-.001a.01.01 0 00-.006.003.01.01 0 00-.003.007v.276a.01.01 0 00.003.007.01.01 0 00.006.003h.285v.293h-.277a.019.019 0 00-.012.006.018.018 0 00-.005.012v.256c0 .01-.004.02-.011.028a.04.04 0 01-.027.01h-.237a.04.04 0 01-.014-.003.038.038 0 01-.012-.008l-.009-.012a.039.039 0 01-.003-.015v-.239c0-.01.004-.018.01-.024a.035.035 0 01.025-.011h.264a.014.014 0 00.01-.004.014.014 0 00.004-.01v-.266a.013.013 0 00-.004-.01.012.012 0 00-.01-.003h-.29a.011.011 0 01-.006-.003.01.01 0 01-.003-.006v-.277c0-.003.002-.005.003-.006a.01.01 0 01.007-.003h.282c.006 0 .01-.002.015-.006a.02.02 0 00.006-.015v-.254c0-.01.004-.02.01-.026a.036.036 0 01.026-.01h.24c.005 0 .01-.002.013-.005a.018.018 0 00.005-.012v-.236a.042.042 0 01.042-.041h.232a.02.02 0 00.014-.005.02.02 0 00.005-.014v-.259c0-.002 0-.005.002-.007l.003-.006a.015.015 0 01.012-.003h.274a.023.023 0 00.015-.007.021.021 0 00.006-.015V16.9c0-.003.001-.007.003-.01a.024.024 0 01.008-.01.024.024 0 01.01-.003c.004 0 .009 0 .012.002.037.014.089.02.157.014a.055.055 0 00.018-.005c.034-.017.061-.011.08.017a.043.043 0 01.007.024l-.001.258-.284-.002a.01.01 0 00-.01.01v.278c0 .002.002.004.003.005a.007.007 0 00.005.003h.245a.043.043 0 00.03-.013.043.043 0 00.012-.03l-.001-.252.283-.001c.003 0 .006-.001.008-.003a.011.011 0 00.003-.008v-.29l-.001-.005a.009.009 0 00-.003-.003.01.01 0 00-.004-.002h-.005a.468.468 0 01-.262.002.026.026 0 01-.02-.024v-.229c0-.011.005-.021.013-.03a.042.042 0 01.029-.012h.23c.005 0 .01-.002.014-.006a.023.023 0 00.007-.015l.002-.273.255.002a.058.058 0 00.04-.017.058.058 0 00.014-.018.059.059 0 00.003-.023v-.205c0-.004 0-.008-.002-.012a.036.036 0 00-.007-.011.035.035 0 00-.011-.008.035.035 0 00-.013-.003h-.195c-.003 0-.006 0-.008-.002-.027-.014-.049-.013-.065.004a.03.03 0 00-.007.01.03.03 0 00-.002.01l-.002.273-.276-.002a.02.02 0 01-.013-.006.018.018 0 01-.006-.012v-.237a.027.027 0 00-.006-.017c-.027-.031-.056-.039-.085-.023a.027.027 0 01-.011.003h-.156a.035.035 0 01-.024-.01.035.035 0 01-.011-.025v-.258a.02.02 0 00-.02-.02h-.205a.025.025 0 00-.01.004c-.021.009-.04.01-.057.002a.031.031 0 01-.014-.011.033.033 0 01-.005-.018l.002-.271h.3a.01.01 0 00.006-.002.012.012 0 00.003-.008v-.273c0-.002 0-.005-.003-.007a.011.011 0 00-.008-.003h-.278a.021.021 0 00-.015.006.02.02 0 00-.005.014v.273l-.278-.001a.02.02 0 01-.014-.005.02.02 0 01-.005-.014v-.256a.018.018 0 00-.005-.012.019.019 0 00-.013-.005h-.235c-.006 0-.011-.001-.016-.003a.041.041 0 01-.024-.037v-.25a.023.023 0 00-.007-.016.022.022 0 00-.015-.007h-.206a.02.02 0 00-.008.002c-.022.01-.041.012-.057.004a.031.031 0 01-.013-.012.03.03 0 01-.005-.016v-.27l.29-.002c.006 0 .01-.003.015-.006a.021.021 0 00.006-.015v-.247a.025.025 0 00-.007-.018.025.025 0 00-.018-.007h-.267l-.007.002a.018.018 0 00-.01.01l-.002.007v.275l-.277-.002a.019.019 0 01-.013-.005.02.02 0 01-.006-.013v-.23a.045.045 0 00-.045-.045h-.218a.029.029 0 01-.021-.008.03.03 0 01-.009-.02v-.24a.03.03 0 01.021-.028.355.355 0 01.205-.004.055.055 0 00.025.003.053.053 0 00.023-.01.053.053 0 00.016-.019.053.053 0 00.006-.024v-.255h.285l.006-.006v-.278a.01.01 0 00-.003-.007.01.01 0 00-.007-.003l-.283.002.001-.296.273-.002c.004 0 .009-.002.012-.006a.019.019 0 00.006-.013l.001-.29.292-.003c.005 0 .01-.003.014-.007a.022.022 0 00.007-.015v-.257l-.001-.005a.016.016 0 00-.003-.005l-.004-.001a.014.014 0 00-.005-.001h-.29a.01.01 0 00-.006.002.01.01 0 00-.003.007v.285l-.274.002a.02.02 0 00-.013.005.019.019 0 00-.005.013v.291h-.291a.009.009 0 00-.005.005v.276c0 .003 0 .005.002.007a.012.012 0 00.008.003l.284.005.001.292h-.277a.018.018 0 00-.013.006.018.018 0 00-.005.012v.25a.053.053 0 01-.015.038.027.027 0 01-.012.006.03.03 0 01-.015.001c-.09-.025-.155-.028-.194-.006a.051.051 0 01-.026.005.052.052 0 01-.05-.05v-.245a.018.018 0 00-.004-.012.017.017 0 00-.012-.005h-.265a.014.014 0 01-.01-.004.014.014 0 01-.003-.01v-.262l-.002-.007-.003-.005a.02.02 0 00-.006-.004l-.007-.002h-.238a.04.04 0 01-.027-.01.04.04 0 01-.012-.03v-.254h.277c.005-.001.01-.003.013-.006a.019.019 0 00.005-.013v-.292h.284a.01.01 0 00.007-.002.01.01 0 00.003-.007v-.276a.01.01 0 00-.003-.006.01.01 0 00-.007-.003h-.263a.02.02 0 00-.014.005.022.022 0 00-.006.015v.274h-.277a.018.018 0 00-.017.018l-.001.293h-.873a.025.025 0 01-.018-.008.026.026 0 01-.008-.017v-.287h.261a.032.032 0 00.023-.008.034.034 0 00.01-.024v-.253l-.002-.003a.012.012 0 00-.002-.002l-.001-.002a.011.011 0 00-.004-.001h-.277a.01.01 0 00-.01.01l.002.284h-.293a.021.021 0 01-.013-.006.02.02 0 01-.006-.014v-.257a.017.017 0 00-.005-.012.018.018 0 00-.012-.005h-.228a.052.052 0 01-.036-.015.05.05 0 01-.011-.017.049.049 0 01-.004-.02l.002-.242.273-.002c.006 0 .011-.002.015-.006a.021.021 0 00.006-.015v-.28a.011.011 0 00-.003-.007.012.012 0 00-.008-.003h-.274a.011.011 0 00-.007.003c-.002.002-.004.005-.004.008l.002.302h-.274a.022.022 0 00-.02.021v.198a.077.077 0 01-.076.077h-.162a.08.08 0 01-.03-.006.078.078 0 01-.042-.042.079.079 0 01-.005-.03l.004-.218.279-.001c.004 0 .008 0 .013-.002a.033.033 0 00.01-.007.036.036 0 00.007-.01.034.034 0 00.002-.014v-.239a.04.04 0 00-.012-.028.04.04 0 00-.028-.012h-.228c-.006 0-.012 0-.017.003a.048.048 0 00-.015.01.046.046 0 00-.01.016.045.045 0 00-.002.017v.267l-.247-.002a.048.048 0 01-.034-.014.048.048 0 01-.014-.033v-.22a.041.041 0 00-.042-.042h-.236a.016.016 0 01-.01-.006.017.017 0 01-.005-.011v-.267c0-.003-.001-.006-.003-.008a.013.013 0 00-.01-.003h-.287c-.003 0-.006.001-.008.003s-.004.005-.004.008v.275c0 .002 0 .005-.002.006-.001.002-.004.002-.006.002h-.278c-.002 0-.005 0-.006-.002l-.002-.006v-.268a.02.02 0 00-.006-.013.02.02 0 00-.012-.005h-.238a.04.04 0 01-.028-.012.04.04 0 01-.01-.028V11.2l.276-.002a.018.018 0 00.012-.005c.004-.003.006-.007.006-.011v-.293h.284a.01.01 0 00.007-.002.011.011 0 00.003-.008v-.276a.012.012 0 00-.003-.007.01.01 0 00-.007-.003h-.284V10.3h.26a.036.036 0 00.036-.036l-.001-.277.3.001a.012.012 0 00.008-.003.01.01 0 00.003-.006v-.274a.01.01 0 00-.003-.007.01.01 0 00-.007-.003l-.301.001.001-.286-.004-.007a.01.01 0 00-.007-.003h-.281l-.002.002-.002.003v.247a.044.044 0 00.043.043l.252.001v.291h-.257c-.01 0-.02.005-.026.012a.038.038 0 00-.012.026v.275l-.284-.001h-.004a.01.01 0 00-.003.003l-.002.003a.01.01 0 000 .004v.276a.01.01 0 00.009.01l.284-.001v.295h-.276a.017.017 0 00-.012.006.017.017 0 00-.005.011v.294h-.294a.019.019 0 00-.012.005.02.02 0 00-.006.014v.224a.052.052 0 01-.015.037.053.053 0 01-.037.014h-.194a.049.049 0 01-.05-.048v-.208a.039.039 0 00-.039-.04h-.227a.028.028 0 01-.02-.007.027.027 0 01-.007-.018v-.284h.252a.044.044 0 00.03-.012.045.045 0 00.013-.031v-.21a.041.041 0 00-.042-.042h-.232a.02.02 0 00-.013.006.02.02 0 00-.006.013l-.001.276-.294-.001-.007-.002a.02.02 0 01-.006-.004.023.023 0 01-.004-.006.02.02 0 010-.007v-.23a.046.046 0 00-.046-.046h-.206a.047.047 0 00-.046.046v.235a.014.014 0 01-.003.01c-.003.003-.007.005-.01.005h-.27l-.006-.003-.003-.006v-.244a.042.042 0 00-.011-.03.044.044 0 00-.03-.012h-.234a.039.039 0 01-.026-.011.036.036 0 01-.008-.012.039.039 0 01-.003-.014l.002-.257h.241a.07.07 0 00.066-.042.073.073 0 00.004-.027v-.243l.284.001a.01.01 0 00.006-.003.01.01 0 00.003-.006v-.276a.01.01 0 00-.003-.007c-.001-.001-.003-.003-.005-.003h-.264a.021.021 0 00-.015.006.022.022 0 00-.006.015v.273h-.275a.037.037 0 00-.014.002.038.038 0 00-.012.008.036.036 0 00-.011.026v.276l-.274-.001h-.007a.026.026 0 00-.007.006.023.023 0 00-.006.014v.228a.049.049 0 01-.014.034.05.05 0 01-.035.015h-.195a.052.052 0 01-.02-.005.052.052 0 01-.017-.01.052.052 0 01-.011-.018.055.055 0 01-.004-.021l.002-.243h.275c.005 0 .01-.003.013-.006a.02.02 0 00.006-.013v-.27a.023.023 0 00-.007-.016.022.022 0 00-.015-.006h-.26a.014.014 0 00-.01.004.016.016 0 00-.003.011l.001.296-.286-.005a.02.02 0 01-.014-.006.02.02 0 01-.005-.014l-.004-.287.298.001a.012.012 0 00.008-.003.012.012 0 00.003-.007v-.273a.012.012 0 00-.003-.008.011.011 0 00-.008-.003h-.278a.022.022 0 00-.015.006.021.021 0 00-.006.015l.001.272h-.26c-.004 0-.009 0-.013.002a.038.038 0 00-.023.035v.217c-.005.041-.039.061-.103.06-.074 0-.123-.002-.146-.004-.005 0-.012 0-.017.002a.041.041 0 00-.016.008.042.042 0 00-.01.014.042.042 0 00-.003.017v.228a.03.03 0 00.03.03h.219c.012-.001.023.004.032.012.008.009.013.02.013.033v.203a.045.045 0 01-.044.045h-.23a.02.02 0 00-.015.005.02.02 0 00-.004.013l-.001.293-.301-.002a.01.01 0 00-.01.01v.277c0 .002 0 .005.002.006a.01.01 0 00.007.003h.236a.065.065 0 00.066-.064v-.23l.255-.002a.037.037 0 01.027.011.041.041 0 01.009.013.04.04 0 01.003.014v.216c0 .011.004.022.012.03a.043.043 0 00.03.012h.247c.001 0 .003 0 .004.002a.009.009 0 01.002.005v.278c0 .002-.001.005-.003.006a.01.01 0 01-.005.003h-.248a.039.039 0 00-.015.003.04.04 0 00-.02.02.043.043 0 00-.004.016v.273l-.284-.002-.007.004-.003.006v.277a.01.01 0 00.002.007.012.012 0 00.008.003h.284l-.003.277a.017.017 0 01-.017.017h-.262c-.001 0-.003 0-.005-.002a.013.013 0 01-.004-.002.014.014 0 01-.002-.004.014.014 0 01-.001-.005v-.263a.02.02 0 00-.005-.014.021.021 0 00-.015-.005h-.254a.04.04 0 01-.027-.012.042.042 0 01-.009-.013.04.04 0 01-.003-.014L9 12.098h.302a.01.01 0 00.007-.003l.002-.007V11.8a.014.014 0 00-.004-.01.014.014 0 00-.01-.004H9.02a.02.02 0 00-.02.02l-.001.292-.274-.002a.02.02 0 00-.02.02v.22c0 .015-.006.03-.017.04a.057.057 0 01-.04.017h-.18a.065.065 0 01-.042-.018.065.065 0 01-.014-.02.062.062 0 01-.004-.024l.002-.234.277-.001a.016.016 0 00.011-.005c.003-.003.006-.007.006-.012l.001-.293h.284a.01.01 0 00.007-.003.01.01 0 00.003-.007v-.274l-.001-.004a.015.015 0 00-.003-.004l-.003-.002a.01.01 0 00-.004 0l-.284.001.002-.296.273-.002c.004 0 .009-.001.012-.005a.019.019 0 00.005-.012l.002-.291.3-.003a.013.013 0 00.009-.004.013.013 0 00.004-.009v-.267l-.001-.004-.006-.006-.005-.001h-.276a.024.024 0 00-.016.007.026.026 0 00-.008.017l-.001.27-.273.002a.018.018 0 00-.013.005.018.018 0 00-.005.012l-.001.291h-.287a.009.009 0 00-.006.002l-.003.006v.274c0 .002.001.005.003.007a.01.01 0 00.007.003l.284.004.001.293-.276.001-.007.001a.018.018 0 00-.006.004l-.003.006-.002.007v.292l-.283-.001a.029.029 0 01-.02-.008.03.03 0 01-.008-.02v-.265a.018.018 0 00-.005-.012.017.017 0 00-.012-.005h-.266a.014.014 0 01-.008-.004.014.014 0 01-.004-.01v-.263a.018.018 0 00-.005-.012.019.019 0 00-.013-.005H7.55a.04.04 0 01-.028-.012.039.039 0 01-.011-.027v-.257l.277.001a.018.018 0 00.012-.006.018.018 0 00.006-.011v-.294h.284a.01.01 0 00.007-.003.01.01 0 00.003-.007v-.272a.013.013 0 00-.013-.013h-.26a.022.022 0 00-.014.007.02.02 0 00-.006.014v.274l-.277.002a.02.02 0 00-.007 0 .018.018 0 00-.01.01.019.019 0 000 .007l-.001.291-.286-.005a.02.02 0 01-.014-.005.02.02 0 01-.005-.014l-.005-.286.29-.001a.02.02 0 00.014-.006.02.02 0 00.006-.015v-.247a.025.025 0 00-.007-.017.024.024 0 00-.017-.007h-.266a.022.022 0 00-.015.006.02.02 0 00-.005.013v.274H6.92a.014.014 0 01-.01-.004.015.015 0 01-.005-.01v-.263a.018.018 0 00-.005-.012.019.019 0 00-.012-.005h-.258a.018.018 0 01-.013-.005.02.02 0 01-.006-.013v-.265c0-.003.002-.006.004-.008a.01.01 0 01.007-.003h.264a.02.02 0 00.013-.006.02.02 0 00.006-.014l.002-.292h.283a.01.01 0 00.007-.003.01.01 0 00.003-.006v-.275a.01.01 0 00-.003-.007.012.012 0 00-.008-.003l-.283.002V9.44a.041.041 0 00-.011-.029.041.041 0 00-.03-.012H6.62c-.002 0-.004 0-.006.002a.01.01 0 00-.003.006v.277c0 .002.002.005.004.006.002.002.004.004.007.004l.284.001.001.292H6.63a.02.02 0 01-.014-.007.021.021 0 01-.006-.013v-.262L6.603 9.7 6.6 9.694H6.317a.018.018 0 01-.018-.019v-.266a.01.01 0 01.004-.007.01.01 0 01.007-.003h.282a.02.02 0 00.013-.005.021.021 0 00.006-.015l.001-.291h.261a.032.032 0 00.023-.01.033.033 0 00.01-.022v-.253l-.002-.004-.002-.002a.01.01 0 00-.003-.002l-.003-.001H6.62a.01.01 0 00-.01.01l.002.284-.294-.001a.02.02 0 01-.013-.005.02.02 0 01-.005-.014V8.81a.015.015 0 00-.005-.011.017.017 0 00-.012-.005H6.05a.048.048 0 01-.032-.014.048.048 0 01-.013-.031l.002-.25.285-.001c.002 0 .004 0 .006-.002A.01.01 0 006.3 8.49v-.295l-.003-.005a.008.008 0 00-.005-.002h-.26a.023.023 0 00-.016.007.022.022 0 00-.007.016l-.003.289-.276.001a.02.02 0 00-.013.005.018.018 0 00-.005.013v.23a.047.047 0 01-.047.046h-.22c-.007 0-.013 0-.018-.003a.05.05 0 01-.016-.01.049.049 0 01-.01-.016.047.047 0 01-.004-.018L5.4 8.5l.287-.001a.024.024 0 00.017-.007.025.025 0 00.008-.016v-.289l.283.002a.01.01 0 00.007-.002.01.01 0 00.003-.007v-.277c0-.002 0-.005-.002-.007l-.007-.001h-.264a.019.019 0 00-.013.005.02.02 0 00-.006.014l-.001.274h-.283a.03.03 0 00-.02.008.028.028 0 00-.009.02V8.5l-.274-.002-.008.001-.006.005a.023.023 0 00-.007.015v.227a.048.048 0 01-.048.049H4.86a.052.052 0 01-.037-.016.054.054 0 01-.01-.017.052.052 0 01-.004-.02l.002-.243.275-.001a.018.018 0 00.018-.018V8.21a.022.022 0 00-.006-.015.022.022 0 00-.015-.007h-.26a.015.015 0 00-.013.015V8.5l-.286-.006a.02.02 0 01-.013-.006.02.02 0 01-.005-.013l-.004-.287h.303a.01.01 0 00.003-.002l.002-.003v-.277a.012.012 0 00-.002-.008.011.011 0 00-.008-.002H4.515a.022.022 0 00-.007.005.02.02 0 00-.004.007.02.02 0 00-.002.008v.272h-.258c-.01 0-.02.003-.026.01a.04.04 0 00-.012.028v.232c0 .006 0 .012-.003.017a.044.044 0 01-.01.013.043.043 0 01-.013.01.043.043 0 01-.017.003H3.95a.039.039 0 01-.027-.01.041.041 0 01-.012-.03v-.257a.015.015 0 00-.004-.01.015.015 0 00-.01-.005h-.29l-.004.002a.006.006 0 00-.002.004v.273a.034.034 0 01-.034.033h-.242l-.007.001a.022.022 0 00-.006.004.02.02 0 00-.004.006.022.022 0 00-.001.008v.227a.049.049 0 01-.015.034.049.049 0 01-.034.015h-.196a.054.054 0 01-.02-.004.056.056 0 01-.028-.03.053.053 0 01-.004-.019l.003-.243.275-.001c.005 0 .01-.002.013-.005a.018.018 0 00.005-.012v-.293h.285a.01.01 0 00.007-.003.011.011 0 00.003-.007v-.275a.01.01 0 00-.003-.007.012.012 0 00-.008-.002l-.284.002.002-.296.272-.002.007-.002a.02.02 0 00.006-.004.02.02 0 00.004-.006.02.02 0 000-.007l.004-.29.3-.003a.012.012 0 00.007-.004.012.012 0 00.004-.008V7.01a.016.016 0 00-.005-.011.015.015 0 00-.01-.004h-.271a.023.023 0 00-.016.006.023.023 0 00-.006.016l-.003.271-.275.003a.018.018 0 00-.013.005.018.018 0 00-.004.013l-.001.29H3.02a.01.01 0 00-.006.003.009.009 0 00-.002.005v.274c0 .002 0 .005.002.007a.012.012 0 00.007.003l.284.005v.292l-.276.001a.017.017 0 00-.011.005.019.019 0 00-.006.013v.292l-.294.001a.018.018 0 00-.013.005.018.018 0 00-.005.013v.23a.048.048 0 01-.014.033.05.05 0 01-.034.014h-.195a.055.055 0 01-.02-.004.055.055 0 01-.018-.012.054.054 0 01-.01-.017.052.052 0 01-.005-.02l.003-.243.273-.002c.005 0 .01-.002.014-.006a.021.021 0 00.006-.014v-.279a.011.011 0 00-.003-.008.011.011 0 00-.008-.002h-.273a.012.012 0 00-.008.002.01.01 0 00-.003.007l.002.302h-.277a.018.018 0 00-.013.006.02.02 0 00-.006.013v.233c0 .006 0 .011-.003.017a.043.043 0 01-.008.013.048.048 0 01-.015.01.043.043 0 01-.016.003h-.25a.018.018 0 00-.013.005.02.02 0 00-.006.014v.266c0 .002 0 .005-.002.007s-.005.002-.007.002h-.28a.01.01 0 01-.003-.002.01.01 0 01-.002-.003v-.271a.019.019 0 00-.005-.013.018.018 0 00-.013-.005h-.257a.02.02 0 00-.02.02v.229a.046.046 0 01-.012.032.048.048 0 01-.033.014h-.22a.046.046 0 01-.033-.013.047.047 0 01-.014-.032V8.81A.016.016 0 00.896 8.8a.02.02 0 00-.005-.004.016.016 0 00-.006-.001h-.28l.001-.296.274-.002a.023.023 0 00.016-.007.021.021 0 00.005-.014v-.252a.036.036 0 01.036-.037h.255a.02.02 0 00.015-.005.022.022 0 00.006-.015v-.253a.02.02 0 01.02-.02l.274.002v.292l-.277.001a.017.017 0 00-.011.005.018.018 0 00-.005.013l-.001.293H.92a.02.02 0 00-.014.007.02.02 0 00-.006.014v.264c0 .002 0 .004.002.006a.01.01 0 00.007.003h.293a.01.01 0 00.007-.003.01.01 0 00.003-.007V8.5l.275-.002c.005 0 .01-.002.013-.005a.017.017 0 00.005-.012l.002-.293h.287l.003-.003.002-.003v-.279a.01.01 0 00-.002-.007.01.01 0 00-.007-.002l-.284.002v-.277a.02.02 0 01.006-.014.021.021 0 01.014-.005h.25a.023.023 0 00.008-.002.023.023 0 00.007-.004.022.022 0 00.007-.015l.002-.29.29-.002a.02.02 0 00.015-.006.021.021 0 00.006-.014v-.258l-.007-.007a.022.022 0 00-.015-.007h-.268l-.008.001-.005.005a.018.018 0 00-.004.006l-.002.007-.002.274h-.285c-.003 0-.006 0-.007-.002a.01.01 0 01-.003-.006v-.277a.014.014 0 01.009-.007.016.016 0 01.005 0h.261a.02.02 0 00.02-.02v-.26c0-.004.002-.008.005-.01a.017.017 0 01.011-.006h.262a.033.033 0 00.033-.033v-.262a.017.017 0 01.017-.016h.262a.015.015 0 00.01-.005.015.015 0 00.005-.011v-.237a.041.041 0 01.041-.041h.24a.014.014 0 00.01-.004.016.016 0 00.004-.01v-.558c0-.009.003-.018.01-.024a.035.035 0 01.024-.01h.553c.005 0 .01-.002.013-.006a.017.017 0 00.005-.011v-.235c0-.01.005-.021.012-.029a.042.042 0 01.03-.013h.235a.018.018 0 00.012-.005.02.02 0 00.006-.012v-.27c0-.002 0-.003.002-.005a.007.007 0 01.004-.002h.291c.004 0 .008.002.01.004a.014.014 0 01.004.01v.26c0 .005.002.01.005.013a.02.02 0 00.014.006l.275.002v.283c0 .003 0 .006.002.007a.01.01 0 00.007.003h.275a.01.01 0 00.007-.003.01.01 0 00.003-.007v-.264a.02.02 0 00-.006-.014.021.021 0 00-.015-.006l-.273.001V4.92a.02.02 0 01.006-.014.02.02 0 01.014-.006h.245a.03.03 0 00.02-.008.03.03 0 00.009-.02v-.247a.035.035 0 01.035-.036h.256a.02.02 0 00.015-.006.021.021 0 00.006-.015v-.254a.02.02 0 01.02-.02h1.448a.02.02 0 00.014-.004.02.02 0 00.006-.014v-.27l.002-.002.003-.002L6.307 4h.296c.002 0 .004.001.005.003a.008.008 0 01.002.005v.245c0 .01.004.021.012.03.008.007.02.012.03.012h.199a.055.055 0 00.039-.016.055.055 0 00.015-.039V4.01c0-.002 0-.005.002-.006C6.91 4 6.911 4 6.913 4h.277c.003 0 .006 0 .007.002.002.002.002.004.002.007v.243a.044.044 0 00.043.043h.227a.042.042 0 00.029-.013.042.042 0 00.013-.03V4.03a.03.03 0 01.009-.021A.03.03 0 017.54 4h.215zM2.666 18.673c.02 0 .035.016.035.035l.002.242c0 .02-.016.035-.035.035l-.225.002a.035.035 0 01-.035-.035l-.002-.242c0-.02.016-.035.035-.035l.225-.002zm20.148-.287a.024.024 0 00-.006.015c-.003.081-.002.167 0 .258 0 .002.005.006.006.007l.006.005c.091.003.177.003.258 0a.024.024 0 00.016-.006.025.025 0 00.007-.017v-.208c0-.012-.008-.026-.022-.04-.014-.014-.027-.021-.04-.021h-.208a.025.025 0 00-.017.007zm-3.01-.605a.024.024 0 00-.007.017l-.002.289h-.274a.02.02 0 00-.014.007.02.02 0 00-.006.014v.26c0 .003 0 .006.003.008a.013.013 0 00.008.004h.273a.01.01 0 00.007-.003.01.01 0 00.003-.007v-.283h.268a.049.049 0 00.033-.013.047.047 0 00.01-.014.048.048 0 00.002-.018v-.224a.045.045 0 00-.012-.03.044.044 0 00-.032-.014h-.244a.024.024 0 00-.016.007zm1.797-.003a.02.02 0 00-.006.014l-.001.295h-.273a.021.021 0 00-.014.007.021.021 0 00-.007.014v.265l.004.003.004.003h.276a.011.011 0 00.007-.002l.003-.003v-.287h.252a.063.063 0 00.044-.018.062.062 0 00.017-.044v-.17a.083.083 0 00-.023-.058.081.081 0 00-.058-.024h-.213a.018.018 0 00-.012.005zm1.21 0a.02.02 0 00-.005.014v.294h-.292a.02.02 0 00-.02.02v.264a.01.01 0 00.01.01h.292a.01.01 0 00.007-.003.012.012 0 00.003-.008v-.283l.23.002a.066.066 0 00.024-.005.065.065 0 00.042-.06v-.18a.072.072 0 00-.02-.05.072.072 0 00-.052-.02h-.205a.02.02 0 00-.014.005zm-.314-.296c-.002.002-.002.005-.002.007v.284l-.24-.003a.057.057 0 00-.02.005.056.056 0 00-.02.012.056.056 0 00-.01.019.056.056 0 00-.006.02v.247c0 .003.002.007.004.009a.01.01 0 00.008.003h.27a.013.013 0 00.01-.004.013.013 0 00.003-.009l.001-.3h.291a.02.02 0 00.014-.006.021.021 0 00.006-.015v-.26a.011.011 0 00-.003-.009.01.01 0 00-.007-.002h-.292a.01.01 0 00-.007.002zm-2.383-.002a.012.012 0 00-.004.003.013.013 0 00-.003.004v.274l.001.005.003.005.004.002.005.001h.269c.001 0 .003 0 .005-.002a.014.014 0 00.004-.002.012.012 0 00.002-.004l.001-.005v-.274c-.001-.001-.003-.002-.003-.004a.016.016 0 00-.01-.003h-.274zm-.31-.893a.031.031 0 00-.008.021v.226a.055.055 0 00.055.054h.216c.01 0 .02.004.026.01.006.007.01.017.01.026v.262l-.297-.002h-.004l-.004.002-.002.004-.001.004v.277a.01.01 0 00.003.006.01.01 0 00.007.003h.28a.024.024 0 00.009-.002.019.019 0 00.006-.003.023.023 0 00.005-.007v-.008l-.002-.274.291-.001.005-.002c.002-.002.002-.004.002-.006v-.295c0-.001 0-.002-.002-.003l-.004-.002h-.002a.771.771 0 01-.267.005.026.026 0 01-.015-.008.024.024 0 01-.005-.015v-.21a.072.072 0 00-.02-.05.072.072 0 00-.05-.02h-.21a.031.031 0 00-.021.008zm2.41.599h-.005a.015.015 0 00-.005.003.015.015 0 00-.003.005l-.002.006.001.265.001.006.003.005.006.003.006.002.264-.002h.005a.015.015 0 00.005-.003l.004-.005.001-.006V17.2l-.002-.006-.003-.005c-.001 0-.003-.003-.005-.003l-.005-.001h-.265zm-19.532-.3c.01 0 .02.009.02.02v.26a.02.02 0 01-.02.02h-.255a.02.02 0 01-.02-.019v-.262c0-.01.008-.019.019-.02h.256zm.02-.59l-.002.274a.01.01 0 01-.01.01h-.274c-.006 0-.01-.005-.01-.01v-.274a.01.01 0 01.011-.01h.273c.006 0 .011.004.011.01zm18.308-.303c-.002.002-.003.006-.003.009l-.001.285h-.291l-.008.001-.006.005c-.002.002-.004.003-.005.006v.272l.001.006a.01.01 0 00.007.003h.293a.01.01 0 00.007-.003.01.01 0 00.003-.007l-.001-.283h.26a.035.035 0 00.035-.036v-.234a.028.028 0 00-.008-.02.027.027 0 00-.019-.007h-.255c-.004 0-.007.001-.01.003zm-.599-.003l-.005.001a.018.018 0 00-.004.003l-.003.004v.005l.003.271.001.005.003.004.004.003.005.001.27-.004h.005a.012.012 0 00.003-.004c.002 0 .003-.002.003-.004l.001-.005-.004-.271v-.005l-.004-.004-.003-.003a.013.013 0 00-.005 0l-.27.003zm-18.356-.31a.06.06 0 01.058.06v.194a.06.06 0 01-.061.06l-.194-.003a.06.06 0 01-.06-.06l.003-.194a.06.06 0 01.06-.058h.194zm.6 0c.026 0 .047.022.047.049v.215a.048.048 0 01-.049.048h-.2a.048.048 0 01-.048-.049l.001-.216c0-.026.022-.047.048-.047h.2zm.604 0c.026 0 .047.02.048.047v.217a.047.047 0 01-.047.047l-.201.001a.048.048 0 01-.048-.048v-.217c0-.025.02-.046.047-.046l.2-.001zm17.145-.291a.012.012 0 00-.003.008v.285l-.284-.002c-.003 0-.005.002-.007.004a.01.01 0 00-.003.006v.293c0 .002 0 .005.002.006.002.002.004.002.006.002h.251a.033.033 0 00.024-.009.034.034 0 00.01-.023l.001-.277.206-.003c.007 0 .013.002.018.005.026.014.047.012.063-.008a.04.04 0 00.007-.024v-.257a.011.011 0 00-.003-.007c-.001-.002-.004-.002-.006-.002h-.274a.012.012 0 00-.008.003zm-.29-.291a.021.021 0 00-.006.014v.274l-.303-.003a.01.01 0 00-.01.01V15.675l.004.004.003.002h.28a.022.022 0 00.016-.006.023.023 0 00.007-.016l.002-.273h.284a.01.01 0 00.007-.002.01.01 0 00.002-.007v-.275c0-.003 0-.005-.002-.007a.01.01 0 00-.006-.003h-.264a.02.02 0 00-.014.006zm-.904.29a.01.01 0 00-.003.006v.278a.01.01 0 00.003.007.01.01 0 00.006.002h.237a.05.05 0 00.035-.016.054.054 0 00.014-.036v-.191a.055.055 0 00-.014-.038.048.048 0 00-.035-.014h-.237c-.002 0-.005 0-.006.002zM1.478 15.09a.03.03 0 01.029.03l-.003.238a.03.03 0 01-.03.03l-.234-.003a.03.03 0 01-.03-.03l.004-.239a.03.03 0 01.03-.03l.234.004zm1.8 0a.03.03 0 01.029.03l-.003.24a.03.03 0 01-.03.028l-.235-.003a.03.03 0 01-.03-.03l.004-.239a.03.03 0 01.03-.03l.234.004zm-2.986.002c.012 0 .022.01.021.022v.25c0 .012-.01.023-.023.023l-.269-.002A.022.022 0 010 15.364l.001-.25c0-.013.01-.022.022-.022h.269zm1.785 0c.02 0 .036.016.036.036v.223c-.001.02-.017.036-.037.036l-.24-.002a.036.036 0 01-.036-.036l.002-.223c0-.02.016-.036.036-.036l.24.002zm1.8 0c.02 0 .036.016.036.036v.223c-.001.02-.018.036-.038.036l-.24-.002a.036.036 0 01-.035-.036v-.223c0-.02.018-.036.038-.036l.239.002zM.879 15.09c.012 0 .022.01.022.022l.001.251c0 .013-.01.023-.022.023H.63a.022.022 0 01-.023-.022v-.25c0-.013.01-.023.022-.023l.25-.001zm1.8-.001c.012 0 .022.01.022.022l.001.252c0 .013-.01.023-.022.023h-.251a.023.023 0 01-.023-.022v-.252c0-.012.01-.022.022-.022l.25-.001zm1.805 0c.009 0 .016.007.016.015l.001.267a.016.016 0 01-.016.016h-.264a.015.015 0 01-.016-.015v-.267c0-.008.006-.015.015-.015h.264zm14.13-.896l-.007.004a.02.02 0 00-.003.007.021.021 0 00-.002.008v.274l-.253-.004a.04.04 0 00-.016.003.045.045 0 00-.014.01.045.045 0 00-.01.013.045.045 0 00-.002.016v.227c0 .006.001.012.004.018.002.005.006.01.01.013.005.004.011.007.017.008h.017a.336.336 0 01.171-.002c.01.003.02.002.03-.002l.022-.01a.017.017 0 01.008-.002l.008.002a.017.017 0 01.005.006.016.016 0 01.002.008v.287c0 .004.002.008.005.01a.016.016 0 00.01.006h.265a.016.016 0 00.01-.005.015.015 0 00.005-.01v-.255a.043.043 0 00-.044-.043h-.229c-.003 0-.006 0-.009-.002a.025.025 0 01-.012-.012.024.024 0 010-.008v-.272l.284.001a.012.012 0 00.007-.003.012.012 0 00.002-.007V14.2a.01.01 0 00-.002-.007.012.012 0 00-.007-.003h-.264a.02.02 0 00-.008.002zm1.809.592a.036.036 0 00-.02.02.04.04 0 00-.003.014v.237c0 .004 0 .009.002.013a.04.04 0 00.008.013.039.039 0 00.013.008.036.036 0 00.014.003h.221c.005 0 .01-.001.014-.003a.035.035 0 00.02-.02.038.038 0 00.002-.014l.001-.237a.037.037 0 00-.003-.013.04.04 0 00-.007-.013.038.038 0 00-.027-.01h-.22a.039.039 0 00-.015.002zm-.95-.009l-.017.006a.032.032 0 01-.01.002l-.205-.005c-.004 0-.01 0-.014.002a.036.036 0 00-.017.019.033.033 0 00-.003.012v.253c0 .007.003.014.008.019a.028.028 0 00.02.008h.21a.057.057 0 00.056-.057v-.24a.02.02 0 00-.002-.01.02.02 0 00-.007-.007.021.021 0 00-.009-.004l-.01.002zm.335-.583a.017.017 0 00-.006.004.02.02 0 00-.004.007l-.002.007v.277l-.278-.002a.02.02 0 00-.007.001.016.016 0 00-.005.003.018.018 0 00-.004.006.015.015 0 00-.001.006v.264l.001.005a.017.017 0 00.015.01c.08-.003.164-.001.252.004.008 0 .017-.004.026-.014v.289c0 .008.004.017.01.023a.033.033 0 00.023.009h.254c.003 0 .007 0 .01-.002a.026.026 0 00.009-.005l.005-.009a.028.028 0 00.001-.01v-.214a.068.068 0 00-.065-.069l-.148-.005a.045.045 0 00-.02.004c-.027.013-.054.01-.08-.01l.002-.284h.257a.055.055 0 00.054-.054v-.193a.05.05 0 00-.05-.05h-.242a.022.022 0 00-.007.002zm-16.553.292a.051.051 0 01.052.052v.202a.054.054 0 01-.006.025.057.057 0 01-.041.028c-.008 0-.017 0-.025-.003-.042-.016-.113-.013-.213.008a.01.01 0 01-.003 0 .01.01 0 01-.004-.002l-.002-.003a.01.01 0 01-.001-.004v-.294a.01.01 0 01.003-.007.009.009 0 01.006-.002h.234zm-.562.003c.005 0 .009.004.01.01l-.004.28a.01.01 0 01-.01.008l-.275-.003c-.005 0-.009-.005-.009-.01l.003-.279c0-.005.005-.01.01-.01l.275.004zm-.619-.003c.021 0 .038.018.038.04v.217a.038.038 0 01-.038.038H1.84a.038.038 0 01-.038-.038v-.218c0-.02.017-.039.038-.039h.235zm17.143-.293a.018.018 0 00-.006.004l-.003.006-.002.006v.268c0 .002.002.004.004.005a.018.018 0 00.005.004.02.02 0 00.007.001l.26.001h.007a.017.017 0 00.006-.005.015.015 0 00.003-.005l.002-.006.001-.261a.02.02 0 00-.001-.007c0-.002-.003-.003-.004-.005a.022.022 0 00-.006-.004l-.006-.002h-.26a.02.02 0 00-.007 0zm1.191 0a.014.014 0 00-.004.003.014.014 0 00-.003.004.014.014 0 000 .005v.275l.003.003a.014.014 0 00.004.003l.005.001h.275a.016.016 0 00.003-.004.012.012 0 00.003-.003l.001-.005v-.275a.014.014 0 00-.004-.004.014.014 0 00-.003-.003.014.014 0 00-.005 0h-.275zm-17.724-.9a.032.032 0 01.01.007.032.032 0 01.006.01.03.03 0 01.002.011v.247c0 .003 0 .007-.002.01a.025.025 0 01-.005.007.026.026 0 01-.007.005.024.024 0 01-.01 0h-.237a.035.035 0 00-.024.01.036.036 0 00-.01.025v.228c0 .01.003.018.01.025.006.006.015.01.024.01h.238c.006 0 .011.003.015.008.004.004.007.01.007.015v.247a.033.033 0 01-.01.023.031.031 0 01-.021.008h-.23a.035.035 0 01-.034-.035v-.243a.023.023 0 00-.008-.015.023.023 0 00-.015-.007h-.25a.02.02 0 01-.02-.02v-.26c0-.005.002-.01.006-.014a.02.02 0 01.014-.006h.25a.022.022 0 00.009-.001.024.024 0 00.007-.005.021.021 0 00.007-.016v-.243c0-.009.004-.018.011-.024a.034.034 0 01.024-.01h.23c.005 0 .009.002.013.003zm15.312.299v.268c0 .007.002.015.005.02a.042.042 0 00.033.022c.007.001.015 0 .022-.003a.21.21 0 01.16-.008.07.07 0 00.032.004.07.07 0 00.052-.037.066.066 0 00.008-.03V13.6a.013.013 0 00-.004-.01.015.015 0 00-.01-.003H18l-.004.004zm.905-.298a.01.01 0 00-.003.002l-.002.004v.286h-.287l-.005.003a.007.007 0 00-.002.005v.3l.002.003c0 .002 0 .003.002.003l.002.001a.418.418 0 01.244-.007.039.039 0 00.017.002.034.034 0 00.025-.019.036.036 0 00.004-.015l-.002-.276.29-.001c.006 0 .011-.002.015-.006a.02.02 0 00.006-.014v-.261a.01.01 0 00-.003-.007c-.002-.002-.005-.004-.008-.004h-.29a.01.01 0 00-.005.001zm.309.295c-.002.001-.003.004-.003.006v.3l.001.002.002.002.003.002h.004a.36.36 0 01.215-.01.053.053 0 00.024.002.054.054 0 00.045-.053v-.212a.042.042 0 00-.012-.03.041.041 0 00-.028-.011h-.246c-.002 0-.004 0-.005.002zm.904-.29a.021.021 0 00-.006.014v.274l-.304-.001a.01.01 0 00-.006.003.008.008 0 00-.002.006v.303l.002.001.003.001h.003c.1-.023.173-.026.215-.01.01.005.02.006.03.005a.066.066 0 00.06-.066l-.002-.242.284.002a.011.011 0 00.007-.003.012.012 0 00.002-.008v-.275c0-.003 0-.005-.002-.007a.01.01 0 00-.006-.003h-.264a.02.02 0 00-.014.006zm-.894-.303a.018.018 0 00-.01.01.02.02 0 00-.002.007l-.005.26.002.007.003.006a.022.022 0 00.006.004.02.02 0 00.007.002l.208.004a.07.07 0 00.052-.024.086.086 0 00.022-.056l.003-.135a.084.084 0 00-.044-.076.066.066 0 00-.027-.006l-.208-.004a.02.02 0 00-.007.001zm.594.002a.03.03 0 00-.015.014.029.029 0 00-.002.01l-.003.244c0 .006.003.013.008.018a.027.027 0 00.018.008l.258.003c.004 0 .008 0 .01-.002a.028.028 0 00.009-.005.029.029 0 00.005-.009.031.031 0 00.003-.01l.003-.243a.028.028 0 00-.007-.02.027.027 0 00-.019-.007l-.259-.003c-.003 0-.006 0-.01.002zm-2.99 0c-.004 0-.007 0-.01.002a.022.022 0 00-.011.013.024.024 0 00-.002.008v.25c0 .003.002.006.003.008a.025.025 0 00.005.008.022.022 0 00.015.007l.25-.001c.002 0 .005 0 .008-.002a.023.023 0 00.008-.005.025.025 0 00.005-.008.024.024 0 00.002-.007l-.001-.25-.002-.01a.026.026 0 00-.005-.007.026.026 0 00-.017-.007l-.249.001zm1.79.001a.024.024 0 00-.007.005.021.021 0 00-.003.007.021.021 0 00-.002.008v.261a.024.024 0 00.005.007.022.022 0 00.007.005l.008.001.253.001a.024.024 0 00.008-.002.02.02 0 00.007-.005.02.02 0 00.005-.007v-.008l.002-.252-.002-.01-.004-.006-.007-.004a.027.027 0 00-.009-.002h-.252l-.009.001zm-.608 0a.01.01 0 00-.01.009v.275l.001.004a.01.01 0 00.002.003l.004.003h.246a.066.066 0 00.023-.004.064.064 0 00.032-.03.056.056 0 00.005-.022v-.184a.054.054 0 00-.019-.04.062.062 0 00-.042-.016l-.242.001zM2.68 12.686c.005 0 .01.002.014.005a.02.02 0 01.006.015v.271c0 .006-.004.01-.008.014-.003.004-.008.007-.013.007l-.225-.001a.046.046 0 01-.02-.005.053.053 0 01-.027-.032.067.067 0 01-.004-.023l.001-.194c0-.015.006-.03.016-.042a.049.049 0 01.036-.017l.224.002zm7.216-.586a.015.015 0 01.004.01v.264a.019.019 0 00.019.018h.262a.023.023 0 01.022.022v.262a.012.012 0 01-.003.008.012.012 0 01-.008.002h-.282c-.002 0-.004 0-.006-.002a.008.008 0 01-.002-.004v-.264a.022.022 0 00-.006-.016.022.022 0 00-.015-.005l-.278-.002v-.295l.283-.003c.004 0 .008.002.01.005zm6.31.293h-.004a.016.016 0 00-.004.004.014.014 0 00-.003.003.01.01 0 000 .004l.001.27.001.006.003.004.004.002h.004l.287-.002h.005l.006-.006v-.005l-.001-.27-.001-.005-.003-.003-.003-.003a.014.014 0 00-.005-.001l-.287.002zm1.204.002a.015.015 0 00-.004.01v.268c0 .003.002.006.004.009a.013.013 0 00.009.004h.268a.013.013 0 00.01-.003.015.015 0 00.003-.01l.001-.268a.013.013 0 00-.004-.008.014.014 0 00-.01-.004l-.267-.001a.014.014 0 00-.01.003zm1.19.28c0 .003 0 .007.003.009a.01.01 0 00.006.002h.277a.011.011 0 00.007-.002l.002-.007v-.265a.022.022 0 00-.006-.015.02.02 0 00-.014-.005h-.275v.284zm.618-.284a.02.02 0 00-.006.004.02.02 0 00-.004.005.02.02 0 00-.002.007l-.002.259.002.007a.02.02 0 00.004.006.02.02 0 00.006.004l.007.002.257.002c.003 0 .005-.002.007-.003a.022.022 0 00.007-.003.02.02 0 00.004-.006l.001-.007.002-.258-.001-.008a.018.018 0 00-.01-.01h-.008l-.257-.002a.02.02 0 00-.007 0zm.587.002c-.002 0-.004.002-.005.004a.017.017 0 00-.004.005.015.015 0 00-.001.006l-.001.26v.007a.017.017 0 00.01.01h.006l.279.002.006-.003a.018.018 0 00.006-.003c.001-.002.003-.003.003-.005a.02.02 0 00.001-.007v-.26a.02.02 0 000-.007.021.021 0 00-.004-.005l-.005-.003-.007-.002H19.806zM2.698 12.1a.011.011 0 01.003.007l.001.238a.043.043 0 01-.004.018.059.059 0 01-.031.026.065.065 0 01-.021.005h-.183a.063.063 0 01-.04-.015.045.045 0 01-.017-.033v-.238c0-.002 0-.005.002-.007a.011.011 0 01.008-.003l.275-.001a.01.01 0 01.007.003zm13.525-.311a.046.046 0 00-.024.025.044.044 0 00-.004.016v.27h-.272l-.008.001a.024.024 0 00-.007.005.024.024 0 00-.005.007.023.023 0 00-.002.008v.26a.01.01 0 00.004.008c.003.002.006.003.01.003h.274l.004-.002.002-.004V12.1l.241-.001a.073.073 0 00.051-.02.074.074 0 00.022-.053v-.2a.04.04 0 00-.012-.028.043.043 0 00-.03-.013h-.227a.048.048 0 00-.017.004zm1.191.002a.02.02 0 00-.006.014v.294h-.292a.021.021 0 00-.008.002l-.006.003a.022.022 0 00-.006.014v.265a.01.01 0 00.003.007l.006.002h.293a.01.01 0 00.006-.003.01.01 0 00.003-.007V12.1l.226-.001a.07.07 0 00.049-.022.069.069 0 00.02-.049v-.193a.05.05 0 00-.014-.035.049.049 0 00-.034-.014h-.226a.02.02 0 00-.014.006zm1.19-.003a.011.011 0 00-.003.008v.302l-.284-.001h-.003a.009.009 0 00-.003.003l-.003.002v.284l.003.004.003.002h.287v-.294l.274-.002.008-.001a.022.022 0 00.012-.019v-.28a.011.011 0 00-.002-.008.01.01 0 00-.007-.003h-.276a.011.011 0 00-.006.003zm-.59 0a.033.033 0 00-.01.006.032.032 0 00-.006.01.03.03 0 00-.002.01v.254l.001.011a.028.028 0 00.017.016l.01.003h.254c.004 0 .008 0 .011-.002a.03.03 0 00.01-.006.028.028 0 00.006-.01l.003-.01v-.255c0-.003 0-.007-.002-.01a.03.03 0 00-.006-.01.032.032 0 00-.01-.007.03.03 0 00-.01-.002h-.255a.03.03 0 00-.01.001zm1.215 0l-.01.001a.024.024 0 00-.007.005c-.002.002-.005.005-.006.008v.01l.001.263c0 .003 0 .006.002.009a.026.026 0 00.005.008.03.03 0 00.009.006h.008l.246-.001a.03.03 0 00.01-.002.023.023 0 00.008-.005.027.027 0 00.007-.018l-.002-.263a.022.022 0 00-.008-.017.026.026 0 00-.008-.006h-.008l-.247.001zm-3.608 0a.022.022 0 00-.007.004.02.02 0 00-.005.007v.008l-.002.27.002.008.004.006a.022.022 0 00.015.007h.253l.008-.001a.024.024 0 00.007-.005.024.024 0 00.004-.007l.001-.008.001-.27c0-.002 0-.006-.002-.008a.02.02 0 00-.004-.007c-.001-.002-.004-.003-.006-.004a.024.024 0 00-.01-.002h-.251l-.008.001zm1.188-.002a.012.012 0 00-.003.002l-.002.003a.01.01 0 00-.001.004l-.001.29v.005l.003.003.003.002h.003l.275.002.004-.001a.01.01 0 00.003-.002.011.011 0 00.003-.007v-.291a.01.01 0 000-.004.012.012 0 00-.002-.003l-.003-.002a.01.01 0 00-.004 0l-.274-.002-.004.001zm-2.407-.583a.022.022 0 00-.006.015v.214a.057.057 0 00.02.044.073.073 0 00.05.018h.172a.076.076 0 00.05-.018.058.058 0 00.02-.042l.001-.215a.022.022 0 00-.002-.008l-.004-.007-.007-.004a.021.021 0 00-.008-.002h-.272a.021.021 0 00-.014.005zm2.407-.605a.02.02 0 00-.006.013v.276h-.277a.018.018 0 00-.012.006.017.017 0 00-.005.011l-.001.294h-.293a.02.02 0 00-.014.005.019.019 0 00-.005.014v.227a.048.048 0 00.05.05h.192a.07.07 0 00.07-.07v-.226h.276c.005 0 .009-.004.012-.007a.018.018 0 00.006-.011v-.293h.284a.012.012 0 00.008-.003.011.011 0 00.003-.007v-.276a.011.011 0 00-.003-.006.01.01 0 00-.007-.003h-.265a.02.02 0 00-.013.006zm-8.392 0a.02.02 0 00-.005.014l-.002.275h-.292a.02.02 0 00-.013.007.018.018 0 00-.004.012l-.002.291-.282.002c-.003 0-.006 0-.008.003a.015.015 0 00-.004.01v.268c0 .003 0 .006.003.008a.013.013 0 00.008.004h.256a.027.027 0 00.019-.008.026.026 0 00.007-.018v-.269l.294-.002c.004 0 .009-.001.012-.005a.018.018 0 00.005-.012l.001-.291h.285a.01.01 0 00.007-.003.009.009 0 00.002-.006v-.274c0-.003 0-.006-.003-.008-.002-.002-.005-.003-.009-.003h-.26a.021.021 0 00-.015.006zm4.8.6l-.005.001a.014.014 0 00-.005.003.015.015 0 00-.003.005l-.002.006.001.264.002.006c0 .002.002.004.003.005a.017.017 0 00.01.004h.265l.006-.002a.015.015 0 00.005-.003c.002-.001.002-.003.003-.005a.015.015 0 00.001-.006v-.264l-.002-.006a.016.016 0 00-.003-.005l-.005-.003-.006-.002-.264.001zm2.397-.6a.02.02 0 00-.006.013v.277h-.293a.018.018 0 00-.006.002.02.02 0 00-.006.004.02.02 0 00-.004.005.02.02 0 00-.001.007v.291l-.277.001a.02.02 0 00-.013.006.018.018 0 00-.006.013v.233c0 .011.005.022.013.03a.043.043 0 00.03.012h.209a.043.043 0 00.043-.043v-.252l.292-.002c.005 0 .01-.001.013-.005a.019.019 0 00.005-.012v-.29l.252-.001a.044.044 0 00.032-.012.045.045 0 00.012-.031v-.21a.042.042 0 00-.012-.03.042.042 0 00-.03-.012h-.233a.02.02 0 00-.014.006zm1.205.6a.028.028 0 00-.017.025v.242c0 .003 0 .007.002.01a.028.028 0 00.025.017h.241a.028.028 0 00.019-.008.03.03 0 00.006-.008.029.029 0 00.002-.011v-.241l-.001-.01a.029.029 0 00-.015-.015.03.03 0 00-.01-.002h-.242l-.01.001zm1.188.009a.038.038 0 00-.012.026l-.002.22c0 .004.001.01.003.014s.005.009.009.012a.039.039 0 00.012.008c.004.002.01.003.015.003l.235.002a.04.04 0 00.027-.01.04.04 0 00.012-.028l.002-.218a.038.038 0 00-.003-.014.041.041 0 00-.01-.013.038.038 0 00-.01-.009.041.041 0 00-.015-.003l-.236-.002a.04.04 0 00-.027.012zm.61-.009a.024.024 0 00-.009.005.026.026 0 00-.006.017l-.001.247c0 .003 0 .007.002.01a.027.027 0 00.004.007.026.026 0 00.008.005.023.023 0 00.009.002l.248.001a.027.027 0 00.017-.007.026.026 0 00.007-.017v-.247c0-.003 0-.006-.002-.01a.023.023 0 00-.004-.007.025.025 0 00-.008-.006h-.009l-.248-.002-.009.002zm-4.208-.593a.046.046 0 00-.014.032v.25l-.272.002a.018.018 0 00-.013.005.018.018 0 00-.005.012l-.002.291-.276.001a.02.02 0 00-.014.006.02.02 0 00-.004.014v.248c0 .007.002.014.006.018a.026.026 0 00.019.007h.218a.048.048 0 00.033-.013.05.05 0 00.015-.033l.004-.248.273-.002c.005 0 .01-.001.013-.005a.018.018 0 00.005-.012v-.291l.29-.001a.024.024 0 00.016-.007.025.025 0 00.007-.017v-.221a.05.05 0 00-.015-.035.049.049 0 00-.034-.014h-.219a.044.044 0 00-.03.013zm1.206.598a.024.024 0 00-.007.017v.248c0 .006.002.012.006.016.005.005.01.007.017.007h.215a.052.052 0 00.04-.02.072.072 0 00.017-.048v-.157a.076.076 0 00-.016-.05.053.053 0 00-.04-.02h-.215a.023.023 0 00-.017.007zm1.803.005a.042.042 0 00-.012.03v.213a.04.04 0 00.04.04h.214c.01 0 .022-.004.03-.012a.041.041 0 00.011-.028v-.214a.042.042 0 00-.012-.029.042.042 0 00-.029-.012h-.214a.04.04 0 00-.028.012zm-4.8-.614a.022.022 0 00-.016.006.02.02 0 00-.005.014l.002.254c0 .003 0 .005.002.008a.02.02 0 00.003.006.023.023 0 00.007.005h.008l.272-.001a.02.02 0 00.02-.02l-.003-.254v-.008a.022.022 0 00-.006-.006.02.02 0 00-.006-.004.023.023 0 00-.008-.002l-.27.002zm3.631-.002a.055.055 0 00-.055.056l.002.224.001.007.004.005a.016.016 0 00.01.004l.282-.003a.015.015 0 00.01-.004.017.017 0 00.006-.01l-.002-.226a.057.057 0 00-.005-.021.06.06 0 00-.012-.019.056.056 0 00-.017-.011.058.058 0 00-.022-.004l-.202.002zm1.77 0a.027.027 0 00-.017.008.027.027 0 00-.007.018l.001.245.001.009a.028.028 0 00.006.008.027.027 0 00.008.006.027.027 0 00.009.002l.262-.001.009-.002a.023.023 0 00.008-.005.028.028 0 00.006-.008.027.027 0 00.002-.01l-.001-.246-.002-.009-.005-.008a.027.027 0 00-.018-.007h-.261zm-4.207.003l-.002.003a.011.011 0 00-.001.003v.28s0 .002.002.003l.002.002a.01.01 0 00.004 0h.28l.003-.001.002-.003V10.599a.011.011 0 00-.001-.002l-.003-.002-.004-.001h-.28a.009.009 0 00-.002.002zm1.199-.002c-.002 0-.004 0-.005.002a.017.017 0 00-.003.005l-.001.004v.274l.004.005.004.002h.005l.27.002.004-.001c.002 0 .003-.002.004-.003l.003-.004V10.6a.012.012 0 00-.003-.004c-.001-.001-.002-.003-.004-.003a.014.014 0 00-.005-.001h-.273zm2.402.006a.024.024 0 00-.006.016v.25c0 .005.002.01.006.015.004.004.01.007.017.007h.248a.024.024 0 00.016-.007.023.023 0 00.007-.016v-.249a.024.024 0 00-.007-.016.024.024 0 00-.016-.007h-.248a.024.024 0 00-.017.007zm1.194-.006a.01.01 0 00-.002.002c-.001 0-.003.001-.003.003v.003l-.001.275v.004l.003.004.003.002H18.89l.004-.002.002-.003a.01.01 0 000-.004l.002-.274a.01.01 0 00-.002-.004l-.002-.004a.01.01 0 00-.003-.002.01.01 0 00-.004-.001h-.279zm-11.09-.895a.021.021 0 00-.005.015v.273l-.295.002a.018.018 0 00-.012.006.016.016 0 00-.005.012v.294h-.274a.022.022 0 00-.021.02v.261c0 .003.001.006.003.008a.012.012 0 00.008.004h.273a.01.01 0 00.007-.003.01.01 0 00.003-.007v-.283h.24a.074.074 0 00.073-.074v-.24l.283.001h.004l.003-.003.002-.003a.01.01 0 000-.003v-.276a.01.01 0 00-.002-.007.01.01 0 00-.007-.003h-.263a.021.021 0 00-.014.006zm1.49-.895A.032.032 0 009 8.826l-.001.263h-.273a.02.02 0 00-.013.007.019.019 0 00-.005.012l-.002.291h-.284a.012.012 0 00-.008.002.01.01 0 00-.003.007v.277a.01.01 0 00.003.006.01.01 0 00.007.003h.284l.002.293-.276.001a.02.02 0 00-.013.006.016.016 0 00-.005.012l-.002.294h-.292a.02.02 0 00-.014.006.021.021 0 00-.005.014v.264a.01.01 0 00.003.007.01.01 0 00.006.003H8.4a.01.01 0 00.007-.003.01.01 0 00.003-.007V10.3l.244-.002a.054.054 0 00.037-.016.053.053 0 00.015-.037v-.258h.282a.01.01 0 00.01-.01v-.274a.012.012 0 00-.003-.008.01.01 0 00-.007-.003l-.284.002.001-.295.274-.003c.004 0 .009-.001.012-.004a.018.018 0 00.005-.013l.002-.29.296-.003a.017.017 0 00.012-.005c.003-.003.004-.007.004-.012v-.261a.014.014 0 00-.004-.01.013.013 0 00-.01-.004H9.03a.033.033 0 00-.022.01zm3.007.6a.016.016 0 00-.005.01v.256c0 .005.003.01.007.015.004.003.009.006.014.006l.274.003v.293l-.276.002a.018.018 0 00-.012.005.018.018 0 00-.005.013l-.002.293h-.291a.022.022 0 00-.015.006.022.022 0 00-.006.014v.264a.01.01 0 00.003.007.01.01 0 00.007.003h.292a.01.01 0 00.007-.003.01.01 0 00.003-.007V10.3l.23-.001a.067.067 0 00.066-.067v-.245h.283a.01.01 0 00.007-.003.01.01 0 00.003-.006v-.275a.01.01 0 00-.003-.007l-.004-.003h-.004l-.283.001v-.257c0-.01-.004-.02-.011-.027a.039.039 0 00-.027-.01h-.242a.015.015 0 00-.01.003zm-3.001.584a.023.023 0 00-.012.013.021.021 0 00-.002.008l-.001.267a.022.022 0 00.007.016.024.024 0 00.007.005.024.024 0 00.009.002h.266l.009-.001a.024.024 0 00.007-.005.025.025 0 00.005-.008.022.022 0 00.002-.008v-.267L9.31 10a.022.022 0 00-.013-.012.022.022 0 00-.008-.002h-.267l-.008.001zm5.703-.289a.021.021 0 00-.006.015l-.001.273h-.268c-.005 0-.012 0-.017.002a.047.047 0 00-.015.01.045.045 0 00-.009.015.043.043 0 00-.004.016v.232a.038.038 0 00.038.038h.209a.066.066 0 00.025-.006.067.067 0 00.022-.015.066.066 0 00.019-.047v-.245l.283.001A.012.012 0 0015 9.985a.011.011 0 00.003-.006v-.276A.01.01 0 0015 9.696a.01.01 0 00-.007-.003h-.264a.02.02 0 00-.013.006zm.896-.296a.015.015 0 00-.004.011v.256c0 .005.002.01.006.015.004.004.01.006.015.006l.273.003.001.293h-.276a.02.02 0 00-.014.006.021.021 0 00-.006.015v.244c0 .013.005.025.014.034a.05.05 0 00.035.014h.18a.066.066 0 00.047-.019.067.067 0 00.02-.047v-.247h.283a.01.01 0 00.01-.01v-.274a.012.012 0 00-.003-.008.013.013 0 00-.008-.003l-.283.002v-.26a.037.037 0 00-.01-.025.034.034 0 00-.025-.01h-.244a.015.015 0 00-.01.004zm1.192-.002l-.002.003-.001.003v.244c0 .012.005.023.013.03.008.009.02.013.03.013l.253.001v.291h-.257c-.005 0-.01 0-.015.002a.038.038 0 00-.011.01.038.038 0 00-.01.01.04.04 0 00-.002.015v.234a.044.044 0 00.043.043h.209a.043.043 0 00.043-.043v-.27h.304a.01.01 0 00.003-.003l.002-.003a.01.01 0 00.001-.003v-.274a.01.01 0 00-.003-.007.01.01 0 00-.006-.003l-.301.001V9.41a.011.011 0 00-.002-.007.011.011 0 00-.008-.003h-.28a.01.01 0 00-.003.002zm1.215.586a.038.038 0 00-.012.008.039.039 0 00-.01.025l-.002.244c0 .004.001.01.003.013a.035.035 0 00.007.011.037.037 0 00.024.01l.217.002a.06.06 0 00.044-.018.064.064 0 00.018-.045l.002-.187a.065.065 0 00-.019-.044.063.063 0 00-.02-.015.06.06 0 00-.023-.005h-.216l-.013.001zm-9.917-.29a.01.01 0 00-.003.006l-.001.284-.28.001-.005.001a.015.015 0 00-.004.003l-.002.004-.001.004v.29l.004.005a.014.014 0 00.003.003h.262a.02.02 0 00.015-.006.021.021 0 00.007-.015v-.29l.294-.002a.02.02 0 00.013-.006.02.02 0 00.006-.013v-.262a.011.011 0 00-.003-.008.012.012 0 00-.008-.003h-.29a.01.01 0 00-.007.003zm3.308.296a.02.02 0 00-.006.014v.271l.002.008.004.007a.024.024 0 00.007.004l.008.002h.254l.006-.002a.023.023 0 00.007-.004.024.024 0 00.005-.007l.001-.008v-.271a.02.02 0 00-.02-.02h-.253a.021.021 0 00-.015.006zm1.201-.005a.024.024 0 00-.007.005.024.024 0 00-.004.008.021.021 0 00-.002.008v.277a.025.025 0 00.012.01.024.024 0 00.01.003h.267a.02.02 0 00.008-.002l.007-.004a.026.026 0 00.005-.008l.001-.008.001-.267c0-.003 0-.006-.002-.009a.022.022 0 00-.005-.007.022.022 0 00-.015-.007h-.267l-.009.001zm1.204.004a.02.02 0 00-.006.014v.272c0 .003 0 .006.002.008a.02.02 0 00.004.007.02.02 0 00.006.004.021.021 0 00.008.002h.214a.056.056 0 00.023-.005.06.06 0 00.02-.016.067.067 0 00.018-.048v-.175a.076.076 0 00-.004-.027.07.07 0 00-.034-.037.056.056 0 00-.023-.005h-.214a.021.021 0 00-.014.006zm1.195.001a.024.024 0 00-.007.017v.265c0 .006.002.013.007.017.004.004.01.007.016.007h.247a.024.024 0 00.017-.007.024.024 0 00.007-.017v-.265a.024.024 0 00-.024-.024h-.247a.024.024 0 00-.016.007zm1.192 0a.023.023 0 00-.006.015v.27c0 .006.003.011.007.015s.01.006.015.006h.23a.063.063 0 00.023-.005.06.06 0 00.034-.032.06.06 0 00.004-.023v-.195a.057.057 0 00-.019-.041.064.064 0 00-.044-.017h-.23a.021.021 0 00-.014.006zm1.211 0a.021.021 0 00-.006.014l.001.271c0 .006.002.011.006.015a.02.02 0 00.015.006h.214a.058.058 0 00.043-.022.076.076 0 00.017-.05v-.17a.079.079 0 00-.017-.05.064.064 0 00-.021-.016.054.054 0 00-.023-.005h-.214a.021.021 0 00-.015.006zm-3.597-.594a.01.01 0 00-.006.002.01.01 0 00-.002.006l.002.28c0 .002 0 .004.002.005l.006.003.24-.002a.049.049 0 00.018-.004.048.048 0 00.024-.026.052.052 0 00.005-.018l-.002-.2a.051.051 0 00-.014-.034.047.047 0 00-.033-.014l-.24.002zM7.83 8.797a.043.043 0 00-.014.009.045.045 0 00-.008.014.043.043 0 00-.004.016v.252H7.53a.019.019 0 00-.012.006.018.018 0 00-.005.012L7.51 9.4l-.291.001a.02.02 0 00-.014.006.02.02 0 00-.006.014v.265a.01.01 0 00.009.01h.293a.011.011 0 00.007-.004.012.012 0 00.003-.007l-.001-.285h.277a.018.018 0 00.012-.005.02.02 0 00.006-.013v-.293h.284a.01.01 0 00.007-.002.01.01 0 00.003-.007v-.275a.011.011 0 00-.003-.007l-.003-.003a.012.012 0 00-.004-.001h-.242a.044.044 0 00-.017.004zm2.395.603a.026.026 0 00-.008.006c-.002.002-.005.004-.006.007l-.001.01-.001.247c0 .003 0 .006.002.009a.026.026 0 00.005.008.026.026 0 00.008.004.028.028 0 00.01.002l.245.001c.004 0 .007 0 .01-.002a.026.026 0 00.007-.005.026.026 0 00.007-.017v-.247l-.001-.009a.026.026 0 00-.005-.008.027.027 0 00-.018-.007h-.246l-.008.001zm7.185 0l-.002.006v.279l.001.006c.002.002.005.002.007.002l.235.001a.052.052 0 00.036-.018.065.065 0 00.015-.041v-.178a.063.063 0 00-.015-.041.047.047 0 00-.035-.018h-.236c-.002 0-.004 0-.006.002zm-9.597 0a.016.016 0 00-.004.003.015.015 0 00-.004.011v.271l.005.004a.015.015 0 00.01.004h.271l.005-.005a.017.017 0 00.003-.004v-.277l-.004-.005A.017.017 0 008.09 9.4a.017.017 0 00-.006 0h-.265l-.006.001zm1.2 0A.026.026 0 009 9.413a.024.024 0 00-.001.009v.247c0 .003 0 .006.002.009a.025.025 0 00.013.013.025.025 0 00.008.002h.264c.003 0 .006 0 .009-.002a.024.024 0 00.008-.004.024.024 0 00.005-.008.024.024 0 00.002-.01v-.246l-.001-.01a.027.027 0 00-.006-.008.024.024 0 00-.007-.005.027.027 0 00-.01-.002h-.263l-.008.002zm.595.003a.015.015 0 00-.004.01v.266c0 .004.002.008.004.01a.015.015 0 00.011.004h.265a.015.015 0 00.01-.004.015.015 0 00.004-.01v-.266a.014.014 0 00-.003-.01.016.016 0 00-.011-.005h-.265a.016.016 0 00-.01.005zm1.204-.003a.022.022 0 00-.011.013.024.024 0 00-.002.009l-.001.248c0 .003 0 .006.002.009a.026.026 0 00.005.008.024.024 0 00.008.004.024.024 0 00.008.002h.275l.006-.006a.02.02 0 00.005-.007.024.024 0 00.002-.01l.001-.248a.027.027 0 00-.006-.017.024.024 0 00-.008-.005.024.024 0 00-.01-.002h-.264l-.01.002zm.595.002a.015.015 0 00-.004.01v.267c0 .003.002.008.004.01a.015.015 0 00.01.004h.267a.015.015 0 00.01-.004.015.015 0 00.004-.01v-.267a.015.015 0 00-.004-.01.015.015 0 00-.01-.004h-.267a.015.015 0 00-.01.004zm1.2-.004a.01.01 0 00-.006.003.01.01 0 00-.003.007v.276c0 .002.002.005.004.006a.01.01 0 00.006.003h.243a.065.065 0 00.022-.005.056.056 0 00.037-.05v-.187a.053.053 0 00-.017-.038.065.065 0 00-.043-.016l-.243.001zm1.805.002a.025.025 0 00-.008.005.024.024 0 00-.005.008.024.024 0 00-.001.009v.257a.028.028 0 00.005.008.025.025 0 00.008.004.025.025 0 00.009.002h.275l.006-.006.006-.007.001-.01.001-.248c0-.003 0-.006-.002-.009a.024.024 0 00-.005-.008.025.025 0 00-.008-.005.024.024 0 00-.009-.002h-.264l-.009.002zm.594.002a.015.015 0 00-.004.01v.267c0 .003.001.008.004.01a.015.015 0 00.01.004h.267a.015.015 0 00.01-.004.016.016 0 00.004-.01v-.267a.015.015 0 00-.004-.01.015.015 0 00-.01-.004h-.266a.015.015 0 00-.011.004zm1.201-.004a.012.012 0 00-.008.003.01.01 0 00-.003.007l.001.276a.01.01 0 00.003.006.01.01 0 00.007.003h.242a.065.065 0 00.023-.005.054.054 0 00.037-.05v-.186a.053.053 0 00-.018-.039.064.064 0 00-.043-.016l-.241.001zm-1.78-.603a.034.034 0 00-.012.003.033.033 0 00-.01.007.033.033 0 00-.007.01.034.034 0 00-.002.013l.002.23c0 .008.003.017.01.023a.034.034 0 00.023.009l.245-.002a.034.034 0 00.012-.003.033.033 0 00.011-.007.034.034 0 00.007-.01.035.035 0 00.003-.013l-.002-.23a.033.033 0 00-.033-.032l-.246.002zm-7.215 0a.022.022 0 00-.007.004l-.004.007v.007l-.003.255a.022.022 0 00.006.014.022.022 0 00.014.006h.28a.019.019 0 00.006-.004l.005-.006V9.07l.002-.256-.001-.007a.02.02 0 00-.004-.006.022.022 0 00-.014-.006l-.273-.001h-.007zm1.206 0a.015.015 0 00-.004.003.014.014 0 00-.003.004.013.013 0 000 .005v.273c0 .002.002.003.003.004a.012.012 0 00.004.003h.005l.268.002.005-.001a.014.014 0 00.004-.003.014.014 0 00.003-.004l.001-.005.001-.268a.016.016 0 00-.004-.01.017.017 0 00-.005-.003.016.016 0 00-.005-.001h-.273zm2.395 0a.024.024 0 00-.008.005.026.026 0 00-.007.016l-.001.248c0 .003 0 .006.002.01a.026.026 0 00.005.007.026.026 0 00.008.005.025.025 0 00.008.002h.265l.009-.001a.022.022 0 00.015-.021V8.81a.026.026 0 00-.005-.008.026.026 0 00-.008-.005.024.024 0 00-.01-.002l-.265-.002c-.003 0-.006 0-.008.002zm.601 0c-.002 0-.003.002-.005.004a.016.016 0 00-.004.005.015.015 0 000 .006l-.002.262.002.006.003.005a.018.018 0 00.005.004h.006l.264.002.005-.002c.002 0 .004-.002.005-.003.002-.001.002-.003.003-.005l.002-.006v-.269l-.005-.005a.015.015 0 00-.005-.003l-.005-.002h-.269zm.61 0a.025.025 0 00-.007.005.027.027 0 00-.008.018v.255a.03.03 0 00.007.008.027.027 0 00.018.007h.244l.01-.001a.026.026 0 00.007-.005.03.03 0 00.006-.009.024.024 0 00.002-.009v-.246a.027.027 0 00-.007-.017.025.025 0 00-.008-.005.024.024 0 00-.009-.002l-.245-.001c-.003 0-.007 0-.01.002zm.588 0a.026.026 0 00-.008.006.026.026 0 00-.006.016v.248c0 .003 0 .006.002.01a.024.024 0 00.005.007.024.024 0 00.007.005.024.024 0 00.01.002l.265-.001c.003 0 .006 0 .008-.002a.022.022 0 00.012-.013.024.024 0 00.002-.009v-.247c0-.003 0-.006-.002-.008a.024.024 0 00-.005-.008.024.024 0 00-.007-.005.023.023 0 00-.01-.002h-.264c-.003 0-.006 0-.009.002zm2.397-.001a.01.01 0 00-.003.002.016.016 0 00-.003.004l-.001.004v.278a.01.01 0 00.006.005h.005l.273.002.004-.001.004-.002.002-.004a.01.01 0 000-.004V8.8l-.002-.003-.003-.002-.004-.001-.274-.001a.01.01 0 00-.004.001zm.602 0l-.002.008-.002.277a.01.01 0 00.003.006.009.009 0 00.006.003h.248c.005 0 .01 0 .015-.003a.041.041 0 00.013-.012.062.062 0 00.007-.018c.002-.007.004-.014.004-.02V8.85a.07.07 0 00-.01-.04c-.007-.01-.017-.016-.027-.016l-.248-.001c-.002 0-.005 0-.007.002zm1.198 0l-.004.002-.002.004a.01.01 0 00-.001.004v.278l.003.003.003.002a.01.01 0 00.003 0l.275.002a.011.011 0 00.007-.003l.003-.004V8.8a.011.011 0 00-.002-.003l-.004-.002a.011.011 0 00-.004-.001l-.273-.001-.004.001zm-16.204 0l.001.256a.04.04 0 01-.002.014.04.04 0 01-.008.013.039.039 0 01-.013.008.038.038 0 01-.015.003H.321c-.002 0-.004 0-.006-.002a.01.01 0 01-.003-.007v-.276l.001-.004a.01.01 0 01.002-.003.014.014 0 01.004-.003h.004l.282.002zm8.999.284a.01.01 0 00.002.007.01.01 0 00.007.003h.277a.01.01 0 00.006-.002.01.01 0 00.002-.007v-.266a.02.02 0 00-.02-.02h-.274v.285zm.609-.281a.01.01 0 00-.003.007v.274a.01.01 0 00.003.007.01.01 0 00.006.003h.275a.01.01 0 00.007-.003.01.01 0 00.003-.007v-.274a.01.01 0 00-.003-.007.01.01 0 00-.007-.003h-.275a.01.01 0 00-.006.003zm2.997-.607a.01.01 0 00-.003.007l-.003.303-.285-.002-.004.001a.01.01 0 00-.003.002l-.002.004a.01.01 0 000 .004v.275c0 .003 0 .006.002.008a.01.01 0 00.007.003l.284-.001v.284a.01.01 0 00.002.007.01.01 0 00.007.003h.276c.003 0 .005 0 .007-.002s.002-.004.002-.007v-.266a.02.02 0 00-.006-.013.02.02 0 00-.014-.006h-.274l.001-.294.26-.001a.034.034 0 00.024-.01.033.033 0 00.01-.022v-.272c0-.002-.002-.003-.003-.005l-.005-.002h-.273a.01.01 0 00-.007.002zm.604.61a.024.024 0 00-.006.016v.25c0 .005.002.012.007.016.004.004.01.006.016.006h.248l.009-.001a.025.025 0 00.008-.005.026.026 0 00.005-.008v-.266a.026.026 0 00-.005-.008.024.024 0 00-.008-.005.024.024 0 00-.009-.002h-.248a.024.024 0 00-.016.007zm2.439-.007a.065.065 0 00-.041.015.055.055 0 00-.013.017.047.047 0 00-.004.02v.222c0 .006.003.011.007.015s.01.006.015.006h.27a.022.022 0 00.007-.002.025.025 0 00.008-.005l.004-.007a.024.024 0 00.002-.009l-.001-.221a.05.05 0 00-.017-.037.062.062 0 00-.04-.015l-.197.001zm1.157.004a.01.01 0 00-.003.006v.275a.01.01 0 00.003.007.009.009 0 00.006.003h.276a.01.01 0 00.007-.003c.002-.002.002-.005.002-.007v-.275c0-.002 0-.005-.002-.006a.01.01 0 00-.007-.003h-.276a.009.009 0 00-.006.003zM2.12 7.9a.02.02 0 00-.007.014v.274l-.294.002a.017.017 0 00-.011.005.02.02 0 00-.006.013L1.8 8.5l-.275.002a.022.022 0 00-.02.02v.261c0 .003.002.006.004.008a.011.011 0 00.008.003h.273a.01.01 0 00.007-.003.01.01 0 00.003-.007V8.5l.293-.002a.018.018 0 00.011-.006.02.02 0 00.006-.013l.001-.29h.284a.01.01 0 00.007-.002.01.01 0 00.003-.007v-.277a.011.011 0 00-.003-.007l-.006-.001h-.263a.021.021 0 00-.015.005zm5.085.293a.021.021 0 00-.006.015v.293l-.273.001a.022.022 0 00-.022.02v.261c0 .003.002.006.004.008a.011.011 0 00.008.003h.272a.011.011 0 00.007-.003l.003-.003v-.287l.246-.002a.069.069 0 00.048-.02.069.069 0 00.02-.048v-.194a.05.05 0 00-.015-.035.051.051 0 00-.036-.014H7.22a.02.02 0 00-.015.005zm1.211 0a.02.02 0 00-.006.014v.294h-.292a.02.02 0 00-.007.001.023.023 0 00-.007.005.021.021 0 00-.006.014v.264a.01.01 0 00.004.006.01.01 0 00.006.003H8.4a.01.01 0 00.007-.003.01.01 0 00.003-.007v-.283h.25a.045.045 0 00.031-.014.045.045 0 00.014-.031V8.23a.044.044 0 00-.013-.03.045.045 0 00-.03-.012H8.43a.02.02 0 00-.014.005zm1.198.001a.022.022 0 00-.007.016l-.003.29-.284-.002a.01.01 0 00-.007.003c-.001.002-.003.005-.003.008v.275a.012.012 0 00.002.007l.004.003h.288V8.5l.286-.002c.002 0 .004 0 .006-.002a.01.01 0 00.002-.007v-.295c0-.001 0-.003-.002-.005a.009.009 0 00-.005-.002H9.63a.023.023 0 00-.016.007zm1.196.007a.044.044 0 00-.013.031v.269l-.273.001a.021.021 0 00-.014.006.021.021 0 00-.006.014v.261c0 .003 0 .006.003.008a.013.013 0 00.009.003h.272l.003-.001.004-.002.002-.003v-.287h.242a.073.073 0 00.05-.02.072.072 0 00.021-.051v-.202a.04.04 0 00-.011-.029.042.042 0 00-.03-.011h-.227a.047.047 0 00-.032.013zm1.213-.012a.029.029 0 00-.008.006c-.003.003-.005.005-.006.008a.03.03 0 00-.002.01l.002.287-.291.001-.008.001a.024.024 0 00-.007.005.021.021 0 00-.006.014v.264l.003.006a.01.01 0 00.007.003h.292a.012.012 0 00.008-.003.01.01 0 00.003-.007l-.001-.284.261-.001c.036 0 .046-.095.029-.283a.032.032 0 00-.032-.028h-.234l-.01.001zm4.196 0a.037.037 0 00-.012.006c-.003.003-.005.008-.007.012a.036.036 0 00-.003.014l-.002.243a.038.038 0 00.011.025.037.037 0 00.024.01l.216.002a.062.062 0 00.044-.019.065.065 0 00.019-.044V8.25a.068.068 0 00-.017-.045.064.064 0 00-.044-.018l-.216-.002a.036.036 0 00-.013.002zm-8.117-.293c-.002.002-.002.005-.002.007v.285l-.251-.001a.043.043 0 00-.032.012.044.044 0 00-.01.014.047.047 0 00-.002.017v.227a.043.043 0 00.043.043h.23c.004 0 .01-.002.014-.006a.021.021 0 00.006-.015l.002-.291.29-.002a.02.02 0 00.02-.021v-.26c0-.003 0-.006-.003-.008a.011.011 0 00-.008-.002h-.29l-.007.001zm2.12.293a.023.023 0 00-.006.005l-.005.006-.001.008-.001.27.002.008a.024.024 0 00.004.007.023.023 0 00.007.005l.008.001.252.001a.022.022 0 00.008-.002.022.022 0 00.007-.004.024.024 0 00.005-.007V8.48l.002-.27-.002-.008-.004-.007-.007-.004a.021.021 0 00-.008-.002h-.253l-.007.001zm1.198 0a.026.026 0 00-.008.005.027.027 0 00-.008.018v.262l.001.01a.026.026 0 00.006.007.027.027 0 00.008.006.027.027 0 00.01.002l.244.001c.003 0 .007 0 .01-.002a.025.025 0 00.007-.006.027.027 0 00.006-.008.027.027 0 00.002-.01l.001-.261c0-.003 0-.006-.002-.009a.03.03 0 00-.006-.009.026.026 0 00-.018-.007h-.243l-.01.001zm1.196 0a.032.032 0 00-.01.007.028.028 0 00-.005.01.032.032 0 00-.003.01l-.001.254c0 .004.001.008.003.011a.03.03 0 00.005.01.03.03 0 00.01.006.03.03 0 00.011.003h.254c.004 0 .007 0 .01-.002a.03.03 0 00.01-.006.032.032 0 00.007-.01.031.031 0 00.002-.011l.001-.253a.03.03 0 00-.002-.011.033.033 0 00-.016-.017.03.03 0 00-.011-.002h-.254a.03.03 0 00-.01.001zm1.199.004a.022.022 0 00-.006.016v.27a.021.021 0 00.006.014.022.022 0 00.015.007l.223-.001a.049.049 0 00.037-.017.056.056 0 00.014-.039v-.2a.06.06 0 00-.015-.04.05.05 0 00-.037-.015h-.222a.023.023 0 00-.015.005zm.592.003a.036.036 0 00-.01.025v.244c0 .01.004.018.01.024.007.007.015.011.025.011h.216a.062.062 0 00.044-.019.067.067 0 00.018-.045V8.25a.061.061 0 00-.062-.063h-.216a.035.035 0 00-.025.01zm.618-.007a.037.037 0 00-.02.02.035.035 0 00-.001.014l-.002.24c0 .005.001.01.003.014a.037.037 0 00.033.022l.223.001c.004 0 .01 0 .013-.002a.037.037 0 00.023-.033v-.24l-.001-.014a.038.038 0 00-.008-.012.037.037 0 00-.025-.01l-.223-.002a.04.04 0 00-.015.002zM.598 8.197a.03.03 0 01.008.022v.28l-.283-.002a.01.01 0 01-.007-.003.01.01 0 01-.003-.007v-.292l.002-.005a.007.007 0 01.005-.002h.255c.008 0 .017.004.023.01zm6.022-.593a.01.01 0 00-.007.002.012.012 0 00-.003.008v.272c0 .003.001.006.003.008a.011.011 0 00.008.002h.284l.001.292H6.63a.02.02 0 00-.014.005.02.02 0 00-.006.014v.278c0 .004.003.008.005.01a.014.014 0 00.01.004h.271c.003 0 .006 0 .007-.002.002-.002.002-.004.002-.007l.001-.303h.283a.01.01 0 00.007-.002.01.01 0 00.003-.007v-.275a.01.01 0 00-.003-.007.012.012 0 00-.008-.002l-.283.002c0-.088-.002-.178-.007-.267-.002-.032-.095-.04-.278-.025zm2.697.296a.02.02 0 00-.005.014l-.001.274h-.287A.027.027 0 009 8.213v.272c0 .004.002.007.004.01a.013.013 0 00.009.003h.293l.003-.003.002-.003V8.19h.285a.01.01 0 00.007-.002.01.01 0 00.002-.007v-.276a.011.011 0 00-.002-.007.01.01 0 00-.007-.002H9.33a.02.02 0 00-.014.005zm6.298.292a.024.024 0 00-.007.016v.27c0 .005.003.011.007.015s.01.006.015.006h.213a.057.057 0 00.043-.02.075.075 0 00.018-.05v-.172a.077.077 0 00-.018-.05.057.057 0 00-.043-.02h-.213a.022.022 0 00-.015.005zm-3.011-.588a.02.02 0 00-.006.015l-.001.218c0 .015.005.03.014.04a.05.05 0 00.037.018h.21a.048.048 0 00.019-.003.054.054 0 00.027-.032.066.066 0 00.004-.022l.001-.217a.02.02 0 00-.006-.015.02.02 0 00-.014-.005l-.27-.002a.022.022 0 00-.015.005zm1.8.001a.021.021 0 00-.008.015v.223c0 .013.005.026.014.036.01.01.023.015.036.016h.211a.053.053 0 00.036-.014.052.052 0 00.015-.036l.001-.223a.022.022 0 00-.006-.016.022.022 0 00-.015-.005l-.27-.002a.022.022 0 00-.015.006zm1.206-.003a.008.008 0 00-.002.005v.279c0 .002 0 .004.002.006l.006.003h.241a.042.042 0 00.018-.003.053.053 0 00.024-.028.062.062 0 00.004-.021V7.65a.056.056 0 00-.013-.036.043.043 0 00-.033-.015l-.24-.001a.01.01 0 00-.007.003zM2.432 6.997a.044.044 0 00-.023.024.045.045 0 00-.004.016l.001.251-.275.001a.02.02 0 00-.013.006.017.017 0 00-.005.012V7.6H1.82a.02.02 0 00-.013.005.021.021 0 00-.006.015v.264a.01.01 0 00.01.01h.292a.01.01 0 00.006-.003.01.01 0 00.003-.007V7.6l.277-.002a.018.018 0 00.011-.005.019.019 0 00.006-.013v-.293h.284a.01.01 0 00.01-.01v-.274a.01.01 0 00-.01-.01h-.242c-.005 0-.011 0-.016.003zM3.019 7a.02.02 0 00-.005.014l-.002.275-.292.001a.018.018 0 00-.018.019l-.002.29-.281.002h-.005a.014.014 0 00-.004.003.015.015 0 00-.003.004.018.018 0 000 .006v.269c0 .003 0 .006.002.008a.013.013 0 00.008.004h.257a.027.027 0 00.018-.008.027.027 0 00.008-.019V7.6l.293-.002c.005 0 .01-.002.013-.005a.018.018 0 00.005-.013v-.29h.287a.01.01 0 00.006-.004l.002-.006v-.273c0-.003-.001-.007-.003-.009l-.009-.003h-.26c-.006 0-.012.001-.015.005zm1.484-.902a.01.01 0 00-.003.006l.001.284h-.257c-.01 0-.02.003-.026.01a.039.039 0 00-.012.027V6.7h-.284a.01.01 0 00-.007.002.01.01 0 00-.003.007v.276a.01.01 0 00.003.007.01.01 0 00.007.003h.283l.001.293-.276.001c-.005 0-.009.003-.012.006a.018.018 0 00-.006.012V7.6l-.302-.001a.01.01 0 00-.006.003.01.01 0 00-.003.006V7.89l.002.002.002.002h.27c.01 0 .02-.004.026-.011a.037.037 0 00.011-.027V7.6l.276-.001a.017.017 0 00.012-.005.017.017 0 00.005-.012l.001-.294h.284c.003 0 .005 0 .007-.002a.012.012 0 00.003-.008v-.275a.01.01 0 00-.003-.007.011.011 0 00-.008-.003l-.284.002.001-.295.259.001a.037.037 0 00.036-.036v-.277l.29-.001c.005 0 .01-.002.015-.006a.021.021 0 00.006-.015v-.26c0-.003-.001-.006-.003-.008a.011.011 0 00-.008-.003H4.51a.01.01 0 00-.007.003zM4.818 7a.02.02 0 00-.005.014l-.001.274-.293.002a.017.017 0 00-.012.006c-.003.003-.006.007-.006.012V7.6l-.254-.003a.043.043 0 00-.03.012.043.043 0 00-.012.03v.213a.043.043 0 00.043.043h.233a.02.02 0 00.014-.005.02.02 0 00.006-.014V7.6l.291-.002a.02.02 0 00.007-.001.02.02 0 00.006-.004.02.02 0 00.004-.006l.002-.007v-.292l.285.001H5.1a.01.01 0 00.003-.002l.001-.004a.01.01 0 00.001-.004v-.275a.01.01 0 00-.002-.007.01.01 0 00-.007-.003h-.264A.02.02 0 004.818 7zm.59 0a.02.02 0 00-.007.014l-.002.275-.273.002a.018.018 0 00-.013.005.018.018 0 00-.005.013l-.002.29h-.285c-.002 0-.005 0-.007.002a.011.011 0 00-.002.006V7.89l.002.003h.002l.003.002h.244a.045.045 0 00.03-.013.045.045 0 00.013-.031V7.6l.274-.002a.02.02 0 00.013-.006.019.019 0 00.004-.013l.002-.29.269.001a.044.044 0 00.017-.004.044.044 0 00.014-.009.044.044 0 00.009-.014.044.044 0 00.004-.017v-.21c0-.011-.004-.022-.012-.03a.043.043 0 00-.03-.012h-.25A.02.02 0 005.408 7zm.006.6a.022.022 0 00-.012.013.022.022 0 00-.002.008v.25l.001.009a.025.025 0 00.005.008.026.026 0 00.008.005h.008l.266.002.01-.002a.025.025 0 00.007-.005.024.024 0 00.005-.007v-.009l.002-.25c0-.003 0-.006-.002-.009a.022.022 0 00-.005-.007.023.023 0 00-.007-.004.025.025 0 00-.009-.002l-.266-.001c-.003 0-.006 0-.009.002zM6.617 7a.02.02 0 00-.006.014v.276l-.293.001a.018.018 0 00-.018.019v.29l-.285-.001a.01.01 0 00-.01.01v.277a.01.01 0 00.003.007.01.01 0 00.007.003h.25a.034.034 0 00.024-.01.034.034 0 00.01-.024V7.6l.293-.002c.005 0 .01-.002.012-.005a.018.018 0 00.005-.013l.001-.29h.253a.042.042 0 00.042-.043v-.212a.041.041 0 00-.011-.03.041.041 0 00-.03-.01h-.233a.02.02 0 00-.014.004zm1.214-.002a.046.046 0 00-.015.01.049.049 0 00-.013.031l.002.251h-.276a.02.02 0 00-.012.006.017.017 0 00-.005.012L7.51 7.6l-.301-.001h-.004a.016.016 0 00-.004.003l-.002.002a.01.01 0 000 .004v.277a.01.01 0 00.002.007.01.01 0 00.006.003h.267c.01 0 .018-.005.025-.012a.038.038 0 00.012-.027L7.51 7.6l.276-.001.007-.001.005-.004a.019.019 0 00.004-.006l.002-.007V7.29h.284a.012.012 0 00.008-.003.01.01 0 00.003-.007v-.277a.01.01 0 00-.003-.006.009.009 0 00-.006-.002h-.243c-.006 0-.012.001-.017.003zm-.015.604c-.002 0-.004.001-.005.003a.019.019 0 00-.004.005l-.001.007-.001.26v.007l.005.006a.019.019 0 00.005.004h.007l.259.002.007-.001a.018.018 0 00.01-.01v-.007l.002-.26-.001-.007a.02.02 0 00-.004-.006.02.02 0 00-.006-.003.018.018 0 00-.007-.001l-.259-.001c-.002 0-.004 0-.007.002zm1.194-.593a.045.045 0 00-.013.031v.25l-.272.002a.018.018 0 00-.013.005.018.018 0 00-.005.013l-.001.29H8.42c-.002 0-.005 0-.007.002a.01.01 0 00-.003.006v.28l.001.003.002.003h.002l.003.002h.243a.045.045 0 00.045-.044V7.6l.273-.002c.004 0 .009-.003.012-.006a.018.018 0 00.005-.013l.001-.29.293-.002a.02.02 0 00.014-.006.021.021 0 00.006-.014v-.229a.045.045 0 00-.012-.031.045.045 0 00-.031-.013H9.04a.046.046 0 00-.031.014zm.003.593A.023.023 0 009 7.613a.022.022 0 00-.002.008v.25L9 7.88a.025.025 0 00.005.008.025.025 0 00.008.005h.008l.266.002.009-.002a.023.023 0 00.013-.012.025.025 0 00.002-.009v-.25l-.002-.009a.022.022 0 00-.005-.007.022.022 0 00-.016-.006l-.267-.001c-.002 0-.006 0-.008.002zM10.216 7a.02.02 0 00-.006.013l-.001.276-.292.001a.02.02 0 00-.013.006.019.019 0 00-.005.013v.29l-.286-.001a.01.01 0 00-.007.003l-.002.006v.278a.01.01 0 00.003.007.011.011 0 00.007.003h.25c.009 0 .018-.005.025-.011a.035.035 0 00.01-.025V7.6l.291-.001c.005 0 .01-.002.013-.005a.02.02 0 00.006-.013v-.29h.252a.044.044 0 00.031-.013.045.045 0 00.013-.03v-.21a.044.044 0 00-.013-.031.042.042 0 00-.03-.012h-.232a.02.02 0 00-.014.006zm.008.6a.025.025 0 00-.008.005.026.026 0 00-.005.008l-.002.008v.25l.001.009a.026.026 0 00.005.008.025.025 0 00.008.005h.008l.25.002.007-.001a.027.027 0 00.008-.005.026.026 0 00.007-.017v-.249a.027.027 0 00-.006-.017.023.023 0 00-.007-.004.025.025 0 00-.009-.002h-.257zm1.206-.603a.044.044 0 00-.014.01.046.046 0 00-.01.014.05.05 0 00-.003.017v.251h-.275l-.007.002a.022.022 0 00-.006.004l-.003.005a.019.019 0 00-.002.007V7.6h-.3a.022.022 0 00-.013.019v.229c0 .012.005.024.013.033a.048.048 0 00.034.014h.216a.048.048 0 00.034-.013.048.048 0 00.013-.033l.002-.25h.277c.004 0 .01-.002.012-.005a.018.018 0 00.005-.013V7.29h.285a.01.01 0 00.007-.003.01.01 0 00.003-.007v-.277l-.003-.006a.009.009 0 00-.005-.002h-.244c-.005 0-.011 0-.016.003zm1.18.01a.046.046 0 00-.013.033v.25l-.274.001a.019.019 0 00-.013.005.018.018 0 00-.004.013l-.001.29-.285-.001a.012.012 0 00-.008.003.012.012 0 00-.003.007V7.89l.003.003h.002l.003.002h.247a.04.04 0 00.028-.012.04.04 0 00.012-.029V7.6l.273-.002c.005 0 .01-.003.013-.006a.019.019 0 00.006-.013v-.29l.29-.002a.025.025 0 00.016-.007.024.024 0 00.007-.016v-.22a.05.05 0 00-.05-.05h-.217a.047.047 0 00-.033.014zm1.2.595l-.001.005v.279c0 .002 0 .005.002.007l.006.002h.243a.04.04 0 00.03-.016.06.06 0 00.014-.037v-.19a.059.059 0 00-.013-.037.04.04 0 00-.03-.015h-.244c-.002 0-.005 0-.007.002zM11.42 7.6a.028.028 0 00-.008.005.028.028 0 00-.006.01.027.027 0 00-.002.009v.242a.027.027 0 00.007.019.029.029 0 00.009.006.03.03 0 00.01.002h.242l.01-.002a.026.026 0 00.008-.006.025.025 0 00.006-.008.03.03 0 00.002-.01l.001-.242a.03.03 0 00-.002-.01.027.027 0 00-.006-.009.028.028 0 00-.008-.005c-.003-.002-.007-.003-.01-.003h-.242c-.004 0-.007 0-.01.002zm1.79.004a.024.024 0 00-.007.017v.247c0 .006.002.013.006.018.004.004.01.006.017.007h.248a.024.024 0 00.023-.024l.001-.248a.024.024 0 00-.007-.017.024.024 0 00-.016-.006h-.248a.023.023 0 00-.017.006zm1.808-.005a.026.026 0 00-.014.012l-.001.01-.001.247c0 .003 0 .006.002.009a.024.024 0 00.005.008.028.028 0 00.008.006h.008l.248.002a.027.027 0 00.017-.007.025.025 0 00.005-.008.024.024 0 00.002-.009v-.247a.027.027 0 00-.006-.018.027.027 0 00-.018-.007h-.247c-.003 0-.006 0-.008.002zm-.59-.604a.034.034 0 00-.024.01.033.033 0 00-.008.023l.002.229c0 .009.003.017.01.023.006.006.014.01.023.01l.245-.003a.033.033 0 00.033-.033l-.002-.229a.035.035 0 00-.01-.023.034.034 0 00-.024-.01l-.245.003zm-8.407 0a.02.02 0 00-.006 0A.018.018 0 006.01 7a.016.016 0 00-.003.005l-.002.006v.261l.002.007c0 .002.002.004.004.005a.02.02 0 00.006.004l.005.001h.262l.006-.002a.02.02 0 00.006-.004.017.017 0 00.003-.005.02.02 0 000-.007V7.01a.016.016 0 00-.004-.011.02.02 0 00-.006-.004.016.016 0 00-.006 0h-.262zm1.203 0a.025.025 0 00-.018.007.027.027 0 00-.008.018l.001.243a.025.025 0 00.025.025h.261a.027.027 0 00.019-.008.026.026 0 00.007-.018L7.51 7.02A.026.026 0 007.503 7a.026.026 0 00-.019-.006l-.26.001zm1.195 0h-.004a.01.01 0 00-.003.001L8.41 7v.004l.001.276v.003l.002.003a.011.011 0 00.007.003h.275l.003-.002a.009.009 0 00.005-.005l.001-.003v-.276l-.002-.004-.002-.003-.003-.002h-.003l-.275.001zm1.201 0h-.006A.02.02 0 009.608 7a.016.016 0 00-.004.01v.262a.02.02 0 00.002.007l.003.005a.02.02 0 00.006.004l.006.001h.262l.006-.002a.02.02 0 00.006-.004.016.016 0 00.002-.005l.002-.007V7.01l-.003-.006a.016.016 0 00-.002-.005.02.02 0 00-.006-.004.016.016 0 00-.006 0H9.62zm1.202 0a.026.026 0 00-.017.007.026.026 0 00-.007.018v.243c0 .006.003.014.008.018a.026.026 0 00.018.007h.261a.025.025 0 00.017-.008.026.026 0 00.007-.018V7.02a.027.027 0 00-.007-.02.025.025 0 00-.018-.006l-.262.001zm1.196 0h-.003l-.003.001L12.01 7a.01.01 0 00-.001.004v.276l.002.003a.01.01 0 00.002.003l.003.002.003.001h.275l.004-.002.003-.002.002-.003V7.28l-.001-.276v-.004a.011.011 0 00-.002-.003.01.01 0 00-.003-.002h-.004l-.275.001zm1.195 0a.01.01 0 00-.007.002.009.009 0 00-.003.006v.275c0 .003.002.005.003.007a.01.01 0 00.007.003h.275a.01.01 0 00.007-.003.01.01 0 00.003-.007v-.275a.01.01 0 00-.004-.007c-.002-.001-.003-.003-.006-.003l-.275.001zm.602.005a.023.023 0 00-.007.016v.249c0 .006.002.012.007.016.004.005.01.007.016.007h.248c.003 0 .006 0 .009-.002a.024.024 0 00.008-.005.024.024 0 00.005-.008v-.266A.024.024 0 0014.096 7a.025.025 0 00-.008-.005.024.024 0 00-.009-.002h-.248a.024.024 0 00-.016.007zm1.2-.006a.014.014 0 00-.01.004.013.013 0 00-.003.009v.268l.002.005c0 .002.002.003.003.004a.014.014 0 00.004.003l.005.001h.268a.014.014 0 00.01-.004.014.014 0 00.004-.01l-.001-.267-.001-.005a.017.017 0 00-.003-.005l-.004-.003h-.273zm.607 0a.026.026 0 00-.013.014.022.022 0 00-.002.009v.247l.002.008a.026.026 0 00.013.014.024.024 0 00.009.002h.246a.027.027 0 00.018-.007.024.024 0 00.004-.008.024.024 0 00.002-.008v-.247A.027.027 0 0015.895 7a.024.024 0 00-.008-.005.024.024 0 00-.01-.002h-.245l-.01.001zM3.61 5.201a.022.022 0 00-.006.015l-.002.273-.275.002a.018.018 0 00-.013.005.019.019 0 00-.004.013l-.001.29h-.29a.01.01 0 00-.003.003l-.002.003a.015.015 0 00-.001.005v.276a.01.01 0 00.003.007.01.01 0 00.006.003h.285l.002.293-.277.002a.018.018 0 00-.012.005.019.019 0 00-.005.012l-.002.293H2.72a.021.021 0 00-.015.006.02.02 0 00-.006.014v.264a.011.011 0 00.003.007l.003.002.004.001h.292a.01.01 0 00.007-.003.012.012 0 00.003-.008v-.283h.255a.042.042 0 00.041-.04V6.39h.283a.01.01 0 00.007-.003.01.01 0 00.003-.007v-.275a.01.01 0 00-.003-.006.012.012 0 00-.008-.003h-.284l.002-.295.272-.002c.005 0 .01-.002.013-.005a.02.02 0 00.006-.013l.002-.29.298-.003c.004 0 .007 0 .01-.003a.013.013 0 00.003-.008v-.268a.014.014 0 00-.004-.01.015.015 0 00-.01-.004h-.274a.021.021 0 00-.015.007zm2.109.9a.02.02 0 00-.005.013l-.001.275-.276-.001a.036.036 0 00-.026.01.036.036 0 00-.01.026V6.7l-.274.002a.02.02 0 00-.015.006.02.02 0 00-.006.014v.26c0 .003.001.006.003.008a.012.012 0 00.008.004h.274a.01.01 0 00.006-.003.01.01 0 00.003-.007v-.284h.276c.01 0 .02-.003.026-.01a.038.038 0 00.01-.026v-.276h.284a.01.01 0 00.01-.01v-.275a.01.01 0 00-.002-.006.01.01 0 00-.007-.003h-.265a.02.02 0 00-.013.006zm.895-.298a.01.01 0 00-.003.007v.276a.01.01 0 00.003.007.01.01 0 00.007.003h.285l.001.293H6.63a.02.02 0 00-.02.02v.251c0 .01.005.02.012.028a.043.043 0 00.03.013h.21a.044.044 0 00.03-.013.043.043 0 00.012-.03l.002-.27h.283a.01.01 0 00.01-.01v-.277l-.003-.004-.004-.002a.012.012 0 00-.004-.001l-.283.002v-.254a.041.041 0 00-.011-.03.043.043 0 00-.03-.012H6.62a.01.01 0 00-.006.003zm1.489.295c-.002.001-.002.004-.002.006v.284l-.256-.001a.04.04 0 00-.028.011.04.04 0 00-.011.028v.232a.043.043 0 00.043.043h.209a.043.043 0 00.043-.043v-.27l.29-.001a.02.02 0 00.014-.006.022.022 0 00.006-.015v-.26c0-.003 0-.006-.003-.008a.012.012 0 00-.008-.003h-.29a.01.01 0 00-.007.003zm1.526.293a.037.037 0 00-.012.006.038.038 0 00-.01.025l-.002.241a.038.038 0 00.01.025.04.04 0 00.012.01.036.036 0 00.014.001l.222.002a.037.037 0 00.034-.022.036.036 0 00.002-.014l.002-.24a.037.037 0 00-.022-.033.036.036 0 00-.014-.003l-.222-.001a.037.037 0 00-.014.003zm1.799-.001a.038.038 0 00-.012.007.037.037 0 00-.01.026l-.002.24c0 .01.004.019.01.025.007.007.016.011.025.011l.224.002a.038.038 0 00.025-.01.04.04 0 00.008-.012.036.036 0 00.003-.014l.001-.24a.036.036 0 00-.01-.026.037.037 0 00-.025-.01l-.223-.001a.04.04 0 00-.014.002zm1.194-.001a.035.035 0 00-.012.007.037.037 0 00-.007.011.035.035 0 00-.003.013l-.003.244c0 .005 0 .01.003.014a.035.035 0 00.007.01.036.036 0 00.011.008c.004.002.01.003.014.003l.217.002a.06.06 0 00.043-.017.063.063 0 00.018-.044l.002-.189a.062.062 0 00-.004-.023.065.065 0 00-.056-.04l-.217-.002a.035.035 0 00-.013.003zm.606.002a.036.036 0 00-.012.006.041.041 0 00-.008.012.04.04 0 00-.003.014v.24l.001.014a.038.038 0 00.008.011.04.04 0 00.012.01.036.036 0 00.013.001l.223.002a.04.04 0 00.015-.003.037.037 0 00.022-.033l.001-.24a.037.037 0 00-.022-.033.037.037 0 00-.014-.003l-.223-.001a.035.035 0 00-.013.003zm-10.804 0a.029.029 0 00-.009.005.029.029 0 00-.006.01.027.027 0 00-.002.009v.258c0 .007.003.014.008.02a.028.028 0 00.02.007h.24a.029.029 0 00.02-.008.028.028 0 00.007-.02v-.257a.027.027 0 00-.008-.019.028.028 0 00-.008-.005.03.03 0 00-.011-.002h-.24a.03.03 0 00-.011.002zm1.191-.001a.023.023 0 00-.007.005.024.024 0 00-.004.006.025.025 0 00-.002.01l-.001.267c0 .002 0 .005.002.008a.023.023 0 00.012.013h.008l.268.001c.002 0 .005 0 .007-.002a.023.023 0 00.013-.012l.001-.008.001-.267c0-.003 0-.006-.002-.009a.022.022 0 00-.005-.006.022.022 0 00-.015-.007h-.276zm1.21 0a.022.022 0 00-.008.004.022.022 0 00-.003.006.019.019 0 00-.001.007l-.001.275c0 .002 0 .004.002.006a.018.018 0 00.01.01l.006.002h.265a.02.02 0 00.006-.005.019.019 0 00.005-.014V6.4L5.1 6.395a.019.019 0 00-.006-.004l-.007-.002H4.83a.02.02 0 00-.007 0zm1.2 0a.03.03 0 00-.01.006.035.035 0 00-.006.011.033.033 0 00-.003.012v.25c0 .008.003.017.009.022a.031.031 0 00.021.01h.234c.004 0 .008-.001.011-.003a.032.032 0 00.01-.007.032.032 0 00.01-.021v-.251a.03.03 0 00-.009-.022.03.03 0 00-.021-.008l-.234-.001a.032.032 0 00-.012.003zm1.19 0a.026.026 0 00-.007.006.027.027 0 00-.008.019v.259l.001.01a.026.026 0 00.006.007.026.026 0 00.008.006.03.03 0 00.01.002l.26.001a.026.026 0 00.019-.008.026.026 0 00.006-.007.027.027 0 00.002-.01v-.26a.027.027 0 00-.007-.019.027.027 0 00-.019-.008h-.26a.03.03 0 00-.01.002zm1.215 0a.032.032 0 00-.01.006.033.033 0 00-.009.02v.255c0 .004 0 .007.002.01a.03.03 0 00.006.01.03.03 0 00.01.006c.003.002.007.003.01.003h.237c.003 0 .007 0 .01-.002a.03.03 0 00.01-.006.03.03 0 00.006-.01.03.03 0 00.003-.01v-.254c0-.004 0-.008-.002-.012a.029.029 0 00-.006-.009.032.032 0 00-.01-.006.03.03 0 00-.01-.002l-.237-.001c-.003 0-.007 0-.01.002zm.608-.001a.042.042 0 00-.028.01.041.041 0 00-.008.014.039.039 0 00-.003.015v.233l.003.015a.04.04 0 00.009.012.04.04 0 00.012.01.04.04 0 00.015.002h.234c.005 0 .01 0 .015-.003a.04.04 0 00.013-.009.04.04 0 00.009-.012.042.042 0 00.003-.016l-.001-.232c0-.005-.001-.011-.003-.016a.04.04 0 00-.01-.013.041.041 0 00-.012-.008.04.04 0 00-.014-.003h-.234zm1.19 0l-.008.007a.031.031 0 00-.007.01.031.031 0 00-.002.012l-.001.252c0 .004 0 .008.002.012a.031.031 0 00.007.01.03.03 0 00.01.005.032.032 0 00.011.003h.235c.003 0 .008 0 .011-.002a.03.03 0 00.01-.007.031.031 0 00.006-.01.028.028 0 00.002-.01v-.253l-.001-.012-.007-.009a.03.03 0 00-.01-.006.032.032 0 00-.011-.002l-.235-.001c-.004 0-.008 0-.012.002zm.61 0a.042.042 0 00-.028.01.04.04 0 00-.012.028v.234c0 .005.002.01.004.015a.04.04 0 00.009.012.04.04 0 00.012.01.04.04 0 00.015.002h.233a.04.04 0 00.015-.003.043.043 0 00.021-.021.042.042 0 00.003-.016v-.232a.04.04 0 00-.012-.028.041.041 0 00-.012-.01.042.042 0 00-.016-.002h-.232zm1.19 0a.033.033 0 00-.01.007.033.033 0 00-.005.01c-.002.004-.003.007-.003.011v.253c0 .004 0 .008.002.012a.03.03 0 00.006.01.03.03 0 00.01.005.032.032 0 00.011.003h.235a.031.031 0 00.02-.008.03.03 0 00.007-.01.032.032 0 00.003-.011v-.253c0-.004 0-.007-.002-.01a.03.03 0 00-.006-.01.03.03 0 00-.01-.007.032.032 0 00-.012-.002l-.234-.001c-.004 0-.008 0-.012.002zm1.8 0a.032.032 0 00-.01.007.031.031 0 00-.007.01.033.033 0 00-.001.012l-.001.252.002.012a.03.03 0 00.006.01.03.03 0 00.01.005.032.032 0 00.012.003h.234c.004 0 .008 0 .012-.002a.034.034 0 00.01-.007.03.03 0 00.006-.01l.002-.01v-.253l-.001-.012-.007-.009a.032.032 0 00-.01-.006.03.03 0 00-.01-.002l-.236-.001a.03.03 0 00-.01.002zm.591 0a.035.035 0 00-.019.018.032.032 0 00-.001.013l-.002.246c0 .004 0 .009.002.013a.036.036 0 00.008.01.036.036 0 00.011.008.035.035 0 00.013.003h.21a.069.069 0 00.069-.068l.001-.174a.07.07 0 00-.02-.05.07.07 0 00-.022-.014.072.072 0 00-.026-.006l-.211-.001a.034.034 0 00-.013.003zm1.209 0a.032.032 0 00-.01.007.03.03 0 00-.007.01.03.03 0 00-.002.011v.253l.001.012a.033.033 0 00.007.01.031.031 0 00.01.005c.003.002.007.003.01.003h.235a.031.031 0 00.022-.008.032.032 0 00.006-.01.031.031 0 00.002-.011l.001-.253a.03.03 0 00-.002-.01.033.033 0 00-.006-.01.032.032 0 00-.01-.007.03.03 0 00-.011-.002l-.235-.001a.03.03 0 00-.011.002zm-4.822-.583a.023.023 0 00-.007.015l-.001.222c0 .014.005.027.014.037.01.01.023.015.037.015l.21.002a.052.052 0 00.02-.004.052.052 0 00.016-.012.054.054 0 00.011-.017.052.052 0 00.004-.02l.001-.222a.024.024 0 00-.006-.015.022.022 0 00-.015-.006l-.27-.001a.02.02 0 00-.014.006zm1.799 0a.022.022 0 00-.006.015l-.001.223c0 .013.005.027.014.036a.05.05 0 00.035.015l.211.002a.051.051 0 00.02-.004.053.053 0 00.031-.048l.001-.223a.022.022 0 00-.006-.015.023.023 0 00-.015-.006l-.269-.001a.022.022 0 00-.015.006zm1.8 0a.023.023 0 00-.008.015v.222c0 .014.005.027.014.037a.05.05 0 00.036.015l.211.002a.053.053 0 00.02-.004.054.054 0 00.027-.029.052.052 0 00.004-.02l.001-.222a.022.022 0 00-.006-.015.022.022 0 00-.015-.006l-.27-.001a.021.021 0 00-.015.006zm1.798 0a.023.023 0 00-.006.015v.222c0 .014.005.027.014.037.01.01.023.015.036.015l.21.002a.052.052 0 00.02-.004.053.053 0 00.016-.012.054.054 0 00.012-.017.052.052 0 00.004-.02v-.222a.023.023 0 00-.006-.015.022.022 0 00-.015-.006l-.27-.001a.022.022 0 00-.015.006zM8.42 5.8l-.006.003c-.002.001-.003.003-.003.006l.001.278c0 .002 0 .004.002.006a.01.01 0 00.007.003l.24-.001a.045.045 0 00.031-.016.056.056 0 00.014-.037v-.19a.06.06 0 00-.003-.021.053.053 0 00-.01-.017.05.05 0 00-.016-.011.043.043 0 00-.018-.004H8.42zm1.805.002a.022.022 0 00-.007.005.027.027 0 00-.006.007.024.024 0 00-.002.01v.247l.001.01a.025.025 0 00.006.007.023.023 0 00.007.005.027.027 0 00.01.002h.246l.01-.001a.025.025 0 00.007-.005.024.024 0 00.005-.008.024.024 0 00.002-.009v-.248l-.001-.009a.026.026 0 00-.005-.007.027.027 0 00-.017-.007l-.247-.001c-.003 0-.007 0-.01.002zm1.8 0a.027.027 0 00-.008.005.026.026 0 00-.007.016l-.001.247a.027.027 0 00.007.018.027.027 0 00.018.007h.245l.01-.001a.027.027 0 00.014-.013v-.257l-.001-.009a.024.024 0 00-.005-.007.025.025 0 00-.008-.005.023.023 0 00-.009-.002l-.246-.001c-.003 0-.007 0-.01.002zm1.8 0a.025.025 0 00-.009.005.024.024 0 00-.005.007.024.024 0 00-.001.01l-.001.247c0 .003 0 .006.002.01a.023.023 0 00.005.007.024.024 0 00.007.005.024.024 0 00.01.002h.246l.009-.001a.024.024 0 00.008-.005.024.024 0 00.005-.008.024.024 0 00.002-.009v-.248l-.001-.009a.026.026 0 00-.005-.007.025.025 0 00-.008-.005.023.023 0 00-.009-.002l-.247-.001c-.003 0-.006 0-.009.002zm1.786 0c-.001.002-.003.004-.003.007v.278a.01.01 0 00.003.006.009.009 0 00.006.003h.243a.04.04 0 00.017-.004.046.046 0 00.023-.029.065.065 0 00.004-.02v-.19a.059.059 0 00-.012-.038.042.042 0 00-.032-.015h-.243a.009.009 0 00-.006.003zm-12.007 0c-.002.002-.002.004-.002.007v.277a.01.01 0 00.003.007.009.009 0 00.005.002h.257a.061.061 0 00.033-.01c.01-.006.014-.014.014-.022V5.83c0-.004-.002-.008-.004-.012a.038.038 0 00-.01-.01.052.052 0 00-.034-.01h-.257a.01.01 0 00-.005.004zm1.213-.606a.01.01 0 00-.003.002l-.001.003a.012.012 0 00-.001.004v.285l-.292.001a.018.018 0 00-.012.005.019.019 0 00-.006.013v.29l-.276.003a.02.02 0 00-.014.005.02.02 0 00-.005.013v.248a.027.027 0 00.026.027h.254a.014.014 0 00.01-.004.014.014 0 00.004-.01l.001-.281.291-.001a.02.02 0 00.013-.006.019.019 0 00.006-.013v-.29h.256a.04.04 0 00.028-.011.038.038 0 00.01-.027v-.249l-.001-.006-.006-.002H4.82l-.004.001zm-.002.606a.01.01 0 00-.002.007v.277a.01.01 0 00.002.007.009.009 0 00.006.002h.24a.044.044 0 00.033-.015.057.057 0 00.013-.037v-.191a.057.057 0 00-.013-.038.044.044 0 00-.032-.014h-.24c-.003 0-.005 0-.007.002zm.6 0a.026.026 0 00-.008.005.024.024 0 00-.005.006.025.025 0 00-.002.01v.248l.002.01a.025.025 0 00.005.007.025.025 0 00.008.005.025.025 0 00.009.002h.264l.01-.002a.023.023 0 00.013-.012.028.028 0 000-.01v-.257a.027.027 0 00-.006-.007.023.023 0 00-.007-.005.025.025 0 00-.009-.002h-.265c-.003 0-.006 0-.009.002zm.596.002c-.003.002-.005.006-.005.01v.266c0 .004.002.007.005.01.002.002.006.005.01.005h.265c.004 0 .007-.002.01-.005s.005-.006.005-.01v-.267c0-.003-.002-.007-.005-.01a.014.014 0 00-.01-.003H6.02a.014.014 0 00-.01.004zm1.202-.002a.022.022 0 00-.007.005.022.022 0 00-.007.014l.001.253.001.008a.022.022 0 00.005.007.022.022 0 00.007.005h.278a.022.022 0 00.014-.006.022.022 0 00.007-.015L7.51 5.82l-.001-.008a.022.022 0 00-.005-.006.022.022 0 00-.007-.005L7.49 5.8h-.27a.022.022 0 00-.007.002zm.598.002a.016.016 0 00-.005.01v.266c0 .004.002.008.005.01a.015.015 0 00.01.005h.265a.015.015 0 00.01-.004.016.016 0 00.005-.01v-.267a.016.016 0 00-.005-.01.015.015 0 00-.01-.004h-.266a.015.015 0 00-.01.004zm1.197.005a.03.03 0 00-.009.02v.235c0 .008.003.016.009.022a.031.031 0 00.021.009h.252a.032.032 0 00.012-.003.03.03 0 00.01-.006.032.032 0 00.006-.01.033.033 0 00.003-.012V5.83c0-.004-.002-.007-.003-.01a.03.03 0 00-.006-.01.032.032 0 00-.01-.007.031.031 0 00-.012-.002h-.252a.03.03 0 00-.021.009zm.611-.008a.023.023 0 00-.007.005.023.023 0 00-.005.006.028.028 0 00-.002.01v.248l.001.01a.023.023 0 00.012.013.026.026 0 00.009 0l.249.002.009-.002a.024.024 0 00.008-.005.024.024 0 00.004-.008.024.024 0 00.002-.009l.001-.248c0-.003 0-.007-.002-.01a.024.024 0 00-.004-.006.025.025 0 00-.008-.005.023.023 0 00-.009-.002l-.248-.001c-.003 0-.007 0-.01.002zm3.6 0a.022.022 0 00-.013.012.027.027 0 00-.002.01v.247l.001.01a.024.024 0 00.005.007.024.024 0 00.008.005.025.025 0 00.009.002h.248l.008-.001a.024.024 0 00.008-.005.024.024 0 00.005-.008.022.022 0 00.002-.009l.001-.248c0-.003 0-.007-.002-.01a.022.022 0 00-.013-.011.024.024 0 00-.008-.002l-.248-.001c-.003 0-.006 0-.01.002zm1.8 0a.027.027 0 00-.014.013l-.001.008-.001.248c0 .003 0 .006.002.01a.026.026 0 00.005.007.026.026 0 00.016.007h.248a.027.027 0 00.017-.006.024.024 0 00.005-.008.024.024 0 00.002-.009v-.248l-.001-.009a.025.025 0 00-.005-.007.026.026 0 00-.018-.007l-.247-.001c-.003 0-.006 0-.008.002zm1.798 0a.026.026 0 00-.007.005.026.026 0 00-.007.016l-.001.248c0 .003 0 .006.002.01a.026.026 0 00.005.007.025.025 0 00.007.005.025.025 0 00.01.002h.247l.01-.001a.027.027 0 00.007-.005.026.026 0 00.007-.017v-.248l-.001-.009a.022.022 0 00-.005-.007.022.022 0 00-.008-.005.023.023 0 00-.009-.002l-.248-.001c-.003 0-.006 0-.009.002zm-5.398 0a.024.024 0 00-.008.005.022.022 0 00-.005.007.024.024 0 00-.002.01v.247l.001.01a.027.027 0 00.006.007.022.022 0 00.007.005.025.025 0 00.009.002h.249l.009-.001a.028.028 0 00.007-.006.024.024 0 00.005-.007.024.024 0 00.002-.009v-.249c0-.003 0-.006-.002-.009a.026.026 0 00-.005-.007.026.026 0 00-.007-.005l-.01-.001-.247-.001c-.003 0-.006 0-.009.002zm-.589-.605a.034.034 0 00-.013.003.033.033 0 00-.01.007.033.033 0 00-.007.01.035.035 0 00-.003.013l.002.23c0 .009.005.016.01.022.007.006.014.01.023.01l.246-.002a.033.033 0 00.013-.003.033.033 0 00.01-.007.033.033 0 00.007-.01.034.034 0 00.002-.013l-.002-.23a.032.032 0 00-.01-.022.034.034 0 00-.023-.01l-.245.002zm3.599 0a.034.034 0 00-.024.01.033.033 0 00-.008.023l.002.229a.033.033 0 00.033.033l.245-.002a.034.034 0 00.023-.01.035.035 0 00.01-.024l-.002-.227a.034.034 0 00-.01-.024.033.033 0 00-.024-.01l-.245.002zm-9.02.005a.024.024 0 00-.008.017l-.002.248c0 .006.003.011.007.015.005.005.01.007.017.007l.266.002a.023.023 0 00.015-.007.023.023 0 00.007-.015v-.25a.022.022 0 00-.005-.015.024.024 0 00-.017-.007l-.265-.002a.023.023 0 00-.016.007zm1.218-.005a.024.024 0 00-.008.005.027.027 0 00-.007.018v.245a.027.027 0 00.014.023.026.026 0 00.01.002l.245.001c.003 0 .006 0 .009-.002a.026.026 0 00.007-.006.025.025 0 00.006-.007.025.025 0 00.002-.01l.001-.245c0-.003 0-.007-.002-.01a.027.027 0 00-.013-.013.024.024 0 00-.01-.002h-.244l-.01.001zm2.38.005a.024.024 0 00-.007.017l-.001.248c0 .006.002.011.006.015.004.005.01.007.017.007l.265.002a.023.023 0 00.016-.007.023.023 0 00.007-.015l.002-.25a.023.023 0 00-.007-.015.024.024 0 00-.017-.007l-.266-.002a.023.023 0 00-.015.007zm.613-.004a.024.024 0 00-.008.005.026.026 0 00-.007.018v.245l.001.009.005.008a.026.026 0 00.018.007l.246.001c.003 0 .006 0 .009-.002a.025.025 0 00.008-.005.03.03 0 00.005-.008.025.025 0 00.002-.01l.001-.244c0-.004 0-.007-.002-.01a.027.027 0 00-.013-.013.024.024 0 00-.009-.002h-.246l-.01.001zm1.8 0a.026.026 0 00-.014.013.025.025 0 00-.002.01v.245a.027.027 0 00.007.017.026.026 0 00.018.007l.245.001a.026.026 0 00.017-.007c.003-.002.004-.005.005-.008a.024.024 0 00.002-.01l.001-.244c0-.004 0-.007-.002-.01a.024.024 0 00-.005-.008.027.027 0 00-.018-.007h-.244l-.01.001zm1.8 0l-.009.005a.024.024 0 00-.005.008.025.025 0 00-.002.01v.245l.001.009.005.008c.002.003.006.004.009.005a.024.024 0 00.009.002l.246.001c.003 0 .006 0 .008-.002.003 0 .007-.002.01-.005l.004-.008a.027.027 0 00.002-.01l.001-.244c0-.004 0-.007-.002-.01a.024.024 0 00-.005-.008l-.009-.005a.024.024 0 00-.008-.002h-.247l-.008.001zm1.799 0a.024.024 0 00-.008.005.024.024 0 00-.005.008.025.025 0 00-.002.01l-.001.245c0 .003 0 .006.002.009l.005.008a.026.026 0 00.018.007l.245.001c.003 0 .006 0 .01-.002a.025.025 0 00.007-.005.027.027 0 00.008-.018v-.244l-.001-.01a.025.025 0 00-.014-.013.026.026 0 00-.01-.002h-.245l-.01.001zm1.8 0a.027.027 0 00-.014.013.027.027 0 00-.002.01l-.001.245a.027.027 0 00.008.017.025.025 0 00.007.005.024.024 0 00.01.002l.245.001a.027.027 0 00.018-.007l.005-.008a.024.024 0 00.002-.01v-.244l-.001-.01a.024.024 0 00-.005-.008.023.023 0 00-.008-.005.026.026 0 00-.01-.002h-.246l-.009.001zm-10.802 0a.016.016 0 00-.005.002.02.02 0 00-.004.006.017.017 0 00-.001.006l-.001.263.002.005c0 .002.001.004.003.005l.005.004.006.001h.263a.016.016 0 00.01-.004l.004-.005.002-.006V5.21a.015.015 0 00-.004-.01.02.02 0 00-.006-.005.017.017 0 00-.006 0h-.268zm1.198 0a.025.025 0 00-.008.005.024.024 0 00-.005.008.023.023 0 00-.002.009v.248l.002.009a.024.024 0 00.005.006.027.027 0 00.008.006l.009.001h.265c.003 0 .006 0 .01-.002a.023.023 0 00.006-.005.027.027 0 00.006-.007v-.257l-.001-.009a.023.023 0 00-.013-.012.023.023 0 00-.009-.002h-.264l-.01.002zm.59.282a.01.01 0 00.01.01h.276a.01.01 0 00.007-.003c.001-.001.003-.003.003-.006v-.265a.02.02 0 00-.006-.014.021.021 0 00-.015-.006h-.274l-.001.284zm2.412-.278a.024.024 0 00-.007.017v.248c0 .006.002.012.007.016.004.005.01.007.016.007h.248a.024.024 0 00.016-.007.024.024 0 00.007-.016v-.248a.024.024 0 00-.007-.017.025.025 0 00-.017-.007h-.247a.024.024 0 00-.016.007zm1.807-.005a.025.025 0 00-.007.005.024.024 0 00-.005.008.024.024 0 00-.002.009l-.001.247c0 .003 0 .007.002.01a.026.026 0 00.013.012.025.025 0 00.01.002h.255l.007-.007a.027.027 0 00.006-.007.024.024 0 00.002-.01V5.22L12.3 5.21a.026.026 0 00-.013-.014.025.025 0 00-.009-.002h-.247l-.009.002zm.631-.002a.066.066 0 00-.022.004.053.053 0 00-.031.027.051.051 0 00-.005.021v.223c0 .005.004.01.008.014s.009.006.014.006h.27c.002 0 .005 0 .008-.002a.022.022 0 00.006-.005.02.02 0 00.005-.006.025.025 0 00.002-.01v-.222a.05.05 0 00-.017-.036.062.062 0 00-.041-.015l-.197.001zm1.16.007a.024.024 0 00-.006.017v.248c0 .006.002.012.007.016.004.005.01.007.016.007h.248a.024.024 0 00.017-.007.024.024 0 00.006-.016v-.248a.023.023 0 00-.006-.017.024.024 0 00-.017-.007h-.248a.024.024 0 00-.016.007zm1.8 0a.024.024 0 00-.007.017v.249c0 .006.003.011.007.015.004.005.01.007.016.007h.249a.022.022 0 00.016-.007.022.022 0 00.006-.015v-.25a.024.024 0 00-.006-.016.023.023 0 00-.016-.007h-.25a.023.023 0 00-.015.007zm.638-.007a.062.062 0 00-.04.015.055.055 0 00-.013.017.052.052 0 00-.004.02v.223c0 .005.003.01.007.014s.01.006.015.006h.27a.02.02 0 00.007-.002.025.025 0 00.008-.005c.002-.001.003-.004.004-.006a.024.024 0 00.002-.01l-.001-.222a.049.049 0 00-.017-.036.062.062 0 00-.04-.015l-.198.001zm1.162.007a.025.025 0 00-.007.018v.247c0 .006.003.012.007.016.005.005.01.007.017.007h.246a.025.025 0 00.017-.007.025.025 0 00.007-.016v-.247a.025.025 0 00-.007-.018.025.025 0 00-.017-.007h-.246a.024.024 0 00-.017.007zm-8.998-.005a.009.009 0 00-.005.005V5.483a.01.01 0 00.002.003l.003.002h.283a.01.01 0 00.003-.002l.002-.003v-.282l-.002-.003-.003-.002a.012.012 0 00-.004 0h-.279zM5.408 4.6a.034.034 0 00-.01.023v.28l-.272.001a.02.02 0 00-.015.006.02.02 0 00-.006.015v.26c0 .003.001.006.003.008a.012.012 0 00.008.003h.278a.01.01 0 00.002-.003c.001 0 .002-.001.002-.003a.01.01 0 00.001-.003v-.284l.284-.002a.03.03 0 00.02-.008.03.03 0 00.009-.02V4.62a.032.032 0 00-.01-.021.033.033 0 00-.022-.01h-.248a.034.034 0 00-.024.01zm1.229-.007a.048.048 0 00-.015.01.043.043 0 00-.009.013.042.042 0 00-.004.016l.001.27h-.29a.021.021 0 00-.015.006c-.004.004-.005.01-.005.015v.264c0 .002 0 .005.002.006a.01.01 0 00.007.003h.293a.01.01 0 00.006-.003c.002-.001.002-.004.002-.006V4.9h.258c.01 0 .02-.003.027-.01a.037.037 0 00.01-.026v-.233a.044.044 0 00-.044-.043h-.209c-.005 0-.01 0-.015.003zm1.18.009a.04.04 0 00-.012.028V4.9L7.52 4.9l-.004.001a.01.01 0 00-.003.002l-.002.004a.011.011 0 00-.001.004v.279a.01.01 0 00.003.003c0 .001.001.002.003.002l.004.001h.284v-.294l.25.001a.045.045 0 00.045-.045V4.63a.04.04 0 00-.04-.04h-.216a.04.04 0 00-.028.012zm1.194 0a.045.045 0 00-.013.032v.27h-.273a.021.021 0 00-.015.006.02.02 0 00-.006.015v.26c0 .003 0 .006.003.008.002.002.006.003.009.003h.272a.01.01 0 00.01-.01v-.283h.28a.032.032 0 00.023-.01.032.032 0 00.01-.022v-.226a.056.056 0 00-.017-.04.056.056 0 00-.04-.015h-.212a.044.044 0 00-.031.013zM10.81 4.6a.04.04 0 00-.012.028l-.001.233c0 .01.003.021.01.029a.04.04 0 00.029.01l.233.002c.01 0 .021-.004.029-.011a.04.04 0 00.01-.028l.002-.234a.04.04 0 00-.011-.027.039.039 0 00-.028-.012l-.234-.001c-.01 0-.02.004-.027.01zm-5.987-.01a.02.02 0 00-.006.005.024.024 0 00-.005.007.02.02 0 000 .006l-.001.273a.022.022 0 00.012.018.02.02 0 00.007.001l.255.001a.022.022 0 00.008-.002.021.021 0 00.007-.003.021.021 0 00.004-.007V4.88l.001-.272a.022.022 0 00-.005-.013l-.006-.005-.008-.001-.255-.001a.021.021 0 00-.008.002zm1.203 0a.034.034 0 00-.01.008.035.035 0 00-.007.01.035.035 0 00-.003.013l-.001.247.003.012a.034.034 0 00.017.018.034.034 0 00.013.002l.229.001c.004 0 .008 0 .012-.002a.035.035 0 00.011-.007.036.036 0 00.008-.011.033.033 0 00.002-.012v-.247L6.3 4.61a.035.035 0 00-.019-.018.032.032 0 00-.011-.001l-.23-.001c-.004 0-.009 0-.013.002zm1.192 0a.03.03 0 00-.01.007.03.03 0 00-.006.01.032.032 0 00-.003.011v.253a.033.033 0 00.008.02.032.032 0 00.01.007.03.03 0 00.01.002l.254.001a.03.03 0 00.011-.002.032.032 0 00.01-.006l.007-.01a.031.031 0 00.002-.01v-.254l-.001-.012a.033.033 0 00-.007-.01.031.031 0 00-.02-.007l-.254-.001c-.003 0-.008 0-.011.002zm1.205.002a.023.023 0 00-.007.005.02.02 0 00-.004.007.02.02 0 00-.002.007v.27a.021.021 0 00.007.015.023.023 0 00.007.004.021.021 0 00.008.001h.252c.002 0 .005 0 .007-.002a.022.022 0 00.007-.003.026.026 0 00.005-.008l.002-.008V4.61l-.003-.008c0-.003-.002-.005-.004-.007l-.007-.004a.025.025 0 00-.008-.002H8.43a.023.023 0 00-.008.002zm1.205-.001a.036.036 0 00-.02.02.036.036 0 00-.003.013l-.001.24a.037.037 0 00.036.036l.222.001a.037.037 0 00.036-.036l.002-.24a.038.038 0 00-.01-.025.037.037 0 00-.026-.011l-.222-.001a.038.038 0 00-.014.003zm.6 0a.033.033 0 00-.01.008.03.03 0 00-.006.01c-.002.003-.003.006-.003.01v.252l.003.012a.03.03 0 00.006.01.032.032 0 00.01.006.032.032 0 00.011.002h.235a.031.031 0 00.021-.008.031.031 0 00.009-.022V4.62a.03.03 0 00-.009-.02.032.032 0 00-.021-.01h-.235a.033.033 0 00-.012.003zm1.199 0a.04.04 0 00-.02.018.04.04 0 00-.003.015v.24c0 .009.002.019.01.026.006.006.015.01.024.01l.224.001c.005 0 .01 0 .014-.003a.036.036 0 00.011-.006.037.037 0 00.011-.026l.001-.24a.036.036 0 00-.01-.025.037.037 0 00-.025-.011l-.223-.002a.04.04 0 00-.014.003zm.612-.001a.03.03 0 00-.021.009.03.03 0 00-.01.021v.252c0 .004.002.007.004.01a.03.03 0 00.006.01.032.032 0 00.01.007.032.032 0 00.011.002h.234a.03.03 0 00.03-.03V4.62c0-.004 0-.008-.002-.012a.031.031 0 00-.007-.01.03.03 0 00-.01-.005.032.032 0 00-.011-.003h-.234zm.571.012a.046.046 0 00-.013.032l-.001.22c0 .013.005.024.013.033.009.008.02.013.033.013l.22.001a.045.045 0 00.033-.012.046.046 0 00.013-.033l.001-.22a.046.046 0 00-.014-.032.046.046 0 00-.032-.014l-.22-.001a.046.046 0 00-.033.013zm.617-.011a.039.039 0 00-.02.018.04.04 0 00-.003.015l-.002.24c0 .009.004.019.01.026.008.006.017.01.026.01l.223.001c.005 0 .01 0 .014-.003a.037.037 0 00.011-.006.037.037 0 00.011-.026l.002-.24a.036.036 0 00-.01-.025.036.036 0 00-.026-.011l-.223-.002a.037.037 0 00-.013.003z\"></path>",
  "tiiuae": "<path d=\"M11.098 7.563H4.75V9.77h1.77v6.668h2.807V9.77h1.77V7.563zM14.812 7.563h-2.807v8.875h2.807V7.563zM19.433 7.563h-2.807v8.875h2.807V7.563z\"></path><path d=\"M12 24v-1.055c3.01 0 5.613-1.079 7.737-3.208 2.123-2.13 3.209-4.727 3.209-7.737 0-3.009-1.08-5.607-3.209-7.736-2.128-2.13-4.732-3.21-7.736-3.21V0c3.294 0 6.148 1.184 8.482 3.518C22.817 5.852 24 8.706 24 12c0 3.295-1.183 6.155-3.518 8.483C18.147 22.811 15.3 24 12.001 24z\"></path>",
  "sakanaai": "<path d=\"M15.568 3.02c2.621-.149 5.368.572 7.88 1.323.455.136.642.493.511.962-.425 1.516-.763 3.077-1.34 4.545a17.1 17.1 0 0 1-6.447 7.982c-1.461.975-3.224 1.864-4.747 2.784-.774.431-1.528.91-2.313 1.32-.301.158-.741.006-.912-.278a.75.75 0 0 1-.082-.572c.126-.468 1.603-1.182 2.066-1.448l3.579-2.058c-1.09-1.631-2.457-2.584-4.184-3.438-.644 2.639-2.597 4.942-4.872 6.37q-.066.045-.135.084a.863.863 0 0 1-1.136-.295c-.141-.225.04-.672.253-.794 2.31-1.324 3.771-3.218 4.552-5.757-1.557-.467-3.522-.362-5.072.091-.833.244-1.463.574-2.23.953a.71.71 0 0 1-.8-.278c-.626-.937 1.02-1.5 1.699-1.763a10.94 10.94 0 0 1 6.684-.427c.16-1.959-.05-3.54-.89-5.333-.818.47-5.133 3.08-5.6 3.14A.73.73 0 0 1 1.5 9.98a.7.7 0 0 1-.263-.484.78.78 0 0 1 .181-.558c.297-.33 2.11-1.277 2.616-1.566 4.122-2.362 6.6-4.11 11.533-4.351M8.89 6.223c.921 1.992 1.411 4.3.989 6.484 2.027.813 3.96 2.242 5.13 4.107l.477-.309c2.955-2.1 4.873-4.56 6.052-8.024.332-.974.533-1.999.832-2.969-2.234-.589-4.6-1.284-6.955-1.063-2.413.164-4.356.675-6.525 1.774\"></path>",
  "ai21labs": "<path d=\"M6.47 17l-.367-1.189H2.718L2.35 17H0l3.398-9.789h2.026L8.864 17H6.47zm-2.052-6.993l-1.17 4.028H5.56l-1.142-4.028zm4.707-2.796h2.23V17h-2.23V7.211zM11.955 15c.1-.483.277-.946.524-1.37.214-.359.482-.68.795-.951.32-.273.658-.52 1.013-.741.28-.168.54-.33.781-.483.222-.14.433-.296.632-.468.172-.148.317-.325.428-.525.107-.199.16-.423.157-.65 0-.392-.104-.674-.313-.846a1.176 1.176 0 00-.775-.259 1.207 1.207 0 00-.863.329c-.231.219-.347.585-.347 1.098H11.8a3.387 3.387 0 01.224-1.245c.146-.377.371-.716.66-.993.306-.29.667-.514 1.06-.657A4.04 4.04 0 0115.183 7c.42-.002.84.057 1.244.175.376.107.73.287 1.04.531.305.246.55.562.714.923.185.419.275.875.265 1.335.005.39-.084.774-.259 1.12-.167.328-.38.63-.632.894-.246.259-.517.49-.808.693-.29.2-.554.37-.789.51-.326.224-.596.417-.809.58a3.872 3.872 0 00-.51.455 1.229 1.229 0 00-.265.434 1.633 1.633 0 00-.074.517h4.078V17h-6.606a9.24 9.24 0 01.183-2zM18.8 8.93a5.05 5.05 0 001.135-.105c.25-.049.484-.156.686-.314.163-.139.28-.324.34-.532.068-.25.1-.51.095-.77H23V17h-2.243v-6.475H18.8V8.93z\"></path>",
  "arcee-ai": "<path d=\"M13.236 2.377L2.751 20.493H0L11.863 0l1.373 2.377zm3.554 6.156l-9.606 11.96H4.13L15.511 6.32l1.279 2.212zm6.908 11.96H14.05l8.406-2.151 1.242 2.15zm-3.42-5.922l-7.843 5.92H8.482l10.597-7.997 1.2 2.077z\"></path>",
  "comfy-org": "<path d=\"M5.485 23.76c-.568 0-1.026-.207-1.325-.598-.307-.402-.387-.964-.22-1.54l.672-2.315a.605.605 0 00-.1-.536.622.622 0 00-.494-.243H2.085c-.568 0-1.026-.207-1.325-.598-.307-.403-.387-.964-.22-1.54l2.31-7.917.255-.87c.343-1.18 1.592-2.14 2.786-2.14h2.313c.276 0 .519-.18.595-.442l.764-2.633C9.906 1.208 11.155.249 12.35.249l4.945-.008h3.62c.568 0 1.027.206 1.325.597.307.402.387.964.22 1.54l-1.035 3.566c-.343 1.178-1.593 2.137-2.787 2.137l-4.956.01H11.37a.618.618 0 00-.594.441l-1.928 6.604a.605.605 0 00.1.537c.118.153.3.243.495.243l3.275-.006h3.61c.568 0 1.026.206 1.325.598.307.402.387.964.22 1.54l-1.036 3.565c-.342 1.179-1.592 2.138-2.786 2.138l-4.957.01h-3.61z\"></path>",
  "xai-org": "<path d=\"M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z\"></path>",
  "lgai-exaone": "<path d=\"M12 0a12 12 0 110 24 12 12 0 010-24zm7.167 19.18a10.082 10.082 0 002.971-7.169v-.548l-.499.002h-6.68v1.12h6.038l-.002.034a9.038 9.038 0 01-8.993 8.41 8.957 8.957 0 01-6.375-2.642 8.963 8.963 0 01-2.64-6.376c0-2.406.939-4.67 2.64-6.373A8.961 8.961 0 0112 2.998l.572.007V1.882l-.57-.006A10.15 10.15 0 001.864 12.01c0 2.708 1.055 5.253 2.97 7.17A10.078 10.078 0 0012 22.15a10.08 10.08 0 007.171-2.97m-6.6-2.942V6.657h-1.14v10.705h3.529v-1.123H12.57zM9.704 8.183a1.533 1.533 0 10-3.067-.01 1.533 1.533 0 003.067.01z\"></path>",
};
// Original gold drawings for accounts whose usable official symbol was not
// available at this size. These are not copies of company logos, and they
// are not a claim of trademark clearance. The account name stays visible.
const originalPublisherMarks = {
  "alpha-vllm": "M12 3.2 20.5 20h-3.3l-1.6-3.6H8.4L6.8 20H3.5zm0 5.2-2.4 5.4h4.8z",
  "alphaedge-ai": "M3.5 19.5h4.2v-4.2h4.2V11h4.2V6.8H20v-3H13.2v4.2H9v4.3H4.8v4.2H3.5z",
  "ampixa": "M3 11h2.2v2H3zm3.2-4h2.2v10H6.2zm3.2-3h2.2v16H9.4zm3.2 2h2.2v12h-2.2zm3.2 3h2.2v6h-2.2zm3.2-1.5h2.2v9H19z",
  "aryn": "M4 4h16v16H4zm2.2 2.2v11.6h11.6V6.2zM8 8.2h8v1.8H8zm0 3.4h8v1.8H8zm0 3.4h5.4v1.8H8z",
  "baselabs": "M9 3h6v2h-1.2v4.1l4.8 8.2A2.4 2.4 0 0 1 16.5 21h-9a2.4 2.4 0 0 1-2.1-3.7l4.8-8.2V5H9zm2.4 2v4.6L8.2 15h7.6l-3.2-5.4V5z",
  "ecogpt": "M19.5 4.5c-7.2.4-12.4 4.2-13.6 10.2-.5 2.4.2 4.4 1.8 5.6 3.8-5.2 7.2-7.6 11.2-9.1-3.3 2.4-6.1 5.4-8.6 9.6 6.6.6 10.6-4.2 9.2-16.3z",
  "embeddedllm": "M8 3h2v3H8zm6 0h2v3h-2zM8 18h2v3H8zm6 0h2v3h-2zM3 8h3v2H3zm0 6h3v2H3zm15-6h3v2h-3zm0 6h3v2h-3zM7 7h10v10H7zm2.2 2.2v5.6h5.6V9.2z",
  "flagrelease": "M5 3h2.2v18H5zm3.4 1.2h10.2l-2.4 4 2.4 4H8.4z",
  "indexteam": "M4 4h11v3H4zm0 5h16v3H4zm0 5h13v3H4zm0 5h8v2H4z",
  "kaitchup": "M4 5.5c2.4-1 4.8-1 7 0v13c-2.2-1-4.6-1-7 0zm9 0c2.2-1 4.6-1 7 0v13c-2.4-1-4.8-1-7 0z",
  "kibokolabs": "M5 6.2c1.4-2.2 3.2-3.2 4.4-2.2.6.5.8 1.3.6 2.1 1.2-.4 2.8-.4 4 0-.2-.8 0-1.6.6-2.1 1.2-1 3 0 4.4 2.2 1.2 1.8 1.6 4.2 1.2 6.4-.6 3.6-3.4 6.2-8.2 6.2S5.4 16.2 4.8 12.6C4.4 10.4 4.8 8 5 6.2zm3.6 5.2c.7 0 1.2-.6 1.2-1.3S9.3 8.8 8.6 8.8s-1.2.6-1.2 1.3.5 1.3 1.2 1.3zm6.8 0c.7 0 1.2-.6 1.2-1.3s-.5-1.3-1.2-1.3-1.2.6-1.2 1.3.5 1.3 1.2 1.3zM9.2 15.1c.8.6 1.7.9 2.8.9s2-.3 2.8-.9l-1-1.3c-.5.4-1.1.6-1.8.6s-1.3-.2-1.8-.6z",
  "kredor": "M9 4.5h6a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3h-1.2L12 19.2 10.2 15.5H9a3 3 0 0 1-3-3v-5a3 3 0 0 1 3-3zm1.2 4.2v1.8h3.6V8.7zm0 3.2v1.8h5.2v-1.8z",
  "marqo": "M10.5 3a7.5 7.5 0 1 0 4.6 13.4l4.2 4.2 1.8-1.8-4.2-4.2A7.5 7.5 0 0 0 10.5 3zm0 2.4a5.1 5.1 0 1 1 0 10.2 5.1 5.1 0 0 1 0-10.2zM8.2 10.4h4.6v1.8H8.2z",
  "morbidcorp": "M6 3h12v18l-6-3.2L6 21zm2.2 2.2v12.2l3.8-2 3.8 2V5.2z",
  "myzy-ai": "M4 10v4h2.4l3.2 3.2V6.8L6.4 10zm8.2-2.4a5 5 0 0 1 0 8.8l-1.1-1.6a3.1 3.1 0 0 0 0-5.6zm2.4-2.6a8.2 8.2 0 0 1 0 14l-1.1-1.6a6.3 6.3 0 0 0 0-10.8z",
  "neuml": "M12 3.2a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8zM5 15.2a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8zm14 0a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8zM11.1 7.6l-4.4 7.2 1.7 1 4.4-7.2zm1.8 0-1.7 1 4.4 7.2 1.7-1zM7.4 17.2h9.2v2H7.4z",
  "raxcore-dev": "M12 2.5 20 7v10l-8 4.5L4 17V7zm0 2.6L6.2 8.2v7.6L12 18.9l5.8-3.1V8.2zM12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z",
  "rinna": "M4 5.5h16v10.2h-6.2L9 20v-4.3H4zm2.2 2.2v5.8h4.2V16l2.6-2.3h4.8V7.7z",
  "sbintuitions": "M12 3.2c.4 3.8 2.2 5.6 6 6-3.8.4-5.6 2.2-6 6-.4-3.8-2.2-5.6-6-6 3.8-.4 5.6-2.2 6-6zM18.2 15.2c.2 1.6.9 2.3 2.5 2.5-1.6.2-2.3.9-2.5 2.5-.2-1.6-.9-2.3-2.5-2.5 1.6-.2 2.3-.9 2.5-2.5z",
  "sfumato-ai": "M7.5 18.5c-2.4 0-4-1.6-4-3.6 0-1.8 1.2-3.2 3-3.6C6.8 8.4 9.2 6.5 12 6.5c2.2 0 4.1 1.2 5 3.1 2 .3 3.5 1.9 3.5 4 0 2.3-1.8 4.1-4.2 4.1H7.5zm.2-2.2h8.4c1.2 0 2.1-.8 2.1-1.9s-.9-2-2.2-2h-.8l-.3-.8A3.3 3.3 0 0 0 12 8.7c-1.7 0-3.1 1.2-3.4 2.8l-.2 1.1-1.1.1c-1 .1-1.7.8-1.7 1.7 0 1 .8 1.9 2.1 1.9z",
  "thinkingmachines": "M4 18.5h16v2H4zM6 16V9h3v7zm4.5 0V5h3v11zm4.5 0v-5h3v5zM5 7.2 8.2 4l1.4 1.4L6.4 8.6z",
  "timegravity": "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 2.2a6.8 6.8 0 1 1 0 13.6 6.8 6.8 0 0 1 0-13.6zM11 7h2v5.2l3.4 2-1 1.7L11 13.2z",
  "videosdk-live": "M3.5 7h11.2v10H3.5zm12.6 2.2 4.4-2.4v10.4l-4.4-2.4z",
  "vidore": "M4 5h16v14H4zm2.2 2.2v9.6h11.6V7.2zM12 8.4c2.6 0 4.6 1.6 5.4 3.6-.8 2-2.8 3.6-5.4 3.6S7.4 14 6.6 12c.8-2 2.8-3.6 5.4-3.6zm0 1.8a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z",
  "warlaxz": "M3.5 5.5h7.2c1.2 0 2.2.5 2.8 1.3.6-.8 1.6-1.3 2.8-1.3h4.2v13.2h-4.4c-1 0-1.8.3-2.6.9-.8-.6-1.6-.9-2.6-.9H3.5zm2.2 2.2v9.4h3.4c.8 0 1.5.2 2.1.6V8.4c-.6-.4-1.3-.7-2.1-.7zm7.2.7v9.3c.6-.4 1.3-.6 2.1-.6h3.3V7.7h-3.1c-.8 0-1.5.3-2.3.7z",
  "yitutech": "M4 4h3.2l4.8 7.2L16.8 4H20l-6.6 9.4V20h-2.8v-6.6z",
};
// Original gold monograms for catalogue publisher accounts that still had
// the neutral mark. The letters come from the account name already shown
// beside the mark. These are not copies of company logos, and they are not
// a claim of affiliation, permission or trademark clearance.
const originalAccountMarks = new Set([
  "0bserverx",
  "0ppxnhximxr",
  "0xsero",
  "0xsojalsec",
  "1-800-bad-code",
  "1aurent",
  "1of2",
  "2point5p",
  "3mper0rr",
  "7dragons",
  "abacusai",
  "abelzimba",
  "abenzerps",
  "abhisheke203",
  "abiray",
  "abusedcookies",
  "ace-step",
  "acrastt",
  "adamcodd",
  "adamkarvonen",
  "adpretko",
  "aeala",
  "aeon-7",
  "aeona",
  "aetherwiing",
  "agentionai",
  "agents-course",
  "ahotrod",
  "ai-sage",
  "ai4bharat",
  "aimeri",
  "airesearch",
  "aj9o9",
  "akahsizrr",
  "aktor-lab",
  "albert",
  "alefiury",
  "alesha-pro",
  "alissonerdx",
  "allalong8afterall",
  "allura-org",
  "almanach",
  "alogotron",
  "alpindale",
  "alsgyu",
  "amanpriyanshu",
  "amu",
  "amunchet",
  "andrewzhukowskii",
  "anesnt2026",
  "anthracite-org",
  "antirez",
  "anuragshas",
  "aratako",
  "arcinstitute",
  "arpii21",
  "arunavaonly",
  "asadujjaman-emon",
  "ash-eriga",
  "asymptomatik",
  "aubmindlab",
  "audio-cpp",
  "aungmoonlord",
  "aurore-reveil",
  "austin-starks",
  "austism",
  "autisticaf",
  "autogluon",
  "axiomofmind",
  "aynkader",
  "baekpica",
  "bahushruth",
  "banyohavlusu23",
  "bartowski",
  "bearzi",
  "beer-gut-boomer",
  "bennydaball",
  "benthecarman",
  "bertholomus",
  "bgub",
  "bigscience",
  "bingsu",
  "biohub",
  "birder-project",
  "bisoye",
  "bitcoinismoral",
  "bkai-foundation-models",
  "black-ink-guild",
  "blackfrost-ai",
  "blanchefort",
  "blearyhope",
  "bltx96",
  "bluuwhale",
  "boapps",
  "bobmcoy",
  "boldingbuilds",
  "boltzgen",
  "breezedeus",
  "bronya-rand",
  "brucethemoose",
  "bruhzwater",
  "bsc-lt",
  "bullerwins",
  "calderaai",
  "calebescobedo",
  "cambash23",
  "cambridgeltl",
  "carbon225",
  "cardamonnl",
  "cardiffnlp",
  "carypalmer",
  "casual-autopsy",
  "catplusplus",
  "ccp6",
  "ccssne",
  "cdiamond",
  "cgato",
  "chaitanyaapex98",
  "chaoticneutrals",
  "chargoddard",
  "chatrlabs",
  "chavinlo",
  "chenxie95",
  "chenyumo",
  "chiakelvin",
  "chimingw",
  "cidas",
  "circlestone-labs",
  "city96",
  "cl-nagoya",
  "classla",
  "codacus",
  "coder3101",
  "cointegrated",
  "colbert-ir",
  "cole-denesik-dev4411",
  "comethrusws",
  "comfyanonymous",
  "comodoro",
  "compvis",
  "concedo",
  "conceptcountry",
  "convaiinnovations",
  "cookieshake",
  "corxlabs",
  "crestf411",
  "cross-encoder",
  "crownelius",
  "csarron",
  "cyberharem",
  "d0ublec",
  "da-z",
  "daekeun-ml",
  "danielhanchen",
  "danny-dasilva",
  "danteliu",
  "darioooooo0o",
  "darkartsforge",
  "dascim",
  "dataifyresearch",
  "dattoad",
  "davidau",
  "davidondrej",
  "davlan",
  "dbmdz",
  "dccuchile",
  "dealignai",
  "deeokay",
  "deepchem",
  "deepdml",
  "deepnarra",
  "deepphill",
  "deepvk",
  "deer-sec",
  "depth-anything",
  "developerjeremylive",
  "diarizeapp",
  "digitous",
  "dima806",
  "dingdust",
  "disillusioned",
  "distil-whisper",
  "distilbert",
  "docling-project",
  "doctor-shotgun",
  "dongfangshuo",
  "dongnhdev",
  "drbaph",
  "dreadpoor",
  "dreamingdodo",
  "drowzeys",
  "ds198799david",
  "dslim",
  "dunnbc22",
  "dymoo",
  "e-mimic",
  "eas00000n",
  "ebfio",
  "eddiegulay",
  "efficient-large-model",
  "ehartford",
  "eleutherai",
  "elinas",
  "elkulako",
  "emilyalsentzer",
  "empero-ai",
  "emrecan",
  "entropicengine",
  "essacheez",
  "est4ever",
  "eternity0126",
  "eva-unit-01",
  "facebookai",
  "fakhrijongkeng12",
  "fbaldassarri",
  "fblgit",
  "fermionresearch",
  "ferrariedhgs",
  "finiteautomata",
  "firworks",
  "flair",
  "flarerebellion",
  "flaukowski",
  "florian862-art",
  "fluffykaeloky",
  "fremycompany",
  "froggeric",
  "gabrielcosi",
  "gagan3012",
  "galilai-group",
  "gbuzhf",
  "ggerganov",
  "gguf-org",
  "giacomoarienti",
  "gigant",
  "gittensor-model-hub",
  "goekdeniz-guelmez",
  "goldhub",
  "google-bert",
  "google-t5",
  "goorogoro13",
  "gopika2233",
  "gouki510",
  "gptware",
  "griffio",
  "griko",
  "grimlee",
  "groundingpi",
  "gryphe",
  "gsai-ml",
  "gufo-org",
  "guitaripod",
  "gvs",
  "h94",
  "hafsteinn",
  "hakl36",
  "hakurei",
  "halee9",
  "hamishivi",
  "handy-computer",
  "hangglidersrule",
  "harness-hub",
  "harveenchadha",
  "hastagaras",
  "hauhaucs",
  "helsinki-nlp",
  "henk717",
  "heonsung",
  "herimor",
  "hexgrad",
  "hfl",
  "hikari07jp",
  "hikaridawn",
  "himitsui",
  "hoangtran223",
  "hriko15",
  "huangdffs",
  "hubertsiuzdak",
  "hugger111",
  "huggingfacetb",
  "huggingtweets",
  "huihui-ai",
  "huihui_ai",
  "hustvl",
  "hutubros-lab",
  "hyper-ai",
  "idea-research",
  "ifm",
  "iiiorg",
  "iitolstykh",
  "ilyagusev",
  "imvladikon",
  "inclusionai",
  "incmodel3",
  "indhic-ai",
  "indonesian-nlp",
  "inflatebot",
  "infosave",
  "intervitens",
  "intfloat",
  "isilicon",
  "ista-daslab",
  "isvalorum",
  "j-hartmann",
  "jackrong",
  "jaesunghuh",
  "jakevin",
  "janadasroor",
  "jaredpalmer",
  "jaybyte",
  "jc-builds",
  "jebcarter",
  "jesdga",
  "jglowa",
  "jhgan",
  "jhu-clsp",
  "jhughes2112",
  "jobcher",
  "jonatasgrosman",
  "jonathancoletti",
  "jonathandinu",
  "jondurbin",
  "joshuaswarren",
  "jphn2k15",
  "jstarks",
  "jundot",
  "k2-fsa",
  "kamilpyc",
  "kanakjr",
  "kandinskylab",
  "katythecutie",
  "kaushikvira",
  "kblab",
  "kentskooking",
  "keremberke",
  "kha-white",
  "khalsuu",
  "kidaa",
  "kijai",
  "kikansha-tomasu",
  "kineticforge",
  "kingabzpro",
  "kingjones777",
  "kingnish",
  "kiwimaker",
  "kldzj",
  "klpeng",
  "knifeayumu",
  "koboldai",
  "kojima-lab",
  "koreapeter",
  "kouhxp",
  "koyomi010",
  "kresnik",
  "kreuzzelg",
  "ku-nlp",
  "kujirachan",
  "kvcache-ai",
  "kyutai",
  "kyx0r",
  "laion",
  "larryvrh",
  "launchmetrics",
  "lava123456",
  "leo97",
  "leok7v",
  "leventct",
  "lfcc",
  "lightx2v",
  "liheyoung",
  "litert-community",
  "lizpreciatior",
  "lk3-5opb48xb",
  "llava-hf",
  "lllyasviel",
  "llm-jp",
  "llmfan46",
  "lmstudio-community",
  "local-inference-lab",
  "locutusque",
  "lodestones",
  "loetmacht",
  "longtermrisk",
  "lpfchan",
  "lpiccinelli",
  "lucyknada",
  "luffythefox",
  "lukaskremla",
  "lukejacob2023",
  "lukey03",
  "lumineresearch",
  "lvwerra",
  "lxyuan",
  "lykon",
  "m-a-p",
  "machineelves",
  "machinez",
  "mack-williams",
  "mahmoudashraf",
  "mannix-ita",
  "maple728",
  "marcjoni",
  "marcus230",
  "marinaraspaghetti",
  "marsupialai",
  "martin-ha",
  "master-is-six",
  "mathieu-thomas-josset",
  "mattmdjaga",
  "mattshumer",
  "mayradai",
  "maziyarpanahi",
  "mcg-221",
  "mcg-nju",
  "mcgill-nlp",
  "medico",
  "medismera",
  "mesmertech",
  "mflux-community",
  "mia-ailab",
  "milanlproc",
  "mingguksky",
  "minhah",
  "minishlab",
  "mit",
  "mixture88",
  "mjm4dl",
  "mlabonne",
  "mlx-community",
  "monologg",
  "moritzlaurer",
  "morsetechlab",
  "mpoyraz",
  "mradermacher",
  "mrfakename",
  "mrkinglollipop",
  "mrm8488",
  "mtgv",
  "mudler",
  "mugunth123",
  "munekazu",
  "mungert",
  "muxodious",
  "mykolal",
  "naklecha",
  "nanbeige",
  "nandakishorm",
  "naphula",
  "nbailab",
  "ncbi",
  "nd911",
  "neoquasar",
  "nerkyor",
  "neuralbioinfo",
  "neuralmind",
  "neurlang",
  "nevermore9898",
  "neversleep",
  "newfiespooke",
  "nguyenvulebinh",
  "nimbz",
  "nlpai-lab",
  "nlptown",
  "noctrex",
  "nomadai22",
  "nomeyslf",
  "non123",
  "norquinal",
  "nostrbuild",
  "nothingiisreal",
  "nurke",
  "nyxkrage",
  "obi",
  "obliteratus",
  "oddthegreat",
  "oliviarossi",
  "omersaidd",
  "one-rl-to-see-them-all",
  "onecxi",
  "onnx-community",
  "onnxmodelzoo",
  "open-world-agents",
  "openaccess-ai-collective",
  "openai-community",
  "openasr",
  "openassistant",
  "openbmb",
  "openeurollm",
  "opengvlab",
  "openmed",
  "openmoss-team",
  "openmuq",
  "openuncensored",
  "openvoiceos-model-exports",
  "orenguteng",
  "os-software",
  "ostris",
  "owlexterminator",
  "paperscarecrow",
  "papluca",
  "parasiticrogue",
  "parkyunmin",
  "parler-tts",
  "parveshiiii",
  "patrickjohncyh",
  "pearsonkyle",
  "peasantsmith",
  "peculiar-ragdoll",
  "pekingu",
  "pengsonal",
  "phr00t",
  "piecrust",
  "pinocookie",
  "pjain001",
  "pku-alignment",
  "plaguekind",
  "plant313",
  "pnnbao-ump",
  "pocketdoc",
  "prajjwal1",
  "pretrainbench",
  "prithivida",
  "prithivmlmods",
  "procreations",
  "prometheus04",
  "prompthero",
  "prosusai",
  "purpleyoba",
  "pygmalionai",
  "pysentimiento",
  "qcri",
  "qualiaadmin",
  "quantfactory",
  "quantstack",
  "quanttrio",
  "quasar-qat",
  "quat3rnion",
  "quimmedes",
  "r0b0tlab",
  "raghav-singhal",
  "raphtlw",
  "rapid-mlx",
  "rawcell",
  "razzzhf",
  "readyart",
  "realrebelai",
  "reaperdoesntknow",
  "rekody",
  "relic-studios",
  "reliquaryforge",
  "ressl",
  "rexwang8",
  "rffrft",
  "rhine-ai",
  "rizvandwiki",
  "rnosov",
  "roadtonowhere",
  "roostercogburn77",
  "rwb-ai",
  "saattrupdan",
  "sahilmahendrakar",
  "saidutta69",
  "sakamakismile",
  "sakurallm",
  "samlowe",
  "samuel77",
  "samuelcardillo",
  "samuelchristlie",
  "sanasol2008",
  "sanjiwatsuki",
  "santhoshsathish94",
  "sao10k",
  "sauers",
  "sc117",
  "scarletdeath",
  "sdadas",
  "segment-any-text",
  "sehyo",
  "senku21x",
  "senseable",
  "sentence-transformers",
  "sentence-transformers-testing",
  "sentinel7",
  "sercetexam9",
  "sergiogmn",
  "sg161222",
  "sh0ck0r",
  "shi-labs",
  "shibing624",
  "shinmegamiboson",
  "sibbers",
  "sicarius-prototyping",
  "sicariussicariistuff",
  "siraxe",
  "skytanks",
  "sliderforthewin",
  "slprl",
  "smalinin",
  "smartpy",
  "smilingwolf",
  "smith42",
  "snunlp",
  "sofilyzia",
  "solory",
  "solsticeaifoundry",
  "sometimesanotion",
  "sophosympatheia",
  "soumyarupsarkar",
  "speechbrain",
  "spinochenza",
  "spk1337",
  "sri2000us",
  "sshleifer",
  "stable-diffusion-v1-5",
  "stanfordaimi",
  "stanfordnlp",
  "starvla",
  "state-spaces",
  "steadysurfdom",
  "steelskull",
  "strangerguardhf",
  "strata-engine",
  "studioyebisu-ship-it",
  "sudoingx",
  "sulabhkatiyar",
  "sulphurai",
  "superb",
  "surasan",
  "surya00-1",
  "swiss-ai",
  "swivid",
  "sydelora",
  "synthetic0x",
  "t6833vu4",
  "tachyphylaxis",
  "tahadouaji",
  "tanushgolwala",
  "tarek07",
  "tau",
  "tavtav",
  "tazmannner",
  "te-sla",
  "teenydroid",
  "teezee",
  "tehvenom",
  "teknium",
  "tellang",
  "tencentbac",
  "tensorfold",
  "teo-bou",
  "teskeslab",
  "thaitea",
  "thangla01",
  "theainerd",
  "thebi11iona1re",
  "thedrummer",
  "thenlper",
  "theskullery",
  "theycallmeloki",
  "thireus",
  "thompson7i",
  "thudm",
  "thundron",
  "tiger-lab",
  "timkond",
  "timm",
  "timpal0l",
  "tinyllama",
  "tohoku-nlp",
  "tongyi-mai",
  "tostai",
  "trevorjs",
  "trohrbaugh",
  "trustsafeai",
  "tuanna08go",
  "tudor-iustin22",
  "turboderp",
  "twolven",
  "uchihamadara",
  "ukisai",
  "ultimateintent",
  "umairrkhn",
  "umm-maybe",
  "undi95",
  "upc-rps-xlr",
  "usyd-community",
  "uzer4509",
  "v0l",
  "vcruz305",
  "veedy",
  "viddexa",
  "vikhyatk",
  "vishaltiwari2019",
  "vllm-sr",
  "voideclipseai",
  "vortex5",
  "vovanphuc",
  "vumichien",
  "w11wo",
  "wahtastic",
  "walmart-the-bag",
  "wanghekai",
  "warmbloodaban",
  "warriormama777",
  "warshanks",
  "wavecut",
  "webmp3",
  "wertz6969",
  "whereisai",
  "wtdcode",
  "wushuang98",
  "wxli318",
  "xbgoose",
  "xenova",
  "xinsir",
  "xlabs-ai",
  "xtools-at",
  "xwin-lm",
  "xxvoidsxx",
  "xxx777xxxasd",
  "yamatazen",
  "yanauto",
  "yaoxunji",
  "yeh-cycraft",
  "yehor",
  "yikuan8",
  "yileneko",
  "yiyanghkust",
  "yl4579",
  "ynklab",
  "yuhuili",
  "yuxinlu1",
  "yuyu1015",
  "yyfz233",
  "z-lab",
  "zephel01",
  "zerofata",
  "zeromodels",
  "zhengpeng7",
  "zhihan1996",
  "zhy26399",
]);
function originalAccountMark(owner) {
  const parts = owner.replace(/[_./]+/g, '-').split('-').filter(Boolean);
  const chars = [];
  if (parts.length >= 2) {
    for (const part of parts) {
      const ch = [...part].find(c => /[a-z0-9]/i.test(c));
      if (ch) chars.push(ch.toUpperCase());
      if (chars.length === 2) break;
    }
  } else {
    for (const ch of owner) {
      if (/[a-z0-9]/i.test(ch)) chars.push(ch.toUpperCase());
      if (chars.length === 2) break;
    }
  }
  const label = (chars.join('') || '?').replace(/[&<>"']/g, '');
  let hash = 2166136261;
  for (const ch of owner) { hash ^= ch.charCodeAt(0); hash = Math.imul(hash, 16777619) >>> 0; }
  const frame = hash % 2 === 0
    ? '<circle cx="12" cy="12" r="9.4" fill="none" stroke="currentColor" stroke-width="1.5"/>'
    : '<rect x="2.6" y="2.6" width="18.8" height="18.8" rx="4.2" fill="none" stroke="currentColor" stroke-width="1.5"/>';
  return '<svg class="publisher-mark" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">'+frame+'<text x="12" y="15.6" text-anchor="middle" font-size="8.6" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-weight="700">'+label+'</text></svg>';
}
function publisherMark(repo) {
  let owner = String(repo).split('/')[0].toLowerCase();
  if (owner === 'ibm-research') owner = 'ibm-granite';
  if (owner === 'huggingfacefw') owner = 'huggingface';
  if (owner === 'huggingfaceh4' || owner === 'huggingfaceswarms' || owner === 'hf-internal-testing') owner = 'huggingface';
  if (owner === 'wan-ai') owner = 'alibaba-nlp';
  if (owner === 'funaudiollm') owner = 'alibaba-nlp';
  if (owner === 'bytedance-seed') owner = 'bytedance';
  if (owner === 'amazon-fmr') owner = 'amazon';
  if (owner === 'poolside') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-poolside"></span></span>';
  if (owner === 'ggml-org') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-ggml"></span></span>';
  if (owner === 'amazon') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-aws"></span></span>';
  if (owner === 'nomic-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-nomic"></span></span>';
  if (owner === 'atomicchat') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-atomic"></span></span>';
  if (owner === 'systran') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-systran"></span></span>';
  if (owner === 'deepset') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-deepset"></span></span>';
  if (owner === 'zyphra') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-zyphra"></span></span>';
  if (owner === 'bosonai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-boson"></span></span>';
  if (owner === 'pyannote') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-pyannote"></span></span>';
  if (owner === 'prism-ml') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-prism"></span></span>';
  if (owner === 'falconsai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-falcons"></span></span>';
  if (owner === 'weightspacelabs') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-weightspace"></span></span>';
  if (owner === 'radixark') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-radixark"></span></span>';
  if (owner === 'circulus') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-circulus"></span></span>';
  if (owner === 'maya-research') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-maya"></span></span>';
  if (owner === 'nokeepai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-nokeep"></span></span>';
  if (owner === 'blackfrost-research') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-blackfrost"></span></span>';
  if (owner === 'abliterant') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-abliterant"></span></span>';
  if (owner === 'ornith-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-ornith-ai"></span></span>';
  if (owner === 'loyalai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-loyalai"></span></span>';
  if (owner === 'resembleai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-resembleai"></span></span>';
  if (owner === 'audeering') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-audeering"></span></span>';
  if (owner === 'cactus-compute') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-cactus-compute"></span></span>';
  if (owner === 'freepik') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-freepik"></span></span>';
  if (owner === 'resolvo-cloud') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-resolvo-cloud"></span></span>';
  if (owner === 'answerdotai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-answerdotai"></span></span>';
  if (owner === 'audio8') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-audio8"></span></span>';
  if (owner === 'gradium') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-gradium"></span></span>';
  if (owner === 'higurashi-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-higurashi-ai"></span></span>';
  if (owner === 'latitudegames') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-latitudegames"></span></span>';
  if (owner === 'nari-labs') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-nari-labs"></span></span>';
  if (owner === 'openagents') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-openagents"></span></span>';
  if (owner === 'speridlabs') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-speridlabs"></span></span>';
  if (owner === 'steelmanlabs') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-steelmanlabs"></span></span>';
  if (owner === 'turintech') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-turintech"></span></span>';
  if (owner === 'argmaxinc') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-argmaxinc"></span></span>';
  if (owner === 'arliai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-arliai"></span></span>';
  if (owner === 'breezeblue') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-breezeblue"></span></span>';
  if (owner === 'caveman-so') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-caveman-so"></span></span>';
  if (owner === 'cyankiwi') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-cyankiwi"></span></span>';
  if (owner === 'datalab-to') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-datalab-to"></span></span>';
  if (owner === 'ego-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-ego-ai"></span></span>';
  if (owner === 'fastino') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-fastino"></span></span>';
  if (owner === 'lightonai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-lightonai"></span></span>';
  if (owner === 'mixedbread-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-mixedbread-ai"></span></span>';
  if (owner === 'moonmath-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-moonmath-ai"></span></span>';
  if (owner === 'moonshine-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-moonshine-ai"></span></span>';
  if (owner === 'oracomputing') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-oracomputing"></span></span>';
  if (owner === 'xylolabs') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-xylolabs"></span></span>';
  if (owner === 'zabibutechnika') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-zabibutechnika"></span></span>';
  if (owner === 'adventists-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-adventists-ai"></span></span>';
  if (owner === 'ai-coustics') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-ai-coustics"></span></span>';
  if (owner === 'aldrise') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-aldrise"></span></span>';
  if (owner === 'babelscape') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-babelscape"></span></span>';
  if (owner === 'bottlecapai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-bottlecapai"></span></span>';
  if (owner === 'byteshape') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-byteshape"></span></span>';
  if (owner === 'dexmal') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-dexmal"></span></span>';
  if (owner === 'divergentlabs') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-divergentlabs"></span></span>';
  if (owner === 'dreamlike-art') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-dreamlike-art"></span></span>';
  if (owner === 'fashn-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-fashn-ai"></span></span>';
  if (owner === 'fixie-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-fixie-ai"></span></span>';
  if (owner === 'fluxions') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-fluxions"></span></span>';
  if (owner === 'hindsight-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-hindsight-ai"></span></span>';
  if (owner === 'incoai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-incoai"></span></span>';
  if (owner === 'juneoai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-juneoai"></span></span>';
  if (owner === 'kittenml') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-kittenml"></span></span>';
  if (owner === 'kreflux-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-kreflux-ai"></span></span>';
  if (owner === 'libertaidai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-libertaidai"></span></span>';
  if (owner === 'lyber-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-lyber-ai"></span></span>';
  if (owner === 'magnitudedev') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-magnitudedev"></span></span>';
  if (owner === 'maincode') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-maincode"></span></span>';
  if (owner === 'mobiuslabsgmbh') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-mobiuslabsgmbh"></span></span>';
  if (owner === 'nanonets') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-nanonets"></span></span>';
  if (owner === 'playht') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-playht"></span></span>';
  if (owner === 'pramallc') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-pramallc"></span></span>';
  if (owner === 'primeintellect') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-primeintellect"></span></span>';
  if (owner === 'protectai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-protectai"></span></span>';
  if (owner === 'sarvamai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-sarvamai"></span></span>';
  if (owner === 'scubalabs') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-scubalabs"></span></span>';
  if (owner === 'sesame') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-sesame"></span></span>';
  if (owner === 'software-mansion') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-software-mansion"></span></span>';
  if (owner === 'synaptics') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-synaptics"></span></span>';
  if (owner === 't-tech') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-t-tech"></span></span>';
  if (owner === 'third-intelligence') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-third-intelligence"></span></span>';
  if (owner === 'trymirai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-trymirai"></span></span>';
  if (owner === 'twitter') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-twitter"></span></span>';
  if (owner === 'typhoon-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-typhoon-ai"></span></span>';
  if (owner === 'voyageai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-voyageai"></span></span>';
  if (owner === 'xhtoken') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-xhtoken"></span></span>';
  if (owner === 'zed-industries') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-zed-industries"></span></span>';
  if (owner === 'zeroentropy') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-zeroentropy"></span></span>';
  if (owner === 'nativ-community') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-nativ-community"></span></span>';
  if (owner === 'playgroundai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-playgroundai"></span></span>';
  if (owner === 'orcarouter') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-orcarouter"></span></span>';
  if (owner === 'weareapexcreators') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-weareapexcreators"></span></span>';
  if (owner === 'aesoteric') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-aesoteric"></span></span>';
  if (owner === 'ioteverythin') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-ioteverythin"></span></span>';
  if (owner === 'mesolitica') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-mesolitica"></span></span>';
  if (owner === 'second-state') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-second-state"></span></span>';
  if (owner === 'machinepulseai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-machinepulseai"></span></span>';
  if (owner === 'generalreasoning') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-generalreasoning"></span></span>';
  if (owner === 'spellbreak') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-spellbreak"></span></span>';
  if (owner === 'charactr') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-charactr"></span></span>';
  if (owner === 'h2oai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-h2oai"></span></span>';
  if (owner === 'cartesia-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-cartesia-ai"></span></span>';
  if (owner === 'sabicap') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-sabicap"></span></span>';
  if (owner === 'nx-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-nx-ai"></span></span>';
  if (owner === 'prior-labs') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-prior-labs"></span></span>';
  if (owner === 'servicenow-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-servicenow-ai"></span></span>';
  if (owner === 'titanml') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-titanml"></span></span>';
  if (owner === '3daigc') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-3daigc"></span></span>';
  if (owner === 'ace-music') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-ace-music"></span></span>';
  if (owner === 'diffbot') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-diffbot"></span></span>';
  if (owner === 'sandflow') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-sandflow"></span></span>';
  if (owner === 'solstice-ai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-solstice-ai"></span></span>';
  if (owner === 'syzygyresearch') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-syzygyresearch"></span></span>';
  if (owner === 'datasocietyco') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-datasocietyco"></span></span>';
  if (owner === 'vectara') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-vectara"></span></span>';
  if (owner === 'inworld') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-inworld"></span></span>';
  if (owner === 'angelslim') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-angelslim"></span></span>';
  if (owner === 'taylorai') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-taylorai"></span></span>';
  if (owner === 'tap-m') return '<span class="publisher-mark" aria-hidden="true"><span class="publisher-mask publisher-tap-m"></span></span>';
  if (owner === 'kannaka') return '<svg class="publisher-mark" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M3 12c2.2-5 4.4-5 6.6 0s4.4 5 6.6 0 4.4-5 6.6 0"/></svg>';
  if (Object.hasOwn(originalPublisherMarks, owner)) return '<svg class="publisher-mark" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd"><path d="'+originalPublisherMarks[owner]+'"/></svg>';
  if (originalAccountMarks.has(owner)) return originalAccountMark(owner);
  if (Object.hasOwn(lobePublisherMarks, owner)) return '<svg class="publisher-mark" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd">'+lobePublisherMarks[owner]+'</svg>';
  const filled = Object.hasOwn(filledPublisherMarks, owner);
  const shape = filled ? filledPublisherMarks[owner] : Object.hasOwn(publisherMarks, owner) ? publisherMarks[owner] : 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM8 12h8M12 8v8';
  return '<svg class="publisher-mark" aria-hidden="true" viewBox="0 0 24 24" fill="'+(filled?'currentColor':'none')+'" stroke="'+(filled?'none':'currentColor')+'" stroke-linejoin="round" stroke-width="2"><path d="'+shape+'"/></svg>';
}
// Decorative signal bars beside a reported seed count, as in the approved
// reference. Missing counts (a dash) and zero get no symbol, so the mark never
// suggests activity that was not reported. The number stays the text.
const seedSignal = n => Number.isSafeInteger(n) && n > 0 ? '<svg class="seed-signal" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20v-3m5 3v-8m5 8V7m5 13V3"/></svg>' : '';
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
  const sources = [...new Set((item.sites || []).map(s=>s.site).filter(Boolean).map(label))];
  const action = item.magnet ? openButton(item.magnet,repo,true)+copyButton(item.magnet,'Copy magnet',repo,true) :
    (item.sites?.length ? torrentAction(item,repo) : '–');
  const slash=repo.indexOf('/');
  const account=slash<0 ? repo : repo.slice(0,slash+1);
  const modelName=slash<0 ? '' : repo.slice(slash+1);
  const identity='<span class="repo-label"><span class="repo-owner">'+esc(account)+'</span>'+
    '<span class="repo-tail">'+esc(modelName)+'</span></span>';
  return `<tr class="entry">
    <td class="identity" data-col="Model"><a class="disclose" data-repo="${esc(repo)}" title="${esc(repo)}"${baseline} href="${esc(link)}">${publisherMark(repo)}${identity}</a>
    ${sources.length ? '<small class="publisher-meta" title="'+esc((usesTotals?'Lead pack · ':'')+sources.join(' · '))+'">'+(usesTotals?'Lead pack · ':'')+sources.map(esc).join(' · ')+'</small>' : ''}
    ${item.matchingPacks?'<small class="scope">Matching torrents</small>':''}</td>
    <td data-col="Format">${esc(item.format || '–')}${item.quant ? '<small>'+esc(item.quant)+'</small>' : ''}${usesTotals && (item.format || item.quant) ? '<small>Lead pack</small>' : ''}</td>
    <td data-col="Downloads">${count(item.downloads)}</td>
    <td data-col="Size">${esc((usesTotals?sizeRange:bytes(item.sizeBytes)) || '–')}${usesTotals && size && item.partialSizes ? '<small>Known sizes</small>' : ''}</td>
    <td data-col="Seeders">${seedSignal(usesTotals?item.reportedSeeds:seeders)}${count(usesTotals?item.reportedSeeds:seeders)}${usesTotals ? countNote(item) : stale ? '<small class="old">Stale</small>' : text?'<small class="alert">'+text+'</small>':''}${trendText}</td>
    <td data-col="Leechers">${count(usesTotals?item.reportedLeechers:leechers)}${usesTotals && item.partialLeechers && item.reportedLeechers != null ? '<small>Partial</small>' : ''}</td>
    ${risk ? '<td data-col="Days at risk" title="Consecutive days at two seeders or fewer">'+count(item.streak)+'<span class="sr"> days at risk</span><span class="sr"> at two seeders or fewer</span></td>' : ''}
    <td data-col="Get torrent">${action}</td><td data-col="Watch">${watchButton(repo)}</td>
    </tr>`;
}
const narrow=matchMedia('(max-width:680px)');
function sizeControls() {
  if (view==='browse') el('q').placeholder='Model, owner or hash';
}
for (const id of ['toggleFilters','toggleTools']) {
  const button=el(id);
  const panel=el(button.getAttribute('aria-controls'));
  button.onclick=(event)=>{
    panel.hidden=!panel.hidden;
    button.setAttribute('aria-expanded',String(!panel.hidden));
    // The filters appear below the results heading, not beside this button.
    // Keyboard users should land on the first field rather than tab past
    // Search, Refresh and Sort after opening the panel.
    if (id==='toggleFilters' && !panel.hidden && event.detail===0) {
      panel.querySelector('select, input, button')?.focus();
    }
  };
  if (id==='toggleFilters') document.addEventListener('keydown',event=>{
    if (event.key==='Escape' && !panel.hidden) {
      event.preventDefault();
      panel.hidden=true;
      button.setAttribute('aria-expanded','false');
      button.focus();
    }
  });
}
narrow.addEventListener('change',sizeControls);
sizeControls();
if (view === 'model') el('results').insertAdjacentHTML('afterbegin',publisherMark(model));
const layoutGroup = el('layoutGroup');
if (worth || sourcesView || view === 'model') layoutGroup.hidden = true;
for (const name of ['List','Grid']) {
  el('layout'+name).addEventListener('click', () => {
    el('out').classList.toggle('grid-layout', name === 'Grid');
    el('layoutList').setAttribute('aria-pressed', String(name === 'List'));
    el('layoutGrid').setAttribute('aria-pressed', String(name === 'Grid'));
  });
}

// ---- Worth saving: Pirate Face's picks, this site's layout ----
function renderWorth() {
  const {sections,meta}=data;
  const pf='https://pirateface.co/';
  const getTorrent=r => r.magnet ? openButton(r.magnet,r.repo,true)+copyButton(r.magnet,'Copy magnet',r.repo,true) :
    r.gated ? '<a class="btn" href="'+esc(pf+r.repo)+'" rel="noopener" aria-label="Licence for '+esc(r.repo)+'">Licence</a>' :
    linkOrText(pf+r.repo, 'View on Pirate Face','btn');
  const cells=(r,cellsIn) => '<tr>'+cellsIn.map(cell =>
    '<td'+(cell.col==='Model'?' class="identity"':'')+' data-col="'+esc(cell.col)+'">'+cell.html+'</td>').join('')+'</tr>';
  // These links are built locally from an encoded repository name. Remote URLs
  // still go through safeHref.
  const model=r => '<a class="disclose" href="/model/'+encodeURIComponent(r.repo)+'">'+publisherMark(r.repo)+'<span>'+esc(r.name || r.repo)+'</span></a>';
  const tables=[
    {key:'historic',title:'Historic models',sr:'Pirate Face\'s historic shortlist',
      credit:'Shortlist by Pirate Face, read from their Worth rescuing page every cycle.',
      head:['Model','Downloads','Size','Seeders','Get torrent','Rate'],
      row:r=>cells(r,[
        {col:'Model',html:model(r)+(r.rank != null ? '<small>Rank '+count(r.rank)+(r.score != null ? ' · Index '+esc(String(Math.round(r.score*10)/10)) : '')+'</small>' : '')+(r.downloading != null ? '<small>'+count(r.downloading)+' downloading</small>' : '')},
        {col:'Downloads',html:count(r.downloads)},
        {col:'Size',html:esc(bytes(r.sizeBytes) || '–')},
        {col:'Seeders',html:seedSignal(r.seeders)+count(r.seeders)},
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
        {col:'Seeders',html:seedSignal(r.seeders)+count(r.seeders)},
        {col:'Get torrent',html:getTorrent(r)},
        {col:'Rate',html:voteCell(r.repo,r.votes)}])},
    {key:'needs',title:'Needs seeders',sr:'Models being downloaded with no seeders',
      credit:'Models people are downloading with no seeders, listed by Pirate Face.',
      head:['Model','Downloads','Size','Seeders','Get torrent','Rate'],
      row:r=>cells(r,[
        {col:'Model',html:model(r)+(r.rank != null ? '<small>Rank '+count(r.rank)+(r.score != null ? ' · Index '+esc(String(Math.round(r.score*10)/10)) : '')+'</small>' : '')+(r.downloading != null ? '<small>'+count(r.downloading)+' downloading</small>' : '')},
        {col:'Downloads',html:count(r.downloads)},
        {col:'Size',html:esc(bytes(r.sizeBytes) || '–')},
        {col:'Seeders',html:seedSignal(r.seeders)+count(r.seeders)},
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
  const keep=pendingSaved[id] ?? select.value;
  const wanted=[['',anyLabel],...values.map(v=>[v,v]),['unknown','Unknown']];
  // A filtered facet response may omit the selected value. Keep it available
  // so a later filter change cannot silently discard the user's choice.
  if (keep && !wanted.some(([value])=>value===keep)) wanted.splice(1,0,[keep,keep]);
  const current=[...select.options].map(o=>o.value);
  if (current.join('\n')===wanted.map(w=>w[0]).join('\n')) {
    if (pendingSaved[id]!=null) { select.value=keep; delete pendingSaved[id]; }
    return;
  }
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
    next.savedRanking?'Showing results from the last update. Counts are historical.':'',
    next.snapshotFallback?'Rating totals, viewing ranks, related versions and live history are unavailable in saved results.':'',
    next.degraded?(next.snapshotFallback?'Showing saved reports.':'Refresh unavailable. Showing saved reports.'):'',
  ].filter(Boolean).join(' ');
}

function renderSources(next) {
  const pings=new Map((next.pings || []).map(p=>[p.name,p]));
  const states={
    healthy:['✓','Answered last check'], partial:['◐','Partial'], offline:['×','No answer'], unchecked:['·','Unchecked'],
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
      '</dl><a href="/?source='+encodeURIComponent(s.site)+'" aria-label="Browse '+esc(label(s.site))+'">Browse this source</a></details></th>'+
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
    next.degraded?'Refresh currently unavailable':'Updates daily',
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
    '<details><summary>Coverage and refresh schedule</summary><p>Checks target daily. Each site updates at its own pace. Pirate Face checks known served torrents in batches; other packs and new models are sampled over multiple updates. Older unchecked listings keep their last observation. The tracker check covers independently listed public hashes.</p>'+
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
  const defaultSort=el('sort').options?.[0];
  if (defaultSort && view==='browse') defaultSort.textContent=data.snapshotFallback && !query ? 'Most reported seeds (saved data)' : query ? 'Relevance' : 'Most viewed';
  if (data.formats) fillFacets('format','Any format',data.formats);
  if (data.licenses) fillFacets('license','Any licence',data.licenses);
  if (data.quants) fillFacets('quant','Any quant',data.quants);
  const onlyWatched=el('watched').checked;
  const shown=(items||[]).filter(item=>!onlyWatched || isWatched(item));
  const usesTotals=!risk && !popular && (shown.length===0 || shown.every(item=>item.reportedSeeds!==undefined));
  syncWatchButtons();
  el('status').textContent=onlyWatched ? count(shown.length)+' watched on this page'
    : total ? count(total)+(total===1?' model':' models') : 'No matches';
  // The approved reference titles the unfiltered Browse list "All models" and a
  // narrowed list "Results", with the match count in a badge beside it.
  const badge=el('resultsCount');
  if (badge && view==='browse') {
    const narrowed=Boolean(query || onlyWatched || CONTROLS.some(id=>id!=='sort' && el(id).value));
    el('results').textContent=narrowed ? 'Results' : 'All models';
    const badgeCount=onlyWatched ? shown.length : total;
    badge.hidden=!Number.isSafeInteger(badgeCount);
    badge.innerHTML=badge.hidden ? '' : count(badgeCount)+'<span class="sr"> '+(badgeCount===1?'model':'models')+'</span>';
  }

  const active=CONTROLS.filter(id=>id!=='sort' && el(id).value).length;
  const filterButton=el('toggleFilters');
  const filterLabel=filterButton.querySelector?.('.filter-label');
  (filterLabel||filterButton).textContent='Filters'+(active?' ('+active+')' : '');
  el('toggleTools').textContent=onlyWatched?'Watched only · Export':'Watchlist & export';
  el('reset').hidden=!(active || el('sort').value || query || onlyWatched);
  const notice=el('sourceNotice');
  const delayed=(sources||[]).filter(s=>!['worthsaving','mistral','atomicchat'].includes(s.site) && s.state && s.state!=='healthy');
  notice.hidden=!delayed.length;
  notice.textContent=count(delayed.length)+(delayed.length===1?' source delayed':' sources delayed');
  notice.className=delayed.some(s=>s.state==='offline')?'ping offline':
    delayed.some(s=>s.state==='partial')?'ping partial':'ping unchecked';
  el('intro').innerHTML=popular ? (data.savedRanking ? 'Ranked by activity at the last saved update.' : 'Ranked by activity from one recent torrent report.') :
    risk ? (data.savedRanking?'Based on reports from the six hours before the last update.':el('availability').value==='low'?'One or two seeds observed in six hours.':introServed) :
    view==='browse' ? (homeRisk!=null && !query ? '<a href="/at-risk">'+count(homeRisk)+' '+(homeRisk===1?'model is':'models are')+
      ' at risk at the last update</a> &middot; seeders welcome' : '') :
    introServed;
  el('intro').innerHTML+=' <span class="count-note">'+(usesTotals?'Seeders add reported counts across torrents and sources; the same seeder can appear more than once.':risk?'Seeders are from the at-risk torrent.':'Seeders are from the leading torrent.')+' Downloads are shown where available.</span>';
  const head=['Model','Format','Downloads','Size','Seeders','Leechers',...(risk?['Days at risk']:[]),'Get torrent','Watch','Rate']
    .map(name=>'<th scope="col" data-col="'+esc(name)+'">'+esc(name)+'</th>').join('');
  el('out').innerHTML=total && shown.length ? '<div class="pick"><table class="model-list"><caption class="sr">Models. Choose a model to compare its torrents. A dash means unknown. Seeders are '+(usesTotals?'summed reports':'from the leading torrent')+'.</caption><thead><tr>'+head+'</tr></thead><tbody>'+shown.map(item=>row(item,usesTotals)).join('')+'</tbody></table></div>' :
    '<p class="empty">'+(onlyWatched?'No watched models on this page.':popular && !query && !active && !el('sort').value
      ? 'No recent torrent activity is available to rank right now.'
      : 'No models match. Try a shorter name or reset the filters. '+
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
  if (document.body?.dataset?.visitorWrites === 'disabled' || document.documentElement?.dataset?.visitorWrites === 'disabled') return;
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
      minSize:toBytes(el('sizeMin').value),maxSize:toBytes(el('sizeMax').value),page:pn>1?pn:''})) {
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
    browserUrl.delete('minSize');
    browserUrl.delete('maxSize');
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
    el('status').textContent=data?'Showing previous results':'Catalogue unavailable';
    el('refresh').textContent='Retry';
    el('warning').textContent=data?'Showing the previous results. Select Retry.':'The saved catalogue could not load. Select Retry.';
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
  if (view==='model' || worth || sourcesView) { location.assign('/?q='+encodeURIComponent(term)); return; }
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
  if (!repo || seenViews.has(repo) || document.body?.dataset?.visitorWrites === 'disabled' || document.documentElement?.dataset?.visitorWrites === 'disabled') return;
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
    el('status').textContent=modelItem?'Showing previous results':'Catalogue unavailable';
    el('refresh').textContent='Retry';
    el('warning').textContent=modelItem?'Showing the previous results. Select Retry.':'The saved catalogue could not load. Select Retry.';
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
