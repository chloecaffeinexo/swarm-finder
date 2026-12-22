import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtCount, fmtSize, fmtItems, fmtHistory, fmtHealth } from '../tools/cli.mjs';

test('formatters keep unknowns honest and sizes readable', () => {
  assert.equal(fmtCount(null), 'unknown');
  assert.equal(fmtCount(42), '42');
  assert.equal(fmtSize(null), 'unknown size');
  assert.equal(fmtSize(500), '500 B');
  assert.equal(fmtSize(3 * 1073741824), '3 GB');
  assert.equal(fmtSize(1536 * 1048576), '1.5 GB');
  assert.equal(fmtSize(1536 * 1073741824), '1.5 TB');
});

test('item rendering carries counts, quant, staleness and trend', () => {
  const lines = fmtItems({ items: [
    { repo: 'org/a', seeders: 3, leechers: 0, sizeBytes: 2097152, quant: 'Q4_K_M', stale: true,
      trend: { direction: 'falling' }, magnet: 'magnet:?xt=urn:btih:x' },
    { repo: 'org/b', seeders: null, leechers: null, sizeBytes: null },
  ] });
  assert.match(lines[0], /org\/a — 3 seeders, 0 leechers, 2 MB, Q4_K_M, stale, falling/);
  assert.match(lines[0], /magnet:\?xt=urn:btih:x/);
  assert.equal(lines[1], 'org/b — unknown seeders, unknown leechers, unknown size');
});

test('history rendering names the direction and every day it holds', () => {
  const text = fmtHistory({ days: ['2026-12-21', '2026-12-22'], seeders: [4, 2], direction: 'falling', delta: -2 });
  assert.match(text, /falling \(-2 over 7 days\)/);
  assert.match(text, /2026-12-21: 4/);
  assert.match(text, /2026-12-22: 2/);
  assert.equal(fmtHistory(null), 'No history for that model yet.');
  // One day is a day, not "1 days".
  assert.match(fmtHistory({ days: ['2026-12-22'], seeders: [4], direction: 'unknown', delta: null }),
    /last 1 day:/);
});

test('health rendering reports freshness, sources and pings', () => {
  const text = fmtHealth({
    lastFetch: Date.now() - 5 * 60000, total: 10,
    sources: [{ site: 'openface', count: 9, measured: 8 }],
    pings: [{ name: 'openface', ok: true }, { name: 'nostrface', ok: false, lastOk: Date.now() }],
  });
  assert.match(text, /Catalogue fetched 5 minutes ago, 10 models/);
  assert.match(text, /openface: 9 listings, 8 with counts/);
  assert.match(text, /openface: up/);
  assert.match(text, /nostrface: down/);
});
