// Feed publication from the site itself: the refresh cycle turns each fresh
// catalogue into three Atom feeds and stores them in the Runtime Cache, and
// the feed endpoint serves them from there. No seedbox runtime involved.
import { gzipSync, gunzipSync } from 'node:zlib';
import { listing } from './catalog.mjs';
import { atomFeed, jsonFeed, updateFeedState } from './atom.mjs';

const KEY = 'swarm-feeds-v1';
const day = 86400000;
const encode = value => gzipSync(JSON.stringify(value), { level: 3 }).toString('base64');
const decode = value => JSON.parse(gunzipSync(Buffer.from(value, 'base64'), { maxOutputLength: 1000000 }));

// All three feeds use the same input snapshot and the site's own ordering.
// State is carried between publications so entry IDs stay stable.
export function feedSnapshot(feeds, previous={}, now=Date.now()) {
  if (!feeds || !feeds.worthsaving || !Object.values(feeds).some(f=>f?.fetchedAt)) throw Error('Incomplete snapshot');
  const sites=Object.entries(feeds).filter(([name])=>!['worthsaving','hfmeta','family','pings'].includes(name));
  const snapshotTime=Math.max(...sites.map(([,f])=>Number(f?.fetchedAt)||0));
  if (snapshotTime>now+60000) throw Error('Snapshot timestamp is in the future');
  // Popular relies on observations no older than an hour. Publishing an old
  // snapshot as an empty list would manufacture departures from the feed.
  if (snapshotTime<=now-3600000) throw Error('Snapshot too old for feed publication');
  const rows=sites.flatMap(([,f])=>f.rows || []);
  if (!rows.length) throw Error('Empty snapshot');
  const models=view=>listing(rows,{view},now).items.map(m=>({key:m.repo.toLowerCase(),repo:m.repo,magnet:m.magnet}));
  const worth=feeds.worthsaving.rows || [];
  const section=(name,sort)=>worth.filter(r=>r.section===name).sort(sort);
  const ordered=[...section('historic',(a,b)=>a.order-b.order),
    ...section('ranking',(a,b)=>(a.rank||99)-(b.rank||99)),
    ...section('needs',(a,b)=>(b.downloading||0)-(a.downloading||0))];
  const worthItems=ordered.filter(r=>r.repo).map(r=>({key:r.repo.toLowerCase(),repo:r.repo,magnet:r.magnet}));
  const views={popular:{title:'Popular models',items:models('popular')},
    'at-risk':{title:'At risk',items:models('at-risk')},
    'worth-saving':{title:'Worth saving',items:worthItems}};
  const result={state:{},xml:{},json:{}};
  for (const [view,{title,items}] of Object.entries(views)) {
    result.state[view]=updateFeedState(previous[view],items,now);
    result.xml[view]=atomFeed({view,title,items,state:result.state[view],updated:now,snapshotTime});
    result.json[view]=jsonFeed({view,title,items,state:result.state[view],updated:now,snapshotTime});
  }
  return result;
}

export async function readPublishedFeeds(cache) {
  if (!cache) return null;
  try {
    const raw = await cache.get(KEY);
    return raw ? decode(raw) : null;
  } catch { return null; }
}

export async function publishFeeds(cache, value) {
  if (!cache) return false;
  await cache.set(KEY, encode(value), { ttl: 2 * day });
  return true;
}
