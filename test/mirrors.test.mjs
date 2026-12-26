import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMirrorFreshness,
  isConfiguredMirrorUrl,
  loadMirrors,
  probeConfiguredMirrors,
  summariseMirrors,
} from '../lib/mirrors.mjs';
import { fmtMirrors, fmtStatus } from '../tools/cli.mjs';
import statusHandler from '../endpoints/status.js';
import dumpHandler from '../endpoints/dump.js';

const NOW = Date.parse('2026-12-26T12:00:00Z');

test('public/mirrors.json loads and classifies verified, stale and unverified entries separately', () => {
  const entries = loadMirrors();
  assert.ok(entries.length >= 3);
  const urls = entries.map(e => e.url);
  assert.ok(urls.includes('https://swarm.qcai.uk'));
  assert.ok(urls.includes('https://swarmfinder.xyz'));
  assert.ok(urls.includes('swarmfinder.web3'));

  const mixed = [
    ...entries,
    {
      operator: 'Expired Host',
      url: 'https://old-mirror.example',
      role: 'independent-mirror',
      verifiedAt: '2025-01-01T00:00:00Z',
      expiresAt: '2026-01-01T00:00:00Z',
    },
    {
      operator: 'Unchecked Host',
      url: 'https://unchecked.example',
      role: 'independent-mirror',
      verifiedAt: null,
      expiresAt: null,
    },
  ];
  const summary = summariseMirrors(mixed, NOW);
  assert.equal(summary.verified.length, entries.length);
  assert.equal(summary.stale.length, 1);
  assert.equal(summary.stale[0].url, 'https://old-mirror.example');
  assert.equal(summary.unverified.length, 1);
  assert.equal(summary.unverified[0].url, 'https://unchecked.example');

  assert.equal(classifyMirrorFreshness({ operator: '', url: 'https://x.example', role: 'original' }, NOW), 'unverified');
  assert.equal(isConfiguredMirrorUrl('https://swarmfinder.xyz', entries, NOW), true);
  assert.equal(isConfiguredMirrorUrl('https://evil.example', entries, NOW), false);
});

test('probeConfiguredMirrors enforces one bounded timeout and falls back across configured mirrors', async () => {
  const entries = loadMirrors();
  const seenUrls = [];
  const fakeFetch = async (url, { signal }) => {
    seenUrls.push(url);
    if (url.startsWith('https://swarm.qcai.uk')) {
      return new Response('', { status: 503 });
    }
    if (url.startsWith('https://swarmfinder.xyz')) {
      assert.ok(signal);
      return new Response('{"live":true}', { status: 200 });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const res = await probeConfiguredMirrors({
    entries,
    fetchImpl: fakeFetch,
    timeoutMs: 1000,
    now: NOW,
  });
  assert.equal(res.selected, 'https://swarmfinder.xyz');
  // Web3 non-HTTP alias must not be fetched via HTTP
  assert.ok(!seenUrls.some(u => u.includes('swarmfinder.web3')));
  assert.equal(res.results.length, 2);

  // Bounded timeout when all mirrors stall
  const stalledFetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('Aborted by bounded timeout')), { once: true });
  });
  const start = Date.now();
  const timedOut = await probeConfiguredMirrors({
    entries,
    fetchImpl: stalledFetch,
    timeoutMs: 80,
    now: NOW,
  });
  assert.equal(timedOut.selected, null);
  assert.ok(Date.now() - start < 500, 'bounded timeout should abort stalled probes promptly');
  assert.ok(timedOut.results.every(r => !r.ok));
});

test('probeConfiguredMirrors rejects arbitrary user-supplied URLs before fetching', async () => {
  const entries = loadMirrors();
  let fetched = false;
  await assert.rejects(
    () => probeConfiguredMirrors({
      entries,
      candidateUrls: ['https://attacker.example/internal'],
      fetchImpl: async () => { fetched = true; return new Response('ok'); },
      now: NOW,
    }),
    /Refusing to fetch unconfigured or unverified mirror URL/,
  );
  assert.equal(fetched, false);
});

test('CLI formatters and status/dump endpoints expose verified mirror alternatives cleanly', async t => {
  const summary = summariseMirrors(loadMirrors(), NOW);
  const statusText = fmtStatus({
    live: true,
    serving: 'live catalogue',
    mirrors: summary,
    offline: { dump: 'https://data.qcai.uk/latest-magnet.txt' },
  });
  assert.match(statusText, /Verified mirrors:.*https:\/\/swarmfinder\.xyz/);

  const mirrorsText = fmtMirrors({
    mirrors: [
      ...loadMirrors(),
      { operator: 'Stale', url: 'https://stale.example', role: 'independent-mirror', verifiedAt: '2025-01-01T00:00:00Z', expiresAt: '2026-01-01T00:00:00Z' },
    ],
  }, NOW);
  assert.match(mirrorsText, /Verified \(3\)/);
  assert.match(mirrorsText, /Stale \(1, shown separately\)/);

  // Verify dump fallback carries mirror directory pointer when upstream fails
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(k, v) { this.headers[k] = v; },
    end(v) { this.body = v; },
  };
  await dumpHandler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 502);
  assert.match(res.body, /mirrors\.json/);

  // Verify statusHandler is importable and preserves mirrors field on 503 fallback
  const statusRes = {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(k, v) { this.headers[k] = v; },
    end(v) { this.body = v; },
  };
  const prevSkip = process.env.SWARM_SKIP_DUMP_PROBE;
  process.env.SWARM_SKIP_DUMP_PROBE = '1';
  t.after(() => {
    if (prevSkip === undefined) delete process.env.SWARM_SKIP_DUMP_PROBE;
    else process.env.SWARM_SKIP_DUMP_PROBE = prevSkip;
  });
  await statusHandler({ method: 'GET' }, statusRes);
  const body = JSON.parse(statusRes.body);
  assert.ok(body.mirrors && Array.isArray(body.mirrors.verified));
  assert.ok(body.mirrors.verified.some(m => m.url === 'https://swarmfinder.xyz'));
});
