import { handleSchedule } from '@vercel/schedules';
import { getCache } from '@vercel/functions';
import { refresh } from '../lib/import.mjs';
import { publish, snapshot } from '../lib/store.mjs';
import { listing } from '../lib/catalog.mjs';
import { capture, readHistory, writeHistory } from '../lib/history.mjs';
import { feedSnapshot, publishFeeds, readPublishedFeeds } from '../lib/feed-snapshot.mjs';
import { ingestDht } from '../lib/dht.mjs';

export const POST = handleSchedule(async () => {
  const previous = await snapshot(true).catch(()=>null);
  const feeds = await refresh(previous?.feeds);
  const budget = await publish(feeds);
  console.log('Catalogue updated', budget, Object.entries(feeds).map(([site,f])=>
    [site,f.rows.length,f.failed?'incomplete':'ok']));
  // History and feeds are additive, so a failure in either must never stop
  // the catalogue publishing: the same lesson as the v0.8.0 schedule guard.
  const cache = process.env.VERCEL ? getCache() : null;
  const rows = Object.entries(feeds).filter(([site])=>!['worthsaving','hfmeta','family','pings'].includes(site))
    .flatMap(([,f])=>f.rows||[]);
  const now = Date.now();
  try {
    const items = listing(rows,{view:'browse',all:true},now).items;
    const stored = await readHistory(cache);
    const prior = stored && (stored.state ?? stored);
    const state = capture(prior, items, now);
    // Write at most hourly, plus once on each new UTC day: the today column
    // stays fresh enough for a sparkline without spending the daily cache
    // write budget on every 15-minute cycle.
    if (!prior || state.days.length !== prior.days?.length || now-(stored?.writtenAt||0)>=3600000) {
      if (await writeHistory(cache,{state,writtenAt:now})) console.log('History captured', state.days.length, 'days', Object.keys(state.series).length, 'models');
    }
  } catch (error) { console.warn('History capture failed', error?.message); }
  try {
    const previousFeeds = await readPublishedFeeds(cache);
    const result = feedSnapshot(feeds, previousFeeds?.state || {}, now);
    if (await publishFeeds(cache,{state:result.state,xml:result.xml,json:result.json,updated:now})) console.log('Feeds published', Object.keys(result.xml).join(', '));
  } catch (error) { console.warn('Feed publication failed', error?.message); }
  // DHT estimates arrive as a published file from the daily Action. Ingesting
  // them can never stop the catalogue publishing: the same wrapper as history
  // and feeds.
  try {
    const dht = await ingestDht(cache);
    if (dht) console.log('DHT ingested', Object.keys(dht.hashes).length, 'hashes');
  } catch (error) { console.warn('DHT ingest failed', error?.message); }
});

// Node launcher adapter for the private Build Output API function.
//
// No in-function guard can authenticate a schedule dispatch here, and the one
// tried on 21 December 2026 (parseScheduleEnv, checking VERCEL_SCHEDULE_*
// environment variables) rejected the real 15-minute refresh on every firing,
// because this platform delivers schedules as ce-* headers, not env vars: the
// catalogue stopped publishing the moment that guard deployed. The audit's
// forged-CloudEvent finding stands, and the control for it is the same as it
// was: this function is served privately and nothing routes /api/refresh. Do
// not route it, and do not re-add a guard without first proving, on a live
// firing, that whatever it checks is actually present in one.
export default async function handler(req,res) {
  const request=new Request('https://localhost/api/refresh',{method:req.method,headers:req.headers});
  const response=await POST(request);
  res.statusCode=response.status;
  res.end(await response.text());
}
