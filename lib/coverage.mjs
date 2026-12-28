// Offline source coverage, metadata gap, enrichment yield and DHT efficiency audit.
// Pure functions over a catalogue snapshot and optional DHT state; makes no live
// network calls.

import { STALE_MS, EXPIRED_MS, dhtSummary } from './dht.mjs';

const BOOKKEEPING_FEEDS = new Set(['worthsaving', 'hfmeta', 'family', 'pings', 'opentrackr']);
const V1_HASH = /^[0-9a-f]{40}$/i;
const V2_HASH = /^[0-9a-f]{64}$/i;
const HOUR = 3600000;
const MINUTE = 60000;

function roundRatio(n, d) {
  if (!d) return 0;
  return Math.round((n / d) * 10000) / 10000;
}

function rowHash(row) {
  const v1 = String(row?.infohash || '').trim().toLowerCase();
  if (V1_HASH.test(v1)) return { hash: v1, kind: 'v1' };
  const v2 = String(row?.infohashV2 || '').trim().toLowerCase();
  if (V2_HASH.test(v2)) return { hash: v2, kind: 'v2' };
  if (V2_HASH.test(v1)) return { hash: v1, kind: 'v2' };
  return { hash: null, kind: 'none' };
}

function hasKnownQuant(row) {
  return Boolean((row?.quant && String(row.quant).trim()) || Number(row?.quantBundle) > 0);
}

