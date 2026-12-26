// In-process memoisation and conditional HTTP cache helpers for read-only hot routes.
// Caches are keyed by WeakMap on snapshot object identity so a fresh snapshot
// invalidates automatically and older snapshots are garbage-collected.

import { createHash } from 'node:crypto';
import { sitemapXml } from './sitemap.mjs';

const BOOKKEEPING = new Set(['worthsaving', 'hfmeta', 'family', 'pings']);
const snapshotCache = new WeakMap();

export function computeEtag(body) {
  const hash = createHash('sha256').update(body).digest('base64url').slice(0, 24);
  return '"' + hash + '"';
}

function stripWeak(tag) {
  return tag.trim().replace(/^W\//i, '');
}

export function matchesIfNoneMatch(header, etag) {
  if (!header || !etag) return false;
  const raw = String(header).trim();
  if (raw === '*') return true;
  const target = stripWeak(etag);
  return raw.split(',').some((part) => stripWeak(part) === target);
}

export function sendCached(req, res, { body, contentType, cacheControl, etag = null, allowConditional = true }) {
  if (contentType) res.setHeader('Content-Type', contentType);
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);
  const tag = allowConditional ? (etag || computeEtag(body)) : null;
  if (tag) {
    res.setHeader('ETag', tag);
    const inm = req?.headers?.['if-none-match'] || req?.headers?.['If-None-Match'];
    if (matchesIfNoneMatch(inm, tag)) {
      res.statusCode = 304;
      return res.end();
    }
  }
  res.statusCode = 200;
  return res.end(req?.method === 'HEAD' ? undefined : body);
}

export function snapshotView(feeds) {
  if (!feeds || typeof feeds !== 'object') {
    return { rows: [], swarms: 0, models: 0, getSitemap: () => ({ xml: sitemapXml([]), etag: computeEtag(sitemapXml([])) }) };
  }
  const cached = snapshotCache.get(feeds);
  if (cached) return cached;

  const rows = Object.entries(feeds)
    .filter(([site]) => !BOOKKEEPING.has(site))
    .flatMap(([, feed]) => Array.isArray(feed?.rows) ? feed.rows : []);
  const swarms = new Set(rows.map(r => r.infohash).filter(Boolean)).size;
  const models = new Set(rows.map(r => r.repo?.toLowerCase()).filter(Boolean)).size;

  let sitemapMemo = null;
  const entry = {
    rows,
    swarms,
    models,
    getSitemap() {
      if (!sitemapMemo) {
        const xml = sitemapXml(rows.map(r => r.repo));
        sitemapMemo = { xml, etag: computeEtag(xml) };
      }
      return sitemapMemo;
    },
  };
  snapshotCache.set(feeds, entry);
  return entry;
}
