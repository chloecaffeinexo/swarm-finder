#!/usr/bin/env node
// Provider-independent local Linux HTTP server for Swarm Finder.
// Serves immutable static edition files + dynamic query API + SQLite mutable store.
// Zero external dependencies; works 100% offline.

import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { LocalEditionStore } from '../lib/storage/local-edition-store.mjs';
import { LocalMutableStore } from '../lib/storage/local-mutable-store.mjs';
import { createQueryApi } from '../lib/query-api.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.gz': 'application/gzip',
  '.txt': 'text/plain; charset=utf-8',
};

export function createLocalServer({ storeRoot, dbPath = null, host = '127.0.0.1', port = 0, mirrorId = 'local' } = {}) {
  const editionStore = new LocalEditionStore(resolve(storeRoot));
  const mutableStore = dbPath ? new LocalMutableStore(resolve(dbPath), { mirrorId }) : null;
  const api = createQueryApi({ editionStore, mutableStore, allowLive: false });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (pathname === '/refresh-status.json') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        return res.end();
      }
      const ptr = editionStore.getPointer();
      if (!ptr) {
        res.writeHead(503, { 'Cache-Control': 'no-store' });
        return res.end();
      }
      // Do not expose internal failure reasons or report paths to visitors.
      const failed = ptr.lastAttempt?.ok === false;
      const atMs = ptr.lastAttempt?.atMs;
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({
        editionId: ptr.currentEditionId || null,
        failed,
        at: failed && Number.isFinite(atMs) ? new Date(atMs).toISOString() : null,
      }));
    }

    if (pathname.startsWith('/api/')) {
      let body = null;
      if (req.method === 'POST') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
      }
      const query = Object.fromEntries(url.searchParams.entries());
      const result = api.handleRequest({
        method: req.method,
        path: pathname,
        query,
        body,
        ip: req.socket?.remoteAddress || '127.0.0.1',
        userAgent: req.headers['user-agent'] || '',
      });
      res.writeHead(result.status, result.headers);
      return res.end(result.body);
    }

    // Static edition file serving
    const editionDir = editionStore.getCurrentEditionDir();
    if (!editionDir) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('No published edition available.');
    }

    const safeRel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^\/+/, '');
    let candidate = join(editionDir, safeRel);
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      candidate = join(candidate, 'index.html');
    } else if (!existsSync(candidate) && existsSync(join(editionDir, safeRel, 'index.html'))) {
      candidate = join(editionDir, safeRel, 'index.html');
    }

    if (!candidate.startsWith(editionDir) || !existsSync(candidate) || statSync(candidate).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }

    const ext = extname(candidate).toLowerCase();
    let content = readFileSync(candidate);
    let runtimeStatus = false;
    if (ext === '.html') {
      const html = content.toString('utf8');
      if (html.includes('data-edition-time=') && !html.includes('<body data-recovery="true"')) {
        runtimeStatus = true;
        let updated = html.replace('<body ', '<body data-refresh-status="true" ');
        const ptr = editionStore.getPointer();
        if (ptr?.lastAttempt?.ok === false && !updated.includes('data-sf-failed="built"')) {
          const atMs = ptr.lastAttempt.atMs;
          const at = Number.isFinite(atMs) ? ` at ${new Date(atMs).toISOString()}` : '';
          const notice = `<div role="alert" data-sf-failed="runtime" class="sf-banner sf-banner-error">The latest refresh attempt${at} failed. The previous accepted catalogue remains available with its original dates.</div>`;
          updated = updated.replace('<main id="main-content">', '<main id="main-content">' + notice);
        }
        content = Buffer.from(updated, 'utf8');
      }
    }
    const immutable = safeRel.startsWith('assets/') || safeRel.includes('search-index.') || safeRel.startsWith('data/models/');
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : runtimeStatus ? 'no-store' : 'public, max-age=60',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end(content);
  });

  return {
    server,
    editionStore,
    mutableStore,
    start() {
      return new Promise((resolveStart) => {
        server.listen(port, host, () => {
          const addr = server.address();
          resolveStart({ host, port: addr.port });
        });
      });
    },
    close() {
      return new Promise((resolveClose) => {
        server.close(() => {
          mutableStore?.close?.();
          resolveClose();
        });
      });
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const storeIdx = process.argv.indexOf('--store');
  const dbIdx = process.argv.indexOf('--db');
  const portIdx = process.argv.indexOf('--port');
  const storeRoot = storeIdx > -1 ? process.argv[storeIdx + 1] : './local-store';
  const dbPath = dbIdx > -1 ? process.argv[dbIdx + 1] : './local-state/mutable.sqlite';
  const port = portIdx > -1 ? Number(process.argv[portIdx + 1]) : 8808;
  const app = createLocalServer({ storeRoot, dbPath, port });
  app.start().then(({ host, port: bound }) => {
    console.log(`Swarm Finder local server listening on http://${host}:${bound}`);
  });
}