export function auditCoverage(snapshot, {
  dht = null,
  now = Date.now(),
  riskyMax = 2,
  freshHours = 20,
  riskyFreshHours = 6,
} = {}) {
  const feedsObj = snapshot?.feeds && typeof snapshot.feeds === 'object'
    ? snapshot.feeds
    : (snapshot && typeof snapshot === 'object'
      ? Object.fromEntries(Object.entries(snapshot).filter(([, v]) => v && typeof v === 'object' && Array.isArray(v.rows)))
      : {});
  const generatedAt = Number.isFinite(snapshot?.generatedAt) ? snapshot.generatedAt : null;

  const hashFeeds = new Map();
  const v1Hashes = new Set();
  const v2OnlyHashes = new Set();
  const v1Seeders = new Map();
  const catalogueEntries = Object.entries(feedsObj)
    .filter(([site]) => !BOOKKEEPING_FEEDS.has(site))
    .sort(([a], [b]) => a.localeCompare(b));

  for (const [site, feed] of catalogueEntries) {
    const rows = Array.isArray(feed?.rows) ? feed.rows : [];
    for (const row of rows) {
      const { hash, kind } = rowHash(row);
      if (!hash) continue;
      let sites = hashFeeds.get(hash);
      if (!sites) { sites = new Set(); hashFeeds.set(hash, sites); }
      sites.add(site);
      if (kind === 'v1') {
        v1Hashes.add(hash);
        const s = Number(row?.seeders);
        if (Number.isFinite(s)) {
          v1Seeders.set(hash, Math.max(v1Seeders.get(hash) ?? -1, s));
        }
      } else if (kind === 'v2') {
        v2OnlyHashes.add(hash);
      }
    }
  }
  for (const h of v1Hashes) v2OnlyHashes.delete(h);

  let totalRows = 0;
  let totalUnhashed = 0;
  let totalRevision = 0;
  let totalUnknownQuant = 0;
  let totalUnknownSize = 0;
  let totalUnknownLicense = 0;
  let totalHfMetaFilled = 0;

  const feeds = [];
  for (const [site, feed] of catalogueEntries) {
    const rows = Array.isArray(feed?.rows) ? feed.rows : [];
    const seen = new Set();
    let revisionPresent = 0;
    let unknownQuant = 0;
    let unknownSize = 0;
    let unknownLicense = 0;
    let hfMetaFilled = 0;
    let unhashed = 0;
    let oldestRowAt = null;
    let newestRowAt = null;

    for (const row of rows) {
      totalRows++;
      const { hash } = rowHash(row);
      if (hash) seen.add(hash);
      else { unhashed++; totalUnhashed++; }

      if (row?.revision && String(row.revision).trim()) { revisionPresent++; totalRevision++; }
      if (!hasKnownQuant(row)) { unknownQuant++; totalUnknownQuant++; }
      if (row?.sizeBytes == null) { unknownSize++; totalUnknownSize++; }
      if (!row?.license || !String(row.license).trim()) { unknownLicense++; totalUnknownLicense++; }
      if (row?.hfMeta) { hfMetaFilled++; totalHfMetaFilled++; }

      const ts = Number.isFinite(row?.fetchedAt) ? row.fetchedAt
        : (Number.isFinite(row?.observedAt) ? row.observedAt : null);
      if (ts != null) {
        oldestRowAt = oldestRowAt == null ? ts : Math.min(oldestRowAt, ts);
        newestRowAt = newestRowAt == null ? ts : Math.max(newestRowAt, ts);
      }
    }

    let exclusiveHashes = 0;
    for (const h of seen) {
      if (hashFeeds.get(h)?.size === 1) exclusiveHashes++;
    }
    const fetchedAt = Number.isFinite(feed?.fetchedAt) ? feed.fetchedAt : null;
    const attemptedAt = Number.isFinite(feed?.attemptedAt) ? feed.attemptedAt : null;
    const retained = Boolean(feed?.failed && rows.length > 0) || Boolean(feed?.retainedAt);

    feeds.push({
      site,
      rows: rows.length,
      uniqueHashes: seen.size,
      exclusiveHashes,
      sharedHashes: seen.size - exclusiveHashes,
      usefulUniqueShare: roundRatio(exclusiveHashes, seen.size),
      unhashedRows: unhashed,
      revisionPresent,
      revisionCompleteness: roundRatio(revisionPresent, rows.length),
      unknownQuant,
      unknownQuantShare: roundRatio(unknownQuant, rows.length),
      unknownSize,
      unknownLicense,
      hfMetaFilled,
      fetchedAt,
      attemptedAt,
      retainedAt: Number.isFinite(feed?.retainedAt) ? feed.retainedAt : (retained ? fetchedAt : null),
      ageMinutes: fetchedAt != null ? Math.max(0, Math.round((now - fetchedAt) / MINUTE)) : null,
      oldestRowAgeMinutes: oldestRowAt != null ? Math.max(0, Math.round((now - oldestRowAt) / MINUTE)) : null,
      newestRowAgeMinutes: newestRowAt != null ? Math.max(0, Math.round((now - newestRowAt) / MINUTE)) : null,
      failed: Boolean(feed?.failed),
      retained,
      failureReason: feed?.failureReason || null,
    });
  }

  const hfFeed = feedsObj.hfmeta || {};
  const hfRows = Array.isArray(hfFeed.rows) ? hfFeed.rows : [];
  let modelEntries = 0, modelSucceeded = 0, modelFailed = 0;
  let revisionEntries = 0, revisionSucceeded = 0, revisionFailed = 0;
  for (const entry of hfRows) {
    if (!entry?.repo) continue;
    const isRev = String(entry.repo).includes('@');
    if (isRev) {
      revisionEntries++;
      if (entry.failed) revisionFailed++; else revisionSucceeded++;
    } else {
      modelEntries++;
      if (entry.failed) modelFailed++; else modelSucceeded++;
    }
  }
  const hfFetchedAt = Number.isFinite(hfFeed.fetchedAt) ? hfFeed.fetchedAt : null;

  const summary = dhtSummary(dht, v1Hashes.size, now);
  const dhtMap = dht?.hashes && typeof dht.hashes === 'object' ? dht.hashes : {};
  let liveEstimates = 0;
  let staleEstimates = 0;
  let expiredEstimates = 0;
  let unmeasuredV1Hashes = 0;
  let qualifiedAtRisk = 0;
  let qualifiedDue = 0;
  let carriedFresh = 0;

  const freshMs = freshHours * HOUR;
  const riskyFreshMs = riskyFreshHours * HOUR;

  for (const h of v1Hashes) {
    const s = v1Seeders.get(h);
    const isRisky = s === undefined || s <= riskyMax;
    if (isRisky) qualifiedAtRisk++;

    const entry = dhtMap[h];
    if (!entry || !Number.isFinite(entry.at)) {
      unmeasuredV1Hashes++;
      qualifiedDue++;
      continue;
    }
    const age = now - entry.at;
    if (age <= STALE_MS) liveEstimates++;
    else if (age <= EXPIRED_MS) staleEstimates++;
    else expiredEstimates++;

    const windowMs = isRisky ? riskyFreshMs : freshMs;
    if (age >= windowMs) qualifiedDue++;
    else carriedFresh++;
  }

  let orphanedHashes = 0;
  for (const h of Object.keys(dhtMap)) {
    if (!v1Hashes.has(h.toLowerCase())) orphanedHashes++;
  }

  return {
    snapshot: {
      generatedAt,
      ageHours: generatedAt != null ? Math.round(((now - generatedAt) / HOUR) * 10) / 10 : null,
      feedCount: Object.keys(feedsObj).length,
      catalogueFeeds: catalogueEntries.length,
    },
    totals: {
      rows: totalRows,
      uniqueHashes: hashFeeds.size,
      v1Hashes: v1Hashes.size,
      v2OnlyHashes: v2OnlyHashes.size,
      unhashedRows: totalUnhashed,
      revisionPresent: totalRevision,
      revisionCompleteness: roundRatio(totalRevision, totalRows),
      unknownQuant: totalUnknownQuant,
      unknownQuantShare: roundRatio(totalUnknownQuant, totalRows),
      unknownSize: totalUnknownSize,
      unknownLicense: totalUnknownLicense,
      hfMetaFilledRows: totalHfMetaFilled,
      hfMetaYieldShare: roundRatio(totalHfMetaFilled, totalRows),
    },
    feeds,
    enrichment: {
      modelEntries,
      modelSucceeded,
      modelFailed,
      revisionEntries,
      revisionSucceeded,
      revisionFailed,
      checked: Number.isFinite(hfFeed.checked) ? hfFeed.checked : null,
      pending: Number.isFinite(hfFeed.pending) ? hfFeed.pending : null,
      partial: Boolean(hfFeed.partial),
      stoppedEarly: Boolean(hfFeed.stoppedEarly),
      fetchedAt: hfFetchedAt,
      ageMinutes: hfFetchedAt != null ? Math.max(0, Math.round((now - hfFetchedAt) / MINUTE)) : null,
    },
    dht: {
      published: summary.published,
      generatedAt: summary.generatedAt,
      ageHours: summary.ageHours,
      stale: summary.stale,
      expired: summary.expired,
      staleAfterHours: STALE_MS / HOUR,
      expiredAfterHours: EXPIRED_MS / HOUR,
      eligibleV1Hashes: v1Hashes.size,
      skippedV2OnlyHashes: v2OnlyHashes.size,
      liveEstimates,
      staleEstimates,
      expiredEstimates,
      unmeasuredV1Hashes,
      orphanedHashes,
      coverage: roundRatio(liveEstimates, v1Hashes.size),
      qualifiedAtRisk,
      qualifiedDue,
      carriedFresh,
    },
  };
}

