// Model page views: a visitor expanding a model's details counts as one view of
// that model, at most once per person per model per day. A person is their IP
// hashed against the UTC day (fix 2, 21 December 2026), so a client-supplied id
// cannot manufacture viewers. Counts live in a 24-hour sliding window of hourly
// buckets, and Browse's default order ranks by them, so the front page surfaces
// what people are actually looking at. The same cheap spam discipline as the
// votes: strict payload shapes, the repo must exist in the catalogue, one view
// per IP per two seconds and 120 per hour.
import { createHash } from 'node:crypto';
import { serialise } from './serialize.mjs';

const KEY = 'swarm-views-v1';
const TTL = 3 * 86400;
const IP_BURST_MS = 2000;
const IP_HOURLY_MAX = 120;
const MAX_VIEWERS = 30000;
const HOUR = 3600000;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,160}$/;
const CLIENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sha = value => createHash('sha256').update(String(value)).digest('hex');
const hourOf = now => Math.floor(now / HOUR);

let memory = null;
const localStore = {
  async get(key) { return memory?.[key] ?? null; },
  async set(key, value) { (memory ||= {})[key] = value; },
};

export function viewStore(cache) {
  return cache || localStore;
}

async function read(store) {
  let raw = null;
  try { raw = await store.get(KEY); } catch { raw = null; }
  if (!raw) return { h: {}, v: {}, ip: {} };
  try {
    const data = JSON.parse(raw);
    return { h: data.h || {}, v: data.v || {}, ip: data.ip || {} };
  } catch {
    return { h: {}, v: {}, ip: {} };
  }
}

function prune(data, now) {
  const cutoff = hourOf(now) - 23;
  for (const hour of Object.keys(data.h)) {
    if (Number(hour) < cutoff) delete data.h[hour];
  }
  const hourAgo = now - HOUR;
  for (const [ip, times] of Object.entries(data.ip)) {
    const kept = times.filter(t => t > hourAgo);
    if (kept.length) data.ip[ip] = kept;
    else delete data.ip[ip];
  }
  for (const [voter, seen] of Object.entries(data.v)) {
    for (const [repo, hour] of Object.entries(seen)) {
      if (hour < cutoff) delete seen[repo];
    }
    if (!Object.keys(seen).length) delete data.v[voter];
  }
  const viewers = Object.keys(data.v);
  if (viewers.length > MAX_VIEWERS) {
    for (const voter of viewers.slice(0, viewers.length - MAX_VIEWERS)) delete data.v[voter];
  }
  return data;
}

// The public tally for the last 24 hours: repo -> view count. Reads never mutate.
export async function counts24(store, now = Date.now()) {
  const data = await read(store);
  const cutoff = hourOf(now) - 23;
  const out = {};
  for (const [hour, repos] of Object.entries(data.h)) {
    if (Number(hour) < cutoff) continue;
    for (const [repo, count] of Object.entries(repos)) {
      out[repo] = (out[repo] || 0) + count;
    }
  }
  return out;
}

// Returns { repo, views, counted }. Throws { status, code, retryAfter } on rejection.
export async function recordView({ repo, client, ip, known }, store, now = Date.now()) {
  if (!REPO.test(repo || '')) throw { status: 400, code: 'bad repo' };
  if (!CLIENT.test(client || '')) throw { status: 400, code: 'bad client' };
  if (!ip || String(ip).length > 80) throw { status: 400, code: 'bad address' };
  if (known && !known.has(repo)) throw { status: 404, code: 'unknown model' };

  // Same identity rule as the votes: the IP against the UTC day. The client value
  // stays in the payload checks but no longer makes a viewer distinct.
  const dayBucket = Math.floor(now / 86400000);
  const voter = sha(`${sha(ip)}|${dayBucket}`);
  const ipKey = sha(ip);

  // The spam checks run on a snapshot read as before; the store mutation is
  // serialised within this instance (lib/serialize.mjs states the guarantee)
  // and re-reads fresh inside the lock, so an accepted view can no longer be
  // dropped by a same-instance write race.
  const data = prune(await read(store), now);
  if (data.v[voter]?.[repo] >= hourOf(now) - 23) {
    return { repo, views: null, counted: false }; // one view per person per model per day
  }
  const burst = (data.ip[ipKey] || []).filter(t => now - t < IP_BURST_MS);
  if (burst.length >= 1) {
    throw { status: 429, code: 'too fast', retryAfter: Math.ceil((IP_BURST_MS - (now - burst[0])) / 1000) };
  }
  if ((data.ip[ipKey] || []).length >= IP_HOURLY_MAX) throw { status: 429, code: 'rate limit' };

  const hour = hourOf(now);
  return serialise(KEY, async () => {
    const fresh = prune(await read(store), now);
    (fresh.h[hour] ||= {})[repo] = ((fresh.h[hour] || {})[repo] || 0) + 1;
    (fresh.v[voter] ||= {})[repo] = hour;
    (fresh.ip[ipKey] ||= []).push(now);
    try { await store.set(KEY, JSON.stringify(fresh), { ttl: TTL }); } catch {}
    // A second instance can still have written between our read and our set.
    // Re-read and keep whichever side counted more for this repo this hour, so
    // a collision converges instead of dropping whole hours. Not atomic.
    try {
      const again = await read(store);
      const theirs = (again.h[hour] || {})[repo] || 0;
      const ours = (fresh.h[hour] || {})[repo] || 0;
      if (theirs < ours) {
        (again.h[hour] ||= {})[repo] = ours;
        (again.v[voter] ||= {})[repo] = hour;
        again.ip[ipKey] = (again.ip[ipKey] || []).concat([now]).slice(-IP_HOURLY_MAX);
        await store.set(KEY, JSON.stringify(again), { ttl: TTL });
      }
    } catch {}
    const views = Object.entries(fresh.h).filter(([h]) => Number(h) >= hour - 23)
      .reduce((sum, [, repos]) => sum + (repos[repo] || 0), 0);
    return { repo, views, counted: true };
  });
}
