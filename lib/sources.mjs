// Swarm Finder - cross-site torrent availability lookup for open-weight models.
//
// Every function here collects what a site publishes and returns it in one shape:
//   { site, repo, title, license, sizeBytes, magnet, infohash, seeders, leechers,
//     listed, url, pfCompatible, note }
//
// Design rule: never invent a number. If a site does not publish seeder counts for a
// listing, seeders is null and the UI says so.

import { createHash } from 'node:crypto';

export const QUANT_TAG = /(?:^|[-_.\s(])(IQ[1-6](?:_[A-Z0-9_]{1,6})?|Q[1-8](?:_[A-Z0-9_]{1,6})?|F16|F32|BF16|FP16|FP8|FP4|NVFP[0-9]|MXFP[0-9]|INT[48]|AWQ|GPTQ|EXL[23]|[0-9](?:\.[0-9]{1,2})?-?BPW|[23468]-?BIT)(?=[-_./\s)]|$)/i;

export function extractQuantTag(text) {
  const m = QUANT_TAG.exec(String(text || ''));
  if (!m) return null;
  return m[1].toUpperCase().replace(/-BPW$/, 'BPW').replace(/-BIT$/, 'BIT');
}

export function timestamp(value) {
  if (!value) return null;
  const ms = typeof value === 'number' ? (value < 1e11 ? value * 1000 : value) : Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

export const USER_AGENT = 'swarm-finder/0.10 (+https://swarm.qcai.uk; open-weight torrent availability checker)';
const UA = USER_AGENT;
// Per-call budget. The deployment's function limit (vercel.json maxDuration) is 30s and the
// assembly fan-out runs several batches, so one hung upstream must fail fast here and let the
// search return partial results rather than eat the whole function. Long downloads (the
// OpenFace and NostrFace catalogs) pass their own larger timeouts explicitly.
const TIMEOUT_MS = 8000;

// Body caps (22 December 2026 audit, fix 6): an upstream is untrusted input, so
// its response body is never read whole. A hostile or broken upstream serving
// gigabytes used to be buffered into memory until the function died; the caps
// bound the worst case instead. The OpenFace full snapshot legitimately needs
// the large text budget; everything else gets the small one.
const JSON_LIMIT = 8 * 1024 * 1024;      // one catalogue or listing document
const TEXT_LIMIT_SMALL = 8 * 1024 * 1024;   // a catalogue page, a mirror page, HTML
const BUF_LIMIT = 32 * 1024 * 1024;      // one .torrent metainfo

// A snapshot is not a catalogue page, and reading one under the small cap fails
// while the feed still holds thousands of rows. Downstream that reads as "this
// source is down" rather than "this source outgrew the cap", which is exactly
// how OpenFace spent 23 December 2026 serving retained rows with all 2,081 of
// its listings present: the slim snapshot measured 11.83 MiB against the 8 MiB
// default and every refresh threw 'upstream body too large'. Anything reading a
// snapshot must name this limit explicitly rather than inherit the default.
const TEXT_LIMIT_SNAPSHOT = 200 * 1024 * 1024; // the OpenFace snapshot, slim or full
const OF_DEADLINE_MS = 180000;           // one slow snapshot download, off the response path

async function readCapped(res, limit) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw Error('upstream body too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks, size);
}

async function getJSON(url, timeoutMs = TIMEOUT_MS, extraHeaders = null) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json', ...(extraHeaders || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  const text = (await readCapped(res, JSON_LIMIT)).toString('utf8');
  try { return JSON.parse(text); } catch { return null; }
}

async function getText(url, timeoutMs = TIMEOUT_MS, limit = TEXT_LIMIT_SMALL) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  return (await readCapped(res, limit)).toString('utf8');
}

