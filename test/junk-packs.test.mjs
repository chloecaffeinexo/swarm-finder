import test from 'node:test';
import assert from 'node:assert/strict';
import { listing } from '../lib/catalog.mjs';

const now = Date.now();
const row = (site, hash, seeders, leechers, sizeBytes, repo = 'org/model') => ({
  site, repo, seeders, leechers, infohash: hash.repeat(40),
  magnet: 'magnet:?xt=urn:btih:' + hash.repeat(40), fetchedAt: now, observedAt: now, sizeBytes
});

test('junk packs are excluded from Browse, Popular and At risk', () => {
  // A 23 KB stub pack with live activity, and a dead one: both would once have
  // surfaced in the curated views with an unknown size.
  const rows = [
    row('openface','a',9,4,23083,'org/junk'),
    row('openface','b',0,2,1845,'org/deadjunk')
  ];
  assert.equal(listing(rows, {view:'browse'}, now).total, 0);
  assert.equal(listing(rows, {view:'popular'}, now).total, 0);
  assert.equal(listing(rows, {view:'at-risk'}, now).total, 0);
});

test('a model with one junk and one real pack keeps its real pack only', () => {
  const rows = [
    row('openface','a',9,4,23083),
    row('openface','b',3,1,113675734170)
  ];
  const items = listing(rows, {view:'browse'}, now).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].packCount, 1);
  assert.equal(items[0].sizeBytes, 113675734170);
});

test('junk packs stay findable by search, in exports and in Worth saving', () => {
  const rows = [row('openface','a',9,4,23083,'org/junk')];
  const searched = listing(rows, {q:'junk'}, now).items;
  assert.equal(searched.length, 1);
  assert.equal(searched[0].junk, true);
  const exported = listing(rows, {all:true}, now).items;
  assert.equal(exported.length, 1);
  const worth = listing(rows, {view:'worth-saving'}, now).items;
  assert.equal(worth.length, 1);
});

test('a pack with no reported size is not junk, and a big pack never is', () => {
  const unknown = row('openface','a',9,4,null,'org/unknown');
  assert.equal(listing([unknown], {view:'browse'}, now).total, 1);
  const real = row('openface','b',9,4,1048576,'org/real');
  assert.equal(listing([real], {view:'browse'}, now).items[0].junk, false);
});
