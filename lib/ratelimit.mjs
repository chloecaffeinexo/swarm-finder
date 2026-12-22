// Inbound per-IP rate limit for the public read APIs, the hard cap fix 10 of
// the 21 December 2026 audit left as its optional second half. The counts live
// in one Runtime Cache item per hour, written once per request (one get and
// one set, never per source call), exactly as the audit specified. The vote
// and view endpoints keep their own tighter limits.
import { createHash } from 'node:crypto';

const KEY = 'swarm-ratelimit-v1';
const HOUR_MS = 3600000;
const HOURLY_MAX = 600;
const BURST_MS = 10000;
const BURST_MAX = 20;
const IP_CAP = 20000;
const sha = value => createHash('sha256').update(String(value)).digest('hex');

// Returns { ok, retryAfter, remaining } and never throws: a limiter failure
// must not take the API down, so it fails open.
export async function allowRead(cache, ip, now = Date.now()) {
  if (!cache || !ip || String(ip).length > 80) return { ok: true };
  try {
    const hour = Math.floor(now / HOUR_MS);
    const ipKey = sha(ip);
    let data;
    try { data = await cache.get(KEY); } catch { data = null; }
    const state = data && data.hour === hour ? data : { hour, ips: {} };
    let entry = state.ips[ipKey];
    if (!entry) entry = state.ips[ipKey] = { c: 0, b: [] };
    entry.b = entry.b.filter(t => now - t < BURST_MS);
    if (entry.b.length >= BURST_MAX) {
      return { ok: false, retryAfter: Math.ceil((BURST_MS - (now - entry.b[0])) / 1000), remaining: 0 };
    }
    if (entry.c >= HOURLY_MAX) {
      return { ok: false, retryAfter: Math.ceil(((hour + 1) * HOUR_MS - now) / 1000), remaining: 0 };
    }
    entry.b.push(now);
    entry.c += 1;
    // A pathologically large hour must not grow the item without bound; past
    // the cap the limiter stops counting rather than blocking everyone.
    if (Object.keys(state.ips).length <= IP_CAP) await cache.set(KEY, state, { ttl: 2 * HOUR_MS });
    return { ok: true, remaining: HOURLY_MAX - entry.c };
  } catch {
    return { ok: true };
  }
}

export const READ_LIMITS = { hourly: HOURLY_MAX, burst: BURST_MAX, burstSeconds: BURST_MS / 1000 };
