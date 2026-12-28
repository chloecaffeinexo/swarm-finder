import { getCache } from '@vercel/functions';
import { readPublishedFeeds } from '../lib/feed-snapshot.mjs';
import { readLocalPublishedFeeds } from '../lib/local-feeds.mjs';
import { allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';
import { clientIp } from '../lib/client-ip.mjs';
import { sendCached } from '../lib/hot-cache.mjs';

const VIEWS=new Set(['popular','at-risk','worth-saving']);
export const feedIsCurrent = (updated, now = Date.now()) =>
  Number.isFinite(updated) && updated <= now && now-updated < 26*3600000;
// Feeds are published by the refresh cycle and served from the cache. This
// endpoint never collects anything itself, so a feed reader can never be used
// to make the site fetch from a source.
export default async function handler(req,res) {
  if (!['GET','HEAD'].includes(req.method)) {
    res.statusCode=405;res.setHeader('Allow','GET, HEAD');return res.end();
  }
  const params=new URL(req.url,'http://localhost');
  const view=params.searchParams.get('view') || '';
  if (!VIEWS.has(view)) {res.statusCode=404;return res.end('Unknown feed.');}
  const json=params.searchParams.get('format')==='json';
  const gate=await allowRead(process.env.VERCEL ? getCache() : null,clientIp(req));
  res.setHeader('X-RateLimit-Limit',String(READ_LIMITS.hourly));
  if (!gate.ok) {
    res.setHeader('Retry-After',String(gate.retryAfter));
    res.setHeader('X-RateLimit-Remaining','0');
    res.statusCode=429;
    return res.end(req.method==='HEAD' ? undefined : 'Rate limit reached. Try again in '+gate.retryAfter+' seconds.');
  }
  res.setHeader('X-RateLimit-Remaining',String(gate.remaining));
  try {
    // Without the Vercel Runtime Cache, publish from the catalogue snapshot
    // this app already loaded instead of answering 503 on every request.
    const stored=process.env.VERCEL ? await readPublishedFeeds(getCache()) : await readLocalPublishedFeeds();
    const body=json ? stored?.json?.[view] : stored?.xml?.[view];
    if (!body || !feedIsCurrent(stored.updated)) {
      res.statusCode=503;res.setHeader('Cache-Control','no-store');
      return res.end('Feed unavailable or stale. Try again shortly.');
    }
    return sendCached(req, res, {
      body: json ? JSON.stringify(body) : body,
      contentType: json ? 'application/json; charset=utf-8' : 'application/atom+xml; charset=utf-8',
      cacheControl: 'public, max-age=0, s-maxage=900, stale-while-revalidate=300',
    });
  } catch {res.statusCode=503;res.setHeader('Cache-Control','no-store');res.end('Feed unavailable.');}
}
