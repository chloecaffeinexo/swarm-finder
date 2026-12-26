#!/usr/bin/env node
// Portable offline/read-only mirror builder for Swarm Finder.
// Usage:
//   node tools/build-mirror.mjs <input.json.gz|input.json> <out-dir> [--origin URL] [--dump-magnet MAGNET] [--dump-url URL] [--mirrors FILE]
//
// Zero network calls. Builds into a staging directory and only replaces the
// output directory after every required artefact is written and verified.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { listing, sourceSummaries } from '../lib/catalog.mjs';
import { buildFileManifest, normaliseOrigin, sha256Hex } from '../lib/provenance.mjs';
import { composeMagnet } from '../lib/sources.mjs';

export const MAX_INPUT_BYTES = 32 * 1024 * 1024;
export const MAX_EXPANDED_BYTES = 64 * 1024 * 1024;
const MAX_FUTURE_SKEW_MS = 7 * 86_400_000;
const MODELS_PER_OWNER_PAGE = 50;
const BOOKKEEPING_FEEDS = new Set(['worthsaving', 'hfmeta', 'family', 'pings']);

export const OMITTED_FEATURES = [
  'Live search resolution against Hugging Face and Pirate Face',
  'Live tracker scrapes and DHT peer refreshes',
  'Community votes, view counts and watchlists',
  'Server API endpoints, feeds and write operations',
];

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function safeUrl(raw, allowedProtocols = ['https:', 'http:', 'magnet:']) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (!allowedProtocols.includes(parsed.protocol)) return null;
    if (parsed.protocol === 'magnet:') {
      if (!/[?&]xt=urn:bt(?:ih|mh):/i.test(parsed.search)) return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function validTimestamp(ts, now) {
  if (ts == null) return true;
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts < 0) return false;
  if (ts > now + MAX_FUTURE_SKEW_MS) return false;
  return true;
}

export function validateFeedMap(parsed, now = Date.now()) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Input must be a feed map object from tools/catalog.mjs, not an array.');
  }
  if (Array.isArray(parsed.items) && !parsed.rows) {
    throw new Error('Input looks like a capped public row export ({ items: [...] }); supply the feed map from tools/catalog.mjs instead.');
  }
  const entries = Object.entries(parsed);
  if (entries.length === 0) {
    throw new Error('Feed map is empty.');
  }
  let hasCatalogFeed = false;
  for (const [site, feed] of entries) {
    if (!feed || typeof feed !== 'object' || Array.isArray(feed)) {
      throw new Error(`Feed "${site}" must be an object.`);
    }
    if (!Array.isArray(feed.rows)) {
      throw new Error(`Feed "${site}" is missing a rows array.`);
    }
    if (!validTimestamp(feed.fetchedAt, now) || !validTimestamp(feed.attemptedAt, now)) {
      throw new Error(`Feed "${site}" has an invalid timestamp.`);
    }
    if (!BOOKKEEPING_FEEDS.has(site)) hasCatalogFeed = true;
    for (const row of feed.rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error(`Feed "${site}" contains a non-object row.`);
      }
      if (!validTimestamp(row.observedAt, now) || !validTimestamp(row.fetchedAt, now)) {
        throw new Error(`Feed "${site}" contains a row with an invalid timestamp.`);
      }
    }
  }
  if (!hasCatalogFeed) {
    throw new Error('Feed map contains no catalogue source feeds.');
  }
  return parsed;
}

