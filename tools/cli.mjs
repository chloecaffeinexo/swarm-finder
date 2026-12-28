// Swarm Finder command line. A single zero-dependency Node 22 script that
// talks to the public API, for power users and shell scripts. Nothing here
// fetches from any torrent site directly; it reads what the site already
// published, and it respects the API's rate limits by simply reporting 429s.
//
//   node tools/cli.mjs search qwen
//   node tools/cli.mjs show mistralai/Mistral-7B-Instruct-v0.3
//   node tools/cli.mjs magnets "qwen 3"              # magnets only, one per line
//   node tools/cli.mjs magnets --view at-risk --limit 50
//   node tools/cli.mjs magnets --view worth-saving --limit 25
//   node tools/cli.mjs magnets --view at-risk --owner Qwen --format gguf --all-pages
//   node tools/cli.mjs at-risk | popular             # first page of a view
//   node tools/cli.mjs history owner/name --days 30
//   node tools/cli.mjs watchlist --file sf-watch.json
//   node tools/cli.mjs dump                          # the daily catalogue magnet
//   node tools/cli.mjs status                        # live/cached state, one screen
//   node tools/cli.mjs visits --days 30              # aggregate visit counts
//   node tools/cli.mjs health                        # freshness, sources, budgets, pings
//   node tools/cli.mjs check                         # exit 1 if anything is wrong
//
// SWARM_URL overrides the site (default https://swarm.qcai.uk).
import { parseWatchlistFile } from '../lib/watchlist.mjs';
import { loadMirrorSummary, summariseMirrors } from '../lib/mirrors.mjs';

const BASE = (process.env.SWARM_URL || 'https://swarm.qcai.uk').replace(/\/+$/, '');
// The daily dump lives on the seedbox origin, not on the site, so it is the
// thing that still works when the site itself does not answer.
const DUMP_ORIGIN = 'https://data.qcai.uk';
const VIEWS = new Set(['browse', 'popular', 'at-risk', 'worth-saving']);
const MAX_DAYS = 30;

export function fmtCount(n) {
  return n == null ? 'unknown' : String(n);
}

export function fmtSize(bytes) {
  if (bytes == null) return 'unknown size';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes, i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
  return `${parseFloat(value.toFixed(1))} ${units[i]}`;
}

export function fmtItems(data) {
  return (data.items || []).map(item =>
    `${item.repo} — ${fmtCount(item.seeders)} seeders, ${fmtCount(item.leechers)} leechers, ${fmtSize(item.sizeBytes)}`
    + (item.quant ? `, ${item.quant}` : '')
    + (item.stale ? ', stale' : '')
    + (item.trend ? `, ${item.trend.direction}` : '')
    + (item.streak > 1 ? `, ${item.streak} days at risk` : '')
    + (item.magnet ? `\n  ${item.magnet}` : ''));
}

export function fmtHistory(history) {
  if (!history || !history.days?.length) return 'No history for that model yet.';
  // The delta is measured over the requested window, which defaults to the
  // seven days the site has always labelled; a response without a window field
  // is the old seven-day shape and must keep reading as one.
  const window = history.window || 7;
  const counts = history.seeders.map((v, i) => `${history.days[i]}: ${v == null ? 'unknown' : v}`);
  const delta = history.delta == null ? '' : ` (${history.delta > 0 ? '+' : ''}${history.delta} over ${window} days)`;
  const streak = history.streak > 0
    ? `\nAt risk for ${history.streak} consecutive day${history.streak === 1 ? '' : 's'} (two seeders or fewer).`
    : '';
  const span = history.days.length === 1 ? '1 day' : `${history.days.length} days`;
  return `Seeders by UTC day, last ${span}: ${history.direction}${delta}\n${counts.join('\n')}${streak}`;
}

// The estimator's own health. A stopped DHT Action is otherwise invisible: the
// estimates simply stop appearing, which reads exactly like "no peers".
export function fmtDht(dht) {
  if (!dht || !dht.published) {
    return 'DHT estimates: nothing published yet (the estimator has not run, or the site has not ingested a run).';
  }
  const age = dht.ageHours == null ? 'unknown age' : `${dht.ageHours} hours old`;
  const coverage = dht.coverage == null ? '' : `, ${Math.round(dht.coverage * 100)}% of listed swarms carry one`;
  const state = dht.expired ? 'STOPPED, estimates withdrawn'
    : dht.stale ? 'stale, estimates withdrawn' : 'live';
  return `DHT estimates: ${fmtCount(dht.hashes)} hashes, ${age}${coverage} — ${state}`;
}

