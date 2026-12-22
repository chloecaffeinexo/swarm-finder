// Server-side model data for /model/<repo> pages: the same snapshot the
// catalogue reads, resolved to one model's packs so the page function can embed
// structured data without JavaScript. Shared by the Vercel page function and
// the local dev server; never a network call beyond the snapshot itself, and
// every failure degrades to "no data" so a model page always serves.
import { snapshot, lastFetch } from './store.mjs';
import { listing } from './catalog.mjs';
import { readDht, estimate } from './dht.mjs';

const BOOKKEEPING = ['worthsaving', 'hfmeta', 'family', 'pings'];

export async function modelSnapshotItem(name, cache = null) {
  try {
    const { feeds } = await snapshot();
    const rows = Object.entries(feeds)
      .filter(([site]) => !BOOKKEEPING.includes(site))
      .flatMap(([, feed]) => feed.rows || []);
    // The same listing the catalogue uses, with the junk filter off: a model
    // page is a search-style view, so every pack of the model is legitimate.
    const result = listing(rows, { q: name, all: true });
    const item = (result.items || [])
      .find(it => it.repo && it.repo.toLowerCase() === String(name).toLowerCase());
    if (!item) return null;
    // DHT estimates ride beside the tracker counts when the ingest has run.
    try {
      const dhtState = await readDht(cache);
      if (dhtState) for (const pack of item.packs || []) {
        const e = estimate(dhtState, pack.hash);
        if (e) pack.dht = e;
      }
    } catch { /* estimates are optional; the page is complete without them */ }
    return { item, fetchedAt: lastFetch(feeds) };
  } catch { return null; }
}
