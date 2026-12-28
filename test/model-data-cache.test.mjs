import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { gzipSync } from 'node:zlib';
import { modelSnapshotItem } from '../lib/model-data.mjs';

test('repeated model-page reads preserve the snapshot and model identity',async t=>{
  const now=Date.now(),feeds={openface:{fetchedAt:now,rows:[{site:'openface',repo:'org/model',infohash:'a'.repeat(40),seeders:3,leechers:1,fetchedAt:now,observedAt:now,sizeBytes:2000000}]}};
  let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(gzipSync(JSON.stringify(feeds)))});
  const first=await modelSnapshotItem('org/model');
  assert.equal(first.item.repo,'org/model');assert.equal(first.fetchedAt,now);
  first.item.repo='mutated locally';
  const second=await modelSnapshotItem('org/model');
  assert.equal(second.item.repo,'org/model');assert.equal(second.fetchedAt,now);
  assert.equal(await modelSnapshotItem('org/missing'),null);
  assert.equal(calls,1);
});
