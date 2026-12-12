// Swarm Finder - cross-site torrent availability lookup for open-weight models.
//
// Every function here collects what a site publishes and returns it in one shape:
//   { site, repo, title, license, sizeBytes, magnet, infohash, seeders, leechers,
//     listed, url, pfCompatible, note }
//
// Design rule: never invent a number. If a site does not publish seeder counts for a
// listing, seeders is null and the UI says so.

const UA = 'swarm-finder/0.1 (open-weight torrent availability checker)';
const TIMEOUT_MS = 25000;

async function getJSON(url, timeoutMs = TIMEOUT_MS) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json' },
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
  return 10;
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
export async function pfLookup(repo) {
  const t = await getJSON(`https://pirateface.co/api/torrents?repo=${encodeURIComponent(repo)}`);
  if (!t) return null;
  const listed = Boolean(t.infohash);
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
    url: `https://pirateface.co/${repo}`,
    pfCompatible: true,
    note: listed ? null : 'Pirate Face mirrors this repo but no torrent is listed yet',
  };
}

export async function pirateFaceSearch(q, limit = 12) {
  const hits = await getJSON(`https://pirateface.co/api/catalog/search?q=${encodeURIComponent(q)}`);
  if (!Array.isArray(hits)) return { rows: [], error: 'catalog search unavailable' };
  const needle = q.toLowerCase();
  const cands = hits
    .filter((h) => h && typeof h.repoId === 'string' && h.repoId.toLowerCase().includes(needle))
    .map((h) => ({ h, score: relevance(h.repoId, q), downloads: Number(h.downloads || 0) }))
    .sort((a, b) => b.score - a.score || b.downloads - a.downloads)
    .slice(0, limit)
    .map((x) => x.h);
  const rows = [];
  const CONCURRENCY = 6;
  for (let i = 0; i < cands.length; i += CONCURRENCY) {
    const batch = cands.slice(i, i + CONCURRENCY);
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
const OF_SNAPSHOT = 'https://openface.co/api/v1/snapshot/catalog.jsonl';
const OF_TTL_MS = 15 * 60 * 1000;
let ofCache = null;

export async function openFaceCatalog() {
  if (ofCache && Date.now() - ofCache.at < OF_TTL_MS) return ofCache.rows;
  // The snapshot is about 7 MB, so it gets its own generous timeout and one retry.
  // A miss is cached briefly so a dead snapshot does not stall every search after it.
  let text = null;
  for (let attempt = 0; attempt < 2 && !text; attempt++) {
    text = await getText(OF_SNAPSHOT, 60000).catch(() => null);
  }
  if (!text) {
    ofCache = { at: Date.now() - OF_TTL_MS + 60000, rows: ofCache ? ofCache.rows : [] };
    return ofCache.rows;
  }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip malformed line */ }
  }
  ofCache = { at: Date.now(), rows };
  return rows;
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
    note: 'OpenFace packs its own torrent, so its infohash differs and its seeders do not help the Pirate Face swarm',
  };
}

export async function openFaceSearch(q, limit = 25) {
  const needle = q.toLowerCase();
  const rows = await openFaceCatalog();
  return {
    rows: rows
      .map((e) => openFaceRow(e))
      .filter((r) => r.repo && r.repo.toLowerCase().includes(needle))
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
  const needle = q.toLowerCase();
  const rows = await aiSeedbankCatalog();
  return {
    rows: rows
      .filter((r) => r.repo.toLowerCase().includes(needle) || r.title.toLowerCase().includes(needle))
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
  const needle = q.toLowerCase();
  return { rows: all.filter((r) => (r.title || '').toLowerCase().includes(needle)).slice(0, limit) };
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
    site: 'ModelSwarm',
    reason: 'not queried separately: it publishes Pirate Face magnets unchanged, so it shares the Pirate Face swarm and appears as a mirror row when a PF listing exists',
  },
  {
    site: 'LibreAGI',
    reason: 'private tracker, members only, so its torrents cannot be joined from outside',
  },
];

// ---------------------------------------------------------------- assembly

const SITE_ORDER = ['pirateface', 'openface', 'aiseedbank', 'drforbin'];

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

  const results = [...byRepo.values()].map((group) => {
    group.sites.sort((a, b) => SITE_ORDER.indexOf(a.site) - SITE_ORDER.indexOf(b.site));
    const pf = group.sites.find((s) => s.site === 'pirateface' && s.listed);
    const anyLicence = group.sites.find((s) => s.license);
    const anySize = group.sites.find((s) => s.sizeBytes);
    // A cross-site row is only credited as PF-swarmsharing when the infohash matches.
    for (const s of group.sites) {
      if (s.site === 'pirateface') continue;
      if (s.infohash && pf && s.infohash.toLowerCase() === pf.infohash.toLowerCase()) {
        s.pfCompatible = true;
        s.note = 'Same infohash as Pirate Face, so it joins the same swarm and its seeders help';
      }
    }
    const best = group.sites
      .filter((s) => typeof s.seeders === 'number')
      .sort((a, b) => b.seeders - a.seeders)[0] || null;
    return {
      repo: group.repo,
      relevance: relevance(group.repo, query),
      license: (pf && pf.license) || (anyLicence && anyLicence.license) || null,
      sizeBytes: (anySize && anySize.sizeBytes) || null,
      sites: group.sites,
      totalKnownSeeders: group.sites.reduce(
        (n, s) => n + (typeof s.seeders === 'number' ? s.seeders : 0), 0),
      bestSite: best ? best.site : null,
      onPirateFace: Boolean(pf),
      recommended: pf ? 'pirateface' : (best ? best.site : null),
    };
  });

  results.sort((a, b) => {
    if (a.onPirateFace !== b.onPirateFace) return a.onPirateFace ? -1 : 1;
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
  const [pf, of, asb, drf] = await Promise.all([
    pirateFaceSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    openFaceSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    aiSeedbankSearch(q).catch((e) => ({ rows: [], error: String(e) })),
    drforbinSearch(q).catch((e) => ({ rows: [], error: String(e) })),
  ]);
  const out = assemble(q, [pf.rows, of.rows, asb.rows, drf.rows]);
  out.sourceErrors = [pf, of, asb, drf].filter((b) => b.error).map((b) => b.error);
  return out;
}
