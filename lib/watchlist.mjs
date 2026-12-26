// Shared watchlist parsing and validation for browser exports and the CLI.
// Keeps v2 exports ({version: 2, watches, packs}), legacy repo arrays,
// catalogue exports ({rows}/{items}) and plain one-per-line lists working,
// while rejecting unknown or malformed JSON before any network call.

export const REPO_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._+-]+$/;
export const PACK_HASH_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

export function isValidRepoId(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 200 && REPO_ID_RE.test(trimmed);
}

export function isValidPackHash(value) {
  if (typeof value !== 'string') return false;
  return PACK_HASH_RE.test(value.trim());
}

export function dedupeRepos(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    if (!isValidRepoId(raw)) continue;
    const trimmed = raw.trim();
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function dedupePacks(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    if (!isValidPackHash(raw)) continue;
    const hash = raw.trim().toLowerCase();
    if (seen.has(hash)) continue;
    seen.add(hash);
    out.push(hash);
  }
  return out;
}

export function parseWatchlistFile(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return { watches: [], packs: [] };

  const looksJson = trimmed.startsWith('{') || trimmed.startsWith('[');
  let parsed;
  let isJson = false;
  if (looksJson) {
    try {
      parsed = JSON.parse(trimmed);
      isJson = true;
    } catch {
      throw new Error('Invalid watchlist JSON. Check the file or re-export it from Swarm Finder.');
    }
  } else {
    try {
      parsed = JSON.parse(trimmed);
      isJson = true;
    } catch {
      isJson = false;
    }
  }

  if (isJson) {
    if (Array.isArray(parsed)) {
      const repos = [];
      const packs = [];
      for (const entry of parsed) {
        if (typeof entry === 'string') {
          if (isValidPackHash(entry)) packs.push(entry);
          else repos.push(entry);
        } else if (entry && typeof entry === 'object') {
          if (entry.repo || entry.model) repos.push(entry.repo || entry.model);
          if (entry.hash) packs.push(entry.hash);
        }
      }
      return { watches: dedupeRepos(repos), packs: dedupePacks(packs) };
    }

    if (parsed && typeof parsed === 'object') {
      if (Object.hasOwn(parsed, 'watches') || Object.hasOwn(parsed, 'packs')) {
        if (parsed.watches !== undefined && !Array.isArray(parsed.watches)) {
          throw new Error('Invalid watchlist JSON: watches must be an array.');
        }
        if (parsed.packs !== undefined && !Array.isArray(parsed.packs)) {
          throw new Error('Invalid watchlist JSON: packs must be an array.');
        }
        const rawWatches = parsed.watches || [];
        const rawPacks = parsed.packs || [];
        if (!rawWatches.every(x => typeof x === 'string')) {
          throw new Error('Invalid watchlist JSON: every entry in watches must be a string.');
        }
        if (!rawPacks.every(x => typeof x === 'string' && isValidPackHash(x))) {
          throw new Error('Invalid watchlist JSON: every entry in packs must be a 40- or 64-character hex torrent hash.');
        }
        return { watches: dedupeRepos(rawWatches), packs: dedupePacks(rawPacks) };
      }
      if (Array.isArray(parsed.rows)) {
        return {
          watches: dedupeRepos(parsed.rows.map(x => (typeof x === 'string' ? x : x?.repo || x?.model))),
          packs: [],
        };
      }
      if (Array.isArray(parsed.items)) {
        return {
          watches: dedupeRepos(parsed.items.map(x => (typeof x === 'string' ? x : x?.repo || x?.model))),
          packs: [],
        };
      }
    }

    throw new Error('Unrecognised watchlist JSON format. Expected a Swarm Finder export ({watches, packs}), a repo array, or rows/items.');
  }

  // Plain text: one owner/name or torrent hash per line, ignoring comments and magnets.
  const repos = [];
  const packs = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#') || clean.startsWith('magnet:')) continue;
    if (isValidPackHash(clean)) packs.push(clean);
    else if (isValidRepoId(clean)) repos.push(clean);
  }
  return { watches: dedupeRepos(repos), packs: dedupePacks(packs) };
}
