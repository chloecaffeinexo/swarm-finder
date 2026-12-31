// Cloudflare Pages worker. Ordinary static pages and browser searches do not invoke it.
import { createPortableQueryApi } from '../query-api-core.mjs';
import { modelShardId } from '../search-index.mjs';

const encoder = new TextEncoder();
async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
const hashToken = async value => (await digest(encoder.encode(String(value || '')))).slice(0, 24);
const has = (o, k) => Boolean(o && Object.prototype.hasOwnProperty.call(o, k));

function stmt(db, sql, ...args) {
  return db.prepare(sql).bind(...args);
}
async function rows(db, sql, ...args) {
  const result = await stmt(db, sql, ...args).all();
  if (result.success === false || !Array.isArray(result.results)) throw new Error('D1 query failed');
  return result.results;
}

export function createD1VisitorStore(db, mirrorId) {
  if (!db) throw new Error('Visitor database is required');
  return {
    async allowRateLimit(key, { limit = 120, windowMs = 60000 } = {}, now = Date.now()) {
      const windowId = Math.floor(now / windowMs);
      const bucket = `${key}:${windowId}`;
      const expires = (windowId + 1) * windowMs;
      const r = await rows(db,
        `INSERT INTO rate_limits(bucket_key,count,expires_at) VALUES(?,?,?)
         ON CONFLICT(bucket_key) DO UPDATE SET count=rate_limits.count+1 RETURNING count`,
        `${mirrorId}:${bucket}`, 1, expires);
      if (!r.length) throw new Error('D1 rate limit write failed');
      const count = Number(r[0].count);
      const ok = count <= limit;
      return { ok, count, remaining: Math.max(0, limit - count),
        retryAfter: ok ? 0 : Math.max(1, Math.ceil((expires - now) / 1000)) };
    },
    async counts24(now) {
      const r = await rows(db,
        `SELECT repo, COUNT(*) AS views FROM view_events
         WHERE mirror_id=? AND created_at>=? GROUP BY repo ORDER BY views DESC, repo ASC`,
        mirrorId, now - 86400000);
      const out = {};
      for (const row of r) {
        Object.defineProperty(out, row.repo, { value: Number(row.views), enumerable: true, writable: true, configurable: true });
      }
      return out;
    },
    async recordView({ repo, client = '', ip = '' }, now) {
      if (!repo || typeof repo !== 'string') return { ok: false, reason: 'invalid_repo' };
      const bucket = Math.floor(now / 3600000);
      const dedupe = await hashToken(`${client || ip || 'anon'}:${bucket}`);
      const r = await rows(db,
        `INSERT OR IGNORE INTO view_events(mirror_id,repo,hour_bucket,dedupe_key,created_at)
         VALUES(?,?,?,?,?) RETURNING id`, mirrorId, repo, bucket, dedupe, now);
      return { ok: true, counted: r.length > 0 };
    },
    async recordVisit({ ip = '', userAgent = '' }, now) {
      const day = new Date(now).toISOString().slice(0, 10);
      const visitor = await hashToken(`${day}:${ip}:${userAgent}`);
      const result = await db.batch([
        stmt(db,
          `INSERT INTO visit_daily(mirror_id,day,page_views,unique_visitors)
           SELECT ?,?,1,CASE WHEN EXISTS(
             SELECT 1 FROM visit_uniques WHERE mirror_id=? AND day=? AND visitor_hash=?
           ) THEN 0 ELSE 1 END WHERE true
           ON CONFLICT(mirror_id,day) DO UPDATE SET
             page_views=visit_daily.page_views+1,
             unique_visitors=visit_daily.unique_visitors+excluded.unique_visitors`,
          mirrorId, day, mirrorId, day, visitor),
        stmt(db,
          `INSERT OR IGNORE INTO visit_uniques(mirror_id,day,visitor_hash)
           VALUES(?,?,?) RETURNING visitor_hash`, mirrorId, day, visitor),
      ]);
      if (!Array.isArray(result) || result.length !== 2 || result.some(r => r.success === false)) {
        throw new Error('D1 visitor transaction failed');
      }
      return { ok: true, day, uniqueAdded: (result[1].results || []).length > 0 };
    },
    async visitStats(now, { days = 7 } = {}) {
      const r = await rows(db,
        'SELECT day,page_views,unique_visitors FROM visit_daily WHERE mirror_id=? ORDER BY day DESC LIMIT ?',
        mirrorId, days);
      return {
        mirrorId,
        days: r.reverse().map(x => ({ day: x.day, pageViews: Number(x.page_views), uniqueVisitors: Number(x.unique_visitors) })),
        totals: {
          pageViews: r.reduce((s, x) => s + Number(x.page_views), 0),
          uniqueVisitors: r.reduce((s, x) => s + Number(x.unique_visitors), 0),
        },
      };
    },
    async readHistory(repo, { days = 30 } = {}) {
      const r = (await rows(db,
        'SELECT day,seeders,at_risk,recorded_at,edition_id FROM seeder_history WHERE repo=? ORDER BY day DESC LIMIT ?',
        repo, days)).reverse();
      let streak = 0;
      for (let i = r.length - 1; i >= 0; i--) {
        if (r[i].at_risk === 1) streak++;
        else break;
      }
      let trend = { direction: 'unknown', delta: 0 };
      const measured = r.filter(x => x.seeders != null);
      if (measured.length >= 2) {
        const delta = Number(measured.at(-1).seeders) - Number(measured[0].seeders);
        trend = { direction: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat', delta };
      }
      return {
        repo,
        days: r.map(x => ({ day: x.day, seeders: x.seeders, atRisk: x.at_risk === 1,
          recordedAt: x.recorded_at, editionId: x.edition_id })),
        trend, atRiskStreak: streak,
      };
    },
  };
}

export function createCloudflareWorker(deployment, { clock = Date.now } = {}) {
  function reply(request, status, body, headers = {}) {
    const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    return new Response(request.method === 'HEAD' ? null : body, { status, headers: h });
  }
  const json = (request, status, value, headers) => reply(request, status, JSON.stringify(value), headers);

  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      let path;
      try { path = decodeURIComponent(url.pathname); }
      catch { return json(request, 400, { error: 'invalid_path' }); }
      if (path.includes('\\') || /[\x00-\x1f\x7f]/.test(path) ||
          path.split('/').some(p => p === '.' || p === '..')) {
        return json(request, 400, { error: 'invalid_path' });
      }

      const api = path === '/api' || path.startsWith('/api/');
      if (!api && path !== '/refresh-status.json') {
        if (!env.ASSETS) return json(request, 503, { error: 'assets_unavailable' });
        return env.ASSETS.fetch(request);
      }
      const vote = path === '/api/vote' || path === '/api/votes';
      const write = path === '/api/view' || path === '/api/visit';
      if (!vote) {
        if (write && request.method !== 'POST') return reply(request, 405, '', { Allow: 'POST' });
        if (!write && request.method !== 'GET' && request.method !== 'HEAD') {
          return reply(request, 405, '', { Allow: 'GET, HEAD' });
        }
      }

      const now = clock();
      const namespace = deployment.namespace;

      // Cloudflare Pages Free static-first profile: zero D1 reads/writes, zero
      // search-index parsing inside Workers CPU limits, retired voting (410),
      // disabled visitor/view writes (410), and static redirects / precomputed responses.
      if (deployment.profile === 'free') {
        if (vote) {
          return json(request, 410, {
            error: 'voting_retired',
            message: 'Voting has been permanently retired on Swarm Finder.',
            profile: 'cloudflare-pages-free',
          });
        }
        if (write) {
          return json(request, 410, {
            error: 'visitor_writes_disabled',
            message: 'Visitor and view counters are disabled on the Cloudflare Pages Free static edition.',
            profile: 'cloudflare-pages-free',
          });
        }
        const query = Object.fromEntries(url.searchParams.entries());
        const decoder = new TextDecoder();
        async function fetchStatic(p, expected) {
          if (typeof p !== 'string' || !p || p.includes('\\') ||
              p.split('/').some(x => !x || x === '.' || x === '..')) throw new Error('Invalid asset path');
          const target = new URL('/' + p.split('/').map(encodeURIComponent).join('/'), url.origin);
          const r = await env.ASSETS.fetch(new Request(target, { method: 'GET' }));
          if (!r.ok) return null;
          const bytes = await r.arrayBuffer();
          if (expected && await digest(bytes) !== expected) throw new Error('Saved asset checksum mismatch');
          return decoder.decode(bytes);
        }
        const redirect = (loc) => new Response(null, {
          status: 302,
          headers: {
            Location: loc,
            'Cache-Control': 'public, max-age=300',
            'X-Content-Type-Options': 'nosniff',
          },
        });

        try {
          if (path === '/api/history') {
            const manifestText = await fetchStatic('manifest.json', deployment.manifestSha256);
            if (!manifestText) return json(request, 503, { error: 'saved_edition_unavailable' });
            const manifest = JSON.parse(manifestText);
            const repo = String(query.repo || '').trim();
            if (!repo) return redirect('/data/history.json');
            const histText = await fetchStatic('data/history.json', manifest.digests?.['data/history.json']);
            if (!histText) return json(request, 404, { error: 'history_unavailable' });
            const hist = JSON.parse(histText);
            const days = hist.repos?.[repo] ||
              Object.entries(hist.repos || {}).find(([k]) => k.toLowerCase() === repo.toLowerCase())?.[1] || [];
            return json(request, 200, {
              repo,
              source: 'saved_edition_fallback',
              editionId: deployment.editionId,
              days,
              profile: 'cloudflare-pages-free',
            }, { 'Cache-Control': 'public, max-age=300' });
          }

          if (path === '/api/catalog') {
            if (query.live === '1' || query.live === 'true') {
              return json(request, 503, {
                error: 'live_refresh_disabled',
                message: 'Live upstream refresh is disabled on the Cloudflare Pages Free static edition.',
              });
            }
            if (query.export === '1') {
              const fmt = String(query.format || 'json').toLowerCase();
              return redirect(fmt === 'csv' ? '/exports/catalog.csv' : '/exports/catalog.json');
            }
            if (query.view === 'sources') return redirect('/data/sources.json');
            if (query.view === 'worth-saving') return redirect('/data/worth-saving.json');

            const manifestText = await fetchStatic('manifest.json', deployment.manifestSha256);
            if (!manifestText) return json(request, 503, { error: 'saved_edition_unavailable' });
            const manifest = JSON.parse(manifestText);

            if (query.related) {
              const relText = await fetchStatic('data/related.json', manifest.digests?.['data/related.json']);
              if (!relText) return json(request, 503, { error: 'related_unavailable' });
              const related = JSON.parse(relText);
              const repo = String(query.related).trim();
              const list = has(related, repo) ? related[repo] :
                Object.entries(related).find(([k]) => k.toLowerCase() === repo.toLowerCase())?.[1] || [];
              return json(request, 200, { editionId: deployment.editionId, repo, related: list }, { 'Cache-Control': 'public, max-age=300' });
            }

            if (query.model) {
              const repo = String(query.model).trim();
              const shardPath = `data/models/${modelShardId(repo, manifest.shardCount || 128)}.json`;
              const shardText = await fetchStatic(shardPath, manifest.digests?.[shardPath]);
              if (!shardText) return json(request, 404, { error: 'model_not_found', repo });
              const models = JSON.parse(shardText).models || {};
              const item = has(models, repo) ? models[repo] :
                Object.entries(models).find(([k]) => k.toLowerCase() === repo.toLowerCase())?.[1] || null;
              if (!item) return json(request, 404, { error: 'model_not_found', repo });
              return json(request, 200, { editionId: deployment.editionId, item }, { 'Cache-Control': 'public, max-age=300' });
            }

            // Default precomputed page-1 views (no arbitrary search or filter parameters)
            const keys = Object.keys(query).filter(k => query[k] !== '' && !(k === 'page' && query[k] === '1'));
            const onlyView = keys.length === 0 || (keys.length === 1 && keys[0] === 'view');
            const viewName = !query.view || query.view === 'browse' ? 'browse'
              : query.view === 'popular' ? 'popular'
              : query.view === 'at-risk' ? 'at-risk' : null;
            if (onlyView && viewName) {
              const prePath = `data/api-${viewName}.json`;
              const preText = await fetchStatic(prePath, null);
              if (preText) return reply(request, 200, preText, { 'Cache-Control': 'public, max-age=300' });
            }

            // Arbitrary server-side search/filter/pagination queries are intentionally
            // not executed in Workers Free to stay safely inside the 10 ms CPU budget.
            return json(request, 501, {
              error: 'arbitrary_query_static_only',
              message: 'Arbitrary server-side catalogue queries are disabled on the Cloudflare Pages Free static edition. Use browser search on the site or download the static search index / full exports to filter locally.',
              profile: 'cloudflare-pages-free',
              editionId: deployment.editionId,
              searchIndexUrl: manifest.searchIndexPath ? '/' + manifest.searchIndexPath : null,
              catalogJsonUrl: '/exports/catalog.json',
              catalogCsvUrl: '/exports/catalog.csv',
              docsUrl: '/docs/',
            }, { 'Cache-Control': 'public, max-age=300' });
          }

          return json(request, 404, { error: 'not_found' });
        } catch {
          return json(request, 503, { error: 'saved_edition_unavailable' });
        }
      }
      const writable = !deployment.preview && env.SF_CLOUDFLARE_ENV === 'production';
      const db = writable ? env.SF_VISITORS : null;

      async function currentPointer() {
        const pointer = structuredClone(deployment.pointer);
        if (db) {
          try {
            const found = await rows(db,
              'SELECT failed,at_ms,accepted_edition_id FROM sf_refresh_status WHERE namespace=?', namespace);
            const s = found[0];
            if (s && Number(s.failed) === 1) {
              const built = pointer.lastAttempt?.atMs;
              if (!Number.isFinite(built) || Number(s.at_ms) >= built) {
                pointer.lastAttempt = {
                  at: new Date(Number(s.at_ms)).toISOString(), atMs: Number(s.at_ms),
                  ok: false, reason: 'The latest refresh attempt failed.',
                };
              }
            } else if (s && Number(s.failed) === 0 && s.accepted_edition_id === deployment.editionId &&
                       pointer.lastAttempt?.ok === false && Number(s.at_ms) >= (pointer.lastAttempt.atMs || 0)) {
              pointer.lastAttempt = {
                at: new Date(Number(s.at_ms)).toISOString(), atMs: Number(s.at_ms), ok: true, reason: null,
              };
            }
          } catch {
            // Static deployment metadata remains available when D1 is unavailable.
          }
        }
        return pointer;
      }

      if (path === '/refresh-status.json') {
        const pointer = await currentPointer();
        const failed = pointer.lastAttempt?.ok === false;
        return json(request, 200, {
          editionId: deployment.editionId, failed,
          at: failed && Number.isFinite(pointer.lastAttempt?.atMs)
            ? new Date(pointer.lastAttempt.atMs).toISOString() : null,
        });
      }

      try {
        const query = Object.fromEntries(url.searchParams.entries());
        let body = null;
        if (request.method === 'POST' && !vote) {
          try {
            const reader = request.body?.getReader();
            const chunks = [];
            let size = 0;
            if (reader) {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > 16384) {
                  await reader.cancel();
                  return json(request, 413, { error: 'request_too_large' });
                }
                chunks.push(value);
              }
            }
            const all = new Uint8Array(size);
            let offset = 0;
            for (const c of chunks) { all.set(c, offset); offset += c.byteLength; }
            body = JSON.parse(new TextDecoder().decode(all));
          } catch {
            return json(request, 400, { error: 'invalid_json' });
          }
        }

        const files = new Map();
        let manifest = null;
        const decoder = new TextDecoder();
        async function asset(p, expected) {
          if (typeof p !== 'string' || !p || p.includes('\\') ||
              p.split('/').some(x => !x || x === '.' || x === '..')) throw new Error('Invalid asset path');
          const target = new URL('/' + p.split('/').map(encodeURIComponent).join('/'), url.origin);
          const r = await env.ASSETS.fetch(new Request(target, { method: 'GET' }));
          if (!r.ok) throw new Error('Saved asset unavailable');
          const bytes = await r.arrayBuffer();
          if (!expected || await digest(bytes) !== expected) throw new Error('Saved asset checksum mismatch');
          const text = decoder.decode(bytes);
          files.set('/edition/' + p, text);
          return text;
        }
        async function load(p, optional = false) {
          if (!has(manifest.digests, p)) {
            if (optional) return null;
            throw new Error('Saved asset is absent from manifest');
          }
          return asset(p, manifest.digests[p]);
        }

        let detail = null;
        if (!vote) {
          manifest = JSON.parse(await asset('manifest.json', deployment.manifestSha256));
          if (manifest.editionId !== deployment.editionId) throw new Error('Edition identifier mismatch');
          if (path === '/api/status') await load('data/status.json', true);
          if (path === '/api/history') await load('data/history.json', true);
          if (path === '/api/catalog') {
            if (query.view === 'sources' && query.export !== '1') await load('data/sources.json');
            else if (query.view === 'worth-saving') await load('data/worth-saving.json');
            else if (query.model) {
              const repo = String(query.model);
              const text = await load(`data/models/${modelShardId(repo, manifest.shardCount || 128)}.json`, true);
              if (text) {
                const models = JSON.parse(text).models || {};
                detail = has(models, repo) ? models[repo] :
                  Object.entries(models).find(([k]) => k.toLowerCase() === repo.toLowerCase())?.[1] || null;
              }
            } else if (query.related) await load('data/related.json');
            else if (query.export === '1') {
              await load(String(query.format || 'json').toLowerCase() === 'csv'
                ? 'exports/catalog.csv' : 'exports/catalog.json');
            } else await load(manifest.searchIndexPath);
          }
        }

        const pointer = vote ? null : await currentPointer();
        const ip = request.headers.get('cf-connecting-ip') || 'unknown';
        const input = {
          method: request.method === 'HEAD' ? 'GET' : request.method,
          path, query, body, ip, userAgent: request.headers.get('user-agent') || '',
        };
        const editionStore = {
          getPointer: () => pointer,
          getCurrentEditionDir: () => manifest ? '/edition' : null,
          files: {
            exists: p => files.has(p),
            read: p => {
              if (!files.has(p)) throw new Error('API file was not loaded');
              return files.get(p);
            },
          },
        };

        let facade = null;
        if (db && !vote) {
          try {
            const store = createD1VisitorStore(db, `cloudflare-${namespace}`);
            const values = {};
            values.rate = await store.allowRateLimit(`read:${ip}`, { limit: 300, windowMs: 60000 }, now);
            if (values.rate.ok) {
              if (path === '/api/view') values.view = await store.recordView({ repo: body?.repo, client: body?.client || '', ip }, now);
              if (path === '/api/visit') values.visit = await store.recordVisit({ ip, userAgent: input.userAgent }, now);
              if (path === '/api/visits') values.visits = await store.visitStats(now, { days: Number(query.days) || 7 });
              if (path === '/api/history' && String(query.repo || '').trim()) {
                values.history = await store.readHistory(String(query.repo).trim(), { days: Number(query.days) || 30 });
              }
              if (path === '/api/catalog') {
                if (query.view === 'sources' && query.export !== '1') {}
                else if (query.view === 'worth-saving') {}
                else if (query.model) {
                  if (detail) values.history = await store.readHistory(detail.repo);
                } else if (!query.related && query.export !== '1') values.counts = await store.counts24(now);
              }
            }
            facade = {
              allowRateLimit: () => values.rate,
              counts24: () => values.counts || {},
              recordView: () => values.view,
              recordVisit: () => values.visit,
              visitStats: () => values.visits,
              readHistory: () => values.history,
            };
          } catch {
            facade = null;
          }
        }
        const result = createPortableQueryApi({ editionStore, mutableStore: facade, allowLive: false }).handleRequest(input, now);
        return reply(request, result.status, result.body, {
          ...result.headers, 'Cache-Control': 'no-store',
          ...(manifest ? { 'X-Swarm-Edition': deployment.editionId } : {}),
          ...(deployment.initial ? { 'X-Swarm-Fallback': 'true' } : {}),
        });
      } catch {
        return json(request, 503, { error: 'catalogue_temporarily_unavailable' });
      }
    },
  };
}
