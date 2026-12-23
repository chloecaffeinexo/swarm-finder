import { getCache } from '@vercel/functions';
import { snapshot, lastFetch } from '../lib/store.mjs';
import { sourceSummaries } from '../lib/catalog.mjs';
import { readDht, dhtSummary } from '../lib/dht.mjs';
import { allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';
import { clientIp } from '../lib/client-ip.mjs';

const FRESH_MS = 2 * 3600000; // past two hours the catalogue is stale, not live
const OFFLINE = {
  dump: 'https://data.qcai.uk/latest-magnet.txt',
  snapshot: 'https://github.com/chloecaffeinexo/swarm-finder/releases/download/openface-snapshot/swarm-catalog.json.gz',
  source: 'https://github.com/chloecaffeinexo/swarm-finder',
};

// GET /api/status: the machine-readable answer to "is this thing alive, and is
// what it is serving fresh?" for monitors, mirrors and the CLI health command.
// It reads only what the refresh cycle already published: one status call never
// triggers a crawl. live means the catalogue refreshed recently and is not
// degraded; anything else is named in words so a caller can tell "cached" from
// "down" for itself.
export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    res.statusCode = 405;
    return res.end(JSON.stringify({ error: 'Only GET and HEAD are supported.' }));
  }
  const gate = await allowRead(process.env.VERCEL ? getCache() : null, clientIp(req));
  res.setHeader('X-RateLimit-Limit', String(READ_LIMITS.hourly));
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfter));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.statusCode = 429;
    return res.end(JSON.stringify({ error: 'Rate limit reached. Try again in ' + gate.retryAfter + ' seconds.' }));
  }
  res.setHeader('X-RateLimit-Remaining', String(gate.remaining));
  try {
    const { feeds, mirror, degraded } = await snapshot();
    const now = Date.now();
    const fetchedAt = lastFetch(feeds);
    const ageMs = now - fetchedAt;
    const sources = sourceSummaries(feeds, now);
    const rows = Object.entries(feeds).filter(([site]) => !['worthsaving', 'hfmeta', 'family', 'pings'].includes(site))
      .flatMap(([, f]) => f.rows || []);
    const swarms = new Set(rows.map(r => r.infohash).filter(Boolean)).size;
    const models = new Set(rows.map(r => r.repo?.toLowerCase()).filter(Boolean)).size;
    const dht = await readDht(process.env.VERCEL ? getCache() : null).catch(() => null);
    const healthy = sources.filter(s => s.state === 'healthy').length;
    res.setHeader('Cache-Control', degraded ? 'no-store' : 'public, max-age=0, s-maxage=60');
    return res.end(JSON.stringify({
      live: !degraded && fetchedAt > 0 && ageMs <= FRESH_MS,
      // The states a monitor actually needs to tell apart, in words.
      serving: degraded ? 'cached catalogue (refresh unavailable)'
        : fetchedAt > 0 && ageMs <= FRESH_MS ? 'live catalogue'
        : fetchedAt > 0 ? 'stale catalogue' : 'no catalogue',
      catalogue: {
        lastFetch: fetchedAt ? new Date(fetchedAt).toISOString() : null,
        ageMinutes: fetchedAt ? Math.round(ageMs / 60000) : null,
        degraded: !!degraded,
        mirror: !!mirror,
        models,
        swarms,
      },
      sources: {
        healthy,
        total: sources.length,
        detail: sources.map(s => ({ site: s.site, state: s.state, listings: s.count ?? null })),
      },
      dht: dhtSummary(dht, swarms),
      offline: OFFLINE,
    }));
  } catch (error) {
    // The failure itself carries the way out: the dump and the release
    // snapshot do not depend on this site.
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 503;
    return res.end(JSON.stringify({
      live: false, serving: 'no catalogue',
      error: 'The catalogue is unavailable.', offline: OFFLINE,
    }));
  }
}
