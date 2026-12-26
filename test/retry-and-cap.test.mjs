import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { fetchWithRetry, collectMagnets } from '../tools/cli.mjs';
import { exportCapStatus, EXPORT_CAP } from '../endpoints/catalog.js';

function mkResponse(status, body = '{}', headers = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    ok: status >= 200 && status < 300,
    headers: { get: (k) => h.get(k.toLowerCase()) ?? null },
    json: async () => JSON.parse(body),
    text: async () => body,
  };
}

test('fetchWithRetry succeeds after transient 503 and network error', async () => {
  const calls = [];
  const waits = [];
  const fetchImpl = async () => {
    calls.push(calls.length + 1);
    if (calls.length === 1) throw new TypeError('network down');
    if (calls.length === 2) return mkResponse(503, 'busy');
    return mkResponse(200, JSON.stringify({ ok: true }));
  };
  const res = await fetchWithRetry('https://example.test/api', {}, {
    fetchImpl,
    sleep: async (ms) => { waits.push(ms); },
    maxRetries: 2,
    baseDelayMs: 100,
    maxDelayMs: 1000,
  });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [100, 200]);
});

test('fetchWithRetry stops after maxRetries on persistent 502', async () => {
  let calls = 0;
  const waits = [];
  const res = await fetchWithRetry('https://example.test/api', {}, {
    fetchImpl: async () => { calls++; return mkResponse(502, 'bad gateway'); },
    sleep: async (ms) => { waits.push(ms); },
    maxRetries: 2,
    baseDelayMs: 50,
    maxDelayMs: 500,
  });
  assert.equal(res.status, 502);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [50, 100]);
});

test('fetchWithRetry fast-fails on non-retryable 4xx without sleeping', async () => {
  for (const status of [400, 404, 413]) {
    let calls = 0;
    const waits = [];
    const res = await fetchWithRetry('https://example.test/api', {}, {
      fetchImpl: async () => { calls++; return mkResponse(status, 'nope'); },
      sleep: async (ms) => { waits.push(ms); },
      maxRetries: 2,
    });
    assert.equal(res.status, status);
    assert.equal(calls, 1);
    assert.equal(waits.length, 0);
  }
});

test('fetchWithRetry honours short Retry-After on 429 and fast-fails when Retry-After exceeds cap', async () => {
  // Short Retry-After (1s <= 5s cap) is retried after waiting 1000ms.
  let calls = 0;
  const waits = [];
  const resOk = await fetchWithRetry('https://example.test/api', {}, {
    fetchImpl: async () => {
      calls++;
      return calls === 1 ? mkResponse(429, 'slow down', { 'Retry-After': '1' }) : mkResponse(200, '{}');
    },
    sleep: async (ms) => { waits.push(ms); },
    maxRetries: 2,
    maxRetryAfterMs: 5000,
  });
  assert.equal(resOk.status, 200);
  assert.equal(calls, 2);
  assert.deepEqual(waits, [1000]);

  // Long Retry-After (60s > 5s cap) returns 429 immediately without stalling.
  let longCalls = 0;
  const longWaits = [];
  const res429 = await fetchWithRetry('https://example.test/api', {}, {
    fetchImpl: async () => {
      longCalls++;
      return mkResponse(429, 'rate limited', { 'Retry-After': '60' });
    },
    sleep: async (ms) => { longWaits.push(ms); },
    maxRetries: 2,
    maxRetryAfterMs: 5000,
  });
  assert.equal(res429.status, 429);
  assert.equal(longCalls, 1);
  assert.equal(longWaits.length, 0);
});

test('exportCapStatus reports cap, headroom, utilisationPct and 75% warning threshold', () => {
  assert.equal(EXPORT_CAP, 20000);
  const low = exportCapStatus(5000);
  assert.deepEqual(low, { cap: 20000, headroom: 15000, utilisationPct: 25, capWarning: false });

  const justBelow = exportCapStatus(14999);
  assert.equal(justBelow.capWarning, false);
  assert.equal(justBelow.headroom, 5001);

  const atThreshold = exportCapStatus(15000);
  assert.equal(atThreshold.capWarning, true);
  assert.equal(atThreshold.utilisationPct, 75);
  assert.equal(atThreshold.headroom, 5000);

  const overCap = exportCapStatus(21000);
  assert.equal(overCap.capWarning, true);
  assert.equal(overCap.headroom, 0);
  assert.equal(overCap.utilisationPct, 105);
});

test('collectMagnets warns on stderr when export approaches capWarning threshold', async () => {
  const warnings = [];
  const out = await collectMagnets(
    { view: 'at-risk', limit: 10 },
    async () => ({
      rows: [{ model: 'org/m1', hash: 'a'.repeat(40) }],
      totalRows: 16000,
      page: 1,
      pages: 1,
      truncated: false,
      partial: false,
      cap: 20000,
      headroom: 4000,
      utilisationPct: 80,
      capWarning: true,
    }),
    (msg) => warnings.push(msg)
  );
  assert.match(out, /magnet:\?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
  assert.ok(warnings.some((w) => /nearing the 20000-row cap/.test(w) && /80%/.test(w)));
});
