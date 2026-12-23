import { getCache } from '@vercel/functions';
import { visitStats, visitStore } from '../lib/visits.mjs';
import { allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';
import { clientIp } from '../lib/client-ip.mjs';

// GET /api/visits?days=N: the public aggregate visit counts. Daily, weekly and
// monthly figures are this endpoint with days=1, 7 and 30. Aggregates only:
// no addresses, no user agents, no per-person rows ever leave this endpoint.
export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    res.statusCode = 405;
    return res.end(JSON.stringify({ error: 'Only GET and HEAD are supported.' }));
  }
  const opts = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
  const gate = await allowRead(process.env.VERCEL ? getCache() : null, clientIp(req));
  res.setHeader('X-RateLimit-Limit', String(READ_LIMITS.hourly));
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfter));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.statusCode = 429;
    return res.end(JSON.stringify({ error: 'Rate limit reached. Try again in ' + gate.retryAfter + ' seconds.' }));
  }
  res.setHeader('X-RateLimit-Remaining', String(gate.remaining));
  const store = visitStore(process.env.VERCEL ? getCache() : null);
  const stats = await visitStats(store, Date.now(), opts.days);
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300');
  return res.end(JSON.stringify(stats));
}
