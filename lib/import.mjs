import { keepLastCounts } from './reported.mjs';
import {atomicRows, trackerFeed} from './tracker.mjs';
import { worthSaving } from './worthsaving.mjs';
import { enrichRows, reviseRows } from './hf-meta.mjs';
import { familyRows } from './family.mjs';
import { verifyPacks } from './verify.mjs';
import { pingSources } from './pings.mjs';
import {
  NF_URL, ASB_URL, ASB_STATS_URL, MR_URL, DRF_URL, LA_URL,
  getText, getJSON, parseSnapshot, openFaceRow, openFaceSnapshot, parseNostrface, parseSeedbank,
  joinSeedbankStats, parseDrforbin, parseModelregistry, registryHashes, parseLibreagi,
  attachScrape, OFFICIAL_DROPS, mapLimit, pfLookup, pfQuantLookup, timestamp
} from './sources.mjs';

const MINUTE = 60000;
const deadline = 18000;

// A failed fetch or a truncated catalogue must never advance the previous timestamp.
// The reason travels with the failure: "the source said no" and "the body outgrew
// our own cap" are different problems with different fixes, and a feed that reports
// only "failed" while holding every one of its rows sends someone to look at the
// source site instead of at this file (issue #1, 23 December 2026).
export async function collect(previous, load, clock = Date.now) {
  const attemptedAt = clock();
  try {
    const rows = await load();
    if (!rows?.length || rows.length < (previous?.rows.length || 0) * 0.7) throw Error('incomplete');
    const fetchedAt = clock();
    return {attemptedAt, fetchedAt, rows:keepLastCounts(rows.map(row => ({...row, fetchedAt:row.fetchedAt || fetchedAt})), previous?.rows)};
  } catch (error) {
    return {...previous, rows:previous?.rows || [], attemptedAt, failed:true,
      failureReason: String(error?.message || error || 'unknown').slice(0, 120)};
  }
}

async function registry(old) {
  const rows = parseModelregistry(await getText(MR_URL));
  const known = new Map((old?.rows || []).map(r => [r.torrentUrl, r]));
  const pending = [];
  for (const row of rows) {
    const prev = known.get(row.torrentUrl);
    if (prev?.infohash && Date.now() - prev.resolvedAt < 24*60*MINUTE) {
      for (const key of ['infohash','infohashV2','fileCount','magnet','resolvedAt']) row[key] = prev[key];
    } else pending.push(row);
  }
  // Keep the sweep bounded even on a cold start. Unresolved cards still link to the torrent.
  await registryHashes(pending.slice(0, 12));
  for (const r of pending) if (r.infohash) r.resolvedAt = Date.now();
  return rows;
}

// Quant enumeration (22 December 2026): a repo's lookup names every pack Pirate Face
// holds for it, and each quant resolves by ID to its own swarm. The extra requests
// are budgeted per cycle and spent only on this batch's repos, so the full catalogue
// completes over cycles as the cursor sweeps it. Pure so the budget is testable.
export function planQuantWork(values, budget = 32) {
  const plan = [];
  for (const v of values || []) {
    const repo = v?.rows?.find(r => r.listed)?.repo;
    if (!repo || !Array.isArray(v.quantIds)) continue;
    for (const q of v.quantIds) {
      if (plan.length >= budget) return plan;
      plan.push({ repo, quantId: q.quant, label: q.label });
    }
  }
  return plan;
}