async function getBuffer(url, timeoutMs = TIMEOUT_MS) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/x-bittorrent,application/octet-stream,*/*' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  return new Uint8Array(await readCapped(res, BUF_LIMIT));
}

// Bounded concurrency for the batch fan-outs (metainfo fetches, tracker scrapes). Unbounded
// Promise.all was measured at up to 25 parallel metainfo fetches, about 12 MB, in one search
// (18 December 2026); the cap keeps the outbound profile flat as row counts grow.
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  for (let i = 0; i < items.length; i += limit) {
    await Promise.all(items.slice(i, i + limit).map(async (it, n) => {
      out[i + n] = await fn(it, i + n);
    }));
  }
  return out;
}

// ------------------------------------------------------------- bencode, scrape

// Minimal bencode, enough for two jobs: reading a .torrent metainfo file down to its
// infohashes, and reading a tracker's scrape answer. Bytes stay bytes: the info dict
// must be re-encoded exactly (keys sorted) to hash it, and a scrape answer keys its
// files by the raw 20-byte infohash.
// Depth cap for bdecode recursion. A hostile .torrent metainfo can nest millions of lists
// (measured 18 December 2026: about 200 KB of nested "l" crashes an unbounded parse), and a
// truncated integer or length prefix scans past the end of the buffer forever, so both loops
// are bounded and the recursion is capped well above anything a real torrent contains.
const BENCODE_MAX_DEPTH = 32;

export function bdecode(data, i = 0, depth = 0) {
  if (depth > BENCODE_MAX_DEPTH) throw new Error('bad bencode');
  if (i >= data.length) throw new Error('bad bencode');
  const c = data[i];
  const digit = c >= 0x30 && c <= 0x39;
  if (c === 0x69) {
    let j = i + 1;
    while (j < data.length && data[j] !== 0x65) j++;
    if (j >= data.length) throw new Error('bad bencode');
    return [Number(new TextDecoder().decode(data.subarray(i + 1, j))), j + 1];
  }
  if (c === 0x6c) {
    const out = [];
    let p = i + 1;
    while (p < data.length && data[p] !== 0x65) {
      const [v, np] = bdecode(data, p, depth + 1);
      out.push(v);
      p = np;
    }
    if (p >= data.length) throw new Error('bad bencode');
    return [out, p + 1];
  }
  if (c === 0x64) {
    const out = {};
    let p = i + 1;
    while (p < data.length && data[p] !== 0x65) {
      const [k, np] = bdecode(data, p, depth + 1);
      const [v, nq] = bdecode(data, np, depth + 1);
      // Dict keys are keyed byte-for-byte: fromCharCode keeps every byte value, so a
      // scrape answer's raw 20-byte infohash survives as a key and hexes back exactly.
      const key = k instanceof Uint8Array ? String.fromCharCode(...k) : String(k);
      out[key] = v;
      p = nq;
    }
    if (p >= data.length) throw new Error('bad bencode');
    return [out, p + 1];
  }
  if (digit) {
    let j = i;
    while (j < data.length && data[j] !== 0x3a) j++;
    if (j >= data.length) throw new Error('bad bencode');
    const n = Number(new TextDecoder().decode(data.subarray(i, j)));
    if (j + 1 + n > data.length) throw new Error('bad bencode');
    return [data.subarray(j + 1, j + 1 + n), j + 1 + n];
  }
  throw new Error('bad bencode');
}

// Canonical re-encode: integer keys sort before byte keys, byte keys lexicographically.
// A standard metainfo file is already canonical, so this reproduces its bytes and the
// sha1 of the info dict is the v1 infohash.
export function bencode(x) {
  const enc = new TextEncoder();
  if (typeof x === 'number') return enc.encode(`i${x}e`);
  if (typeof x === 'string') {
    // Dict keys come back from bdecode as fromCharCode strings, where one char is one
    // byte, so they are re-encoded one char per byte rather than as UTF-8.
    const body = Uint8Array.from(x, (ch) => ch.charCodeAt(0) & 0xff);
    const head = enc.encode(`${body.length}:`);
    const out = new Uint8Array(head.length + body.length);
    out.set(head); out.set(body, head.length);
    return out;
  }
  if (x instanceof Uint8Array) {
    const head = enc.encode(`${x.length}:`);
    const out = new Uint8Array(head.length + x.length);
    out.set(head); out.set(x, head.length);
    return out;
  }
  if (Array.isArray(x)) {
    const parts = x.map(bencode);
    const len = parts.reduce((n, p) => n + p.length, 0) + 2;
    const out = new Uint8Array(len);
    out[0] = 0x6c;
    let o = 1;
    for (const p of parts) { out.set(p, o); o += p.length; }
    out[o] = 0x65;
    return out;
  }
  const keys = Object.keys(x).sort((a, b) => {
    const an = typeof a === 'number', bn = typeof b === 'number';
    if (an && bn) return a - b;
    if (an) return -1;
    if (bn) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const parts = keys.flatMap((k) => [bencode(k), bencode(x[k])]);
  const len = parts.reduce((n, p) => n + p.length, 0) + 2;
  const out = new Uint8Array(len);
  out[0] = 0x64;
  let o = 1;
  for (const p of parts) { out.set(p, o); o += p.length; }
  out[o] = 0x65;
  return out;
}

// Both infohashes of a .torrent metainfo file, plus the fields this tool shows.
// v2 is the sha256 of the same info dict truncated to 32 bytes, prefixed 1220 in a magnet.
export function torrentFacts(buf) {
  const [doc] = bdecode(buf);
  const info = doc && typeof doc === 'object' ? doc.info : null;
  if (!info || typeof info !== 'object') return null;
  const infoBytes = bencode(info);
  const infohash = createHash('sha1').update(infoBytes).digest('hex');
  const infohashV2 = '1220' + createHash('sha256').update(infoBytes).digest('hex').slice(0, 64);
  const files = Array.isArray(info.files) ? info.files : null;
  const num = (v) => (typeof v === 'number' ? v : null);
  const sizeBytes = files
    ? files.reduce((n, f) => n + (num(f.length) || 0), 0)
    : num(info.length);
  return {
    infohash,
    infohashV2,
    name: info.name instanceof Uint8Array ? new TextDecoder().decode(info.name) : null,
    sizeBytes: sizeBytes || null,
    fileCount: files ? files.length : 1,
    trackers: doc['announce-list'] instanceof Array
      ? doc['announce-list'].flat().map((t) => new TextDecoder().decode(t)).filter(Boolean)
      : (doc.announce instanceof Uint8Array
        ? [new TextDecoder().decode(doc.announce)].filter((t) => t.length) : []),
  };
}

function hexOfKey(s) {
  return [...s].map((ch) => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}

// A scrape answer is d5:filesd20:<raw infohash>d8:completei Se e10:downloadedi De e
// 10:incompletei Le eeee. complete is seeders, incomplete is leechers; a hash the
// tracker has never seen can be absent. Only an explicit complete=0 qualifies for At risk.
export function parseScrape(buf) {
  const [doc] = bdecode(buf);
  const files = doc && typeof doc === 'object' ? doc.files : null;
  if (!files || typeof files !== 'object') return null;
  const out = new Map();
  for (const [hash, rec] of Object.entries(files)) {
    if (hash.length !== 20 || typeof rec !== 'object') continue;
    out.set(hexOfKey(hash), {
      seeders: typeof rec.complete === 'number' ? rec.complete : null,
      leechers: typeof rec.incomplete === 'number' ? rec.incomplete : null,
      downloaded: typeof rec.downloaded === 'number' ? rec.downloaded : null,
    });
  }
  return out;
}


// How well a repository id answers the query. Used to rank candidates before any
// per-repo network call, so a popular name does not spend its budget on loose matches.
export function relevance(repoId, query) {
  const r = String(repoId || '').toLowerCase();
  const n = String(query || '').toLowerCase();
  if (!r || !n) return 0;
  if (r === n) return 100;
  const tail = r.split('/').pop();
  if (tail === n) return 90;
  if (tail.startsWith(n)) return 70;
  if (tail.includes(n)) return 50;
  if (r.includes(n)) return 30;
  const toks = tokens(query);
  if (toks.length && toks.every((t) => tokenIn(r, t))) return 20;
  return 10;
}

// A query like "qwen next" is two tokens, not one string. Sites index names differently
// and Pirate Face's own search returns nothing at all for a query with a space in it, so
// every source matches on all tokens appearing anywhere in the name, in any order.
// Underscores are not separators, so a quantisation name stays one token ("q4_k_m"), and a
// bare number matches only as a complete number: "3" matches qwen3 but never qwen4 or 35b,
// which is what keeps generations apart (measured 18 December 2026, "qwen 3" matched Qwen4
// and "Q4_K_M" matched Q4_K_S under the old substring rule).
export function tokens(query) {
  return String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 1 || /^[0-9]$/.test(t));
}

// A number token matches only as a generation-style number: at the end of a word
// ("qwen3", "t5"), as the whole word ("3.8" splits into "3" and "8"), or opening a MoE
// size ("8x7b"). It never matches inside "35b" or "a3b", which is what keeps
// "qwen 3" off Qwen4-35B-A3B and lets it find Qwen3.
function numericTokenIn(name, t) {
  const words = name.split(/[^a-z0-9_]+/).filter(Boolean);
  return words.some((w) => {
    if (w.startsWith(t + 'x')) return true;
    if (/^v[0-9]+$/.test(w)) return false;      // "v3" is a version tag, not a generation
    if (!w.endsWith(t)) return false;
    const cut = w.length - t.length;
    if (cut === 0) return true;
    return !/[0-9]/.test(w[cut - 1]);
  });
}

function tokenIn(name, t) {
  if (/^[0-9]+$/.test(t)) return numericTokenIn(name, t);
  // The name is also matched with its underscores removed, so a query typed
  // without separators ("q4km", "mistral7b") still finds "Q4_K_M" and
  // "Mistral_7B". Measured 22 December 2026: this is the most common miss in
  // the deferred-suggestions list, because quant tags are the one place the
  // catalogue's names pack separators into a single token.
  return name.includes(t) || name.replace(/_/g, '').includes(t);
}

function tokenMatch(name, query) {
  const toks = tokens(query);
  return toks.length > 0 && toks.every((t) => tokenIn(name, t));
}

export function matches(name, query) {
  const n = String(name || '').toLowerCase();
  if (!n) return false;
  const whole = String(query || '').toLowerCase().trim();
  if (whole && n.includes(whole)) return true;
  return tokenMatch(n, query);
}

// The widest term to try when a whole multi-word query matches nothing upstream.
export function widestToken(query) {
  const toks = tokens(query).slice().sort((a, b) => b.length - a.length);
  return toks.length ? toks[0] : String(query || '').trim();
}

// Seeder count -> health band. The bands match what the two main sites publish, plus the
// same thresholds people use when deciding whether a listing still needs their own seedbox.
export function health(seeders) {
  if (seeders === null || seeders === undefined || Number.isNaN(seeders)) {
    return { label: 'not published', rank: -1 };
  }
  if (seeders <= 0) return { label: 'dead', rank: 0 };
  if (seeders < 3) return { label: 'endangered', rank: 1 };
  if (seeders < 5) return { label: 'vulnerable', rank: 2 };
  if (seeders < 10) return { label: 'healthy', rank: 3 };
  return { label: 'immortal', rank: 4 };
}

// ---------------------------------------------------------------- Pirate Face

// PF has an unauthenticated search over its mirror catalog, and a per-repo torrent call.
// A repo can be mirrored by PF with no listed torrent, which is a seeding opportunity
// rather than a miss, so it is reported as listed:false with a CTA in the UI.
// Results are cached briefly: the call is made for every repository in play, and the same
// popular repositories come up search after search, so the cache keeps a warm instance fast.
const PF_TTL_MS = 10 * 60 * 1000;
const pfCache = new Map();
// Outbound discipline, measured 18 December 2026: one anonymous search could drive 74 Pirate
// Face confirmations plus per-search lookups, with no spacing between requests. Every PF
// request now goes through one queue with a minimum gap, each request is counted per search,
// and the confirmation fan-out is capped. The counter is per process instance and reset at
// the start of each search, so the API response can state its own outbound cost.
const PF_MIN_GAP_MS = 50;
let pfQueue = Promise.resolve();
let pfLastAt = 0;
const pfOutbound = { requests: 0 };

async function pfThrottle() {
  const run = pfQueue.then(async () => {
    const wait = pfLastAt + PF_MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    pfLastAt = Date.now();
  });
  pfQueue = run.catch(() => {});
  await run;
}

async function pfGet(url) {
  await pfThrottle();
  pfOutbound.requests += 1;
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) return { status: 404, body: null };
    if (!res.ok) return { status: res.status, body: null };
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    // status 0 means the answer never arrived (timeout, network): unknown, never "absent".
    return { status: 0, body: null };
  }
}

export function pfOutboundCount() { return pfOutbound.requests; }
export function pfOutboundReset() { pfOutbound.requests = 0; }

// A lookup's answer is (rows, status): status "listed" (a 200 record), "absent" (a
// definitive 404 from the per-repo endpoint) or "unknown" (the fetch failed). Only a
// definitive "absent" may ever trigger the page's request-to-list action; a timeout is not
// a negative result.
export async function pfLookup(repo, opts) {
  const key = String(repo || '').toLowerCase();
  const hit = pfCache.get(key);
  if (hit && Date.now() - hit.at < PF_TTL_MS) return hit.val;
  const val = await pfFetch(repo, opts);
  for (const row of val.rows || []) row.fetchedAt = Date.now();
  if (pfCache.size > 4000) pfCache.clear();
  pfCache.set(key, { at: Date.now(), val });
  return val;
}

// Every pack Pirate Face holds for a repo, from the same per-repo response: each
// quant is its own torrent with its own infohash (measured 22 December 2026:
// unsloth/Qwen4-35B-A3B-GGUF carries 14 quants, and ?quant=<id> resolves each to
// its own magnet, files and seeders). The served pack is one of them; the rest
// are enumerated only by the scheduled import, which owns the request budget.
// quantIds rides on the lookup value, never on a row, so no client payload grows.
export function pfQuantIds(t) {
  if (!Array.isArray(t?.quants)) return null;
  const ids = t.quants.map((q) => ({
    quant: typeof q?.quant === 'string' ? q.quant : null,
    label: pfQuantLabel(q?.files),
    revision: typeof q?.revision === 'string' ? q.revision : null,
  })).filter((q) => q.quant && q.quant !== (t.quant || ''));
  return ids.length ? ids : null;
}

// A quant's label is not served by the API. Its file manifest names the
// quantisation in the leading directory ("UD-Q6_K_XL/<repo>-UD-Q6_K_XL-...gguf",
// measured 22 December 2026) or in the file name itself, so the label is derived
// from there and uppercased; no match means no label, never an invented one.
const QUANT_LABEL_DIR = /^(ud-)?(i?q\d+(?:_[a-z0-9]{1,5}){0,3}|bf16|fp8|fp16|f16|f32|nf4|mxfp4|tq[12]_0)$/i;
const QUANT_LABEL_NAME = /(?:^|[-_. ])((?:ud-)?(?:i?q\d+(?:_[a-z0-9]{1,5}){0,3}|bf16|fp8|fp16|f16|f32|nf4|mxfp4|tq[12]_0))(?=$|[-_. ])/i;
export function pfQuantLabel(files) {
  if (!Array.isArray(files)) return null;
  for (const f of files) {
    const segs = String(f?.path || '').split('/');
    for (let i = segs.length - 2; i >= 0; i--) {
      if (QUANT_LABEL_DIR.test(segs[i])) return segs[i].toUpperCase();
    }
    const name = (segs[segs.length - 1] || '').replace(/\.(gguf|safetensors|bin)$/i, '');
    const m = name.match(QUANT_LABEL_NAME);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

// The pack's file paths, for the in-cycle Hugging Face comparison in
// lib/verify.mjs. Capped so a pathological file list cannot bloat a cycle, and
// carried on the lookup value, never on a row: nothing persists or ships.
const PF_FILES_CAP = 100;
function pfPaths(t) {
  if (!Array.isArray(t?.files)) return null;
  const paths = t.files.map((f) => (typeof f?.path === 'string' ? f.path : null)).filter(Boolean).slice(0, PF_FILES_CAP);
  return paths.length ? paths : null;
}

async function pfFetch(repo, opts) {
  const base = `https://pirateface.co/api/torrents?repo=${encodeURIComponent(repo)}`;
  const got = await pfGet(base);
  const t = got.body;
  if (got.status === 404) return { rows: null, status: 'absent' };
  if (!t || typeof t !== 'object') return { rows: null, status: 'unknown' };
  // A record can be approved on Pirate Face with its magnet withheld behind a licence gate
  // (the Gemma models, measured 12 December 2026): the API answers 200 with the file list, a
  // `terms` object and an error naming the gate. The gate is named and linked, never
  // auto-accepted: no request from this public search path ever carries a bearer token or
  // accepts terms on a visitor's behalf, and no gated response is cached for other visitors
  // to read (18 December 2026 ruling).
  const licence = (!t.infohash && t.terms && t.error) ? (t.terms.name || null) : null;
  const gated = Boolean(licence);
  const listed = Boolean(t.infohash) || gated;
  const spec = t.servedSpec || null;
  const seedersBySpec = (t.seedersBySpec && typeof t.seedersBySpec === 'object') ? t.seedersBySpec : null;
  const rows = [{
    site: 'pirateface',
    repo,
    title: repo,
    license: t.license || null,
    sizeBytes: t.sizeBytes ? Number(t.sizeBytes) : (Array.isArray(t.files) && t.files.length &&
      t.files.every(f=>Number.isSafeInteger(f.size)) ? t.files.reduce((sum,f)=>sum+f.size,0) : null),
    magnet: t.magnet || null,
    infohash: t.infohash || null,
    seeders: listed ? (t.seeders ?? null) : null,
    leechers: listed ? (t.leechers ?? null) : null,
    revision: t.revision || null,
    spec,
    quantId: t.quant || null,
    fileCount: Array.isArray(t.files) ? t.files.length : null,
    listed,
    gated,
    termsName: gated ? (t.terms.name || null) : null,
    url: `https://pirateface.co/${repo}`,
    pfCompatible: true,
    note: t.infohash
      ? (licence
        ? `Magnet from Pirate Face, released under the ${licence}`
        : (spec ? `Pirate Face's served ${spec} pack of this repo` : null))
      : (gated
        ? `On Pirate Face, magnet withheld until the ${licence || 'licence'} is accepted there`
        : 'Pirate Face mirrors this repo but no torrent is listed yet'),
  }];
  // Pirate Face holds both packs of a repo during the v1.0 to v1.1 migration and serves the
  // legacy v1.0 torrent by default. Since 22 December 2026 (issue #467, closed as fixed) the
  // same per-repo response carries a packs[] array answering every live pack's spec, infohash,
  // magnet, .torrent path, seeders and revision (measured live on Qwen/Qwen3-0.6B: v1.0 with
  // 13 seeders, v1.1 with 1). Each non-served pack is its own swarm with its own seeders, so
  // each gets its own row, with Pirate Face's own magnet. packs[] rides in the response the
  // served row came from, so these rows cost no extra request and appear in the interactive
  // search path too. A licence-gated repo never gets pack rows: the gate withholds the magnet
  // on Pirate Face's side, and nothing here reconstructs it.
  const packRows = (!gated && t.infohash) ? pfPackRows(repo, t) : [];
  rows.push(...packRows);
  // Fallback for a response without packs[]: the v1.1 twin was once only reachable by
  // chaining the by-hash status endpoint, whose record names it (v11Infohash, measured 18
  // December 2026). That chain costs one extra request per repo, so it still runs only in
  // the scheduled import (opts.twin), never in the interactive search path: a single
  // anonymous search cost 45-48 Pirate Face requests before the search budget cuts
  // (measured 21 December 2026).
  const v11Seeders = seedersBySpec ? Number(seedersBySpec['v1.1']) : NaN;
  if (!packRows.length && opts?.twin && spec === 'v1.0' && t.infohash && Number.isFinite(v11Seeders) && seedersBySpec['v1.1'] != null) {
    const twin = await pfGet(`https://pirateface.co/api/torrents/${t.infohash}`);
    const v11 = twin && twin.body && typeof twin.body.v11Infohash === 'string'
      ? twin.body.v11Infohash.toLowerCase() : null;
    if (v11 && /^[0-9a-f]{40}$/.test(v11)) {
      rows.push({
        site: 'pirateface',
        repo,
        title: repo,
        license: t.license || null,
        sizeBytes: null,
        magnet: `magnet:?xt=urn:btih:${v11}&dn=${encodeURIComponent(repo)}`,
        infohash: v11,
        seeders: v11Seeders,
        leechers: null,
        revision: t.revision || null,
        spec: 'v1.1',
        fileCount: Array.isArray(t.files) ? t.files.length : null,
        listed: true,
        gated: false,
        termsName: null,
        url: `https://pirateface.co/${repo}`,
        pfCompatible: false,
        seedersSource: 'pirateface seedersBySpec',
        note: `Pirate Face also holds this repo's ${'v1.1'} pack: a separate swarm from the served v1.0 pack, seeders as Pirate Face reports per pack, magnet DHT-only`,
      });
    }
  }
  return { rows, status: 'listed', quantIds: pfQuantIds(t), files: pfPaths(t) };
}

// Every pack the per-repo response names besides the served one. Pirate Face's packs[]
// array (live since 22 December 2026, issue #467) answers each pack's spec, infohash,
// magnet, seeders and revision in the same response the served row comes from; the
// served pack's own entry is dropped by infohash so it is not listed twice. The magnet
// is Pirate Face's own, tracker and webseed included; an entry without one falls back
// to the bare infohash form of its own published hash, never an invented tracker, and
// only for a repo that is not licence-gated (pfFetch never calls this for a gated one).
export function pfPackRows(repo, t) {
  if (!Array.isArray(t?.packs)) return [];
  const served = typeof t?.infohash === 'string' ? t.infohash.toLowerCase() : null;
  const servedSpec = typeof t?.servedSpec === 'string' ? t.servedSpec : null;
  const out = [];
  for (const p of t.packs) {
    const h = typeof p?.infohash === 'string' ? p.infohash.toLowerCase() : null;
    if (!h || !/^[0-9a-f]{40}$/.test(h) || h === served) continue;
    const pSpec = typeof p?.spec === 'string' ? p.spec : null;
    const seeders = Number(p?.seeders);
    out.push({
      site: 'pirateface',
      repo,
      title: repo,
      license: t.license || null,
      sizeBytes: null,
      magnet: typeof p?.magnet === 'string'
        ? p.magnet
        : `magnet:?xt=urn:btih:${h}&dn=${encodeURIComponent(repo)}`,
      infohash: h,
      seeders: Number.isFinite(seeders) ? seeders : null,
      leechers: null,
      revision: typeof p?.revision === 'string' ? p.revision : (t.revision || null),
      spec: pSpec,
      fileCount: Array.isArray(t.files) ? t.files.length : null,
      listed: true,
      gated: false,
      termsName: null,
      url: `https://pirateface.co/${repo}`,
      pfCompatible: true,
      seedersSource: 'pirateface packs',
      note: pSpec && servedSpec && pSpec !== servedSpec
        ? `Pirate Face's ${pSpec} pack of this repo: a separate swarm from the served ${servedSpec} pack, magnet and seeders as Pirate Face reports per pack`
        : `Pirate Face's ${pSpec || 'second'} pack of this repo: a separate swarm with its own seeders, magnet as Pirate Face reports it`,
    });
  }
  return out;
}

// One quant pack resolved by ID: its own swarm, magnet, seeders and revision as
// Pirate Face reports them. The label travels in from pfQuantIds because the
// quant response carries no label of its own.
export function pfQuantRow(repo, quantId, label, t) {
  const listed = Boolean(t?.infohash);
  return {
    site: 'pirateface',
    repo,
    title: repo,
    license: t?.license || null,
    sizeBytes: t?.sizeBytes ? Number(t.sizeBytes) : null,
    magnet: t?.magnet || null,
    infohash: t?.infohash || null,
    seeders: listed ? (t?.seeders ?? null) : null,
    leechers: listed ? (t?.leechers ?? null) : null,
    revision: t?.revision || null,
    spec: t?.servedSpec || null,
    quant: label || null,
    quantId: quantId || null,
    fileCount: Array.isArray(t?.files) ? t.files.length : null,
    listed,
    gated: false,
    termsName: null,
    url: `https://pirateface.co/${repo}`,
    pfCompatible: true,
    note: `One of Pirate Face's packs for this repo${label ? `: ${label}` : ''}, its own swarm with its own seeders`,
  };
}

// Resolves one quant pack by ID, cached per repo and quant like a repo lookup.
export async function pfQuantLookup(repo, quantId, label) {
  const key = `${String(repo || '').toLowerCase()}#${String(quantId || '').toLowerCase()}`;
  const hit = pfCache.get(key);
  if (hit && Date.now() - hit.at < PF_TTL_MS) return hit.val;
  const got = await pfGet(`https://pirateface.co/api/torrents?repo=${encodeURIComponent(repo)}&quant=${encodeURIComponent(quantId)}`);
  const val = got.status === 404 ? { row: null, status: 'absent', files: null }
    : (got.body && typeof got.body === 'object') ? { row: pfQuantRow(repo, quantId, label, got.body), status: 'listed', files: pfPaths(got.body) }
      : { row: null, status: 'unknown', files: null };
  if (val.row) val.row.fetchedAt = Date.now();
  if (pfCache.size > 4000) pfCache.clear();
  pfCache.set(key, { at: Date.now(), val });
  return val;
}

// The catalogue search is fuzzy and, measured 12 December 2026, misses repositories the torrent
// endpoint holds: Qwen/Qwen4-35B-A3B is approved on Pirate Face with a magnet, yet a search for
// "qwen 4 35b" put neither a catalogue hit nor a Hugging Face name for it into the candidate
// list, so the tool showed it as "not on Pirate Face" and offered to request it. Presence on
// Pirate Face is the one fact the page must never get wrong, so repositories in play are
// confirmed against the per-repo torrent endpoint, which is authoritative: 404 means Pirate Face
// does not have it, and a record with an infohash means it does. The fan-out is capped and ranked
// by relevance, so the repositories a visitor is most likely looking at are always the ones
// confirmed; anything past the cap is reported unconfirmed rather than absent.
// Search budget, measured 21 December 2026: one anonymous search cost 45-48
// Pirate Face requests before these cuts. The confirmation cap halves (16 -> 8)
// and the v1.1 twin lookup left the interactive path (see pfFetch), so one
// search then cost roughly half what it did. The packs[] array (22 December
// 2026) brought the twins back into the interactive path at no extra request.
const PF_CONFIRM_LIMIT = 8;
const PF_CONFIRM_CONCURRENCY = 4;

async function pfConfirm(repos, alreadyFound, query) {
  const seen = new Set((alreadyFound || []).map((r) => String(r || '').toLowerCase()));
  const todo = [];
  for (const repo of repos) {
    const id = String(repo || '');
    // The endpoint wants an author/model id; a bare name is answered 400, so skip those.
    if (!id.includes('/') || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    todo.push(id);
  }
  todo.sort((a, b) => relevance(b, query) - relevance(a, query));
  const capped = todo.slice(0, PF_CONFIRM_LIMIT);
  const checked = new Set();
  const rows = [];
  const results = await mapLimit(capped, PF_CONFIRM_CONCURRENCY, (r) => pfLookup(r).catch(() => null));
  for (let n = 0; n < capped.length; n++) {
    const val = results[n];
    // A definitive answer (200 record or 404) counts as checked, whatever it said; a
    // failed fetch does not, so no timeout can present itself as "not on Pirate Face".
    if (val && (val.status === 'listed' || val.status === 'absent')) checked.add(capped[n].toLowerCase());
    if (val && val.rows) rows.push(...val.rows);
  }
  return { rows, checked };
}

// Hugging Face is the canonical name for a model, and its search handles multi-word
// queries and partial names, so it is used as a name resolver only. The rows it produces
// carry no seeder information and exist so a model that no torrent site carries at all
// still appears, labelled as files only.
export async function huggingFaceCandidates(q, limit = 20) {
  const url = `https://huggingface.co/api/models?search=${encodeURIComponent(q)}`
    + `&limit=${limit}&sort=downloads&direction=-1`;
  const hits = await getJSON(url);
  if (!Array.isArray(hits)) throw Error('Repository search unavailable');
  const out = [];
  const seen = new Set();
  for (const m of hits) {
    const id = m && m.id;
    if (!id || seen.has(id) || !matches(id, q)) continue;
    seen.add(id);
    const lic = (m.tags || []).find((t) => String(t).startsWith('license:'));
    out.push({
      site: 'huggingface',
      repo: id,
      title: id,
      license: lic ? lic.slice('license:'.length) : null,
      sizeBytes: null,
      magnet: null,
      infohash: null,
      seeders: null,
      leechers: null,
      downloads: Number(m.downloads || 0),
      listed: true,
      url: `https://huggingface.co/${id}`,
      pfCompatible: null,
      note: 'Hugging Face hosts the files directly, with no swarm of its own',
    });
  }
  return out;
}

export async function pirateFaceSearch(q, limit = 12, extraRepoIds = []) {
  // A multi-word query returns nothing from the catalogue endpoint, so it is retried on the
  // widest single token and the results are filtered locally on all tokens.
  const attemptTerms = [q];
  const widest = widestToken(q);
  if (widest && widest.toLowerCase() !== String(q).toLowerCase().trim()) attemptTerms.push(widest);

  const seen = new Set();
  const cands = [];
  for (const term of attemptTerms) {
    // Through pfGet so the catalogue term lookups count in the outbound tally
    // too: they went out raw before, so the reported cost sat two requests
    // under the real one (measured 21 December 2026).
    const hits = (await pfGet(`https://pirateface.co/api/catalog/search?q=${encodeURIComponent(term)}`)).body;
    if (!Array.isArray(hits)) continue;
    for (const h of hits) {
      if (!h || typeof h.repoId !== 'string' || seen.has(h.repoId)) continue;
      if (!matches(h.repoId, q)) continue;
      seen.add(h.repoId);
      cands.push({ h, score: relevance(h.repoId, q), downloads: Number(h.downloads || 0) });
    }
    if (cands.length >= limit) break;
  }
  // Repository ids resolved from Hugging Face are added after the catalogue hits, so the
  // site's own ranking wins and the resolver only fills the gaps it missed.
  for (const id of extraRepoIds) {
    if (!id || seen.has(id) || !matches(id, q)) continue;
    seen.add(id);
    cands.push({ h: { repoId: id }, score: relevance(id, q), downloads: 0, resolved: true });
    if (cands.length >= limit * 2) break;
  }
  cands.sort((a, b) => b.score - a.score || b.downloads - a.downloads);
  const top = cands.slice(0, limit).map((x) => x.h);
  const rows = [];
  const got = await mapLimit(top, 6, (h) => pfLookup(h.repoId).catch(() => null));
  got.forEach((val, n) => {
    if (!val || !val.rows) return;
    for (const row of val.rows) {
      row.license = row.license || top[n].license || null;
      if (!row.quantId && !row.seedersSource) row.sizeBytes ??= top[n].sizeBytes ? Number(top[n].sizeBytes) : null;
      rows.push(row);
    }
  });
  return { rows };
}

// ---------------------------------------------------------------- OpenFace

// OpenFace publishes a full JSONL snapshot with, per repo, both infohashes, the magnet,
// the piece length and its own swarm health. It is the one other site whose data is rich
// enough to compare directly.
//
// The snapshot is about 7 MB and OpenFace serves it slowly at times (measured at 46 KB/s on
// 12 December 2026, which pushed a single search past two minutes), so a search must never wait on
// a fresh download. Rows are held for an hour and served immediately even when stale, with the
// refresh running behind the response. Only a cold instance waits at all, and only briefly: if
// the snapshot has not arrived by then that search runs without OpenFace and says so, and the next
// search on the same instance has it.
const OF_SNAPSHOT = 'https://openface.co/api/v1/snapshot/catalog.jsonl';
// The same snapshot, trimmed to the fields this file reads and published on a schedule by
// .github/workflows/openface-snapshot.yml, then served from GitHub, which is quick. It is tried
// first; OpenFace itself is the fallback, so a missing or stale mirror never leaves the site
// without the rows.
const OF_MIRROR = 'https://github.com/chloecaffeinexo/swarm-finder/releases/download/openface-snapshot/openface-catalog.jsonl';
const OF_TTL_MS = 60 * 60 * 1000;
const OF_COLD_WAIT_MS = 5000;
let ofCache = null;      // { at, rows }; rows is [] until a snapshot has been parsed
let ofRefresh = null;    // the in-flight refresh, if any
let ofPending = false;   // whether the last call ran without a snapshot to hand

function parseSnapshot(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip malformed line */ }
  }
  return rows;
}

