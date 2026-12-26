import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { generateKeyPairSync, sign } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import catalogHandler from '../endpoints/catalog.js';
import statusHandler from '../endpoints/status.js';
import dumpHandler from '../endpoints/dump.js';
import historyHandler from '../endpoints/history.js';
import visitsHandler from '../endpoints/visits.js';
import sitemapHandler from '../endpoints/sitemap.js';

const spec = JSON.parse(readFileSync(new URL('../public/openapi.json', import.meta.url), 'utf8'));

function resolveRef(ref, doc) {
  assert.ok(ref.startsWith('#/'), `unsupported ref ${ref}`);
  return ref.slice(2).split('/').reduce((acc, part) => {
    assert.ok(acc && part in acc, `unresolvable ref ${ref}`);
    return acc[part];
  }, doc);
}

function matchesType(value, typeName) {
  if (typeName === 'null') return value === null;
  if (typeName === 'array') return Array.isArray(value);
  if (typeName === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (typeName === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (typeName === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (typeName === 'string') return typeof value === 'string';
  if (typeName === 'boolean') return typeof value === 'boolean';
  return false;
}

function validateSchema(value, schema, doc, loc = '$') {
  const s = schema.$ref ? resolveRef(schema.$ref, doc) : schema;
  if (s.oneOf) {
    const errors = [];
    for (const branch of s.oneOf) {
      try {
        validateSchema(value, branch, doc, loc);
        return;
      } catch (err) {
        errors.push(err.message);
      }
    }
    assert.fail(`${loc} failed all oneOf branches: ${errors.join(' | ')}`);
  }
  if (s.type) {
    const allowed = Array.isArray(s.type) ? s.type : [s.type];
    assert.ok(
      allowed.some(t => matchesType(value, t)),
      `${loc}: expected ${allowed.join('|')}, got ${value === null ? 'null' : typeof value}`
    );
  }
  if (s.enum) {
    assert.ok(s.enum.includes(value), `${loc}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(s.enum)}`);
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const reqKey of s.required || []) {
      assert.ok(reqKey in value, `${loc}: missing required property "${reqKey}"`);
    }
    for (const [k, propSchema] of Object.entries(s.properties || {})) {
      if (k in value && value[k] !== undefined) {
        validateSchema(value[k], propSchema, doc, `${loc}.${k}`);
      }
    }
  }
  if (Array.isArray(value) && s.items) {
    for (let i = 0; i < value.length; i++) {
      validateSchema(value[i], s.items, doc, `${loc}[${i}]`);
    }
  }
}

function mockRes() {
  const headers = {};
  let body = '';
  return {
    statusCode: 200,
    headers,
    get body() { return body; },
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(chunk) { body = chunk ?? ''; },
  };
}

function withSnapshot(feeds, fn) {
  const snapPath = path.join(tmpdir(), `swarm-openapi-${process.pid}-${Date.now()}.json.gz`);
  writeFileSync(snapPath, gzipSync(JSON.stringify(feeds)));
  const prevSnap = process.env.SWARM_SNAPSHOT;
  const prevProbe = process.env.SWARM_SKIP_DUMP_PROBE;
  process.env.SWARM_SNAPSHOT = snapPath;
  process.env.SWARM_SKIP_DUMP_PROBE = '1';
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevSnap === undefined) delete process.env.SWARM_SNAPSHOT;
      else process.env.SWARM_SNAPSHOT = prevSnap;
      if (prevProbe === undefined) delete process.env.SWARM_SKIP_DUMP_PROBE;
      else process.env.SWARM_SKIP_DUMP_PROBE = prevProbe;
      try { unlinkSync(snapPath); } catch {}
    });
}

