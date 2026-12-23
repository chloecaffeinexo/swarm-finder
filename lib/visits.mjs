// Aggregate visit metrics: cookieless, no accounts, no personal data.
//
// A visit is a page load that pings POST /api/visit once. The client throttles
// itself to one ping per tab per five minutes (sessionStorage), so the 5-minute
// auto-refresh, pagination and detail expansions do not inflate anything; the
// server adds its own burst cap. Metrics are per-visitor aggregates only.
//
// A visitor is sha(sha(ip) + '|' + month + '|' + user agent), truncated to 48
// bits. The month rotates the hash, so a visitor can be recognised as returning
// within a calendar month and can never be linked across months or reversed to
// an address. Only the truncated digest's presence in a day's set is stored;
// nothing per-person, no addresses, no user agents.
//
// Per UTC day one small cache item holds the counters and that day's visitor
// digests. A write rewrites only today's item, so the cost of a visit grows
// with today's unique count, not the month's; with 48-bit digests and a
// 16-visit per IP daily cap, the write budget impact stays small next to the
// refresh cycle's own writes.
import { createHash } from 'node:crypto';
import { serialise } from './serialize.mjs';

const KEY = 'swarm-visits-v1';
const TTL = 40 * 86400; // long enough for a 30-day lookback
const IP_BURST_MS = 10000;
const IP_DAILY_MAX = 16;
const DAY = 86400000;
const LOOKBACK_DAYS = 7; // a visitor counts as returning if seen in the past week
const BITS = 48; // 12 hex characters; collisions need ~16M visitors per day
const MAX_DIGESTS = 20000; // a corrupted or hostile blob cannot grow unbounded

// Page requests seen on the server, which is where crawlers are visible at all:
// they do not run the page script, so they never send the ping. One small item
// per UTC day, holding counters and a per-address tally and nothing else.
const CRAWL_KEY = 'swarm-crawls-v1';
const CRAWL_ADDRESS_MAX = 300; // one address stops counting after this many reads a day
const MAX_CRAWL_ADDRESSES = 20000; // a corrupted or hostile blob cannot grow unbounded

const sha = value => createHash('sha256').update(String(value)).digest('hex');
const dayIndex = now => Math.floor(now / DAY);
const utcDate = index => new Date(index * DAY).toISOString().slice(0, 10);

// Known LLM fetchers and other bots are counted in their own columns, never as
// human visits, and never excluded: the point is to see the share, not to hide
// it. Extend the lists as new agents appear in the logs' user agents.
const LLM_AGENTS = /(?:GPTBot|OAI-SearchBot|ChatGPT-User|Oatel|Claude-Web|ClaudeBot|Claude-SearchBot|anthropic-ai|PerplexityBot|Perplexity-User|CCBot|Bytespider|Google-Extended|GoogleOther|Google-CloudVertexBot|Amazonbot|meta-externalagent|Applebot-Extended|DuckAssistBot|Diffbot|Timpibot|Omgilibot|ImagesiftBot|AI2Bot|cohere|YouBot|Vercelbot|llm|llama|ollama|openai)/i;
const BOT_AGENTS = /(?:bot|crawl|spider|slurp|bingpreview|facebookexternalhit|curl|wget|python-requests|go-http-client|headlesschrome|phantom|libwww|httpx|axios|node-fetch|undici)/i;

let memory = null;
const localStore = {
  async get(key) { return memory?.[key] ?? null; },
  async set(key, value) { (memory ||= {})[key] = value; },
};

export function visitStore(cache) {
  return cache || localStore;
}

function agentKind(userAgent) {
  const ua = String(userAgent || '');
  if (LLM_AGENTS.test(ua)) return 'llm';
  if (BOT_AGENTS.test(ua)) return 'bot';
  return 'human';
}

