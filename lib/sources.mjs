// Swarm Finder - cross-site torrent availability lookup for open-weight models.
//
// Every function here collects what a site publishes and returns it in one shape:
//   { site, repo, title, license, sizeBytes, magnet, infohash, seeders, leechers,
//     listed, url, pfCompatible, note }
//
// Design rule: never invent a number. If a site does not publish seeder counts for a
// listing, seeders is null and the UI says so.

const UA = 'swarm-finder/0.2 (open-weight torrent availability checker)';
// Per-call budget. The deployment's function limit (vercel.json maxDuration) is 30s and the
// assembly fan-out runs several batches, so one hung upstream must fail fast here and let the
// search return partial results rather than eat the whole function. Long downloads (the
// OpenFace and NostrFace catalogs) pass their own larger timeouts explicitly.
const TIMEOUT_MS = 8000;

async function getJSON(url, timeoutMs = TIMEOUT_MS, extraHeaders = null) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json', ...(extraHeaders || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  try { return await res.json(); } catch { return null; }
}

async function getText(url, timeoutMs = TIMEOUT_MS) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  return await res.text();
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
  if (toks.length && toks.every((t) => r.includes(t))) return 20;
  return 10;
}

// A query like "qwen next" is two tokens, not one string. Sites index names differently
// and Pirate Face's own search returns nothing at all for a query with a space in it, so
// every source matches on all tokens appearing anywhere in the name, in any order.
export function tokens(query) {
  return String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
}

