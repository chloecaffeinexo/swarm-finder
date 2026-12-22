import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceSummaries } from '../lib/catalog.mjs';
import { pack, unpack } from '../lib/store.mjs';

// The bookkeeping feeds (metadata enrichment, lineage, pings) are not sources
// and must never appear on the Sources page or in the source list of a
// response. This is the guard the CLI's health output relies on.
test('bookkeeping feeds never appear as sources', () => {
  const feeds = {
    openface: { rows: [{ site: 'openface', repo: 'org/a', seeders: 3 }], fetchedAt: 1 },
    hfmeta: { rows: [], fetchedAt: 2 },
    family: { rows: [], fetchedAt: 2 },
    pings: { rows: [], fetchedAt: 2 },
  };
  assert.deepEqual(sourceSummaries(feeds).map(s => s.site), ['openface']);
});

// A verification summary is a small object on a pack row, and it has to survive
// the content-addressed chunking intact: it is what tells a visitor whether a
// pack's files match the Hugging Face repository.
test('a pack verification summary survives a store round trip', () => {
  const feeds = {
    openface: {
      rows: [{ site: 'openface', repo: 'org/a', seeders: 3, infohash: 'a'.repeat(40),
        verification: { status: 'subset', packFiles: 4, hfFiles: 9, extraCount: 0, missingCount: 5 } }],
      fetchedAt: 1,
    },
  };
  const { chunks, health } = pack(feeds);
  const restored = unpack(health, [...chunks].map(([bucket, c]) => [bucket, c.body]));
  const row = restored.openface.rows[0];
  assert.equal(row.verification.status, 'subset');
  assert.equal(row.verification.packFiles, 4);
  assert.equal(row.verification.missingCount, 5);
});
