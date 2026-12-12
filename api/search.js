// Vercel serverless function: /api/search?q=<name>
// Also used as-is by the local dev server, so local and deployed behaviour match.
import { search } from '../lib/sources.mjs';

export default async function handler(req, res) {
  const q = new URL(req.url, 'http://localhost').searchParams.get('q') || '';
  if (!q.trim()) {
    res.statusCode = 400;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'q is required' }));
    return;
  }
  try {
    const data = await search(q);
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'public, max-age=0, s-maxage=300');
    res.end(JSON.stringify(data));
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: String(err && err.message ? err.message : err) }));
  }
}
