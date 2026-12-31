// Web-standard request handler shared by serverless hosts.
import { extname, resolve } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createQueryApi } from '../query-api.mjs';
import { modelShardId } from '../search-index.mjs';
import { LocalMutableStore } from '../storage/local-mutable-store.mjs';
import { editionFiles, own, safeId, sha } from './packed-storage.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.gz': 'application/gzip',
  '.txt': 'text/plain; charset=utf-8',
};

function acceptsGzip(header = '') {
  let wildcard = false;
  for (const part of String(header || '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map(p => p.trim()).find(p => p.startsWith('q='));
    const enabled = !q || Number(q.slice(2)) > 0;
    if (name.trim() === 'gzip') return enabled;
    if (name.trim() === '*') wildcard = enabled;
  }
  return wildcard;
}

export function createRemoteReader({
  mirror, mutable = null, fallbackDir = null, fallbackId = null,
  mirrorId = 'netlify', clock = Date.now, readOnly = false,
} = {}) {
  let fallbackCache = null;

  function fallback() {
    if (!fallbackDir) throw new Error('No saved fallback edition');
    if (!fallbackCache) {
      const dir = resolve(fallbackDir);
      // The edition identifier is part of the deployment configuration.
      if (!fallbackId) throw new Error('Fallback edition identifier is required');
      const files = editionFiles(dir, safeId(fallbackId));
      const manifest = JSON.parse(files.get('manifest.json').toString('utf8'));
      fallbackCache = {
        id: fallbackId, manifest,
        index: { files: Object.fromEntries([...files].map(([k, v]) => [k, [null, 0, v.length, sha(v)]])) },
        file: async path => files.get(path) ?? null,
        fallback: true,
      };
    }
    return fallbackCache;
  }

  async function remoteEdition(control, id) {
    safeId(id);
    if (!own(control.editions, id)) return null;
    const ref = control.editions[id];
    const index = await mirror.editions.index(ref);
    const raw = await mirror.editions.file(ref, 'manifest.json');
    if (!raw) throw new Error('Missing edition manifest');
    const manifest = JSON.parse(raw.toString('utf8'));
    if (manifest.editionId !== id) throw new Error('Edition identifier mismatch');
    return { id, ref, index, manifest, file: path => mirror.editions.file(ref, path), fallback: false };
  }

  function has(ed, path) {
    return own(ed.index.files, path);
  }

  async function required(ed, path) {
    if (!has(ed, path)) return null;
    const data = await ed.file(path);
    if (data === null) throw new Error('Missing edition file');
    return data;
  }

  function response(request, status, body, headers = {}) {
    let data = body == null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body);
    const h = new Headers({ 'X-Content-Type-Options': 'nosniff', ...headers });
    const type = h.get('content-type') || '';
    const compressible = /^(text\/|application\/(json|xml)|image\/svg)/.test(type);
    if (compressible && (data.length > 1024)) {
      h.append('Vary', 'Accept-Encoding');
      if (acceptsGzip(request.headers.get('accept-encoding'))) {
        data = gzipSync(data, { level: 3 });
        h.set('Content-Encoding', 'gzip');
      }
    }
    if (request.method === 'HEAD') return new Response(null, { status, headers: h });
    if (data.length > 4 * 1024 * 1024) {
      let offset = 0;
      const content = data;
      const stream = new ReadableStream({
        pull(controller) {
          if (offset >= content.length) { controller.close(); return; }
          controller.enqueue(content.subarray(offset, offset + 256 * 1024));
          offset += 256 * 1024;
        },
      });
      return new Response(stream, { status, headers: h });
    }
    return new Response(data, { status, headers: h });
  }

  const json = (request, status, value, headers = {}) =>
    response(request, status, JSON.stringify(value), {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers,
    });

  async function api(request, url, ed, pointer, ip) {
    const query = Object.fromEntries(url.searchParams.entries());
    const path = url.pathname;
    let body = null;
    if (request.method === 'POST' && path !== '/api/vote' && path !== '/api/votes') {
      try {
        const reader = request.body?.getReader();
        const chunks = [];
        let size = 0;
        if (reader) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > 16384) {
              await reader.cancel();
              return json(request, 413, { error: 'request_too_large' });
            }
            chunks.push(Buffer.from(value));
          }
        }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return json(request, 400, { error: 'invalid_json' });
      }
    }

    const paths = new Set(['manifest.json']);
    if (path === '/api/status') paths.add('data/status.json');
    if (path === '/api/history') paths.add('data/history.json');
    if (path === '/api/catalog') {
      if (query.live === '1' && !ed) {
        // The existing API decides whether an edition is available first.
      } else if (query.view === 'sources' && query.export !== '1') paths.add('data/sources.json');
      else if (query.view === 'worth-saving') paths.add('data/worth-saving.json');
      else if (query.model) paths.add(`data/models/${modelShardId(String(query.model), ed?.manifest.shardCount || 128)}.json`);
      else if (query.related) paths.add('data/related.json');
      else if (query.export === '1') paths.add(String(query.format || 'json').toLowerCase() === 'csv' ? 'exports/catalog.csv' : 'exports/catalog.json');
      else if (ed) paths.add(ed.manifest.searchIndexPath);
    }

    const files = new Map();
    if (ed) {
      await Promise.all([...paths].map(async p => {
        const data = await required(ed, p);
        if (data) files.set(`/edition/${p}`, data);
      }));
    }
    const editionStore = {
      getPointer: () => ed ? pointer : null,
      getCurrentEditionDir: () => ed ? '/edition' : null,
      files: {
        exists: p => files.has(p),
        read: p => {
          if (!files.has(p)) throw new Error('API file was not loaded');
          return files.get(p).toString('utf8');
        },
      },
    };
    const input = {
      method: request.method === 'HEAD' ? 'GET' : request.method,
      path, query, body, ip,
      userAgent: request.headers.get('user-agent') || '',
    };
    const now = clock();
    const run = store => createQueryApi({ editionStore, mutableStore: store, allowLive: false }).handleRequest(input, now);
    let result = null;

    if (path === '/api/vote' || path === '/api/votes') result = run(null);
    else if (mutable && !readOnly) {
      for (let attempt = 0; attempt < 6; attempt++) {
        let db = null;
        try {
          const previous = await mutable.get('mutable.sqlite.gz');
          db = LocalMutableStore.fromSerialized(previous ? gunzipSync(previous.bytes) : null, { mirrorId });
          const candidate = run(db);
          const bytes = gzipSync(db.serialize(), { level: 3 });
          if (await mutable.compareAndSet('mutable.sqlite.gz', bytes, previous)) {
            result = candidate;
            break;
          }
        } catch {
          break;
        } finally {
          db?.close();
        }
      }
    }
    if (!result) result = run(null);
    return response(request, result.status, result.body, {
      ...result.headers,
      'Cache-Control': 'no-store',
      ...(ed ? { 'X-Swarm-Edition': ed.id } : {}),
      ...(ed?.fallback ? { 'X-Swarm-Fallback': 'true' } : {}),
    });
  }

  return async function handle(request, { ip = 'unknown' } = {}) {
    const url = new URL(request.url);
    let path;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return response(request, 400, 'Invalid path', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    if (path.includes('\\') || /[\x00-\x1f\x7f]/.test(path) || path.split('/').some(p => p === '.' || p === '..')) {
      return response(request, 400, 'Invalid path', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const method = request.method;
    const isVote = path === '/api/vote' || path === '/api/votes';
    const isWrite = path === '/api/view' || path === '/api/visit';
    if (!isVote) {
      if (isWrite) {
        if (method !== 'POST') return response(request, 405, '', { Allow: 'POST' });
      } else if (method !== 'GET' && method !== 'HEAD') {
        return response(request, 405, '', { Allow: 'GET, HEAD' });
      }
    }
    if (isVote) return api(request, url, null, null, ip);

    let control = null;
    let ed = null;
    let pointer = null;

    const useFallback = (initial = false) => {
      ed = { ...fallback(), initial };
      pointer = {
        currentEditionId: ed.id, previousEditionId: null,
        completeness: ed.manifest.completeness || 'partial',
        lastAttempt: initial ? null : { atMs: clock(), ok: false, reason: 'Saved fallback edition is being served.' },
      };
    };

    try {
      if (mirror) control = (await mirror.read()).value;
      pointer = control?.pointer || null;
      if (pointer?.currentEditionId) {
        ed = await remoteEdition(control, pointer.currentEditionId);
        if (!ed) throw new Error('Current edition is missing');
      } else if (fallbackDir) useFallback(true);
    } catch {
      try { useFallback(); }
      catch { return json(request, 503, { error: 'no_edition_available' }); }
    }

    if (!ed) return json(request, 503, { error: 'no_edition_available' });

    if (path === '/refresh-status.json') {
      const failed = Boolean((ed.fallback && !ed.initial) || pointer?.lastAttempt?.ok === false);
      const at = pointer?.lastAttempt?.atMs;
      return json(request, 200, {
        editionId: ed.id, failed,
        at: failed && Number.isFinite(at) ? new Date(at).toISOString() : null,
      });
    }

    const buildStatic = async selected => {
      let rel = path.replace(/^\/+/, '');
      if (!rel) rel = 'index.html';
      else if (rel.endsWith('/')) rel += 'index.html';
      let target = selected;
      let content = null;

      if (!has(target, rel) && has(target, `${rel}/index.html`)) rel += '/index.html';
      if (has(target, rel)) content = await required(target, rel);

      // Pages left open across a publication may request earlier hashed assets.
      if (content === null && !selected.explicit && control &&
          (rel.startsWith('assets/') || /^data\/search-index\./.test(rel))) {
        const ids = [...new Set([control.pointer?.previousEditionId, ...(control.pointer?.history || []).slice(-3).reverse()].filter(Boolean))];
        for (const id of ids) {
          if (id === selected.id) continue;
          const old = await remoteEdition(control, id);
          if (old && has(old, rel)) {
            target = old;
            content = await required(old, rel);
            break;
          }
        }
      }
      if (content === null) return response(request, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });

      const ext = extname(rel).toLowerCase();
      let cache = 'public, max-age=0, must-revalidate';
      if (ext === '.html') {
        let html = content.toString('utf8');
        if (html.includes('data-edition-time=') && !html.includes('<body data-recovery="true"')) {
          html = html.replace('<body ', '<body data-refresh-status="true" ');
          if ((pointer?.lastAttempt?.ok === false || target.fallback) && !html.includes('data-sf-failed="built"')) {
            const atMs = pointer?.lastAttempt?.atMs;
            const at = !target.fallback && Number.isFinite(atMs) ? ` at ${new Date(atMs).toISOString()}` : '';
            const notice = `<div role="alert" data-sf-failed="runtime" class="sf-banner sf-banner-error">The latest refresh attempt${at} failed. The previous accepted catalogue remains available with its original dates.</div>`;
            if (target.fallback) {
              const fallbackText = target.initial
                ? 'A saved catalogue is shown with its original dates.'
                : 'The current catalogue could not be loaded. A saved recovery catalogue is shown with its original dates.';
              const fallbackNotice = `<div role="alert" data-sf-failed="runtime" class="sf-banner sf-banner-error">${fallbackText}</div>`;
              html = html.replace('<main id="main-content">', '<main id="main-content">' + fallbackNotice);
            } else {
              html = html.replace('<main id="main-content">', '<main id="main-content">' + notice);
            }
          }
        }
        content = Buffer.from(html);
        cache = 'no-store';
      } else if (rel.startsWith('assets/') || /^data\/search-index\./.test(rel) ||
                 (rel.startsWith('data/models/') && selected.explicit)) {
        cache = 'public, max-age=31536000, immutable';
      } else if (rel === 'sw.js') cache = 'no-store';

      const etag = `"${sha(content)}"`;
      const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': cache,
        ETag: etag,
        'X-Swarm-Edition': target.id,
        ...(target.fallback ? { 'X-Swarm-Fallback': 'true' } : {}),
      };
      if (request.headers.get('if-none-match') === etag) {
        return new Response(null, { status: 304, headers: { ...headers, 'X-Content-Type-Options': 'nosniff' } });
      }
      return response(request, 200, content, headers);
    };

    try {
      if (path === '/api/catalog' || path.startsWith('/api/')) {
        // Validate all required edition data before mutable state is changed.
        return await api(request, url, ed, pointer, ip);
      }
      const requested = url.searchParams.get('edition');
      if (requested && path.startsWith('/data/models/')) {
        let selected = null;
        if (requested === ed.id) selected = { ...ed, explicit: true };
        else if (!ed.fallback && control && own(control.editions, requested)) {
          const old = await remoteEdition(control, requested);
          if (old) selected = { ...old, explicit: true };
        }
        if (!selected) return json(request, 409, { error: 'edition_changed', message: 'The catalogue has changed. Reload the page to see the latest edition.' });
        return await buildStatic(selected);
      }
      return await buildStatic(ed);
    } catch {
      if (!ed.fallback && fallbackDir) {
        try {
          const requested = url.searchParams.get('edition');
          if (requested && path.startsWith('/data/models/')) {
            return json(request, 409, { error: 'edition_changed', message: 'The catalogue has changed. Reload the page to see the latest edition.' });
          }
          if (path.startsWith('/api/') && request.method === 'POST') {
            return json(request, 503, { error: 'catalogue_temporarily_unavailable' });
          }
          useFallback();
          if (path.startsWith('/api/')) return await api(request, url, ed, pointer, ip);
          return await buildStatic(ed);
        } catch {
          // Return a generic error without exposing internal storage details.
        }
      }
      return json(request, 503, { error: 'catalogue_temporarily_unavailable' });
    }
  };
}
