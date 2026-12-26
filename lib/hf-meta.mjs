// Hugging Face metadata enrichment. The catalogue's own sources publish what a
// torrent site knows; when none of a model's packs carries a quantisation, size
// or licence, the model row shows Unknown. Measured 21 December 2026: quant
// unknown on 3278 of 3753 models, size on 558, licence on 131. The model
// repository itself is the remaining source of truth: its weight files name
// the quantisation (GGUF tags) or its safetensors carry the dtype, its file
// sizes give the pack size, its card names the licence. Sampled then: 23 of 25
// unknown-quant models resolved from the HF API, 12 of 12 unknown sizes.
//
// Discipline, same as the rest of the refresher:
// - Only unambiguous facts are filled. A repo with several different
//   quantisation tags in its filenames gets nothing: which file this torrent
//   holds cannot be known from here. A size is only taken when the repo has a
//   single weight file, for the same reason.
// - Every fact is cached per repo with its timestamp and only re-checked after
//   a week (a day for a failure), so the steady state costs a handful of
//   requests per cycle, not thousands. A model whose packs now carry every
//   field drops its bookkeeping row entirely.
// - The batch is capped per cycle, so a cold start fills over a day of
//   15-minute cycles instead of bursting the API.
// - Filled rows are marked hfMeta so a reader can tell an enriched field from a
//   source-published one.
import { getJSON, getText, mapLimit, extractQuantTag } from './sources.mjs';

const MINUTE = 60000;
const DAY = 86400000;
const FRESH_MS = 7 * DAY;
const FAILED_FRESH_MS = DAY;
// Measured 22 December 2026: one HF fetch takes about 1.2 seconds at
// concurrency 3, so 200 fits comfortably inside a 15-minute cycle (about 80
// seconds of fetching). At 40 a cold start over ~3000 unknown-quant models
// took more than a day, which left the catalogue's most-seeded models
// unlabelled while the queue ground through the alphabet.
export const BATCH = 200;
export const MAX_CONSECUTIVE_FAILURES = 10;
const CONCURRENCY = 3;
const TIMEOUT_MS = 15000;
// The same floor the catalogue applies to its own sizes: under this is a stub
// or junk pack, not a model, and must stay unknown rather than display kilobytes.
const MIN_MODEL_BYTES = 1048576;
const WEIGHT = /\.(safetensors|gguf|ggml|bin|pt|ckpt|onnx)$/i;
// Quantisation tags as they appear in weight filenames: Q4_K_M, IQ4_XS, Q8_0,
// F16, BF16, MXFP4, AWQ, GPTQ, EXL2, 3.0bpw. Anchored on a separator so a name
// like Qwen4 can never read as a quant; the lookahead includes the slash so a
// tag inside a leading directory ("UD-Q6_K_XL/model-...gguf") keeps its full
// name instead of truncating at the path boundary.
// Quantisation tag regex lives in lib/sources.mjs (extractQuantTag) so feed parsers and HF enrichment share one vocabulary.
// 'other' is HF's placeholder, not a licence anyone can look up.
const UNUSABLE_LICENSE = /^(other|none|null)$/i;
// config.json torch_dtype values mapped onto the quant vocabulary the
// catalogue already uses. Measured on a sample 22 December 2026: this fills
// about 2 in 7 of the models left unknown after the filename and safetensors
// passes, at one extra request per still-unknown repo.
const TORCH_DTYPE = { float32: 'F32', float: 'F32', float16: 'F16', bfloat16: 'BF16' };

export function dtypeFromTorch(value) {
  const name = String(value || '').toLowerCase();
  if (TORCH_DTYPE[name]) return TORCH_DTYPE[name];
  if (/^float8/.test(name)) return 'FP8';
  return null;
}

export function deriveQuant(filenames = [], parameters = null) {
  // Filename tags first: a GGUF-style repo states its own quantisation.
  const tags = new Set();
  for (const name of filenames) {
    const tag = extractQuantTag(name);
    if (tag) tags.add(tag.toUpperCase());
  }
  if (tags.size === 1) return [...tags][0];
  if (tags.size > 1) return null; // several quants in one repo: not this torrent's to claim
  // Otherwise the safetensors dtype is the quantisation: BF16, F32 and friends.
  if (parameters && typeof parameters === 'object') {
    const dtypes = Object.entries(parameters)
      .filter(([, n]) => Number.isFinite(n) && n > 0)
      .sort((a, b) => b[1] - a[1]);
    if (dtypes.length) return dtypes[0][0]; // the dominant dtype carries the weights
  }
  return null;
}