export function readFeedFile(inputPath, opts = {}) {
  const maxInputBytes = opts.maxInputBytes ?? MAX_INPUT_BYTES;
  const maxExpandedBytes = opts.maxExpandedBytes ?? MAX_EXPANDED_BYTES;
  const now = opts.now ?? Date.now();
  const stat = statSync(inputPath);
  if (!stat.isFile()) throw new Error(`Input is not a regular file: ${inputPath}`);
  if (stat.size > maxInputBytes) {
    throw new Error(`Input file exceeds size limit (${stat.size} > ${maxInputBytes} bytes).`);
  }
  const raw = readFileSync(inputPath);
  if (raw.length > maxInputBytes) {
    throw new Error(`Input bytes exceed size limit (${raw.length} > ${maxInputBytes} bytes).`);
  }
  const isGzip = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b;
  let text;
  if (isGzip) {
    let expanded;
    try {
      expanded = gunzipSync(raw, { maxOutputLength: maxExpandedBytes });
    } catch (err) {
      throw new Error(`Failed to decompress gzip input: ${err.message}`);
    }
    if (expanded.length > maxExpandedBytes) {
      throw new Error(`Expanded input exceeds limit (${expanded.length} > ${maxExpandedBytes} bytes).`);
    }
    text = expanded.toString('utf8');
  } else {
    if (raw.length > maxExpandedBytes) {
      throw new Error(`Input exceeds expanded size limit (${raw.length} > ${maxExpandedBytes} bytes).`);
    }
    text = raw.toString('utf8');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Input is not valid JSON: ${err.message}`);
  }
  return validateFeedMap(parsed, now);
}

export function extractModelRows(feeds) {
  return Object.entries(feeds)
    .filter(([site]) => !BOOKKEEPING_FEEDS.has(site))
    .flatMap(([site, feed]) => (feed.rows || []).map(row => (row.site ? row : { ...row, site })));
}

function ownerOf(repo) {
  if (typeof repo !== 'string' || !repo.includes('/')) return 'unattributed';
  const owner = repo.split('/')[0].trim();
  return owner || 'unattributed';
}

function ownerSlug(owner) {
  const base = String(owner || 'unattributed')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unattributed';
  return base.slice(0, 80);
}

function fmtBytes(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return 'Unknown size';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function fmtIso(ts) {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return 'Unknown';
  return new Date(ts).toISOString();
}

function sanitisePack(pack) {
  const rawMagnet = safeUrl(pack.magnet, ['magnet:']) || (pack.hash ? safeUrl(composeMagnet(pack.sites || [], pack.hash), ['magnet:']) : null);
  const magnet = safeUrl(rawMagnet, ['magnet:']);
  const sites = (pack.sites || []).map(s => ({
    site: String(s.site || 'unknown'),
    seeders: Number.isInteger(s.seeders) && s.seeders >= 0 ? s.seeders : null,
    leechers: Number.isInteger(s.leechers) && s.leechers >= 0 ? s.leechers : null,
    observedAt: typeof (s.observedAt || s.fetchedAt) === 'number' ? (s.observedAt || s.fetchedAt) : null,
    url: safeUrl(s.url, ['https:', 'http:']),
    listed: Boolean(s.listed),
  }));
  const safetyNotes = [];
  if (pack.access && pack.access !== 'open') safetyNotes.push(`Access: ${pack.access}`);
  if (pack.verified?.status) {
    safetyNotes.push(`File check: ${pack.verified.status} (filename check only; does not prove file contents or safety)`);
  }
  if (!magnet) safetyNotes.push('Metadata-only listing (no usable magnet link in this snapshot)');
  if (pack.stale) safetyNotes.push('Observation is stale; treat seeder count as historical, not live');
  return {
    hash: pack.hash || null,
    title: pack.title || pack.repo || 'Untitled pack',
    quant: pack.quant || null,
    format: pack.format || null,
    license: pack.license || null,
    sizeBytes: typeof pack.sizeBytes === 'number' ? pack.sizeBytes : null,
    seeders: Number.isInteger(pack.seeders) ? pack.seeders : null,
    leechers: Number.isInteger(pack.leechers) ? pack.leechers : null,
    observedAt: typeof pack.observedAt === 'number' ? pack.observedAt : null,
    stale: Boolean(pack.stale),
    magnet,
    metadataOnly: !magnet,
    safetyNotes,
    sites,
  };
}

function sanitiseModel(item) {
  const repo = String(item.repo || item.title || 'Unknown model');
  const owner = ownerOf(repo);
  const packs = (item.packs || []).map(sanitisePack);
  const usableMagnets = packs.filter(p => p.magnet).length;
  return {
    repo,
    owner,
    packCount: packs.length,
    usableMagnets,
    metadataOnly: usableMagnets === 0,
    license: item.license || null,
    quant: item.quant || null,
    format: item.format || null,
    seeders: Number.isInteger(item.seeders) ? item.seeders : null,
    stale: Boolean(item.stale),
    observedAt: typeof item.observedAt === 'number' ? item.observedAt : null,
    packs,
  };
}

function sanitiseWorthSaving(feeds) {
  const ws = feeds.worthsaving;
  if (!ws || !Array.isArray(ws.rows) || ws.rows.length === 0) return null;
  const rows = ws.rows
    .filter(r => r && typeof r === 'object' && (r.repo || r.title))
    .map(r => ({
      repo: String(r.repo || r.title),
      section: String(r.section || 'selection'),
      note: r.note ? String(r.note) : null,
      url: safeUrl(r.url, ['https:', 'http:']),
    }));
  if (!rows.length) return null;
  return {
    attribution: 'Selections attributed to Pirate Face, presented alongside Swarm Finder snapshot counts.',
    fetchedAt: ws.fetchedAt || null,
    rows,
  };
}

function loadMirrorsList(mirrorsPath) {
  const candidates = [];
  if (mirrorsPath) candidates.push(mirrorsPath);
  else {
    const defaultPath = resolve(dirname(fileURLToPath(import.meta.url)), '../public/mirrors.json');
    if (existsSync(defaultPath)) candidates.push(defaultPath);
  }
  for (const p of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8'));
      const list = Array.isArray(parsed?.mirrors) ? parsed.mirrors : [];
      return list
        .map(m => ({
          operator: String(m.operator || 'Unknown operator'),
          url: String(m.url || ''),
          role: String(m.role || 'mirror'),
          verifiedAt: m.verifiedAt ? String(m.verifiedAt) : null,
        }))
        .filter(m => m.url);
    } catch {
      if (mirrorsPath) throw new Error(`Could not read mirrors file: ${mirrorsPath}`);
    }
  }
  return [
    { operator: 'Chloe (Original Swarm Finder)', url: 'https://swarm.qcai.uk', role: 'original', verifiedAt: null },
    { operator: 'Chloe (Official mirror)', url: 'https://swarmfinder.xyz', role: 'official-mirror', verifiedAt: null },
  ];
}

const BASE_CSS = `
:root{color-scheme:light dark;--bg:#111318;--fg:#eef1f6;--muted:#b4bcc9;--card:#1a1e26;--border:#2f3644;--accent:#7cc4ff;--warn:#f6c177}
@media (prefers-color-scheme:light){:root{--bg:#f8f9fb;--fg:#141820;--muted:#4b5563;--card:#ffffff;--border:#d4dae3;--accent:#0b5cad;--warn:#8a4b00}}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg);line-height:1.5}
a{color:var(--accent)}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.skip{position:absolute;left:-9999px}.skip:focus{left:1rem;top:1rem;background:var(--card);padding:.5rem .75rem;border:1px solid var(--border);z-index:10}
header,main,footer{max-width:68rem;margin:0 auto;padding:1rem}
header{border-bottom:1px solid var(--border)}
nav ul{display:flex;flex-wrap:wrap;gap:1rem;list-style:none;padding:0;margin:.5rem 0 0}
.notice,.card{background:var(--card);border:1px solid var(--border);border-radius:6px;padding:.9rem 1rem;margin:.85rem 0}
.muted{color:var(--muted);font-size:.92rem}
.warn{color:var(--warn)}
.controls{display:flex;flex-wrap:wrap;gap:.6rem;align-items:end;margin:1rem 0}
label{display:flex;flex-direction:column;gap:.25rem;font-size:.9rem}
input,select,button{font:inherit;padding:.45rem .65rem;border-radius:4px;border:1px solid var(--border);background:var(--card);color:var(--fg)}
button{cursor:pointer}
.pack{border-top:1px solid var(--border);padding-top:.65rem;margin-top:.65rem}
.pack:first-child{border-top:none;padding-top:0;margin-top:0}
.badge{display:inline-block;font-size:.82rem;border:1px solid var(--border);border-radius:4px;padding:.1rem .4rem;margin-right:.35rem}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.88rem;word-break:break-all}
`.trim();

function renderPackHtml(pack) {
  const seedLabel = pack.seeders == null ? 'Unknown seeders' : `${pack.seeders} seeders${pack.stale ? ' (stale)' : ''}`;
  const siteLines = pack.sites.map(s => {
    const sc = s.seeders == null ? 'unknown' : String(s.seeders);
    const lc = s.leechers == null ? 'unknown' : String(s.leechers);
    const obs = s.observedAt ? fmtIso(s.observedAt) : 'unknown time';
    const name = s.url
      ? `<a href="${escapeHtml(s.url)}" rel="noopener noreferrer">${escapeHtml(s.site)}</a>`
      : escapeHtml(s.site);
    return `<li>${name}: seeders ${escapeHtml(sc)}, leechers ${escapeHtml(lc)} (observed ${escapeHtml(obs)})</li>`;
  }).join('');
  const notes = pack.safetyNotes.map(n => `<p class="muted warn">${escapeHtml(n)}</p>`).join('');
  const magnetBlock = pack.magnet
    ? `<p><a href="${escapeHtml(pack.magnet)}">Open magnet</a></p><p><code>${escapeHtml(pack.magnet)}</code></p>`
    : `<p class="muted"><strong>Metadata-only:</strong> no usable magnet link in this snapshot.</p>`;
  return `<div class="pack">
    <div>
      <span class="badge">${escapeHtml(seedLabel)}</span>
      ${pack.quant ? `<span class="badge">${escapeHtml(pack.quant)}</span>` : ''}
      ${pack.format ? `<span class="badge">${escapeHtml(pack.format)}</span>` : ''}
      <span class="badge">${escapeHtml(fmtBytes(pack.sizeBytes))}</span>
      ${pack.license ? `<span class="badge">${escapeHtml(pack.license)}</span>` : ''}
      ${pack.metadataOnly ? '<span class="badge">Metadata-only</span>' : ''}
    </div>
    <p><strong>Pack:</strong> ${escapeHtml(pack.title)}${pack.hash ? ` · <code>${escapeHtml(pack.hash)}</code>` : ''}</p>
    ${notes}
    ${magnetBlock}
    <p class="muted">Source reports (reported separately; never summed across sources):</p>
    <ul>${siteLines}</ul>
  </div>`;
}

function renderOwnerPage({ owner, models, page, totalPages, slug, snapshotIso, origin }) {
  const prevLink = page > 1
    ? `<a href="./${escapeHtml(page === 2 ? `${slug}.html` : `${slug}-page-${page - 1}.html`)}">Previous page</a>`
    : '';
  const nextLink = page < totalPages
    ? `<a href="./${escapeHtml(`${slug}-page-${page + 1}.html`)}">Next page</a>`
    : '';
  const pager = totalPages > 1
    ? `<nav aria-label="Pagination"><p>Page ${page} of ${totalPages} ${prevLink} ${nextLink}</p></nav>`
    : '';
  const articles = models.map(m => `<article class="card">
    <h2>${escapeHtml(m.repo)}</h2>
    <p class="muted">${m.packCount} distinct pack${m.packCount === 1 ? '' : 's'} · ${m.usableMagnets} with magnet link${m.metadataOnly ? ' · Metadata-only model' : ''}</p>
    ${m.packs.map(renderPackHtml).join('')}
  </article>`).join('\n');
  return `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(owner)} - Swarm Finder offline mirror</title>
<style>${BASE_CSS}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header>
  <h1>Owner: ${escapeHtml(owner)}</h1>
  <p class="muted">Swarm Finder read-only offline snapshot (${escapeHtml(snapshotIso)}) · Canonical origin: ${escapeHtml(origin)}</p>
  <nav aria-label="Mirror navigation"><ul>
    <li><a href="../index.html">Search index</a></li>
    <li><a href="./index.html">All owners</a></li>
    <li><a href="../status.json">Snapshot status</a></li>
    <li><a href="../recovery.txt">Recovery notes</a></li>
  </ul></nav>
</header>
<main id="main">
  ${pager}
  ${articles}
  ${pager}
</main>
<footer><p class="muted">Separate torrent packs have separate swarms. Unknown is not zero. Counts are historical observations from this snapshot.</p></footer>
</body>
</html>`;
}

function renderOwnersIndex({ owners, snapshotIso, origin }) {
  const rows = owners.map(o => `<li><a href="./${escapeHtml(o.firstFile)}">${escapeHtml(o.owner)}</a> (${o.modelCount} model${o.modelCount === 1 ? '' : 's'}, ${o.packCount} pack${o.packCount === 1 ? '' : 's'})</li>`).join('\n');
  return `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Browse by owner - Swarm Finder offline mirror</title>
<style>${BASE_CSS}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header>
  <h1>Browse by owner (script-free)</h1>
  <p class="muted">Swarm Finder read-only offline snapshot (${escapeHtml(snapshotIso)}) · Canonical origin: ${escapeHtml(origin)}</p>
  <nav aria-label="Mirror navigation"><ul>
    <li><a href="../index.html">Search index</a></li>
    <li><a href="../status.json">Snapshot status</a></li>
    <li><a href="../recovery.txt">Recovery notes</a></li>
  </ul></nav>
</header>
<main id="main">
  <p>Every model in this offline snapshot is browsable below without JavaScript.</p>
  <ul>${rows}</ul>
</main>
</body>
</html>`;
}

function renderMainIndex({ models, owners, worthSaving, status, origin, dumpMagnet, dumpUrl }) {
  const embedded = {
    snapshotAt: status.snapshotAt,
    origin,
    models,
    worthSaving,
  };
  const ownerLinks = owners.slice(0, 60).map(o =>
    `<li><a href="./owners/${escapeHtml(o.firstFile)}">${escapeHtml(o.owner)}</a> (${o.modelCount})</li>`
  ).join('');
  const worthHtml = worthSaving
    ? `<section class="card" aria-labelledby="worth-heading">
        <h2 id="worth-heading">Worth saving</h2>
        <p class="muted">${escapeHtml(worthSaving.attribution)}</p>
        <ul>${worthSaving.rows.slice(0, 50).map(r => `<li>${escapeHtml(r.repo)} (${escapeHtml(r.section)})${r.note ? `: ${escapeHtml(r.note)}` : ''}</li>`).join('')}</ul>
      </section>`
    : '';
  const dumpLinks = [
    dumpUrl ? `<li>Daily dump page: <a href="${escapeHtml(dumpUrl)}" rel="noopener noreferrer">${escapeHtml(dumpUrl)}</a></li>` : '',
    dumpMagnet ? `<li>Dump magnet: <a href="${escapeHtml(dumpMagnet)}">Open dump magnet</a></li>` : '',
  ].filter(Boolean).join('');

  return `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Swarm Finder - Offline read-only mirror</title>
<style>${BASE_CSS}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header>
  <h1>Swarm Finder (Offline read-only mirror)</h1>
  <p class="muted">Snapshot date: ${escapeHtml(status.snapshotAt)} · ${status.models} models · ${status.swarms} distinct packs · Canonical origin: ${escapeHtml(origin)}</p>
  <nav aria-label="Mirror navigation"><ul>
    <li><a href="./owners/index.html">Browse by owner (no JavaScript)</a></li>
    <li><a href="./status.json">Snapshot status (JSON)</a></li>
    <li><a href="./recovery.txt">Recovery notes</a></li>
  </ul></nav>
</header>
<main id="main">
  <section class="notice" aria-label="Offline edition notice">
    <p><strong>Read-only offline snapshot.</strong> Search runs locally against embedded snapshot data with zero network requests. Separate torrent packs have separate swarms, counts are observations at snapshot time, and unknown is never zero.</p>
    <p class="muted">Omitted interactive features: ${escapeHtml(status.omittedFeatures.join('; '))}.</p>
    ${dumpLinks ? `<ul>${dumpLinks}</ul>` : ''}
  </section>

  <section aria-labelledby="search-heading">
    <h2 id="search-heading">Search local snapshot</h2>
    <div class="controls">
      <label for="q">Model, owner, quant or infohash
        <input id="q" type="search" autocomplete="off" placeholder="e.g. llama, q4_k_m, or infohash">
      </label>
      <label for="avail">Availability
        <select id="avail">
          <option value="all">All models</option>
          <option value="magnet">Has magnet link</option>
          <option value="seeded">Reported seeders &gt; 0</option>
          <option value="metadata">Metadata-only</option>
        </select>
      </label>
      <button id="reset" type="button">Reset</button>
    </div>
    <p id="summary" class="muted" role="status" aria-live="polite">Showing embedded snapshot catalogue.</p>
    <div id="results"></div>
    <noscript>
      <div class="notice">
        <p>JavaScript is disabled. Browse the full catalogue using the script-free owner pages:</p>
        <p><a href="./owners/index.html">Open full owner directory (${owners.length} owners)</a></p>
        <ul>${ownerLinks}</ul>
      </div>
    </noscript>
  </section>

  ${worthHtml}
</main>
<footer>
  <p class="muted">Swarm Finder offline mirror. Check <a href="./recovery.txt">recovery.txt</a> for mirrors and dump recovery details.</p>
</footer>
<script id="swarm-data" type="application/json">${safeJsonForScript(embedded)}</script>
<script>
(function(){
  const raw = document.getElementById('swarm-data');
  if (!raw) return;
  const data = JSON.parse(raw.textContent);
  const qEl = document.getElementById('q');
  const availEl = document.getElementById('avail');
  const resetEl = document.getElementById('reset');
  const summaryEl = document.getElementById('summary');
  const resultsEl = document.getElementById('results');

  function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
  function fmtBytes(n){if(typeof n!=='number'||!isFinite(n)||n<=0)return 'Unknown size';const u=['B','KiB','MiB','GiB','TiB'];let v=n,i=0;while(v>=1024&&i<u.length-1){v/=1024;i++;}return (v>=10||i===0?v.toFixed(0):v.toFixed(1))+' '+u[i];}

  function matchesModel(m, term, avail) {
    if (avail === 'magnet' && m.usableMagnets === 0) return false;
    if (avail === 'metadata' && !m.metadataOnly) return false;
    if (avail === 'seeded' && !m.packs.some(p => typeof p.seeders === 'number' && p.seeders > 0)) return false;
    if (!term) return true;
    const hay = [m.repo, m.owner, m.license, m.quant, m.format,
      ...m.packs.flatMap(p => [p.title, p.hash, p.quant, p.format, p.license])].filter(Boolean).join(' ').toLowerCase();
    return term.split(/\s+/).every(tok => hay.includes(tok));
  }

  function render() {
    const term = (qEl.value || '').trim().toLowerCase();
    const avail = availEl.value || 'all';
    const matched = data.models.filter(m => matchesModel(m, term, avail));
    const shown = matched.slice(0, 50);
    summaryEl.textContent = matched.length + ' matching model' + (matched.length === 1 ? '' : 's') +
      (matched.length > shown.length ? ' (showing first ' + shown.length + '; narrow your query or browse by owner)' : '');
    resultsEl.innerHTML = shown.map(m => {
      const packsHtml = m.packs.map(p => {
        const seedTxt = p.seeders == null ? 'Unknown seeders' : p.seeders + ' seeders' + (p.stale ? ' (stale)' : '');
        const sitesTxt = p.sites.map(s => esc(s.site) + ': ' + (s.seeders == null ? 'unknown' : s.seeders) + 's').join(' · ');
        const notesHtml = p.safetyNotes.map(n => '<p class="muted warn">' + esc(n) + '</p>').join('');
        const magnetHtml = p.magnet
          ? '<p><a href="' + esc(p.magnet) + '">Open magnet</a> <button type="button" data-copy="' + esc(p.magnet) + '">Copy magnet</button></p>'
          : '<p class="muted"><strong>Metadata-only:</strong> no magnet link</p>';
        return '<div class="pack"><div>' +
          '<span class="badge">' + esc(seedTxt) + '</span>' +
          (p.quant ? '<span class="badge">' + esc(p.quant) + '</span>' : '') +
          (p.format ? '<span class="badge">' + esc(p.format) + '</span>' : '') +
          '<span class="badge">' + esc(fmtBytes(p.sizeBytes)) + '</span>' +
          (p.metadataOnly ? '<span class="badge">Metadata-only</span>' : '') +
          '</div><p><strong>' + esc(p.title) + '</strong>' + (p.hash ? ' · <code>' + esc(p.hash) + '</code>' : '') + '</p>' +
          notesHtml + magnetHtml +
          '<p class="muted">Sources: ' + sitesTxt + '</p></div>';
      }).join('');
      return '<article class="card"><h3>' + esc(m.repo) + '</h3>' +
        '<p class="muted">' + m.packCount + ' pack' + (m.packCount === 1 ? '' : 's') +
        (m.metadataOnly ? ' · Metadata-only' : '') + '</p>' + packsHtml + '</article>';
    }).join('');
  }

  resultsEl.addEventListener('click', function(e) {
    const btn = e.target.closest('button[data-copy]');
    if (!btn) return;
    const val = btn.getAttribute('data-copy');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).then(function() {
        btn.textContent = 'Copied';
        setTimeout(function() { btn.textContent = 'Copy magnet'; }, 1500);
      }).catch(function() { btn.textContent = 'Copy failed'; });
    } else {
      window.prompt('Copy magnet link:', val);
    }
  });

  qEl.addEventListener('input', render);
  availEl.addEventListener('change', render);
  resetEl.addEventListener('click', function() { qEl.value = ''; availEl.value = 'all'; render(); });
  render();
})();
</script>
</body>
</html>`;
}

function renderRecoveryText({ snapshotIso, origin, dumpMagnet, dumpUrl, mirrors, status }) {
  const lines = [
    'SWARM FINDER - OFFLINE MIRROR RECOVERY NOTES',
    '============================================',
    '',
    `Snapshot date (UTC): ${snapshotIso}`,
    `Models in snapshot:  ${status.models}`,
    `Swarms (packs):      ${status.swarms}`,
    `Canonical origin:    ${origin}`,
    '',
    'How to use this offline edition:',
    '1. Open index.html directly in a browser (no server or network required).',
    '2. For script-free browsing, open owners/index.html.',
    '3. Inspect status.json for snapshot health and omitted interactive features.',
    '',
    'Daily catalogue dump:',
    `- Dump link:   ${dumpUrl || 'https://data.qcai.uk/latest-magnet.txt'}`,
    `- Dump magnet: ${dumpMagnet || '(not supplied to build-mirror)'}`,
    '',
    'Known Swarm Finder addresses (check provenance before trusting any mirror):',
  ];
  for (const m of mirrors) {
    const v = m.verifiedAt ? ` (verified ${m.verifiedAt})` : '';
    lines.push(`- [${m.role}] ${m.url} - ${m.operator}${v}`);
  }
  lines.push(
    '',
    'Accuracy reminders:',
    '- Separate torrent packs have separate swarms.',
    '- Do not sum seeder counts across sources or add DHT estimates to tracker counts.',
    '- Unknown is not zero. Counts reflect observations at snapshot time.',
    '',
  );
  return lines.join('\n');
}


const APPROVED_ROOT_FILES = [
  'package.json',
  'package-lock.json',
  'LICENSE',
  'LICENSE.md',
  'LICENSE.txt',
  'README.md',
  'CONTRIBUTING.md',
  'OPERATIONS.md',
];

const APPROVED_TOOLS = [
  'tools/build-mirror.mjs',
  'tools/catalog.mjs',
  'tools/verify-release.mjs',
  'tools/publish-mirror.mjs',
];

const APPROVED_PUBLIC_FILES = [
  'public/mirrors.json',
  'public/origin.json',
];

const EXCLUDED_SOURCE_PATTERNS = [
  /^HANDOFF\.md$/i,
  /^ROADMAP.*\.md$/i,
  /^AUDIT-.*\.md$/i,
  /^feedback-.*\.md$/i,
  /^FEEDBACK-RESOLVED-.*\.md$/i,
  /^FIX-BRIEF-.*\.md$/i,
  /^PLAN-.*\.md$/i,
  /^(dm|email)-outreach-.*\.md$/i,
  /^Backups(\/|$)/i,
  /^tools\/views\.mjs$/,
  /(^|\/)\.env(\..+)?$/i,
  /(^|\/)\.git(\/|$)/,
  /(^|\/)node_modules(\/|$)/,
];

export function isExcludedSourcePath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm || norm.includes('..') || norm.startsWith('/')) return true;
  return EXCLUDED_SOURCE_PATTERNS.some(re => re.test(norm));
}

function walkAllowedDir(rootDir, relDir, allowedExts, out) {
  const abs = join(rootDir, relDir);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return;
  for (const name of readdirSync(abs).sort()) {
    if (name.startsWith('.')) continue;
    const rel = `${relDir}/${name}`;
    if (isExcludedSourcePath(rel)) continue;
    const full = join(rootDir, rel);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkAllowedDir(rootDir, rel, allowedExts, out);
    } else if (st.isFile() && allowedExts.some(ext => name.endsWith(ext))) {
      out.push(rel);
    }
  }
}

export function collectApprovedSourceFiles(repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  const root = resolve(repoRoot);
  const found = [];
  for (const rel of [...APPROVED_ROOT_FILES, ...APPROVED_TOOLS, ...APPROVED_PUBLIC_FILES]) {
    if (isExcludedSourcePath(rel)) continue;
    const full = join(root, rel);
    if (existsSync(full) && statSync(full).isFile()) {
      found.push(rel);
    }
  }
  walkAllowedDir(root, 'lib', ['.mjs', '.js', '.json'], found);
  walkAllowedDir(root, 'docs', ['.md'], found);
  return [...new Set(found)].filter(p => !isExcludedSourcePath(p)).sort();
}

export function buildSourceArchive(repoRoot, outPath, { now = Date.now() } = {}) {
  const root = resolve(repoRoot);
  const relPaths = collectApprovedSourceFiles(root);
  const files = relPaths.map(rel => {
    const buf = readFileSync(join(root, rel));
    return {
      path: rel,
      sha256: sha256Hex(buf),
      bytes: buf.length,
      contentBase64: buf.toString('base64'),
    };
  });
  const archive = {
    schema: 'swarm-finder-source-archive/v1',
    createdAt: new Date(now).toISOString(),
    fileCount: files.length,
    files,
  };
  const gz = gzipSync(Buffer.from(JSON.stringify(archive) + '\n', 'utf8'));
  writeFileSync(outPath, gz);
  return {
    filename: basename(outPath),
    sha256: sha256Hex(gz),
    bytes: gz.length,
    fileCount: files.length,
    paths: relPaths,
  };
}

export function buildMirror(inputPath, outDir, opts = {}) {
  const now = opts.now ?? Date.now();
  const origin = safeUrl(opts.origin || 'https://swarm.qcai.uk', ['https:', 'http:']);
  if (!origin) throw new Error('Invalid --origin URL.');
  const dumpMagnet = opts.dumpMagnet ? safeUrl(opts.dumpMagnet, ['magnet:']) : null;
  if (opts.dumpMagnet && !dumpMagnet) throw new Error('Invalid --dump-magnet URI.');
  const dumpUrl = opts.dumpUrl ? safeUrl(opts.dumpUrl, ['https:', 'http:']) : null;
  if (opts.dumpUrl && !dumpUrl) throw new Error('Invalid --dump-url URL.');

  const feeds = readFeedFile(inputPath, {
    maxInputBytes: opts.maxInputBytes,
    maxExpandedBytes: opts.maxExpandedBytes,
    now,
  });
  const rows = extractModelRows(feeds);
  const grouped = listing(rows, { all: true, sort: 'repo', dir: 'asc' }, now);
  const sources = sourceSummaries(feeds, now);
  const snapshotMs = Math.max(0, ...Object.values(feeds).map(f => f.fetchedAt || 0));
  const snapshotIso = snapshotMs ? new Date(snapshotMs).toISOString() : new Date(now).toISOString();
  const models = grouped.items.map(sanitiseModel);
  const worthSaving = sanitiseWorthSaving(feeds);
  const mirrors = loadMirrorsList(opts.mirrors);

  const byOwner = new Map();
  for (const m of models) {
    if (!byOwner.has(m.owner)) byOwner.set(m.owner, []);
    byOwner.get(m.owner).push(m);
  }
  const usedSlugs = new Map();
  const owners = [...byOwner.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'en'))
    .map(([owner, list]) => {
      let slug = ownerSlug(owner);
      const count = usedSlugs.get(slug) || 0;
      usedSlugs.set(slug, count + 1);
      if (count > 0) slug = `${slug}-${count + 1}`;
      const packCount = list.reduce((n, m) => n + m.packCount, 0);
      return { owner, slug, firstFile: `${slug}.html`, models: list, modelCount: list.length, packCount };
    });

  const status = {
    edition: 'offline-read-only',
    snapshotAt: snapshotIso,
    builtAt: new Date(now).toISOString(),
    origin,
    models: models.length,
    swarms: grouped.swarms,
    owners: owners.length,
    worthSavingIncluded: Boolean(worthSaving),
    sources: {
      healthy: sources.filter(s => s.state === 'healthy').length,
      total: sources.length,
      detail: sources.map(s => ({
        site: s.site,
        state: s.state,
        listings: s.count ?? null,
        fetchedAt: s.fetchedAt ? new Date(s.fetchedAt).toISOString() : null,
        retained: Boolean(s.failed && s.count),
      })),
    },
    omittedFeatures: OMITTED_FEATURES,
  };

  const target = resolve(outDir);
  const staging = `${target}.staging-${process.pid}-${Date.now()}`;
  const backup = `${target}.prev-${process.pid}-${Date.now()}`;
  try {
    mkdirSync(join(staging, 'owners'), { recursive: true });
    writeFileSync(join(staging, 'status.json'), JSON.stringify(status, null, 2) + '\n', 'utf8');
    writeFileSync(
      join(staging, 'recovery.txt'),
      renderRecoveryText({ snapshotIso, origin, dumpMagnet, dumpUrl, mirrors, status }),
      'utf8',
    );
    writeFileSync(
      join(staging, 'owners', 'index.html'),
      renderOwnersIndex({ owners, snapshotIso, origin }),
      'utf8',
    );
    for (const o of owners) {
      const totalPages = Math.max(1, Math.ceil(o.models.length / MODELS_PER_OWNER_PAGE));
      for (let page = 1; page <= totalPages; page++) {
        const slice = o.models.slice((page - 1) * MODELS_PER_OWNER_PAGE, page * MODELS_PER_OWNER_PAGE);
        const fileName = page === 1 ? `${o.slug}.html` : `${o.slug}-page-${page}.html`;
        writeFileSync(
          join(staging, 'owners', fileName),
          renderOwnerPage({ owner: o.owner, models: slice, page, totalPages, slug: o.slug, snapshotIso, origin }),
          'utf8',
        );
      }
    }
    writeFileSync(
      join(staging, 'index.html'),
      renderMainIndex({ models, owners, worthSaving, status, origin, dumpMagnet, dumpUrl }),
      'utf8',
    );

    const writtenRelPaths = ['index.html', 'status.json', 'recovery.txt', 'owners/index.html'];
    for (const o of owners) {
      const totalPages = Math.max(1, Math.ceil(o.models.length / MODELS_PER_OWNER_PAGE));
      for (let page = 1; page <= totalPages; page++) {
        const fileName = page === 1 ? `${o.slug}.html` : `${o.slug}-page-${page}.html`;
        writtenRelPaths.push(`owners/${fileName}`);
      }
    }

    let sourceArchiveInfo = null;
    if (opts.sourceArchive) {
      const repoRoot = opts.repoRoot || resolve(dirname(fileURLToPath(import.meta.url)), '..');
      sourceArchiveInfo = buildSourceArchive(repoRoot, join(staging, 'source-archive.json.gz'), { now });
      writtenRelPaths.push('source-archive.json.gz');
    }

    let manifestPayload = null;
    if (opts.manifest) {
      const rawInput = readFileSync(inputPath);
      const expiresDays = Number.isFinite(opts.expiresDays) && opts.expiresDays > 0 ? opts.expiresDays : 30;
      const sequence = Number.isInteger(opts.sequence) && opts.sequence >= 1 ? opts.sequence : 1;
      manifestPayload = {
        version: 1,
        schema: 'swarm-finder-release-manifest/v1',
        sequence,
        publisher: opts.publisher || 'Swarm Finder',
        origin: normaliseOrigin(origin) || origin,
        observedAt: snapshotIso,
        publishedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + expiresDays * 86_400_000).toISOString(),
        parentReleaseDigest: opts.parentReleaseDigest || null,
        codeChanged: Boolean(opts.codeChanged),
        dataChanged: Boolean(opts.dataChanged),
        catalogue: {
          filename: basename(inputPath),
          sha256: sha256Hex(rawInput),
          bytes: rawInput.length,
        },
        files: buildFileManifest(staging, [...writtenRelPaths].sort()),
      };
      writeFileSync(
        join(staging, 'release-manifest.json'),
        JSON.stringify(manifestPayload, null, 2) + '\n',
        'utf8',
      );
    }

    if (opts.failBeforeCommit) {
      throw new Error('Simulated incomplete build failure');
    }

    const requiredFiles = ['index.html', 'status.json', 'recovery.txt', join('owners', 'index.html')];
    if (opts.sourceArchive) requiredFiles.push('source-archive.json.gz');
    if (opts.manifest) requiredFiles.push('release-manifest.json');
    for (const reqFile of requiredFiles) {
      const p = join(staging, reqFile);
      if (!existsSync(p) || statSync(p).size === 0) {
        throw new Error(`Incomplete mirror build: missing ${reqFile}`);
      }
    }

    mkdirSync(dirname(target), { recursive: true });
    const hadTarget = existsSync(target);
    if (hadTarget) renameSync(target, backup);
    try {
      renameSync(staging, target);
    } catch (err) {
      if (hadTarget && existsSync(backup)) renameSync(backup, target);
      throw err;
    }
    if (hadTarget && existsSync(backup)) rmSync(backup, { recursive: true, force: true });
    return { outDir: target, status, sourceArchive: sourceArchiveInfo, manifest: manifestPayload };
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw err;
  }
}

function parseCliArgs(argv) {
  const positional = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--origin') opts.origin = argv[++i];
    else if (a === '--dump-magnet') opts.dumpMagnet = argv[++i];
    else if (a === '--dump-url') opts.dumpUrl = argv[++i];
    else if (a === '--mirrors') opts.mirrors = argv[++i];
    else if (a === '--source-archive') opts.sourceArchive = true;
    else if (a === '--manifest') opts.manifest = true;
    else if (a === '--sequence') opts.sequence = Number(argv[++i]);
    else if (a === '--publisher') opts.publisher = argv[++i];
    else if (a === '--parent-digest') opts.parentReleaseDigest = argv[++i];
    else if (a === '--code-changed') opts.codeChanged = true;
    else if (a === '--data-changed') opts.dataChanged = true;
    else if (a === '--expires-days') opts.expiresDays = Number(argv[++i]);
    else if (a === '--repo-root') opts.repoRoot = argv[++i];
    else if (a.startsWith('--')) throw new Error(`Unknown flag: ${a}`);
    else positional.push(a);
  }
  if (positional.length < 2) {
    throw new Error('Usage: node tools/build-mirror.mjs <input.json.gz|input.json> <out-dir> [--origin URL] [--dump-magnet MAGNET] [--dump-url URL] [--mirrors FILE]');
  }
  return { inputPath: positional[0], outDir: positional[1], opts };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { inputPath, outDir, opts } = parseCliArgs(process.argv.slice(2));
    const { status } = buildMirror(inputPath, outDir, opts);
    console.log(`Built offline mirror in ${outDir}: ${status.models} models, ${status.swarms} packs, ${status.owners} owners.`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
