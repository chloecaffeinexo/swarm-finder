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
      try { await cache.set(key, state, { ttl: 2 * HOUR_MS }); } catch {}
      return { ok: true, remaining: HOURLY_MAX - state.ts.length };
    });
  } catch {
    return { ok: true };
  }
}

export const READ_LIMITS = { hourly: HOURLY_MAX, burst: BURST_MAX, burstSeconds: BURST_MS / 1000 };
