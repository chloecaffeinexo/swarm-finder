// Normalised source-adapter row contract for Swarm Finder.
// Every catalogue source adapter returns rows conforming to this shape so
// downstream assembly, deduplication and verification stay source-agnostic.

const HEX40 = /^[0-9a-f]{40}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;

export const NORMALIZED_ROW_FIELDS = Object.freeze({
  required: ['site', 'repo', 'listed'],
  optional: [
    'infohash',
    'infohashV2',
    'magnet',
    'torrentUrl',
    'url',
    'seeders',
    'leechers',
    'sizeBytes',
    'fileCount',
    'quant',
    'quantId',
    'license',
    'revision',
    'observedAt',
    'fetchedAt',
    'date',
    'scrapeFailed',
    'seedersSource',
  ],
});

function finiteNonNegInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return Math.trunc(n);
}

function cleanTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : NaN;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : NaN;
}

export function normalizeAdapterRow(raw, defaults = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const site = String(raw.site || defaults.site || '').trim().toLowerCase();
  const repo = String(raw.repo || '').trim();
  if (!site || !repo) return null;

  const infohashRaw = raw.infohash ? String(raw.infohash).trim().toLowerCase() : null;
  const infohash = infohashRaw && HEX40.test(infohashRaw) ? infohashRaw : null;
  const infohashV2Raw = raw.infohashV2 ? String(raw.infohashV2).trim().toLowerCase() : null;
  const infohashV2 = infohashV2Raw && HEX64.test(infohashV2Raw) ? infohashV2Raw : null;

  // Unknown counts stay null; never coerce missing observations to zero.
  const seeders = finiteNonNegInt(raw.seeders);
  const leechers = finiteNonNegInt(raw.leechers);
  const sizeBytes = finiteNonNegInt(raw.sizeBytes);
  const fileCount = finiteNonNegInt(raw.fileCount);
  const observedAt = cleanTimestamp(raw.observedAt);
  const fetchedAt = cleanTimestamp(raw.fetchedAt);

  return {
    site,
    repo,
    listed: raw.listed !== false,
    infohash,
    ...(infohashV2 ? { infohashV2 } : {}),
    magnet: raw.magnet ? String(raw.magnet).trim() : null,
    torrentUrl: raw.torrentUrl ? String(raw.torrentUrl).trim() : null,
    url: raw.url ? String(raw.url).trim() : null,
    seeders: Number.isNaN(seeders) ? null : seeders,
    leechers: Number.isNaN(leechers) ? null : leechers,
    sizeBytes: Number.isNaN(sizeBytes) ? null : sizeBytes,
    ...(fileCount !== null && !Number.isNaN(fileCount) ? { fileCount } : {}),
    quant: raw.quant ? String(raw.quant).trim() : null,
    license: raw.license ? String(raw.license).trim() : null,
    ...(raw.revision ? { revision: String(raw.revision).trim() } : {}),
    observedAt: Number.isNaN(observedAt) ? null : observedAt,
    fetchedAt: Number.isNaN(fetchedAt) ? null : fetchedAt,
  };
}

export function validateAdapterRow(row) {
  const errors = [];
  if (!row || typeof row !== 'object') return { ok: false, errors: ['row must be an object'] };
  if (typeof row.site !== 'string' || !row.site.trim()) errors.push('site is required');
  if (typeof row.repo !== 'string' || !row.repo.trim()) errors.push('repo is required');
  if (typeof row.listed !== 'boolean') errors.push('listed must be a boolean');
  if (row.infohash != null && (typeof row.infohash !== 'string' || !HEX40.test(row.infohash))) {
    errors.push('infohash must be a 40-character hex string or null');
  }
  if (row.infohashV2 != null && (typeof row.infohashV2 !== 'string' || !HEX64.test(row.infohashV2))) {
    errors.push('infohashV2 must be a 64-character hex string or null');
  }
  for (const field of ['seeders', 'leechers', 'sizeBytes', 'fileCount']) {
    if (row[field] != null && (!Number.isInteger(row[field]) || row[field] < 0)) {
      errors.push(`${field} must be a non-negative integer or null`);
    }
  }
  for (const field of ['observedAt', 'fetchedAt']) {
    if (row[field] != null && (!Number.isFinite(row[field]) || row[field] <= 0)) {
      errors.push(`${field} must be a positive epoch timestamp in ms or null`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function defineAdapter(spec) {
  if (!spec || typeof spec.id !== 'string' || !spec.id.trim()) {
    throw new Error('Adapter requires a non-empty string id');
  }
  if (typeof spec.load !== 'function') {
    throw new Error(`Adapter "${spec.id}" requires a load function`);
  }
  return Object.freeze({
    id: spec.id,
    name: spec.name || spec.id,
    kind: spec.kind || 'json',
    staticTimestamps: Boolean(spec.staticTimestamps),
    load: spec.load,
  });
}
