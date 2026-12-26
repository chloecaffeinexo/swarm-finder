import {
  ASB_URL, ASB_STATS_URL, MR_URL, DRF_URL,
  getText, getJSON, parseSeedbank, joinSeedbankStats, parseDrforbin,
  parseModelregistry, registryHashes, attachScrape, OFFICIAL_DROPS, timestamp,
} from '../sources.mjs';
import { defineAdapter } from './contract.mjs';

const MINUTE = 60000;
const DEFAULT_DEADLINE = 18000;

export async function loadModelRegistry(old) {
  const rows = parseModelregistry(await getText(MR_URL));
  const known = new Map((old?.rows || []).map(r => [r.torrentUrl, r]));
  const pending = [];
  for (const row of rows) {
    const prev = known.get(row.torrentUrl);
    if (prev?.infohash && Date.now() - prev.resolvedAt < 24 * 60 * MINUTE) {
      for (const key of ['infohash', 'infohashV2', 'fileCount', 'magnet', 'resolvedAt']) {
        row[key] = prev[key];
      }
    } else {
      pending.push(row);
    }
  }
  // Keep the sweep bounded even on a cold start. Unresolved cards still link to the torrent.
  await registryHashes(pending.slice(0, 12));
  for (const r of pending) if (r.infohash) r.resolvedAt = Date.now();
  return rows;
}

export const aiseedbankAdapter = defineAdapter({
  id: 'aiseedbank',
  name: 'AI Seedbank',
  kind: 'html-stats',
  load: async ({ deadline = DEFAULT_DEADLINE } = {}) => {
    const [html, stats] = await Promise.all([
      getText(ASB_URL, deadline),
      getJSON(ASB_STATS_URL, deadline),
    ]);
    if (!stats?.hashes || !Object.keys(stats.hashes).length) throw Error('no stats');
    const rows = joinSeedbankStats(parseSeedbank(html), stats);
    if (!rows.some(r => Number.isFinite(r.seeders))) throw Error('no counts');
    return rows;
  },
});

export const drforbinAdapter = defineAdapter({
  id: 'drforbin',
  name: 'Dr. Forbin',
  kind: 'html-scrape',
  load: async ({ previous } = {}) => {
    const rows = await attachScrape(parseDrforbin(await getText(DRF_URL)));
    const prior = new Map((previous?.rows || []).map(r => [r.infohash, r]));
    return rows.map(r => (r.observedAt ? r : { ...(prior.get(r.infohash) || r), scrapeFailed: true }));
  },
});

export const modelregistryAdapter = defineAdapter({
  id: 'modelregistry',
  name: 'ModelRegistry',
  kind: 'html-torrent',
  load: async ({ previous } = {}) => loadModelRegistry(previous),
});

export const mistralAdapter = defineAdapter({
  id: 'mistral',
  name: 'Mistral Official Drops',
  kind: 'static',
  staticTimestamps: true,
  load: async () => OFFICIAL_DROPS.map(r => ({
    ...r,
    site: 'mistral',
    listed: true,
    observedAt: timestamp(r.date),
    fetchedAt: timestamp(r.date),
  })),
});

export const HTML_FEED_ADAPTERS = Object.freeze([
  aiseedbankAdapter,
  drforbinAdapter,
  modelregistryAdapter,
  mistralAdapter,
]);
