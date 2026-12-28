// Daily dump and partial-outage status classification shared by /api/status,
// the CLI health checker and tests. Explicit states: current, delayed,
// unavailable, unknown. Never infers "current" from a missing heartbeat.

const ORIGIN = 'https://data.qcai.uk';
export const DUMP_DELAY_HOURS = 36;
export const REFRESH_WARN_MINUTES = 26 * 60;

export function classifyDumpStatus({ date = null, retrievedAt = null, ok = false, error = false } = {}, now = Date.now()) {
  const lastRetrievedAt = Number.isFinite(retrievedAt) && retrievedAt > 0
    ? new Date(retrievedAt).toISOString()
    : null;
  if (!ok && error) {
    return { state: 'unavailable', date: null, lastRetrievedAt, ageHours: null };
  }
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { state: 'unknown', date: null, lastRetrievedAt, ageHours: null };
  }
  const dayMs = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(dayMs)) {
    return { state: 'unknown', date: null, lastRetrievedAt, ageHours: null };
  }
  const ageHours = Math.max(0, Math.round((now - dayMs) / 3600000));
  const state = ageHours > DUMP_DELAY_HOURS ? 'delayed' : 'current';
  return { state, date, lastRetrievedAt, ageHours };
}

export async function probeDumpOrigin(fetchImpl = fetch, now = Date.now()) {
  try {
    const res = await fetchImpl(ORIGIN + '/latest.json', {
      signal: AbortSignal.timeout(4000),
      redirect: 'error',
    });
    if (!res.ok) return classifyDumpStatus({ ok: false, error: true }, now);
    const data = await res.json();
    const date = typeof data?.date === 'string' ? data.date : null;
    if (!date) return classifyDumpStatus({ ok: true, date: null, retrievedAt: now }, now);
    return classifyDumpStatus({ ok: true, date, retrievedAt: now }, now);
  } catch {
    return classifyDumpStatus({ ok: false, error: true }, now);
  }
}

export function classifyCatalogueState({ fetchedAt = 0, degraded = false, mirror = false } = {}, now = Date.now()) {
  if (!fetchedAt || !Number.isFinite(fetchedAt)) return 'unavailable';
  const ageMinutes = Math.round((now - fetchedAt) / 60000);
  if (degraded || mirror || ageMinutes > REFRESH_WARN_MINUTES) return 'delayed';
  return 'current';
}

export function summariseRetained(sources = []) {
  const retained = sources
    .filter(s => s && s.failed && (s.count ?? 0) > 0)
    .map(s => ({ site: s.site, listings: s.count, reason: s.failureReason || null }));
  const rows = retained.reduce((sum, s) => sum + s.listings, 0);
  return { sources: retained, rows };
}

export const DUMP_PROBE_TTL_MS = 60000;
let dumpProbeMemo = null;
let dumpProbeInFlight = null;

export function resetDumpProbeCache() {
  dumpProbeMemo = null;
  dumpProbeInFlight = null;
}

export async function probeDumpOriginCached(fetchImpl = fetch, now = Date.now(), ttlMs = DUMP_PROBE_TTL_MS) {
  if (dumpProbeMemo && now - dumpProbeMemo.at < ttlMs) {
    return dumpProbeMemo.value;
  }
  if (dumpProbeInFlight) return dumpProbeInFlight;
  dumpProbeInFlight = probeDumpOrigin(fetchImpl, now)
    .then((value) => {
      dumpProbeMemo = { at: now, value };
      return value;
    })
    .finally(() => {
      dumpProbeInFlight = null;
    });
  return dumpProbeInFlight;
}
