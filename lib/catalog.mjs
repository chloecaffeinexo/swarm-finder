import { composeMagnet } from './magnet.mjs';
import { matches, relevance } from './search.mjs';

import { HOUR, validCount as number, identity, v1Hash, v2Hash, reportedCounts,
  rollup, compareReportedFreshness, requiresObservation } from './reported.mjs';
// A real model pack is never smaller than this. Listings upstream of this size
// (measured 18 December 2026: dealignai/Qwen4-35B-A3B-ABLITERATED-NVFP4 at
// 23,083 bytes and 4 files on OpenFace and NostrFace) are stub or junk packs,
// so their size is treated as unknown instead of being displayed in kilobytes.
const MIN_MODEL_BYTES = 1048576;
const modelSize = n => Number.isSafeInteger(n) && n >= MIN_MODEL_BYTES ? n : null;
export function reportTimestamp(row) {
  return row?.observedAt || row?.fetchedAt || null;
}
export function isReportWithin(row, now, span) {
  if (!row) return false;
  if (requiresObservation.has(row.site) && row.site !== 'opentrackr' && !row.observedAt) return false;
  const t = reportTimestamp(row);
  return Number.isFinite(t) && t > now - span && t <= now + 60000;
}
export function isRecentReport(row, now) {
  return isReportWithin(row, now, HOUR);
}
const stamp = reportTimestamp;
const within = isReportWithin;
const SIX_HOURS = 6 * HOUR;
const recent = isRecentReport;
const activity = r => r.seeders + r.leechers;
const newest = (a,b) => stamp(b)-stamp(a);
const seeds = (a,b) => b.seeders-a.seeders || newest(a,b);
const active = (a,b) => activity(b)-activity(a) || newest(a,b);
const known = (rows, key) => rows.find(r=>r[key] != null)?.[key] ?? null;

