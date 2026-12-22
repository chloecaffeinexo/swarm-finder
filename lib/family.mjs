// The family pass. Pirate Face serves a model's lineage: every repository
// quantised, finetuned or modified from it, one request per root
// (`/api/models/lineage/rows?roots=<repo>&depth=1`, measured 22 December 2026:
// 630 rows for Qwen/Qwen4-35B-A3B). Their own page groups these into Quants,
// Finetunes and Modified; the same grouping is applied here, including their
// rule that an uncensored-style name reads as Modified whatever its relation.
//
// Discipline, same as the Hugging Face passes: budgeted per cycle, best-seeded
// models first, cached a week, a failed re-fetch keeps the last good facts and
// dead roots back off to weekly retries. Bookkeeping rows persist in the
// snapshot as the `family` feed and never enter the listings.
import { getJSON, mapLimit } from './sources.mjs';

const DAY = 86400000;
const FRESH_MS = 7 * DAY;
const FAILED_FRESH_MS = DAY;
export const FAMILY_BATCH = 100;
const CONCURRENCY = 3;
const TIMEOUT_MS = 20000;
// Children kept per group in the snapshot: the swarmed head of the family.
const TOP = 12;
// Their own grouping rule, read from their bundle: an uncensored-style name is
// a Modified variant whatever its relation says.
const UNCENSORED = /[ao]bliterat|uncensor|heretic|decensor/i;

const retryAfter = entry => entry.failed
  ? ((entry.fails || 0) >= 7 ? FRESH_MS : FAILED_FRESH_MS) : FRESH_MS;

export function groupOf(row) {
  const repo = String(row?.repoId || '');
  if (UNCENSORED.test(repo)) return 'modified';
  return row?.relation === 'quantized' ? 'quants' : 'derived';
}

// Rows at depth 1, grouped the way their page groups them, with the seeded
// head of each group kept for display and links.
export function deriveFamily(rows = []) {
  const groups = { quants: [], derived: [], modified: [] };
  for (const row of rows) {
    if (!row || row.depth !== 1 || !row.repoId) continue;
    groups[groupOf(row)].push(row);
  }
  const shape = list => ({
    total: list.length,
    seeded: list.filter(r => r.seeded).length,
    top: list.filter(r => Number.isFinite(r.seeders))
      .sort((a, b) => b.seeders - a.seeders)
      .slice(0, TOP)
      .map(r => ({ repo: r.repoId, seeders: Number.isFinite(r.seeders) ? r.seeders : null })),
  });
  return { quants: shape(groups.quants), derived: shape(groups.derived), modified: shape(groups.modified) };
}

export async function fetchFamily(repo) {
  const roots = String(repo).split('/').map(encodeURIComponent).join('/');
  const got = await getJSON(`https://pirateface.co/api/models/lineage/rows?roots=${roots}&depth=1`, TIMEOUT_MS);
  const rows = Array.isArray(got) ? got : (Array.isArray(got?.rows) ? got.rows : null);
  if (!rows) throw Error('bad lineage response');
  return deriveFamily(rows);
}

export function familyRow(entry) {
  return { site: 'family', repo: entry.repo, ...(entry.family || { quants: null, derived: null, modified: null }),
    at: entry.at, failed: entry.failed || false, fails: entry.fails || 0 };
}

function applyToItems(items, cached) {
  for (const item of items) {
    const entry = item.repo && cached.get(item.repo);
    if (entry?.family) item.family = entry.family;
  }
}

export { applyToItems };

// feeds: the refresh cycle's assembled feeds. previous: the last family feed.
export async function familyRows(feeds, previous = {}, fetcher = fetchFamily, limit = null) {
  const attemptedAt = Date.now();
  // Feed rows carry the groups flat; the cache nests them under `family`, so a
  // row coming back from the snapshot is rebuilt into the cache shape.
  const cached = new Map((previous.rows || []).filter(r => r && r.repo).map(r => [r.repo,
    { ...r, family: r.family || ((r.quants || r.derived || r.modified)
      ? { quants: r.quants ?? null, derived: r.derived ?? null, modified: r.modified ?? null } : null) }]));
  const models = new Map();
  for (const [site, feed] of Object.entries(feeds)) {
    if (['worthsaving', 'hfmeta', 'family', 'pings'].includes(site)) continue;
    for (const row of feed.rows || []) {
      if (!row?.repo || !String(row.repo).includes('/')) continue;
      const agg = models.get(row.repo) || { seeders: 0 };
      if (Number.isFinite(row.seeders) && row.seeders > agg.seeders) agg.seeders = row.seeders;
      models.set(row.repo, agg);
    }
  }
  const todo = [];
  for (const [repo, { seeders }] of models) {
    const entry = cached.get(repo);
    if (entry && attemptedAt - entry.at < retryAfter(entry)) continue;
    todo.push({ repo, seeders });
  }
  // The most-seeded models lead, so the families people actually browse fill
  // in the first cycles after a cold start.
  todo.sort((a, b) => b.seeders - a.seeders);
  const batch = todo.slice(0, limit ?? FAMILY_BATCH);
  await mapLimit(batch, CONCURRENCY, async (p) => {
    const family = await fetcher(p.repo).catch(() => null);
    const prior = cached.get(p.repo);
    if (family) cached.set(p.repo, { ...prior, repo: p.repo, family, at: Date.now(), failed: false, fails: 0 });
    // A failed fetch keeps the last good family: a root deleted from Pirate
    // Face keeps its counts and children instead of reverting to nothing.
    else cached.set(p.repo, { ...prior, repo: p.repo, at: Date.now(), failed: true, fails: (prior?.fails || 0) + 1 });
  });
  return {
    // Roots no longer in the catalogue drop out of the cache entirely.
    rows: [...cached.values()].filter(r => models.has(r.repo)).map(familyRow),
    attemptedAt, fetchedAt: Date.now(), failed: false, partial: todo.length > batch.length,
    checked: batch.length, pending: Math.max(0, todo.length - batch.length),
  };
}
