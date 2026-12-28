// Public mirror directory loader, freshness classifier and bounded fallback probe.
// Never fetches arbitrary user-provided URLs server-side, never fails over writes,
// and never silently merges conflicting snapshots.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_ROLES = new Set([
  'original',
  'official-mirror',
  'web3-mirror',
  'independent-mirror',
]);

const MAX_PROBE_TIMEOUT_MS = 8000;
const DEFAULT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../public/mirrors.json');

export function normaliseMirrorUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (/^[a-z0-9-]+\.[a-z0-9.-]+$/i.test(trimmed) && !trimmed.includes('://')) {
    return trimmed.toLowerCase().replace(/\.+$/, '');
  }
  try {
    const u = new URL(trimmed);
    if (!['https:', 'http:'].includes(u.protocol)) return null;
    if (u.username || u.password) return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function isHttpMirrorUrl(raw) {
  const norm = normaliseMirrorUrl(raw);
  return Boolean(norm && (norm.startsWith('https://') || norm.startsWith('http://')));
}

export function classifyMirrorFreshness(entry, now = Date.now()) {
  if (!entry || typeof entry !== 'object') return 'unverified';
  const url = normaliseMirrorUrl(entry.url);
  if (!url) return 'unverified';
  if (typeof entry.operator !== 'string' || !entry.operator.trim()) return 'unverified';
  if (!ALLOWED_ROLES.has(entry.role)) return 'unverified';
  const verifiedMs = typeof entry.verifiedAt === 'string' ? Date.parse(entry.verifiedAt) : NaN;
  const expiresMs = typeof entry.expiresAt === 'string' ? Date.parse(entry.expiresAt) : NaN;
  if (!Number.isFinite(verifiedMs) || !Number.isFinite(expiresMs) || expiresMs <= verifiedMs) {
    return 'unverified';
  }
  if (verifiedMs > now + 86_400_000) return 'unverified';
  if (now > expiresMs) return 'stale';
  return 'verified';
}

export function loadMirrors(filePath = DEFAULT_PATH) {
  const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  const list = Array.isArray(parsed?.mirrors) ? parsed.mirrors : [];
  return list.map(m => ({
    operator: typeof m?.operator === 'string' ? m.operator.trim() : '',
    url: normaliseMirrorUrl(m?.url) || String(m?.url || ''),
    role: typeof m?.role === 'string' ? m.role : '',
    verifiedAt: typeof m?.verifiedAt === 'string' ? m.verifiedAt : null,
    expiresAt: typeof m?.expiresAt === 'string' ? m.expiresAt : null,
    fingerprint: typeof m?.fingerprint === 'string' ? m.fingerprint : null,
    notes: typeof m?.notes === 'string' ? m.notes : null,
    // An address that redirects to the canonical origin is not a mirror: it
    // serves no copy of its own, so it can never be counted as redundancy.
    redirectTo: normaliseMirrorUrl(m?.redirectTo) || null,
  }));
}

export function summariseMirrors(entries, now = Date.now()) {
  const verified = [];
  const stale = [];
  const unverified = [];
  const redirects = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry?.redirectTo) {
      // Still classified for freshness, so an expired redirect shows as stale
      // rather than silently disappearing.
      const state = classifyMirrorFreshness(entry, now);
      redirects.push({ ...entry, state });
      continue;
    }
    const state = classifyMirrorFreshness(entry, now);
    const item = { ...entry, state };
    if (state === 'verified') verified.push(item);
    else if (state === 'stale') stale.push(item);
    else unverified.push(item);
  }
  return { verified, stale, unverified, redirects };
}

export function loadMirrorSummary(now = Date.now(), filePath = DEFAULT_PATH) {
  try {
    const entries = loadMirrors(filePath);
    return {
      directory: '/mirrors.json',
      ...summariseMirrors(entries, now),
    };
  } catch {
    return {
      directory: '/mirrors.json',
      verified: [],
      stale: [],
      unverified: [],
      redirects: [],
    };
  }
}

export function isConfiguredMirrorUrl(rawUrl, configuredEntries, now = Date.now()) {
  const norm = normaliseMirrorUrl(rawUrl);
  if (!norm || !isHttpMirrorUrl(norm)) return false;
  return (Array.isArray(configuredEntries) ? configuredEntries : []).some(entry =>
    // A redirecting address is excluded: fetching it lands back on the origin
    // this fallback exists to survive.
    !entry?.redirectTo &&
    normaliseMirrorUrl(entry.url) === norm && classifyMirrorFreshness(entry, now) === 'verified',
  );
}

// Probe configured verified HTTP(S) mirrors within ONE bounded timeout.
// Refuses any URL not present in the configured verified mirror allowlist.
// Never merges conflicting snapshots; returns per-mirror probe results separately.
export async function probeConfiguredMirrors({
  entries = null,
  candidateUrls = null,
  path = '/api/status',
  fetchImpl = fetch,
  timeoutMs = 3000,
  now = Date.now(),
} = {}) {
  const configured = entries ?? loadMirrors();
  const boundedMs = Math.max(50, Math.min(MAX_PROBE_TIMEOUT_MS, Number(timeoutMs) || 3000));
  const safePath = typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? path : '/api/status';

  const allowedHttp = summariseMirrors(configured, now).verified.filter(m => isHttpMirrorUrl(m.url));
  const allowedByUrl = new Map(allowedHttp.map(m => [m.url, m]));

  let targets = allowedHttp;
  if (candidateUrls != null) {
    if (!Array.isArray(candidateUrls)) {
      throw new Error('candidateUrls must be an array of configured mirror URLs.');
    }
    targets = [];
    for (const raw of candidateUrls) {
      const norm = normaliseMirrorUrl(raw);
      if (!norm || !allowedByUrl.has(norm)) {
        throw new Error(`Refusing to fetch unconfigured or unverified mirror URL: ${raw}`);
      }
      targets.push(allowedByUrl.get(norm));
    }
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Mirror probe budget exceeded')), boundedMs);

  try {
    const results = await Promise.all(targets.map(async mirror => {
      const probeStart = Date.now();
      try {
        const res = await fetchImpl(mirror.url + safePath, {
          method: 'GET',
          redirect: 'error',
          signal: controller.signal,
        });
        const elapsedMs = Date.now() - probeStart;
        return {
          url: mirror.url,
          role: mirror.role,
          operator: mirror.operator,
          ok: Boolean(res?.ok),
          status: typeof res?.status === 'number' ? res.status : null,
          elapsedMs,
          error: res?.ok ? null : `HTTP ${res?.status ?? 'error'}`,
        };
      } catch (err) {
        return {
          url: mirror.url,
          role: mirror.role,
          operator: mirror.operator,
          ok: false,
          status: null,
          elapsedMs: Date.now() - probeStart,
          error: String(err?.message || err || 'Probe failed'),
        };
      }
    }));

    const firstHealthy = results.find(r => r.ok) || null;
    return {
      timeoutMs: boundedMs,
      elapsedMs: Date.now() - startedAt,
      selected: firstHealthy ? firstHealthy.url : null,
      results,
    };
  } finally {
    clearTimeout(timer);
  }
}
