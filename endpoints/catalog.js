import { getCache } from '@vercel/functions';
import { gzipSync } from 'node:zlib';
import { snapshot,lastFetch } from '../lib/store.mjs';
import { listing, sourceSummaries } from '../lib/catalog.mjs';
import { catalogueView } from '../lib/catalogue-view.mjs';
import { identity, keepLastCounts } from '../lib/reported.mjs';
import { FAMILY_GROUPS, legacyFamily, rankFamily } from '../lib/family.mjs';
import { matches, huggingFaceCandidates, pirateFaceSearch, pfConfirm, KNOWN_GAPS } from '../lib/sources.mjs';
import { tally, voteStore } from '../lib/votes.mjs';
import { counts24, viewStore } from '../lib/viewcounts.mjs';
import { suggestions } from '../lib/suggestions.mjs';
import { readHistory, trend, atRiskStreak } from '../lib/history.mjs';
import { readDht, estimate, dhtSummary } from '../lib/dht.mjs';
import { allowCatalogue, allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';
import { clientIp } from '../lib/client-ip.mjs';
import { snapshotView, sendCached } from '../lib/hot-cache.mjs';

async function resolve(rows,q) {
  const candidates = rows.filter(r=>matches(r.repo,q) || matches(r.title,q)).map(r=>r.repo).filter(Boolean);
  const hf = await huggingFaceCandidates(q,24);
  const ids = [...hf.map(r=>r.repo),...candidates];
  const pf = await pirateFaceSearch(q,12,ids);
  const confirmed = await pfConfirm(ids,pf.rows.map(r=>r.repo),q);
  const live = [...pf.rows,...confirmed.rows];
  const checked = new Set([...confirmed.checked,...live.map(r=>r.repo.toLowerCase())]);
  const listed = new Set(live.filter(r=>r.listed).map(r=>r.repo.toLowerCase()));
  const liveHashes = new Set(live.map(identity).filter(Boolean));
  const merged = rows.filter(r => {
    if (r.site !== 'pirateface' || !checked.has(r.repo?.toLowerCase())) return true;
    // A live repo lookup returns the served pack plus every pack its packs[]
    // array names. Keep any other snapshot rows (quant packs, twins a live
    // response left out) unless absence was confirmed.
    return listed.has(r.repo.toLowerCase()) && identity(r) && !liveHashes.has(identity(r));
  }).concat(keepLastCounts(live, rows.filter(r => r.site === 'pirateface')));
  const carried = new Set(merged.map(r=>r.repo?.toLowerCase()));
  return merged.concat(hf.filter(r=>!carried.has(r.repo.toLowerCase()))).map(row=>{
    const key=row.repo?.toLowerCase();
    return checked.has(key) && !listed.has(key) ? {...row, request:true} : row;
  });
}

// Where the data lives when this site cannot serve it. The catalogue ships as a
// daily torrent on the seedbox and as a snapshot on the GitHub release, neither
// of which depends on Vercel, so a 5xx response names them rather than leaving
// a caller with nothing. This is the one piece of guidance that has to arrive
// in the failure itself: a page explaining what to do when the site is down is
// useless on the site that is down.
const OFFLINE = {
  dump: 'https://data.qcai.uk/latest-magnet.txt',
  snapshot: 'https://github.com/chloecaffeinexo/swarm-finder/releases/download/openface-snapshot/swarm-catalog.json.gz',
  source: 'https://github.com/chloecaffeinexo/swarm-finder',
};

const snapshotBodies = new WeakMap();
function snapshotBody(feeds) {
  let body=snapshotBodies.get(feeds);
  if (!body) {
    // These enrichment ledgers are not read by the browser fallback and can
    // double transfer size. Source rows, worth-saving picks and pings remain.
    const browserFeeds=Object.fromEntries(Object.entries(feeds).filter(([site])=>!['hfmeta','family'].includes(site)));
    body=gzipSync(JSON.stringify(browserFeeds),{level:3});
    snapshotBodies.set(feeds,body);
  }
  return body;
}

function sendCatalogue(req,res,value,cacheable) {
  if (cacheable) {
    res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600, stale-if-error=10800');
  }
  return sendCached(req,res,{
    body: JSON.stringify(value),
    cacheControl: cacheable ? 'public, max-age=0' : 'no-store',
    allowConditional: cacheable,
  });
}


export const EXPORT_CAP = 20000;
export const EXPORT_CAP_WARN_RATIO = 0.75;
export function exportCapStatus(totalRows, cap = EXPORT_CAP, warnRatio = EXPORT_CAP_WARN_RATIO) {
  const safeRows = Math.max(0, Math.floor(Number(totalRows) || 0));
  const safeCap = Math.max(1, Math.floor(Number(cap) || EXPORT_CAP));
  return {
    cap: safeCap,
    headroom: Math.max(0, safeCap - safeRows),
    utilisationPct: Number(((safeRows / safeCap) * 100).toFixed(1)),
    capWarning: safeRows >= Math.ceil(safeCap * warnRatio),
  };
}

export default async function handler(req,res) {
  res.setHeader('Content-Type','application/json; charset=utf-8');
  const fail=(code,error,extra)=>{
    res.statusCode=code;
    res.setHeader('Cache-Control','no-store');
    return res.end(req.method==='HEAD' ? undefined : JSON.stringify({error,...extra}));
  };
  if (!['GET','HEAD'].includes(req.method)) {
    res.setHeader('Allow','GET, HEAD');
    return fail(405,'Only GET and HEAD are supported.');
  }
  const queryParams=new URL(req.url,'http://localhost').searchParams;
  const opts=Object.fromEntries(queryParams);
  if (opts.view==='snapshot' && (queryParams.size!==1 || queryParams.getAll('view').length!==1))
    return fail(400,'The snapshot view takes no additional parameters.');
  const q=opts.q=opts.q?.trim() || '';
  if (q.length>200 || opts.model?.length>200 || opts.owner?.length>200 || opts.hash?.length>200 || opts.format?.length>100) return fail(400,'Use 200 characters or fewer.');
  const cache=process.env.VERCEL ? getCache() : null;
  const gate=await allowRead(cache,clientIp(req));
  res.setHeader('X-RateLimit-Limit',String(READ_LIMITS.hourly));
  if (!gate.ok) {
    res.setHeader('Retry-After',String(gate.retryAfter));
    res.setHeader('X-RateLimit-Remaining','0');
    return fail(429,'Rate limit reached. Try again in '+gate.retryAfter+' seconds.',{retryAfter:gate.retryAfter,offline:OFFLINE});
  }
  res.setHeader('X-RateLimit-Remaining',String(gate.remaining));
  // The inexpensive snapshot response is exempt from the expensive listing
  // budget. The per-address read limit still applies to both paths.
  if (cache && opts.view !== 'snapshot') {
    const budget=await allowCatalogue(cache);
    if (!budget.ok) {
      res.setHeader('Retry-After',String(budget.retryAfter));
      return fail(429,'Catalogue capacity reached.',{retryAfter:budget.retryAfter,offline:OFFLINE});
    }
  }
  try {
    const {feeds,mirror,degraded}=await snapshot();
    if (opts.view === 'snapshot') {
      const body=snapshotBody(feeds);
      if (body.length>4000000) return fail(503,'The current snapshot is too large for this endpoint.',{offline:OFFLINE});
      if (!degraded) res.setHeader('Vercel-CDN-Cache-Control','public, s-maxage=900, stale-while-revalidate=3600, stale-if-error=10800');
      return sendCached(req,res,{body,contentType:'application/gzip',
        cacheControl:degraded?'no-store':'public, max-age=0',allowConditional:!degraded});
    }
    const now = Date.now();
    const sources = sourceSummaries(feeds, now);
    const pings = feeds.pings?.rows || [];
    const fetchedAt = lastFetch(feeds);
    const shared = { sources, pings, mirror, degraded, lastFetch:fetchedAt, gaps:KNOWN_GAPS };
    if (opts.view === 'sources' && opts.export !== '1') {
      const state = await readDht(cache).catch(() => null);
      return sendCatalogue(req,res,{...shared,dht:dhtSummary(state)},!degraded);
    }
    const worth=feeds.worthsaving || {rows:[]};
    let rows=snapshotView(feeds).rows;
    const indexRows=rows;
    let partial=false;
    const votes=await tally(voteStore(process.env.VERCEL ? getCache() : null)).catch(()=>({}));
    const views=await counts24(viewStore(process.env.VERCEL ? getCache() : null)).catch(()=>({}));
    if (opts.view==='worth-saving') {
      const sections={historic:[],ranking:[],needs:[]};
      for (const row of worth.rows) {
        const bucket=sections[row.section];
        if (bucket) bucket.push({...row,votes:votes[row.repo] || null});
      }
      sections.historic.sort((a,b)=>a.order-b.order);
      sections.ranking.sort((a,b)=>(a.rank||99)-(b.rank||99));
      sections.needs.sort((a,b)=>(b.downloading||0)-(a.downloading||0));
      const totalPicks = sections.historic.length + sections.ranking.length + sections.needs.length;
      const worthState = worth.state || (!totalPicks ? 'unavailable' : (worth.retained || worth.failed ? 'retained' : 'live'));
      const observedAt = worth.observedAt ?? worth.fetchedAt ?? null;
      const retainedAt = worth.retainedAt ?? (worthState === 'retained' ? (worth.attemptedAt || null) : null);
      return sendCatalogue(req,res,{
        sections, meta:{
          state: worthState,
          fetchedAt:worth.fetchedAt || null, attemptedAt:worth.attemptedAt || null,
          observedAt, retainedAt,
          retained: worthState === 'retained',
          failed:worth.failed || false, indexVersion:worth.indexVersion || null,
          sections: worth.sectionsMeta || null,
        }, ...shared, partial,
      },!(partial || degraded));
    }
    // Only model pages need the per-source rows. Browse keeps the totals and
    // the legacy pack/site fields without repeating provenance in each pack.
    const detail = !!opts.model || opts.details === '1';
    const exporting=opts.export==='1';
    const live=opts.live==='1' && !exporting && req.method==='GET';
    const snapshotModel = live && opts.model ? listing(rows,{model:opts.model},now).items[0] : null;
    const search = q || (opts.model && !snapshotModel ? opts.model : '');
    if (live && search && opts.view!=='popular' && opts.view!=='at-risk' && !/^[a-f0-9]{40,64}$/i.test(search)) {
      let timer;
      try {
        rows=await Promise.race([resolve(rows,search),new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error('Timeout')),16000);
        })]);
      } catch { partial=true; } finally {clearTimeout(timer);}
    }
    const result=catalogueView(rows,{...opts,repositories:null,views,all:exporting},now,fetchedAt);
    if (opts.model && !result.items.length && !q) {
      Object.assign(result, listing(rows,{q:opts.model,views},now));
    }
    const selected = opts.model && result.items.find(item => item.repo.toLowerCase() === opts.model.toLowerCase());
    if (!opts.model && q) for (const item of result.items) item.searchScope = q;
    if (selected && snapshotModel && rows !== indexRows) {
      const before = q ? listing(indexRows,{model:opts.model,q},now).items[0] : snapshotModel;
      if (before && before.reportedSeeds !== selected.reportedSeeds) {
        selected.liveCountsChanged = true;
        selected.previousReportedSeeds = before.reportedSeeds;
        selected.liveReportAt = selected.packs.flatMap(p => p.contributions)
          .reduce((latest,report) => Math.max(latest,report.at || 0), 0) || null;
      }
    }
    // DHT peer estimates ride per pack, never summed with tracker counts and
    // never shown once stale.
    const dhtState=await readDht(process.env.VERCEL ? getCache() : null).catch(()=>null);
    if (dhtState) for (const item of result.items) for (const pack of item.packs||[]) {
      const e=estimate(dhtState,pack.hash);
      if (e) pack.dht=e;
    }
    // Pirate Face lineage rides per model: counts of its quants, finetunes and
    // modified variants, with the seeded head of each group.
    const families=feeds.family?.rows;
    if (Array.isArray(families) && families.length) {
      const byRepo=new Map(families.filter(r=>r?.repo).map(r=>[r.repo,r]));
      for (const item of result.items) {
        const f=byRepo.get(item.repo);
        if (!f || !FAMILY_GROUPS.some(key => f[key]?.total)) continue;
        item.family=legacyFamily(f);
        if (item !== selected) continue;
        const repositories = new Set(FAMILY_GROUPS.flatMap(key =>
          (f[key]?.members || f[key]?.top.map(entry=>entry.repo) || []).map(repo=>repo.toLowerCase())));
        const totals = new Map(listing(indexRows,{all:true,repositories},now).items.map(m => [m.repo.toLowerCase(),m]));
        item.related = Object.fromEntries(FAMILY_GROUPS.filter(key => f[key]?.total).map(key =>
          [key,rankFamily(f[key],totals,opts.related === key ? Math.max(1,Math.floor(Number(opts.relatedPage)) || 1) : 1)]));
      }
      if (selected && FAMILY_GROUPS.includes(opts.related)) {
        res.setHeader('Cache-Control', 'no-store');
        return res.end(JSON.stringify({group:selected.related?.[opts.related] ?? null, lastFetch:fetchedAt}));
      }
    }
    if (exporting) {
      const hasPaging = opts.exportPage != null || opts.exportLimit != null;
      if (!hasPaging && result.total>EXPORT_CAP) return fail(413,'Export is too large. Narrow the filters or paginate with exportPage and exportLimit.',{offline:OFFLINE,cap:EXPORT_CAP});
      const allRows=result.items.flatMap(item=>item.packs.map(p=>({
        model:item.repo,hash:p.hash||'',format:p.format||'',quant:p.quant||'',spec:p.spec||'',license:p.license||'',
        sizeBytes:p.sizeBytes??null,seeders:p.seeders??null,leechers:p.leechers??null,
        dhtPeers:p.dht?.peers??null,
        checked:p.checked ? new Date(p.checked).toISOString() : '',stale:!!p.stale,
        sources:(p.sites||[]).map(s=>s.site).join('|'),
      })));
      if (!hasPaging && allRows.length>EXPORT_CAP) return fail(413,'Export is too large. Narrow the filters or paginate with exportPage and exportLimit.',{offline:OFFLINE,cap:EXPORT_CAP,totalRows:allRows.length});
      const capMeta = exportCapStatus(allRows.length);
      const exportLimit = hasPaging ? Math.max(1, Math.min(5000, Math.floor(Number(opts.exportLimit)) || 1000)) : allRows.length || 1;
      const pages = Math.max(1, Math.ceil(allRows.length / exportLimit));
      const exportPage = hasPaging ? Math.max(1, Math.min(pages, Math.floor(Number(opts.exportPage)) || 1)) : 1;
      const exported = hasPaging ? allRows.slice((exportPage - 1) * exportLimit, exportPage * exportLimit) : allRows;
      const snapshotAt = lastFetch(feeds);
      res.setHeader('Cache-Control','no-store');
      return res.end(JSON.stringify({
        rows:exported,
        totalRows:allRows.length,
        page:exportPage,
        pages,
        truncated:hasPaging && exportPage < pages,
        partial:partial||!!degraded,
        ...capMeta,
        snapshotAt,
        lastFetch:snapshotAt,
      }));
    }
    if (!detail) for (const item of result.items) for (const pack of item.packs) delete pack.contributions;
    const suggested=(q || opts.model || opts.owner) && !result.total ? suggestions(indexRows,q || opts.model || opts.owner) : [];
    const worthDownloads = new Map(worth.rows.filter(row=>row.repo && Number.isFinite(row.downloads)).map(row=>[row.repo.toLowerCase(),row.downloads]));
    for (const item of result.items) {
      item.votes=votes[item.repo] || null;
      item.downloads=worthDownloads.get(item.repo.toLowerCase()) ?? null;
    }
    // At risk rows carry the seven-day direction, so a rescue can be aimed at
    // a model that is actually falling rather than one resting at a floor.
    if (opts.view==='at-risk') {
      const stored=await readHistory(process.env.VERCEL ? getCache() : null).catch(()=>null);
      const history=stored && (stored.state ?? stored);
      if (history) for (const item of result.items) {
        const t=trend(history,item.repo);
        if (t && t.direction!=='unknown') item.trend={direction:t.direction,delta:t.delta};
        // How long this model has been in the at-risk band. One day is a fresh
        // drop, a long run is a swarm that is not coming back by itself, and
        // that difference is what decides whether a rescue is worth a slot.
        const streak=atRiskStreak(history,item.repo);
        if (streak>0) item.streak=streak;
      }
    }
    // The estimator's own health rides the response so a stopped DHT Action is
    // visible as a stopped estimator, not as an absence of peer counts. Coverage
    // is measured against the whole catalogue's swarm count, not the page's:
    // result.items is one page of fifty, and dividing by it would report 100%
    // coverage no matter how much of the catalogue the publication had missed.
    const dht=dhtState ? dhtSummary(dhtState, result.swarms) : dhtSummary(null);
    // Per-cycle enrichment budgets, read off the feeds that advertise their own
    // limits. Each pass reports how much it did and how much is still queued, so
    // a queue that stops draining shows as a number rather than as a slow-down
    // nobody notices.
    const budgets={
      enrichment: feeds.hfmeta ? {
        checked: feeds.hfmeta.checked ?? 0, pending: feeds.hfmeta.pending ?? 0,
        partial: !!feeds.hfmeta.partial, failed: !!feeds.hfmeta.failed,
      } : null,
      pirateface: feeds.pirateface ? {
        checked: feeds.pirateface.checked ?? 0, partial: !!feeds.pirateface.partial,
        failed: !!feeds.pirateface.failed,
      } : null,
    };
    return sendCatalogue(req,res,{...result,...shared,suggestions:suggested,dht,budgets,partial},!(partial || degraded));
  } catch {
    return fail(503,'Catalogue temporarily unavailable. Try again shortly.', { offline: OFFLINE });
  }
}
