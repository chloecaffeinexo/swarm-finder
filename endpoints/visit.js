import { getCache } from '@vercel/functions';
import { recordVisit, visitStore } from '../lib/visits.mjs';
import { clientIp } from '../lib/client-ip.mjs';
import { sameOrigin } from '../lib/origin.mjs';

// POST /api/visit: the cookieless visit ping. No body is read or wanted: the
// visitor's address and user agent arrive with the request itself, and nothing
// client-supplied can influence the metrics. A 429 or a 5xx is fine to ignore:
// the client sends this as a beacon and never blocks on the answer.
export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.statusCode = 405;
    return res.end(JSON.stringify({ error: 'Only POST is supported.' }));
  }
  // Cross-origin pings are refused before anything is counted (audit fix 3
  // applies here as it does to views and votes).
  if (!sameOrigin(req)) {
    res.statusCode = 403;
    return res.end(JSON.stringify({ error: 'cross-origin request refused' }));
  }
  const store = visitStore(process.env.VERCEL ? getCache() : null);
  try {
    const result = await recordVisit({ ip: clientIp(req), userAgent: req.headers['user-agent'] }, store);
    res.setHeader('Cache-Control', 'no-store');
    return res.end(JSON.stringify(result));
  } catch (error) {
    if (error && typeof error === 'object' && Number.isInteger(error.status)) {
      res.statusCode = error.status;
      if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      return res.end(JSON.stringify({ error: error.code }));
    }
    res.statusCode = 503;
    return res.end(JSON.stringify({ error: 'Visit counting temporarily unavailable.' }));
  }
}