export function compareCoverage(before, after) {
  const diff = (a, b) => Math.round(((b ?? 0) - (a ?? 0)) * 10000) / 10000;
  return {
    rowsDelta: (after.totals.rows || 0) - (before.totals.rows || 0),
    uniqueHashesDelta: (after.totals.uniqueHashes || 0) - (before.totals.uniqueHashes || 0),
    revisionCompletenessDelta: diff(before.totals.revisionCompleteness, after.totals.revisionCompleteness),
    unknownQuantShareDelta: diff(before.totals.unknownQuantShare, after.totals.unknownQuantShare),
    hfMetaFilledDelta: (after.totals.hfMetaFilledRows || 0) - (before.totals.hfMetaFilledRows || 0),
    dhtCoverageDelta: diff(before.dht.coverage, after.dht.coverage),
    dhtLiveDelta: (after.dht.liveEstimates || 0) - (before.dht.liveEstimates || 0),
    dhtExpiredDelta: (after.dht.expiredEstimates || 0) - (before.dht.expiredEstimates || 0),
  };
}

export function formatCoverageReport(report) {
  const pct = (v) => (v * 100).toFixed(1) + '%';
  const lines = [];
  lines.push('Swarm Finder coverage and metadata gap audit');
  lines.push('Catalogue: ' + report.totals.rows + ' rows, ' + report.totals.uniqueHashes + ' unique hashes (' + report.totals.v1Hashes + ' v1, ' + report.totals.v2OnlyHashes + ' v2-only)');
  lines.push('Metadata: revision ' + pct(report.totals.revisionCompleteness) + ', unknown quant ' + pct(report.totals.unknownQuantShare) + ', hfMeta filled ' + report.totals.hfMetaFilledRows + ' (' + pct(report.totals.hfMetaYieldShare) + ')');
  lines.push('');
  lines.push('Per-feed breakdown:');
  for (const f of report.feeds) {
    const state = f.retained ? 'retained' : (f.failed ? 'failed' : 'ok');
    const age = f.ageMinutes != null ? f.ageMinutes + 'm' : 'unknown';
    lines.push('  ' + f.site + ': ' + f.rows + ' rows, ' + f.uniqueHashes + ' hashes (' + f.exclusiveHashes + ' exclusive), rev ' + pct(f.revisionCompleteness) + ', unknown quant ' + pct(f.unknownQuantShare) + ', age ' + age + ', ' + state);
  }
  lines.push('');
  const pending = report.enrichment.pending != null ? ', ' + report.enrichment.pending + ' pending' : '';
  lines.push('Enrichment (hfmeta): ' + report.enrichment.modelSucceeded + '/' + report.enrichment.modelEntries + ' models ok, ' + report.enrichment.revisionSucceeded + '/' + report.enrichment.revisionEntries + ' revisions ok' + pending);
  lines.push('DHT: ' + report.dht.liveEstimates + '/' + report.dht.eligibleV1Hashes + ' live (' + pct(report.dht.coverage) + '), ' + report.dht.staleEstimates + ' stale, ' + report.dht.expiredEstimates + ' expired, ' + report.dht.unmeasuredV1Hashes + ' unmeasured, ' + report.dht.qualifiedDue + ' due (' + report.dht.qualifiedAtRisk + ' at risk)');
  return lines.join('\n');
}