// The per-cycle enrichment budgets, so a queue that is not draining is visible
// rather than a silent slow-down.
export function fmtBudgets(budgets) {
  const lines = [];
  if (budgets?.enrichment) {
    const e = budgets.enrichment;
    lines.push(`Enrichment queue: ${e.checked ?? 0} checked this cycle, ${e.pending ?? 0} still queued` +
      `${e.failed ? ', last fetch failed' : ''}`);
  }
  if (budgets?.pirateface) {
    const p = budgets.pirateface;
    lines.push(`Pirate Face sweep: ${p.checked ?? 0} repositories checked this cycle` +
      `${p.partial ? ', partial by design' : ''}${p.failed ? ', incomplete' : ''}`);
  }
  return lines.join('\n');
}

export function fmtHealth(data) {
  const age = data.lastFetch ? Math.round((Date.now() - data.lastFetch) / 60000) : null;
  const lines = [`Catalogue fetched ${age == null ? 'unknown' : `${age} minutes ago`}, ${fmtCount(data.total)} models`];
  for (const s of data.sources || []) {
    lines.push(`${s.site}: ${s.count} listings, ${s.measured} with counts${s.failed ? ', last fetch failed' : ''}`);
  }
  for (const p of data.pings || []) {
    lines.push(`${p.name}: ${p.ok ? 'up' : p.lastOk ? 'down' : 'no answer yet'}`);
  }
  const dht = fmtDht(data.dht);
  if (dht) lines.push(dht);
  const budgets = fmtBudgets(data.budgets);
  if (budgets) lines.push(budgets);
  if (data.degraded) {
    lines.push('Serving retained data: the live cache was unavailable, so these numbers are the last good copy.');
  }
  return lines.join('\n');
}

// Problems worth waking someone for, as a list of one-line sentences. Kept
// separate from the rendering because a checker has to be able to fail a build
// on the same judgement a person reads, and because the thresholds are the
// whole point: a stale catalogue, a source that has stopped answering, an
// estimator that has withdrawn its numbers, and an enrichment queue that is
// not draining.
export function evaluateHealth(data, now = Date.now()) {
  const problems = [];
  const age = data.lastFetch ? Math.round((now - data.lastFetch) / 60000) : null;
  if (age == null) problems.push('The catalogue has never reported a fetch time.');
  else if (age > 27*60) problems.push(`The catalogue has not refreshed for ${age} minutes (the schedule fires daily).`);
  else if (age > 26*60) problems.push(`The catalogue is ${age} minutes old, past its 26-hour freshness flag.`);
  for (const s of data.sources || []) {
    if (!s.count) problems.push(`${s.site} returned no listings.`);
    else if (s.failed) problems.push(`${s.site} failed its last fetch and is serving retained rows` +
      `${s.failureReason ? ` (${s.failureReason})` : ''}.`);
  }
  for (const p of data.pings || []) {
    if (!p.ok) problems.push(`${p.name} did not answer its last ping${p.lastOk ? '' : ' and never has'}.`);
  }
  if (data.dht && (data.dht.expired || !data.dht.published)) {
    problems.push(data.dht.published
      ? 'The DHT estimator has stopped: its newest measurement is more than three days old.'
      : 'No DHT estimate publication has been ingested.');
  }
  if (data.degraded) problems.push('The response came from retained data, not the live cache.');
  if (data.dump) {
    if (data.dump.state === 'unavailable') problems.push('The daily dump is unavailable.');
    else if (data.dump.state === 'delayed') problems.push(`The daily dump is delayed (latest dated ${data.dump.date || 'unknown'}, over 36 hours old).`);
    else if (data.dump.state === 'unknown') problems.push('The daily dump status is unknown (no dump date observed).');
  }
  return problems;
}