const FIXTURE_FEEDS = {
  openface: {
    fetchedAt: Date.now(),
    attemptedAt: Date.now(),
    rows: [
      {
        site: 'openface',
        repo: 'Qwen/Qwen3-0.6B',
        listed: true,
        infohash: 'a'.repeat(40),
        magnet: 'magnet:?xt=urn:btih:' + 'a'.repeat(40),
        seeders: 1,
        leechers: 0,
        sizeBytes: 1048576,
        quant: 'Q4_K_M',
        license: 'apache-2.0',
        observedAt: Date.now(),
        fetchedAt: Date.now(),
      },
    ],
  },
  worthsaving: {
    state: 'live',
    fetchedAt: Date.now(),
    attemptedAt: Date.now(),
    observedAt: Date.now(),
    retainedAt: null,
    retained: false,
    failed: false,
    rows: [
      {
        site: 'worthsaving',
        section: 'historic',
        order: 0,
        repo: 'Qwen/Qwen3-0.6B',
        seeders: 1,
        leechers: 0,
        sizeBytes: 1048576,
        magnet: 'magnet:?xt=urn:btih:' + 'a'.repeat(40),
        infohash: 'a'.repeat(40),
      },
    ],
  },
};

test('public/openapi.json is valid OpenAPI 3.1 with documented v0.10.0 params, headers and refs', () => {
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(spec.info.version, '0.10.0');
  assert.ok(spec.paths['/api/catalog']);
  assert.ok(spec.paths['/api/status']);
  assert.ok(spec.paths['/api/dump']);
  assert.ok(spec.paths['/api/history']);
  assert.ok(spec.paths['/api/visits']);
  assert.ok(spec.paths['/feeds/{view}.atom']);
  assert.ok(spec.paths['/feeds/{view}.json']);
  assert.ok(spec.paths['/sitemap-models.xml']);

  const catParams = new Set(spec.paths['/api/catalog'].get.parameters.map(p => p.name));
  for (const name of ['owner', 'format', 'hash', 'minSeeders', 'export', 'exportPage', 'exportLimit']) {
    assert.ok(catParams.has(name), `missing /api/catalog parameter ${name}`);
  }
  const histParams = new Set(spec.paths['/api/history'].get.parameters.map(p => p.name));
  assert.ok(histParams.has('days'));

  for (const h of ['ETag', 'Retry-After', 'X-Swarm-Dump-Date', 'X-Swarm-Mirrors']) {
    assert.ok(spec.components.headers[h], `missing documented header ${h}`);
  }

  // Verify every $ref resolves cleanly.
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.$ref === 'string') resolveRef(node.$ref, spec);
    for (const v of Object.values(node)) walk(v);
  };
  walk(spec);
});

test('public/docs.html and public/llms.txt both link /openapi.json', () => {
  const docs = readFileSync(new URL('../public/docs.html', import.meta.url), 'utf8');
  const llms = readFileSync(new URL('../public/llms.txt', import.meta.url), 'utf8');
  assert.ok(docs.includes('/openapi.json'));
  assert.ok(llms.includes('/openapi.json'));
});

test('real /api/catalog handler responses match OpenAPI schemas (browse, export, worth-saving, 400)', async () => {
  await withSnapshot(FIXTURE_FEEDS, async () => {
    const resBrowse = mockRes();
    await catalogHandler({ method: 'GET', url: '/api/catalog?view=browse&page=1', headers: {} }, resBrowse);
    assert.equal(resBrowse.statusCode, 200);
    assert.ok(resBrowse.headers.etag);
    validateSchema(JSON.parse(resBrowse.body), spec.components.schemas.CatalogResponse, spec);

    const resExport = mockRes();
    await catalogHandler({ method: 'GET', url: '/api/catalog?view=at-risk&export=1&exportPage=1&exportLimit=10', headers: {} }, resExport);
    assert.equal(resExport.statusCode, 200);
    validateSchema(JSON.parse(resExport.body), spec.components.schemas.CatalogExportResponse, spec);

    const resWorth = mockRes();
    await catalogHandler({ method: 'GET', url: '/api/catalog?view=worth-saving', headers: {} }, resWorth);
    assert.equal(resWorth.statusCode, 200);
    validateSchema(JSON.parse(resWorth.body), spec.components.schemas.WorthSavingResponse, spec);

    const resBad = mockRes();
    await catalogHandler({ method: 'GET', url: '/api/catalog?q=' + 'x'.repeat(205), headers: {} }, resBad);
    assert.equal(resBad.statusCode, 400);
    validateSchema(JSON.parse(resBad.body), spec.components.schemas.ErrorResponse, spec);
  });
});

