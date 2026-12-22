export const HOUR = 3600000;
export const validCount = n => Number.isSafeInteger(n) && n >= 0;
export const requiresObservation = new Set(['openface', 'nostrface', 'aiseedbank', 'drforbin', 'opentrackr']);
const countsExpected = new Set([...requiresObservation, 'pirateface']);

export const v1Hash = r => /^[a-f0-9]{40}$/i.test(r.infohash) ? r.infohash.toLowerCase() : null;
export const v2Hash = r => /^(1220)?[a-f0-9]{64}$/i.test(r.infohashV2) ? r.infohashV2.slice(-64).toLowerCase() : null;
export const identity = r => v1Hash(r) || v2Hash(r);

function timestamp(at, now) {
  return Number.isFinite(at) && at > 0 && at <= now + 60000 ? at : null;
}

function measurement(row, now) {
  const observedAt = timestamp(row.observedAt, now);
  const fetchedAt = timestamp(row.fetchedAt, now);
  const at = observedAt || (requiresObservation.has(row.site) ? null : fetchedAt);
  return {
    seeders: validCount(row.seeders) ? row.seeders : null,
    leechers: validCount(row.leechers) ? row.leechers : null,
    at, timeKind: observedAt ? 'observation' : at ? 'fetch' : 'unknown',
    ...(at == null && fetchedAt != null ? { fetchAt: fetchedAt } : {}),
  };
}

function reportSource(row) {
  // drforbin's importer explicitly records its direct opentrackr scrape.
  // Embedded breakdowns never enter this calculation.
  return row.site === 'opentrackr' || (row.site === 'drforbin' && row.seedersSource === 'opentrackr')
    ? 'opentrackr' : row.site;
}

export function reportedCounts(sites, now) {
  const candidates = new Map();
  const expected = new Set();
  for (const row of sites) {
    const source = reportSource(row);
    if (countsExpected.has(source) && !row.gated) expected.add(source);
    const report = measurement(row, now);
    const seen = report.seeders != null || report.leechers != null;
    if (!seen && !row.savedCounts) continue;
    const saved = row.savedCounts && measurement({ site: row.site, ...row.savedCounts }, now);
    const effective = seen ? report : saved;
    const entry = { ...effective, source, site: row.site, ...(row.url ? { url: row.url } : {}),
      ...(row.scrapeFailed || !seen ? { retained: true } : {}) };
    const prior = candidates.get(source);
    // The direct tracker row wins a same-time tie. Equal reports from
    // independent sites still have distinct keys.
    if (!prior || (entry.at ?? -1) > (prior.at ?? -1) ||
        (entry.at === prior.at && (Number(entry.retained === true) < Number(prior.retained === true) ||
          (entry.retained === prior.retained && entry.site === 'opentrackr')))) {
      candidates.set(source, entry);
    }
  }
  const contributions = [...candidates.values()]
    .sort((a,b) => (b.seeders ?? -1) - (a.seeders ?? -1) || a.source.localeCompare(b.source));
  const partial = [...expected].some(s => {
    const report = candidates.get(s);
    return report?.seeders == null || report.retained;
  });
  return { ...rollup(contributions, now, partial), contributions };
}

export function rollup(reports, now, partial = false) {
  const seeders = reports.filter(r => r.seeders != null);
  const leechers = reports.filter(r => r.leechers != null);
  const knownTimes = seeders.filter(r => r.at != null).map(r => r.at);
  const oldestReportAt = knownTimes.length ? Math.min(...knownTimes) : null;
  return {
    reportedSeeds: seeders.length ? seeders.reduce((sum,r) => sum + r.seeders, 0) : null,
    reportedLeechers: leechers.length ? leechers.reduce((sum,r) => sum + r.leechers, 0) : null,
    oldestReportAt,
    hasStaleReports: oldestReportAt != null && oldestReportAt <= now - HOUR,
    allReportsStale: seeders.length > 0 && knownTimes.length === seeders.length &&
      knownTimes.every(at => at <= now - HOUR),
    unknownReportAge: knownTimes.length < seeders.length,
    partialCounts: !!partial,
    partialLeechers: !!partial || reports.some(r => r.leechers == null),
  };
}

export function compareReportedFreshness(a, b) {
  return Number(a.hasStaleReports || a.unknownReportAge) - Number(b.hasStaleReports || b.unknownReportAge) ||
    Number(a.unknownReportAge) - Number(b.unknownReportAge) ||
    (b.oldestReportAt ?? 0) - (a.oldestReportAt ?? 0);
}

export function keepLastCounts(rows, oldRows = []) {
  const previous = new Map();
  for (const row of oldRows) {
    const hash = identity(row);
    if (!hash) continue;
    const saved = validCount(row.seeders) || validCount(row.leechers) ? row : row.savedCounts;
    if (!saved) continue;
    const key = row.site + ':' + hash;
    const prior = previous.get(key);
    if (!prior || (saved.observedAt ?? saved.fetchedAt ?? 0) > (prior.observedAt ?? prior.fetchedAt ?? 0)) {
      previous.set(key, saved);
    }
  }
  return rows.map(row => {
    if (validCount(row.seeders) || validCount(row.leechers) || row.gated || row.listed === false) return row;
    const prior = previous.get(row.site + ':' + identity(row));
    if (!prior) return row;
    const { seeders, leechers, observedAt, fetchedAt } = prior;
    return { ...row, savedCounts: { seeders, leechers, observedAt, fetchedAt } };
  });
}