export function deriveSize(siblings = []) {
  const weights = siblings.filter(s => WEIGHT.test(s.rfilename) && Number.isFinite(s.size));
  // One weight file means the repo size is the file size; more than one and the
  // torrent may hold only some of them, so no honest total exists here.
  if (weights.length !== 1) return null;
  const total = weights[0].size;
  return total >= MIN_MODEL_BYTES ? total : null;
}

export function deriveLicense(cardData = null) {
  const license = cardData && typeof cardData === 'object' ? cardData.license : null;
  const clean = typeof license === 'string' ? license.trim() : '';
  return clean && !UNUSABLE_LICENSE.test(clean) ? clean : null;
}

export async function fetchMeta(repo) {
  const path = String(repo).split('/').map(encodeURIComponent).join('/');
  const info = await getJSON(`https://huggingface.co/api/models/${path}?blobs=true`, TIMEOUT_MS);
  if (!info || typeof info !== 'object' || !Array.isArray(info.siblings)) throw Error('bad model info');
  const siblings = info.siblings.map(s => ({ rfilename: String(s.rfilename || ''), size: Number.isFinite(s.size) ? s.size : null }));
  const weights = siblings.filter(s => WEIGHT.test(s.rfilename)).map(s => s.rfilename);
  const parameters = info.safetensors && typeof info.safetensors === 'object' ? info.safetensors.parameters : null;
  let quant = deriveQuant(weights, parameters);
  if (!quant) {
    // Last resort, one extra request per still-unknown repo: transformers
    // checkpoints declare their storage dtype in config.json. A repo with no
    // config.json, or one without torch_dtype, stays unknown.
    const text = await getText(`https://huggingface.co/${path}/raw/main/config.json`, TIMEOUT_MS).catch(() => null);
    if (text) {
      try { quant = dtypeFromTorch(JSON.parse(text).torch_dtype); } catch { /* not a config.json */ }
    }
  }
  return {
    quant,
    sizeBytes: deriveSize(siblings),
    license: deriveLicense(info.cardData),
    revision: typeof info.sha === 'string' ? info.sha : null,
  };
}

// Bookkeeping rows live in the snapshot as their own feed (like worthsaving)
// and never enter the listings: the catalogue filters the feed by name.
// A failed fetch is retried daily for a week, then weekly, so repositories that
// vanished from Hugging Face stop eating the cycle budget. The failure never
// discards the facts measured while the repository existed.
const retryAfter = entry => entry.failed
  ? ((entry.fails || 0) >= 7 ? FRESH_MS : FAILED_FRESH_MS) : FRESH_MS;

export function hfMetaRow(entry) {
  return { site: 'hfmeta', repo: entry.repo, quant: entry.quant || null,
    sizeBytes: entry.sizeBytes ?? null, license: entry.license || null,
    revision: entry.revision || null, at: entry.at, failed: entry.failed || false,
    fails: entry.fails || 0,
    // Revision-pass facts (see reviseRows): a bundle's shape, and the
    // quant-tagged weight files a single-file pack can be matched to by size.
    bundle: entry.bundle ?? null, weights: entry.weights ?? null };
}

function applyToRows(feeds, cached) {
  for (const [site, feed] of Object.entries(feeds)) {
    if (site === 'worthsaving' || site === 'hfmeta' || site === 'family') continue;
    for (const row of feed.rows || []) {
      const entry = row.repo && cached.get(row.repo);
      // Facts apply even when the latest re-fetch failed: a repository deleted
      // from Hugging Face keeps the labels measured while it existed.
      if (!entry) continue;
      let filled = false;
      if (entry.quant && !row.quant) { row.quant = entry.quant; filled = true; }
      if (entry.sizeBytes != null && row.sizeBytes == null) { row.sizeBytes = entry.sizeBytes; filled = true; }
      if (entry.license && !row.license) { row.license = entry.license; filled = true; }
      if (filled) row.hfMeta = true;
    }
  }
}