test('real /api/status, /api/visits, /api/history and /sitemap-models.xml match OpenAPI schemas', async () => {
  await withSnapshot(FIXTURE_FEEDS, async () => {
    const resStatus = mockRes();
    await statusHandler({ method: 'GET', url: '/api/status', headers: {} }, resStatus);
    assert.equal(resStatus.statusCode, 200);
    assert.ok(resStatus.headers.etag);
    validateSchema(JSON.parse(resStatus.body), spec.components.schemas.StatusResponse, spec);

    const resVisits = mockRes();
    await visitsHandler({ method: 'GET', url: '/api/visits?days=7', headers: {} }, resVisits);
    assert.equal(resVisits.statusCode, 200);
    validateSchema(JSON.parse(resVisits.body), spec.components.schemas.VisitsResponse, spec);

    const resHistBad = mockRes();
    await historyHandler({ method: 'GET', url: '/api/history', headers: {} }, resHistBad);
    assert.equal(resHistBad.statusCode, 400);
    validateSchema(JSON.parse(resHistBad.body), spec.components.schemas.ErrorResponse, spec);

    const resHistMissing = mockRes();
    await historyHandler({ method: 'GET', url: '/api/history?repo=no/such-model&days=30', headers: {} }, resHistMissing);
    assert.equal(resHistMissing.statusCode, 404);
    validateSchema(JSON.parse(resHistMissing.body), spec.components.schemas.ErrorResponse, spec);

    const resSitemap = mockRes();
    await sitemapHandler({ method: 'GET', url: '/sitemap-models.xml', headers: {} }, resSitemap);
    assert.equal(resSitemap.statusCode, 200);
    assert.ok(resSitemap.headers['content-type'].includes('application/xml'));
    assert.ok(resSitemap.headers.etag);
  });
});

test('real /api/dump handler emits documented headers when manifest signature verifies', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const today = new Date().toISOString().slice(0, 10);
  const infohash = 'b'.repeat(40);
  const name = 'swarmfinder-catalog-' + today;
  const magnetText =
    `Swarm Finder catalogue dump — ${today} (UTC)\n` +
    `infohash: ${infohash}\n` +
    `magnet: magnet:?xt=urn:btih:${infohash}&dn=${name}&tr=udp://tracker.opentrackr.org:1337/announce\n`;
  const payload = Buffer.from(JSON.stringify({
    version: 1,
    date: today,
    infohash,
    torrent: { name: name + '.torrent' },
    magnetText,
  }));
  const signature = sign(null, payload, privateKey);
  const envelopeBytes = Buffer.from(JSON.stringify({
    payload: payload.toString('base64'),
    signature: signature.toString('base64'),
  }));

  const prevKey = process.env.SWARM_DUMP_PUBLIC_KEY;
  const prevFetch = globalThis.fetch;
  process.env.SWARM_DUMP_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  globalThis.fetch = async () => ({
    ok: true,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(envelopeBytes);
        controller.close();
      },
    }),
  });

  try {
    const res = mockRes();
    await dumpHandler({ method: 'GET', url: '/api/dump', headers: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['x-swarm-dump-date'], today);
    assert.ok(res.headers['x-swarm-dump-torrent'].endsWith(name + '.torrent'));
    assert.ok(res.body.includes(infohash));
  } finally {
    globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.SWARM_DUMP_PUBLIC_KEY;
    else process.env.SWARM_DUMP_PUBLIC_KEY = prevKey;
  }
});
