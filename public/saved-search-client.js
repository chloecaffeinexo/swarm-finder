// Interactive saved-catalogue controls. The edition builder supplies the search engine.
(() => {
  const body = document.body;
  const form = document.getElementById('sf-search-form');
  const results = document.getElementById('sf-results');
  if (!form || !results) return;
  const status = document.getElementById('sf-search-status');
  const pagination = document.getElementById('sf-pagination');
  const retry = document.getElementById('sf-retry');
  const extra = document.getElementById('sf-extra');
  const view = body.dataset.view || 'browse';
  const editionId = body.dataset.editionId;
  const recovery = body.dataset.recovery === 'true';
  const indexUrl = body.dataset.searchIndex;
  const GiB = 1073741824;
  const filters = ['q','source','availability','owner','format','license','quant','hash','minSeeders','sizeMin','sizeMax','minSize','maxSize'];
  let worker = null, localRuntime = null, loadingRuntime = null;
  let sequence = 0;
  let current = new URLSearchParams(location.search);
  const pending = new Map(), shards = new Map();
  const initialResults = results.innerHTML;

  function el(tag, text, attrs = {}) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = String(text);
    for (const [k,v] of Object.entries(attrs)) {
      if (v != null) node.setAttribute(k, String(v));
    }
    return node;
  }
  function readSet(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || '[]');
      return new Set(Array.isArray(value) ? value.filter(x => typeof x === 'string') : []);
    } catch { return new Set(); }
  }
  function bytes(n) {
    if (!Number.isFinite(n) || n <= 0) return '—';
    const units = ['B','KB','MB','GB','TB'];
    let i=0;
    while (n >= 1024 && i < units.length-1) { n /= 1024; i++; }
    return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
  }
  function modelUrl(repo) {
    return '/model/' + String(repo).split('/').map(s => encodeURIComponent(s.replace(/[^a-zA-Z0-9._-]/g,'_'))).join('/') + '/';
  }
  function safeUrl(value, magnet=false) {
    if (typeof value !== 'string') return null;
    if (magnet) return /^magnet:\?/i.test(value) ? value : null;
    try {
      const u = new URL(value, location.href);
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
    } catch { return null; }
  }
  function link(text, href, external=false) {
    return el('a', text, external ? {href, rel:'noopener'} : {href});
  }
  function resetRuntime() {
    if (worker) worker.terminate();
    worker = null;
    localRuntime = null;
    loadingRuntime = null;
    for (const p of pending.values()) p.reject(new Error('Search stopped'));
    pending.clear();
  }
  function loadLocalRuntime() {
    if (window.SFSavedSearchRuntime) {
      localRuntime = window.SFSavedSearchRuntime.create();
      return Promise.resolve();
    }
    return new Promise((resolve,reject) => {
      const script = el('script', null, {src:body.dataset.searchRuntime});
      script.onload = () => {
        try {
          localRuntime = window.SFSavedSearchRuntime.create();
          resolve();
        } catch(e) { reject(e); }
      };
      script.onerror = () => { script.remove(); reject(new Error('Could not load search')); };
      document.head.append(script);
    });
  }
  function ensureRuntime() {
    if (loadingRuntime) return loadingRuntime;
    loadingRuntime = (async () => {
      if (typeof Worker === 'function') {
        try {
          worker = new Worker(body.dataset.searchRuntime);
          worker.onmessage = ({data}) => {
            const p = pending.get(data.id);
            if (!p) return;
            pending.delete(data.id);
            if (data.ok) p.resolve(data.result);
            else p.reject(new Error(data.error || 'Search failed'));
          };
          worker.onerror = event => {
            event.preventDefault();
            const active = [...pending.values()];
            pending.clear();
            if (worker) worker.terminate();
            worker = null;
            loadLocalRuntime().then(async () => {
              for (const p of active) {
                try { p.resolve(await localRuntime(p.message)); }
                catch(e) { p.reject(e); }
              }
            }).catch(e => { for (const p of active) p.reject(e); });
          };
          return;
        } catch { worker = null; }
      }
      await loadLocalRuntime();
    })();
    return loadingRuntime;
  }
  function sizeBytes(v) {
    if (v == null || v === '') return '';
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * GiB) : '';
  }
  function queryFrom(params) {
    const q = {view, page:Math.max(1, Math.floor(Number(params.get('page')) || 1)), limit:50};
    for (const key of filters) {
      const v = params.get(key);
      if (v) q[key] = key === 'q' ? v.trim() : v;
    }
    if (params.has('sizeMin')) q.minSize = sizeBytes(params.get('sizeMin'));
    if (params.has('sizeMax')) q.maxSize = sizeBytes(params.get('sizeMax'));
    delete q.sizeMin; delete q.sizeMax;
    const sort = params.get('sort') || '';
    const [key,dir] = sort.split('.');
    if (key) {
      q.sort = key;
      q.dir = dir || params.get('dir') || (key === 'repo' || key === 'minSizeBytes' ? 'asc' : 'desc');
    }
    return q;
  }
  async function ask(params) {
    if (location.protocol === 'file:') throw new Error('Serve this saved edition with an HTTP server to use search');
    await ensureRuntime();
    const message = {
      id:++sequence,
      url:indexUrl,
      editionId,
      sha256:body.dataset.searchSha256,
      query:queryFrom(params),
      watched:params.get('watched') === '1'
        ? {repos:[...readSet('sf-watch')], packs:[...readSet('sf-watch-packs')]}
        : null
    };
    if (localRuntime && !worker) return localRuntime(message);
    return new Promise((resolve,reject) => {
      pending.set(message.id,{resolve,reject,message});
      worker.postMessage(message);
    });
  }
  function setControl(id,value) {
    const input = form.elements.namedItem(id);
    if (!input) return;
    if (input.tagName === 'SELECT' && value && ![...input.options].some(o => o.value === value)) {
      input.add(new Option(value,value));
    }
    if (input.type === 'checkbox') input.checked = value === '1';
    else input.value = value || '';
  }
  function showControls() {
    for (const key of ['q','source','availability','owner','format','license','quant','hash','minSeeders','sizeMin','sizeMax','sort','watched']) {
      let value = current.get(key) || '';
      if ((key === 'sizeMin' || key === 'sizeMax') && !current.has(key)) {
        const api = current.get(key === 'sizeMin' ? 'minSize' : 'maxSize');
        if (api) value = String(Number(api)/GiB);
      }
      if (key === 'sort' && value && !value.includes('.')) {
        value += '.' + (current.get('dir') || (value === 'repo' || value === 'minSizeBytes' ? 'asc' : 'desc'));
      }
      setControl(key,value);
    }
  }
  function writeHistory(params, replace=false) {
    const qs = params.toString();
    try {
      history[replace ? 'replaceState' : 'pushState'](history.state,'',location.pathname + (qs ? '?'+qs : '') + location.hash);
    } catch { /* File and embedded readers may disallow history changes. */ }
  }
  function loadShard(sid) {
    if (!/^[a-f0-9]+$/.test(String(sid))) return Promise.reject(new Error('Invalid model data'));
    if (!shards.has(sid)) {
      const url = '/data/models/'+sid+'.json?edition='+encodeURIComponent(editionId);
      const p = fetch(url).then(async res => {
        if (!res.ok) throw new Error('Model details unavailable');
        const data = await res.json();
        if (data.editionId !== editionId) throw new Error('The catalogue has changed. Reload the page to see the latest edition.');
        return data;
      }).catch(e => { shards.delete(sid); throw e; });
      shards.set(sid,p);
    }
    return shards.get(sid);
  }
  function findModel(data,repo) {
    if (data.models && Object.prototype.hasOwnProperty.call(data.models,repo)) return data.models[repo];
    return null;
  }
  async function copyText(text, button) {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch {
      window.prompt('Copy this text',text);
    }
  }
  function packContent(item, model) {
    const fragment = document.createDocumentFragment();
    if (!model || !model.packs?.length) {
      fragment.append(el('p','No download details are available for this model.'));
      return fragment;
    }
    const list = el('ul');
    const packs = [...model.packs];
    packs.sort((a,b) => Number(b.hash && b.hash === item.hash) - Number(a.hash && a.hash === item.hash));
    for (const p of packs) {
      const li = el('li');
      const label = [p.quant || p.spec || 'Default',p.format,bytes(p.sizeBytes),
        p.seeders == null ? 'Seeders unknown' : `${p.seeders} seeders`].filter(x => x && x !== '—').join(' · ');
      li.append(el('span',label+' '));
      if (p.gated) {
        const source = safeUrl(p.sourceUrl);
        if (source) li.append(link('Accept licence at source',source,true));
        else li.append(el('span','Licence acceptance required at source'));
      } else {
        const magnet = safeUrl(p.magnet,true);
        if (magnet) {
          li.append(link('Magnet',magnet),document.createTextNode(' '));
          const copy = el('button','Copy magnet',{type:'button',class:'sf-small','aria-label':`Copy magnet for ${item.repo}`});
          copy.addEventListener('click',()=>copyText(magnet,copy));
          li.append(copy);
        } else {
          const source = safeUrl(p.sourceUrl);
          if (source) li.append(link('View at source',source,true));
          else li.append(el('span','Unavailable'));
        }
      }
      list.append(li);
    }
    fragment.append(list);
    return fragment;
  }
  function watchButton(item) {
    const b = el('button',null,{type:'button',class:'sf-small'});
    function sync() {
      const on=readSet('sf-watch').has(item.repo);
      b.textContent=on ? 'Unwatch' : 'Watch';
      b.setAttribute('aria-pressed',String(on));
      b.setAttribute('aria-label',(on ? 'Unwatch ' : 'Watch ')+item.repo);
    }
    sync();
    b.addEventListener('click',()=>{
      const set=readSet('sf-watch');
      if (set.has(item.repo)) set.delete(item.repo); else set.add(item.repo);
      try { localStorage.setItem('sf-watch',JSON.stringify([...set])); }
      catch { status.textContent='Your browser could not save the watchlist.'; return; }
      sync();
      document.dispatchEvent(new Event('sf-watch-changed'));
      if (current.get('watched') === '1') run(current,{historyMode:'none'});
    });
    return b;
  }
  function render(data, focus=false) {
    const table=el('table',null,{'aria-label':'Model catalogue results'});
    const head=el('tr');
    for (const name of ['Model','Seeders','Format','Size','Downloads']) head.append(el('th',name,{scope:'col'}));
    const thead=el('thead'); thead.append(head); table.append(thead);
    const tbody=el('tbody');
    for (const item of data.items) {
      const tr=el('tr');
      const name=el('td');
      if (!recovery && String(item.repo).includes('/')) name.append(link(item.repo,modelUrl(item.repo)));
      else name.append(el('span',item.repo));
      if (item.quant) name.append(document.createTextNode(' '),el('span',item.quant,{class:'badge'}));
      const meta=[item.license || 'Unknown licence',`${item.packCount} ${item.packCount===1?'pack':'packs'}`];
      if (item.stale) meta.push('Older measurement');
      name.append(el('div',meta.join(' · '),{class:'sf-meta'}));
      name.append(watchButton(item));
      const seeds=el('td',item.seeders ?? '—');
      seeds.append(el('span',` (${item.reportedSeeds ?? '—'} reported)`,{class:'sf-meta'}));
      const downloads=el('td');
      const details=el('details');
      const summary=el('summary',item.gated ? 'Licence and packs' : 'View downloads',{'aria-label':`View downloads for ${item.repo}`});
      const content=el('div');
      details.append(summary,content);
      downloads.append(details);
      details.addEventListener('toggle',async()=>{
        if (!details.open || details.dataset.loaded === 'true' || details.dataset.loading === 'true') return;
        details.dataset.loading='true';
        content.replaceChildren(el('p','Loading downloads…'));
        try {
          const model=findModel(await loadShard(item.shard),item.repo);
          saveForOffline('/data/models/'+item.shard+'.json?edition='+encodeURIComponent(editionId));
          content.replaceChildren(packContent(item,model));
          details.dataset.loaded='true';
        } catch(e) {
          content.replaceChildren(el('p',recovery
            ? 'Download details are not included in this recovery copy. Use the CSV export below.'
            : `${e.message} Close and reopen to try again.`));
        } finally { details.dataset.loading='false'; }
      });
      tr.append(name,seeds,el('td',item.format || '—'),el('td',bytes(item.sizeBytes)),downloads);
      tbody.append(tr);
    }
    table.append(tbody);
    table.setAttribute('role','table');
    thead.setAttribute('role','rowgroup'); tbody.setAttribute('role','rowgroup');
    head.setAttribute('role','row');
    for (const th of head.children) th.setAttribute('role','columnheader');
    table.classList.add('sf-table-catalogue');
    const labels=[...head.children].map(th=>th.textContent);
    for (const tr of tbody.children) {
      tr.setAttribute('role','row');
      [...tr.children].forEach((td,i)=>{
        td.setAttribute('role','cell');
      });
    }
    results.replaceChildren(data.total ? table : el('p','No models match your search. Try fewer filters or clear the search.'));
    const pages=Math.max(1,Math.ceil(data.total/data.limit));
    const start=data.total ? (data.page-1)*data.limit+1 : 0;
    const end=Math.min(data.total,data.page*data.limit);
    status.textContent=data.total
      ? `${data.total.toLocaleString('en-AU')} ${data.total===1?'model':'models'}. Showing ${start.toLocaleString('en-AU')}–${end.toLocaleString('en-AU')}, page ${data.page} of ${pages}.`
      : 'No matching models.';
    if(data.historical) status.textContent+=' Showing the last recorded ranking.';
    showPages(data.page,pages,focus);
  }
  function showPages(page,pages,focus=false) {
    pagination.hidden=false;
    pagination.replaceChildren();
    const prev=el('button','Previous',{type:'button'});
    const next=el('button','Next',{type:'button'});
    prev.disabled=page<=1; next.disabled=page>=pages;
    const go=n=>{
      const p=new URLSearchParams(current);
      if(n>1)p.set('page',String(n));else p.delete('page');
      run(p,{focus:true});
    };
    prev.addEventListener('click',()=>go(page-1));
    next.addEventListener('click',()=>go(page+1));
    pagination.append(prev,el('span',`Page ${page} of ${pages}`),next);
    if(focus) status.focus();
  }
  const offlineSaved=new Set();
  function saveForOffline(url) {
    if(recovery || !('caches' in window) || offlineSaved.has(url))return;
    offlineSaved.add(url);
    caches.open('swarm-finder-edition-v1').then(async cache=>{
      if(!(await cache.match(url))) {
        const response=await fetch(url);
        if(response.ok)await cache.put(url,response);
      }
    }).catch(()=>{offlineSaved.delete(url);});
  }
  let lastRequested=current;
  async function run(params,{historyMode='push',focus=false,reset=false}={}) {
    const request=++requestCounter;
    lastRequested=new URLSearchParams(params);
    current=new URLSearchParams(params);
    if(historyMode!=='none') writeHistory(current,historyMode==='replace');
    showControls();
    retry.hidden=true;
    if(reset) {
        results.innerHTML=initialResults;
      results.setAttribute('aria-busy','false');
      status.textContent='Showing the saved first page.';
      initialPages();
      return;
    }
    results.setAttribute('aria-busy','true');
    status.textContent='Searching saved catalogue…';
    try {
      const data=await ask(current);
      saveForOffline(indexUrl);
      if(request!==requestCounter)return;
      render(data,focus);
    } catch(e) {
      if(request!==requestCounter)return;
      resetRuntime();
      status.textContent=`Could not search the saved catalogue. ${e.message}. The previous results are still shown.`;
      retry.hidden=false;
    } finally {
      if(request===requestCounter)results.setAttribute('aria-busy','false');
    }
  }
  let requestCounter=0;
  function initialPages() {
    const total=Number(body.dataset.total || 0);
    showPages(1,Math.max(1,Math.ceil(total/50)));
  }
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const p=new URLSearchParams();
    const fd=new FormData(form);
    for(const [key,value] of fd.entries()) {
      const v=String(value).trim();
      if(v)p.set(key,v);
    }
    run(p);
  });
  form.addEventListener('reset',event=>{
    event.preventDefault();
    run(new URLSearchParams(),{reset:true});
  });
  form.addEventListener('change',event=>{
    if(event.target.type==='checkbox') form.requestSubmit();
  });
  retry.addEventListener('click',()=>run(lastRequested,{historyMode:'replace'}));
  window.addEventListener('popstate',()=>{
    const p=new URLSearchParams(location.search);
    run(p,{historyMode:'none',reset:![...p.keys()].length});
  });
  const exportWatch=document.getElementById('sf-watch-export');
  const importWatch=document.getElementById('sf-watch-import');
  if(exportWatch) exportWatch.addEventListener('click',()=>{
    const payload=JSON.stringify({version:2,exported:new Date().toISOString(),
      watches:[...readSet('sf-watch')].sort(),packs:[...readSet('sf-watch-packs')].sort()});
    copyText(payload,exportWatch);
  });
  if(importWatch) importWatch.addEventListener('click',()=>{
    const text=window.prompt('Paste a Swarm Finder watchlist export');
    if(text==null || !text.trim())return;
    try {
      const parsed=JSON.parse(text);
      const list=Array.isArray(parsed)?parsed:parsed?.watches;
      const packs=Array.isArray(parsed)?[]:(parsed?.packs || []);
      const valid=x=>typeof x==='string' && x.trim().length<=200 && /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._+-]+$/.test(x.trim());
      if(!Array.isArray(list)||!list.every(valid)||!Array.isArray(packs)||!packs.every(x=>typeof x==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(x.trim())))throw new Error('Invalid');
      const w=readSet('sf-watch'),p=readSet('sf-watch-packs');
      list.forEach(x=>w.add(x.trim())); packs.forEach(x=>p.add(x.trim().toLowerCase()));
      localStorage.setItem('sf-watch',JSON.stringify([...w]));
      localStorage.setItem('sf-watch-packs',JSON.stringify([...p]));
      document.dispatchEvent(new Event('sf-watch-changed'));
      run(current,{historyMode:'replace'});
    } catch { status.textContent='Could not import that watchlist.'; }
  });

  extra.hidden=false;
  showControls();
  initialPages();
  if([...current.keys()].length) run(current,{historyMode:'none'});

  if(!recovery && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load',()=>{
      navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(reg=>{
        const cacheAssets=[body.dataset.searchClient,body.dataset.searchRuntime,location.pathname];
        if(reg.active) reg.active.postMessage({type:'cache-saved-search',urls:cacheAssets});
      }).catch(()=>{});
    },{once:true});
  }
})();
