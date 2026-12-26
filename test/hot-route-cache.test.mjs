import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { computeEtag, matchesIfNoneMatch, sendCached, snapshotView } from '../lib/hot-cache.mjs';
import { groupRows } from '../lib/catalog.mjs';
import { probeDumpOriginCached, resetDumpProbeCache } from '../lib/dump-status.mjs';
import sitemapHandler from '../endpoints/sitemap.js';

function mockRes() {
  const headers = {};
  let body = null;
  return {
    statusCode: 200,
    headers,
    get body() { return body; },
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(chunk) { body = chunk ?? ''; },
  };
}

test('snapshotView memoises flattened rows, counts and sitemap per snapshot and invalidates on new snapshot', () => {
  const snap1 = {
    openface: { fetchedAt: 1000, rows: [{ site: 'openface', repo: 'Org/One', infohash: 'a'.repeat(40) }] },
    worthsaving: { fetchedAt: 1000, rows: [{ site: 'worthsaving', repo: 'Org/Ignored' }] },
  };
  const v1a = snapshotView(snap1);
  const v1b = snapshotView(snap1);
  assert.strictEqual(v1a, v1b);
  assert.strictEqual(v1a.rows, v1b.rows);
  assert.equal(v1a.swarms, 1);
  assert.equal(v1a.models, 1);
  assert.strictEqual(v1a.getSitemap(), v1b.getSitemap());

  const snap2 = {
    openface: { fetchedAt: 2000, rows: [
      { site: 'openface', repo: 'Org/One', infohash: 'a'.repeat(40) },
      { site: 'openface', repo: 'Org/Two', infohash: 'b'.repeat(40) },
    ] },
  };
  const v2 = snapshotView(snap2);
  assert.notStrictEqual(v1a, v2);
  assert.equal(v2.swarms, 2);
  assert.equal(v2.models, 2);
  assert.notEqual(v1a.getSitemap().etag, v2.getSitemap().etag);
});

test('groupRows reuses grouped map for identical rows array and invalidates on change', () => {
  const rows = [
    { site: 'openface', repo: 'Org/A', infohash: '1'.repeat(40) },
    { site: 'pirateface', repo: 'Org/A', infohash: '1'.repeat(40) },
  ];
  const g1 = groupRows(rows);
  const g2 = groupRows(rows);
  assert.strictEqual(g1, g2);
  assert.equal(g1.size, 1);

  rows.push({ site: 'openface', repo: 'Org/B', infohash: '2'.repeat(40) });
  const g3 = groupRows(rows);
  assert.notStrictEqual(g1, g3);
  assert.equal(g3.size, 2);
});

test('sendCached emits ETag, answers 304 Not Modified on If-None-Match and honours weak/wildcard tags', () => {
  const body = JSON.stringify({ ok: true });
  const etag = computeEtag(body);
  assert.equal(matchesIfNoneMatch(etag, etag), true);
  assert.equal(matchesIfNoneMatch('W/' + etag, etag), true);
  assert.equal(matchesIfNoneMatch('"other", ' + etag, etag), true);
  assert.equal(matchesIfNoneMatch('*', etag), true);
  assert.equal(matchesIfNoneMatch('"nope"', etag), false);

  const res200 = mockRes();
  sendCached({ method: 'GET', headers: {} }, res200, { body, contentType: 'application/json', cacheControl: 'public, s-maxage=60' });
  assert.equal(res200.statusCode, 200);
  assert.equal(res200.headers.etag, etag);
  assert.equal(res200.body, body);

  const res304 = mockRes();
  sendCached({ method: 'GET', headers: { 'if-none-match': etag } }, res304, { body, contentType: 'application/json', cacheControl: 'public, s-maxage=60' });
  assert.equal(res304.statusCode, 304);
  assert.equal(res304.headers.etag, etag);
  assert.equal(res304.body, '');

  const resNoCond = mockRes();
  sendCached({ method: 'GET', headers: { 'if-none-match': etag } }, resNoCond, { body, contentType: 'application/json', cacheControl: 'no-store', allowConditional: false });
  assert.equal(resNoCond.statusCode, 200);
  assert.equal(resNoCond.headers.etag, undefined);
});

test('probeDumpOriginCached memoises within TTL, coalesces bursts and refreshes after TTL', async () => {
  resetDumpProbeCache();
  let calls = 0;
  const fakeFetch = async () => {
    calls++;
    return { ok: true, json: async () => ({ date: '2026-12-26' }) };
  };
  const t0 = Date.parse('2026-12-26T06:00:00Z');
  const [a, b] = await Promise.all([
    probeDumpOriginCached(fakeFetch, t0, 60000),
    probeDumpOriginCached(fakeFetch, t0, 60000),
  ]);
  assert.equal(calls, 1);
  assert.equal(a.state, 'current');
  assert.equal(b.state, 'current');

  const c = await probeDumpOriginCached(fakeFetch, t0 + 30000, 60000);
  assert.equal(calls, 1);
  assert.equal(c.date, '2026-12-26');

  const d = await probeDumpOriginCached(fakeFetch, t0 + 61000, 60000);
  assert.equal(calls, 2);
  assert.equal(d.state, 'current');
  resetDumpProbeCache();
});

test('endpoints/sitemap.js returns ETag and 304 Not Modified on conditional request', async () => {
  const snapPath = path.join(tmpdir(), 'swarm-hot-cache-' + process.pid + '.json.gz');
  const feeds = { openface: { fetchedAt: Date.now(), rows: [{ site: 'openface', repo: 'Org/HotModel', infohash: 'c'.repeat(40) }] } };
  writeFileSync(snapPath, gzipSync(JSON.stringify(feeds)));
  const prev = process.env.SWARM_SNAPSHOT;
  process.env.SWARM_SNAPSHOT = snapPath;
  try {
    const res1 = mockRes();
    await sitemapHandler({ method: 'GET', headers: {} }, res1);
    assert.equal(res1.statusCode, 200);
    assert.ok(res1.headers.etag);
    assert.match(res1.headers['cache-control'], /stale-while-revalidate=/);
    assert.match(res1.body, /Org%2FHotModel/);

    const res2 = mockRes();
    await sitemapHandler({ method: 'GET', headers: { 'if-none-match': res1.headers.etag } }, res2);
    assert.equal(res2.statusCode, 304);
    assert.equal(res2.body, '');
  } finally {
    if (prev === undefined) delete process.env.SWARM_SNAPSHOT;
    else process.env.SWARM_SNAPSHOT = prev;
    try { unlinkSync(snapPath); } catch {}
  }
});