// feeds: the refresh cycle's assembled feeds. previous: the last hfmeta feed.
// fetcher: injectable for tests.
export async function enrichRows(feeds, previous = {}, fetcher = fetchMeta, limit = null, { maxConsecutiveFailures = MAX_CONSECUTIVE_FAILURES } = {}) {
  const attemptedAt = Date.now();
  const cached = new Map((previous.rows || []).filter(r => r && r.repo).map(r => [r.repo, r]));
  // What each model still lacks across every pack that carries it.
  const needs = new Map();
  for (const [site, feed] of Object.entries(feeds)) {
    if (site === 'worthsaving' || site === 'hfmeta' || site === 'family') continue;
    for (const row of feed.rows || []) {
      if (!row?.repo || !String(row.repo).includes('/')) continue;
      const agg = needs.get(row.repo) || { quant: false, sizeBytes: false, license: false, seeders: 0 };
      if (row.quant) agg.quant = true;
      if (row.sizeBytes != null) agg.sizeBytes = true;
      if (row.license) agg.license = true;
      if (Number.isFinite(row.seeders) && row.seeders > agg.seeders) agg.seeders = row.seeders;
      needs.set(row.repo, agg);
    }
  }
  const todo = [];
  for (const [repo, has] of needs) {
    if (has.quant && has.sizeBytes && has.license) { cached.delete(repo); continue; }
    const entry = cached.get(repo);
    if (entry && attemptedAt - entry.at < retryAfter(entry)) continue;
    todo.push({ repo, seeders: has.seeders });
  }
  // The swarms people actually use fill first: the best-seeded repos lead the
  // queue, so a cold start labels the flagship models in the first cycles
  // instead of working through the feeds alphabetically (measured 22 December
  // 2026: Qwen/Qwen4-35B-A3B sat unlabelled behind 2900 alphabetical entries
  // with 165 seeders).
  todo.sort((a, b) => b.seeders - a.seeders);
  const batch = todo.slice(0, limit ?? BATCH).map(t => t.repo);
  let checked = 0;
  let consecutiveFailures = 0;
  let stoppedEarly = false;
  await mapLimit(batch, CONCURRENCY, async (repo) => {
    if (stoppedEarly) return;
    checked++;
    const meta = await fetcher(repo).catch(() => null);
    const prior = cached.get(repo);
    // A failed re-fetch keeps the last good facts; a repository deleted from
    // Hugging Face keeps its labels instead of reverting to unknown.
    if (meta) {
      consecutiveFailures = 0;
      cached.set(repo, { ...prior, repo, ...meta, at: Date.now(), failed: false, fails: 0 });
    } else {
      consecutiveFailures++;
      if (maxConsecutiveFailures > 0 && consecutiveFailures >= maxConsecutiveFailures) stoppedEarly = true;
      cached.set(repo, { ...prior, repo, at: Date.now(), failed: true, fails: (prior?.fails || 0) + 1 });
    }
  });
  applyToRows(feeds, cached);
  return {
    rows: [...cached.values()].map(hfMetaRow),
    attemptedAt, fetchedAt: Date.now(), failed: false,
    partial: todo.length > checked,
    stoppedEarly,
    checked, pending: Math.max(0, todo.length - checked),
  };
}

// The revision pass. A torrent row carries the exact Hugging Face commit it
// was cut from, and the HF API serves the repository tree AT that commit.
// That tree pins what the pack holds where the model-level pass above cannot:
// a single quantisation tag in the tree, a dominant dtype at that revision, a
// single weight file matched to the pack by its exact byte size, or the whole
// repository (a bundle of every quantisation it offers). Measured 22 December
// 2026 on a live 60-pair sample of still-unlabelled packs: 6 bundles, 2
// single-quant revisions, 36 revision-pinned dtypes, 0 fetch failures.
// Entries ride the same hfmeta feed under the key "repo@sha", cached a week
// like every other fact, budgeted per cycle, best-seeded first.
const REV_KEY = (repo, revision) => `${String(repo)}@${String(revision)}`;

export function deriveRevMeta(info) {
  const sib = (Array.isArray(info?.siblings) ? info.siblings : [])
    .map(s => ({ name: String(s?.rfilename || ''), size: Number.isFinite(s?.size) ? s.size : null }));
  const tags = new Set();
  const weights = [];
  for (const s of sib) {
    const tag = extractQuantTag(s.name);
    if (!tag) continue;
    tags.add(tag.toUpperCase());
    if (WEIGHT.test(s.name) && s.size != null) weights.push({ quant: tag.toUpperCase(), sizeBytes: s.size });
  }
  const params = info?.safetensors?.parameters;
  let quant = null;
  if (tags.size === 1) quant = [...tags][0];
  else if (!tags.size && params && typeof params === 'object') {
    const top = Object.entries(params).filter(([, n]) => Number.isFinite(n) && n > 0).sort((a, b) => b[1] - a[1])[0];
    if (top) quant = top[0];
  }
  const total = sib.reduce((n, s) => n + (s.size || 0), 0);
  return {
    quant,
    // The cache carries per-revision facts, not answers: a single-file pack
    // names its quant by matching its byte size, and a whole-repo bundle
    // matches the tree's file count and total. Both tests are per pack.
    weights: tags.size > 1 ? weights.slice(0, 24) : [],
    bundle: tags.size > 1 ? { files: sib.length, bytes: total, quants: tags.size } : null,
  };
}

