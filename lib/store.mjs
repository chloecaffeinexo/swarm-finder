import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { USER_AGENT } from './sources.mjs';
import { getCache } from '@vercel/functions';

const KEY = 'swarm-v4';
const MIRROR = 'https://github.com/chloecaffeinexo/swarm-finder/releases/download/openface-snapshot/swarm-catalog.json.gz';
const verified = new Set();
const day = 86400000;
const encode = value => gzipSync(JSON.stringify(value),{level:3}).toString('base64');
const decode = value => JSON.parse(gunzipSync(Buffer.from(value,'base64'),{maxOutputLength:32000000}));
const digest = data => createHash('sha256').update(data).digest('hex');
// 'at', 'failed' and 'fails' are bookkeeping volatility, not content: keeping them
// here means a re-fetch that only bumps a timestamp stops rewriting its bucket.
const dynamic = ['seeders','leechers','peers','completed','observedAt','fetchedAt','trackerReports','scrapeFailed','at','failed','fails','savedCounts'];

// Keep changing reports separate from immutable torrent details. Stable ordering and
// hash buckets avoid rewriting an entire feed when a single repository is added.
export function pack(feeds) {
  const chunks = new Map();
  const status = {};
  const reports = {};
  for (const [site,{rows,...meta}] of Object.entries(feeds)) {
    status[site] = meta;
    const buckets = {};
    for (const row of rows) {
      // Bookkeeping feeds (hfmeta, family) carry no infohash: bucket them by the
      // repository's first character instead, so one changed entry rewrites a small
      // bucket rather than the whole feed.
      const bucket = site + (rows.length>500 ? '-' + (row.infohash?.[0] || row.repo?.[0]?.toLowerCase() || 'x') : '');
      (buckets[bucket] ||= []).push(row);
    }
    for (const [bucket,entries] of Object.entries(buckets)) {
      entries.sort((a,b)=>String(a.infohash).localeCompare(String(b.infohash)));
      reports[bucket] = [];
      const data = entries.map(row=>{
        const fixed = {...row};
        reports[bucket].push(dynamic.map(k=>{delete fixed[k]; return row[k];}));
        return fixed;
      });
      const body = encode(data);
      chunks.set(bucket,{body,key:KEY+'-'+digest(body)});
    }
  }
  return {chunks,health:encode({status,reports})};
}

export function unpack(health,parts) {
  const {status,reports} = decode(health);
  for (const feed of Object.values(status)) feed.rows = [];
  for (const [bucket,body] of parts) {
    const rows = decode(body);
    if (rows.length!==reports[bucket].length) throw Error('Incomplete cache');
    rows.forEach((row,i)=>{
      dynamic.forEach((k,n)=>{const value=reports[bucket][i][n]; if (value!=null) row[k]=value;});
      status[row.site].rows.push(row);
    });
  }
  return status;
}

// Publish the manifest last. Cache eviction or a partial write falls back to the
// durable release asset. Reserve 45,000+ monthly write units for other projects.
export async function publish(feeds, cache = getCache()) {
  const {chunks,health} = pack(feeds);
  const prev = await cache.get(KEY);
  const today = Math.floor(Date.now()/day);
  const manifest = {today, units:prev?.today===today ? prev.units : 0, health, parts:{}};
  const writes = [];
  for (const [bucket,{key,body}] of chunks) {
    const prior = prev?.parts?.[bucket];
    if (key===prior?.key && today-prior.updated<5 && (verified.has(key) || await cache.get(key))) {
      manifest.parts[bucket]=prior;
    } else {
      writes.push([key,body]);
      manifest.parts[bucket]={key,updated:today};
    }
  }
  for (const body of [...writes.map(w=>w[1]),JSON.stringify(manifest)]) {
    if (body.length>1900000) throw Error('Cache item too large');
    manifest.units+=Math.ceil((body.length+128)/8192);
  }
  // The budget is a shared monthly pool: 4,800 units a day is the steady guard,
  // logged with its breakdown when a cycle passes it. A frozen catalogue costs
  // more than an occasional overshoot, so the hard refusal sits at 12,000.
  const breakdown = `publish ${manifest.units} units today, ${writes.length} chunks `+
    `${(writes.reduce((n,[,b])=>n+b.length,0)/1048576).toFixed(1)} MiB this cycle, prev ${prev?.units ?? 0}`;
  if (manifest.units>12000) throw Error(`Daily write budget reached: ${breakdown}`);
  if (manifest.units>4800) console.warn('Write budget past the steady guard:', breakdown);
  await Promise.all(writes.map(([key,body])=>cache.set(key,body,{ttl:7*86400})));
  await cache.set(KEY,manifest,{ttl:2*86400});
  return {unitsToday:manifest.units, updatedChunks:writes.length};
}

let hot;
let loading;
async function load(force) {
  let saved;
  if (process.env.VERCEL) {
    try {
      const cache=getCache();
      const manifest=await cache.get(KEY);
      if (manifest) {
        if (!force && hot?.health===manifest.health && Date.now()-lastFetch(hot.feeds)<26*3600000) return hot;
        const parts=await Promise.all(Object.entries(manifest.parts).map(async ([bucket,{key}])=>
          [bucket,await cache.get(key)]));
        saved={feeds:unpack(manifest.health,parts),health:manifest.health};
        verified.clear();
        for (const {key} of Object.values(manifest.parts)) verified.add(key);
        if (Date.now()-lastFetch(saved.feeds)<26*3600000) return saved;
      }
    } catch { console.warn('Scheduled cache unavailable'); }
  }
  try {
    let buf;
    if (!process.env.VERCEL && process.env.SWARM_SNAPSHOT) {
      const {readFile} = await import('node:fs/promises');
      buf=await readFile(process.env.SWARM_SNAPSHOT);
    } else {
      const res=await fetch(MIRROR,{headers:{'user-agent':USER_AGENT},signal:AbortSignal.timeout(8000)});
      if (!res.ok) throw Error('Snapshot unavailable');
      buf=Buffer.from(await res.arrayBuffer());
    }
    const feeds=JSON.parse(gunzipSync(buf,{maxOutputLength:32000000}));
    if (!lastFetch(feeds)) throw Error('Invalid snapshot');
    if (!saved || lastFetch(feeds)>lastFetch(saved.feeds)) return {feeds,mirror:true};
  } catch { console.warn('Backup unavailable'); }
  if (saved || hot) return {...(saved || hot),degraded:true};
  // A deployment can include a snapshot for cold instances when both stores fail.
  const {readFile} = await import('node:fs/promises');
  const fallback=await readFile(new URL('../swarm-catalog.json.gz',import.meta.url)).catch(()=>null);
  if (fallback) {
    const feeds=JSON.parse(gunzipSync(fallback,{maxOutputLength:32000000}));
    if (lastFetch(feeds)) return {feeds,mirror:true,degraded:true};
  }
  throw Error('No snapshot available');
}

export function lastFetch(feeds) {
  return Math.max(0,...Object.values(feeds).map(f=>f.fetchedAt || 0));
}

export async function snapshot(force=false) {
  if (!force && hot && Date.now()-hot.loaded<120000) return hot;
  if (!loading) loading=load(force).then(value=>(hot={...value,loaded:Date.now()}))
    .finally(()=>{loading=null;});
  return loading;
}
