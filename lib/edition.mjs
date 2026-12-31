// Provider-independent daily precomputed static edition builder.
// Generates an immutable, versioned edition into a fresh uniquely named output
// directory (NEVER runs destructive recursive deletion).
//
// Outputs stay well within static-hosting limits (<20,000 files, <25 MiB/file):
//   - Precomputed Browse pages (p1..p5), Popular, At risk, Worth saving, Sources, Status, History, Related
//   - Content-hashed compact search index (<500 KB gzip)
//   - 128 hash-bucketed model detail shards (data/models/<00..7f>.json) for lazy-loaded magnets & packs
//   - Individual static model HTML pages (model/<owner>/<name>/index.html) with SEO/JSON-LD & usable no-JS HTML
//   - Atom & JSON feeds, JSON & CSV exports, sitemap.xml, compressed snapshot.json.gz
//   - manifest.json with SHA-256 digests of core artefacts
//   - Separate emergency recovery package builder (zero external domain dependencies)

import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { listing, sourceSummaries } from './catalog.mjs';
import { catalogueView, worthSavingView } from './catalogue-view.mjs';
import { buildSearchIndex, modelShardId } from './search-index.mjs';
import { browserSearchAssets, addHistoricalRankings } from './browser-search.mjs';
import { classifyFreshness } from './freshness.mjs';
import { BOOKKEEPING_FEEDS } from './collection-ledger.mjs';
import { escapeHtml } from './views.mjs';
import { buildCatalogCsv } from './catalog-csv.mjs';
export { buildCatalogCsv };

// Keep only the latest consecutive decline needed by the shared alert rules.
function savedWatchAlert(item, entries) {
  const observed = entries.filter(e => e && e.seeders != null && Number.isFinite(new Date(e.day).getTime()));
  let start = observed.length - 1;
  for (let i = observed.length - 1; i > 0; i--) {
    const current = observed[i], previous = observed[i - 1];
    if (new Date(current.day).getTime() - new Date(previous.day).getTime() !== 86400000 ||
        current.seeders >= previous.seeders) break;
    start = i - 1;
  }
  const decline = observed.length - start >= 3 ? observed.slice(start) : [];
  return {
    checked: Number.isFinite(item.checked) && item.checked > 0 ? item.checked : null,
    history: { days: decline.map(e => e.day), seeders: decline.map(e => e.seeders) },
  };
}