// The status endpoint in words: one screen telling live from cached from stale,
// which is what a person checking the site actually wants to know.
export function fmtStatus(data) {
  const lines = [];
  lines.push(`${data.live ? 'Live' : 'Not live'}: ${data.serving || 'state unknown'}.`);
  if (data.catalogue?.lastFetch) {
    lines.push(`Catalogue updated ${data.catalogue.ageMinutes} minutes ago` +
      `${data.catalogue.mirror ? ' (backup mirror)' : ''}, ` +
      `${fmtCount(data.catalogue.models)} models, ${fmtCount(data.catalogue.swarms)} swarms.`);
  }
  if (data.sources?.detail) {
    const healthy = data.sources.healthy ?? 0;
    lines.push(`Sources: ${healthy}/${data.sources.total || data.sources.detail.length} healthy.`);
    if (data.sources.retained?.rows > 0) {
      const names = (data.sources.retained.sources || []).map(s => s.site).join(', ');
      lines.push(`Retained rows: ${data.sources.retained.rows} listings from failed sources (${names}).`);
    }
  }
  if (data.dump) {
    const dateNote = data.dump.date ? ` (dated ${data.dump.date} UTC)` : '';
    const checkedNote = data.dump.lastRetrievedAt ? `, checked ${data.dump.lastRetrievedAt}` : '';
    lines.push(`Daily dump: ${data.dump.state}${dateNote}${checkedNote}.`);
  }
  const dht = fmtDht(data.dht);
  if (dht) lines.push(dht);
  if (data.mirrors?.verified?.length) {
    const alt = data.mirrors.verified.map(m => `${m.url} (${m.role})`).join(', ');
    lines.push(`Verified mirrors: ${alt}`);
  }
  if (data.offline?.dump) lines.push(`If this site is down: ${data.offline.dump}`);
  return lines.join('\n');
}

export function fmtMirrors(data, now = Date.now()) {
  const summary = Array.isArray(data?.mirrors) ? summariseMirrors(data.mirrors, now) : data;
  const lines = ['Swarm Finder mirror directory:'];
  const verified = summary?.verified || [];
  const stale = summary?.stale || [];
  const unverified = summary?.unverified || [];
  lines.push(`Verified (${verified.length}):`);
  for (const m of verified) {
    lines.push(`  - [${m.role}] ${m.url} - ${m.operator} (verified ${m.verifiedAt})`);
  }
  const redirects = summary?.redirects || [];
  if (redirects.length) {
    // Named apart from the mirrors on purpose: an address that redirects adds
    // no redundancy, and a reader checking survival needs to know which is which.
    lines.push(`Redirecting to the origin (${redirects.length}, not a copy):`);
    for (const m of redirects) {
      lines.push(`  - [${m.role}] ${m.url} -> ${m.redirectTo} - ${m.operator}` +
        (m.state === 'stale' ? ` (expired ${m.expiresAt})` : ''));
    }
  }
  if (stale.length) {
    lines.push(`Stale (${stale.length}, shown separately):`);
    for (const m of stale) lines.push(`  - [${m.role}] ${m.url} - ${m.operator} (expired ${m.expiresAt})`);
  }
  if (unverified.length) {
    lines.push(`Unverified (${unverified.length}, shown separately):`);
    for (const m of unverified) lines.push(`  - [${m.role || 'unknown'}] ${m.url} - ${m.operator || 'unknown operator'}`);
  }
  return lines.join('\n');
}

// A watchlist travels between machines. Accepts browser v2 exports
// ({version: 2, watches, packs}), legacy repo arrays, catalogue exports
// ({rows}/{items}) and one owner/name or torrent hash per line. Rejects
// unknown or malformed JSON before any network call.
export { parseWatchlistFile };

export function parseWatchlist(text) {
  return parseWatchlistFile(text).watches;
}

export async function renderWatchlist(text, fetchApi = api) {
  const { watches, packs } = parseWatchlistFile(text);
  if (!watches.length && !packs.length) {
    throw Error('No valid model IDs or torrent hashes found in watchlist.');
  }
  const out = [];
  let rateLimited = false;
  for (const repo of watches) {
    if (rateLimited) {
      out.push(`${repo} — skipped (rate limit reached)`);
      continue;
    }
    let data;
    try { data = await fetchApi(`/api/catalog?q=${encodeURIComponent(repo)}`); }
    catch (error) {
      out.push(`${repo} — unavailable (${error.message})`);
      if (/rate limit|429/i.test(String(error.message || ''))) rateLimited = true;
      continue;
    }
    const item = (data.items || []).find(i => String(i.repo || '').toLowerCase() === repo.toLowerCase());
    out.push(item ? fmtItems({ items: [item] })[0] : `${repo} — not found in the catalogue`);
  }
  for (const hash of packs) {
    out.push(`Torrent ${hash} — watched pack preserved (pack-only lookup is not supported by the CLI yet)`);
  }
  return out.join('\n');
}

