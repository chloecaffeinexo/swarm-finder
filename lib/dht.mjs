// DHT peer estimates, produced off-site by the daily GitHub Action
// (.github/workflows/dht-estimate.yml) and published to the 'dht' data branch.
// The refresh cycle ingests dht-latest.json into its own cache entry; the
// catalogue reads it back and attaches one estimate per pack. An estimate is a
// point-in-time count of distinct peers that answered holding the swarm in the
// DHT: a labelled signal beside the tracker counts, never a replacement for
// them, and never summed with them.
import { gzipSync, gunzipSync } from 'node:zlib';

const KEY = 'swarm-dht-v1';
const URL = 'https://raw.githubusercontent.com/chloecaffeinexo/swarm-finder/dht/dht-latest.json';
const FETCH_TIMEOUT_MS = 15000;
const INGEST_GAP_MS = 3600000;
// An estimate stops being shown two days after it was measured, so a stopped
// estimator fades the numbers out instead of freezing them.
const STALE_MS = 48 * 3600000;

const encode = value => gzipSync(JSON.stringify(value), { level: 3 }).toString('base64');
const decode = value => JSON.parse(gunzipSync(Buffer.from(value, 'base64'), { maxOutputLength: 16000000 }));

// Validates the published file. A malformed or truncated publication is
// rejected whole: no estimate is better than a wrong one.
export function parseDht(body) {
  if (!body || typeof body !== 'object' || typeof body.generatedAt !== 'number'
    || !body.hashes || typeof body.hashes !== 'object') return null;
  const hashes = {};
  for (const [hash, entry] of Object.entries(body.hashes)) {
    if (!/^[0-9a-f]{40}$/.test(hash)) return null;
    if (!entry || typeof entry !== 'object' || !Number.isInteger(entry.peers) || entry.peers < 0
      || typeof entry.at !== 'number') return null;
    hashes[hash] = { peers: entry.peers, at: entry.at };
  }
  return Object.keys(hashes).length ? { generatedAt: body.generatedAt, hashes } : null;
}

export async function readDht(cache) {
  if (!cache) return null;
  try {
    const raw = await cache.get(KEY);
    const value = raw && decode(raw);
    return value?.hashes ? value : null;
  } catch { return null; }
}

// Called by the refresh cycle, wrapped so a failure can never stop the
// catalogue publishing (the same rule as history and feeds). The publication
// is fetched at most hourly; between fetches the cached copy is served.
export async function ingestDht(cache, fetcher, now = Date.now()) {
  if (!cache) return null;
  const stored = await readDht(cache).catch(() => null);
  if (stored && now - (stored.writtenAt || 0) < INGEST_GAP_MS) return stored;
  let body;
  try {
    const res = await (fetcher || fetch)(URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return stored;
    body = await res.json();
  } catch { return stored; }
  const state = parseDht(body);
  if (!state) return stored;
  const value = { ...state, writtenAt: now };
  try { await cache.set(KEY, encode(value), { ttl: 8 * 86400 }); } catch { return stored; }
  return value;
}

// The estimate for one pack, or null. Expired estimates read as absent.
export function estimate(state, hash, now = Date.now()) {
  const entry = state?.hashes?.[String(hash || '').toLowerCase()];
  if (!entry || now - entry.at > STALE_MS) return null;
  return { peers: entry.peers, at: entry.at };
}
