// Source site liveness: the Sources page answers "is this site up, and when did
// it last answer?" for every site the catalogue reads. The refresh cycle pings
// each site's own origin once with a HEAD request: any HTTP answer, whatever
// status it carries, means the site answered; a timeout or network error means
// it did not. The tracker (opentrackr) speaks UDP, so no HTTP ping can ask it
// anything; its state is taken from the cycle's own scrape, where a nonzero
// checked count means the tracker answered.
//
// Bookkeeping rows persist in the snapshot as the pings feed (like hfmeta) and
// never enter the listings. Each row carries the current answer, the most
// recent successful answer, the most recent miss and the consecutive miss
// count, so the page can say both "answered N minutes ago" and "no answer
// since N minutes ago" and show a site's last outage even after it recovers.
import { NF_URL, ASB_URL, DRF_URL, MR_URL, LA_URL, mapLimit } from './sources.mjs';

const UA = 'swarm-finder/0.8 (open-weight torrent availability checker)';
const TIMEOUT_MS = 8000;
const CONCURRENCY = 3;

const SITES = [
  { site: 'pirateface', url: 'https://pirateface.co/' },
  { site: 'openface', url: 'https://openface.co/' },
  { site: 'nostrface', url: NF_URL },
  { site: 'aiseedbank', url: ASB_URL },
  { site: 'drforbin', url: DRF_URL },
  { site: 'modelregistry', url: MR_URL },
  { site: 'libreagi', url: LA_URL },
];

async function ping(url, fetcher) {
  try {
    await fetcher(url, {
      method: 'HEAD',
      headers: { 'user-agent': UA },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return true; // any HTTP answer, any status: the site is up
  } catch {
    return false; // timeout or network error: no answer
  }
}

// previous: the last pings feed. trackerChecked: this cycle's opentrackr scrape
// result, or null when unknown. fetcher: injectable for tests.
export async function pingSources(previous = {}, trackerChecked = null, fetcher = fetch) {
  const attemptedAt = Date.now();
  const prior = new Map((previous.rows || []).filter(r => r && r.name).map(r => [r.name, r]));

  const record = (name, ok) => {
    const before = prior.get(name);
    return {
      site: 'pings', name, ok,
      at: attemptedAt,
      lastOk: ok ? attemptedAt : (before?.lastOk ?? null),
      lastFail: ok ? (before?.lastFail ?? null) : attemptedAt,
      fails: ok ? 0 : (before?.fails || 0) + 1,
    };
  };

  const rows = await mapLimit(SITES, CONCURRENCY,
    async ({ site, url }) => record(site, await ping(url, fetcher)));
  if (trackerChecked != null) rows.push(record('opentrackr', Number(trackerChecked) > 0));
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return { rows, attemptedAt, fetchedAt: Date.now(), failed: false };
}
