import { keepLastCounts } from '../reported.mjs';
import { getJSON, mapLimit, pfLookup, pfQuantLookup } from '../sources.mjs';

const MINUTE = 60000;

// Quant enumeration (22 December 2026): a repo's lookup names every pack Pirate Face
// holds for it, and each quant resolves by ID to its own swarm. The extra requests
// are budgeted per cycle and spent only on this batch's repos, so the full catalogue
// completes over cycles as the cursor sweeps it. Pure so the budget is testable.
export function planQuantWork(values, budget = 32) {
  const plan = [];
  for (const v of values || []) {
    const repo = v?.rows?.find(r => r.listed)?.repo;
    if (!repo || !Array.isArray(v.quantIds)) continue;
    for (const q of v.quantIds) {
      if (plan.length >= budget) return plan;
      plan.push({ repo, quantId: q.quant, label: q.label });
    }
  }
  return plan;
}

export async function loadPirateFace(feeds, previous) {
  const attemptedAt = Date.now();
  const hits = await getJSON('https://pirateface.co/api/catalog/search?q=').catch(() => null);
  const repos = [...new Set(Object.values(feeds).flatMap(f => f.rows.map(r => r.repo))
    .filter(r => r?.includes('/')))].sort();
  const cursor = (previous?.cursor || 0) % Math.max(1, repos.length);
  const recent = Array.isArray(hits) ? hits.filter(h => h.type !== 'dataset').map(h => h.repoId).filter(Boolean) : [];
  const start = Math.floor(attemptedAt / (15 * MINUTE)) * 4 % (recent.length || 1);
  const batch = [...new Set([
    ...recent.concat(recent).slice(start, start + 4),
    ...repos.concat(repos).slice(cursor, cursor + 12),
  ])];
  // twin: true keeps the v1.1 fallback chain (the by-hash status endpoint) in the
  // scheduled import only; the interactive search path dropped it as part of the
  // search budget (21 December 2026). Every pack the packs[] array names comes
  // through in the same response, so those rows need no flag (22 December 2026).
  const values = await mapLimit(batch, 4, repo => pfLookup(repo, { twin: true }).catch(() => null));
  const checked = new Set(batch.filter((_, i) => ['listed', 'absent'].includes(values[i]?.status)));
  if (!checked.size) {
    return { feed: { ...previous, attemptedAt, failed: true, rows: previous?.rows || [] }, packFiles: new Map() };
  }
  const kept = (previous?.rows || []).filter(r => !checked.has(r.repo) && attemptedAt - r.fetchedAt < 7 * 24 * 60 * MINUTE);
  const rows = values.flatMap(v => v?.rows || []).filter(r => r.listed).map(r => {
    const hit = Array.isArray(hits) && hits.find(h => h.repoId === r.repo);
    return {
      ...r,
      license: r.license || hit?.license || null,
      sizeBytes: r.sizeBytes ?? ((!r.quantId && !r.seedersSource && Number(hit?.sizeBytes)) || null),
    };
  });
  // Pack file lists ride on the lookup values, keyed by infohash, for the
  // Hugging Face comparison in lib/verify.mjs; they never persist on rows.
  const packFiles = new Map();
  for (const v of values) {
    const served = v?.rows?.find(r => r.listed && r.infohash);
    if (served && v.files) packFiles.set(String(served.infohash).toLowerCase(), v.files);
  }
  // Quant packs resolve after the served rows, inside the per-cycle budget. A pack
  // whose hash is already in hand (the served pack, an earlier quant, a twin) is
  // not fetched again: one swarm, one row.
  const seenHashes = new Set(rows.filter(r => r.infohash).map(r => String(r.infohash).toLowerCase()));
  const quantPlan = planQuantWork(values);
  const quantPacks = [];
  const resolvedQuant = new Set();
  if (quantPlan.length) {
    const quantVals = await mapLimit(quantPlan, 4, p => pfQuantLookup(p.repo, p.quantId, p.label).catch(() => null));
    for (const [index, v] of quantVals.entries()) {
      const { repo, quantId } = quantPlan[index];
      if (['absent', 'listed'].includes(v?.status)) resolvedQuant.add(`${repo.toLowerCase()}#${quantId}`);
      if (v?.status !== 'listed' || !v.row) continue;
      const h = v.row.infohash ? String(v.row.infohash).toLowerCase() : null;
      if (h) {
        if (seenHashes.has(h)) continue;
        seenHashes.add(h);
      }
      quantPacks.push(v.row);
      if (h && v.files) packFiles.set(h, v.files);
    }
  }
  // A re-checked repo's quant packs survive re-resolution by a day, so a budget
  // cut never flickers packs out of the catalogue.
  const stillListed = new Set(rows.map(r => r.repo));
  const quantKept = (previous?.rows || []).filter(r => r.quantId && stillListed.has(r.repo)
    && attemptedAt - (r.fetchedAt || 0) < 24 * 60 * MINUTE
    && !seenHashes.has(r.infohash?.toLowerCase())
    && !resolvedQuant.has(`${r.repo.toLowerCase()}#${r.quantId}`));
  return {
    feed: {
      rows: keepLastCounts([...rows, ...kept, ...quantKept, ...quantPacks].slice(0, 6000), previous?.rows),
      attemptedAt,
      fetchedAt: Date.now(),
      cursor: cursor + 12,
      partial: true,
      checked: checked.size,
      failed: checked.size < batch.length,
    },
    packFiles,
  };
}