function startOfRefresh() {
  if (!ofRefresh) {
    ofRefresh = (async () => {
      // The mirror first: it is small and comes from GitHub. OpenFace itself is the fallback and is
      // allowed a long time, because this fetch is off the response path.
      let text = await getText(OF_MIRROR, 20000).catch(() => null);
      let rows = text ? parseSnapshot(text) : null;
      if (!rows || !rows.length) {
        text = await getText(OF_SNAPSHOT, 180000, TEXT_LIMIT_SNAPSHOT).catch(() => null);
        rows = text ? parseSnapshot(text) : null;
      }
      if (rows && rows.length) ofCache = { at: Date.now(), rows };
      else if (!ofCache) ofCache = { at: Date.now() - OF_TTL_MS + 60000, rows: [] };
    })().catch(() => {
      if (!ofCache) ofCache = { at: Date.now() - OF_TTL_MS + 60000, rows: [] };
    }).finally(() => { ofRefresh = null; });
  }
  return ofRefresh;
}

// The scheduled import's own snapshot read. It runs off the response path, so it may
// wait for the live snapshot, and it falls back to the hourly trimmed mirror the
// openface-snapshot workflow publishes rather than failing the feed: a failed feed
// makes the whole catalogue report a source as down when the source is fine and only
// one fetch was slow. Lives here so the cap and the deadline are named once.
export async function openFaceSnapshot() {
  try {
    return parseSnapshot(await getText(OF_SNAPSHOT + '?slim=1', OF_DEADLINE_MS, TEXT_LIMIT_SNAPSHOT));
  } catch (liveError) {
    const mirrored = await getText(OF_MIRROR, 20000).catch(() => null);
    if (!mirrored) throw liveError;
    return parseSnapshot(mirrored);
  }
}

