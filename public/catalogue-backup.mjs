import { catalogueView, worthSavingView } from './catalogue-view.mjs';
import { sourceSummaries } from './catalog.mjs';
import { suggestions } from './suggestions.mjs';

let backup, backupAt=0;
const BOOKKEEPING=new Set(['worthsaving','hfmeta','family','pings']);
async function readSnapshot(url) {
  const response=await fetch(url,{signal:AbortSignal.timeout(5000)});
  if (!response.ok || !response.body) throw Error('Snapshot unavailable');
  const stream=response.body.pipeThrough(new DecompressionStream('gzip'));
  const feeds=await new Response(stream).json();
  const lastFetch=Math.max(0,...Object.values(feeds).map(feed=>feed.fetchedAt || 0));
  const rows=Object.entries(feeds).filter(([key])=>!BOOKKEEPING.has(key))
    .flatMap(([,feed])=>feed.rows || []);
  if (!lastFetch || !rows.length) throw Error('Empty backup');
  return {feeds,rows,lastFetch,packaged:url==='/catalogue-backup.json.gz'};
}
async function getBackup() {
  try { return await readSnapshot('/api/catalog?view=snapshot'); }
  catch { return readSnapshot('/catalogue-backup.json.gz'); }
}

export async function savedCatalogue(params) {
  const opts = Object.fromEntries(new URLSearchParams(params));
  if (opts.export || opts.related) throw Error('This action requires the catalogue API');
  if (!backup || Date.now()-backupAt>=900000) {
    backupAt=Date.now();
    backup=getBackup().catch(error=>{ backup=null; throw error; });
  }
  const {feeds, rows, lastFetch, packaged} = await backup;
  const now = Date.now();
  const shared = {
    lastFetch, degraded:true, mirror:packaged, snapshotFallback:true, partial:opts.live==='1', sources:sourceSummaries(feeds, now),
    pings:feeds.pings?.rows || [],
  };
  if (opts.view === 'sources') return shared;
  if (opts.view === 'worth-saving') {
    const worth=worthSavingView(feeds.worthsaving || {rows:[]});
    for (const section of Object.values(worth.sections)) for (const item of section) item.votes={unavailable:true};
    return {...shared,...worth};
  }
  const fallbackSortChanged=(!opts.view || opts.view==='browse') && !opts.q && (!opts.sort || opts.sort==='views');
  if (fallbackSortChanged) { opts.sort='reportedSeeds'; opts.dir='desc'; }
  const result = catalogueView(rows, opts, now, lastFetch);
  if (opts.model && !result.items.length && !opts.q) {
    Object.assign(result, catalogueView(rows, {q:opts.model}, now, lastFetch));
  }
  const downloads=new Map((feeds.worthsaving?.rows || []).filter(row=>row.repo && Number.isFinite(row.downloads)).map(row=>[row.repo.toLowerCase(),row.downloads]));
  for (const item of result.items) { item.votes={unavailable:true}; item.downloads=downloads.get(item.repo.toLowerCase()) ?? null; }
  const search = opts.q || opts.model || opts.owner;
  if (search && !result.total) result.suggestions = suggestions(rows, search);
  if (!opts.model && opts.q) for (const item of result.items) item.searchScope = opts.q;
  return {...shared,...result,fallbackSortChanged};
}
