// Daily seeder history, captured by the refresh cycle so trends come from the
// site's own observations. One column per UTC day, one value per model: the
// best known seeder count of its leading torrent that day. A null means no
// count was available, which is never the same as zero seeders.
import { gzipSync, gunzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';

const KEY = 'swarm-history-v1';
const KEEP_DAYS = 30;
const day = 86400000;
const encode = value => gzipSync(JSON.stringify(value), { level: 3 }).toString('base64');
const decode = value => JSON.parse(gunzipSync(Buffer.from(value, 'base64'), { maxOutputLength: 4000000 }));

// Fold one refresh cycle's items into the history. The current UTC day's
// column is upserted, so it always holds the latest observation of the day; a
// new day appends a column. A model absent from the catalogue keeps its past
// series, so a listing that drops out for a cycle does not erase its history.
export function capture(previous, items, now) {
  const today = Math.floor(now / day);
  const priorDays = (previous?.days ?? []).filter(d => Number.isInteger(d));
  if (priorDays.length && priorDays[priorDays.length - 1] > today) return previous ?? { days: [], series: {} };
  const days = priorDays.slice();
  if (!days.length || days[days.length - 1] !== today) days.push(today);
  const index = days.length - 1;
  const drop = Math.max(0, days.length - KEEP_DAYS);
  const priorSeries = previous?.series ?? {};
  const series = {};
  const seen = new Set();
  for (const item of items) {
    const repo = item?.repo;
    if (!repo) continue;
    seen.add(repo);
    const row = (priorSeries[repo] ?? []).slice(0, index);
    while (row.length < index) row.push(null);
    row[index] = item.seeders ?? null;
    series[repo] = drop ? row.slice(drop) : row;
  }
  for (const [repo, row] of Object.entries(priorSeries)) {
    if (seen.has(repo)) continue;
    // Through today's column: an observation recorded earlier today survives a
    // later cycle that no longer lists the model. All-null rows are dropped.
    const trimmed = row.slice(drop, index + 1);
    if (trimmed.some(v => v != null)) series[repo] = trimmed;
  }
  return { days: days.slice(drop), series };
}

// Direction over the seven days up to and including today. The first and last
// observed values are compared, so gaps do not read as changes. A move of two
// or more seeders is rising or falling; smaller moves are steady.
export function trend(history, repo, now = Date.now()) {
  const days = history?.days ?? [];
  const row = history?.series?.[repo];
  if (!days.length || !row) return null;
  const today = Math.floor(now / day);
  let end = days.length;
  while (end > 0 && days[end - 1] > today) end--;
  const start = Math.max(0, end - 8);
  const windowDays = days.slice(start, end);
  const values = row.slice(start, end);
  const observed = windowDays.map((d, i) => [d, values[i]]).filter(([, v]) => v != null);
  if (!observed.length) return null;
  const first = observed[0][1];
  const last = observed[observed.length - 1][1];
  const delta = observed.length > 1 ? last - first : null;
  const direction = delta == null ? 'unknown' : delta >= 2 ? 'rising' : delta <= -2 ? 'falling' : 'steady';
  return {
    days: windowDays.map(d => new Date(d * day).toISOString().slice(0, 10)),
    seeders: values,
    direction,
    delta
  };
}

// A longer window for the model page and the API: the same series trend()
// reads, over any number of days the store holds (thirty today). Same rules:
// one point per UTC day, null where no count was available, and a delta that
// compares the first and last *observed* values so gaps never read as changes.
export function windowSeries(history, repo, now = Date.now(), daysBack = 30) {
  const days = history?.days ?? [];
  const row = history?.series?.[repo];
  if (!days.length || !row) return null;
  const today = Math.floor(now / day);
  let end = days.length;
  while (end > 0 && days[end - 1] > today) end--;
  const start = Math.max(0, end - Math.min(Math.max(1, daysBack), KEEP_DAYS));
  const windowDays = days.slice(start, end);
  const values = row.slice(start, end);
  const observed = windowDays.map((d, i) => [d, values[i]]).filter(([, v]) => v != null);
  if (!observed.length) return null;
  const first = observed[0][1];
  const last = observed[observed.length - 1][1];
  const delta = observed.length > 1 ? last - first : null;
  const direction = delta == null ? 'unknown' : delta >= 2 ? 'rising' : delta <= -2 ? 'falling' : 'steady';
  return {
    days: windowDays.map(d => new Date(d * day).toISOString().slice(0, 10)),
    seeders: values,
    observed: observed.length,
    direction,
    delta
  };
}

// How many consecutive observed UTC days up to the latest one sit inside the
// at-risk band (a best known seeder count at or below `max`, two by default,
// which is the At risk view's own low floor). Days with no observation end the
// run rather than being skipped: a gap is not evidence of survival. A model
// that only just dropped into the band reports 1, not 0, so the count is the
// days in the band, not the days since.
export function atRiskStreak(history, repo, now = Date.now(), max = 2) {
  const days = history?.days ?? [];
  const row = history?.series?.[repo];
  if (!days.length || !row) return 0;
  const today = Math.floor(now / day);
  let end = days.length;
  while (end > 0 && days[end - 1] > today) end--;
  let run = 0;
  for (let i = end - 1; i >= 0; i--) {
    const value = row[i];
    if (value == null || value > max) break;
    // Every further step back must be the UTC day immediately before the one
    // already counted, so a stale series cannot report a run that stopped days
    // ago: a gap ends the run rather than being skipped.
    if (run > 0 && days[i + 1] - days[i] !== 1) break;
    run++;
  }
  return run;
}

// Storage: one Runtime Cache item alongside the catalogue's. Measured 22
// December 2026 on the live catalogue: 3,602 models over 30 days gzips to
// about 41 KB, 7 write units; the refresh writes it at most hourly, so the
// history costs at most about 168 of the 4,800 daily write units.
export async function readHistory(cache) {
  if (!cache) {
    if (process.env.SWARM_HISTORY) {
      try { return decode(await readFile(process.env.SWARM_HISTORY, 'utf8')); } catch { return null; }
    }
    return null;
  }
  try {
    const raw = await cache.get(KEY);
    return raw ? decode(raw) : null;
  } catch { return null; }
}

export async function writeHistory(cache, value) {
  if (!cache) return false;
  await cache.set(KEY, encode(value), { ttl: (KEEP_DAYS + 10) * day });
  return true;
}
