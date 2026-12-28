import { gunzipSync } from 'node:zlib';

// Validate the snapshot before a release builder touches its output. An old
// but real snapshot is useful during an outage; never manufacture a timestamp.
export function validateFallback(bytes) {
  const feeds=JSON.parse(gunzipSync(bytes,{maxOutputLength:32000000}));
  if (!feeds || typeof feeds !== 'object' || Array.isArray(feeds)) throw Error('Invalid fallback snapshot');
  const entries=Object.entries(feeds).filter(([name])=>!['worthsaving','hfmeta','family','pings'].includes(name)).map(([,feed])=>feed);
  const lastFetch=Math.max(0,...entries.map(feed=>Number(feed?.fetchedAt)||0));
  const rows=entries.reduce((count,feed)=>count+(Array.isArray(feed?.rows)?feed.rows.length:0),0);
  if (!lastFetch || !rows) throw Error('Fallback snapshot has no saved catalogue');
  return {lastFetch,rows};
}