function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function writeOut(baseDir, relPath, content, digests) {
  const full = join(baseDir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  writeFileSync(full, buf);
  if (digests) digests[relPath] = sha256Buf(buf);
  return buf.length;
}

function buildAtomFeed(items, { editionId, updatedIso, siteOrigin = '' }) {
  const entries = items.slice(0, 100).map(item => {
    const url = `${siteOrigin}/model/${item.repo.split('/').map(encodeURIComponent).join('/')}/`;
    const summary = `Seeders: ${item.seeders ?? 'unknown'} | Reported: ${item.reportedSeeds ?? 'unknown'} | Format: ${item.format || 'unknown'} | Licence: ${item.license || 'unknown'}`;
    return [
      '  <entry>',
      `    <id>urn:swarm-finder:edition:${escapeHtml(editionId)}:${escapeHtml(item.repo)}</id>`,
      `    <title>${escapeHtml(item.repo)}</title>`,
      `    <link href="${escapeHtml(url)}"/>`,
      `    <updated>${escapeHtml(item.checked ? new Date(item.checked).toISOString() : updatedIso)}</updated>`,
      `    <summary>${escapeHtml(summary)}</summary>`,
      '  </entry>',
    ].join('\n');
  }).join('\n');

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>urn:swarm-finder:feed:${escapeHtml(editionId)}</id>`,
    '  <title>Swarm Finder — Open-Weight Model Torrents</title>',
    `  <updated>${escapeHtml(updatedIso)}</updated>`,
    `  <link rel="self" href="${escapeHtml(siteOrigin)}/feeds/atom.xml"/>`,
    entries,
    '</feed>',
    '',
  ].join('\n');
}

function buildJsonFeed(items, { editionId, updatedIso, completeness, siteOrigin = '' }) {
  return {
    version: 'https://jsonfeed.org/version/1.1',
    title: 'Swarm Finder — Open-Weight Model Torrents',
    home_page_url: `${siteOrigin}/`,
    feed_url: `${siteOrigin}/feeds/feed.json`,
    _swarm_finder: { editionId, completeness, updated: updatedIso },
    items: items.slice(0, 100).map(item => ({
      id: `${editionId}:${item.repo}`,
      url: `${siteOrigin}/model/${item.repo.split('/').map(encodeURIComponent).join('/')}/`,
      title: item.repo,
      date_modified: item.checked ? new Date(item.checked).toISOString() : updatedIso,
      summary: `Seeders: ${item.seeders ?? 'unknown'} | Reported: ${item.reportedSeeds ?? 'unknown'} | Format: ${item.format || 'unknown'}`,
    })),
  };
}

function buildSitemap(items, { updatedIso, siteOrigin = '' }) {
  const urls = [
    '/', '/popular/', '/at-risk/', '/worth-saving/', '/sources/', '/docs/', '/privacy/',
    ...items.map(i => `/model/${i.repo.split('/').map(encodeURIComponent).join('/')}/`),
  ];
  const body = urls.map(u => `  <url><loc>${escapeHtml(siteOrigin + u)}</loc><lastmod>${escapeHtml(updatedIso.slice(0, 10))}</lastmod></url>`).join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    body,
    '</urlset>',
    '',
  ].join('\n');
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[u]}`;
}

const editionCss = readFileSync(new URL('../public/edition-page.css', import.meta.url));
const sharedAlertRules = readFileSync(new URL('../public/alerts.mjs', import.meta.url), 'utf8')
  .replace(/^export (?=function )/gm, '');
const editionPageJs = Buffer.concat([
  readFileSync(new URL('../public/edition-page.js', import.meta.url)),
  Buffer.from('\n' + readFileSync(new URL('../public/saved-watch-alerts.js', import.meta.url), 'utf8')
    .replace('__SF_ALERT_RULES__', () => sharedAlertRules)),
]);
const editionIcon = readFileSync(new URL('../public/favicon.svg', import.meta.url));
const editionCssPath = `assets/edition-page.${sha256Buf(editionCss).slice(0, 16)}.css`;
const editionJsPath = `assets/edition-page.${sha256Buf(editionPageJs).slice(0, 16)}.js`;
const editionIconPath = `assets/edition-icon.${sha256Buf(editionIcon).slice(0, 16)}.svg`;
const editionAssets = [
  [editionCssPath, editionCss],
  [editionJsPath, editionPageJs],
  [editionIconPath, editionIcon],
];

const editionThemePicker = '<div id="sf-theme-picker" class="sf-theme-picker" hidden role="group" aria-label="Theme"></div>';
const donationFooter = `    <details class="sf-donation"><summary>Support</summary>
      <p>Always free. No login, paywall or paid features. Optional Monero donations.</p>
      <div class="sf-donation-row"><code id="sf-donation-address">4AEbY2KQJKgb4WftVhDSMi8wzpX5c1vSjfpdGBsqqbzpZEwL8bJW3bnBXrc2SVLBMABjJ5ut3UAs3HnLdFeDLcuoHqoFhXX</code></div>
      <p id="sf-copy-donation-status" role="status" aria-live="polite"></p>
    </details>`;

// Label columns for the single-column mobile layout, including without JavaScript.
function labelMobileTables(html) {
  return html.replace(/<table\b([^>]*)>([\s\S]*?)<\/table>/g, (whole, attrs, inner) => {
    const headings = [...inner.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)]
      .map(m => m[1].replace(/<[^>]*>/g, '').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&#39;/g,"'").replace(/&quot;/g,'"'));
    if (!headings.length) return whole;
    let labelled = inner
      .replace(/<tr>/g, '<tr role="row">')
      .replace(/<thead>/g, '<thead role="rowgroup">')
      .replace(/<tbody>/g, '<tbody role="rowgroup">')
      .replace(/<th scope="col">/g, '<th scope="col" role="columnheader">');
    labelled = labelled.replace(/<td>/g, '<td role="cell">');
    const kind = headings.join('|');
    const classes = {
      'Model|Seeders|Format|Size|Swarm': 'sf-table-catalogue',
      'Quant / Spec|Format|Size|Seeders|Swarm': 'sf-table-packs',
      'Source|State|Listings|Last checked': 'sf-table-sources',
    };
    return `<table role="table"${classes[kind] ? ` class="${classes[kind]}"` : ''}${attrs}>${labelled}</table>`;
  });
}

// Preserves the approved black-and-gold accessible design with zero external runtime dependencies.
function renderShellPage({
  title,
  description,
  activeNav,
  bodyHtml,
  editionId,
  freshness,
  searchIndexPath = null,
  canonicalPath = '/',
  rootPrefix = '',
  jsonLd = null,
  browserSearch = null,
}) {
  const navLinks = [
    { id: 'browse', href: `${rootPrefix}/`, label: 'Browse' },
    { id: 'popular', href: `${rootPrefix}/popular/`, label: 'Popular' },
    { id: 'at-risk', href: `${rootPrefix}/at-risk/`, label: 'At risk' },
    { id: 'worth-saving', href: `${rootPrefix}/worth-saving/`, label: 'Worth saving' },
    { id: 'sources', href: `${rootPrefix}/sources/`, label: 'Sources' },
    { id: 'docs', href: `${rootPrefix}/docs/`, label: 'API & data' },
    { id: 'watchlist', href: `${rootPrefix}/?watched=1`, label: 'Watchlist' },
    { id: 'privacy', href: `${rootPrefix}/privacy/`, label: 'Privacy' },
  ];
  const navHtml = navLinks.map(n =>
    `<a href="${n.href}"${n.id === activeNav ? ' aria-current="page" class="nav-active"' : ''}>${n.label}</a>`,
  ).join('');

  const bannerHtml = freshness?.banner
    ? `<div role="status" data-sf-age class="sf-banner sf-banner-${escapeHtml(freshness.severity || 'warning')}">${escapeHtml(freshness.banner)}</div>`
    : '';
  const failedHtml = freshness?.failedRefreshVisible
    ? `<div role="alert" data-sf-failed="built" class="sf-banner sf-banner-error">${escapeHtml(freshness.failedNotice)}</div>`
    : '';
  const editionStamp = freshness?.lastSuccessfulEditionAt
    ? `Last verified edition: <time datetime="${escapeHtml(freshness.lastSuccessfulEditionAt)}">${escapeHtml(freshness.lastSuccessfulEditionAt)}</time> (${escapeHtml(freshness.completeness)})`
    : 'No verified edition timestamp';

  return `<!doctype html>
<html lang="en-AU" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} — Swarm Finder</title>
  <meta name="description" content="${escapeHtml(description)}">
  <link rel="canonical" href="${escapeHtml(canonicalPath)}">
  <link rel="alternate" type="application/atom+xml" title="Swarm Finder Atom Feed" href="${rootPrefix}/feeds/atom.xml">
  <link rel="alternate" type="application/feed+json" title="Swarm Finder JSON Feed" href="${rootPrefix}/feeds/feed.json">
  <meta name="theme-color" content="#0a0908">
  <link rel="icon" type="image/svg+xml" href="${rootPrefix}/${editionIconPath}">
  <script>try { const t = localStorage.getItem('theme'); if (t === 'light' || t === 'high-visibility') document.documentElement.setAttribute('data-theme', t); } catch {}</script>
  <link rel="stylesheet" href="${rootPrefix}/${editionCssPath}">
  ${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''}
</head>
<body data-edition-id="${escapeHtml(editionId)}" data-edition-time="${escapeHtml(freshness?.lastSuccessfulEditionAt || '')}"${searchIndexPath ? ` data-search-index="${escapeHtml(rootPrefix + '/' + searchIndexPath)}"` : ''}${browserSearch ? ` data-view="${escapeHtml(activeNav)}" data-search-client="${rootPrefix}/${browserSearch.clientPath}" data-search-runtime="${rootPrefix}/${browserSearch.runtimePath}" data-search-sha256="${browserSearch.indexSha256}" data-total="${browserSearch.total}" data-last-fetch="${escapeHtml(freshness.lastSuccessfulEditionMs || '')}"` : ''}>
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <header>
    <div class="header-inner">
      <a class="brand" href="${rootPrefix}/"><img src="${rootPrefix}/${editionIconPath}" alt="" width="44" height="44"><span>Swarm <b>Finder</b></span></a>
      <nav aria-label="Primary navigation">${navHtml}</nav>
      ${editionThemePicker}
    </div>
  </header>
  <main id="main-content">
    ${failedHtml}
    ${bannerHtml}
    ${labelMobileTables(bodyHtml)}
  </main>
  <footer>
${donationFooter}
    <p>${editionStamp} · Edition <code>${escapeHtml(editionId)}</code> · <a href="${rootPrefix}/exports/catalog.json">JSON export</a> · <a href="${rootPrefix}/exports/catalog.csv">CSV export</a> · <a href="${rootPrefix}/feeds/atom.xml">Atom feed</a></p>
  </footer>
  <script defer src="${rootPrefix}/${editionJsPath}"></script>
  ${browserSearch ? `<script defer src="${rootPrefix}/${browserSearch.clientPath}"></script>` : ''}
</body>
</html>`;
}

function renderModelRowsTable(items, rootPrefix = '') {
  const rows = items.slice(0, 50).map(item => {
    const href = `${rootPrefix}/model/${String(item.repo).split('/').map(seg => encodeURIComponent(seg.replace(/[^a-zA-Z0-9._-]/g, '_'))).join('/')}/`;
    const gated = Boolean(item.gated || (item.sites || []).some(s => s.gated));
    const action = gated
      ? `<a href="${escapeHtml((item.sites || []).find(s => s.url)?.url || `https://pirateface.co/${item.repo}`)}" rel="noopener">Accept licence at source</a>`
      : (item.magnet ? `<a href="${escapeHtml(item.magnet)}">Magnet</a>` : '<span class="badge">No magnet</span>');
    return `<tr>
      <td><a href="${escapeHtml(href)}">${escapeHtml(item.repo)}</a>${item.quant ? ` <span class="badge">${escapeHtml(item.quant)}</span>` : ''}</td>
      <td>${item.seeders ?? '—'} <span class="sf-meta">(${item.reportedSeeds ?? '—'} reported)</span></td>
      <td>${escapeHtml(item.format || '—')}</td>
      <td>${escapeHtml(formatBytes(item.sizeBytes))}</td>
      <td>${action}</td>
    </tr>`;
  }).join('\n');

  return `<table aria-label="Model catalogue results">
    <thead><tr><th scope="col">Model</th><th scope="col">Seeders</th><th scope="col">Format</th><th scope="col">Size</th><th scope="col">Swarm</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderModelPageHtml(item, relatedRepos, { editionId, freshness, canonicalPath }) {
  const gated = Boolean((item.sites || []).some(s => s.gated) || (item.packs || []).some(p => (p.sites || []).some(s => s.gated)));
  const packsHtml = (item.packs || []).map(p => {
    const pGated = Boolean((p.sites || []).some(s => s.gated));
    const sourceLink = (p.sites || []).find(s => s.url)?.url || `https://pirateface.co/${item.repo}`;
    const swarmCell = pGated
      ? `<a href="${escapeHtml(sourceLink)}" rel="noopener">Licence gate — accept at source</a>`
      : (p.magnet ? `<a href="${escapeHtml(p.magnet)}">Magnet link</a>` : 'Unavailable');
    return `<tr>
      <td>${escapeHtml(p.quant || p.spec || 'Default')}</td>
      <td>${escapeHtml(p.format || '—')}</td>
      <td>${escapeHtml(formatBytes(p.sizeBytes))}</td>
      <td>${p.seeders ?? '—'}</td>
      <td>${swarmCell}</td>
    </tr>`;
  }).join('\n');

  const relatedHtml = relatedRepos.length
    ? `<section aria-labelledby="related-heading"><h2 id="related-heading">Related versions</h2><ul>${relatedRepos.slice(0, 12).map(r => `<li><a href="/model/${r.split('/').map(seg => encodeURIComponent(seg.replace(/[^a-zA-Z0-9._-]/g, '_'))).join('/')}/">${escapeHtml(r)}</a></li>`).join('')}</ul></section>`
    : '';

  const bodyHtml = `
    <h1>${escapeHtml(item.repo)}</h1>
    <p class="sf-meta">Licence: ${escapeHtml(item.license || 'Unknown')} · Format: ${escapeHtml(item.format || 'Unknown')} · Packs: ${item.packCount || 1}${gated ? ' · <span class="badge badge-gold">Licence-gated at source</span>' : ''}</p>
    <section aria-labelledby="packs-heading">
      <h2 id="packs-heading">Available packs</h2>
      <table>
        <thead><tr><th scope="col">Quant / Spec</th><th scope="col">Format</th><th scope="col">Size</th><th scope="col">Seeders</th><th scope="col">Swarm</th></tr></thead>
        <tbody>${packsHtml}</tbody>
      </table>
    </section>
    ${relatedHtml}
  `;

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: item.repo,
    license: item.license || undefined,
    dateModified: item.checked ? new Date(item.checked).toISOString() : freshness.lastSuccessfulEditionAt,
  };

  return renderShellPage({
    title: item.repo,
    description: `Open-weight AI model torrent listing for ${item.repo}`,
    activeNav: 'browse',
    bodyHtml,
    editionId,
    freshness,
    canonicalPath,
    jsonLd,
  });
}

