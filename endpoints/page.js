// Vercel serverless function: /model/<repo> pages.
// Serves the app shell with the model's own head, so a shared model link
// previews the model it opens without running JavaScript: the title,
// description, canonical and social card all name the model, and the image is
// the shared generic model card (one card for thousands of models).
// When the snapshot holds the model, the page also embeds its structured data
// as JSON-LD (packs, magnets, seed counts) so crawlers and agents read the
// model without JavaScript. A missing snapshot or model degrades to the plain
// shell; the page never fails because of the extra step.
// It is also the one page route a crawler's read is counted from, because this
// is where the model pages it reads are served and crawlers never run the
// script that counts a human visit (lib/visits.mjs recordPageView).
// Also used as-is by the local dev server, so local and deployed behaviour match.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCache } from '@vercel/functions';
import { modelHtml } from '../lib/views.mjs';
import { modelSnapshotItem } from '../lib/model-data.mjs';
import { allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';
import { clientIp } from '../lib/client-ip.mjs';
import { recordPageView, visitStore } from '../lib/visits.mjs';

const METHODS = new Set(['GET', 'HEAD']);

// The shell is bundled next to this function by tools/build.mjs as page.html.
// Under the local dev server the bundle is absent, so fall back to the source
// page in public/, which is the same file the build copies.
function shell() {
  try {
    return readFileSync(join(process.cwd(), 'page.html'), 'utf8');
  } catch {}
  try {
    return readFileSync(join(process.cwd(), 'public', 'index.html'), 'utf8');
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
  // The read limiter (audit fix 4): an uncached miss runs a full pass over the
  // snapshot, so this endpoint carries the same per-IP budget as the other
  // public reads. Locally there is no Runtime Cache, so it fails open.
  const gate = await allowRead(process.env.VERCEL ? getCache() : null, clientIp(req));
  res.setHeader('X-RateLimit-Limit', String(READ_LIMITS.hourly));
  if (!gate.ok) {
    res.statusCode = 429;
    res.setHeader('Retry-After', String(gate.retryAfter));
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end('Rate limit reached.');
    return;
  }
  res.setHeader('X-RateLimit-Remaining', String(gate.remaining ?? READ_LIMITS.hourly));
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
  // Count the read here, not in the page script: crawlers do not run scripts, so
  // a request is the only place their read is visible at all (lib/visits.mjs
  // counts only the crawler classes here, so a human view is not double counted).
  // A GET is a page view; a HEAD is a probe. Never fatal to the page.
  if (req.method === 'GET') {
    try {
      await recordPageView({ ip: clientIp(req), userAgent: req.headers['user-agent'] },
        visitStore(process.env.VERCEL ? getCache() : null));
    } catch {}
  }
  res.statusCode = 200;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=600');
  res.end(modelHtml(html, trimmed, data));
}

export default handler;