export async function openFaceCatalog() {
  if (ofCache && Date.now() - ofCache.at < OF_TTL_MS) {
    ofPending = false;
    return ofCache.rows;
  }
  if (ofCache) {
    startOfRefresh().catch(() => {});   // serve what is held, refresh behind it
    ofPending = false;
    return ofCache.rows;
  }
  // A refresh is already running, so do not make this search wait again for the same download.
  if (ofRefresh) {
    ofPending = true;
    return [];
  }
  await Promise.race([
    startOfRefresh().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, OF_COLD_WAIT_MS)),
  ]);
  ofPending = !ofCache || ofCache.rows.length === 0;
  return ofCache ? ofCache.rows : [];
}

export function openFaceRow(entry) {
  const m = entry.manifest || {};
  const seeders = entry.seeder_count ?? entry.tracker_seeders ?? null;
  // Safety fields (fix 12, 21 December 2026 audit): whether the pack contains
  // Python code, and OpenFace's attestation and witness counts. The mirror
  // only started carrying these fields on 22 December 2026, so rows from an
  // older mirror read as unknown (null), never as clean.
  const count = v => Array.isArray(v) ? v.length : Number.isSafeInteger(v) && v >= 0 ? v : null;
  return {
    site: 'openface',
    observedAt: timestamp(entry.tracker_scraped_at),
    fetchedAt: timestamp(entry.fetchedAt),
    spec: m.packing_version || null,
    revision: m.revision || null,
    date: m.created_at || null,
    repo: m.repo_id,
    title: m.repo_id,
    license: m.license || null,
    sizeBytes: m.total_size_bytes ?? null,
    magnet: m.magnet_uri || null,
    infohash: m.infohash_v1 || null,
    infohashV2: m.infohash_v2 || null,
    seeders: Number.isSafeInteger(seeders) ? seeders : null,
    leechers: Number.isSafeInteger(entry.tracker_leechers) ? entry.tracker_leechers : null,
    pieceLength: m.piece_length ?? null,
    fileCount: entry.file_count ?? (Array.isArray(m.files) ? m.files.length : null),
    tier: m.tier ?? null,
    hasPythonCode: m.has_python_code === true ? true : m.has_python_code === false ? false : null,
    pythonFiles: count(m.python_files),
    attestations: count(m.attestations),
    verifiedWitnesses: count(m.verified_witnesses),
    listed: Boolean(m.infohash_v1 || m.infohash_v2),
    url: 'https://openface.co/',
    pfCompatible: false,
    note: null,
  };
}

export async function openFaceSearch(q, limit = 25) {
  const rows = await openFaceCatalog();
  return {
    pending: ofPending,
    rows: rows
      .filter((e) => !e.manifest?.repo_type || e.manifest.repo_type === 'model')
      .map((e) => openFaceRow(e))
      .filter((r) => r.repo && matches(r.repo, q))
      .sort((a, b) => relevance(b.repo, q) - relevance(a.repo, q)
        || (b.seeders || 0) - (a.seeders || 0))
      .slice(0, limit),
  };
}

// ---------------------------------------------------------------- AI Seedbank

// The catalog table is server rendered, one <tr> per listing, with the magnet in the row.
// Seeder counts are filled in client side from somewhere this tool cannot reach, so they
// are reported as null rather than guessed.
const ASB_URL = 'https://aiseedbank.org/models';
const ASB_TTL_MS = 15 * 60 * 1000;
let asbCache = null;

function parseSeedbank(html) {
  const rows = [];
  const trRe = /<tr\b[^>]*>[\s\S]*?<\/tr>/g;
  let m;
  while ((m = trRe.exec(html)) !== null) {
    const tr = m[0];
    const attr = (name) => {
      const a = tr.match(new RegExp(`data-${name}="([^"]*)"`, 'i'));
      return a ? a[1] : null;
    };
    const name = attr('name');
    const provider = attr('provider');
    if (!name || !provider) continue;
    const mag = tr.match(/magnet:\?xt=urn:btih:([0-9a-fA-F]{40})/);
    if (!mag) continue;
    const base = name.includes('--') ? name.slice(0, name.indexOf('--')) : name;
    const size = attr('size');
    rows.push({
      site: 'aiseedbank',
      repo: `${provider}/${base}`,
      title: name,
      license: attr('license'),
      sizeBytes: size ? Number(size) : null,
      magnet: `magnet:?xt=urn:btih:${mag[1]}`,
      infohash: mag[1].toLowerCase(),
      seeders: null,
      leechers: null,
      listed: true,
      url: `https://aiseedbank.org/models/${provider}_${name}/`,
      pfCompatible: false,
      note: 'AI Seedbank packs its own torrent; its published swarm stats fill the seeder column',
    });
  }
  return rows;
}

export async function aiSeedbankCatalog() {
  if (asbCache && Date.now() - asbCache.at < ASB_TTL_MS) return asbCache.rows;
  const html = await getText(ASB_URL);
  if (!html) return asbCache ? asbCache.rows : [];
  const rows = parseSeedbank(html);
  if (rows.length) asbCache = { at: Date.now(), rows };
  return rows;
}