export async function fetchRev(repo, revision) {
  const path = String(repo).split('/').map(encodeURIComponent).join('/');
  const info = await getJSON(`https://huggingface.co/api/models/${path}/revision/${encodeURIComponent(revision)}?blobs=true`, TIMEOUT_MS);
  if (!info || typeof info !== 'object' || !Array.isArray(info.siblings)) throw Error('bad revision info');
  return deriveRevMeta(info);
}

function applyRevToRows(feeds, cached) {
  for (const [site, feed] of Object.entries(feeds)) {
    if (site === 'worthsaving' || site === 'hfmeta' || site === 'family') continue;
    for (const row of feed.rows || []) {
      if (!row?.repo || !row.revision || row.quant) continue;
      const entry = cached.get(REV_KEY(row.repo, row.revision));
      if (!entry) continue;
      // Facts apply even when the latest re-fetch failed: a revision that
      // vanished from Hugging Face keeps what was measured while it existed.
      if (entry.quant) { row.quant = entry.quant; row.hfMeta = true; continue; }
      const hit = (entry.weights || []).find(w => w.sizeBytes === row.sizeBytes);
      if (hit) { row.quant = hit.quant; row.hfMeta = true; continue; }
      const b = entry.bundle;
      if (b && row.fileCount === b.files && row.sizeBytes === b.bytes) {
        row.quantBundle = b.quants; row.hfMeta = true;
      }
    }
  }
}

// previous: the whole hfmeta feed, model entries and revision entries alike.
// Returns the combined feed so both passes persist in one bookkeeping feed.
export async function reviseRows(feeds, previous = {}, fetcher = fetchRev, limit = null, { maxConsecutiveFailures = MAX_CONSECUTIVE_FAILURES } = {}) {
  const attemptedAt = Date.now();
  const modelRows = (previous.rows || []).filter(r => r && r.repo && !String(r.repo).includes('@'));
  const cached = new Map((previous.rows || [])
    .filter(r => r && r.repo && String(r.repo).includes('@'))
    .map(r => [r.repo, r]));
  const pairs = new Map();
  for (const [site, feed] of Object.entries(feeds)) {
    if (site === 'worthsaving' || site === 'hfmeta' || site === 'family') continue;
    for (const row of feed.rows || []) {
      if (!row?.repo || !row.revision || row.quant) continue;
      const key = REV_KEY(row.repo, row.revision);
      const agg = pairs.get(key) || { repo: row.repo, revision: row.revision, seeders: 0 };
      if (Number.isFinite(row.seeders) && row.seeders > agg.seeders) agg.seeders = row.seeders;
      pairs.set(key, agg);
    }
  }
  const todo = [];
  for (const [key, p] of pairs) {
    // Pairs no longer in the catalogue drop out of the cache entirely.
    const entry = cached.get(key);
    if (entry && attemptedAt - entry.at < retryAfter(entry)) continue;
    todo.push(p);
  }
  todo.sort((a, b) => b.seeders - a.seeders);
  const batch = todo.slice(0, limit ?? BATCH);
  let checked = 0;
  let consecutiveFailures = 0;
  let stoppedEarly = false;
  await mapLimit(batch, CONCURRENCY, async (p) => {
    if (stoppedEarly) return;
    checked++;
    const meta = await fetcher(p.repo, p.revision).catch(() => null);
    const key = REV_KEY(p.repo, p.revision);
    const prior = cached.get(key);
    // Same persistence rule as the model pass: a failed re-fetch keeps the
    // tree facts measured while the revision existed.
    if (meta) {
      consecutiveFailures = 0;
      cached.set(key, { ...prior, repo: key, revision: p.revision, ...meta, at: Date.now(), failed: false, fails: 0 });
    } else {
      consecutiveFailures++;
      if (maxConsecutiveFailures > 0 && consecutiveFailures >= maxConsecutiveFailures) stoppedEarly = true;
      cached.set(key, { ...prior, repo: key, revision: p.revision, at: Date.now(), failed: true, fails: (prior?.fails || 0) + 1 });
    }
  });
  applyRevToRows(feeds, cached);
  return {
    rows: [...modelRows, ...[...cached.values()].map(hfMetaRow)],
    attemptedAt, fetchedAt: Date.now(), failed: false,
    partial: todo.length > checked,
    stoppedEarly,
    checked, pending: Math.max(0, todo.length - checked),
  };
}