const groupedCache = new WeakMap();
export function groupRows(rows) {
  if (Array.isArray(rows)) {
    const hit = groupedCache.get(rows);
    if (hit && hit.len === rows.length && hit.first === rows[0] && hit.last === rows[rows.length - 1]) {
      return hit.groups;
    }
  }
  const aliases = new Map();
  for (const row of rows) {
    const v1 = v1Hash(row), v2 = v2Hash(row);
    if (!v1 || !v2) continue;
    if (!aliases.has(v2)) aliases.set(v2, v1);
    else if (aliases.get(v2) !== v1) aliases.set(v2, null);
  }
  const groups = new Map();
  for (const r of rows) {
    const key = v1Hash(r) || aliases.get(v2Hash(r)) || v2Hash(r) || Symbol();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  if (Array.isArray(rows)) {
    groupedCache.set(rows, { len: rows.length, first: rows[0], last: rows[rows.length - 1], groups });
  }
  return groups;
}


export function inferFormat(sites, repo = '', quant = '') {
  const explicit = known(sites, 'format');
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim().toLowerCase();
  const files = sites.flatMap(s => Array.isArray(s.files) ? s.files : []);
  if (files.some(f => /\.gguf$/i.test(String(f)))) return 'gguf';
  if (files.some(f => /\.safetensors$/i.test(String(f)))) return 'safetensors';
  const hay = [quant, repo, ...sites.map(s => s.title || '')].filter(Boolean).join(' ');
  if (/\bgguf\b|\b(?:ud-)?q[2-8]_[01k]|\biq[1-4]_/i.test(hay)) return 'gguf';
  if (/\bmlx\b/i.test(hay)) return 'mlx';
  if (/\bexl2\b/i.test(hay)) return 'exl2';
  if (/\bawq\b/i.test(hay)) return 'awq';
  if (/\bgptq\b/i.test(hay)) return 'gptq';
  if (/\bnvfp4\b/i.test(hay)) return 'nvfp4';
  if (/\bfp8\b/i.test(hay)) return 'fp8';
  if (/\bsafetensors\b/i.test(hay)) return 'safetensors';
  return null;
}

function summarise(sites, hash, popular, now) {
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
  // The six hour window At risk reads: every report in it shows zero seeders,
  // so the pack has had no seeder for six hours. A positive report anywhere
  // in the window lifts the peak and disqualifies the pack.
  const windowed = sites.filter(r=>number(r.seeders) && within(r,now,SIX_HOURS));
  const peak = windowed.length ? Math.max(...windowed.map(r=>r.seeders)) : null;
  // A pack is junk when every source that reports a size puts it under the
  // minimum: stub listings, not real model weights. Junk packs are excluded
  // from the Browse, Popular and At risk views but stay in search, exports
  // and Worth saving, so nothing becomes undiscoverable.
  const sizes = sites.map(s=>s.sizeBytes).filter(n=>Number.isSafeInteger(n) && n>=0);
  const junk = sizes.length > 0 && Math.max(...sizes) < MIN_MODEL_BYTES;
  const counts = reportedCounts(hash && !junk ? sites : [], now);
  return {
    ...counts, repo, hash, magnet, trackers, sites, named: sites.some(s=>s.repo), peak,
    junk,
    trackerCount: (listedTrackers + Number(reportedExtra)) || (magnet ? 0 : null),
    sizeBytes: modelSize(known(sites,'sizeBytes')), license: known(sites,'license'),
    spec: known(sites,'spec'), quant: known(sites,'quant'),
    format: inferFormat(sites, repo, known(sites,'quant')),
    // A whole-repo bundle carries every quantisation the repository offers;
    // the count comes from the HF revision pass and shows in place of a quant.
    quantBundle: known(sites,'quantBundle'),
    seeders: number(report.seeders) ? report.seeders : null,
    leechers: number(report.leechers) ? report.leechers : null,
    source: report.site, checked: stamp(report), stale: !recent(report,now),
    current: best?.seeders ?? null, activity: pair ? activity(pair) : null,
    request: sites.some(s=>s.request) && !sites.some(s=>s.site==='pirateface' && s.listed),
  };
}

const sorts = ['repo','sizeBytes','seeders','leechers','trackerCount','checked','activity','relevance','views','reportedSeeds','minSizeBytes'];

// One status block per source, used by the Sources page and every catalogue response.
// Each site is summarised from its own rows: how many listings it contributes, how many
// carry tracker counts, and how many of this batch's tracker checks failed. The feed's
// status fields (fetchedAt, attemptedAt, failed, partial, checked, eligible) travel
// alongside. Counting from the merged catalogue rows instead would report the same total
// for every source, so the summary only ever reads the site's own feed. hfmeta and pings
// are bookkeeping feeds for the metadata enrichment and the liveness pings, not sources,
// and never appear here.
export function sourceStatus(source, ping, now = Date.now()) {
  const checkWindow = 26 * HOUR;
  if (!ping?.at || ping.at <= now - checkWindow || ping.at > now + 60000) {
    return { state: 'unchecked', reason: 'No recent check' };
  }
  if (ping.ok === false) return { state: 'offline', reason: 'Latest check received no answer' };
  const reason = source.failed ? (source.failureReason
      ? `Latest import failed: ${source.failureReason}`
      : 'Latest import failed or was incomplete')
    : source.failedScrapes ? 'Some tracker checks failed'
    : source.partial && source.site !== 'pirateface' ? 'Coverage is incomplete'
    : !source.fetchedAt || source.fetchedAt <= now - checkWindow ? 'Successful import overdue'
    : requiresObservation.has(source.site) && source.count &&
      (!source.latestObservedAt || source.latestObservedAt <= now - checkWindow) ? 'Count observations overdue' : null;
  return reason ? { state: 'partial', reason } : { state: 'healthy', reason: null };
}

export function sourceSummaries(feeds, now = Date.now()) {
  const pings = new Map((feeds.pings?.rows || []).map(p => [p.name, p]));
  return Object.entries(feeds).filter(([site]) => !['hfmeta','family','pings'].includes(site))
    .map(([site,{rows = [], ...status}]) => {
      const summary = {
        site, ...status, count: rows.length,
        failedScrapes: rows.filter(r => r.scrapeFailed).length,
        measured: rows.filter(r => number(r.seeders)).length,
        latestObservedAt: rows.reduce((n,r) => Number.isFinite(r.observedAt) ? Math.max(n,r.observedAt) : n,0) || null,
      };
      return { ...summary, ...sourceStatus(summary, pings.get(site), now) };
    });
}

// How a model's packs are ordered, and which one leads the row. The lead pack is
// what the catalogue shows: its magnet, counts and check time stand for the model.
const freshFirst = (a,b) => Number(a.stale)-Number(b.stale);
const byHealth = (a,b) => freshFirst(a,b) || (b.current ?? -1)-(a.current ?? -1) ||
  (b.activity ?? -1)-(a.activity ?? -1) || (b.checked ?? 0)-(a.checked ?? 0) || (b.hash||'').localeCompare(a.hash||'');
const byRisk = (qualifies) => (a,b) => Number(qualifies(b))-Number(qualifies(a)) || byHealth(a,b);

export function listing(rows, opts = {}, now = Date.now()) {
  const {view, source, availability, q = '', model, repositories} = opts;
  const popular = view === 'popular';
  const risk = view === 'at-risk';
  const low = availability === 'low';
  // The curated views (Browse, Popular, At risk) drop junk packs: sub-MiB stub
  // listings. A search query keeps them findable, the export keeps them for
  // completeness, and Worth saving is the Pirate Face mirror's own picks.
  const curated = !model && !opts.all && !q && (popular || risk || !view || view === 'browse');
  // At risk reads the six hour window: a pack qualifies when its peak seeder
  // report in that window is zero, or one or two for the low filter.
  const qualifies = p => low ? (p.peak>=1 && p.peak<=2) : p.peak===0;
  const groups = groupRows(rows);
  const alternatives = new Map();
  for (const [key,sites] of groups) {
    if (typeof key === 'string' && sites.some(s=>s.magnet) &&
        sites.some(s=>number(s.seeders) && s.seeders>0 && recent(s,now))) {
      for (const s of sites) if (s.repo) alternatives.set(s.repo.toLowerCase(),key);
    }
  }
  // Swarm items first: one per infohash, sources merged, search applied per swarm
  // because titles and quants differ between packs.
  const swarms = [];
  const fullCounts = new Map();
  for (const [key, sites] of groups) {
    if (sites.every(r=>r.site==='opentrackr')) continue;
    const repoKey = model?.toLowerCase();
    if (q || repositories) {
      const name = sites.find(r=>r.publisher)?.repo || known(sites,'repo');
      const repo = name?.toLowerCase();
      if (repositories && !repositories.has(repo)) continue;
      if (q && repo) fullCounts.set(repo,(fullCounts.get(repo) || 0)+1);
    }
    if (repoKey && !sites.some(r => r.repo?.toLowerCase() === repoKey)) continue;
    if (q && !sites.some(r=>matches(r.repo,q) || matches(r.title,q) || matches([r.repo,r.quant].filter(Boolean).join(' '),q) || identity(r)===q.toLowerCase() || v2Hash(r)===q.toLowerCase())) continue;
    const item = summarise(sites,typeof key === 'string' ? key : null,popular,now);
    if (repoKey && item.repo.toLowerCase() !== repoKey) continue;
    if (item.current===0) item.alternative = sites.map(s=>alternatives.get(s.repo?.toLowerCase())).find(Boolean);
    item.relevance = q ? relevance(item.repo,q) : 0;
    item.views = (opts.views?.[item.repo] || 0);
    swarms.push(item);
  }
  // Then one row per model: packs of the same repository fold into a single row
  // led by its best pack, so the catalogue never shows the same model twice.
  const models = new Map();
  for (const pack of swarms) {
    const key = pack.named ? pack.repo.toLowerCase() : null;
    if (!key) { models.set(Symbol(), [pack]); continue; }
    if (!models.has(key)) models.set(key, []);
    models.get(key).push(pack);
  }
  // Pass-two filters: owner, format, shared hash, licence, quantisation, size
  // and minimum recent seeders. When pack filters are combined, the SAME pack
  // must satisfy every active pack criterion across both results and exports.
  const owner = String(opts.owner || '').trim().toLowerCase();
  const format = String(opts.format || '').trim().toLowerCase();
  const hash = String(opts.hash || '').trim().toLowerCase();
  const license = opts.license || '';
  const quant = String(opts.quant || '').toLowerCase();
  const size = v => { const n = Number(v); return v==null || v==='' || !Number.isFinite(n) ? null : n; };
  const minSize = size(opts.minSize);
  const maxSize = size(opts.maxSize);
  const rawMinSeeders = opts.minSeeders;
  const minSeeders = rawMinSeeders == null || rawMinSeeders === ''
    ? null
    : (Number.isFinite(Number(rawMinSeeders)) && Number(rawMinSeeders) >= 0 ? Math.floor(Number(rawMinSeeders)) : null);
  const packOwner = p => p.named && p.repo.includes('/') && p.repo.split('/')[0].toLowerCase() === owner;
  const packFormat = p => format === 'unknown' ? p.format == null : p.format === format;
  const packHash = p => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash) &&
    ((p.hash && p.hash.toLowerCase() === hash) || p.sites.some(r => v1Hash(r) === hash || v2Hash(r) === hash));
  const packLicense = p => license === 'unknown' ? p.license == null : p.license === license;
  const packQuant = p => quant === 'unknown' ? p.quant == null :
    p.quant ? p.quant.toLowerCase().includes(quant) : false;
  const packSize = p => p.sizeBytes != null &&
    (minSize == null || p.sizeBytes >= minSize) && (maxSize == null || p.sizeBytes <= maxSize);
  // Unknown is never zero: p.current is strictly a recent (<1h) numeric count.
  const packMinSeeders = p => p.current != null && p.current >= minSeeders;
  const packSource = p => source === 'both'
    ? p.sites.some(r => r.site === 'opentrackr' && recent(r, now)) && p.sites.some(r => r.site === 'pirateface' && r.listed)
    : source === 'opentrackr' ? p.sites.some(r => r.site === 'opentrackr' && recent(r, now))
    : source ? p.sites.some(r => r.site === source) : true;
  const hasPackFilters = Boolean(license || quant || format || hash || minSize != null || maxSize != null || minSeeders != null);
  const items = [];
  const licenses = new Set();
  const quants = new Set();
  const formats = new Set();
  for (const modelPacks of models.values()) {
    let packs = curated ? modelPacks.filter(p=>!p.junk) : modelPacks;
    if (!packs.length) continue;
    if (owner && !packs.some(packOwner)) continue;
    const onTracker=packs.some(p=>p.sites.some(r=>r.site==='opentrackr' && recent(r,now)));
    if (source==='both') {
      if (!onTracker || !packs.some(p=>p.sites.some(r=>r.site==='pirateface' && r.listed))) continue;
    } else if (source==='opentrackr' ? !onTracker : source && !packs.some(p=>p.sites.some(r=>r.site===source))) continue;
    if (popular && !packs.some(p=>p.activity>0)) continue;
    // Facets are gathered after the view filters but before the pack filters,
    // so choosing a licence or format never empties the facet list itself.
    for (const p of packs) {
      if (p.license) licenses.add(p.license);
      if (p.quant) quants.add(p.quant);
      if (p.format) formats.add(p.format);
    }
    if (hasPackFilters) {
      packs = packs.filter(p =>
        (!source || packSource(p)) &&
        (!license || packLicense(p)) &&
        (!quant || packQuant(p)) &&
        (!format || packFormat(p)) &&
        ((minSize == null && maxSize == null) || packSize(p)) &&
        (!hash || packHash(p)) &&
        (minSeeders == null || packMinSeeders(p))
      );
      if (!packs.length) continue;
    }
    if (risk ? !packs.some(qualifies) :
      availability==='seeded' && !packs.some(p=>p.current>0) ||
      availability==='zero' && !(packs.some(p=>p.current===0) && packs.every(p=>p.current===0 || p.current==null)) ||
      availability==='unknown' && !packs.every(p=>p.current==null) ||
      availability==='magnet' && !packs.some(p=>p.magnet)) continue;
    const byLead = popular ? ((a,b)=>(b.activity ?? -1)-(a.activity ?? -1) || byHealth(a,b))
      : risk ? byRisk(qualifies) : byHealth;
    packs.sort(byLead);
    const lead = packs[0];
    const eligible = packs.filter(p => p.hash && !p.junk);
    const reports = eligible.flatMap(p => p.contributions);
    const totals = rollup(reports, now, eligible.some(p => p.partialCounts || p.reportedSeeds == null));
    const sizes = packs.map(p => p.sizeBytes).filter(n => n != null);
    const { contributions, ...legacyLead } = lead;
    const item = {...legacyLead, ...totals, packs, packCount:packs.length,
      minSizeBytes:sizes.length ? Math.min(...sizes) : null,
      maxSizeBytes:sizes.length ? Math.max(...sizes) : null,
      partialSizes:sizes.length < packs.length,
      matchingPacks:!!q && packs.length < (fullCounts.get(lead.repo.toLowerCase()) || 0),
      relevance:packs.some(p=>p.relevance>0) ? Math.max(...packs.map(p=>p.relevance)) : 0,
      views:(opts.views?.[lead.repo] || 0),
      request:packs.some(p=>p.request)};
    items.push(item);
  }
  const sort = sorts.includes(opts.sort) ? opts.sort :
    (popular ? 'activity' : risk ? 'leechers' : q ? 'relevance' : 'views');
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
    return missing || dir*(a[sort]-b[sort]) || secondary ||
      (sort==='reportedSeeds' ? compareReportedFreshness(a,b) : 0) || byName(a,b);
  });
  const total = items.length;
  const swarmsCount = items.reduce((n,m)=>n+m.packCount,0);
  const page = Math.max(1,Math.min(Math.ceil(total/50),Math.floor(Number(opts.page)) || 1));
  return {items:opts.all===true ? items : items.slice((page-1)*50,page*50),total,swarms:swarmsCount,page,sort,dir:dir>0?'asc':'desc',
    licenses:[...licenses].sort().slice(0,60),
    quants:[...quants].sort().slice(0,80),
    formats:[...formats].sort().slice(0,30)};
}
