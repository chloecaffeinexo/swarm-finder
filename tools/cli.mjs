// Swarm Finder command line. A single zero-dependency Node 22 script that
// talks to the public API, for power users and shell scripts. Nothing here
// fetches from any torrent site directly; it reads what the site already
// published, and it respects the API's rate limits by simply reporting 429s.
//
//   node tools/cli.mjs search qwen
//   node tools/cli.mjs show mistralai/Mistral-7B-Instruct-v0.3
//   node tools/cli.mjs magnets "qwen 3"        # magnets only, one per line
//   node tools/cli.mjs at-risk | popular       # first page of a view
//   node tools/cli.mjs history owner/name      # the seven-day direction
//   node tools/cli.mjs dump                    # the daily catalogue magnet
//   node tools/cli.mjs health                  # freshness, sources and pings
//
// SWARM_URL overrides the site (default https://swarm.qcai.uk).
const BASE = (process.env.SWARM_URL || 'https://swarm.qcai.uk').replace(/\/+$/, '');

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
    + (item.magnet ? `\n  ${item.magnet}` : ''));
}

export function fmtHistory(history) {
  if (!history || !history.days?.length) return 'No history for that model yet.';
  const counts = history.seeders.map((v, i) => `${history.days[i]}: ${v == null ? 'unknown' : v}`);
  const delta = history.delta == null ? '' : ` (${history.delta > 0 ? '+' : ''}${history.delta} over 7 days)`;
  return `Seeders by UTC day, last ${history.days.length} days: ${history.direction}${delta}\n${counts.join('\n')}`;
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
  return lines.join('\n');
}

async function api(path, accept = 'application/json') {
  const res = await fetch(BASE + path, { headers: { accept }, signal: AbortSignal.timeout(30000) });
  if (res.status === 429) {
    const retry = res.headers.get('retry-after');
    throw Error(`Rate limit reached. Retry after ${retry ?? 'a while'}: https://swarm.qcai.uk documents the limits.`);
  }
  if (!res.ok) throw Error(`${res.status} ${res.statusText} from ${path}`);
  return accept === 'application/json' ? res.json() : res.text();
}

async function run(argv) {
  const [command, ...rest] = argv;
  const query = rest.join(' ').trim();
  const views = new Set(['browse', 'popular', 'at-risk', 'worth-saving']);
  switch (command) {
    case 'search':
      if (!query) throw Error('search needs a query');
      return fmtItems(await api(`/api/catalog?q=${encodeURIComponent(query)}`));
    case 'show':
      if (!query.includes('/')) throw Error('show needs owner/name');
      return fmtItems(await api(`/api/catalog?q=${encodeURIComponent(query)}`));
    case 'magnets':
      if (!query) throw Error('magnets needs a query');
      return (await api(`/api/catalog?q=${encodeURIComponent(query)}`)).items
        .map(item => item.magnet).filter(Boolean).join('\n');
    case 'history':
      if (!query.includes('/')) throw Error('history needs owner/name');
      return fmtHistory(await api(`/api/history?repo=${encodeURIComponent(query)}`));
    case 'dump':
      return api('/api/dump', 'text/plain');
    case 'health':
      return fmtHealth(await api('/api/catalog?page=1'));
    default:
      if (views.has(command)) return fmtItems(await api(`/api/catalog?view=${command}`));
      throw Error(`Unknown command: ${command || '(none)'}
Commands: search <q>, show <owner/name>, magnets <q>, history <owner/name>,
          browse | popular | at-risk | worth-saving, dump, health`);
  }
}

// Only act as a program when run directly, so the formatters stay testable.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  run(process.argv.slice(2))
    .then(output => { if (output != null && output !== '') console.log(Array.isArray(output) ? output.join('\n') : output); })
    .catch(error => { console.error(String(error.message || error)); process.exit(1); });
}
