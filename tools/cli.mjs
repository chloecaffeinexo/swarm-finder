// Swarm Finder command line. A single zero-dependency Node 22 script that
// talks to the public API, for power users and shell scripts. Nothing here
// fetches from any torrent site directly; it reads what the site already
// published, and it respects the API's rate limits by simply reporting 429s.
//
//   node tools/cli.mjs search qwen
//   node tools/cli.mjs show mistralai/Mistral-7B-Instruct-v0.3
//   node tools/cli.mjs magnets "qwen 3"              # magnets only, one per line
//   node tools/cli.mjs magnets --view at-risk --limit 50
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
  else if (age > 90) problems.push(`The catalogue has not refreshed for ${age} minutes (the schedule fires every 15).`);
  else if (age > 45) problems.push(`The catalogue is ${age} minutes old, past its 30-minute freshness flag.`);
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
  }
  const dht = fmtDht(data.dht);
  if (dht) lines.push(dht);
  if (data.offline?.dump) lines.push(`If this site is down: ${data.offline.dump}`);
  return lines.join('\n');
}

// A watchlist travels between machines. The page keeps it in localStorage as a
// JSON array of repo ids, so that array is the natural file format; an export
// (`{rows:[{model}]}`), a catalogue response (`{items:[{repo}]}`) and a plain
// list of one owner/name per line are all accepted, because the point is
// carrying the names rather than the container.
export function parseWatchlist(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];
  const keep = (list) => [...new Set(list
    .map((x) => (typeof x === 'string' ? x : x?.repo || x?.model))
    .filter((x) => typeof x === 'string' && x.includes('/') && !x.startsWith('magnet:'))
    .map((x) => x.trim()))];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return keep(parsed.map(x => (typeof x === 'string' ? x : x?.repo || x?.model)));
    if (Array.isArray(parsed?.rows)) return keep(parsed.rows);
    if (Array.isArray(parsed?.items)) return keep(parsed.items);
  } catch { /* not JSON: fall through to one name per line */ }
  return keep(trimmed.split('\n').filter((l) => !l.trim().startsWith('#')));
}

// Flags are separated from free text before anything is interpreted, so
// `magnets --view at-risk` and `magnets qwen 3` both work and a query is never
// mistaken for a flag value.
export function parseArgs(argv = []) {
  const flags = {};
  const words = [];
  const takesValue = new Set(['view', 'limit', 'days', 'file']);
  for (let i = 0; i < argv.length; i++) {
    const token = String(argv[i]);
    if (!token.startsWith('--')) { words.push(token); continue; }
    const [rawName, inline] = token.slice(2).split('=');
    const name = rawName.trim();
    if (inline != null) flags[name] = inline;
    else if (takesValue.has(name)) flags[name] = argv[++i] ?? '';
    else flags[name] = true;
  }
  return { flags, words, command: words[0] || '', query: words.slice(1).join(' ').trim() };
}

async function api(path, accept = 'application/json') {
  const res = await fetch(BASE + path, { headers: { accept }, signal: AbortSignal.timeout(30000) });
  if (res.status === 429) {
    const retry = res.headers.get('retry-after');
    throw Error(`Rate limit reached. Retry after ${retry ?? 'a while'}: ${BASE} documents the limits.`);
  }
  if (!res.ok) throw Error(`${res.status} ${res.statusText} from ${path}`);
  return accept === 'application/json' ? res.json() : res.text();
}

async function run(argv) {
  const { flags, command, query } = parseArgs(argv);
  const view = typeof flags.view === 'string' && VIEWS.has(flags.view) ? flags.view : null;
  const limit = Math.max(0, Number(flags.limit) || 0);
  const days = Math.max(1, Math.min(MAX_DAYS, Number(flags.days) || 7));
  switch (command) {
    case 'search':
      if (!query) throw Error('search needs a query');
      return fmtItems(await api(`/api/catalog?q=${encodeURIComponent(query)}`));
    case 'show':
      if (!query.includes('/')) throw Error('show needs owner/name');
      return fmtItems(await api(`/api/catalog?q=${encodeURIComponent(query)}`));
    case 'magnets': {
      // A view is a legitimate bulk source: "give me every magnet for the packs
      // that are dying" is the batch request this tool hears most. The limit
      // trims the result the caller can see, never a page they cannot.
      if (view) {
        const items = (await api(`/api/catalog?view=${view}&page=1`)).items || [];
        return (limit ? items.slice(0, limit) : items).map(item => item.magnet).filter(Boolean).join('\n');
      }
      if (!query) throw Error('magnets needs a query, or --view <view>');
      const items = (await api(`/api/catalog?q=${encodeURIComponent(query)}`)).items || [];
      return (limit ? items.slice(0, limit) : items).map(item => item.magnet).filter(Boolean).join('\n');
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
      const problems = evaluateHealth(await api('/api/catalog?page=1'));
      if (!problems.length) return '';
      const error = Error(problems.map(p => `- ${p}`).join('\n'));
      error.isCheck = true;
      throw error;
    }
    case 'watchlist': {
      // With --file: render every watched model from the live catalogue.
      // Without one: say where the browser keeps the list, because the CLI
      // cannot read another program's localStorage.
      const file = typeof flags.file === 'string' ? flags.file : null;
      if (!file) {
        return 'Pass --file <watchlist>. In the browser, run\n'
          + "  copy(localStorage.getItem('sf-watch'))\n"
          + 'and save the printed JSON to a file. The CLI also reads an export or one owner/name per line.';
      }
      const { readFile } = await import('node:fs/promises');
      const names = parseWatchlist(await readFile(file, 'utf8'));
      if (!names.length) throw Error(`No model ids found in ${file}`);
      const out = [];
      for (const repo of names) {
        let data;
        try { data = await api(`/api/catalog?q=${encodeURIComponent(repo)}`); }
        catch (error) { out.push(`${repo} — unavailable (${error.message})`); continue; }
        const item = (data.items || []).find(i => String(i.repo).toLowerCase() === repo.toLowerCase()) || (data.items || [])[0];
        out.push(item ? fmtItems({ items: [item] })[0] : `${repo} — not found in the catalogue`);
      }
      return out.join('\n');
    }
    default:
      if (VIEWS.has(command)) return fmtItems(await api(`/api/catalog?view=${command}`));
      throw Error(`Unknown command: ${command || '(none)'}
Commands: search <q>, show <owner/name>, magnets <q> | --view <view> [--limit N],
          history <owner/name> [--days N], watchlist --file <path>,
          browse | popular | at-risk | worth-saving, dump, status,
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
