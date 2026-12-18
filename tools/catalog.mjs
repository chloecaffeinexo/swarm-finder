import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { refresh } from '../lib/import.mjs';

const [out, openFace, prior] = process.argv.slice(2);
if (!out) throw Error('Supply an output filename for the compressed catalogue');
const old = prior ? JSON.parse(gunzipSync(readFileSync(prior))) : {};
const feeds = await refresh(old, openFace && readFileSync(openFace,'utf8'));
for (const [site,feed] of Object.entries(feeds)) {
  console.log(site,feed.rows.length,feed.failed ? 'incomplete' : 'ok');
}
if (Object.values(feeds).filter(f=>f.fetchedAt && !f.failed && f.rows.length).length < 3) {
  throw Error('Too few successful feeds to publish');
}
const payload = gzipSync(JSON.stringify(feeds));
console.log('Compressed bytes', payload.length);
writeFileSync(out, payload);