// Named families, so the published counts can say who is reading rather than
// only that somebody is. First match wins, so the specific tokens sit above the
// generic ones; anything unrecognised is reported as "other".
const CRAWLER_NAMES = [
  [/meta-externalagent/i, 'meta-externalagent'],
  [/ChatGPT-User/i, 'ChatGPT-User'],
  [/OAI-SearchBot/i, 'OAI-SearchBot'],
  [/GPTBot/i, 'GPTBot'],
  [/Claude-SearchBot/i, 'Claude-SearchBot'],
  [/ClaudeBot|anthropic-ai/i, 'ClaudeBot'],
  [/PerplexityBot/i, 'PerplexityBot'],
  [/Perplexity-User/i, 'Perplexity-User'],
  [/GoogleOther/i, 'GoogleOther'],
  [/Google-Extended/i, 'Google-Extended'],
  [/Googlebot/i, 'Googlebot'],
  [/Applebot/i, 'Applebot'],
  [/Bytespider/i, 'Bytespider'],
  [/Amazonbot/i, 'Amazonbot'],
  [/CCBot/i, 'CCBot'],
  [/DuckAssistBot/i, 'DuckAssistBot'],
  [/bingbot/i, 'bingbot'],
  [/archive\.org_bot/i, 'archive.org_bot'],
  [/Scrapy/i, 'Scrapy'],
  [/HeadlessChrome/i, 'HeadlessChrome'],
  [/python-requests/i, 'python-requests'],
  [/curl/i, 'curl'],
  [/wget/i, 'wget'],
  [/httpx|aiohttp|axios|node-fetch|undici|go-http-client/i, 'http client'],
];

function crawlerName(userAgent) {
  const ua = String(userAgent || '');
  for (const [pattern, name] of CRAWLER_NAMES) if (pattern.test(ua)) return name;
  return 'other';
}

function visitorDigest(ip, userAgent, now) {
  const month = new Date(now).toISOString().slice(0, 7);
  return sha(`${sha(ip)}|${month}|${String(userAgent).slice(0, 200)}`).slice(0, BITS / 4);
}

async function readDay(store, index) {
  let raw = null;
  try { raw = await store.get(`${KEY}-${utcDate(index)}`); } catch { raw = null; }
  if (!raw) return { views: 0, unique: 0, returning: 0, llm: 0, bot: 0, digests: {}, ip: {} };
  try {
    const data = JSON.parse(raw);
    return {
      views: Number(data.views) || 0, unique: Number(data.unique) || 0,
      returning: Number(data.returning) || 0, llm: Number(data.llm) || 0,
      bot: Number(data.bot) || 0,
      digests: data.digests || {}, ip: data.ip || {},
    };
  } catch {
    return { views: 0, unique: 0, returning: 0, llm: 0, bot: 0, digests: {}, ip: {} };
  }
}

function prune(data, now) {
  const dayAgo = now - DAY;
  const ip = {};
  for (const [key, times] of Object.entries(data.ip)) {
    const kept = times.filter(t => t > dayAgo);
    if (kept.length) ip[key] = kept.slice(-IP_DAILY_MAX);
  }
  const digests = Object.keys(data.digests);
  if (digests.length > MAX_DIGESTS) {
    for (const digest of digests.slice(0, digests.length - MAX_DIGESTS)) delete data.digests[digest];
  }
  return { ...data, ip, digests: data.digests };
}

// Was this digest seen on any of the previous LOOKBACK_DAYS days?
async function seenRecently(store, digest, index) {
  for (let back = 1; back <= LOOKBACK_DAYS; back++) {
    const day = await readDay(store, index - back);
    if (day.digests[digest]) return true;
  }
  return false;
}

// Today's server-side page counts: how many reads came from crawlers, by family,
// and how many each address has had (so one machine cannot dominate the day).
async function readCrawls(store, index) {
  let raw = null;
  try { raw = await store.get(`${CRAWL_KEY}-${utcDate(index)}`); } catch { raw = null; }
  if (!raw) return { llm: 0, bot: 0, bots: {}, ip: {} };
  try {
    const data = JSON.parse(raw);
    return {
      llm: Number(data.llm) || 0, bot: Number(data.bot) || 0,
      bots: data.bots || {}, ip: data.ip || {},
    };
  } catch {
    return { llm: 0, bot: 0, bots: {}, ip: {} };
  }
}

function pruneCrawls(data) {
  const keys = Object.keys(data.ip);
  if (keys.length > MAX_CRAWL_ADDRESSES) {
    for (const key of keys.slice(0, keys.length - MAX_CRAWL_ADDRESSES)) delete data.ip[key];
  }
  return data;
}

