// Compact, magnet-free, dictionary-encoded search index for Swarm Finder.
// Preserves exact multi-filter, facet, grouping, relevance, sorting, and
// pagination semantics of lib/catalog.mjs while staying well under 500 KB gzip.
// Full magnets, tracker lists, and pack details lazy-load on demand from
// hash-bucketed model shards (data/models/<bucket>.json).

import { createHash } from 'node:crypto';
import { listing, isRecentReport } from './catalog.mjs';
import { matches, relevance } from './search.mjs';

const SORTS = ['views', 'reportedSeeds', 'seeders', 'leechers', 'activity', 'sizeBytes', 'checked', 'repo', 'relevance', 'minSizeBytes', 'trackerCount'];

export function modelBucket(repo) {
  const key = String(repo || '').trim().toLowerCase();
  return createHash('sha256').update(key).digest('hex').slice(0, 2); // 256 buckets (00..ff) or masked to 128
}

export function modelShardId(repo, shardCount = 128) {
  const hex = createHash('sha256').update(String(repo || '').trim().toLowerCase()).digest('hex').slice(0, 4);
  const idx = parseInt(hex, 16) % shardCount;
  return idx.toString(16).padStart(2, '0');
}

function makeDict() {
  const map = new Map();
  const list = [];
  return {
    intern(val) {
      if (val == null || val === '') return -1;
      const s = String(val);
      let idx = map.get(s);
      if (idx === undefined) {
        idx = list.length;
        map.set(s, idx);
        list.push(s);
      }
      return idx;
    },
    list,
  };
}

/**
 * Build a compact search index from raw catalogue rows at a given frozen timestamp.
 * Reuses lib/catalog.mjs listing({ all: true }) so pack aggregation, junk detection,
 * stale classification, and reported-seed rollups match the canonical engine exactly.
 */
export function buildSearchIndex(rows, {
  editionId = 'dev',
  generatedAt = Date.now(),
  lastFetch = generatedAt,
  completeness = 'partial',
  worthSavingRows = [],
  shardCount = 128,
} = {}) {
  const all = listing(rows, { all: true }, generatedAt);
  const sitesDict = makeDict();
  const licDict = makeDict();
  const fmtDict = makeDict();
  const quantDict = makeDict();

  const downloadsMap = new Map();
  for (const w of worthSavingRows || []) {
    if (w?.repo && Number.isFinite(w.downloads)) {
      downloadsMap.set(String(w.repo).toLowerCase(), w.downloads);
    }
  }

  // Encode each model + its compact packs (no magnet strings, no tracker arrays).
  // Pack tuple:
  // [0:hash, 1:siteIdxArr, 2:licIdx, 3:fmtIdx, 4:quantIdx, 5:sizeBytes, 6:seeders, 7:leechers,
  //  8:current, 9:peak, 10:activity, 11:checkedSec, 12:flagsBitmask, 13:reportedSeeds, 14:reportedLeechers,
  //  15:oldestReportSec, 16:sourceSiteIdx, 17:onTrackerRecent(0/1), 18:pfListed(0/1), 19:v2HashOrNull]
  // flagsBitmask: 1=stale, 2=junk, 4=hasMagnet, 8=gated, 16=request, 32=named, 64=hasStaleReports, 128=allReportsStale, 256=unknownReportAge, 512=partialCounts
  const models = [];

  for (const item of all.items) {
    const repo = item.repo;
    const shard = modelShardId(repo, shardCount);
    const dl = downloadsMap.get(String(repo).toLowerCase()) ?? null;
    const encodedPacks = [];

    for (const p of item.packs || []) {
      const siteNames = [...new Set((p.sites || []).map(s => s.site).filter(Boolean))];
      const siteIdxArr = siteNames.map(s => sitesDict.intern(s));
      const onTrackerRecent = (p.sites || []).some(r => r.site === 'opentrackr' && isRecentReport(r, generatedAt)) ? 1 : 0;
      const pfListed = (p.sites || []).some(r => r.site === 'pirateface' && r.listed) ? 1 : 0;
      const gated = (p.sites || []).some(r => r.gated) ? 1 : 0;
      const v2 = (p.sites || []).map(r => r.infohashV2).find(h => typeof h === 'string' && h.length === 64) || null;
      const altTitles = [...new Set((p.sites || []).map(r => r.title).filter(t => t && t !== repo))];
      const altQuants = [...new Set((p.sites || []).map(r => r.quant).filter(qVal => qVal && qVal !== p.quant))].map(qVal => quantDict.intern(qVal));

      let flags = 0;
      if (p.stale) flags |= 1;
      if (p.junk) flags |= 2;
      if (p.magnet) flags |= 4;
      if (gated) flags |= 8;
      if (p.request) flags |= 16;
      if (p.named) flags |= 32;
      if (p.hasStaleReports) flags |= 64;
      if (p.allReportsStale) flags |= 128;
      if (p.unknownReportAge) flags |= 256;
      if (p.partialCounts) flags |= 512;

      encodedPacks.push([
        p.hash || null,
        siteIdxArr,
        licDict.intern(p.license),
        fmtDict.intern(p.format),
        quantDict.intern(p.quant),
        p.sizeBytes ?? null,
        p.seeders ?? null,
        p.leechers ?? null,
        p.current ?? null,
        p.peak ?? null,
        p.activity ?? null,
        p.checked ? Math.floor(p.checked / 1000) : 0,
        flags,
        p.reportedSeeds ?? null,
        p.reportedLeechers ?? null,
        p.oldestReportAt ? Math.floor(p.oldestReportAt / 1000) : 0,
        sitesDict.intern(p.source),
        onTrackerRecent,
        pfListed,
        v2,
        altTitles.length ? altTitles : null,
        altQuants.length ? altQuants : null,
        p.trackerCount ?? null,
      ]);
    }

    // Store model-level rollup values from canonical listing() so reportedSeeds matches exactly.
    models.push([
      repo,
      shard,
      item.named ? 1 : 0,
      item.reportedSeeds ?? null,
      item.reportedLeechers ?? null,
      item.oldestReportAt ? Math.floor(item.oldestReportAt / 1000) : 0,
      (item.hasStaleReports ? 1 : 0) | (item.allReportsStale ? 2 : 0) | (item.unknownReportAge ? 4 : 0) | (item.partialCounts ? 8 : 0),
      dl,
      encodedPacks,
    ]);
  }

  return {
    schemaVersion: 1,
    editionId,
    completeness,
    generatedAt,
    lastFetch,
    shardCount,
    totalModels: models.length,
    totalSwarms: all.swarms,
    dicts: {
      sites: sitesDict.list,
      licenses: licDict.list,
      formats: fmtDict.list,
      quants: quantDict.list,
    },
    models,
  };
}

