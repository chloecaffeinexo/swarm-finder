// Vercel serverless function: /model/<repo> pages.
// Serves the app shell with the model's own head, so a shared model link
// previews the model it opens without running JavaScript: the title,
// description, canonical and social card all name the model, and the image is
// the shared generic model card (one card for thousands of models).
// When the snapshot holds the model, the page also embeds its structured data
// as JSON-LD (packs, magnets, seed counts) so crawlers and agents read the
// model without JavaScript. A missing snapshot or model degrades to the plain
// shell; the page never fails because of the extra step.
// Also used as-is by the local dev server, so local and deployed behaviour match.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCache } from '@vercel/functions';
import { modelHtml } from '../lib/views.mjs';
import { modelSnapshotItem } from '../lib/model-data.mjs';

const METHODS = new Set(['GET', 'HEAD']);

// The shell is bundled next to this function by tools/build.mjs as page.html.
function shell() {
  try {
    return readFileSync(join(process.cwd(), 'page.html'), 'utf8');
  } catch {
    return null;
  }
}

export async function handler(req, res) {
  if (!METHODS.has(req.method || '')) {
    res.statusCode = 405;
    res.setHeader('allow', 'GET, HEAD');
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end('method not allowed');
    return;
  }
  const name = new URL(req.url, 'http://localhost').searchParams.get('name') || '';
  const trimmed = name.trim();
  // A bare or oversized name is not a model page: land on the home page
  // rather than serving a broken card.
  if (!trimmed || trimmed.length > 200) {
    res.statusCode = 302;
    res.setHeader('location', '/');
    res.end();
    return;
  }
  const html = shell();
  if (!html) {
    res.statusCode = 500;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end('page shell unavailable');
    return;
  }
  // Outside Vercel (local dev, tests) there is no Runtime Cache; the snapshot
  // falls back to SWARM_SNAPSHOT or the mirror, and DHT estimates are skipped.
  const data = await modelSnapshotItem(trimmed, process.env.VERCEL ? getCache() : null);
  res.statusCode = 200;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=600');
  res.end(modelHtml(html, trimmed, data));
}

export default handler;
