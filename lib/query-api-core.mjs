// Provider-independent query API handler for Swarm Finder.
// Serves search, filter, sort, pagination, model detail, related versions,
// exports (JSON & CSV), status, history, viewing ranks, and visitor stats
// from immutable saved editions + optional transactional MutableStateStore.
//
// - Ordinary queries NEVER invoke upstream torrent sites or hit artificial 12/hr budgets.
// - Retired /api/vote endpoints return HTTP 410 Gone with a documented JSON response.
// - Gracefully degrades when mutable DB is unavailable (falls back to saved edition history).

const join = (...parts) => parts.join('/').replace(/\/+/g, '/');
import { querySearchIndex, modelShardId } from './search-index.mjs';
import { classifyFreshness } from './freshness.mjs';
import { buildCatalogCsv } from './catalog-csv.mjs';

export const RETIRED_VOTE_RESPONSE = Object.freeze({
  error: 'voting_retired',
  message: 'Voting has been permanently removed from Swarm Finder.',
  retiredAt: '2026-12-28',
  status: 410,
});

export function createPortableQueryApi({ editionStore, mutableStore = null, allowLive = false, localFiles = null } = {}) {
  const indexCache = new Map();
  // Optional snapshot reader for hosts that load saved edition files asynchronously.
  const reader = editionStore?.files;
  const fileExists = path => reader ? reader.exists(path) : Boolean(localFiles && localFiles.exists(path));
  const readText = path => {
    if (reader) return reader.read(path);
    if (localFiles) return localFiles.read(path);
    throw new Error('Edition file reader is required');
  };

  function getActiveEdition() {
    const ptr = editionStore?.getPointer?.();
    const dir = editionStore?.getCurrentEditionDir?.();
    if (!ptr || !dir || !fileExists(join(dir, 'manifest.json'))) return null;
    const manifest = JSON.parse(readText(join(dir, 'manifest.json')));
    return { ptr, dir, manifest };
  }

  function loadSearchIndex(edition) {
    const key = edition.manifest.editionId;
    if (indexCache.has(key)) return indexCache.get(key);
    const idxPath = join(edition.dir, edition.manifest.searchIndexPath);
    const parsed = JSON.parse(readText(idxPath));
    indexCache.set(key, parsed);
    if (indexCache.size > 3) {
      const oldest = indexCache.keys().next().value;
      indexCache.delete(oldest);
    }
    return parsed;
  }

  function loadModelDetail(edition, repo) {
    const sid = modelShardId(repo, edition.manifest.shardCount || 128);
    const shardPath = join(edition.dir, `data/models/${sid}.json`);
    if (!fileExists(shardPath)) return null;
    const shard = JSON.parse(readText(shardPath));
    if (shard.models?.[repo]) return shard.models[repo];
    const lower = repo.toLowerCase();
    for (const [k, v] of Object.entries(shard.models || {})) {
      if (k.toLowerCase() === lower) return v;
    }
    return null;
  }

  function safeMutable(fn, fallback) {
    if (!mutableStore) return { ok: false, value: fallback };
    try { return { ok: true, value: fn(mutableStore) }; }
    catch { return { ok: false, value: fallback }; }
  }

  return {
    handleRequest({ method = 'GET', path = '/', query = {}, body = null, ip = '127.0.0.1', userAgent = '' }, now = Date.now()) {
      const pathname = path.split('?')[0];

      // Retired voting endpoint -> documented HTTP 410 Gone
      if (pathname === '/api/vote' || pathname === '/api/votes') {
        return {
          status: 410,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
          body: JSON.stringify(RETIRED_VOTE_RESPONSE),
        };
      }

      // Optional per-IP rate limiting when mutable store is available
      if (mutableStore) {
        const rl = safeMutable(m => m.allowRateLimit(`read:${ip}`, { limit: 300, windowMs: 60000 }, now), { ok: true, remaining: 300 });
        if (rl.ok && !rl.value.ok) {
          return {
            status: 429,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': String(rl.value.retryAfter) },
            body: JSON.stringify({ error: 'rate_limit_exceeded', retryAfter: rl.value.retryAfter }),
          };
        }
      }

      const edition = getActiveEdition();
      if (!edition) {
        return {
          status: 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ error: 'no_edition_available', message: 'No verified catalogue edition is loaded.' }),
        };
      }

      const freshness = classifyFreshness({
        lastSuccessfulEditionAt: edition.manifest.lastFetchMs,
        lastCollectionAttemptAt: edition.ptr.lastAttempt?.atMs ?? edition.manifest.generatedAtMs,
        lastAttemptFailed: edition.ptr.lastAttempt ? !edition.ptr.lastAttempt.ok : false,
        lastFailureReason: edition.ptr.lastAttempt?.reason || null,
        completeness: edition.manifest.completeness || 'partial',
        editionId: edition.manifest.editionId,
      }, now);

      // GET /api/status
      if (pathname === '/api/status') {
        const statusFile = join(edition.dir, 'data/status.json');
        const base = fileExists(statusFile) ? JSON.parse(readText(statusFile)) : {};
        const mutableAvailable = safeMutable(m => Boolean(m.counts24(now)), false).ok;
        return {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=30' },
          body: JSON.stringify({
            ...base,
            ...freshness,
            mutableStateAvailable: mutableAvailable,
            votingRetired: true,
          }),
        };
      }

      // POST /api/view (per-mirror rolling 24h view count)
      if (pathname === '/api/view' && method === 'POST') {
        const repo = body?.repo;
        const client = body?.client || '';
        const res = safeMutable(m => m.recordView({ repo, client, ip }, now), null);
        if (!res.ok) {
          return { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: 'mutable_store_unavailable' }) };
        }
        return { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(res.value) };
      }

      // POST /api/visit & GET /api/visits
      if (pathname === '/api/visit' && method === 'POST') {
        const res = safeMutable(m => m.recordVisit({ ip, userAgent }, now), null);
        return {
          status: res.ok ? 200 : 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(res.ok ? res.value : { error: 'mutable_store_unavailable' }),
        };
      }
      if (pathname === '/api/visits') {
        const res = safeMutable(m => m.visitStats(now, { days: Number(query.days) || 7 }), null);
        return {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(res.ok ? res.value : { available: false, days: [], totals: { pageViews: 0, uniqueVisitors: 0 } }),
        };
      }

      // GET /api/history?repo=...
      if (pathname === '/api/history') {
        const repo = String(query.repo || '').trim();
        if (!repo) {
          return { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: 'repo parameter required' }) };
        }
        const fromDb = safeMutable(m => m.readHistory(repo, { days: Number(query.days) || 30 }), null);
        if (fromDb.ok && fromDb.value.days.length > 0) {
          return {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ ...fromDb.value, source: 'mutable_db' }),
          };
        }
        // Fallback to saved edition history when mutable DB is unavailable or empty!
        const histFile = join(edition.dir, 'data/history.json');
        const saved = fileExists(histFile) ? JSON.parse(readText(histFile)) : { entries: {} };
        const entries = saved.entries?.[repo] || [];
        return {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            repo,
            days: entries,
            trend: { direction: 'unknown', delta: 0 },
            atRiskStreak: 0,
            source: 'saved_edition_fallback',
            mutableStateAvailable: fromDb.ok,
          }),
        };
      }

      // GET /api/catalog
      if (pathname === '/api/catalog') {
        if (query.live === '1' && !allowLive) {
          return {
            status: 503,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ error: 'live_lookup_disabled_offline', message: 'Live upstream lookup is disabled in offline mode; omit live=1 to query saved edition data.' }),
          };
        }

        if (query.view === 'sources' && query.export !== '1') {
          const sourcesDoc = JSON.parse(readText(join(edition.dir, 'data/sources.json')));
          return {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ ...sourcesDoc, freshness }),
          };
        }

        if (query.view === 'worth-saving') {
          const worthDoc = JSON.parse(readText(join(edition.dir, 'data/worth-saving.json')));
          return {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ ...worthDoc, freshness }),
          };
        }

        // Single model detail + related versions
        if (query.model) {
          const detail = loadModelDetail(edition, String(query.model));
          if (!detail) {
            return { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: 'model_not_found', model: query.model }) };
          }
          const hist = safeMutable(m => m.readHistory(detail.repo), null);
          return {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({
              editionId: edition.manifest.editionId,
              freshness,
              item: detail,
              related: detail.related || [],
              history: hist.ok ? hist.value : null,
            }),
          };
        }

        // Related versions query
        if (query.related) {
          const relDoc = JSON.parse(readText(join(edition.dir, 'data/related.json')));
          const repo = String(query.related);
          return {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ editionId: edition.manifest.editionId, repo, related: relDoc.related?.[repo] || [] }),
          };
        }

        // Exports (JSON or CSV)
        if (query.export === '1') {
          const fmt = String(query.format || 'json').toLowerCase();
          if (fmt === 'csv') {
            const csv = readText(join(edition.dir, 'exports/catalog.csv'));
            return {
              status: 200,
              headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="swarm-finder-catalog.csv"' },
              body: csv,
            };
          }
          const jsonText = readText(join(edition.dir, 'exports/catalog.json'));
          return {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: jsonText,
          };
        }

        // Standard saved search/filter/sort/pagination via compact search index
        const index = loadSearchIndex(edition);
        const viewsRes = safeMutable(m => m.counts24(now), {});
        const viewsMap = viewsRes.ok ? viewsRes.value : {};
        const result = querySearchIndex(index, { ...query, views: viewsMap });
        return {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60' },
          body: JSON.stringify({
            editionId: edition.manifest.editionId,
            completeness: edition.manifest.completeness,
            freshness,
            viewingRanksAvailable: viewsRes.ok,
            ...result,
          }),
        };
      }

      return { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: 'not_found', path: pathname }) };
    },
  };
}
