import { getCache } from '@vercel/functions';
import { snapshot } from '../lib/store.mjs';
import { castVote, tally, voteStore } from '../lib/votes.mjs';
import { clientIp } from '../lib/client-ip.mjs';
import { sameOrigin } from '../lib/origin.mjs';
import { allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';

const MAX_BODY = 1024;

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

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    res.statusCode = 405;
    return res.end(JSON.stringify({ error: 'Only GET and POST are supported.' }));
  }
  const store = voteStore(process.env.VERCEL ? getCache() : null);

  if (req.method === 'GET') {
    // The GET branch reads the whole tally, so it carries the same read
    // budget as the other public reads (audit fix 4). Locally no cache: open.
    const gate = await allowRead(process.env.VERCEL ? getCache() : null, clientIp(req));
    res.setHeader('X-RateLimit-Limit', String(READ_LIMITS.hourly));
    if (!gate.ok) {
      res.statusCode = 429;
      res.setHeader('Retry-After', String(gate.retryAfter));
      return res.end(JSON.stringify({ error: 'too many requests', retryAfter: gate.retryAfter }));
    }
    res.setHeader('X-RateLimit-Remaining', String(gate.remaining ?? READ_LIMITS.hourly));
    const params = new URL(req.url, 'http://localhost').searchParams;
    const repos = [...new Set((params.get('repos') || '').split(',').map(r => r.trim()).filter(Boolean))].slice(0, 100);
    const all = await tally(store).catch(() => ({}));
    const votes = Object.fromEntries(repos.flatMap(repo => all[repo] ? [[repo, all[repo]]] : []));
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=30');
    return res.end(JSON.stringify({ votes }));
  }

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
  // The spam checks need the model to be a real catalogue entry, so a vote never
  // writes for a repo that does not exist.
  let known;
  try {
    const { feeds } = await snapshot();
    known = new Set(Object.values(feeds).flatMap(f => f.rows.map(r => r.repo)).filter(Boolean));
  } catch {
    known = null;
  }
  const ip = clientIp(req);
  try {
    const result = await castVote({
      repo: body.repo, vote: body.vote, client: body.client, ip, known,
    }, store);
    res.setHeader('Cache-Control', 'no-store');
    return res.end(JSON.stringify(result));
  } catch (error) {
    if (error && typeof error === 'object' && Number.isInteger(error.status)) {
      res.statusCode = error.status;
      if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      return res.end(JSON.stringify({
        error: error.code, ...(error.rated ? { rated: error.rated } : {}),
        ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}),
      }));
    }
    res.statusCode = 503;
    return res.end(JSON.stringify({ error: 'Feedback temporarily unavailable.' }));
  }
}