function walkFiles(dir, base = dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, base, acc);
    else acc.push({ rel: relative(base, full), bytes: st.size });
  }
  return acc;
}

/**
 * Build a complete, immutable static edition into a fresh output directory.
 * Never deletes existing directories.
 */
export function buildEdition({
  feeds,
  outDir,
  editionId,
  completeness = 'partial', // 'complete' | 'partial'
  now = Date.now(),
  lastAttemptFailed = false,
  lastFailureReason = null,
  lastCollectionAttemptAt = now,
  generateModelHtmlPages = true,
  shardCount = 128,
  siteOrigin = '',
  previousHistory = null,
} = {}) {
  if (!feeds || typeof feeds !== 'object') throw new Error('feeds object is required');
  if (!outDir) throw new Error('outDir is required');
  if (!editionId) throw new Error('editionId is required');

  const targetDir = resolve(outDir);
  if (existsSync(targetDir) && readdirSync(targetDir).length > 0) {
    throw new Error(`Output directory must be fresh and empty: ${targetDir}`);
  }
  mkdirSync(targetDir, { recursive: true });

  const digests = {};
  const rows = Object.entries(feeds)
    .filter(([k]) => !BOOKKEEPING_FEEDS.has(k))
    .flatMap(([, f]) => (Array.isArray(f?.rows) ? f.rows : []));

  const lastFetch = Math.max(0, ...Object.entries(feeds).filter(([id]) => !(feeds.worthsaving?.dailyRefresh && BOOKKEEPING_FEEDS.has(id))).map(([, f]) => (Number.isFinite(f?.fetchedAt) ? f.fetchedAt : 0))) || now;
  const generatedIso = new Date(now).toISOString();

  const freshness = classifyFreshness({
    lastSuccessfulEditionAt: lastFetch,
    lastCollectionAttemptAt,
    lastAttemptFailed,
    lastFailureReason,
    completeness,
    editionId,
  }, now);

  const allGrouped = listing(rows, { all: true }, now);
  const browseP1 = catalogueView(rows, { view: 'browse', page: 1 }, now, lastFetch);
  const popular = catalogueView(rows, { view: 'popular', page: 1 }, now, lastFetch);
  const atRisk = catalogueView(rows, { view: 'at-risk', page: 1 }, now, lastFetch);
  const worthSaving = worthSavingView(feeds.worthsaving || { rows: [] });
  const sources = sourceSummaries(feeds, now);

  // 1. Compressed raw snapshot (exports/snapshot.json.gz)
  const snapGz = gzipSync(Buffer.from(JSON.stringify(feeds), 'utf8'), { level: 6 });
  writeOut(targetDir, 'exports/snapshot.json.gz', snapGz, digests);

  // 2. Compact content-hashed search index (<500 KB gzip target)
  const searchIndex = buildSearchIndex(rows, {
    editionId,
    generatedAt: now,
    lastFetch,
    completeness,
    worthSavingRows: feeds.worthsaving?.rows || [],
    shardCount,
  });
  const historicalViews = [
    ...(popular.savedRanking ? ['popular'] : []),
    ...(atRisk.savedRanking ? ['at-risk'] : []),
  ];
  if (historicalViews.length) {
    const historical = buildSearchIndex(rows, {
      editionId, generatedAt: lastFetch, lastFetch, completeness,
      worthSavingRows: feeds.worthsaving?.rows || [], shardCount,
    });
    addHistoricalRankings(searchIndex, historical, historicalViews);
  }
  const searchIndexRaw = JSON.stringify(searchIndex);
  const searchIndexHash = sha256Buf(Buffer.from(searchIndexRaw, 'utf8')).slice(0, 12);
  const searchIndexPath = `data/search-index.${searchIndexHash}.json`;
  const searchIndexGzPath = `data/search-index.${searchIndexHash}.json.gz`;
  const searchIndexGz = gzipSync(Buffer.from(searchIndexRaw, 'utf8'), { level: 9 });
  writeOut(targetDir, searchIndexPath, searchIndexRaw, digests);
  writeOut(targetDir, searchIndexGzPath, searchIndexGz, digests);

  // 3. Precomputed JSON views (Browse p1..p5, Popular, At risk, Worth saving, Sources, Status, History, Related)
  for (let p = 1; p <= 5; p++) {
    const pageData = p === 1 ? browseP1 : catalogueView(rows, { view: 'browse', page: p }, now, lastFetch);
    writeOut(targetDir, `data/browse-p${p}.json`, JSON.stringify({ editionId, completeness, generatedAt: generatedIso, ...pageData }), digests);
  }
  writeOut(targetDir, 'data/popular.json', JSON.stringify({
    editionId, completeness, generatedAt: generatedIso,
    measuredAt: new Date(lastFetch).toISOString(),
    measurementCadence: 'daily',
    ...popular,
  }), digests);
  writeOut(targetDir, 'data/at-risk.json', JSON.stringify({
    editionId, completeness, generatedAt: generatedIso,
    measuredAt: new Date(lastFetch).toISOString(),
    measurementCadence: 'daily',
    ...atRisk,
  }), digests);
  writeOut(targetDir, 'data/worth-saving.json', JSON.stringify({ editionId, completeness, generatedAt: generatedIso, ...worthSaving }), digests);
  writeOut(targetDir, 'data/sources.json', JSON.stringify({ editionId, completeness, generatedAt: generatedIso, sources, pings: feeds.pings?.rows || [] }), digests);

  // Related versions index (grouped by owner + base model stem)
  const byOwner = new Map();
  for (const item of allGrouped.items) {
    if (!item.repo || !item.repo.includes('/')) continue;
    const owner = item.repo.split('/')[0].toLowerCase();
    if (!byOwner.has(owner)) byOwner.set(owner, []);
    byOwner.get(owner).push(item.repo);
  }
  const relatedMap = {};
  for (const item of allGrouped.items) {
    if (!item.repo || !item.repo.includes('/')) continue;
    const [owner, name] = item.repo.split('/');
    const stem = name.toLowerCase().split(/[-_.]/)[0];
    const peers = (byOwner.get(owner.toLowerCase()) || [])
      .filter(r => r !== item.repo && r.split('/')[1]?.toLowerCase().startsWith(stem))
      .slice(0, 12);
    if (peers.length) relatedMap[item.repo] = peers;
  }
  writeOut(targetDir, 'data/related.json', JSON.stringify({ editionId, generatedAt: generatedIso, related: relatedMap }), digests);

  // Saved-edition daily history snapshot (allows history display even when mutable DB is unavailable)
  const historyDay = generatedIso.slice(0, 10);
  const historyEntries = {};
  if (previousHistory) {
    const cutoff = new Date(Date.parse(historyDay + 'T00:00:00Z') - 29 * 86400000).toISOString().slice(0, 10);
    for (const [repo, entries] of Object.entries(previousHistory.entries || {})) {
      if (!Array.isArray(entries)) continue;
      const retained = entries.filter(e => e && typeof e.day === 'string' && e.day >= cutoff && e.day < historyDay);
      if (retained.length) Object.defineProperty(historyEntries, repo, { value: retained, enumerable: true, writable: true, configurable: true });
    }
  }
  for (const item of allGrouped.items) {
    const prior = Object.hasOwn(historyEntries, item.repo) ? historyEntries[item.repo] : [];
    Object.defineProperty(historyEntries, item.repo, {
      value: [...prior, { day: historyDay, seeders: item.seeders ?? null, reportedSeeds: item.reportedSeeds ?? null, editionId }],
      enumerable: true, writable: true, configurable: true,
    });
  }
  writeOut(targetDir, 'data/history.json', JSON.stringify({ editionId, day: historyDay, generatedAt: generatedIso, entries: historyEntries }), digests);

  // 4. Lazy-loaded model detail shards (128 shards containing full packs, magnets, licence-gate links, related)
  const shards = new Map();
  for (const item of allGrouped.items) {
    const sid = modelShardId(item.repo, shardCount);
    if (!shards.has(sid)) shards.set(sid, {});
    const safePacks = (item.packs || []).map(p => {
      const pGated = Boolean((p.sites || []).some(s => s.gated));
      return {
        hash: pGated ? null : (p.hash || null),
        magnet: pGated ? null : (p.magnet || null),
        gated: pGated,
        sourceUrl: (p.sites || []).find(s => s.url)?.url || (item.repo ? `https://pirateface.co/${item.repo}` : null),
        quant: p.quant || null,
        spec: p.spec || null,
        format: p.format || null,
        license: p.license || null,
        sizeBytes: p.sizeBytes ?? null,
        seeders: p.seeders ?? null,
        leechers: p.leechers ?? null,
        reportedSeeds: p.reportedSeeds ?? null,
        checked: p.checked || null,
        sites: (p.sites || []).map(s => ({ site: s.site, url: s.url || null, gated: Boolean(s.gated), termsName: s.termsName || null })),
      };
    });
    shards.get(sid)[item.repo] = {
      repo: item.repo,
      license: item.license || null,
      format: item.format || null,
      sizeBytes: item.sizeBytes ?? null,
      seeders: item.seeders ?? null,
      reportedSeeds: item.reportedSeeds ?? null,
      packCount: safePacks.length,
      packs: safePacks,
      related: relatedMap[item.repo] || [],
      watchAlert: savedWatchAlert(item, historyEntries[item.repo]),
    };
  }
  for (const [sid, data] of shards.entries()) {
    writeOut(targetDir, `data/models/${sid}.json`, JSON.stringify({ editionId, shard: sid, models: data }), digests);
  }

  // 5. Exports (JSON, JSON.gz, CSV) — deduplicate raw site payloads so catalog.json stays well under 25 MiB
  const compactExportItems = allGrouped.items.map(item => {
    const gated = Boolean((item.sites || []).some(s => s.gated));
    return {
      repo: item.repo,
      named: Boolean(item.named),
      format: item.format || null,
      quant: item.quant || null,
      license: item.license || null,
      sizeBytes: item.sizeBytes ?? null,
      seeders: item.seeders ?? null,
      leechers: item.leechers ?? null,
      reportedSeeds: item.reportedSeeds ?? null,
      reportedLeechers: item.reportedLeechers ?? null,
      checked: item.checked || null,
      gated,
      hash: gated ? null : (item.hash || null),
      magnet: gated ? null : (item.magnet || null),
      sourceUrl: (item.sites || []).find(s => s.url)?.url || (item.repo ? `https://pirateface.co/${item.repo}` : null),
      sites: [...new Set((item.sites || []).map(s => s.site).filter(Boolean))],
      packCount: item.packCount || 1,
      packs: (item.packs || []).map(p => {
        const pGated = Boolean((p.sites || []).some(s => s.gated));
        return {
          hash: pGated ? null : (p.hash || null),
          magnet: pGated ? null : (p.magnet || null),
          gated: pGated,
          quant: p.quant || null,
          spec: p.spec || null,
          format: p.format || null,
          license: p.license || null,
          sizeBytes: p.sizeBytes ?? null,
          seeders: p.seeders ?? null,
          leechers: p.leechers ?? null,
          reportedSeeds: p.reportedSeeds ?? null,
          checked: p.checked || null,
          sites: [...new Set((p.sites || []).map(s => s.site).filter(Boolean))],
        };
      }),
    };
  });
  const exportJson = JSON.stringify({
    editionId,
    completeness,
    generatedAt: generatedIso,
    lastFetch: new Date(lastFetch).toISOString(),
    total: allGrouped.total,
    swarms: allGrouped.swarms,
    items: compactExportItems,
  });
  writeOut(targetDir, 'exports/catalog.json', exportJson, digests);
  writeOut(targetDir, 'exports/catalog.json.gz', gzipSync(Buffer.from(exportJson, 'utf8'), { level: 6 }), digests);
  writeOut(targetDir, 'exports/catalog.csv', buildCatalogCsv(allGrouped.items), digests);

  // 6. Feeds (Atom & JSON) and Sitemap
  writeOut(targetDir, 'feeds/atom.xml', buildAtomFeed(browseP1.items, { editionId, updatedIso: generatedIso, siteOrigin }), digests);
  writeOut(targetDir, 'feeds/feed.json', JSON.stringify(buildJsonFeed(browseP1.items, { editionId, updatedIso: generatedIso, completeness, siteOrigin }), null, 2), digests);
  writeOut(targetDir, 'sitemap.xml', buildSitemap(allGrouped.items, { updatedIso: generatedIso, siteOrigin }), digests);

  // 7. Status JSON (using unified 26h/48h freshness policy)
  const statusObj = {
    editionId,
    watchAlerts: { shardCount },
    completeness,
    generatedAt: generatedIso,
    ...freshness,
    catalogue: {
      state: freshness.state,
      completeness,
      lastFetch: new Date(lastFetch).toISOString(),
      ageMinutes: freshness.ageMinutes,
      browseModels: browseP1.total,
      groupedExportModels: allGrouped.total,
      swarms: browseP1.swarms,
    },
    sources: {
      healthy: sources.filter(s => s.state === 'healthy').length,
      total: sources.length,
      detail: sources.map(s => ({
        site: s.site, state: s.state, listings: s.count ?? null, retained: Boolean(s.failed && s.count),
        ...(Number.isSafeInteger(s.unknown) && s.unknown > 0 ? { unknownMeasurements: s.unknown } : {}),
      })),
    },
    searchIndex: {
      path: searchIndexPath,
      gzipPath: searchIndexGzPath,
      gzipBytes: searchIndexGz.length,
      rawBytes: Buffer.byteLength(searchIndexRaw),
    },
  };
  writeOut(targetDir, 'data/status.json', JSON.stringify(statusObj, null, 2), digests);


  const browserAssets = browserSearchAssets();
  const browserRuntimePath = `assets/search-runtime.${sha256Buf(browserAssets.runtime).slice(0, 16)}.js`;
  const browserClientPath = `assets/saved-search.${sha256Buf(browserAssets.client).slice(0, 16)}.js`;
  writeOut(targetDir, browserRuntimePath, browserAssets.runtime, digests);
  writeOut(targetDir, browserClientPath, browserAssets.client, digests);
  for (const [rel, content] of editionAssets) writeOut(targetDir, rel, content, digests);
  writeOut(targetDir, 'sw.js', readFileSync(new URL('../public/sw.js', import.meta.url)), digests);

  function browserSearchFor(data) {
    return {
      runtimePath: browserRuntimePath,
      clientPath: browserClientPath,
      indexSha256: sha256Buf(Buffer.from(searchIndexRaw, 'utf8')),
      total: data.total,
    };
  }

  function browserSearchBody(heading, intro, data, view) {
    const action = view === 'browse' ? '/' : `/${view}/`;
    const select = (name, label, values) => `<label for="sf-${name}">${label}
      <select id="sf-${name}" name="${name}"><option value="">Any</option>${values.map(v => {
        const [value, text] = Array.isArray(v) ? v : [v,v];
        return `<option value="${escapeHtml(value)}">${escapeHtml(text)}</option>`;
      }).join('')}</select></label>`;
    const input = (name,label,type='text',attrs='') => `<label for="sf-${name}">${label}<input id="sf-${name}" name="${name}" type="${type}" ${attrs}></label>`;
    const sorted = list => [...list].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
    const sorting = [
      ['repo.asc','Name A–Z'],['repo.desc','Name Z–A'],
      ['reportedSeeds.desc','Most reported seeds'],['reportedSeeds.asc','Fewest reported seeds'],
      ['seeders.desc','Most seeders'],['seeders.asc','Fewest seeders'],
      ['leechers.desc','Most leechers'],['leechers.asc','Fewest leechers'],
      ['minSizeBytes.asc','Smallest download'],['minSizeBytes.desc','Largest minimum download'],
      ['sizeBytes.asc','Smallest pack'],['sizeBytes.desc','Largest pack'],
      ['trackerCount.desc','Most trackers'],['trackerCount.asc','Fewest trackers'],
      ['checked.desc','Latest check'],['checked.asc','Oldest check'],
      ['activity.desc','Most active']
    ];
    return `
      <h1>${heading}</h1>
      <p class="sf-meta">${intro}</p>
      <form id="sf-search-form" class="sf-search" role="search" action="${action}" method="get">
        <div class="sf-search-row">
          <label for="sf-q">${view === 'browse' ? 'Search models' : 'Filter these models'}</label>
          <input id="sf-q" name="q" type="search" placeholder="Search models, quants, or infohashes..." autocomplete="off">
          <button type="submit">${view === 'browse' ? 'Search' : 'Filter'}</button>
        </div>
        <div id="sf-extra" hidden>
          <details>
            <summary>Filters and sorting</summary>
            <div class="sf-filters">
              ${select('source','Source',[['both','OpenTrackr and Pirate Face'],...sorted(searchIndex.dicts.sites)])}
              ${select('availability','Availability',view === 'at-risk'
                ? [['low','1–2 seeders']]
                : [['seeded','Seeded'],['magnet','Has magnet'],['zero','No seeders'],['unknown','Unknown or stale']])}
              ${select('format','Format',[['unknown','Unknown'],...sorted(searchIndex.dicts.formats)])}
              ${select('license','Licence',[['unknown','Unknown'],...sorted(searchIndex.dicts.licenses)])}
              ${input('quant','Quantisation')}
              ${input('owner','Publisher')}
              ${input('hash','Infohash')}
              ${input('minSeeders','Minimum recent seeders','number','min="0" step="1"')}
              ${input('sizeMin','Minimum size (GiB)','number','min="0" step="any"')}
              ${input('sizeMax','Maximum size (GiB)','number','min="0" step="any"')}
              <label for="sf-sort">Sort by<select id="sf-sort" name="sort"><option value="">Default order</option>${sorting.map(([v,t])=>`<option value="${v}">${t}</option>`).join('')}</select></label>
              <label class="sf-check" for="sf-watched"><input id="sf-watched" name="watched" type="checkbox" value="1">Watched only</label>
            </div>
            <div class="sf-search-row">
              <button type="submit">Apply filters</button>
              <button type="button" id="sf-watch-export" class="sf-small">Copy watchlist export</button>
              <button type="button" id="sf-watch-import" class="sf-small">Import watchlist</button>
            </div>
          </details>
          <div class="sf-search-row" style="margin-top:.75rem"><button type="reset">Clear search and filters</button></div>
        </div>
      </form>
      ${view === 'browse' ? `<details id="sf-watch-alerts" hidden>
        <summary>Watchlist alerts</summary>
        <p class="sf-meta">Get browser notifications when a watched model's seeders fall over two or more consecutive days, or when there has been no fresh seeder observation for over 24 hours. Checks happen while a Swarm Finder page is open, using this mirror's saved catalogue. Your watchlist stays in this browser. Alerts apply to watched models, not individual torrents.</p>
        <div class="sf-search-row">
          <button type="button" id="sf-watch-alerts-toggle">Turn on watchlist alerts</button>
          <button type="button" id="sf-watch-alerts-check" hidden>Check watched models now</button>
        </div>
        <p id="sf-watch-alerts-status" class="sf-meta" role="status" aria-live="polite"></p>
        <ul id="sf-watch-alerts-list" aria-label="Current watchlist alerts" style="overflow-wrap:anywhere"></ul>
      </details>` : ''}
      <noscript><p>Search requires JavaScript. The saved first page is shown below, and the complete catalogue is available in the exports at the bottom of this page.</p></noscript>
      <p id="sf-search-status" class="sf-meta" role="status" aria-live="polite" tabindex="-1"></p>
      <button type="button" id="sf-retry" hidden>Retry search</button>
      <div id="sf-results">${renderModelRowsTable(data.items)}</div>
      <nav id="sf-pagination" class="sf-pagination" aria-label="Catalogue pages" hidden></nav>
    `;
  }

  // 8. Primary static HTML pages (usable when JS fails, accessible, zero external runtime deps)
  const browseHtml = renderShellPage({
    title: 'Browse Open-Weight AI Model Torrents',
    description: 'Search and browse saved open-weight AI model torrents from multiple independent sources.',
    activeNav: 'browse',
    editionId,
    freshness,
    searchIndexPath,
    canonicalPath: '/',
    browserSearch: browserSearchFor(browseP1),
    bodyHtml: browserSearchBody('Swarm Finder', `${browseP1.total.toLocaleString('en-AU')} models · ${browseP1.swarms.toLocaleString('en-AU')} swarms · Saved daily edition`, browseP1, 'browse'),
  });
  writeOut(targetDir, 'index.html', browseHtml, digests);

  writeOut(targetDir, 'popular/index.html', renderShellPage({
    title: 'Popular Models',
    description: 'Models ranked by daily measured swarm activity.',
    activeNav: 'popular',
    editionId,
    freshness,
    searchIndexPath,
    canonicalPath: '/popular/',
    browserSearch: browserSearchFor(popular),
    bodyHtml: browserSearchBody('Popular models', `${escapeHtml(freshness.honestRankingNote)} (${popular.total.toLocaleString('en-AU')} models)`, popular, 'popular'),
  }), digests);

  writeOut(targetDir, 'at-risk/index.html', renderShellPage({
    title: 'At-Risk Models',
    description: 'Open-weight models with low or zero daily measured seeders.',
    activeNav: 'at-risk',
    editionId,
    freshness,
    searchIndexPath,
    canonicalPath: '/at-risk/',
    browserSearch: browserSearchFor(atRisk),
    bodyHtml: browserSearchBody('At-risk models', `${escapeHtml(freshness.honestRankingNote)} (${atRisk.total.toLocaleString('en-AU')} models)`, atRisk, 'at-risk'),
  }), digests);

  const worthModels = new Map(allGrouped.items.filter(i => i.repo).map(i => [i.repo.toLowerCase(), i.repo]));
  const worthLabels = { historic: 'Historic models', ranking: 'Highest ranked models', needs: 'Models that need seeding' };
  const worthListHtml = ['historic', 'ranking', 'needs'].map(sec => {
    const arr = worthSaving.sections?.[sec] || [];
    if (!feeds.worthsaving?.dailyRefresh) {
      return `<section><h2>${escapeHtml(sec)}</h2><ul>${arr.map(w => `<li><a href="/model/${String(w.repo || '').split('/').map(seg => encodeURIComponent(seg.replace(/[^a-zA-Z0-9._-]/g, '_'))).join('/')}/">${escapeHtml(w.repo || w.title || '')}</a></li>`).join('')}</ul></section>`;
    }
    const meta = worthSaving.meta.sections?.[sec];
    const date = value => Number.isFinite(value) ? new Date(value).toISOString() : null;
    const observed = date(meta?.observedAt);
    const stamp = value => `<time datetime="${escapeHtml(value)}">${escapeHtml(value)}</time>`;
    const note = meta?.state === 'retained'
      ? `<p>This list could not be refreshed. Showing saved picks${observed ? ` from ${stamp(observed)}` : ''}.</p>`
      : meta?.state === 'unavailable' ? '<p>This list is currently unavailable.</p>'
      : observed ? `<p>As of ${stamp(observed)}.</p>` : '';
    const items = arr.map(w => {
      const repo = typeof w.repo === 'string' ? w.repo : '';
      const valid = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,160}$/.test(repo) &&
        !repo.split('/').some(part => part === '.' || part === '..');
      const model = worthModels.get(repo.toLowerCase());
      const label = escapeHtml(repo || w.name || w.title || '');
      const source = valid ? `https://pirateface.co/${repo.split('/').map(encodeURIComponent).join('/')}` : '';
      let link = label;
      if (model) link = `<a href="/model/${model.split('/').map(seg => encodeURIComponent(seg.replace(/[^a-zA-Z0-9._-]/g, '_'))).join('/')}/">${label}</a>`;
      else if (source) link = `<a href="${escapeHtml(source)}">${label} (Pirate Face)</a>`;
      const details = [];
      if (w.gated) {
        details.push(source ? `<a href="${escapeHtml(source)}">Review licence terms on Pirate Face</a>` : 'Licence acceptance required');
      } else {
        details.push(`Seeders: ${Number.isFinite(w.seeders) ? escapeHtml(w.seeders) : 'unknown'}`);
        if (typeof w.magnet === 'string' && /^magnet:\?/i.test(w.magnet)) {
          details.push(`<a href="${escapeHtml(w.magnet)}">Magnet link</a>`);
        }
        if (w.downloadRetained) {
          const old = date(w.downloadCheckedAt);
          details.push(`Saved download${old ? ` from ${stamp(old)}` : '; date unknown'}`);
        }
      }
      return `<li>${link} — ${details.join(' · ')}</li>`;
    }).join('');
    return `<section><h2>${escapeHtml(worthLabels[sec])}</h2>${note}${arr.length ? `<ul>${items}</ul>` : (meta?.state === 'live' ? '<p>No models are listed.</p>' : '')}</section>`;
  }).join('\n');
  writeOut(targetDir, 'worth-saving/index.html', renderShellPage({
    title: 'Worth Saving',
    description: 'Priority open-weight models worth preserving.',
    activeNav: 'worth-saving',
    editionId,
    freshness,
    canonicalPath: '/worth-saving/',
    bodyHtml: `<h1>Worth saving</h1>${worthListHtml}`,
  }), digests);

  const sourcesHtml = sources.map(s => {
    const unknown = Number.isSafeInteger(s.unknown) && s.unknown > 0 ? ` · ${s.unknown} tracker measurements unknown` : '';
    return `<tr><td>${escapeHtml(s.site)}</td><td>${escapeHtml(s.state)}${unknown}</td><td>${s.count ?? 0}</td><td>${s.fetchedAt ? escapeHtml(new Date(s.fetchedAt).toISOString()) : '—'}</td></tr>`;
  }).join('\n');
  writeOut(targetDir, 'sources/index.html', renderShellPage({
    title: 'Sources & Coverage',
    description: 'Upstream source health and collection coverage.',
    activeNav: 'sources',
    editionId,
    freshness,
    canonicalPath: '/sources/',
    bodyHtml: `<h1>Sources &amp; coverage</h1><table><thead><tr><th scope="col">Source</th><th scope="col">State</th><th scope="col">Listings</th><th scope="col">Last checked</th></tr></thead><tbody>${sourcesHtml}</tbody></table>`,
  }), digests);

  writeOut(targetDir, 'docs/index.html', renderShellPage({
    title: 'API & Data',
    description: 'Public query API, feeds, and exports documentation.',
    activeNav: 'docs',
    editionId,
    freshness,
    canonicalPath: '/docs/',
    bodyHtml: `<h1>API &amp; data</h1><p>Ordinary searches operate on saved daily editions. Voting has been permanently removed (retired endpoints return HTTP 410 Gone).</p><ul><li><code>GET /api/catalog</code> — search, filter, sort, paginate, and export saved listings</li><li><code>GET /api/status</code> — edition freshness, completeness, and source coverage</li><li><code>GET /api/history?repo=...</code> — daily seeder history and at-risk streaks</li><li><code>GET /feeds/atom.xml</code> and <code>/feeds/feed.json</code> — syndication feeds</li></ul>`,
  }), digests);

  writeOut(targetDir, 'privacy/index.html', renderShellPage({
    title: 'Privacy',
    description: 'Swarm Finder privacy practices.',
    activeNav: 'privacy',
    editionId,
    freshness,
    canonicalPath: '/privacy/',
    bodyHtml: `<h1>Privacy</h1><p>Swarm Finder requires no accounts, sets no tracking cookies, and keeps watchlists and watchlist alert settings in your browser only. Aggregate visitor counters use daily salted hashes and never store raw IP addresses.</p>`,
  }), digests);

  // 9. Individual static model HTML pages (respecting <20,000 file limit & <25 MiB per file)
  let modelPagesWritten = 0;
  if (generateModelHtmlPages) {
    for (const item of allGrouped.items) {
      if (!item.repo || !item.repo.includes('/')) continue;
      const safePath = item.repo.split('/').map(seg => seg.replace(/[^a-zA-Z0-9._-]/g, '_')).join('/');
      const rel = `model/${safePath}/index.html`;
      const html = renderModelPageHtml(item, relatedMap[item.repo] || [], {
        editionId,
        freshness,
        canonicalPath: `/model/${item.repo.split('/').map(encodeURIComponent).join('/')}/`,
      });
      writeOut(targetDir, rel, html, null);
      modelPagesWritten++;
    }
  }

  // 10. Compute file stats & write manifest.json
  const allFiles = walkFiles(targetDir);
  const totalFiles = allFiles.length + 1; // +1 for manifest.json
  const totalBytes = allFiles.reduce((s, f) => s + f.bytes, 0);
  const maxFile = allFiles.reduce((best, f) => (f.bytes > best.bytes ? f : best), { rel: '', bytes: 0 });

  const manifest = {
    schemaVersion: 1,
    editionId,
    completeness,
    generatedAt: generatedIso,
    generatedAtMs: now,
    lastFetchIso: new Date(lastFetch).toISOString(),
    lastFetchMs: lastFetch,
    searchIndexPath,
    browserSearch: { clientPath: browserClientPath, runtimePath: browserRuntimePath },
    pageAssets: { stylePath: editionCssPath, scriptPath: editionJsPath, iconPath: editionIconPath },
    searchIndexGzPath,
    searchIndexGzipBytes: searchIndexGz.length,
    searchIndexRawBytes: Buffer.byteLength(searchIndexRaw),
    counts: {
      browseModels: browseP1.total,
      groupedExportModels: allGrouped.total,
      popularModels: popular.total,
      atRiskModels: atRisk.total,
      swarms: browseP1.swarms,
      sources: sources.length,
      modelPagesWritten,
      modelShardsWritten: shards.size,
    },
    limits: {
      totalFiles,
      within20kFileLimit: totalFiles < 20000,
      totalBytes,
      maxFilePath: maxFile.rel,
      maxFileBytes: maxFile.bytes,
      within25MiBFileLimit: maxFile.bytes < 25 * 1024 * 1024,
    },
    digests,
  };
  writeFileSync(join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { outDir: targetDir, manifest };
}

