import { getJSON, mapLimit } from './sources.mjs';

// Verification helpers (22 December 2026): for a pack whose torrent file list is
// in hand (the Pirate Face sweep carries it on lookup values), compare it
// against the Hugging Face repository's own file list and persist a small
// summary on the pack row. Where either side is missing the helper stays
// silent: it never guesses, and a fetch failure changes nothing.

const TIMEOUT_MS = 12000;
// Hugging Face file-list fetches per cycle: the sweep hands this many repos at
// most, so the batch stays bounded like the rest of the enrichment work.
const REPO_BUDGET = 16;
const CONCURRENCY = 4;
// Only the first few differing paths persist on the row; counts carry the rest.
const SAMPLE = 3;

export async function fetchRepoFiles(repo) {
  const path = String(repo || '').split('/').map(encodeURIComponent).join('/');
  const info = await getJSON(`https://huggingface.co/api/models/${path}?blobs=true`, TIMEOUT_MS);
  if (!info || typeof info !== 'object' || !Array.isArray(info.siblings)) throw Error('bad model info');
  const files = info.siblings.map((s) => String(s.rfilename || '')).filter(Boolean);
  return files.length ? files : null;
}

// Compares a pack's torrent file list against the repository's file list.
// A quant pack carries a subset of the repo (its own quant's files), so
// "subset" is a healthy result, not a mismatch; "foreign" names files that
// are not in the repo at all, the one result a visitor should worry about.
export function compareFiles(packPaths, hfPaths) {
  if (!Array.isArray(packPaths) || !packPaths.length) return null;
  const pack = new Set(packPaths);
  const hf = new Set(Array.isArray(hfPaths) ? hfPaths : []);
  if (!hf.size) return null;
  const extra = [...pack].filter((p) => !hf.has(p));
  const missing = [...hf].filter((p) => !pack.has(p));
  return {
    status: extra.length ? 'foreign' : missing.length ? 'subset' : 'match',
    packFiles: pack.size,
    hfFiles: hf.size,
    extraCount: extra.length,
    missingCount: missing.length,
    extra: extra.slice(0, SAMPLE),
    missing: missing.slice(0, SAMPLE),
  };
}

// feeds.pirateface.rows: the packs swept this cycle. packFiles: infohash to
// file paths, gathered during the sweep. A row that already carries a
// verification (kept from a previous cycle) is left alone.
export async function verifyPacks(feeds, packFiles, fetcher = fetchRepoFiles) {
  const rows = feeds?.pirateface?.rows || [];
  const todo = new Map();
  for (const row of rows) {
    if (!row?.repo || !row.infohash || row.verification) continue;
    const paths = packFiles?.get(String(row.infohash).toLowerCase());
    if (!paths) continue;
    const list = todo.get(row.repo) || [];
    list.push({ row, paths });
    todo.set(row.repo, list);
  }
  const repos = [...todo.keys()].slice(0, REPO_BUDGET);
  await mapLimit(repos, CONCURRENCY, async (repo) => {
    let hfFiles;
    try { hfFiles = await fetcher(repo); } catch { return; }
    if (!hfFiles) return;
    for (const { row, paths } of todo.get(repo)) {
      const v = compareFiles(paths, hfFiles);
      if (v) row.verification = v;
    }
  });
  return { verified: repos.length, pending: Math.max(0, todo.size - repos.length) };
}
