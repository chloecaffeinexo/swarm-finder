// Browser Web Worker for fast, background saved-catalogue searching, filtering,
// sorting, and pagination without blocking the main thread or hitting server CPU limits.
// Consumes the content-hashed compact search index (<500 KB gzip).

let cachedIndex = null;

function tokenize(q) {
  return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesQuery(text, tokens) {
  if (!tokens.length) return true;
  const hay = String(text || '').toLowerCase();
  return tokens.every(t => hay.includes(t));
}

self.onmessage = async (event) => {
  const { id, type, url, query } = event.data || {};
  try {
    if (type === 'load') {
      const res = await fetch(url, { cache: 'force-cache' });
      if (!res.ok) throw new Error(`Failed to load search index (${res.status})`);
      cachedIndex = await res.json();
      self.postMessage({ id, ok: true, editionId: cachedIndex.editionId, totalModels: cachedIndex.totalModels });
      return;
    }

    if (type === 'query') {
      if (!cachedIndex) throw new Error('Search index not loaded');
      const { q = '', view = 'browse', owner = '', source = '', format = '', license = '', quant = '', minSize = null, maxSize = null, sort = '', dir = 'desc', page = 1, limit = 50 } = query || {};
      const tokens = tokenize(q);
      const qLower = String(q || '').trim().toLowerCase();
      const { sites: sDict, licenses: lDict, formats: fDict, quants: qDict } = cachedIndex.dicts;
      const curated = !q && (view === 'browse' || view === 'popular' || view === 'at-risk');
      const results = [];

      for (const m of cachedIndex.models) {
        const [repo, shard, namedFlag, mRepSeeds, mRepLeechers, , , downloads, rawPacks] = m;
        if (owner && (!repo.includes('/') || repo.split('/')[0].toLowerCase() !== owner.toLowerCase())) continue;

        let matchedPack = null;
        for (const rp of rawPacks) {
          const flags = rp[12];
          if (curated && (flags & 2)) continue; // drop junk in curated views
          const pHash = rp[0];
          const pQuant = rp[4] >= 0 ? qDict[rp[4]] : null;
          if (tokens.length) {
            const okText = matchesQuery(repo, tokens) || (pQuant && matchesQuery(`${repo} ${pQuant}`, tokens)) || (pHash && pHash.toLowerCase() === qLower);
            if (!okText) continue;
          }
          const pSites = rp[1].map(i => sDict[i]);
          const pLic = rp[2] >= 0 ? lDict[rp[2]] : null;
          const pFmt = rp[3] >= 0 ? fDict[rp[3]] : null;
          if (source && !pSites.includes(source)) continue;
          if (license && pLic !== license) continue;
          if (format && pFmt !== format) continue;
          if (quant && !(pQuant && pQuant.toLowerCase().includes(quant.toLowerCase()))) continue;
          if (minSize != null && (rp[5] == null || rp[5] < Number(minSize))) continue;
          if (maxSize != null && (rp[5] == null || rp[5] > Number(maxSize))) continue;
          if (view === 'popular' && !(rp[10] > 0)) continue;
          if (view === 'at-risk' && rp[9] !== 0) continue;
          matchedPack = { hash: pHash, sites: pSites, license: pLic, format: pFmt, quant: pQuant, sizeBytes: rp[5], seeders: rp[6], leechers: rp[7], current: rp[8], activity: rp[10], gated: Boolean(flags & 8), hasMagnet: Boolean(flags & 4) };
          break;
        }
        if (!matchedPack) continue;
        results.push({ repo, shard, reportedSeeds: mRepSeeds, reportedLeechers: mRepLeechers, downloads, ...matchedPack });
      }

      const d = dir === 'asc' ? 1 : -1;
      results.sort((a, b) => {
        if (sort === 'repo') return d * a.repo.localeCompare(b.repo, 'en', { numeric: true });
        if (sort === 'sizeBytes') return d * ((a.sizeBytes ?? -1) - (b.sizeBytes ?? -1));
        if (sort === 'reportedSeeds') return d * ((a.reportedSeeds ?? -1) - (b.reportedSeeds ?? -1));
        return d * ((a.seeders ?? -1) - (b.seeders ?? -1)) || a.repo.localeCompare(b.repo, 'en', { numeric: true });
      });

      const total = results.length;
      const p = Math.max(1, Math.min(Math.max(1, Math.ceil(total / limit)), Number(page) || 1));
      self.postMessage({ id, ok: true, total, page: p, items: results.slice((p - 1) * limit, p * limit) });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
