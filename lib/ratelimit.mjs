// Inbound per-IP rate limit for the public read APIs, the hard cap fix 10 of
// the 21 December 2026 audit left as its optional second half. The 22 December
// audit found the single shared counter raced: concurrent requests read the
// same count and 42 were counted as 15, so the advertised budget was fiction.
// Each IP now owns one small Runtime Cache item, an append-only array of this
// hour's request timestamps, written under lib/serialize.mjs's per-key queue so
// same-IP requests never interleave. One IP cannot inflate anyone else's count
// or evict the shared state, and the old IP_CAP stop-counting hack is gone.
// The vote and view endpoints keep their own tighter limits.
import { createHash } from 'node:crypto';
import { serialise } from './serialize.mjs';

const KEY_PREFIX = 'swarm-ratelimit-v2-';
const HOUR_MS = 3600000;
const HOURLY_MAX = 600;
const BURST_MS = 10000;
const BURST_MAX = 20;
const sha = value => createHash('sha256').update(String(value)).digest('hex');

// Returns { ok, retryAfter, remaining } and never throws: a limiter failure
// must not take the API down, so it fails open. There is deliberately no
// address-length bypass: lib/client-ip.mjs caps every header candidate at 80
// characters and falls back to the socket address, so an over-length value is
// replaced, not used to skip the limit.
export async function allowRead(cache, ip, now = Date.now()) {
  if (!cache || !ip) return { ok: true };
  const key = KEY_PREFIX + sha(String(ip).slice(0, 80));
  try {
    return await serialise(key, async () => {
      const hour = Math.floor(now / HOUR_MS);
      let data;
      try { data = await cache.get(key); } catch { data = null; }
      const state = data && data.hour === hour ? data : { hour, ts: [] };
      const burst = state.ts.filter(t => now - t < BURST_MS);
      if (burst.length >= BURST_MAX) {
        return { ok: false, retryAfter: Math.ceil((BURST_MS - (now - burst[0])) / 1000), remaining: 0 };
      }
      if (state.ts.length >= HOURLY_MAX) {
        return { ok: false, retryAfter: Math.ceil(((hour + 1) * HOUR_MS - now) / 1000), remaining: 0 };
      }
      state.ts.push(now);
      try { await cache.set(key, state, { ttl: HOUR_MS / 1000 }); } catch {}
      return { ok: true, remaining: HOURLY_MAX - state.ts.length };
    });
  } catch {
    return { ok: true };
  }
}

export const READ_LIMITS = { hourly: HOURLY_MAX, burst: BURST_MAX, burstSeconds: BURST_MS / 1000 };

// At the measured 0.54 CPU seconds per catalogue call, 12 per hour
// budgets about 1.34 CPU hours per 31 days. Cache eviction and concurrent
// writers on separate instances can weaken this limit.
export const CATALOGUE_LIMITS = { hourly: 12, perMinute: 4 };
const MINUTE_MS = 60000;

export async function allowCatalogue(cache, now = Date.now()) {
  const key = 'swarm-catalogue-budget-v1';
  return serialise(key, async () => {
    const timestamps = (await cache.get(key) ?? []).filter(time => time > now - HOUR_MS);
    const recent = timestamps.filter(time => time > now - MINUTE_MS);
    const hourEnds = timestamps.length >= CATALOGUE_LIMITS.hourly ? timestamps[0] + HOUR_MS : now;
    const minuteEnds = recent.length >= CATALOGUE_LIMITS.perMinute ? recent[0] + MINUTE_MS : now;
    const retryAfter = Math.ceil((Math.max(hourEnds, minuteEnds) - now) / 1000);
    if (retryAfter > 0) return { ok: false, retryAfter };
    timestamps.push(now);
    await cache.set(key, timestamps, { ttl: HOUR_MS / 1000 });
    return { ok: true };
  }).catch(() => ({ ok: false, retryAfter: 60 }));
}
