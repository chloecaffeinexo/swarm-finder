import { keepLastCounts } from './reported.mjs';
import { trackerFeed } from './tracker.mjs';
import { worthSaving } from './worthsaving.mjs';
import { enrichRows, reviseRows } from './hf-meta.mjs';
import { familyRows } from './family.mjs';
import { verifyPacks } from './verify.mjs';
import { pingSources } from './pings.mjs';
import {
  SOURCE_ADAPTERS,
  buildFeedLoaders,
  loadPirateFace,
  planQuantWork,
} from './adapters/index.mjs';

export { planQuantWork };

// A failed fetch or a truncated catalogue must never advance the previous timestamp.
// The reason travels with the failure: "the source said no" and "the body outgrew
// our own cap" are different problems with different fixes, and a feed that reports
// only "failed" while holding every one of its rows sends someone to look at the
// source site instead of at this file (issue #1, 23 December 2026).
export async function collect(previous, load, clock = Date.now) {
  const attemptedAt = clock();
  const prevRows = Array.isArray(previous?.rows) ? previous.rows : [];
  try {
    const raw = await load();
    const rows = Array.isArray(raw) ? raw.filter(r => r != null) : [];
    if (!rows.length) throw Error('empty feed');
    if (rows.length < prevRows.length * 0.7) throw Error('incomplete');
    const fetchedAt = clock();
    return {
      attemptedAt,
      fetchedAt,
      rows: keepLastCounts(rows.map(row => (typeof row === 'object' ? { ...row, fetchedAt: row.fetchedAt || fetchedAt } : row)), prevRows),
    };
  } catch (error) {
    const hasPrior = prevRows.length > 0;
    return {
      ...previous,
      rows: prevRows,
      attemptedAt,
      retainedAt: hasPrior ? attemptedAt : null,
      failed: true,
      failureReason: String(error?.message || error || 'unknown').slice(0, 120),
    };
  }
}

export async function refresh(old = {}, mirrorText) {
  const loaders = buildFeedLoaders(old, { mirrorText });
  const feeds = Object.fromEntries(await Promise.all(Object.entries(loaders).map(async ([site, load]) =>
    [site, await collect(old[site], load)])));
  for (const adapter of SOURCE_ADAPTERS) {
    if (adapter.staticTimestamps && feeds[adapter.id]) {
      feeds[adapter.id].fetchedAt = null;
      feeds[adapter.id].attemptedAt = null;
    }
  }
  const pirate = await loadPirateFace(feeds, old.pirateface);
  feeds.pirateface = pirate.feed;
  feeds.opentrackr = await trackerFeed(feeds, old.opentrackr);
  // A display-only feed: its rows never enter the listings, only the Worth saving page.
  feeds.worthsaving = await worthSaving(old.worthsaving);
  // Hugging Face metadata fills quant, size and licence where every pack of a
  // model lacks them; bookkeeping rows persist in the snapshot as the hfmeta feed.
  feeds.hfmeta = await enrichRows(feeds, old.hfmeta);
  // The revision pass then pins pack-level quants the model pass cannot: the
  // HF tree at the exact commit a torrent was cut from gives a single tag, a
  // revision dtype, a size-matched weight file, or a whole-repo bundle count.
  // Same feed, same budget, same cache discipline; never blocks the refresh.
  feeds.hfmeta = await reviseRows(feeds, feeds.hfmeta);
  // The family pass pulls Pirate Face's lineage: every repo quantised,
  // finetuned or modified from each model, grouped as their page groups them.
  // Its own budget and weekly cache, bookkeeping rows in the `family` feed.
  feeds.family = await familyRows(feeds, old.family);
  // Verification needs both sides in hand: the pack file lists gathered during
  // the Pirate Face sweep and the Hugging Face repo's own file list, fetched
  // here within its own budget. It only writes small summaries onto pack rows,
  // so a failure changes nothing about the catalogue.
  try { await verifyPacks(feeds, pirate.packFiles); } catch { /* never blocks the refresh */ }
  // One ping per source site per cycle: any HTTP answer means the site is up.
  // The tracker's state comes from its own scrape in the same cycle.
  feeds.pings = await pingSources(old.pings, feeds.opentrackr.eligible ? feeds.opentrackr.checked : null);
  return feeds;
}
