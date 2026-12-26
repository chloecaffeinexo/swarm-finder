// Vercel serverless function: /sitemap-models.xml.
// Every model page plus the three feeds, generated from the same snapshot the
// catalogue reads. The seven static site routes keep their place in the static
// public/sitemap.xml, and robots.txt points at both. When the snapshot is
// unavailable this answers 503 rather than a partial map: a missing sitemap
// for one request is better than telling crawlers the models are gone.
import { snapshot } from '../lib/store.mjs';
import { snapshotView, sendCached } from '../lib/hot-cache.mjs';

export default async function handler(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.statusCode = 405;
    res.setHeader('Allow', 'GET, HEAD');
    return res.end();
  }
  try {
    const { feeds } = await snapshot();
    const { xml, etag } = snapshotView(feeds).getSitemap();
    return sendCached(req, res, {
      body: xml,
      etag,
      contentType: 'application/xml; charset=utf-8',
      cacheControl: 'public, max-age=0, s-maxage=3600, stale-while-revalidate=600',
    });
  } catch {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end('Sitemap unavailable. Try again shortly.');
  }
}
