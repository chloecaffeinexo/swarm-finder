// Prepare a fresh Cloudflare Pages static deployment from an accepted edition.
import { isDeepStrictEqual } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { bundleCloudflareWorker } from './cloudflare-bundle.mjs';
import { cloudflareDatabases, cloudflareMirror, cloudflareNamespace } from './cloudflare-d1.mjs';
import { editionFiles, own, safeId, safePath, sha } from './packed-storage.mjs';
import { runRemoteDaily } from './remote-daily.mjs';
import { compactAndPruneCollectorD1, pruneVisitorD1 } from './d1-retention.mjs';
import { querySearchIndex } from '../search-index.mjs';
import { classifyFreshness } from '../freshness.mjs';

const DEFAULT_DATA = resolve(import.meta.dirname, '../../sf-cloudflare-data');

function integer(env, name, fallback, min, max) {
  const value = env[name] === undefined || env[name] === '' ? fallback : Number(env[name]);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid setting: ${name}`);
  return value;
}

export function isCloudflarePreview(env) {
  if (env.SF_CLOUDFLARE_BUILD_ENV === 'preview') return true;
  if (env.CF_PAGES === '1' || env.CF_PAGES === 'true') {
    const branch = env.SF_CLOUDFLARE_PRODUCTION_BRANCH || 'main';
    return !env.CF_PAGES_BRANCH || env.CF_PAGES_BRANCH !== branch;
  }
  return false;
}

async function updateRefreshStatus(query, namespace, pointer, clock, collection) {
  let failed = pointer?.lastAttempt?.ok === false;
  let at = pointer?.lastAttempt?.atMs;
  if (collection && !collection.published &&
      !['already_published', 'locked'].includes(collection.status)) {
    failed = true;
    if (!Number.isFinite(at) || pointer?.lastAttempt?.ok !== false) at = clock();
  }
  if (!Number.isFinite(at)) at = clock();
  await query(
    `INSERT INTO sf_refresh_status(namespace,failed,at_ms,accepted_edition_id) VALUES(?,?,?,?)
     ON CONFLICT(namespace) DO UPDATE SET failed=excluded.failed,at_ms=excluded.at_ms,
       accepted_edition_id=excluded.accepted_edition_id`,
    [namespace, failed ? 1 : 0, at, pointer?.currentEditionId || null]);
}

export function writeCloudflareSite({ out, files, editionId, pointer = null, namespace = 'production', preview = false, initial = false, previous = null, profile = 'dynamic', now = Date.now() }) {
  if (!['free', 'dynamic'].includes(profile)) throw new Error('Invalid Cloudflare profile');
  const isFree = profile === 'free';
  safeId(editionId);
  const manifestBytes = files.get('manifest.json');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.editionId !== editionId) throw new Error('Edition identifier mismatch');
  const deploymentPointer = pointer ? structuredClone(pointer) : {
    currentEditionId: editionId, previousEditionId: null,
    completeness: manifest.completeness || 'partial', lastAttempt: null,
  };
  const output = new Map();
  for (const [path, data] of files) {
    safePath(path);
    if (['_worker.js', '_routes.json', '_headers', '_redirects', 'refresh-status.json', '404.html'].includes(path) ||
        path === 'api' || path.startsWith('api/')) throw new Error(`Edition conflicts with Cloudflare routing: ${path}`);
    let content = data;
    if (path.endsWith('.html')) {
      let html = data.toString('utf8');
      if (html.includes('data-edition-time=') && !html.includes('<body data-recovery="true"')) {
        if (isFree) {
          if (!html.includes('data-visitor-writes="disabled"')) {
            html = html.replace('<body ', '<body data-visitor-writes="disabled" ');
          }
        } else if (!html.includes('data-refresh-status="true"')) {
          html = html.replace('<body ', '<body data-refresh-status="true" ');
        }
        if (deploymentPointer.lastAttempt?.ok === false && !html.includes('data-sf-failed="built"')) {
          const at = deploymentPointer.lastAttempt.atMs;
          const when = Number.isFinite(at) ? ` at ${new Date(at).toISOString()}` : '';
          html = html.replace('<main id="main-content">',
            `<main id="main-content"><div role="alert" data-sf-failed="runtime" class="sf-banner sf-banner-error">The latest refresh attempt${when} failed. The previous accepted catalogue remains available with its original dates.</div>`);
        }
      }
      content = Buffer.from(html);
    }
    output.set(path, content);
  }

  if (previous) {
    for (const [path, data] of previous) {
      if ((path.startsWith('assets/') || /^data\/search-index\.[a-f0-9]+\.json(?:\.gz)?$/.test(path)) &&
          !output.has(path)) output.set(safePath(path), data);
    }
  }

  if (isFree) {
    const failed = deploymentPointer.lastAttempt?.ok === false;
    output.set('refresh-status.json', Buffer.from(JSON.stringify({
      editionId,
      failed,
      at: failed && Number.isFinite(deploymentPointer.lastAttempt?.atMs)
        ? new Date(deploymentPointer.lastAttempt.atMs).toISOString() : null,
      profile: 'cloudflare-pages-free',
    }) + '\n'));

    // Precompute static /api/status and /api/visits so they require zero Function calls.
    const statusBase = files.has('data/status.json') ? JSON.parse(files.get('data/status.json').toString('utf8')) : {};
    const freshness = classifyFreshness({
      lastSuccessfulEditionAt: manifest.generatedAtMs || Date.parse(manifest.generatedAt || '') || now,
      lastAttemptFailed: failed,
      lastFailedAt: failed ? deploymentPointer.lastAttempt?.atMs : null,
    }, now);
    output.set('api/status', Buffer.from(JSON.stringify({
      ...statusBase,
      editionId,
      completeness: deploymentPointer.completeness || manifest.completeness || 'partial',
      state: freshness.state,
      severity: freshness.severity,
      votingRetired: true,
      visitorWritesDisabled: true,
      profile: 'cloudflare-pages-free',
    }) + '\n'));
    output.set('api/visits', Buffer.from(JSON.stringify({
      mirrorId: `cloudflare-free-${namespace}`,
      days: [],
      totals: { pageViews: 0, uniqueVisitors: 0 },
      disabled: true,
      reason: 'Visitor and view counters are disabled on the Cloudflare Pages Free static edition.',
      profile: 'cloudflare-pages-free',
    }) + '\n'));

    // Precompute page-1 static responses for default browse/popular/at-risk API views.
    if (manifest.searchIndexPath && files.has(manifest.searchIndexPath)) {
      const searchIdx = JSON.parse(files.get(manifest.searchIndexPath).toString('utf8'));
      for (const viewName of ['browse', 'popular', 'at-risk']) {
        const res = querySearchIndex(searchIdx, { view: viewName, page: 1 });
        output.set(`data/api-${viewName}.json`, Buffer.from(JSON.stringify({
          editionId,
          completeness: deploymentPointer.completeness || manifest.completeness || 'partial',
          profile: 'cloudflare-pages-free',
          ...res,
        }) + '\n'));
      }
    }
  }

  const deployment = {
    namespace, editionId, preview, initial, profile,
    pointer: deploymentPointer,
    manifestSha256: sha(manifestBytes),
  };
  output.set('_worker.js', Buffer.from(bundleCloudflareWorker(deployment)));
  output.set('_routes.json', Buffer.from(JSON.stringify({
    version: 1,
    include: isFree
      ? ['/api/catalog', '/api/history', '/api/view', '/api/visit', '/api/vote', '/api/votes']
      : ['/api', '/api/*', '/refresh-status.json'],
    exclude: [],
  }, null, 2) + '\n'));
  output.set('404.html', Buffer.from('<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found | Swarm Finder</title></head><body><main><h1>Page not found</h1><p><a href="/">Return to Swarm Finder</a></p></main></body></html>\n'));
  output.set('_headers', Buffer.from(
    '/*\n  X-Content-Type-Options: nosniff\n' +
    '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n' +
    '/data/search-index.*\n  Cache-Control: public, max-age=31536000, immutable\n' +
    '/sw.js\n  Cache-Control: no-store\n' +
    '/manifest.json\n  Cache-Control: public, max-age=0, must-revalidate\n' +
    (isFree
      ? '/refresh-status.json\n  Content-Type: application/json; charset=utf-8\n  Cache-Control: public, max-age=300\n' +
        '/api/status\n  Content-Type: application/json; charset=utf-8\n  Cache-Control: public, max-age=300\n' +
        '/api/visits\n  Content-Type: application/json; charset=utf-8\n  Cache-Control: public, max-age=300\n'
      : '')));

  if (output.size >= 20000) throw new Error('Cloudflare Pages file-count limit exceeded');
  let totalBytes = 0;
  let largestFilePath = null;
  let largestFileBytes = 0;
  for (const [path, data] of output) {
    if (data.length > 25 * 1024 * 1024) throw new Error(`Cloudflare Pages file-size limit exceeded: ${path}`);
    totalBytes += data.length;
    if (data.length > largestFileBytes) {
      largestFileBytes = data.length;
      largestFilePath = path;
    }
  }
  out = resolve(out);
  if (existsSync(out)) throw new Error(`Output already exists; refusing to overwrite: ${out}`);
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(out);
  for (const [path, data] of output) {
    const dest = join(out, ...path.split('/'));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data, { flag: 'wx' });
  }
  const limits = {
    files: output.size,
    maxFiles: 20000,
    fileHeadroom: 20000 - output.size,
    totalBytes,
    largestFilePath,
    largestFileBytes,
    maxFileBytes: 25 * 1024 * 1024,
  };
  return { out, editionId, files: output.size, preview, initial, profile, limits, deployment };
}

export async function buildCloudflare({
  env = process.env, out, dataDir = DEFAULT_DATA,
  fetchImpl = globalThis.fetch, sourceFetch = globalThis.fetch,
  clock = Date.now, sleep, workParent = tmpdir(), offlinePreview = false,
  generateModelHtmlPages = true,
} = {}) {
  if (!out) throw new Error('Cloudflare output directory is required');
  if (existsSync(out)) throw new Error(`Output already exists; refusing to overwrite: ${out}`);
  const namespace = cloudflareNamespace(env);
  const preview = offlinePreview || isCloudflarePreview(env);
  const profile = env.SF_CLOUDFLARE_PROFILE || 'dynamic';
  if (!['free', 'dynamic'].includes(profile)) throw new Error('Invalid SF_CLOUDFLARE_PROFILE');
  const pagesTimeoutMs = 20 * 60 * 1000;
  const collectionBudgetMs = integer(env, 'SF_COLLECTION_BUDGET_MS', 12 * 60 * 1000, 60 * 1000, 14 * 60 * 1000);
  const budget = {
    pagesTimeoutMs,
    collectionBudgetMs,
    reservedValidationAndPublishMs: pagesTimeoutMs - collectionBudgetMs,
  };
  const mode = env.SF_CLOUDFLARE_BUILD_MODE || (env.SF_CLOUDFLARE_COLLECTION_ENABLED === 'true' ? 'collect' : 'disabled');
  if (!preview && !['collect', 'restore', 'fallback', 'disabled'].includes(mode)) {
    throw new Error('Invalid SF_CLOUDFLARE_BUILD_MODE');
  }

  function initialData() {
    const config = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'));
    const id = safeId(config.fallbackId);
    return { id, files: editionFiles(join(dataDir, 'fallback'), id) };
  }

  if (!preview && (mode === 'disabled' || (mode === 'collect' && env.SF_CLOUDFLARE_COLLECTION_ENABLED !== 'true'))) {
    throw new Error('Cloudflare collection is disabled; no deployment output was created');
  }

  if (preview || mode === 'fallback') {
    const initial = initialData();
    // Do not let a production fallback build silently replace an existing catalogue.
    if (!preview) {
      const dbs = cloudflareDatabases(env, fetchImpl);
      const mirror = cloudflareMirror(dbs.collector, namespace, clock);
      const state = (await mirror.read()).value;
      if (state.pointer?.currentEditionId || state.lease) {
        throw new Error('Saved Cloudflare catalogue or collection exists; use restore mode');
      }
    }
    const site = writeCloudflareSite({ out, files: initial.files, editionId: initial.id, namespace, preview, initial: true, profile, now: clock() });
    return { ...site, budget, collection: null };
  }

  const dbs = cloudflareDatabases(env, fetchImpl);
  const mirror = cloudflareMirror(dbs.collector, namespace, clock);
  let collection = null;
  if (mode === 'collect') {
    let initialSnapshotPath = null;
    const before = (await mirror.read()).value;
    if (!before.pointer?.currentEditionId) {
      initialSnapshotPath = join(dataDir, 'initial-snapshot.json.gz');
      JSON.parse(gunzipSync(readFileSync(initialSnapshotPath)).toString('utf8'));
    }
    try {
      collection = await runRemoteDaily({
        mirror, workParent, initialSnapshotPath, fetchImpl: sourceFetch, clock,
        ...(sleep ? { sleep } : {}),
        paceMs: integer(env, 'SF_PACE_MS', 100, 0, 60000),
        maxConcurrency: integer(env, 'SF_CONCURRENCY', 4, 1, 16),
        discoveryLimit: integer(env, 'SF_DISCOVERY_LIMIT', 16, 0, 1000),
        maxDurationMs: collectionBudgetMs,
        checkpointIntervalMs: 180000,
        discardCompletedResponseCache: true,
        generateModelHtmlPages,
        mode: 'live',
        allowUnknownTrackerMeasurements: env.SF_CLOUDFLARE_TRACKER_GAPS_ALLOWED === 'true',
      });
    } catch (e) {
      let pointer = before.pointer;
      try { pointer = (await mirror.read()).value.pointer; } catch { /* Preserve original error. */ }
      // An interrupted commit may have succeeded. Record a failure only if the
      // accepted state does not show a newer successful collection.
      if (!(pointer?.currentEditionId && pointer.currentEditionId !== before.pointer?.currentEditionId &&
            pointer.lastAttempt?.ok)) {
        try {
          await updateRefreshStatus(dbs.visitors, namespace, {
            ...pointer, lastAttempt: { ok: false, atMs: clock(), reason: 'The latest refresh attempt failed.' },
          }, clock, { published: false, status: 'error' });
        } catch { /* The original collection error remains the build error. */ }
      }
      throw e;
    }
  }

  // Read persistent state again through fresh adapters.
  let restored = cloudflareMirror(dbs.collector, namespace, clock);
  let state = (await restored.read()).value;
  if (collection?.status === 'locked' || (state.lease && state.lease.expiresAt > clock())) {
    throw new Error('Another Cloudflare collection is running; no deployment output was created');
  }

  if (mode === 'collect') {
    if (collection.status !== 'already_published') {
      await updateRefreshStatus(dbs.visitors, namespace, state.pointer, clock, collection);
    } else {
      // Only rewrite an existing failed marker if a successful retry state exists.
      const saved = await dbs.visitors(
        'SELECT failed,accepted_edition_id FROM sf_refresh_status WHERE namespace=?', [namespace]);
      if (!saved.length || Number(saved[0].failed) || saved[0].accepted_edition_id !== state.pointer?.currentEditionId) {
        if (state.pointer?.lastAttempt?.ok) {
          await updateRefreshStatus(dbs.visitors, namespace, state.pointer, clock, null);
        }
      }
    }
    if (!collection.published && collection.status !== 'already_published') {
      throw new Error(`Cloudflare collection did not publish an edition (${collection.status}); existing Pages deployment remains active`);
    }
    if (collection.published && (env.SF_D1_RETENTION === 'true' || (profile === 'free' && env.SF_D1_RETENTION !== 'false'))) {
      await compactAndPruneCollectorD1({ query: dbs.collector, mirror: restored, namespace, clock });
      // Compaction replaces stored edition references. Read the new references
      // with a fresh adapter, while refusing to switch to a concurrent edition.
      const compacted = cloudflareMirror(dbs.collector, namespace, clock);
      const afterRetention = (await compacted.read()).value;
      const expectedPointer = state.pointer && Array.isArray(state.pointer.history) && state.pointer.history.length > 90
        ? { ...state.pointer, history: state.pointer.history.slice(-90) } : state.pointer;
      if (!isDeepStrictEqual(afterRetention.pointer, expectedPointer)) {
        throw new Error('Cloudflare catalogue changed during retention; no deployment output was created');
      }
      if (afterRetention.lease && afterRetention.lease.expiresAt > clock()) {
        throw new Error('Another Cloudflare collection is running; no deployment output was created');
      }
      restored = compacted;
      state = afterRetention;
      if (dbs.visitors) await pruneVisitorD1(dbs.visitors, { now: clock() });
    }
  }

  const id = state.pointer?.currentEditionId;
  if (!id || !own(state.editions, id)) throw new Error('No accepted Cloudflare edition is available');
  safeId(id);
  const base = mkdtempSync(join(workParent, 'sf-cloudflare-output-'));
  const dir = join(base, 'current');
  await restored.editions.restore(state.editions[id], dir);
  const files = editionFiles(dir, id);

  let previous = null;
  const previousId = state.pointer.previousEditionId;
  if (previousId) {
    safeId(previousId);
    if (!own(state.editions, previousId)) throw new Error('Previous Cloudflare edition is missing');
    // Check the previous index without downloading its entire edition again.
    const ref = state.editions[previousId];
    const index = await restored.editions.index(ref);
    previous = new Map();
    for (const path of Object.keys(index.files)) {
      if ((path.startsWith('assets/') || /^data\/search-index\.[a-f0-9]+\.json(?:\.gz)?$/.test(path)) &&
          !files.has(path)) {
        previous.set(path, await restored.editions.file(ref, path));
      }
    }
  }

  const check = (await restored.read()).value;
  if (check.commitId !== state.commitId || check.pointer?.currentEditionId !== id ||
      JSON.stringify(check.pointer) !== JSON.stringify(state.pointer) ||
      (check.lease && check.lease.expiresAt > clock())) {
    throw new Error('Cloudflare catalogue changed while preparing deployment output');
  }

  // Restore also publishes the saved status, including after a rollback.
  if (mode === 'restore') await updateRefreshStatus(dbs.visitors, namespace, state.pointer, clock, null);

  const site = writeCloudflareSite({ out, files, editionId: id, pointer: state.pointer, namespace, previous, profile, now: clock() });
  return { ...site, budget, collection };
}