export async function aiSeedbankSearch(q, limit = 25) {
  const rows = await aiSeedbankCatalog();
  const matched = rows
    .filter((r) => matches(r.repo, q) || matches(r.title, q))
    .sort((a, b) => relevance(b.repo, q) - relevance(a.repo, q))
    .slice(0, limit);
  return { rows: joinSeedbankStats(matched, await seedbankStats()) };
}

// AI Seedbank's page fills its seeder column client side from a JSON endpoint it
// publishes (votes.aiseedbank.org/swarm-stats, measured 18 December 2026): one entry per
// infohash with the display counts its page shows plus the per-tracker breakdown it
// scrapes, including its own announce.aitorrent.org tracker. The same document feeds
// these rows, so the numbers are exactly what a visitor on that site sees, and the
// join is by infohash so a hash missing from the document stays "not published".
const ASB_STATS_URL = 'https://votes.aiseedbank.org/swarm-stats';
const ASB_STATS_TTL_MS = 15 * 60 * 1000;
const ASB_STATS_COLD_WAIT_MS = 4000;
let asbStatsCache = null;
let asbStatsRefresh = null;
let asbStatsPending = false;

export function joinSeedbankStats(rows, stats) {
  const hashes = stats && typeof stats === 'object' && stats.hashes ? stats.hashes : null;
  if (!hashes) return rows;
  return rows.map((r) => {
    const h = r.infohash ? hashes[r.infohash] : null;
    const display = h && typeof h === 'object' ? h.display : null;
    if (!display) return r;
    return {
      ...r,
      seeders: Number.isFinite(display.seeders) ? Number(display.seeders) : null,
      leechers: Number.isFinite(display.leechers) ? Number(display.leechers) : null,
      observedAt: timestamp(stats.generated_at),
      trackerReports: Object.entries(h.sources || {}).flatMap(([url, report]) => {
        try {
          const tracker = new URL(url);
          if (!['http:', 'https:', 'udp:'].includes(tracker.protocol)) return [];
          return [{ tracker: tracker.protocol + '//' + tracker.host,
            seeders: report?.seeders ?? null, leechers: report?.leechers ?? null,
            completed: report?.completed ?? null }];
        } catch { return []; }
      }),
      note: 'Seeder count as published in AI Seedbank\'s own swarm stats',
    };
  });
}

function startAsbStatsRefresh() {
  if (!asbStatsRefresh) {
    asbStatsRefresh = (async () => {
      const doc = await getJSON(ASB_STATS_URL, 30000);
      if (doc && typeof doc === 'object' && doc.hashes) {
        asbStatsCache = { at: Date.now(), doc };
      } else if (!asbStatsCache) {
        asbStatsCache = { at: Date.now() - ASB_STATS_TTL_MS + 60000, doc: null };
      }
    })().catch(() => {
      if (!asbStatsCache) asbStatsCache = { at: Date.now() - ASB_STATS_TTL_MS + 60000, doc: null };
    }).finally(() => { asbStatsRefresh = null; });
  }
  return asbStatsRefresh;
}

async function seedbankStats() {
  if (asbStatsCache && Date.now() - asbStatsCache.at < ASB_STATS_TTL_MS) {
    asbStatsPending = false;
    return asbStatsCache.doc;
  }
  if (asbStatsCache) {
    startAsbStatsRefresh().catch(() => {});
    asbStatsPending = false;
    return asbStatsCache.doc;
  }
  if (asbStatsRefresh) {
    asbStatsPending = true;
    return null;
  }
  await Promise.race([
    startAsbStatsRefresh().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, ASB_STATS_COLD_WAIT_MS)),
  ]);
  asbStatsPending = !asbStatsCache || !asbStatsCache.doc;
  return asbStatsCache ? asbStatsCache.doc : null;
}

export function seedbankStatsPending() { return asbStatsPending; }

// ---------------------------------------------------------------- drforbin.ai

// Small index, server rendered, magnets in a data-copy attribute.
const DRF_URL = 'https://drforbin.ai';
let drfCache = null;

function parseDrforbin(html) {
  const rows = [];
  // The magnet sits in a data-copy attribute; the button's class order has changed
  // upstream before (measured 18 December 2026, class="btn-magnet js-copy" moved ahead of
  // data-copy), so the magnet is matched directly rather than through the class.
  const re = /data-copy="(magnet:\?xt=urn:btih:([0-9a-fA-F]{40})[^"]*)"/g;
  let m;
  const seen = new Set();
  while ((m = re.exec(html)) !== null) {
    const magnet = m[1].replace(/&amp;/g, '&');
    const ih = m[2].toLowerCase();
    if (seen.has(ih)) continue;
    seen.add(ih);
    const before = html.slice(Math.max(0, m.index - 1200), m.index);
    const h3 = [...before.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/g)].pop();
    const title = h3 ? h3[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : null;
    const date = [...before.matchAll(/datetime="([0-9-]+)"/g)].pop();
    rows.push({
      site: 'drforbin',
      repo: null,
      title,
      quant: extractQuantTag(title),
      format: /\bsafetensors\b/i.test(title || '') ? 'safetensors' : (/\bgguf\b/i.test(title || '') ? 'gguf' : null),
      license: null,
      sizeBytes: null,
      magnet,
      infohash: ih,
      seeders: null,
      leechers: null,
      listed: true,
      // drforbin.ai has no per-model page, but its browse search accepts ?q=,
      // so the listing links to its own search for this title or infohash.
      url: `https://drforbin.ai/browse/?q=${encodeURIComponent(title || ih)}`,
      pfCompatible: false,
      note: 'drforbin.ai publishes no seeder count itself; the count here is scraped live from its magnet\'s tracker',
      date: date ? date[1] : null,
    });
  }
  return rows;
}

// drforbin.ai publishes no seeder count, but every magnet it serves carries public
// trackers, and one of them (opentrackr) answers a plain HTTP scrape, measured 18
// December 2026: GET /scrape?info_hash=<percent-encoded raw bytes> returns bencoded
// complete/incomplete counts. A scrape only sees the peers announcing to that one
// tracker, so the row is labelled "per opentrackr scrape" rather than presented as the
// whole swarm. Of the six trackers in its magnets this is the one that speaks HTTP
// scrape; the rest are UDP-only from a serverless function.
const SCRAPE_URL = 'http://tracker.opentrackr.org:1337/scrape';
const SCRAPE_TTL_MS = 5 * 60 * 1000;
const scrapeCache = new Map();   // infohash -> { at, seeders, leechers }

async function scrapeInfohash(infohash) {
  const key = String(infohash || '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(key)) return null;
  const hit = scrapeCache.get(key);
  if (hit && Date.now() - hit.at < SCRAPE_TTL_MS) return hit;
  const param = [...key.match(/../g)]
    .map((b) => `%${b.toUpperCase()}`).join('');
  const read = () => getBuffer(`${SCRAPE_URL}?info_hash=${param}`, 5000).catch(() => null);
  const buf = await read() || await read();
  const files = buf ? parseScrape(buf) : null;
  // A missing hash cannot confirm zero seeders across the swarm.
  const rec = files === null ? null : (files.get(key) || null);
  const out = rec === null
    ? { at: Date.now(), seeders: null, leechers: null }
    : { at: Date.now(), seeders: rec.seeders, leechers: rec.leechers, completed: rec.downloaded };
  if (scrapeCache.size > 2000) scrapeCache.clear();
  scrapeCache.set(key, out);
  return out;
}

async function attachScrape(rows) {
  const withHash = rows.filter((r) => r.infohash && /tracker\.opentrackr\.org/i.test(r.magnet || ''));
  await mapLimit(withHash, 4, async (r) => {
    r.seedersSource = 'opentrackr';
    const rec = await scrapeInfohash(r.infohash).catch(() => null);
    if (!rec || rec.seeders === null) return;
    r.seeders = rec.seeders;
    r.leechers = rec.leechers;
    r.observedAt = rec.at;
    r.completed = rec.completed;
    if (!r.note || !r.note.includes('opentrackr')) {
      r.note = `${r.note ? `${r.note}; ` : ''}seeders per opentrackr scrape, the one tracker in its magnet that answers HTTP scrape`;
    }
  });
  return rows;
}

export async function drforbinSearch(q, limit = 25) {
  if (!drfCache || Date.now() - drfCache.at > ASB_TTL_MS) {
    const html = await getText(DRF_URL);
    if (html) drfCache = { at: Date.now(), rows: parseDrforbin(html) };
  }
  const all = drfCache ? drfCache.rows : [];
  const rows = all.filter((r) => matches(r.title, q)).slice(0, limit).map(r => ({...r}));
  return { rows: await attachScrape(rows) };
}

// ---------------------------------------------------------------- NostrFace

// NostrFace indexes open-weight models as signed Nostr kind:2003 events and publishes one
// machine-readable document with every archive: both infohashes, seeder counts scraped from
// the swarm, size, licence and revision. It adopted Pirate Face's Canonical Packing Standard
// v1 on 14 December 2026, and measured the same day its torrent for
// OBLITERATUS/Inkling-2-Mini-OBLITERATED carries Pirate Face's own infohash byte for byte, so
// matching rows land on "same swarm" through the assembly's infohash comparison.
// Its 123 datasets are left out of searches, which are about models (Chloe's call, 14 Dec).
const NF_URL = 'https://nostrface.co/api/stats.json';
const NF_TTL_MS = 15 * 60 * 1000;
const NF_COLD_WAIT_MS = 5000;
let nfCache = null;      // { at, rows }
let nfRefresh = null;
let nfPending = false;

// The trackers NostrFace itself puts in every raw magnet URI. They are outside the infohash,
// so they only make the copied magnet connect faster; a missing one changes nothing else.
const NF_TRACKERS = [
  'udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce',
  'udp%3A%2F%2Fopen.stealth.si%3A80%2Fannounce',
  'udp%3A%2F%2Ftracker.torrent.eu.org%3A451%2Fannounce',
];

function nostrfaceRow(a) {
  const magnet = a.infoHashHex
    ? `magnet:?xt=urn:btih:${a.infoHashHex}`
      + (a.infoHashV2 ? `&xt=urn:btmh:1220${a.infoHashV2}` : '')
      + `&dn=${encodeURIComponent(a.modelId)}`
      + `&tr=${NF_TRACKERS.join('&tr=')}`
    : null;
  return {
    site: 'nostrface',
    observedAt: timestamp(a.scrapedAt),
    date: timestamp(a.createdAt),
    completed: a.completed ?? null,
    quant: a.quantization || null,
    repo: a.modelId,
    title: a.title || a.modelId,
    license: a.license || null,
    sizeBytes: a.totalSize ?? null,
    magnet,
    infohash: a.infoHashHex ? String(a.infoHashHex).toLowerCase() : null,
    infohashV2: a.infoHashV2 || null,
    seeders: Number.isFinite(a.seeders) ? Number(a.seeders) : null,
    leechers: Number.isFinite(a.leechers) ? Number(a.leechers) : null,
    revision: a.revision || null,
    fileCount: a.filesCount ?? null,
    listed: Boolean(a.infoHashHex),
    url: a.url || `https://nostrface.co/model/${a.infoHashHex}`,
    pfCompatible: false,
    note: 'Signed Nostr events with both infohashes, packed to the Canonical Packing Standard',
  };
}

export function parseNostrface(doc) {
  // Every distinct pack of a model is its own row: a repo can carry several revisions or
  // quantisations with distinct infohashes, and the pack the old "most seeded per model"
  // collapse discarded was often the one that matched another site (measured 18 December
  // 2026: 53 modelIds hold multiple packs, and Inkling-2-Mini's discarded pack was the
  // Pirate Face match). Assembly clusters by infohash, so duplicates of the same pack are
  // still one swarm. Two event kinds are dropped: rows whose "infohash" is really the git
  // revision (26 rows, whose magnets cannot resolve and rendered as real zero-seeder
  // swarms), and anything that is not a 40-hex v1 hash.
  const best = new Map();
  for (const a of (Array.isArray(doc.archives) ? doc.archives : [])) {
    if (!a || a.type !== 'model' || !a.modelId || !a.infoHashHex) continue;
    const hash = String(a.infoHashHex).toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(hash)) continue;
    if (a.revision && String(a.revision).toLowerCase() === hash) continue;
    const key = `${String(a.modelId).toLowerCase()}|${hash}`;
    const prev = best.get(key);
    const s = (x) => (Number.isFinite(x && x.seeders) ? x.seeders : -1);
    if (!prev || s(a) > s(prev)) best.set(key, a);
  }
  return [...best.values()].map(nostrfaceRow);
}