// Count a page request seen on the server, which is the only place a crawler is
// visible: crawlers do not run the page script, so they never send the ping.
// Called from the page function that serves the model pages they read, and only
// the llm and bot classes are counted here, so a human page view cannot be
// counted twice by construction. The one overlap is a crawler that does run
// scripts: its ping and its page request are both counted, a handful of requests
// an hour next to thousands. One small write per counted read, no digests, and
// an address stops contributing at CRAWL_ADDRESS_MAX a day.
export async function recordPageView({ ip, userAgent }, store, now = Date.now()) {
  const kind = agentKind(userAgent);
  if (kind === 'human') return { counted: false, kind };
  const index = dayIndex(now);
  const ipKey = sha(ip || 'unknown');
  const seen = pruneCrawls(await readCrawls(store, index));
  if ((seen.ip[ipKey] || 0) >= CRAWL_ADDRESS_MAX) return { counted: false, kind, capped: true };
  const name = crawlerName(userAgent);
  return serialise(`${CRAWL_KEY}-${utcDate(index)}`, async () => {
    const fresh = pruneCrawls(await readCrawls(store, index));
    if (kind === 'llm') fresh.llm += 1; else fresh.bot += 1;
    fresh.bots[name] = (fresh.bots[name] || 0) + 1;
    fresh.ip[ipKey] = (fresh.ip[ipKey] || 0) + 1;
    try { await store.set(`${CRAWL_KEY}-${utcDate(index)}`, JSON.stringify(fresh), { ttl: TTL }); } catch {}
    return { counted: true, kind, name };
  });
}

// Record one visit. Returns { counted, kind, returning } or throws
// { status, code, retryAfter } for a burst. A store failure is swallowed:
// metrics must never take the site down, so the visit is simply not counted.
export async function recordVisit({ ip, userAgent }, store, now = Date.now()) {
  if (!ip || String(ip).length > 80) throw { status: 400, code: 'bad address' };
  const index = dayIndex(now);
  const kind = agentKind(userAgent);
  const digest = visitorDigest(ip, userAgent, now);
  const ipKey = sha(ip);

  const data = prune(await readDay(store, index), now);
  const burst = (data.ip[ipKey] || []).filter(t => now - t < IP_BURST_MS);
  if (burst.length >= 1) {
    throw { status: 429, code: 'too fast', retryAfter: Math.max(1, Math.ceil((IP_BURST_MS - (now - burst[0])) / 1000)) };
  }
  if ((data.ip[ipKey] || []).length >= IP_DAILY_MAX) {
    return { counted: false, kind, returning: null }; // past the daily cap: not counted, not an error
  }
  const returning = await seenRecently(store, digest, index);
  return serialise(`${KEY}-${utcDate(index)}`, async () => {
    const fresh = prune(await readDay(store, index), now);
    const isNew = !fresh.digests[digest];
    fresh.digests[digest] = 1;
    fresh.views += 1;
    fresh.unique += isNew ? 1 : 0;
    fresh.returning += returning ? 1 : 0;
    if (kind === 'llm') fresh.llm += 1;
    else if (kind === 'bot') fresh.bot += 1;
    (fresh.ip[ipKey] ||= []).push(now);
    try { await store.set(`${KEY}-${utcDate(index)}`, JSON.stringify(fresh), { ttl: TTL }); } catch {}
    return { counted: true, kind, returning };
  });
}

// The public aggregate: one row per UTC day, no digests, no addresses.
export async function visitStats(store, now = Date.now(), days = 7) {
  const count = Math.min(Math.max(Number(days) || 7, 1), 30);
  const today = dayIndex(now);
  const out = [];
  for (let offset = count - 1; offset >= 0; offset--) {
    const index = today - offset;
    const day = await readDay(store, index);
    // Page requests from crawlers are carried in the same row as the pings, so a
    // day's visits are page views however they were observed and the human
    // column stays the remainder.
    const crawls = await readCrawls(store, index);
    const llm = day.llm + crawls.llm;
    const bot = day.bot + crawls.bot;
    const visits = day.views + crawls.llm + crawls.bot;
    out.push({
      date: utcDate(index),
      visits,
      visitors: day.unique,
      returning: day.returning,
      llm,
      bot,
      human: Math.max(0, visits - llm - bot),
      crawlers: Object.entries(crawls.bots)
        .map(([name, views]) => ({ name, views }))
        .sort((a, b) => b.views - a.views || a.name.localeCompare(b.name))
        .slice(0, 8),
    });
  }
  return {
    generatedAt: new Date(now).toISOString(),
    window: `${count} day${count === 1 ? '' : 's'}`,
    // What these numbers are and are not, stated where the numbers are read.
    method: 'Aggregate counts only. A visit is a counted page view: one ping from a browser that runs the page script, plus one per page request from a crawler, counted on the server because crawlers never run that script and would otherwise be invisible. A visitor is a one-way hash of the network address and browser family, rotated monthly, so it counts clients that ran the script, not crawlers. No cookies, no accounts, no addresses or user agents stored.',
    days: out,
  };
}