export function matches(name, query) {
  const n = String(name || '').toLowerCase();
  if (!n) return false;
  const whole = String(query || '').toLowerCase().trim();
  if (whole && n.includes(whole)) return true;
  const toks = tokens(query);
  return toks.length > 0 && toks.every((t) => n.includes(t));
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
// A Pirate Face community API key, held only in the deployment's environment (never in the
// repository or the page). It is used for one thing: when Pirate Face withholds a magnet behind a
// licence gate, the request is repeated with accept_terms and this key as a bearer token, so the
// magnet is shown instead of a note. Without it the tool still works and names the gate.
const PF_KEY = process.env.PIRATEFACE_API_KEY || '';
export async function pfLookup(repo) {
  const key = String(repo || '').toLowerCase();
  const hit = pfCache.get(key);
  if (hit && Date.now() - hit.at < PF_TTL_MS) return hit.row;
  const row = await pfFetch(repo);
  if (pfCache.size > 4000) pfCache.clear();
  pfCache.set(key, { at: Date.now(), row });
  return row;
}

async function pfFetch(repo) {
  const base = `https://pirateface.co/api/torrents?repo=${encodeURIComponent(repo)}`;
  let t = await getJSON(base);
  if (!t) return null;
  // A record can be approved on Pirate Face with its magnet withheld behind a licence gate. The
  // Gemma models do exactly this (measured 12 December 2026): the API answers 200 with the file
  // list, a `terms` object and an error telling the client to send accept_terms=gemma. Passing the
  // gate needs a signed-in community key, so when the deployment holds one (PF_KEY) the request is
  // repeated with accept_terms and that key, and the magnet is shown. The model reads as listed
  // either way, and with no key the gate is named rather than hidden.
  const licence = (!t.infohash && t.terms && t.error) ? (t.terms.name || null) : null;
  let gated = Boolean(licence);
  if (gated && PF_KEY) {
    const accepted = await getJSON(
      `${base}&accept_terms=${encodeURIComponent(t.terms.id)}`, TIMEOUT_MS,
      { authorization: `Bearer ${PF_KEY}` });
    if (accepted && accepted.infohash) { t = accepted; gated = false; }
  }
  const listed = Boolean(t.infohash) || gated;
  return {
    site: 'pirateface',
    repo,
    title: repo,
    license: t.license || null,
    sizeBytes: t.sizeBytes ? Number(t.sizeBytes) : null,
    magnet: t.magnet || null,
    infohash: t.infohash || null,
    seeders: listed ? (t.seeders ?? null) : null,
    leechers: listed ? (t.leechers ?? null) : null,
    revision: t.revision || null,
    fileCount: Array.isArray(t.files) ? t.files.length : null,
    listed,
    gated,
    termsName: gated ? (t.terms.name || null) : null,
    url: `https://pirateface.co/${repo}`,
    pfCompatible: true,
    note: t.infohash
      ? (licence ? `Magnet from Pirate Face, released under the ${licence}` : null)
      : (gated
        ? `On Pirate Face, magnet withheld until the ${licence || 'licence'} is accepted there`
        : 'Pirate Face mirrors this repo but no torrent is listed yet'),
  };
}

// The catalogue search is fuzzy and, measured 12 December 2026, misses repositories the torrent
// endpoint holds: Qwen/Qwen4-35B-A3B is approved on Pirate Face with a magnet, yet a search for
// "qwen 4 35b" put neither a catalogue hit nor a Hugging Face name for it into the candidate
// list, so the tool showed it as "not on Pirate Face" and offered to request it. Presence on
// Pirate Face is the one fact the page must never get wrong, so every repository in play is
// confirmed against the per-repo torrent endpoint, which is authoritative: 404 means Pirate Face
// does not have it, and a record with an infohash means it does.
async function pfConfirm(repos, alreadyFound) {
  const seen = new Set((alreadyFound || []).map((r) => String(r || '').toLowerCase()));
  const todo = [];
  for (const repo of repos) {
    const id = String(repo || '');
    // The endpoint wants an author/model id; a bare name is answered 400, so skip those.
    if (!id.includes('/') || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    todo.push(id);
  }
  const out = [];
  const CONCURRENCY = 8;
  for (let i = 0; i < todo.length; i += CONCURRENCY) {
    const slice = todo.slice(i, i + CONCURRENCY);
    const got = await Promise.all(slice.map((r) => pfLookup(r).catch(() => null)));
    for (const row of got) if (row) out.push(row);
  }
  return out;
}

// Hugging Face is the canonical name for a model, and its search handles multi-word
// queries and partial names, so it is used as a name resolver only. The rows it produces
// carry no seeder information and exist so a model that no torrent site carries at all
// still appears, labelled as files only.
export async function huggingFaceCandidates(q, limit = 20) {
  const url = `https://huggingface.co/api/models?search=${encodeURIComponent(q)}`
    + `&limit=${limit}&sort=downloads&direction=-1`;
  const hits = await getJSON(url);
  if (!Array.isArray(hits)) return [];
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
    const hits = await getJSON(`https://pirateface.co/api/catalog/search?q=${encodeURIComponent(term)}`);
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
  const CONCURRENCY = 6;
  for (let i = 0; i < top.length; i += CONCURRENCY) {
    const batch = top.slice(i, i + CONCURRENCY);
    const got = await Promise.all(batch.map((h) => pfLookup(h.repoId).catch(() => null)));
    got.forEach((row, n) => {
      if (!row) return;
      row.license = row.license || batch[n].license || null;
      row.sizeBytes = row.sizeBytes ?? (batch[n].sizeBytes ? Number(batch[n].sizeBytes) : null);
      rows.push(row);
    });
  }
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
        text = await getText(OF_SNAPSHOT, 180000).catch(() => null);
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
  return {
    site: 'openface',
    repo: m.repo_id,
    title: m.repo_id,
    license: m.license || null,
    sizeBytes: m.total_size_bytes ?? null,
    magnet: m.magnet_uri || null,
    infohash: m.infohash_v1 || null,
    infohashV2: m.infohash_v2 || null,
    seeders: seeders === null ? null : Number(seeders),
    leechers: entry.tracker_leechers === null || entry.tracker_leechers === undefined
      ? null : Number(entry.tracker_leechers),
    pieceLength: m.piece_length ?? null,
    fileCount: entry.file_count ?? (Array.isArray(m.files) ? m.files.length : null),
    tier: m.tier ?? null,
    listed: Boolean(m.infohash_v1 || m.infohash_v2),
    url: 'https://openface.co/',
    pfCompatible: false,
    note: 'OpenFace packs to the Packing Standard at its own revision, so its infohash differs until the revisions line up; where it matches another listing, the row reads same swarm',
  };
}

export async function openFaceSearch(q, limit = 25) {
  const rows = await openFaceCatalog();
  return {
    pending: ofPending,
    rows: rows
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
      note: 'AI Seedbank packs its own torrent and does not publish seeder counts per listing',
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
  return {
    rows: rows
      .filter((r) => matches(r.repo, q) || matches(r.title, q))
      .sort((a, b) => relevance(b.repo, q) - relevance(a.repo, q))
      .slice(0, limit),
  };
}

// ---------------------------------------------------------------- drforbin.ai

// Small index, server rendered, magnets in a data-copy attribute.
const DRF_URL = 'https://drforbin.ai';
let drfCache = null;

function parseDrforbin(html) {
  const rows = [];
  const re = /class="js-copy[^"]*"\s+data-copy="(magnet:\?xt=urn:btih:([0-9a-fA-F]{40})[^"]*)"/g;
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
      license: null,
      sizeBytes: null,
      magnet,
      infohash: ih,
      seeders: null,
      leechers: null,
      listed: true,
      url: DRF_URL,
      pfCompatible: false,
      note: 'drforbin.ai indexes only and publishes no seeder count',
      date: date ? date[1] : null,
    });
  }
  return rows;
}

export async function drforbinSearch(q, limit = 25) {
  if (!drfCache || Date.now() - drfCache.at > ASB_TTL_MS) {
    const html = await getText(DRF_URL);
    if (html) drfCache = { at: Date.now(), rows: parseDrforbin(html) };
  }
  const all = drfCache ? drfCache.rows : [];
  return { rows: all.filter((r) => matches(r.title, q)).slice(0, limit) };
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

function parseNostrface(doc) {
  // A repo can appear as several revisions; keep the most-seeded one so the card has one row.
  const best = new Map();
  for (const a of (Array.isArray(doc.archives) ? doc.archives : [])) {
    if (!a || a.type !== 'model' || !a.modelId || !a.infoHashHex) continue;
    const prev = best.get(a.modelId);
    const s = (x) => (Number.isFinite(x && x.seeders) ? x.seeders : -1);
    if (!prev || s(a) > s(prev)) best.set(a.modelId, a);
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
export const KNOWN_GAPS = [
  {
    site: 'modelregistry.io',
    reason: 'listing is rendered in the browser and the page source carries no magnet or infohash, so there is nothing to read without a headless browser',
  },
  {
    site: 'modeltorrent.org',
    reason: 'evaluated 17 December 2026: its catalog.json is machine-readable but holds seven demo-scale entries (its own "tiny-safetensors" and friends), so there is nothing worth indexing yet; re-checked when it grows',
  },
  {
    site: 'ModelSwarm',
    reason: 'not queried separately: it publishes Pirate Face magnets unchanged, so it shares the Pirate Face swarm and appears as a mirror row when a PF listing exists',
  },
  {
    site: 'LibreAGI',
    reason: 'private tracker, members only, so its torrents cannot be joined from outside',
  },
  {
    site: 'XBToshi',
    reason: 'a Packing Standard v1 adopter, but it publishes no model catalog: it is no-KYC payments infrastructure (kyc.rip), so there is nothing here to search',
  },
  {
    site: 'OpenAgents',
    reason: 'a Packing Standard v1 adopter, but its conformance lives inside its agent platform (openagents.com), which publishes no searchable torrent index',
  },
];

// ---------------------------------------------------------------- assembly

const SITE_ORDER = ['pirateface', 'openface', 'nostrface', 'mistral', 'aiseedbank', 'drforbin', 'huggingface'];
const SITE_NAMES = {
  pirateface: 'Pirate Face', openface: 'OpenFace', nostrface: 'NostrFace', mistral: 'Mistral',
  aiseedbank: 'AI Seedbank', drforbin: 'drforbin.ai', huggingface: 'Hugging Face',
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

function composeMagnet(rows, repo) {
  const withMagnet = rows.filter((r) => r.magnet);
  if (!withMagnet.length) return null;
  const parts = withMagnet.map((r) => magnetParams(r.magnet));
  const btih = (parts.find((p) => p.btih) || {}).btih || null;
  if (!btih) return null;
  const btmh = parts.flatMap((p) => p.btmh)[0] || null;
  const tr = [...new Set(parts.flatMap((p) => p.tr))];
  const ws = [...new Set(parts.flatMap((p) => p.ws))];
  const segs = [`xt=urn:btih:${btih}`];
  if (btmh) segs.push(`xt=urn:btmh:${btmh}`);
  segs.push(`dn=${encodeURIComponent(repo)}`);
  for (const t of tr) segs.push(`tr=${t}`);
  for (const w of ws) segs.push(`ws=${w}`);
  return `magnet:?${segs.join('&')}`;
}

export function assemble(query, batches) {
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
    if (!merged.has(root)) merged.set(root, { repo: null, sites: [] });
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

    const swarms = [...clusters.entries()].map(([ih, rows]) => ({
      infohash: ih,
      sites: rows.map((r) => r.site),
      seeders: rows.reduce((n, r) => n + (typeof r.seeders === 'number' ? r.seeders : 0), 0),
      hasMagnet: rows.some((r) => r.magnet),
    }));
    // The primary swarm is the one with a magnet and the most known seeders, so a model
    // listed separately by two sites points at the swarm that actually has peers.
    const primary = swarms
      .filter((w) => w.hasMagnet)
      .sort((a, b) => b.seeders - a.seeders
        || b.sites.length - a.sites.length
        || SITE_ORDER.indexOf(b.sites[0]) - SITE_ORDER.indexOf(a.sites[0]))[0] || null;
    const primaryRows = primary ? clusters.get(primary.infohash) : null;

    const best = group.sites
      .filter((s) => typeof s.seeders === 'number')
      .sort((a, b) => b.seeders - a.seeders)[0] || null;
    const primaryMagnet = primaryRows ? composeMagnet(primaryRows, group.repo) : null;
    const primaryTrackers = primaryMagnet
      ? [...new Set(magnetParams(primaryMagnet).tr.map((t) => decodeURIComponent(t)))]
      : [];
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
      totalKnownSeeders: group.sites.reduce(
        (n, s) => n + (typeof s.seeders === 'number' ? s.seeders : 0), 0),
      bestSite: best ? best.site : null,
      onPirateFace: Boolean(pf),
      recommended: primary ? primary.sites[0] : (best ? best.site : null),
    };
  });

  // A model with any swarm outranks one without; beyond that relevance and known seeders
  // order the list. No site is ranked above another, only swarms above nothing.
  results.sort((a, b) => {
    if (a.hasSwarm !== b.hasSwarm) return a.hasSwarm ? -1 : 1;
    if (b.relevance !== a.relevance) return b.relevance - a.relevance;
    return (b.totalKnownSeeders || 0) - (a.totalKnownSeeders || 0);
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
  // Resolve names first: Pirate Face's catalogue search misses repositories its own
  // torrent endpoint has, so Hugging Face names are fed in as extra candidates.
  const hfRows = await huggingFaceCandidates(q, 24).catch(() => []);
  const hfIds = hfRows.map((r) => r.repo);
  const [pf, of, nf, od, asb, drf] = await Promise.all([
    pirateFaceSearch(q, 12, hfIds).catch((e) => ({ rows: [], error: String(e) })),
    openFaceSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    nostrfaceSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    officialDropsSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    aiSeedbankSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    drforbinSearch(q).catch((e) => ({ rows: [], error: String(e) })),
  ]);
  // Confirm Pirate Face presence directly for every repository in play, so a fuzzy catalogue
  // miss can never show a listed model as "not on Pirate Face" with a request to list it.
  const inPlay = [
    ...of.rows.map((r) => r.repo),
    ...nf.rows.map((r) => r.repo),
    ...od.rows.map((r) => r.repo),
    ...asb.rows.map((r) => r.repo),
    ...drf.rows.map((r) => r.repo),
    ...hfRows.map((r) => r.repo),
  ];
  pf.rows = pf.rows.concat(await pfConfirm(inPlay, pf.rows.map((r) => r.repo)));
  // A Hugging Face row is only kept for a repository that nothing else carries, so the
  // cards stay about torrent sites and still show when a model has no swarm at all.
  const carried = new Set(
    [...pf.rows, ...of.rows, ...nf.rows, ...od.rows, ...asb.rows]
      .map((r) => (r.repo || '').toLowerCase())
      .filter(Boolean));
  const hfKept = hfRows.filter((r) => !carried.has(r.repo.toLowerCase()));
  const out = assemble(q, [pf.rows, of.rows, nf.rows, od.rows, asb.rows, drf.rows, hfKept]);
  out.sourceErrors = [pf, of, nf, od, asb, drf].filter((b) => b.error).map((b) => b.error);
  if (of.pending) {
    out.sourceErrors.push('OpenFace was still loading, so its rows may be missing here; search again in a moment.');
  }
  if (nf.pending) {
    out.sourceErrors.push('NostrFace was still loading, so its rows may be missing here; search again in a moment.');
  }
  return out;
}