// The catalog is about 1.4 MB and takes a few seconds, so a search never waits on a fresh
// download once one instance has it: rows are held for 15 minutes and served immediately,
// with the refresh running behind the response. Only a cold instance waits, and only briefly.
function startNfRefresh() {
  if (!nfRefresh) {
    nfRefresh = (async () => {
      const doc = await getJSON(NF_URL, 30000);
      if (doc && Array.isArray(doc.archives) && doc.archives.length) {
        nfCache = { at: Date.now(), rows: parseNostrface(doc) };
      } else if (!nfCache) {
        nfCache = { at: Date.now() - NF_TTL_MS + 60000, rows: [] };
      }
    })().catch(() => {
      if (!nfCache) nfCache = { at: Date.now() - NF_TTL_MS + 60000, rows: [] };
    }).finally(() => { nfRefresh = null; });
  }
  return nfRefresh;
}

export async function nostrfaceCatalog() {
  if (nfCache && Date.now() - nfCache.at < NF_TTL_MS) {
    nfPending = false;
    return nfCache.rows;
  }
  if (nfCache) {
    startNfRefresh().catch(() => {});
    nfPending = false;
    return nfCache.rows;
  }
  if (nfRefresh) {
    nfPending = true;
    return [];
  }
  await Promise.race([
    startNfRefresh().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, NF_COLD_WAIT_MS)),
  ]);
  nfPending = !nfCache || nfCache.rows.length === 0;
  return nfCache ? nfCache.rows : [];
}

export async function nostrfaceSearch(q, limit = 25) {
  const rows = await nostrfaceCatalog();
  return {
    pending: nfPending,
    rows: rows
      .filter((r) => matches(r.repo, q) || matches(r.title, q))
      .sort((a, b) => relevance(b.repo, q) - relevance(a.repo, q)
        || (b.seeders || 0) - (a.seeders || 0))
      .slice(0, limit),
  };
}

// ---------------------------------------------------------------- official publisher drops

// Publishers have started posting their own magnets, outside any catalogue. These are
// curated by hand, each entry holding the publisher's own magnet and where it was posted,
// so a drop is searchable the moment it happens even if no catalogue site has listed it
// yet. Every claim here was measured: both NemoChonk magnets below are Mistral's own post
// of 17 December 2026 (x.com/MistralAI/status/2133584867233268201), and each carries the
// same infohash Pirate Face, NostrFace and OpenFace were already serving, so the drops
// land on the shared swarm through the ordinary infohash comparison, not by special case.
export const OFFICIAL_DROPS = [
  {
    repo: 'mistralai/NemoChonk-Nano-95B-A7B-Preview',
    title: 'NemoChonk Nano 95B A7B (official Mistral drop)',
    publisher: 'Mistral',
    date: '2026-12-17',
    infohash: '2300356313d680587c85537f8f58f04e8ef73f67',
    magnet: 'magnet:?xt=urn:btih:2300356313d680587c85537f8f58f04e8ef73f67'
      + '&dn=NemoChonk.2026.Nano.95BA7B.MXFP4-MiSTRAL'
      + '&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce',
    url: 'https://x.com/MistralAI/status/2133584867233268201',
    note: 'Official publisher magnet, posted by Mistral on 17 December 2026. It is packed to '
      + 'the standard, so it is the same swarm the catalogue sites serve',
  },
  {
    repo: 'mistralai/NemoChonk-Flash-422B-A24B-Preview',
    title: 'NemoChonk Flash 422B A24B (official Mistral drop)',
    publisher: 'Mistral',
    date: '2026-12-17',
    infohash: '6153747d7ba8e83649c1081cbfb348b89845b6cf',
    magnet: 'magnet:?xt=urn:btih:6153747d7ba8e83649c1081cbfb348b89845b6cf'
      + '&dn=NemoChonk.2026.Flash.422BA24B.MXFP4-MiSTRAL'
      + '&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce',
    url: 'https://x.com/MistralAI/status/2133584867233268201',
    note: 'Official publisher magnet, posted by Mistral on 17 December 2026. It is packed to '
      + 'the standard, so it is the same swarm the catalogue sites serve',
  },
];

export async function officialDropsSearch(q, limit = 25) {
  return {
    rows: OFFICIAL_DROPS
      .filter((d) => matches(d.repo, q) || matches(d.title, q))
      .slice(0, limit)
      .map((d) => ({
        site: 'mistral',
        repo: d.repo,
        title: d.title,
        license: null,
        sizeBytes: null,
        magnet: d.magnet,
        infohash: d.infohash,
        seeders: null,
        leechers: null,
        listed: true,
        url: d.url,
        pfCompatible: null,
        date: d.date,
        publisher: d.publisher,
        note: d.note,
      })),
  };
}

// ---------------------------------------------------------------- modelregistry.io

// The listing is client rendered and ships no infohash or magnet in the HTML, so there is
// nothing to read server side. Reported as a known gap rather than a silent omission.
// ---------------------------------------------------------------- modelregistry.io

// modelregistry.io serves its whole catalogue as static server-rendered HTML: one card
// per model with the repository id, a human-readable size, the seed and peer counts it
// publishes, the licence, and a link to the .torrent metainfo file. That replaces the
// earlier verdict that the listing was client-rendered: measured 18 December 2026 the
// page ships no script at all. The metainfo is fetched only for cards that match the
// search, because a metainfo file is around half a megabyte while an infohash never
// changes for a given file.
const MR_URL = 'https://modelregistry.io';
const MR_TTL_MS = 15 * 60 * 1000;
const MR_META_TTL_MS = 24 * 60 * 60 * 1000;
let mrCache = null;
const mrMetaCache = new Map();

// Decimal units, measured 18 December 2026: the Inkling-2-Mini card reads 20.2 GB and its
// metainfo sums to 20,216,545,280 bytes.
export function parseSizeText(s) {
  const m = /^([\d.,]+)\s*([KMGT]?B)$/.exec(String(s || '').trim());
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const mult = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[m[2]];
  return Math.round(n * mult);
}

export function parseModelregistry(html) {
  const cards = String(html || '').split('<div class="card bg-card">').slice(1);
  const rows = [];
  const seen = new Set();
  for (const c of cards) {
    const title = /class="card-title" title="([^"]+)"/.exec(c);
    const torrent = /href="(https:\/\/modelregistry\.io\/models\/[^"]+\.torrent)"/.exec(c);
    if (!title || !torrent) continue;
    const repo = title[1];
    if (seen.has(repo.toLowerCase())) continue;
    seen.add(repo.toLowerCase());
    const seeds = /(\d[\d,]*)\s*seeds?/.exec(c);
    const peers = /(\d[\d,]*)\s*peers/.exec(c);
    const lic = /title="License">[\s\S]*?<\/svg>\s*([a-zA-Z0-9.\-]+)\s*</.exec(c);
    const size = />\s*([\d.,]+\s*[KMGT]?B)\s*<\/div>/.exec(c);
    rows.push({
      site: 'modelregistry',
      repo,
      title: repo,
      license: lic ? lic[1] : null,
      sizeBytes: size ? parseSizeText(size[1]) : null,
      magnet: null,
      infohash: null,
      seeders: seeds ? Number(seeds[1].replace(/,/g, '')) : null,
      leechers: null,
      peers: peers ? Number(peers[1].replace(/,/g, '')) : null,
      listed: true,
      torrentUrl: torrent[1],
      url: MR_URL,
      pfCompatible: null,
      note: 'Counts are the seeds and peers modelregistry.io publishes on its card',
    });
  }
  return rows;
}

async function mrMeta(torrentUrl) {
  const hit = mrMetaCache.get(torrentUrl);
  if (hit && Date.now() - hit.at < MR_META_TTL_MS) return hit.facts;
  const buf = await getBuffer(torrentUrl, 10000).catch(() => null);
  const facts = buf ? torrentFacts(buf) : null;
  // A failed fetch is not cached: the infohash is permanent, so a retry next search is cheap.
  if (facts) mrMetaCache.set(torrentUrl, { at: Date.now(), facts });
  return facts;
}

export async function modelregistrySearch(q, limit = 25) {
  if (!mrCache || Date.now() - mrCache.at > MR_TTL_MS) {
    const html = await getText(MR_URL).catch(() => null);
    if (html) mrCache = { at: Date.now(), rows: parseModelregistry(html) };
  }
  const all = mrCache ? mrCache.rows : [];
  const matched = all.filter((r) => matches(r.repo, q)).slice(0, limit);
  return {rows: await registryHashes(matched)};
}

export async function registryHashes(matched) {
  await mapLimit(matched, 4, async (r) => {
    const facts = await mrMeta(r.torrentUrl).catch(() => null);
    if (!facts) return;
    r.infohash = facts.infohash;
    r.infohashV2 = facts.infohashV2;
    if (facts.sizeBytes) r.sizeBytes = facts.sizeBytes;
    r.fileCount = facts.fileCount;
    // Its metainfo carries no tracker (measured 18 December 2026), so the magnet is the
    // infohash with the display name: DHT-only, which is how the site's own counts arise.
    const dn = encodeURIComponent(r.repo.split('/').pop());
    r.magnet = `magnet:?xt=urn:btih:${facts.infohash}`
      + (facts.infohashV2 ? `&xt=urn:btmh:${facts.infohashV2}` : '')
      + `&dn=${dn}`;
    r.note = 'Counts are the seeds and peers modelregistry.io publishes on its card; its metainfo carries no tracker, so the magnet is DHT-only';
  });
  return matched;
}

