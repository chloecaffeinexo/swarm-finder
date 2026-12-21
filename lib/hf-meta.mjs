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
import { getJSON, mapLimit } from './sources.mjs';

const MINUTE = 60000;
const DAY = 86400000;
const FRESH_MS = 7 * DAY;
const FAILED_FRESH_MS = DAY;
const BATCH = 40;
const CONCURRENCY = 3;
const TIMEOUT_MS = 15000;
// The same floor the catalogue applies to its own sizes: under this is a stub
// or junk pack, not a model, and must stay unknown rather than display kilobytes.
const MIN_MODEL_BYTES = 1048576;
const WEIGHT = /\.(safetensors|gguf|ggml|bin|pt|ckpt|onnx)$/i;
// Quantisation tags as they appear in weight filenames: Q4_K_M, IQ4_XS, Q8_0,
// F16, BF16, MXFP4, AWQ, GPTQ, EXL2, 3.0bpw. Anchored on a separator so a name
// like Qwen4 can never read as a quant.
const TAG = /(?:^|[-_.])(IQ[1-6](?:_[A-Z0-9_]{1,6})?|Q[1-8](?:_[A-Z0-9_]{1,6})?|F16|F32|BF16|FP16|FP8|MXFP[0-9]|AWQ|GPTQ|EXL2|[0-9](?:\.[0-9])?BPW)(?=[-_.]|$)/i;
// 'other' is HF's placeholder, not a licence anyone can look up.
const UNUSABLE_LICENSE = /^(other|none|null)$/i;

export function deriveQuant(filenames = [], parameters = null) {
  // Filename tags first: a GGUF-style repo states its own quantisation.
  const tags = new Set();
  for (const name of filenames) {
    const tag = TAG.exec(String(name))?.[1];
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
  return {
    quant: deriveQuant(weights, parameters),
    sizeBytes: deriveSize(siblings),
    license: deriveLicense(info.cardData),
    revision: typeof info.sha === 'string' ? info.sha : null,
  };
}

// Bookkeeping rows live in the snapshot as their own feed (like worthsaving)
// and never enter the listings: the catalogue filters the feed by name.
export function hfMetaRow(entry) {
  return { site: 'hfmeta', repo: entry.repo, quant: entry.quant || null,
    sizeBytes: entry.sizeBytes ?? null, license: entry.license || null,
    revision: entry.revision || null, at: entry.at, failed: entry.failed || false };
}

function applyToRows(feeds, cached) {
  for (const [site, feed] of Object.entries(feeds)) {
    if (site === 'worthsaving' || site === 'hfmeta') continue;
    for (const row of feed.rows || []) {
      const entry = row.repo && cached.get(row.repo);
      if (!entry || entry.failed) continue;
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
export async function enrichRows(feeds, previous = {}, fetcher = fetchMeta) {
  const attemptedAt = Date.now();
  const cached = new Map((previous.rows || []).filter(r => r && r.repo).map(r => [r.repo, r]));
  // What each model still lacks across every pack that carries it.
  const needs = new Map();
  for (const [site, feed] of Object.entries(feeds)) {
    if (site === 'worthsaving' || site === 'hfmeta') continue;
    for (const row of feed.rows || []) {
      if (!row?.repo || !String(row.repo).includes('/')) continue;
      const agg = needs.get(row.repo) || { quant: false, sizeBytes: false, license: false };
      if (row.quant) agg.quant = true;
      if (row.sizeBytes != null) agg.sizeBytes = true;
      if (row.license) agg.license = true;
      needs.set(row.repo, agg);
    }
  }
  const todo = [];
  for (const [repo, has] of needs) {
    if (has.quant && has.sizeBytes && has.license) { cached.delete(repo); continue; }
    const entry = cached.get(repo);
    if (entry && attemptedAt - entry.at < (entry.failed ? FAILED_FRESH_MS : FRESH_MS)) continue;
    todo.push(repo);
  }
  const batch = todo.slice(0, BATCH);
  await mapLimit(batch, CONCURRENCY, async (repo) => {
    const meta = await fetcher(repo).catch(() => null);
    cached.set(repo, meta ? { repo, ...meta, at: Date.now() } : { repo, at: Date.now(), failed: true });
  });
  applyToRows(feeds, cached);
  return {
    rows: [...cached.values()].map(hfMetaRow),
    attemptedAt, fetchedAt: Date.now(), failed: false, partial: todo.length > batch.length,
    checked: batch.length, pending: Math.max(0, todo.length - batch.length),
  };
}
