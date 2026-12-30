// Build classic scripts from the same query engine used by the saved-edition API.
import { readFileSync } from 'node:fs';

function read(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

export function browserSearchAssets() {
  const source = read('./search-index.mjs');
  const start = source.indexOf('function compareReportedFreshness');
  const sorts = source.match(/^const SORTS = .*;$/m)?.[0];
  if (start < 0 || !sorts || !source.slice(start).includes('export function querySearchIndex')) {
    throw new Error('Cannot build browser search from the saved search engine');
  }
  const query = source.slice(start).replace(/^export /gm, '');
  const search = read('./search.mjs').replace(/^export /gm, '');
  const runtime = `// Saved catalogue search. No provider or API dependencies.
(() => {
${search}
${sorts}
${query}
function create() {
  let cached = null;
  let cachedKey = null;
  let historicalIndex = null;
  return async function run(message) {
    const {url, editionId, sha256, query, watched} = message;
    const key = url + '|' + editionId + '|' + sha256;
    if (!cached || cachedKey !== key) {
      const absolute = new URL(url, self.location.href);
      if (absolute.origin !== self.location.origin) throw new Error('Invalid saved catalogue address');
      let res;
      try { res = await fetch(absolute.href); }
      catch (error) {
        if (self.caches) res = await self.caches.match(absolute.href);
        if (!res) throw error;
      }
      if (!res.ok) throw new Error('Saved catalogue unavailable (' + res.status + ')');
      const buf = await res.arrayBuffer();
      if (sha256 && self.crypto?.subtle) {
        const digest = await self.crypto.subtle.digest('SHA-256', buf);
        const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
        if (actual !== sha256) throw new Error('Saved catalogue failed its integrity check');
      }
      const parsed = JSON.parse(new TextDecoder().decode(buf));
      if (parsed.editionId !== editionId) throw new Error('The catalogue has changed. Reload this page');
      if (!Array.isArray(parsed.models) || !parsed.dicts) throw new Error('Invalid saved catalogue');
      cached = parsed;
      cachedKey = key;
    }
    let index = cached;
    const historical = cached.historicalRankings;
    const useHistorical = historical?.views.includes(query.view);
    if (useHistorical) {
      if (!historicalIndex) {
        historicalIndex = {...cached, models:cached.models.map(m => {
          const copy=[...m]; copy[8]=m[8].map(p=>[...p]); return copy;
        })};
        const apply=(target,diff)=>{for(let i=0;i<diff.length;i+=2)target[diff[i]]=diff[i+1];};
        for(const [i,j,diff] of historical.patches)apply(historicalIndex.models[i][8][j],diff);
        for(const [i,diff] of historical.modelPatches)apply(historicalIndex.models[i],diff);
      }
      index=historicalIndex;
    }
    if (watched) {
      const repos = new Set(watched.repos || []);
      const packs = new Set((watched.packs || []).map(p => String(p).toLowerCase()));
      index = {...index, models:index.models.filter(m =>
        repos.has(m[0]) || m[8].some(p => p[0] && packs.has(String(p[0]).toLowerCase()))).map(m => {
          // Explicitly watched models remain visible even if omitted from general browsing.
          const copy=[...m];
          copy[8]=m[8].map(p=>{const pack=[...p];pack[12]&=~2;return pack;});
          return copy;
        })};
    }
    const result = querySearchIndex(index, query);
    const {items, total, swarms, page, limit} = result;
    return {items, total, swarms, page, limit, historical:Boolean(useHistorical)};
  };
}
if (typeof document === 'undefined') {
  const run = create();
  let chain = Promise.resolve();
  self.onmessage = event => {
    const message = event.data;
    chain = chain.then(async () => {
      try {
        const result = await run(message);
        self.postMessage({id:message.id, ok:true, result});
      } catch (error) {
        self.postMessage({id:message.id, ok:false, error:String(error?.message || error)});
      }
    });
  };
} else {
  self.SFSavedSearchRuntime = {create};
}
})();
`;
  return {runtime, client:read('../public/saved-search-client.js')};
}

// Preserve the historical rankings displayed by the static pages when an old
// snapshot is rebuilt. Measurements keep their original timestamps.
export function addHistoricalRankings(index, historical, views) {
  if (!views.length) return;
  const dictionaries = {1:'sites',2:'licenses',3:'formats',4:'quants',16:'sites',21:'quants'};
  function intern(dict, value) {
    let i = index.dicts[dict].indexOf(value);
    if (i < 0) { i = index.dicts[dict].length; index.dicts[dict].push(value); }
    return i;
  }
  const byRepo = new Map(historical.models.map(m => [m[0], m]));
  const patches = [], modelPatches = [];
  index.models.forEach((m,i) => {
    const old = byRepo.get(m[0]);
    if (!old) return;
    const used = new Set();
    m[8].forEach((p,j) => {
      let k = old[8].findIndex((q,n) => !used.has(n) && p[0] && q[0] === p[0]);
      if (k < 0) k = old[8].findIndex((q,n) => !used.has(n) && q[0] === p[0]);
      if (k < 0) return;
      used.add(k);
      const q = [...old[8][k]];
      for (const [field,dict] of Object.entries(dictionaries)) {
        const convert = n => n < 0 ? n : intern(dict, historical.dicts[dict][n]);
        if (Array.isArray(q[field])) q[field] = q[field].map(convert);
        else if (typeof q[field] === 'number') q[field] = convert(q[field]);
      }
      q[12] |= 1;
      const diff = [];
      for (let c=0;c<q.length;c++) {
        if (JSON.stringify(p[c]) !== JSON.stringify(q[c])) diff.push(c,q[c]);
      }
      if (diff.length) patches.push([i,j,diff]);
    });
    const diff=[];
    for(let c=3;c<8;c++)if(JSON.stringify(m[c])!==JSON.stringify(old[c]))diff.push(c,old[c]);
    if(diff.length)modelPatches.push([i,diff]);
  });
  index.historicalRankings = {views,measuredAt:historical.generatedAt,patches,modelPatches};
}