// ---------------------------------------------------------------- LibreAGI

// LibreAGI is a members-only tracker, but it publishes a signed catalogue at
// /catalog.json (measured 18 December 2026): every model with its v1 infohash, source
// repository, licence, format, size and per-file sha256s. Its torrents are packed
// private (mktorrent -p, per its own page), so no magnet is shown and the swarm cannot
// be joined from outside; the rows are metadata only, labelled members only. The
// infohash still takes part in the ordinary same-swarm comparison, should any public
// packing ever match it.
const LA_URL = 'https://libreagi.com/catalog.json';
const LA_TTL_MS = 15 * 60 * 1000;
const LA_COLD_WAIT_MS = 4000;
let laCache = null;
let laRefresh = null;
let laPending = false;

export function libreagiRow(m) {
  const ih = /^[0-9a-f]{40}$/i.test(String(m && m.info_hash_v1 || ''))
    ? String(m.info_hash_v1).toLowerCase() : null;
  return {
    site: 'libreagi',
    repo: (m && m.source_repo) || null,
    title: (m && m.name) || (m && m.source_repo) || null,
    license: (m && m.license) || null,
    sizeBytes: Number.isFinite(Number(m && m.size_bytes)) ? Number(m.size_bytes) : null,
    magnet: null,
    infohash: ih,
    seeders: null,
    leechers: null,
    fileCount: Array.isArray(m && m.files) ? m.files.length : null,
    quant: (() => {
      if (Array.isArray(m && m.files) && m.files.length) {
        const tags = new Set();
        for (const f of m.files) {
          const t = extractQuantTag(typeof f === 'string' ? f : (f && (f.path || f.name)));
          if (t) tags.add(t);
        }
        if (tags.size === 1) return [...tags][0];
        if (tags.size > 1) return null;
      }
      return extractQuantTag(m && m.name) || extractQuantTag(m && m.source_repo) || null;
    })(),
    format: (m && m.format) || null,
    listed: true,
    url: 'https://libreagi.com/',
    pfCompatible: null,
    note: 'Private tracker, members only: the public signed catalogue names it, and the swarm cannot be joined from outside',
  };
}

export function parseLibreagi(doc) {
  const models = doc && Array.isArray(doc.models) ? doc.models : [];
  return models.map(libreagiRow).filter((r) => r.repo || r.infohash);
}

function startLaRefresh() {
  if (!laRefresh) {
    laRefresh = (async () => {
      const doc = await getJSON(LA_URL, 30000);
      if (doc && Array.isArray(doc.models) && doc.models.length) {
        laCache = { at: Date.now(), rows: parseLibreagi(doc) };
      } else if (!laCache) {
        laCache = { at: Date.now() - LA_TTL_MS + 60000, rows: [] };
      }
    })().catch(() => {
      if (!laCache) laCache = { at: Date.now() - LA_TTL_MS + 60000, rows: [] };
    }).finally(() => { laRefresh = null; });
  }
  return laRefresh;
}

export async function libreagiCatalog() {
  if (laCache && Date.now() - laCache.at < LA_TTL_MS) {
    laPending = false;
    return laCache.rows;
  }
  if (laCache) {
    startLaRefresh().catch(() => {});
    laPending = false;
    return laCache.rows;
  }
  if (laRefresh) {
    laPending = true;
    return [];
  }
  await Promise.race([
    startLaRefresh().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, LA_COLD_WAIT_MS)),
  ]);
  laPending = !laCache || laCache.rows.length === 0;
  return laCache ? laCache.rows : [];
}

export async function libreagiSearch(q, limit = 25) {
  const rows = await libreagiCatalog();
  return {
    pending: laPending,
    rows: rows
      .filter((r) => matches(r.repo, q) || matches(r.title, q))
      .slice(0, limit),
  };
}


// Sites that are known and deliberately not queried. Each reason is a measurement, and
// the page prints the list so nobody has to wonder why a site is missing.
export const KNOWN_GAPS = [
  {
    site: 'modeltorrent.org',
    reason: 're-checked 22 December 2026: its catalog.json is machine-readable but still holds seven demo-scale entries (its own "tiny-safetensors" and friends), so there is nothing worth indexing yet; re-checked when it grows',
  },
  {
    site: 'ModelSwarm',
    reason: 'Shares Pirate Face magnets. Matching hashes are already covered by Pirate Face.',
  },
  {
    site: 'XBToshi',
    reason: 'a Packing Standard adopter that publishes no model catalog: it authored the Open Archive Protocol\'s canonical BitTorrent distribution profile (working draft, 17 December 2026) rather than a searchable index, so there is nothing here to search yet',
  },
  {
    site: 'OpenAgents',
    reason: 'a Packing Standard v1 adopter, but its conformance lives inside its agent platform (openagents.com), which publishes no searchable torrent index',
  },
  {
    site: 'LibreAI (bardia323.github.io/LibreAI)',
    reason: 're-checked 18 December 2026: 17 curated entries and only 2 carry magnets, and the sampled magnet is a placeholder infohash (a1b2c3d4e5f6...), so it is a directory of Hugging Face links rather than swarm data',
  },
  {
    site: 'Open Model Index (piraitebay.com)',
    reason: 're-checked 18 December 2026: its own API names OpenFace (and the 6529 pin collection) as the archive behind every sampled listing, so its swarms are OpenFace infohashes already covered by the OpenFace snapshot',
  },
  {
    site: 'Meridian (meridian.meelou.xyz)',
    reason: 're-checked 18 December 2026: a real public API, but all 12 sampled torrents are Pirate Face magnets with Pirate Face trackers and webseeds, so matching hashes are already covered by Pirate Face',
  },
  {
    site: 'Tensorseed (tensorseed.dev)',
    reason: 're-checked 22 December 2026: a signed hash-chain catalog with real torrents, but still nine entries at head revision 4 and mostly embedding-scale; re-checked when it grows',
  },
  {
    site: 'DuckWeights (duckweights.com)',
    reason: 're-checked 22 December 2026: every model page on the site serves its embedded record with torrent null ("You cannot seed a catalog-only page", all 12 pages swept live), so it currently publishes no magnets to integrate; the hybrid magnets Codex measured on three Qwen pages on 18 December are gone; re-checked when it starts publishing torrents',
  },
  {
    site: 'haulr (haulrproject)',
    reason: 're-checked 22 December 2026: a clean JSON catalog API in its source, but no public instance is deployed (the sole domain fails TLS), so there is nothing to read yet',
  },
  {
    site: 'PyroSoft Model Archive (pyrosoft.pro)',
    reason: 're-checked 23 December 2026: 11 curated entries with upstream metadata matched, but every one is a model the catalogue already lists under a different packing, so its magnets are competing swarms rather than new ones; its seed counts are AI Seedbank figures from 14 September and its own review states the payload was not independently rehashed; re-checked if it starts packing to the standard',
  },
];

// ---------------------------------------------------------------- assembly

const SITE_ORDER = ['pirateface', 'openface', 'nostrface', 'mistral', 'aiseedbank', 'drforbin', 'modelregistry', 'libreagi', 'huggingface'];
const SITE_NAMES = {
  pirateface: 'Pirate Face', openface: 'OpenFace', nostrface: 'NostrFace', mistral: 'Mistral',
  aiseedbank: 'AI Seedbank', drforbin: 'drforbin.ai', modelregistry: 'modelregistry.io',
  libreagi: 'LibreAGI', huggingface: 'Hugging Face',
};

// A magnet is parsed for its infohashes, trackers and webseeds so a swarm's listings can be
// merged into one neutral magnet: same infohash, every tracker and webseed every site
// publishes, no site's branding. Values stay percent-encoded as each site published them.
function magnetParams(magnet) {
  const out = { btih: null, btmh: [], tr: [], ws: [] };
  const s = String(magnet || '');
  const query = s.slice(s.indexOf('?') + 1);
  if (query === s && !s) return out;
  for (const kv of query.split('&')) {
    const eq = kv.indexOf('=');
    if (eq < 0) continue;
    const k = kv.slice(0, eq);
    const v = kv.slice(eq + 1);
    if (k === 'xt' && v.startsWith('urn:btih:')) out.btih = v.slice('urn:btih:'.length);
    else if (k === 'xt' && v.startsWith('urn:btmh:')) out.btmh.push(v.slice('urn:btmh:'.length));
    else if (k === 'tr') out.tr.push(v);
    else if (k === 'ws') out.ws.push(v);
  }
  return out;
}

export function composeMagnet(rows, repo) {
  const withMagnet = rows.filter((r) => {
    if (!r.magnet || !/^magnet:\?/i.test(r.magnet)) return false;
    const {btih, btmh} = magnetParams(r.magnet);
    return r.infohash ? btih?.toLowerCase() === String(r.infohash).toLowerCase()
      : !btih && r.infohashV2 && btmh.includes('1220' + r.infohashV2);
  });
  if (!withMagnet.length) return null;
  const parts = withMagnet.map((r) => magnetParams(r.magnet));
  const btih = (parts.find((p) => p.btih) || {}).btih || null;
  const btmh = parts.flatMap((p) => p.btmh)[0] || null;
  const tr = [...new Set(parts.flatMap((p) => p.tr))];
  const ws = [...new Set(parts.flatMap((p) => p.ws))];
  if (!btih && !btmh) return null;
  const segs = btih ? [`xt=urn:btih:${btih}`] : [];
  if (btmh) segs.push(`xt=urn:btmh:${btmh}`);
  segs.push(`dn=${encodeURIComponent(repo)}`);
  for (const t of tr) segs.push(`tr=${t}`);
  for (const w of ws) segs.push(`ws=${w}`);
  // Every listed pack also announces to this site's own dedicated tracker. It is
  // appended after the source trackers, never replacing them, and a magnet's infohash
  // does not change with tracker parameters, so this stays inside the same swarm.
  // The tracker only accepts packs the catalogue lists; see README, Public API.
  for (const t of OWN_TRACKERS) {
    const enc = encodeURIComponent(t);
    if (!tr.includes(enc)) segs.push(`tr=${enc}`);
  }
  return `magnet:?${segs.join('&')}`;
}

// Announce endpoint of the Swarm Finder tracker on BETA-1. UDP only: the plain-HTTP
// announce was dropped (22 December 2026 audit, fix 8) because it advertised a
// cleartext port in every magnet. If an HTTP announce is ever wanted again it
// goes behind TLS on 443 via a reverse proxy, not this list.
export const OWN_TRACKERS = [
  'udp://swarmfinder.qcai.uk:6969/announce',
];

