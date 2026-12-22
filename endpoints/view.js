import { getCache } from '@vercel/functions';
import { snapshot } from '../lib/store.mjs';
import { recordView, viewStore } from '../lib/viewcounts.mjs';
import { clientIp } from '../lib/client-ip.mjs';
import { sameOrigin } from '../lib/origin.mjs';

const MAX_BODY = 512;

function read(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        // Stop reading but do not destroy: the handler still has to write a
        // response, and destroying first turned this into a 500 (fix 4,
        // 21 December 2026).
        req.removeAllListeners('data');
        const err = Error('too large');
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// A model's details being expanded is a view of that model. POST { repo, client }.
export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.statusCode = 405;
    return res.end(JSON.stringify({ error: 'Only POST is supported.' }));
  }
  const store = viewStore(process.env.VERCEL ? getCache() : null);

  // Cross-origin counter posts are refused before the body is read (audit fix 3).
  if (!sameOrigin(req)) {
    res.statusCode = 403;
    return res.end(JSON.stringify({ error: 'cross-origin request refused' }));
  }

  let body;
  try {
    body = JSON.parse(await read(req));
  } catch (error) {
    res.statusCode = error && error.status === 413 ? 413 : 400;
    return res.end(JSON.stringify({
      error: res.statusCode === 413
        ? `Body is too large; keep it under ${MAX_BODY} bytes.`
        : 'Invalid request body.',
    }));
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: 'Invalid request body.' }));
  }
  let known;
  try {
    const { feeds } = await snapshot();
    known = new Set(Object.values(feeds).flatMap(f => f.rows.map(r => r.repo)).filter(Boolean));
  } catch {
    known = null;
  }
  const ip = clientIp(req);
  try {
    const result = await recordView({
      repo: body.repo, client: body.client, ip, known,
    }, store);
    res.setHeader('Cache-Control', 'no-store');
    return res.end(JSON.stringify(result));
  } catch (error) {
    if (error && typeof error === 'object' && Number.isInteger(error.status)) {
      res.statusCode = error.status;
      if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      return res.end(JSON.stringify({
        error: error.code,
        ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}),
      }));
    }
    res.statusCode = 503;
    return res.end(JSON.stringify({ error: 'View tracking temporarily unavailable.' }));
  }
}