async function pirateFace(feeds, previous) {
  const attemptedAt = Date.now();
  const hits = await getJSON('https://pirateface.co/api/catalog/search?q=').catch(()=>null);
  const repos = [...new Set(Object.values(feeds).flatMap(f=>f.rows.map(r=>r.repo))
    .filter(r=>r?.includes('/')))].sort();
  const cursor = (previous?.cursor || 0) % Math.max(1, repos.length);
  const recent = Array.isArray(hits) ? hits.filter(h=>h.type !== 'dataset').map(h=>h.repoId).filter(Boolean) : [];
  const start = Math.floor(attemptedAt / (15*MINUTE))*4 % (recent.length || 1);
  const batch = [...new Set([...recent.concat(recent).slice(start,start+4),
    ...repos.concat(repos).slice(cursor,cursor+12)])];
  // twin: true keeps the v1.1 fallback chain (the by-hash status endpoint) in the
  // scheduled import only; the interactive search path dropped it as part of the
  // search budget (21 December 2026). Every pack the packs[] array names comes
  // through in the same response, so those rows need no flag (22 December 2026).
  const values = await mapLimit(batch, 4, repo=>pfLookup(repo, { twin: true }).catch(()=>null));
  const checked = new Set(batch.filter((_,i)=>['listed','absent'].includes(values[i]?.status)));
  if (!checked.size) return {feed:{...previous, attemptedAt, failed:true, rows:previous?.rows || []}, packFiles:new Map()};
  const kept = (previous?.rows || []).filter(r=>!checked.has(r.repo) && attemptedAt-r.fetchedAt < 7*24*60*MINUTE);
  const rows = values.flatMap(v=>v?.rows || []).filter(r=>r.listed).map(r=>{
    const hit = Array.isArray(hits) && hits.find(h=>h.repoId===r.repo);
    return {...r, license:r.license || hit?.license || null,
      sizeBytes:r.sizeBytes ?? ((!r.quantId && !r.seedersSource && Number(hit?.sizeBytes)) || null)};
  });
  // Pack file lists ride on the lookup values, keyed by infohash, for the
  // Hugging Face comparison in lib/verify.mjs; they never persist on rows.
  const packFiles = new Map();
  for (const v of values) {
    const served = v?.rows?.find(r=>r.listed && r.infohash);
    if (served && v.files) packFiles.set(String(served.infohash).toLowerCase(), v.files);
  }
  // Quant packs resolve after the served rows, inside the per-cycle budget. A pack
  // whose hash is already in hand (the served pack, an earlier quant, a twin) is
  // not fetched again: one swarm, one row.
  const seenHashes = new Set(rows.filter(r=>r.infohash).map(r=>String(r.infohash).toLowerCase()));
  const quantPlan = planQuantWork(values);
  const quantPacks = [];
  const resolvedQuant = new Set();
  if (quantPlan.length) {
    const quantVals = await mapLimit(quantPlan, 4, p=>pfQuantLookup(p.repo,p.quantId,p.label).catch(()=>null));
    for (const [index,v] of quantVals.entries()) {
      const {repo,quantId}=quantPlan[index];
      if (['absent','listed'].includes(v?.status)) resolvedQuant.add(`${repo.toLowerCase()}#${quantId}`);
      if (v?.status !== 'listed' || !v.row) continue;
      const h = v.row.infohash ? String(v.row.infohash).toLowerCase() : null;
      if (h) { if (seenHashes.has(h)) continue; seenHashes.add(h); }
      quantPacks.push(v.row);
      if (h && v.files) packFiles.set(h, v.files);
    }
  }
  // A re-checked repo's quant packs survive re-resolution by a day, so a budget
  // cut never flickers packs out of the catalogue.
  const stillListed = new Set(rows.map(r => r.repo));
  const quantKept = (previous?.rows || []).filter(r=>r.quantId && stillListed.has(r.repo)
    && attemptedAt-(r.fetchedAt||0) < 24*60*MINUTE
    && !seenHashes.has(r.infohash?.toLowerCase())
    && !resolvedQuant.has(`${r.repo.toLowerCase()}#${r.quantId}`));
  return {feed:{rows:keepLastCounts([...rows,...kept,...quantKept,...quantPacks].slice(0,6000), previous?.rows), attemptedAt, fetchedAt:Date.now(), cursor:cursor+12,
    partial:true, checked:checked.size, failed:checked.size < batch.length}, packFiles};
}