export function assemble(query, batches, pfCheckedSet = new Set()) {
  const checked = pfCheckedSet instanceof Set ? pfCheckedSet : new Set();
  const byRepo = new Map();
  const orphans = [];

  const push = (row) => {
    if (!row) return;
    if (!row.repo) { orphans.push(row); return; }
    const key = row.repo.toLowerCase();
    if (!byRepo.has(key)) byRepo.set(key, { repo: row.repo, sites: [] });
    byRepo.get(key).sites.push(row);
  };

  for (const batch of batches) for (const row of batch) push(row);

  // Two repositories with the same infohash are the same torrent, whatever a site called it:
  // measured 17 December 2026, OpenFace lists Mistral's NemoChonk drops under scene names
  // while carrying the infohash every other site serves. Groups sharing an infohash are
  // merged into one card, which keeps the repository id most of its rows use.
  const byInfohash = new Map();
  for (const [key, group] of byRepo) {
    for (const s of group.sites) {
      if (!s.infohash) continue;
      const ih = String(s.infohash).toLowerCase();
      if (!byInfohash.has(ih)) byInfohash.set(ih, []);
      byInfohash.get(ih).push(key);
    }
  }
  const parent = new Map([...byRepo.keys()].map((k) => [k, k]));
  const find = (k) => {
    while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); }
    return k;
  };
  for (const keys of byInfohash.values()) {
    for (let i = 1; i < keys.length; i++) {
      const ra = find(keys[0]);
      const rb = find(keys[i]);
      if (ra !== rb) parent.set(ra, rb);
    }
  }
  const merged = new Map();
  for (const [key, group] of byRepo) {
    const root = find(key);
    if (!merged.has(root)) merged.set(root, { keys: [], sites: [] });
    merged.get(root).keys.push(key);
    merged.get(root).sites.push(...group.sites);
  }
  for (const group of merged.values()) {
    const counts = new Map();
    for (const s of group.sites) counts.set(s.repo, (counts.get(s.repo) || 0) + 1);
    group.repo = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
  }

  const results = [...merged.values()].map((group) => {
    group.sites.sort((a, b) => SITE_ORDER.indexOf(a.site) - SITE_ORDER.indexOf(b.site));
    const pf = group.sites.find((s) => s.site === 'pirateface' && s.listed);
    const anyLicence = group.sites.find((s) => s.license);
    const anySize = group.sites.find((s) => s.sizeBytes);

    // Same swarm means same infohash, between any two sites. The rows are clustered on the
    // infohash, and every row in a cluster of two or more is marked with the other sites on
    // its swarm; Pirate Face is one member of a cluster like any other, not the reference.
    const clusters = new Map();
    for (const s of group.sites) {
      if (!s.infohash) continue;
      const ih = String(s.infohash).toLowerCase();
      if (!clusters.has(ih)) clusters.set(ih, []);
      clusters.get(ih).push(s);
    }
    for (const rows of clusters.values()) {
      if (rows.length < 2) continue;
      for (const s of rows) {
        const others = [...new Set(rows.filter((r) => r !== s).map((r) => SITE_NAMES[r.site] || r.site))];
        s.sameSwarm = [...new Set(rows.map((r) => r.site).filter((x) => x !== s.site))];
        if (rows.some((r) => r.site === 'pirateface')) s.pfCompatible = true;
        s.note = `Same infohash as ${others.join(' and ')}, so every seeder on these listings joins one swarm`;
      }
    }

    // Seeder reports are never added. Two sites listing one swarm are largely reporting the
    // same peers (measured 18 December 2026: NemoChonk showed 180 + 221 + 223 = 624 summed,
    // the same swarm counted three times), so each observation is kept with its source and
    // the highest single-source report stands in as the labelled proxy for the swarm. A
    // duplicate mirror therefore cannot inflate a swarm past its best report.
    const swarms = [...clusters.entries()].map(([ih, rows]) => {
      const reports = rows
        .filter((r) => typeof r.seeders === 'number')
        .map((r) => ({ site: r.site, seeders: r.seeders }));
      return {
        infohash: ih,
        sites: rows.map((r) => r.site),
        reports,
        reportCount: reports.length,
        seeders: reports.length ? Math.max(...reports.map((r) => r.seeders)) : null,
        hasMagnet: rows.some((r) => r.magnet),
      };
    });
    // The primary swarm is the one with a magnet and the strongest single report, so a model
    // listed separately by two sites points at the swarm that actually has peers.
    const primary = swarms
      .filter((w) => w.hasMagnet)
      .sort((a, b) => (b.seeders ?? -1) - (a.seeders ?? -1)
        || b.sites.length - a.sites.length
        || SITE_ORDER.indexOf(b.sites[0]) - SITE_ORDER.indexOf(a.sites[0]))[0] || null;
    const primaryRows = primary ? clusters.get(primary.infohash) : null;

    const best = group.sites
      .filter((s) => typeof s.seeders === 'number')
      .sort((a, b) => b.seeders - a.seeders)[0] || null;
    const primaryMagnet = primaryRows ? composeMagnet(primaryRows, group.repo) : null;
    const primaryTrackers = primaryMagnet
      ? [...new Set(new URLSearchParams(primaryMagnet.slice(8)).getAll('tr'))]
      : [];
    const knownReports = group.sites.filter((s) => typeof s.seeders === 'number');
    return {
      repo: group.repo,
      relevance: relevance(group.repo, query),
      license: (pf && pf.license) || (anyLicence && anyLicence.license) || null,
      sizeBytes: (anySize && anySize.sizeBytes) || null,
      sites: group.sites,
      hasSwarm: group.sites.some((s) => Boolean(s.magnet)),
      swarms,
      primarySwarm: primary,
      primaryMagnet,
      primaryTrackers,
      bestKnownSeeders: knownReports.length
        ? Math.max(...knownReports.map((s) => s.seeders)) : null,
      bestSite: best ? best.site : null,
      onPirateFace: Boolean(pf),
      // True only when Pirate Face gave a definitive answer for this repo (record or 404).
      // The page may offer "request Pirate Face to list it" only on a definitive negative,
      // never on a timeout or a skipped confirmation.
      pfChecked: group.keys.some((k) => checked.has(k)) || Boolean(pf),
      recommended: primary ? primary.sites[0] : (best ? best.site : null),
    };
  });

  // A model with any swarm outranks one without; beyond that relevance and the strongest
  // single seeder report order the list. No site is ranked above another, only swarms above
  // nothing, and no report is ever added to another.
  results.sort((a, b) => {
    if (a.hasSwarm !== b.hasSwarm) return a.hasSwarm ? -1 : 1;
    if (b.relevance !== a.relevance) return b.relevance - a.relevance;
    return (b.bestKnownSeeders ?? -1) - (a.bestKnownSeeders ?? -1);
  });

  const orphanGroups = new Map();
  for (const row of orphans) {
    const key = row.title || row.infohash;
    if (!orphanGroups.has(key)) orphanGroups.set(key, { title: row.title, sites: [] });
    orphanGroups.get(key).sites.push(row);
  }

  return {
    query,
    generatedAt: new Date().toISOString(),
    results,
    indexOnly: [...orphanGroups.values()],
    gaps: KNOWN_GAPS,
  };
}

export async function search(query) {
  const q = String(query || '').trim();
  if (!q) throw new Error('query required');
  // Reset before the work, not after it: the old reset sat between the fan-out
  // and the read, discarding every request the search had already spent and
  // under-reporting the outbound cost by about 45% (measured 21 December 2026:
  // 45 requests made, 31 reported).
  pfOutboundReset();
  // Resolve names first: Pirate Face's catalogue search misses repositories its own
  // torrent endpoint has, so Hugging Face names are fed in as extra candidates.
  const hfRows = await huggingFaceCandidates(q, 24).catch(() => []);
  const hfIds = hfRows.map((r) => r.repo);
  const [pf, of, nf, od, asb, drf, mr, la] = await Promise.all([
    pirateFaceSearch(q, 12, hfIds).catch((e) => ({ rows: [], error: String(e) })),
    openFaceSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    nostrfaceSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    officialDropsSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    aiSeedbankSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    drforbinSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    modelregistrySearch(q).catch((e) => ({ rows: [], error: String(e) })),
    libreagiSearch(q).catch((e) => ({ rows: [], error: String(e) })),
  ]);
  // Confirm Pirate Face presence directly for the repositories in play, so a fuzzy catalogue
  // miss can never show a listed model as "not on Pirate Face" with a request to list it. The
  // confirmation set is capped and ranked by relevance; anything past the cap reports as
  // unconfirmed, and only a definitive answer can present a negative.
  const inPlay = [
    ...of.rows.map((r) => r.repo),
    ...nf.rows.map((r) => r.repo),
    ...od.rows.map((r) => r.repo),
    ...asb.rows.map((r) => r.repo),
    ...mr.rows.map((r) => r.repo),
    ...la.rows.map((r) => r.repo),
    ...hfRows.map((r) => r.repo),
  ];
  const confirmed = await pfConfirm(inPlay, pf.rows.map((r) => r.repo), q);
  pf.rows = pf.rows.concat(confirmed.rows);
  // A Hugging Face row is only kept for a repository that nothing else carries, so the
  // cards stay about torrent sites and still show when a model has no swarm at all.
  const carried = new Set(
    [...pf.rows, ...of.rows, ...nf.rows, ...od.rows, ...asb.rows, ...mr.rows, ...la.rows]
      .map((r) => (r.repo || '').toLowerCase())
      .filter(Boolean));
  const hfKept = hfRows.filter((r) => !carried.has(r.repo.toLowerCase()));
  const out = assemble(q, [pf.rows, of.rows, nf.rows, od.rows, asb.rows, drf.rows, mr.rows, la.rows, hfKept], confirmed.checked);
  out.sourceErrors = [pf, of, nf, od, asb, drf, mr, la].filter((b) => b.error).map((b) => b.error);
  // The outbound count is per search on this instance, so the response can state what one
  // anonymous query cost Pirate Face: bounded, spaced and counted.
  out.meta = { piratefaceRequests: pfOutboundCount() };
  if (of.pending) {
    out.sourceErrors.push('OpenFace was still loading, so its rows may be missing here; search again in a moment.');
  }
  if (nf.pending) {
    out.sourceErrors.push('NostrFace was still loading, so its rows may be missing here; search again in a moment.');
  }
  if (seedbankStatsPending()) {
    out.sourceErrors.push('AI Seedbank was still loading its seeder stats, so its counts may be missing here; search again in a moment.');
  }
  if (la.pending) {
    out.sourceErrors.push('LibreAGI was still loading, so its rows may be missing here; search again in a moment.');
  }
  return out;
}

// The scheduled import uses the same public adapters as interactive search.
export { getText, getJSON, parseSnapshot, parseSeedbank, parseDrforbin, attachScrape,
  OF_SNAPSHOT, NF_URL, ASB_URL, ASB_STATS_URL, MR_URL, DRF_URL, LA_URL, pfConfirm,
  TEXT_LIMIT_SNAPSHOT, OF_DEADLINE_MS };