/**
 * Generate a standalone offline-capable emergency recovery package in a separate
 * uniquely named directory with zero external runtime dependencies.
 */
export function buildRecoveryPackage(editionDir, recoveryDir) {
  const src = resolve(editionDir);
  const dest = resolve(recoveryDir);
  if (!existsSync(join(src, 'manifest.json'))) {
    throw new Error(`Edition manifest not found in ${src}`);
  }
  if (existsSync(dest) && readdirSync(dest).length > 0) {
    throw new Error(`Recovery destination must be fresh and empty: ${dest}`);
  }
  mkdirSync(dest, { recursive: true });

  const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
  const toCopy = [
    'manifest.json',
    'index.html',
    'exports/snapshot.json.gz',
    'exports/catalog.csv',
    'data/status.json',
    'data/sources.json',
    manifest.searchIndexPath,
    manifest.searchIndexGzPath,
  ].filter(Boolean);

  for (const rel of toCopy) {
    const from = join(src, rel);
    if (!existsSync(from)) continue;
    const to = join(dest, rel);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to);
  }

  if (manifest.browserSearch) {
    for (const rel of [manifest.browserSearch.clientPath, manifest.browserSearch.runtimePath]) {
      const from = join(src, rel);
      const to = join(dest, rel);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to);
      toCopy.push(rel);
    }
    const recoveryIndex = join(dest, 'index.html');
    const html = readFileSync(recoveryIndex, 'utf8');
    writeFileSync(recoveryIndex, html.replace('<body ', '<body data-recovery="true" '));
    const recoveryManifest = {...manifest, recovery: true, digests: {...manifest.digests, 'index.html': sha256Buf(readFileSync(recoveryIndex))}};
    // The recovery reader contains only a subset of the full edition.
    recoveryManifest.digests = Object.fromEntries(Object.entries(recoveryManifest.digests).filter(([rel]) => existsSync(join(dest, rel))));
    writeFileSync(join(dest, 'manifest.json'), JSON.stringify(recoveryManifest, null, 2) + '\n');
  }

  if (manifest.pageAssets) {
    for (const rel of Object.values(manifest.pageAssets)) {
      const to = join(dest, rel);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(join(src, rel), to);
      toCopy.push(rel);
    }
    // Relative presentation assets let the recovery reader retain its design
    // when the HTML file itself is opened directly from disk.
    const recoveryIndex = join(dest, 'index.html');
    let html = readFileSync(recoveryIndex, 'utf8');
    for (const rel of Object.values(manifest.pageAssets)) {
      html = html.split(`"/${rel}"`).join(`"./${rel}"`);
    }
    writeFileSync(recoveryIndex, html);
    const recoveryManifest = JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8'));
    for (const rel of [...Object.values(manifest.pageAssets), 'index.html']) {
      recoveryManifest.digests[rel] = sha256Buf(readFileSync(join(dest, rel)));
    }
    writeFileSync(join(dest, 'manifest.json'), JSON.stringify(recoveryManifest, null, 2) + '\n');
  }

  writeFileSync(join(dest, 'RECOVERY-README.txt'), [
    'Swarm Finder — Standalone Emergency Recovery Package',
    `Edition ID: ${manifest.editionId}`,
    `Completeness: ${manifest.completeness}`,
    `Generated: ${manifest.generatedAt}`,
    '',
    'This package contains verified saved catalogue data (snapshot.json.gz, catalog.csv,',
    'compact search index, and static HTML) with zero dependency on Vercel, GitHub,',
    'or the canonical site. Open index.html or serve this directory with any static HTTP server.',
    '',
  ].join('\n'), 'utf8');

  return { recoveryDir: dest, editionId: manifest.editionId, filesCopied: toCopy.length + 1 };
}
