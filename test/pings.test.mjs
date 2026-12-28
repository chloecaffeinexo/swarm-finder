import test from 'node:test';
import assert from 'node:assert/strict';
import { pingSources } from '../lib/pings.mjs';

test('any HTTP answer means the site answered, whatever status it carries', async () => {
  const fetcher = async (url) => ({ status: url.includes('aiseedbank') ? 503 : 200 });
  const out = await pingSources({}, null, fetcher);
  assert.equal(out.failed, false);
  const byName = Object.fromEntries(out.rows.map(r => [r.name, r]));
  assert.equal(byName.pirateface.ok, true);
  assert.equal(byName.pirateface.fails, 0);
  assert.ok(byName.pirateface.lastOk > 0);
  // A 503 still means the origin answered: the site is up, the app is not.
  assert.equal(byName.aiseedbank.ok, true);
  assert.equal(byName.opentrackr, undefined); // no tracker state passed, no tracker row
});

test('a timeout is a miss, misses count and lastFail is kept after recovery', async () => {
  let down = true;
  const fetcher = async () => { if (down) throw Error('timeout'); return { status: 200 }; };
  const first = await pingSources({}, null, fetcher);
  const site = first.rows.find(r => r.name === 'nostrface');
  assert.equal(site.ok, false);
  assert.equal(site.fails, 1);
  assert.ok(site.lastFail > 0);
  assert.equal(site.lastOk, null); // never answered: the page can say so
  const second = await pingSources(first, null, fetcher);
  const missed = second.rows.find(r => r.name === 'nostrface');
  assert.equal(missed.fails, 2);
  // Recovery answers again, resets the streak and keeps the last fail on record.
  down = false;
  const third = await pingSources(second, null, fetcher);
  const back = third.rows.find(r => r.name === 'nostrface');
  assert.equal(back.ok, true);
  assert.equal(back.fails, 0);
  assert.ok(back.lastFail > 0); // the outage stays visible after recovery
});

test('the tracker row comes from the cycle scrape, not an HTTP ping', async () => {
  const fetcher = async () => ({ status: 200 });
  const answered = await pingSources({}, 17, fetcher);
  assert.equal(answered.rows.find(r => r.name === 'opentrackr').ok, true);
  const silent = await pingSources({}, 0, fetcher);
  assert.equal(silent.rows.find(r => r.name === 'opentrackr').ok, false);
  const unknown = await pingSources({}, null, fetcher);
  assert.equal(unknown.rows.find(r => r.name === 'opentrackr'), undefined);
  // Every row is bookkeeping in the pings feed, never a listing row.
  for (const r of answered.rows) assert.equal(r.site, 'pings');
});

import {sourceStatus} from '../lib/catalog.mjs';

test('a current reply needs a complete import, and an expired miss is unchecked',()=>{
  const now=Date.now(), ok={at:now,ok:true};
  assert.equal(sourceStatus({site:'libreagi',fetchedAt:now,count:20},ok,now).state,'healthy');
  const source={site:'openface',fetchedAt:now,count:10,latestObservedAt:now};
  assert.equal(sourceStatus(source,ok,now).state,'healthy');
  assert.match(sourceStatus({...source,failed:true},ok,now).reason,/import failed/);
  assert.match(sourceStatus({...source,latestObservedAt:0},ok,now).reason,/observations overdue/);
  assert.equal(sourceStatus(source,{at:now,ok:false},now).state,'offline');
  assert.equal(sourceStatus(source,{at:now-26*3600000-1,ok:false},now).state,'unchecked');
});