function compareReportedFreshness(a, b) {
  const rank = x => x.unknownReportAge ? 2 : x.allReportsStale ? 1 : 0;
  return rank(a) - rank(b) || (b.oldestReportAt || 0) - (a.oldestReportAt || 0);
}

/**
 * Query the compact search index with exact parity to lib/catalog.mjs listing().
 * Works identically in Node.js (API/tests) and in a browser Web Worker (offline/static).
 */
export function querySearchIndex(index, opts = {}) {
  const { view, source, availability, q = '', model, views: viewsMap = {} } = opts;
  const popular = view === 'popular';
  const risk = view === 'at-risk';
  const low = availability === 'low';
  const curated = !model && !opts.all && !q && (popular || risk || !view || view === 'browse');
  const qualifies = p => low ? (p.peak >= 1 && p.peak <= 2) : p.peak === 0;

  const { sites: sDict, licenses: lDict, formats: fDict, quants: qDict } = index.dicts;
  const repoKey = model ? String(model).trim().toLowerCase() : null;
  const qLower = String(q || '').trim().toLowerCase();

  const owner = String(opts.owner || '').trim().toLowerCase();
  const format = String(opts.format || '').trim().toLowerCase();
  const hash = String(opts.hash || '').trim().toLowerCase();
  const license = opts.license || '';
  const quant = String(opts.quant || '').toLowerCase();
  const parseSize = v => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? null : n; };
  const minSize = parseSize(opts.minSize);
  const maxSize = parseSize(opts.maxSize);
  const rawMinSeeders = opts.minSeeders;
  const minSeeders = rawMinSeeders == null || rawMinSeeders === ''
    ? null
    : (Number.isFinite(Number(rawMinSeeders)) && Number(rawMinSeeders) >= 0 ? Math.floor(Number(rawMinSeeders)) : null);
  const hasPackFilters = Boolean(license || quant || format || hash || minSize != null || maxSize != null || minSeeders != null);

  const freshFirst = (a, b) => Number(a.stale) - Number(b.stale);
  const byHealth = (a, b) => freshFirst(a, b) || (b.current ?? -1) - (a.current ?? -1) ||
    (b.activity ?? -1) - (a.activity ?? -1) || (b.checked ?? 0) - (a.checked ?? 0) || (b.hash || '').localeCompare(a.hash || '');
  const byRisk = (a, b) => Number(qualifies(b)) - Number(qualifies(a)) || byHealth(a, b);

  const items = [];
  const licenses = new Set();
  const quants = new Set();
  const formats = new Set();

  for (const m of index.models) {
    const [repo, shard, namedFlag, mRepSeeds, mRepLeechers, mOldestSec, mFlags, downloads, rawPacks] = m;
    const named = namedFlag === 1;
    const repoLower = repo.toLowerCase();

    if (repoKey && repoLower !== repoKey) continue;

    // Decode packs for this model (only after cheap model-level checks).
    let packs = [];
    for (const rp of rawPacks) {
      const pHash = rp[0];
      const pSites = rp[1].map(i => sDict[i]);
      const pLic = rp[2] >= 0 ? lDict[rp[2]] : null;
      const pFmt = rp[3] >= 0 ? fDict[rp[3]] : null;
      const pQuant = rp[4] >= 0 ? qDict[rp[4]] : null;
      const flags = rp[12];
      const pV2 = rp[19] || null;
      const pAltTitles = rp[20] || null;
      const pAltQuants = rp[21] ? rp[21].map(i => qDict[i]) : null;

      if (q) {
        const hit = matches(repo, q) ||
          (pAltTitles && pAltTitles.some(t => matches(t, q))) ||
          (pQuant && matches(`${repo} ${pQuant}`, q)) ||
          (pAltQuants && pAltQuants.some(aq => matches(`${repo} ${aq}`, q))) ||
          (pHash && pHash.toLowerCase() === qLower) ||
          (pV2 && pV2.toLowerCase() === qLower);
        if (!hit) continue;
      }

      packs.push({
        repo,
        shard,
        trackerCount: rp[22] ?? null,
        hash: pHash,
        v2Hash: pV2,
        sites: pSites,
        license: pLic,
        format: pFmt,
        quant: pQuant,
        sizeBytes: rp[5],
        seeders: rp[6],
        leechers: rp[7],
        current: rp[8],
        peak: rp[9],
        activity: rp[10],
        checked: rp[11] ? rp[11] * 1000 : 0,
        stale: Boolean(flags & 1),
        junk: Boolean(flags & 2),
        hasMagnet: Boolean(flags & 4),
        gated: Boolean(flags & 8),
        request: Boolean(flags & 16),
        named: Boolean(flags & 32),
        hasStaleReports: Boolean(flags & 64),
        allReportsStale: Boolean(flags & 128),
        unknownReportAge: Boolean(flags & 256),
        partialCounts: Boolean(flags & 512),
        reportedSeeds: rp[13],
        reportedLeechers: rp[14],
        oldestReportAt: rp[15] ? rp[15] * 1000 : null,
        source: rp[16] >= 0 ? sDict[rp[16]] : null,
        onTrackerRecent: rp[17] === 1,
        pfListed: rp[18] === 1,
      });
    }

    if (!packs.length) continue;
    const totalPacksForModel = rawPacks.length;
    if (curated) packs = packs.filter(p => !p.junk);
    if (!packs.length) continue;

    if (owner && !(named && repo.includes('/') && repo.split('/')[0].toLowerCase() === owner)) continue;

    const onTracker = packs.some(p => p.onTrackerRecent);
    if (source === 'both') {
      if (!onTracker || !packs.some(p => p.pfListed)) continue;
    } else if (source === 'opentrackr' ? !onTracker : source && !packs.some(p => p.sites.includes(source))) {
      continue;
    }

    if (popular && !packs.some(p => (p.activity ?? 0) > 0)) continue;

    for (const p of packs) {
      if (p.license) licenses.add(p.license);
      if (p.quant) quants.add(p.quant);
      if (p.format) formats.add(p.format);
    }

    if (hasPackFilters) {
      packs = packs.filter(p => {
        if (source) {
          const okSrc = source === 'both'
            ? (p.onTrackerRecent && p.pfListed)
            : source === 'opentrackr' ? p.onTrackerRecent : p.sites.includes(source);
          if (!okSrc) return false;
        }
        if (license && (license === 'unknown' ? p.license != null : p.license !== license)) return false;
        if (quant && (quant === 'unknown' ? p.quant != null : !(p.quant && p.quant.toLowerCase().includes(quant)))) return false;
        if (format && (format === 'unknown' ? p.format != null : p.format !== format)) return false;
        if ((minSize != null || maxSize != null)) {
          if (p.sizeBytes == null) return false;
          if (minSize != null && p.sizeBytes < minSize) return false;
          if (maxSize != null && p.sizeBytes > maxSize) return false;
        }
        if (hash) {
          if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash)) return false;
          if ((p.hash || '').toLowerCase() !== hash && (p.v2Hash || '').toLowerCase() !== hash) return false;
        }
        if (minSeeders != null && (p.current == null || p.current < minSeeders)) return false;
        return true;
      });
      if (!packs.length) continue;
    }

    if (risk) {
      if (!packs.some(qualifies)) continue;
    } else if (availability === 'seeded' && !packs.some(p => (p.current ?? 0) > 0)) {
      continue;
    } else if (availability === 'zero' && !(packs.some(p => p.current === 0) && packs.every(p => p.current === 0 || p.current == null))) {
      continue;
    } else if (availability === 'unknown' && !packs.every(p => p.current == null)) {
      continue;
    } else if (availability === 'magnet' && !packs.some(p => p.hasMagnet)) {
      continue;
    }

    const byLead = popular
      ? ((a, b) => (b.activity ?? -1) - (a.activity ?? -1) || byHealth(a, b))
      : risk ? byRisk : byHealth;
    packs.sort(byLead);
    const lead = packs[0];
    const sizes = packs.map(p => p.sizeBytes).filter(n => n != null);
    const useModelRollup = !hasPackFilters && !q && !source;

    items.push({
      repo,
      shard,
      named,
      hash: lead.hash,
      hasMagnet: lead.hasMagnet,
      gated: lead.gated,
      sites: lead.sites,
      license: lead.license,
      format: lead.format,
      quant: lead.quant,
      sizeBytes: lead.sizeBytes,
      seeders: lead.seeders,
      leechers: lead.leechers,
      current: lead.current,
      peak: lead.peak,
      activity: lead.activity,
      source: lead.source,
      checked: lead.checked,
      stale: lead.stale,
      junk: lead.junk,
      trackerCount: lead.trackerCount,
      reportedSeeds: useModelRollup ? mRepSeeds : lead.reportedSeeds,
      reportedLeechers: useModelRollup ? mRepLeechers : lead.reportedLeechers,
      oldestReportAt: useModelRollup ? (mOldestSec ? mOldestSec * 1000 : null) : lead.oldestReportAt,
      hasStaleReports: useModelRollup ? Boolean(mFlags & 1) : lead.hasStaleReports,
      allReportsStale: useModelRollup ? Boolean(mFlags & 2) : lead.allReportsStale,
      unknownReportAge: useModelRollup ? Boolean(mFlags & 4) : lead.unknownReportAge,
      partialCounts: useModelRollup ? Boolean(mFlags & 8) : lead.partialCounts,
      packCount: packs.length,
      minSizeBytes: sizes.length ? Math.min(...sizes) : null,
      maxSizeBytes: sizes.length ? Math.max(...sizes) : null,
      partialSizes: sizes.length < packs.length,
      matchingPacks: Boolean(q) && packs.length < totalPacksForModel,
      relevance: q ? relevance(repo, q) : 0,
      views: viewsMap[repo] || 0,
      downloads,
      request: packs.some(p => p.request),
    });
  }

  const sort = SORTS.includes(opts.sort)
    ? opts.sort
    : (popular ? 'activity' : risk ? 'leechers' : q ? 'relevance' : 'views');
  const dir = opts.dir === 'asc' ? 1 : -1;
  const byName = (a, b) => a.repo.localeCompare(b.repo, 'en', { numeric: true }) || (a.hash || '').localeCompare(b.hash || '');

  items.sort((a, b) => {
    if (sort === 'repo') return dir * byName(a, b);
    if (sort === 'views') return (b.views - a.views) || Number(a.stale) - Number(b.stale) || (b.seeders ?? -1) - (a.seeders ?? -1) || byName(a, b);
    if ((sort === 'seeders' || sort === 'leechers') && a.stale !== b.stale) return Number(a.stale) - Number(b.stale);
    const missing = Number(a[sort] == null) - Number(b[sort] == null);
    const secondary = sort === 'relevance' ? Number(!!b.hasMagnet) - Number(!!a.hasMagnet) || (b.current ?? -1) - (a.current ?? -1) : 0;
    return missing || dir * (a[sort] - b[sort]) || secondary || (sort === 'reportedSeeds' ? compareReportedFreshness(a, b) : 0) || byName(a, b);
  });

  const total = items.length;
  const swarmsCount = items.reduce((n, m) => n + m.packCount, 0);
  const limit = Math.max(1, Math.min(200, Math.floor(Number(opts.limit)) || 50));
  const page = Math.max(1, Math.min(Math.max(1, Math.ceil(total / limit)), Math.floor(Number(opts.page)) || 1));

  return {
    items: opts.all === true ? items : items.slice((page - 1) * limit, page * limit),
    total,
    swarms: swarmsCount,
    page,
    limit,
    sort,
    dir: dir > 0 ? 'asc' : 'desc',
    licenses: [...licenses].sort().slice(0, 60),
    quants: [...quants].sort().slice(0, 80),
    formats: [...formats].sort().slice(0, 30),
  };
}