export async function refresh(old = {}, mirrorText) {
  const loaders = {
    atomicchat: atomicRows,
    // The snapshot needs the snapshot budget, not the 8 MiB page default: the slim
    // snapshot passed 8 MiB during 23 December 2026 and this loader, alone among
    // OpenFace's readers, inherited that default. Every refresh then threw
    // 'upstream body too large', collect() retained the previous rows and the
    // source reported itself failed while holding all 2,081 listings (issue #1).
    // OpenFace itself is still tried first, for freshness; the hourly trimmed
    // mirror is the fallback, so an OpenFace problem costs one cycle of freshness
    // instead of a failed feed that the health check has to report.
    openface: async () => (mirrorText
      ? parseSnapshot(mirrorText)
      : await openFaceSnapshot()).filter(e=>e.manifest?.repo_type === 'model' && e.manifest.repo_id).map(openFaceRow),
    nostrface: async () => {
      const doc = await getJSON(NF_URL,deadline).catch(()=>null);
      return parseNostrface(doc?.archives?.length ? doc : await getJSON(NF_URL,deadline));
    },
    aiseedbank: async () => {
      const [html, stats] = await Promise.all([getText(ASB_URL,deadline),getJSON(ASB_STATS_URL,deadline)]);
      if (!stats?.hashes || !Object.keys(stats.hashes).length) throw Error('no stats');
      const rows = joinSeedbankStats(parseSeedbank(html),stats);
      if (!rows.some(r=>Number.isFinite(r.seeders))) throw Error('no counts');
      return rows;
    },
    drforbin: async () => {
      const rows = await attachScrape(parseDrforbin(await getText(DRF_URL)));
      const prior = new Map((old.drforbin?.rows || []).map(r=>[r.infohash,r]));
      return rows.map(r=>r.observedAt ? r : {...(prior.get(r.infohash) || r), scrapeFailed:true});
    },
    modelregistry: () => registry(old.modelregistry),
    libreagi: async () => parseLibreagi(await getJSON(LA_URL,deadline)),
    mistral: async () => OFFICIAL_DROPS.map(r=>({...r, site:'mistral', listed:true,
      observedAt:timestamp(r.date), fetchedAt:timestamp(r.date)}))
  };
  const feeds = Object.fromEntries(await Promise.all(Object.entries(loaders).map(async ([site,load]) =>
    [site, await collect(old[site],load)])));
  feeds.mistral.fetchedAt = null;
  feeds.mistral.attemptedAt = null;
  const pirate = await pirateFace(feeds,old.pirateface);
  feeds.pirateface = pirate.feed;
  feeds.opentrackr = await trackerFeed(feeds,old.opentrackr);
  // A display-only feed: its rows never enter the listings, only the Worth saving page.
  feeds.worthsaving = await worthSaving(old.worthsaving);
  // Hugging Face metadata fills quant, size and licence where every pack of a
  // model lacks them; bookkeeping rows persist in the snapshot as the hfmeta feed.
  feeds.hfmeta = await enrichRows(feeds, old.hfmeta);
  // The revision pass then pins pack-level quants the model pass cannot: the
  // HF tree at the exact commit a torrent was cut from gives a single tag, a
  // revision dtype, a size-matched weight file, or a whole-repo bundle count.
  // Same feed, same budget, same cache discipline; never blocks the refresh.
  feeds.hfmeta = await reviseRows(feeds, feeds.hfmeta);
  // The family pass pulls Pirate Face's lineage: every repo quantised,
  // finetuned or modified from each model, grouped as their page groups them.
  // Its own budget and weekly cache, bookkeeping rows in the `family` feed.
  feeds.family = await familyRows(feeds, old.family);
  // Verification needs both sides in hand: the pack file lists gathered during
  // the Pirate Face sweep and the Hugging Face repo's own file list, fetched
  // here within its own budget. It only writes small summaries onto pack rows,
  // so a failure changes nothing about the catalogue.
  try { await verifyPacks(feeds, pirate.packFiles); } catch { /* never blocks the refresh */ }
  // One ping per source site per cycle: any HTTP answer means the site is up.
  // The tracker's state comes from its own scrape in the same cycle.
  feeds.pings = await pingSources(old.pings, feeds.opentrackr.eligible ? feeds.opentrackr.checked : null);
  return feeds;
}
