// Model feedback: one thumbs-up or thumbs-down per person per model per day, with
// a ten-second wait between rating different models. Anonymous visitors are
// identified by their IP hashed against the UTC day, so a client-supplied id can
// no longer manufacture distinct people; the raw IP is never stored. The spam
// checks are deliberately cheap: strict payload shapes, the repo must exist in
// the catalogue, one vote per IP per two seconds and thirty per IP per hour. The
// store lives in the Vercel Runtime Cache; locally it is in memory.
import { createHash } from 'node:crypto';

export const COOLDOWN_MS = 10000;
const IP_BURST_MS = 2000;
const IP_HOURLY_MAX = 30;
const KEY = 'swarm-votes-v1';
const TTL = 90 * 86400;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,160}$/;
const CLIENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_VOTERS = 20000;
const MAX_PER_REACTION = 1000000;

const sha = value => createHash('sha256').update(String(value)).digest('hex');

let memory = null;

const localStore = {
  async get(key) { return memory?.[key] ?? null; },
  async set(key, value) { (memory ||= {})[key] = value; },
};

export function voteStore(cache) {
  return cache || localStore;
}

async function read(store) {
  let raw = null;
  try { raw = await store.get(KEY); } catch { raw = null; }
  if (!raw) return { t: {}, v: {}, ip: {} };
  try {
    const data = JSON.parse(raw);
    return { t: data.t || {}, v: data.v || {}, ip: data.ip || {} };
  } catch {
    return { t: {}, v: {}, ip: {} };
  }
}

function prune(data, now) {
  const hourAgo = now - 3600000;
  for (const [ip, times] of Object.entries(data.ip)) {
    const kept = times.filter(t => t > hourAgo);
    if (kept.length) data.ip[ip] = kept;
    else delete data.ip[ip];
  }
  const voters = Object.entries(data.v);
  if (voters.length > MAX_VOTERS) {
    voters.sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
    for (const [voter] of voters.slice(0, voters.length - MAX_VOTERS)) delete data.v[voter];
  }
  for (const [repo, pair] of Object.entries(data.t)) {
    if (!pair[0] && !pair[1]) delete data.t[repo];
  }
  return data;
}

// The public tally: repo -> {up, down}. Reads never mutate the store.
export async function tally(store) {
  const data = await read(store);
  return Object.fromEntries(Object.entries(data.t).map(([repo, pair]) =>
    [repo, { up: pair[0] || 0, down: pair[1] || 0 }]));
}

// Returns { up, down } on success. Throws an object { status, code, retryAfter }
// for every rejection, so the endpoint can answer precisely.
export async function castVote({ repo, vote, client, ip, known }, store, now = Date.now()) {
  if (vote !== 'up' && vote !== 'down') throw { status: 400, code: 'bad vote' };
  if (!REPO.test(repo || '')) throw { status: 400, code: 'bad repo' };
  if (!CLIENT.test(client || '')) throw { status: 400, code: 'bad client' };
  if (!ip || String(ip).length > 80) throw { status: 400, code: 'bad address' };
  if (known && !known.has(repo)) throw { status: 404, code: 'unknown model' };

  // The voter is the IP against the UTC day (fix 2, 21 December 2026): a client
  // value the browser sends is only a payload check, not identity, so a script
  // sending fresh UUIDs cannot vote as unlimited people from one address. The
  // deliberate trade: two devices behind one IP count as one person for a day.
  const dayBucket = Math.floor(now / 86400000);
  const voter = sha(`${sha(ip)}|${dayBucket}`);
  const ipKey = sha(ip);
  const data = prune(await read(store), now);

  const rated = data.v[voter];
  if (rated) {
    if (rated.repo === repo) throw { status: 409, code: 'already rated', rated: rated.vote };
    if (now - rated.at < COOLDOWN_MS) {
      throw { status: 429, code: 'cooldown', retryAfter: Math.ceil((COOLDOWN_MS - (now - rated.at)) / 1000) };
    }
  }
  const burst = (data.ip[ipKey] || []).filter(t => now - t < IP_BURST_MS);
  if (burst.length >= 1) {
    throw { status: 429, code: 'too fast', retryAfter: Math.ceil((IP_BURST_MS - (now - burst[0])) / 1000) };
  }
  const hourly = (data.ip[ipKey] || []).length;
  if (hourly >= IP_HOURLY_MAX) throw { status: 429, code: 'rate limit' };

  const pair = data.t[repo] ||= [0, 0];
  pair[vote === 'up' ? 0 : 1] = Math.min(MAX_PER_REACTION, pair[vote === 'up' ? 0 : 1] + 1);
  data.v[voter] = { repo, vote, at: now };
  (data.ip[ipKey] ||= []).push(now);

  try { await store.set(KEY, JSON.stringify(data), { ttl: TTL }); } catch {}
  return { repo, up: pair[0], down: pair[1] };
}
