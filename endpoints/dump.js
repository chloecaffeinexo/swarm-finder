import { createPublicKey, verify } from 'node:crypto';
import { getCache } from '@vercel/functions';
import { allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';
import { clientIp } from '../lib/client-ip.mjs';

import { loadMirrorSummary } from '../lib/mirrors.mjs';

const ORIGIN = 'https://data.qcai.uk';
const MIRRORS_URL = 'https://swarm.qcai.uk/mirrors.json';
const FALLBACK = 'Daily dump is unavailable right now. The magnet also lives at ' + ORIGIN + '/latest-magnet.txt\nVerified mirrors: ' + MIRRORS_URL;
const MANIFEST_LIMIT = 16 * 1024;

async function readManifest(response) {
  if (!response.ok || !response.body) throw Error('Bad upstream response');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MANIFEST_LIMIT) throw Error('Manifest too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(Buffer.concat(chunks, size));
}

function verifiedDump(envelope, publicKey) {
  const key = createPublicKey(publicKey);
  const payload = Buffer.from(envelope.payload, 'base64');
  const signature = Buffer.from(envelope.signature, 'base64');
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, payload, key, signature)) {
    throw Error('Bad manifest signature');
  }

  const { version, date, infohash, torrent, magnetText } = JSON.parse(payload);
  const day = Date.parse(date);
  const today = Date.parse(new Date().toISOString().slice(0, 10));
  if (version !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date ||
      day > today || today - day >= 14 * 86_400_000) {
    throw Error('Invalid dump date');
  }

  const name = 'swarmfinder-catalog-' + date;
  if (!/^[a-f0-9]{40}$/.test(infohash) || torrent?.name !== name + '.torrent' ||
      typeof magnetText !== 'string' ||
      !magnetText.startsWith('Swarm Finder catalogue dump — ' + date + ' (UTC)\ninfohash: ' + infohash + '\n') ||
      !magnetText.split('\n')[2]?.startsWith('magnet: magnet:?xt=urn:btih:' + infohash + '&dn=' + name + '&tr=')) {
    throw Error('Mismatched dump metadata');
  }
  return { date, torrent: torrent.name, text: magnetText };
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    res.statusCode = 405;
    return res.end('Only GET and HEAD are supported.');
  }
  // The dump proxies the seedbox origin, so it shares the read limit too.
  const gate = await allowRead(process.env.VERCEL ? getCache() : null, clientIp(req));
  res.setHeader('X-RateLimit-Limit', String(READ_LIMITS.hourly));
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfter));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.statusCode = 429;
    return res.end(req.method === 'HEAD' ? undefined : 'Rate limit reached. Try again in ' + gate.retryAfter + ' seconds.');
  }
  res.setHeader('X-RateLimit-Remaining', String(gate.remaining));
  try {
    const response = await fetch(ORIGIN + '/latest.json', { signal: AbortSignal.timeout(8000), redirect: 'error' });
    const dump = verifiedDump(await readManifest(response), process.env.SWARM_DUMP_PUBLIC_KEY);
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=900, stale-while-revalidate=600');
    res.setHeader('X-Swarm-Dump-Date', dump.date);
    res.setHeader('X-Swarm-Dump-Torrent', ORIGIN + '/' + dump.torrent);
    const mirrorSummary = loadMirrorSummary(Date.now());
    if (mirrorSummary.verified.length) res.setHeader('X-Swarm-Mirrors', MIRRORS_URL);
    return res.end(req.method === 'HEAD' ? undefined : dump.text);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 502;
    return res.end(req.method === 'HEAD' ? undefined : FALLBACK);
  }
}
