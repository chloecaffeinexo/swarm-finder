import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readLocalPublishedFeeds, resetLocalFeedMemory, snapshotTime } from '../lib/local-feeds.mjs';

const H = 3600000;
const t0 = Date.UTC(2026, 11, 27, 9);
const row = (repo, hash, seeders, leechers, fetchedAt) => ({ repo, site: 'openface', infohash: hash.repeat(40), seeders, leechers,
  observedAt: fetchedAt, fetchedAt, magnet: 'magnet:?xt=urn:btih:' + hash.repeat(40) });
const feeds = (fetchedAt, popular = [['org/active', 'a']]) => ({
  openface: { rows: [...popular.map(([r, h]) => row(r, h, 3, 2, fetchedAt)), row('org/risk', 'b', 0, 1, fetchedAt)], fetchedAt },
  hfmeta: { rows: [], fetchedAt }, pings: { rows: [{ name: 'openface', ok: true }], fetchedAt },
  worthsaving: { rows: [{ section: 'historic', repo: 'org/choice', order: 1 }], fetchedAt },
});
const ids = xml => [...xml.matchAll(/<entry><id>([^<]+)<\/id>/g)].map(m => m[1]);
async function tmpFile() { return path.join(await mkdtemp(path.join(os.tmpdir(), 'sf-local-feeds-')), 'feeds.json'); }

test('a fresh loaded snapshot is published locally without Vercel, and served again unchanged', async () => {
  resetLocalFeedMemory();
  const file = await tmpFile();
  const load = async () => ({ feeds: feeds(t0 - 10 * 60000), mirror: true });
  const first = await readLocalPublishedFeeds({ now: t0, load, file });
  assert.equal(first.updated, t0);
  assert.equal(first.snapshotTime, t0 - 10 * 60000);
  for (const view of ['popular', 'at-risk', 'worth-saving']) assert.match(first.xml[view], /<feed /);
  assert.match(first.xml.popular, /org\/active/);
  assert.equal(first.json['worth-saving'].entries[0].repo, 'org/choice');
  // Later requests for the same snapshot keep the original publication time.
  const later = await readLocalPublishedFeeds({ now: t0 + 30 * 60000, load, file });
  assert.equal(later.updated, t0);
  assert.deepEqual(ids(later.xml.popular), ids(first.xml.popular));
  const onDisk = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(onDisk.updated, t0);
});

test('a daily snapshot publishes historical rankings with the original timestamp', async () => {
  resetLocalFeedMemory();
  const file = await tmpFile();
  const load = async () => ({ feeds: feeds(t0 - 3 * H), mirror: true });
  const published=await readLocalPublishedFeeds({ now: t0, load, file });
  assert.equal(published.updated,t0-3*H);
  assert.match(published.xml.popular,/org\/active/);
});

test('a snapshot older than the daily grace window is not published', async () => {
  resetLocalFeedMemory();
  const file = await tmpFile();
  const load = async () => ({ feeds: feeds(t0 - 27 * H), mirror: true });
  assert.equal(await readLocalPublishedFeeds({ now: t0, load, file }), null);
});

test('an earlier publication is kept, not refreshed, once the snapshot goes stale', async () => {
  resetLocalFeedMemory();
  const file = await tmpFile();
  const fresh = async () => ({ feeds: feeds(t0) });
  const published = await readLocalPublishedFeeds({ now: t0 + 60000, load: fresh, file });
  assert.equal(published.updated, t0 + 60000);
  // Same snapshot, now three hours old: no republication, the old time stands,
  // and the endpoint keeps it available through the daily window.
  const stale = await readLocalPublishedFeeds({ now: t0 + 3 * H, load: fresh, file });
  assert.equal(stale.updated, t0 + 60000);
  // A newer snapshot is published at its actual snapshot time.
  const newerStale = async () => ({ feeds: feeds(t0 + 90 * 60000) });
  const kept = await readLocalPublishedFeeds({ now: t0 + 3 * H, load: newerStale, file });
  assert.equal(kept.updated, t0 + 90 * 60000);
  assert.equal(kept.snapshotTime, t0 + 90 * 60000);
});

test('entry IDs continue across newer snapshots and across a restart', async () => {
  resetLocalFeedMemory();
  const file = await tmpFile();
  const first = await readLocalPublishedFeeds({ now: t0, load: async () => ({ feeds: feeds(t0) }), file });
  const activeId = ids(first.xml.popular).find(id => id.includes('org%2Factive'));
  assert.ok(activeId);
  // Restart: memory is lost, the state file carries the entry state.
  resetLocalFeedMemory();
  const t1 = t0 + 20 * 60000;
  const second = await readLocalPublishedFeeds({ now: t1, file,
    load: async () => ({ feeds: feeds(t1 - 60000, [['org/new', 'c'], ['org/active', 'a']]) }) });
  assert.equal(second.updated, t1);
  assert.ok(ids(second.xml.popular).includes(activeId), 'continuing entry keeps its ID');
  const newId = ids(second.xml.popular).find(id => id.includes('org%2Fnew'));
  assert.ok(newId.includes(String(t1)), 'new entry is dated at the new publication');
});

test('an unavailable snapshot falls back to the stored publication, and a corrupt state file is ignored', async () => {
  resetLocalFeedMemory();
  const file = await tmpFile();
  await writeFile(file, '{not json');
  const failing = async () => { throw Error('No snapshot available'); };
  assert.equal(await readLocalPublishedFeeds({ now: t0, load: failing, file }), null);
  const published = await readLocalPublishedFeeds({ now: t0, load: async () => ({ feeds: feeds(t0) }), file });
  assert.equal(published.updated, t0);
  resetLocalFeedMemory();
  const again = await readLocalPublishedFeeds({ now: t0 + 60000, load: failing, file });
  assert.equal(again.updated, t0);
});

test('snapshot time ignores bookkeeping feeds', () => {
  const f = feeds(t0);
  f.pings.fetchedAt = t0 + 5 * 60000;
  f.worthsaving.fetchedAt = t0 + 6 * 60000;
  assert.equal(snapshotTime(f), t0);
});
