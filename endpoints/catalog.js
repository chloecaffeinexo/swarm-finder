import { getCache } from '@vercel/functions';
import { snapshot,lastFetch } from '../lib/store.mjs';
import { listing, sourceSummaries } from '../lib/catalog.mjs';
import { matches, huggingFaceCandidates, pirateFaceSearch, pfConfirm, KNOWN_GAPS } from '../lib/sources.mjs';
import { tally, voteStore } from '../lib/votes.mjs';
import { counts24, viewStore } from '../lib/viewcounts.mjs';
import { suggestions } from '../lib/suggestions.mjs';
import { readHistory, trend } from '../lib/history.mjs';
import { readDht, estimate } from '../lib/dht.mjs';
import { allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';
import { clientIp } from '../lib/client-ip.mjs';

async function resolve(rows,q) {
  const candidates = rows.filter(r=>matches(r.repo,q) || matches(r.title,q)).map(r=>r.repo).filter(Boolean);
  const hf = await huggingFaceCandidates(q,24);
  const ids = [...hf.map(r=>r.repo),...candidates];
  const pf = await pirateFaceSearch(q,12,ids);
  const confirmed = await pfConfirm(ids,pf.rows.map(r=>r.repo),q);
  const live = [...pf.rows,...confirmed.rows];
  const checked = new Set([...confirmed.checked,...live.map(r=>r.repo.toLowerCase())]);
  const listed = new Set(live.filter(r=>r.listed).map(r=>r.repo.toLowerCase()));
  const merged = rows.filter(r=>r.site!=='pirateface' || !checked.has(r.repo.toLowerCase())).concat(live);
  const carried = new Set(merged.map(r=>r.repo?.toLowerCase()));
  return merged.concat(hf.filter(r=>!carried.has(r.repo.toLowerCase()))).map(row=>{
    const key=row.repo?.toLowerCase();
    return checked.has(key) && !listed.has(key) ? {...row, request:true} : row;
  });
}

export default async function handler(req,res) {
  res.setHeader('Content-Type','application/json; charset=utf-8');
  const fail=(code,error)=>{res.statusCode=code;res.end(JSON.stringify({error}));};
  if (!['GET','HEAD'].includes(req.method)) {
    res.setHeader('Allow','GET, HEAD');
    return fail(405,'Only GET and HEAD are supported.');
  }
  const opts=Object.fromEntries(new URL(req.url,'http://localhost').searchParams);
  const q=opts.q=opts.q?.trim() || '';
  if (q.length>200) return fail(400,'Use 200 characters or fewer.');
  const gate=await allowRead(process.env.VERCEL ? getCache() : null,clientIp(req));
  res.setHeader('X-RateLimit-Limit',String(READ_LIMITS.hourly));
  if (!gate.ok) {
    res.setHeader('Retry-After',String(gate.retryAfter));
    res.setHeader('X-RateLimit-Remaining','0');
    return fail(429,'Rate limit reached. Try again in '+gate.retryAfter+' seconds.');
  }
  res.setHeader('X-RateLimit-Remaining',String(gate.remaining));
  try {
    const {feeds,mirror,degraded}=await snapshot();
    const worth=feeds.worthsaving || {rows:[]};
    let rows=Object.entries(feeds).filter(([site])=>!['worthsaving','hfmeta','family','pings'].includes(site))
      .flatMap(([,f])=>f.rows);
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
      const sources=sourceSummaries(feeds);
      res.setHeader('Cache-Control', partial || degraded ? 'no-store' :
        'public, max-age=0, s-maxage=60, stale-while-revalidate=30');
      return res.end(JSON.stringify({
        sections, meta:{
          fetchedAt:worth.fetchedAt || null, attemptedAt:worth.attemptedAt || null,
          failed:worth.failed || false, indexVersion:worth.indexVersion || null,
        }, sources, partial, mirror, degraded, lastFetch:lastFetch(feeds), gaps:KNOWN_GAPS,
      }));
    }
    if (q && opts.view!=='popular' && opts.view!=='at-risk' && !/^[a-f0-9]{40,64}$/i.test(q)) {
      let timer;
      try {
        rows=await Promise.race([resolve(rows,q),new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error('Timeout')),16000);
        })]);
      } catch { partial=true; } finally {clearTimeout(timer);}
    }
    const exporting=opts.export==='1';
    const result=listing(rows,{...opts,views,all:exporting});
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
        if (f && (f.quants || f.derived || f.modified)) item.family=f;
      }
    }
    if (exporting) {
      if (result.total>20000) return fail(413,'Export is too large. Narrow the filters.');
      const exported=result.items.flatMap(item=>item.packs.map(p=>({
        model:item.repo,hash:p.hash||'',quant:p.quant||'',spec:p.spec||'',license:p.license||'',
        sizeBytes:p.sizeBytes??null,seeders:p.seeders??null,leechers:p.leechers??null,
        dhtPeers:p.dht?.peers??null,
        checked:p.checked ? new Date(p.checked).toISOString() : '',stale:!!p.stale,
        sources:(p.sites||[]).map(s=>s.site).join('|'),
      })));
      res.setHeader('Cache-Control','no-store');
      return res.end(JSON.stringify({rows:exported,partial:partial||!!degraded,lastFetch:lastFetch(feeds)}));
    }
    const suggested=q && !result.total ? suggestions(indexRows,q) : [];
    for (const item of result.items) item.votes=votes[item.repo] || null;
    // At risk rows carry the seven-day direction, so a rescue can be aimed at
    // a model that is actually falling rather than one resting at a floor.
    if (opts.view==='at-risk') {
      const stored=await readHistory(process.env.VERCEL ? getCache() : null).catch(()=>null);
      const history=stored && (stored.state ?? stored);
      if (history) for (const item of result.items) {
        const t=trend(history,item.repo);
        if (t && t.direction!=='unknown') item.trend={direction:t.direction,delta:t.delta};
      }
    }
    const sources=sourceSummaries(feeds);
    res.setHeader('Cache-Control', partial || degraded ? 'no-store' :
      'public, max-age=0, s-maxage=60, stale-while-revalidate=30');
    res.end(JSON.stringify({...result,suggestions:suggested,sources,pings:(feeds.pings||{rows:[]}).rows,
      partial,mirror,degraded,lastFetch:lastFetch(feeds),gaps:KNOWN_GAPS}));
  } catch {return fail(503,'Catalogue temporarily unavailable. Try again shortly.');}
}
