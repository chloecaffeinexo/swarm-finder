// Vercel serverless function: /api/search?q=<name>
// Also used as-is by the local dev server, so local and deployed behaviour match.
import { search } from '../lib/sources.mjs';

const MAX_QUERY = 200;      // a model name is short; anything longer is abuse or a mistake
const METHODS = new Set(['GET', 'HEAD']);

export default async function handler(req, res) {
  if (!METHODS.has(req.method || '')) {
    res.statusCode = 405;
    res.setHeader('allow', 'GET, HEAD');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'method not allowed' }));
    return;
  }
  const q = new URL(req.url, 'http://localhost').searchParams.get('q') || '';
  if (!q.trim()) {
    res.statusCode = 400;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'q is required' }));
    return;
  }
  if (q.length > MAX_QUERY) {
    res.statusCode = 400;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: `q is too long; keep it under ${MAX_QUERY} characters` }));
    return;
  }
  try {
    const data = await search(q);
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=600');
    res.end(JSON.stringify(data));
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    // The message is upstream fetch or parse text, never a credential; cap it so a
    // garbage upstream response cannot be echoed wholesale.
    const message = String(err && err.message ? err.message : err).slice(0, 200);
    res.end(JSON.stringify({ error: message }));
  }
}