const HEX40 = /^[a-f0-9]{40}$/i;
const HEX64 = /^[a-f0-9]{64}$/i;

function fmtIso(ts) {
  if (!ts) return 'unknown time';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? String(ts) : d.toISOString();
}

export function magnetFromExportRow(row) {
  if (!row || typeof row !== 'object') return null;
  if (typeof row.magnet === 'string' && row.magnet.startsWith('magnet:?')) return row.magnet;
  const hash = String(row.hash || row.infohash || '').trim().toLowerCase();
  const dn = row.model || row.repo ? `&dn=${encodeURIComponent(row.model || row.repo)}` : '';
  if (HEX40.test(hash)) return `magnet:?xt=urn:btih:${hash}${dn}`;
  if (HEX64.test(hash)) return `magnet:?xt=urn:btmh:1220${hash}${dn}`;
  return null;
}

export function fmtWorthSaving(data, warn = () => {}) {
  const meta = data?.meta || {};
  const sections = data?.sections || {};
  const historic = Array.isArray(sections.historic) ? sections.historic : [];
  const ranking = Array.isArray(sections.ranking) ? sections.ranking : [];
  const needs = Array.isArray(sections.needs) ? sections.needs : [];
  const total = historic.length + ranking.length + needs.length;
  const state = meta.state || (!total ? 'unavailable' : (meta.retained || meta.failed ? 'retained' : 'live'));

  if (data?.partial) {
    warn('Warning: Catalogue response is partial; some live counts or sources may be missing.');
  }
  if (state === 'unavailable' || !total) {
    warn('Warning: Worth saving picks are currently unavailable.');
    return 'Worth saving picks are currently unavailable.';
  }
  if (state === 'retained') {
    warn(`Warning: Worth saving picks are retained from an earlier snapshot (retained at ${fmtIso(meta.retainedAt)}, observed at ${fmtIso(meta.observedAt)}).`);
  }

  const renderSection = (title, rows) => {
    if (!rows.length) return [];
    const lines = [`${title} (${rows.length}):`];
    for (const row of rows) {
      lines.push(
        `  ${row.repo} — ${fmtCount(row.seeders)} seeders, ${fmtCount(row.leechers)} leechers, ${fmtSize(row.sizeBytes)}`
        + (row.magnet ? `\n    ${row.magnet}` : '')
      );
    }
    return lines;
  };

  return [
    ...renderSection('Historic picks (Pirate Face selection)', historic),
    ...renderSection('Top ranked open models (Artificial Analysis)', ranking),
    ...renderSection('Unseeded in demand (Pirate Face selection)', needs),
  ].join('\n');
}

// Flags are separated from free text before anything is interpreted, so
// `magnets --view at-risk` and `magnets qwen 3` both work and a query is never
// mistaken for a flag value.
export function parseArgs(argv = []) {
  const flags = {};
  const words = [];
  const takesValue = new Set([
    'view', 'limit', 'days', 'file',
    'owner', 'format', 'min-seeders', 'minSeeders', 'hash',
    'page', 'page-size', 'export-limit',
  ]);
  for (let i = 0; i < argv.length; i++) {
    const token = String(argv[i]);
    if (!token.startsWith('--')) { words.push(token); continue; }
    const eq = token.indexOf('=');
    const rawName = eq === -1 ? token.slice(2) : token.slice(2, eq);
    const inline = eq === -1 ? null : token.slice(eq + 1);
    const name = rawName.trim();
    if (inline != null) flags[name] = inline;
    else if (takesValue.has(name)) flags[name] = argv[++i] ?? '';
    else flags[name] = true;
  }
  return { flags, words, command: words[0] || '', query: words.slice(1).join(' ').trim() };
}

