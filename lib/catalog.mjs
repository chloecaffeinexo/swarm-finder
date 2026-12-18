import { composeMagnet, matches, relevance } from './sources.mjs';

const HOUR = 3600000;
// A real model pack is never smaller than this. Listings upstream of this size
// (measured 18 December 2026: dealignai/Qwen4-35B-A3B-ABLITERATED-NVFP4 at
// 23,083 bytes and 4 files on OpenFace and NostrFace) are stub or junk packs,
// so their size is treated as unknown instead of being displayed in kilobytes.
const MIN_MODEL_BYTES = 1048576;
const modelSize = n => Number.isSafeInteger(n) && n >= MIN_MODEL_BYTES ? n : null;
const number = n => Number.isSafeInteger(n) && n >= 0;
const stamp = row => row.observedAt || row.fetchedAt || null;
const recent = (row, now) => {
  if (['nostrface','openface','aiseedbank','drforbin'].includes(row.site) && !row.observedAt) return false;
  return stamp(row) > now-HOUR && stamp(row) <= now+60000;
};
const activity = r => r.seeders + r.leechers;
const newest = (a,b) => stamp(b)-stamp(a);
const seeds = (a,b) => b.seeders-a.seeders || newest(a,b);
const active = (a,b) => activity(b)-activity(a) || newest(a,b);
const known = (rows, key) => rows.find(r=>r[key] != null)?.[key] ?? null;

function identity(r) {
  if (/^[a-f0-9]{40}$/i.test(r.infohash)) return r.infohash.toLowerCase();
  if (/^(1220)?[a-f0-9]{64}$/i.test(r.infohashV2)) return r.infohashV2.slice(-64).toLowerCase();
  return null;
}

function groupRows(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = identity(r) || Symbol();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return groups;
}

function summarise(sites, popular, now) {
  const reports = sites.filter(r=>number(r.seeders));
  const fresh = reports.filter(r=>recent(r,now));
  const pair = fresh.filter(r=>number(r.leechers)).sort(active)[0];
  const best = fresh.sort(seeds)[0];
  const report = (popular ? pair : best) || reports.sort(newest)[0] || sites[0];
  const repo = sites.find(r=>r.publisher)?.repo || known(sites,'repo') || sites[0].title || identity(sites[0]) || 'Unnamed listing';
  const magnet = composeMagnet(sites,repo);
  const trackers = magnet ? [...new Set(new URLSearchParams(magnet.slice(8)).getAll('tr'))] : [];
  const trackerReports = sites.flatMap(r=>r.trackerReports || []);
  const listedTrackers=trackers.length || trackerReports.length;
  const reportedExtra=sites.some(r=>r.site==='opentrackr') &&
    ![...trackers,...trackerReports.map(r=>r.tracker)].some(url=>url.includes('tracker.opentrackr.org'));
  const hash = identity(sites[0]);
  return {
    repo, hash, magnet, trackers, sites,
    trackerCount: (listedTrackers + Number(reportedExtra)) || (magnet ? 0 : null),
    sizeBytes: modelSize(known(sites,'sizeBytes')), license: known(sites,'license'),
    spec: known(sites,'spec'), quant: known(sites,'quant'),
    seeders: number(report.seeders) ? report.seeders : null,
    leechers: number(report.leechers) ? report.leechers : null,
    source: report.site, checked: stamp(report), stale: !recent(report,now),
    current: best?.seeders ?? null, activity: pair ? activity(pair) : null,
    request: sites.some(s=>s.request) && !sites.some(s=>s.site==='pirateface' && s.listed),
  };
}

const sorts = ['repo','sizeBytes','seeders','leechers','trackerCount','checked','activity','relevance','views'];
export function listing(rows, opts = {}, now = Date.now()) {
  const {view, source, availability, q = ''} = opts;
  const popular = view === 'popular';
  const groups = groupRows(rows);
  const alternatives = new Map();
  const items = [];
  for (const [key,sites] of groups) {
    if (typeof key === 'string' && sites.some(s=>s.magnet) &&
        sites.some(s=>number(s.seeders) && s.seeders>0 && recent(s,now))) {
      for (const s of sites) if (s.repo) alternatives.set(s.repo.toLowerCase(),key);
    }
  }
  for (const sites of groups.values()) {
    if (sites.every(r=>r.site==='opentrackr')) continue;
    const onTracker=sites.some(r=>r.site==='opentrackr' && recent(r,now));
    if (source==='both') {
      if (!onTracker || !sites.some(r=>r.site==='pirateface' && r.listed)) continue;
    } else if (source==='opentrackr' ? !onTracker : source && !sites.some(r=>r.site===source)) continue;
    if (q && !sites.some(r=>matches(r.repo,q) || matches(r.title,q) || matches([r.repo,r.quant].filter(Boolean).join(' '),q) || identity(r)===q.toLowerCase())) continue;
    const item = summarise(sites,popular,now);
    if (popular && !(item.activity>0)) continue;
    const low = item.current===1 || item.current===2;
    if (view==='at-risk') {
      if (availability==='low' ? !low : item.current!==0) continue;
    } else {
      if (availability==='seeded' && !(item.current>0)) continue;
      if (availability==='zero' && item.current!==0) continue;
      if (availability==='unknown' && item.current!==null) continue;
      if (availability==='magnet' && !item.magnet) continue;
    }
    if (item.current===0) item.alternative = sites.map(s=>alternatives.get(s.repo?.toLowerCase())).find(Boolean);
    item.relevance = q ? relevance(item.repo,q) : 0;
    // View counts arrive with the request; models nobody has opened rank by their
    // seeders as before, behind anything opened in the last 24 hours.
    item.views = (opts.views?.[item.repo] || 0);
    items.push(item);
  }
  const sort = sorts.includes(opts.sort) ? opts.sort :
    (popular ? 'activity' : view==='at-risk' ? 'leechers' : q ? 'relevance' : 'views');
  const dir = opts.dir==='asc' ? 1 : -1;
  const byName = (a,b)=>a.repo.localeCompare(b.repo,'en',{numeric:true}) ||
    (a.hash || '').localeCompare(b.hash || '');
  items.sort((a,b)=>{
    if (sort==='repo') return dir*byName(a,b);
    if (sort==='views') return (b.views-a.views) ||
      Number(a.stale)-Number(b.stale) || (b.seeders??-1)-(a.seeders??-1) || byName(a,b);
    if ((sort==='seeders' || sort==='leechers') && a.stale!==b.stale) return Number(a.stale)-Number(b.stale);
    const missing = Number(a[sort]==null)-Number(b[sort]==null);
    const secondary = sort==='relevance' ? Number(!!b.magnet)-Number(!!a.magnet) ||
      (b.current ?? -1)-(a.current ?? -1) : 0;
    return missing || dir*(a[sort]-b[sort]) || secondary || byName(a,b);
  });
  const total = items.length;
  const page = Math.max(1,Math.min(Math.ceil(total/50),Math.floor(Number(opts.page)) || 1));
  return {items:items.slice((page-1)*50,page*50),total,page,sort,dir:dir>0?'asc':'desc'};
}
