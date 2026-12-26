// Local dev server. Serves the static page and the same /api handler Vercel runs,
// so what is tested here is what gets deployed.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import zlib from 'node:zlib';
import catalog from '../endpoints/catalog.js';
import vote from '../endpoints/vote.js';
import view from '../endpoints/view.js';
import dump from '../endpoints/dump.js';
import history from '../endpoints/history.js';
import feed from '../endpoints/feed.js';
import sitemap from '../endpoints/sitemap.js';
import {views, viewHtml} from '../lib/views.mjs';
import {noticeScript} from './site-notice.mjs';
import {bundledListing} from './bundle-listing.mjs';
import page from '../endpoints/page.js';
import visit from '../endpoints/visit.js';
import visits from '../endpoints/visits.js';
import status from '../endpoints/status.js';

const here = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml' };

// Production compresses every text response, and the timings depend on it: the
// browse catalogue is ~0.5 MB raw and ~10x smaller gzipped, which is the
// difference between the page painting its results before or after the first
// paint. Serving the same bytes uncompressed made the local server slower than
// production and its layout-shift readings wrong (measured 23 December 2026),
// so gzip text responses here too, exactly like the deployed edge.
function gzipText(req, res) {
  if (!/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) return;
  const rawEnd = res.end.bind(res);
  res.end = (body, ...rest) => {
    // The content type is only known once the handler sets it, so the check
    // happens here rather than when the wrapper is installed.
    const type = String(res.getHeader('content-type') || '');
    if (body == null || res.getHeader('content-encoding') ||
        !/^(text\/|application\/(json|ld\+json|atom+xml|xml|javascript))/.test(type))
      return rawEnd(body, ...rest);
    const buf = typeof body === 'string' ? Buffer.from(body) : Buffer.isBuffer(body) ? body : null;
    if (!buf || !buf.length) return rawEnd(body, ...rest);
    const gz = zlib.gzipSync(buf, { level: 6 });
    if (gz.length >= buf.length) return rawEnd(body, ...rest);
    res.setHeader('content-encoding', 'gzip');
    res.removeHeader('content-length');
    return rawEnd(gz, ...rest);
  };
}

const server = http.createServer(async (req, res) => {
  gzipText(req, res);
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === '/api/catalog') return catalog(req,res);
  if (url.pathname === '/api/vote') return vote(req,res);
  if (url.pathname === '/api/view') return view(req,res);
  if (url.pathname === '/api/dump') return dump(req,res);
  if (url.pathname === '/api/history') return history(req,res);
  // /recent.json is build output in production; locally it is generated from
  // the changelog on the fly so the Sources page is testable without a build.
  if (url.pathname === '/recent.json') {
    const changelog = await readFile(path.join(here, 'CHANGELOG.md'), 'utf8');
    const entries = changelog.split(/^## /m).slice(1, 6).map(block => {
      const [title, ...rest] = block.split('\n');
      return { title: title.trim(), text: rest.join('\n').trim().split(/\n\n/)[0].slice(0, 320) };
    });
    res.setHeader('content-type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ generatedAt: new Date().toISOString(), entries }));
  }
  if (url.pathname === '/api/visit') return visit(req,res);
  if (url.pathname === '/api/visits') return visits(req,res);
  if (url.pathname === '/api/status') return status(req,res);
  if (url.pathname === '/privacy' || url.pathname === '/privacy/') {
    const body = await readFile(path.join(here, 'public', 'privacy.html'));
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end(body);
  }
  const feedMatch = url.pathname.match(/^\/feeds\/(popular|at-risk|worth-saving)\.(atom|json)$/);
  if (feedMatch) {
    url.searchParams.set('view', feedMatch[1]);
    if (feedMatch[2] === 'json') url.searchParams.set('format', 'json');
    req.url = '/api/feed' + url.search;
    return feed(req,res);
  }
  if (url.pathname === '/api/feed') return feed(req,res);
  if (url.pathname === '/sitemap-models.xml') return sitemap(req,res);
  if (url.pathname === '/docs' || url.pathname === '/docs/') {
    const body = await readFile(path.join(here, 'public', 'docs.html'));
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end(body);
  }
  if (url.pathname === '/api/search') {
    // The route was deleted in the 22 December 2026 audit (nothing in the app
    // or the CLI used it); answer as the deployed site now does.
    res.statusCode = 404;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'Not found.' }));
  }
  const model = url.pathname.match(/^\/model\/(.+)$/);
  if (model) {
    // Route through the deployed /api/page handler, so the local server
    // exercises the same rate-limit gate, headers, head injection and
    // structured data production serves. The handler reads ?name=, so rewrite
    // the URL; it has no Runtime Cache locally, so the snapshot falls back to
    // SWARM_SNAPSHOT or the mirror and DHT estimates are skipped.
    // The path keeps %2F encoded (a URL pathname never decodes it), so decode
    // first: production's rewrite hands the handler the decoded name, and
    // double-encoding here left local model pages without data.
    req.url = '/?name=' + encodeURIComponent(decodeURIComponent(model[1]));
    return page(req,res);
  }
  const viewKey = url.pathname.replace(/\/+$/, '').slice(1);
  if (views[viewKey]) {
    const body = viewHtml(await readFile(path.join(here, 'public', 'index.html'), 'utf8'), viewKey);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end(body);
  }
  const rel = ['/', '/popular', '/at-risk'].includes(url.pathname) ? '/index.html' : url.pathname;
  // The page script is served from the same emit the build writes, so the
  // local server exercises the self-contained copy rather than the source
  // module (the module import breaks archived replay; see bundle-listing.mjs).
  if (rel === '/site-notice.js') {
    res.setHeader('content-type', 'text/javascript; charset=utf-8');
    return res.end(noticeScript());
  }
  if (rel === '/listing.js') {
    res.setHeader('content-type', 'text/javascript; charset=utf-8');
    return res.end(bundledListing());
  }
  // Static assets live in public/, which is also the directory Vercel serves.
  const file = path.join(here, 'public', path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  // The guard is anchored at public/, not the repo root: a future refactor of
  // the line above must not be able to widen what this server will read
  // (fix 11, 21 December 2026).
  if (!file.startsWith(path.join(here, 'public'))) { res.statusCode = 403; res.end('forbidden'); return; }
  try {
    const body = await readFile(file);
    res.statusCode = 200;
    res.setHeader('content-type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.end(body);
  } catch {
    res.statusCode = 404;
    res.setHeader('content-type', 'text/plain');
    res.end('not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Swarm Finder running at http://127.0.0.1:${PORT}`);
});