function parseMinSeeders(flags) {
  const raw = flags['min-seeders'] ?? flags.minSeeders;
  if (raw === undefined || raw === '' || raw === false) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw Error('--min-seeders must be a non-negative integer');
  return Math.floor(n);
}

export async function collectMagnets(options = {}, fetchApi = api, warn = msg => console.error(msg)) {
  const {
    view = null,
    query = '',
    owner = '',
    format = '',
    hash = '',
    minSeeders = null,
    limit = 0,
    page = 1,
    pageSize = 0,
    allPages = false,
  } = options;

  if (view === 'worth-saving') {
    const data = await fetchApi('/api/catalog?view=worth-saving');
    const meta = data?.meta || {};
    const sections = data?.sections || {};
    const rows = [
      ...(Array.isArray(sections.historic) ? sections.historic : []),
      ...(Array.isArray(sections.ranking) ? sections.ranking : []),
      ...(Array.isArray(sections.needs) ? sections.needs : []),
    ];
    const state = meta.state || (!rows.length ? 'unavailable' : (meta.retained || meta.failed ? 'retained' : 'live'));
    if (data?.partial) {
      warn('Warning: Catalogue response is partial; some live counts or sources may be missing.');
    }
    if (state === 'unavailable' || !rows.length) {
      warn('Warning: Worth saving picks are currently unavailable.');
      return '';
    }
    if (state === 'retained') {
      warn(`Warning: Worth saving picks are retained from an earlier snapshot (retained at ${fmtIso(meta.retainedAt)}, observed at ${fmtIso(meta.observedAt)}).`);
    }
    const ownerLower = String(owner || '').trim().toLowerCase();
    const hashLower = String(hash || '').trim().toLowerCase();
    const seen = new Set();
    const magnets = [];
    for (const row of rows) {
      if (ownerLower && String(row.repo || '').split('/')[0].toLowerCase() !== ownerLower) continue;
      if (hashLower && String(row.infohash || row.hash || '').toLowerCase() !== hashLower) continue;
      if (minSeeders != null && (!Number.isFinite(row.seeders) || row.seeders < minSeeders)) continue;
      const magnet = magnetFromExportRow(row);
      if (!magnet || seen.has(magnet)) continue;
      seen.add(magnet);
      magnets.push(magnet);
      if (limit > 0 && magnets.length >= limit) break;
    }
    return magnets.join('\n');
  }

  if (!view && !query && !owner && !format && !hash && minSeeders == null) {
    throw Error('magnets needs a query, --view <view>, or a filter (--owner, --format, --hash, --min-seeders)');
  }

  const startPage = Math.max(1, Math.floor(Number(page) || 1));
  const rawLimit = pageSize || (!allPages && limit > 0 ? limit : 1000);
  const exportLimit = Math.max(1, Math.min(5000, Math.floor(Number(rawLimit) || 1000)));
  const seen = new Set();
  const magnets = [];
  let currentPage = startPage;
  let warnedPartial = false;
  let warnedCap = false;

  while (true) {
    const params = new URLSearchParams();
    params.set('export', '1');
    if (view) params.set('view', view);
    if (query) params.set('q', query);
    if (owner) params.set('owner', owner);
    if (format) params.set('format', format);
    if (hash) params.set('hash', hash);
    if (minSeeders != null) params.set('minSeeders', String(minSeeders));
    params.set('exportPage', String(currentPage));
    params.set('exportLimit', String(exportLimit));

    const data = await fetchApi(`/api/catalog?${params.toString()}`);
    if (data?.partial && !warnedPartial) {
      warn('Warning: Export response is partial; some live counts or sources may be missing.');
      warnedPartial = true;
    }
    if (data?.capWarning && !warnedCap) {
      warn(`Warning: Export size is nearing the ${data.cap ?? 20000}-row cap (${data.totalRows} rows, ${data.utilisationPct}% used, ${data.headroom} headroom). Narrow filters or paginate with --all-pages.`);
      warnedCap = true;
    }
    const rows = Array.isArray(data?.rows) ? data.rows : (Array.isArray(data?.items) ? data.items : []);
    for (const row of rows) {
      const magnet = magnetFromExportRow(row);
      if (!magnet || seen.has(magnet)) continue;
      seen.add(magnet);
      magnets.push(magnet);
      if (limit > 0 && magnets.length >= limit) break;
    }

    const totalPages = Math.max(1, Number(data?.pages) || 1);
    const isTruncated = Boolean(data?.truncated) || currentPage < totalPages;
    if (limit > 0 && magnets.length >= limit) {
      if (isTruncated && !allPages) {
        warn(`Warning: Results are truncated (showing page ${currentPage} of ${totalPages}, ${data?.totalRows ?? rows.length} total packs). Pass --all-pages or --page <N> to fetch more.`);
      }
      break;
    }
    if (allPages && isTruncated && currentPage < totalPages) {
      currentPage += 1;
      continue;
    }
    if (!allPages && isTruncated) {
      warn(`Warning: Results are truncated (showing page ${currentPage} of ${totalPages}, ${data?.totalRows ?? rows.length} total packs). Pass --all-pages or --page <N> to fetch more.`);
    }
    break;
  }

  return magnets.join('\n');
}

