import { getCache } from '@vercel/functions';
import { snapshot } from '../lib/store.mjs';
import { recordView, viewStore } from '../lib/viewcounts.mjs';

const MAX_BODY = 512;

function read(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(Error('too large')); req.destroy(); return; }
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
  let body;
  try {
    body = JSON.parse(await read(req));
  } catch {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: 'Invalid request body.' }));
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
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    || String(req.socket?.remoteAddress || 'local');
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