const RETRYABLE_STATUS = new Set([502, 503, 504]);

function parseRetryAfterMs(header) {
  if (!header) return null;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

export async function fetchWithRetry(url, options = {}, {
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  maxRetries = 2,
  baseDelayMs = 250,
  maxDelayMs = 2000,
  maxRetryAfterMs = 5000,
} = {}) {
  let attempt = 0;
  while (true) {
    try {
      const res = await fetchImpl(url, options);
      if (res.status === 429) {
        const retryMs = parseRetryAfterMs(res.headers?.get?.('retry-after'));
        if (attempt < maxRetries && retryMs != null && retryMs <= maxRetryAfterMs) {
          attempt += 1;
          await sleep(retryMs);
          continue;
        }
        return res;
      }
      if (RETRYABLE_STATUS.has(res.status) && attempt < maxRetries) {
        const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
        attempt += 1;
        await sleep(delay);
        continue;
      }
      return res;
    } catch (err) {
      if (err?.name === 'AbortError' || options?.signal?.aborted || attempt >= maxRetries) {
        throw err;
      }
      const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
      attempt += 1;
      await sleep(delay);
    }
  }
}

async function api(path, accept = 'application/json') {
  const res = await fetchWithRetry(BASE + path, { headers: { accept }, signal: AbortSignal.timeout(30000) });
  if (res.status === 429) {
    const retry = res.headers.get('retry-after');
    throw Error(`Rate limit reached. Retry after ${retry ?? 'a while'}: ${BASE} documents the limits.`);
  }
  if (!res.ok) throw Error(`${res.status} ${res.statusText} from ${path}`);
  return accept === 'application/json' ? res.json() : res.text();
}

async function run(argv) {
  const { flags, command, query } = parseArgs(argv);
  if (typeof flags.view === 'string' && flags.view && !VIEWS.has(flags.view)) {
    throw Error(`Unknown view: ${flags.view}. Expected one of: browse, popular, at-risk, worth-saving`);
  }
  const view = typeof flags.view === 'string' && VIEWS.has(flags.view) ? flags.view : null;
  const limit = Math.max(0, Math.floor(Number(flags.limit) || 0));
  const page = Math.max(1, Math.floor(Number(flags.page) || 1));
  const pageSize = Math.max(0, Math.floor(Number(flags['page-size'] ?? flags['export-limit']) || 0));
  const allPages = Boolean(flags['all-pages']);
  const days = Math.max(1, Math.min(MAX_DAYS, Number(flags.days) || 7));
  switch (command) {
    case 'search':
      if (!query) throw Error('search needs a query');
      return fmtItems(await api(`/api/catalog?q=${encodeURIComponent(query)}`));
    case 'show':
      if (!query.includes('/')) throw Error('show needs owner/name');
      return fmtItems(await api(`/api/catalog?q=${encodeURIComponent(query)}`));
    case 'magnets': {
      return collectMagnets({
        view,
        query,
        owner: typeof flags.owner === 'string' ? flags.owner : '',
        format: typeof flags.format === 'string' ? flags.format : '',
        hash: typeof flags.hash === 'string' ? flags.hash : '',
        minSeeders: parseMinSeeders(flags),
        limit,
        page,
        pageSize,
        allPages,
      });
    }
    case 'history':
      if (!query.includes('/')) throw Error('history needs owner/name');
      return fmtHistory(await api(`/api/history?repo=${encodeURIComponent(query)}&days=${days}`));
    case 'dump':
      return api('/api/dump', 'text/plain');
    case 'status':
      // One screen for "is it alive and what is it serving", from the
      // machine-readable endpoint rather than the catalogue response.
      return fmtStatus(await api('/api/status'));
    case 'mirrors': {
      try {
        return fmtMirrors(await api('/mirrors.json'));
      } catch {
        return fmtMirrors(loadMirrorSummary());
      }
    }
    case 'visits': {
      // The aggregate visit counts: daily, weekly (default 7) and monthly
      // (--days 30), totals only, no per-person data exists to print. A visit is
      // a counted page view, so the tail names the crawler families behind the
      // AI and bot share.
      const data = await api(`/api/visits?days=${days}`);
      return data.days.map(d => {
        const who = (d.crawlers || []).map(c => `${c.name} ${c.views}`).join(', ');
        return `${d.date}: ${d.visits} visits, ${d.visitors} visitors, ` +
          `${d.returning} returning, ${d.llm} from AI agents, ${d.bot} other bots, ${d.human} human` +
          (who ? `\n    ${who}` : '');
      }).join('\n');
    }
    case 'health':
      return fmtHealth(await api('/api/catalog?page=1'));
    case 'check': {
      // Exit 1 with one line per problem, so a scheduled checker fails loudly.
      // Exit 0 prints nothing: a healthy run is silent, as every cron should be.
      const [catalogData, statusData] = await Promise.all([
        api('/api/catalog?page=1'),
        api('/api/status').catch(() => ({ dump: { state: 'unknown' } })),
      ]);
      const problems = evaluateHealth({ ...catalogData, dump: statusData?.dump });
      if (!problems.length) return '';
      const error = Error(problems.map(p => `- ${p}`).join('\n'));
      error.isCheck = true;
      throw error;
    }
    case 'watchlist': {
      // With --file: render every watched model from the live catalogue,
      // preserving pack-only entries without sending the full export off-device.
      const file = typeof flags.file === 'string' ? flags.file : null;
      if (!file) {
        return 'Pass --file <watchlist>. Use the Export button in the browser watchlist toolbar\n'
          + 'and save the JSON ({version: 2, watches, packs}) to a file. The CLI also accepts\n'
          + 'legacy repo arrays, catalogue exports ({rows}/{items}) or one owner/name per line.\n'
          + 'Pack-only hashes are preserved and reported explicitly because the CLI cannot look up\n'
          + 'individual hashes yet.';
      }
      const { readFile } = await import('node:fs/promises');
      return renderWatchlist(await readFile(file, 'utf8'));
    }
    default:
      if (command === 'worth-saving') {
        return fmtWorthSaving(await api('/api/catalog?view=worth-saving'), msg => console.error(msg));
      }
      if (VIEWS.has(command)) return fmtItems(await api(`/api/catalog?view=${command}`));
      throw Error(`Unknown command: ${command || '(none)'}
Commands: search <q>, show <owner/name>,
          magnets [<q>] [--view browse|popular|at-risk|worth-saving] [--owner <owner>]
                  [--format <fmt>] [--hash <hash>] [--min-seeders N]
                  [--page N] [--limit N] [--all-pages],
          history <owner/name> [--days N], watchlist --file <path>,
          browse | popular | at-risk | worth-saving, dump, status, mirrors,
          visits [--days N], health, check`);
  }
}

// Only act as a program when run directly, so the formatters stay testable.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  run(process.argv.slice(2))
    .then(output => { if (output != null && output !== '') console.log(Array.isArray(output) ? output.join('\n') : output); })
    .catch(error => {
      const message = String(error.message || error);
      console.error(message);
      // A failed check has already written its own explanation, and adding the
      // site-down advice to it would read as if the site were unreachable.
      if (error.isCheck) process.exit(1);
      // The site not answering is the one failure with a documented way round
      // it: the catalogue also ships as a daily torrent, off the site entirely.
      if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|aborted|timeout/i.test(message)) {
        console.error(`The site did not answer. The catalogue also ships as a daily torrent, listed at ${DUMP_ORIGIN}/latest-magnet.txt`);
      }
      process.exit(1);
    });
}
