#!/usr/bin/env node
// Independent mirror publisher for Swarm Finder.
// Builds a catalogue snapshot (cold-start or incremental) into fresh staging,
// enforces the 3-healthy-source floor and mass-drop quarantine, verifies the
// built offline mirror (search, owner index, magnets), atomically advances
// `latest`, and retains at least two verified generations for instant rollback.
//
// Usage:
//   node tools/publish-mirror.mjs --out <dir> --origin <url> --operator <name> [options]
//   node tools/publish-mirror.mjs --out <dir> --rollback [generation-id]
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { refresh } from '../lib/import.mjs';
import { normaliseOrigin } from '../lib/provenance.mjs';
import { buildMirror } from './build-mirror.mjs';

export const MIN_HEALTHY_SOURCES = 3;
export const DEFAULT_MAX_DROP_RATIO = 0.35;
export const DEFAULT_RETAIN_GENERATIONS = 2;
export const CANONICAL_ORIGIN = 'https://swarm.qcai.uk';

const NON_CATALOGUE_FEEDS = new Set([
  'worthsaving',
  'hfmeta',
  'family',
  'pings',
  'opentrackr',
  'daily-dump',
  'repack',
]);

const RESERVED_OPERATOR_NAMES = new Set([
  'swarm finder',
  'original swarm finder',
  'chloe (original swarm finder)',
]);

const RESERVED_SIGNER_IDS = new Set([
  'root-1',
  'swarm-finder-root',
  'swarm-finder-release',
  'swarm-finder-dump',
  'chloe-root',
]);

export function validateOperatorIdentity({
  operator,
  origin,
  signerId = null,
  canonicalOrigin = CANONICAL_ORIGIN,
  reservedSignerIds = RESERVED_SIGNER_IDS,
} = {}) {
  const cleanOp = typeof operator === 'string' ? operator.trim() : '';
  if (!cleanOp) {
    throw new Error('Independent publisher requires --operator with your own operator identity.');
  }
  if (RESERVED_OPERATOR_NAMES.has(cleanOp.toLowerCase())) {
    throw new Error(`Operator name "${cleanOp}" is reserved for the original project; publish under your own identity.`);
  }
  const normOrigin = normaliseOrigin(origin);
  if (!normOrigin) {
    throw new Error('Independent publisher requires a valid --origin URL.');
  }
  const normCanonical = normaliseOrigin(canonicalOrigin);
  if (normCanonical && normOrigin === normCanonical) {
    throw new Error(`Independent publisher must use its own origin, not the canonical origin (${normCanonical}).`);
  }
  if (signerId != null && String(signerId).trim()) {
    const cleanSigner = String(signerId).trim();
    const reserved = reservedSignerIds instanceof Set ? reservedSignerIds : new Set(reservedSignerIds);
    if (reserved.has(cleanSigner.toLowerCase()) || reserved.has(cleanSigner)) {
      throw new Error(`Signer ID "${cleanSigner}" belongs to the original project; independent operators must use their own signing key.`);
    }
  }
  return { operator: cleanOp, origin: normOrigin, signerId: signerId ? String(signerId).trim() : null };
}

export function countHealthyCatalogueSources(feeds) {
  if (!feeds || typeof feeds !== 'object' || Array.isArray(feeds)) {
    return { count: 0, sources: [] };
  }
  const healthy = new Set();
  for (const [rawKey, feed] of Object.entries(feeds)) {
    const key = String(rawKey).trim().toLowerCase();
    if (!key || NON_CATALOGUE_FEEDS.has(key)) continue;
    if (!feed || typeof feed !== 'object') continue;
    if (feed.failed) continue;
    if (!Number.isFinite(feed.fetchedAt) || feed.fetchedAt <= 0) continue;
    if (!Array.isArray(feed.rows) || feed.rows.length === 0) continue;
    const hasModelRow = feed.rows.some(r => r && typeof r === 'object' && (r.repo || r.title));
    if (!hasModelRow) continue;
    healthy.add(key);
  }
  const sources = [...healthy].sort();
  return { count: sources.length, sources };
}

export function parseRetryAfterMs(retryAfter, now = Date.now()) {
  if (retryAfter == null) return null;
  if (typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter >= 0) {
    return Math.round(retryAfter * 1000);
  }
  const raw = String(retryAfter).trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    return Math.round(Number(raw) * 1000);
  }
  const parsed = Date.parse(raw);
  if (Number.isFinite(parsed)) {
    return Math.max(0, parsed - now);
  }
  return null;
}

export function computeBackoffDelayMs({
  attempt = 0,
  retryAfter = null,
  baseMs = 1000,
  maxMs = 60_000,
  now = Date.now(),
  jitterFn = Math.random,
} = {}) {
  const fromHeader = parseRetryAfterMs(retryAfter, now);
  if (fromHeader != null) {
    return Math.min(maxMs, Math.max(0, fromHeader));
  }
  const exp = Math.min(maxMs, baseMs * (2 ** Math.max(0, attempt)));
  const j = typeof jitterFn === 'function' ? jitterFn() : 0.5;
  const clampedJ = Number.isFinite(j) ? Math.min(1, Math.max(0, j)) : 0.5;
  const factor = 0.85 + 0.3 * clampedJ;
  return Math.min(maxMs, Math.max(0, Math.round(exp * factor)));
}

function isRateLimitError(err) {
  if (!err) return false;
  if (err.status === 429 || err.statusCode === 429) return true;
  if (err.response && err.response.status === 429) return true;
  const msg = String(err.message || err);
  return /\b429\b|too many requests|rate[-\s]?limit/i.test(msg);
}

function extractRetryAfter(err) {
  if (!err) return null;
  if (err.retryAfter != null) return err.retryAfter;
  if (err.headers && typeof err.headers.get === 'function') return err.headers.get('retry-after');
  if (err.headers && typeof err.headers === 'object') return err.headers['retry-after'] ?? err.headers['Retry-After'] ?? null;
  if (err.response?.headers && typeof err.response.headers.get === 'function') {
    return err.response.headers.get('retry-after');
  }
  return null;
}

export async function withRetry429(fn, {
  maxRetries = 4,
  baseMs = 1000,
  maxMs = 60_000,
  sleep = ms => new Promise(r => setTimeout(r, ms)),
  nowFn = Date.now,
  jitterFn = Math.random,
  onRetry = null,
} = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (!isRateLimitError(err) || attempt >= maxRetries) {
        throw err;
      }
      const retryAfter = extractRetryAfter(err);
      const delayMs = computeBackoffDelayMs({
        attempt,
        retryAfter,
        baseMs,
        maxMs,
        now: nowFn(),
        jitterFn,
      });
      if (typeof onRetry === 'function') {
        onRetry({ attempt: attempt + 1, delayMs, retryAfter, error: err });
      }
      await sleep(delayMs);
      attempt += 1;
    }
  }
}

export function detectMassDrop({
  nextModels,
  prevModels,
  maxDropRatio = DEFAULT_MAX_DROP_RATIO,
  allowDrop = false,
}) {
  if (!Number.isFinite(prevModels) || prevModels <= 0) {
    return { dropped: false, ratio: 0, prevModels: prevModels || 0, nextModels, threshold: maxDropRatio };
  }
  const ratio = (prevModels - nextModels) / prevModels;
  const dropped = !allowDrop && ratio > maxDropRatio;
  return {
    dropped,
    ratio: Number(ratio.toFixed(4)),
    prevModels,
    nextModels,
    threshold: maxDropRatio,
  };
}

export function verifyMirrorOutput(mirrorDir) {
  const errors = [];
  const required = ['index.html', 'status.json', 'recovery.txt', join('owners', 'index.html')];
  for (const rel of required) {
    const p = join(mirrorDir, rel);
    if (!existsSync(p) || statSync(p).size === 0) {
      errors.push(`Missing or empty required artefact: ${rel}`);
    }
  }
  if (errors.length) return { ok: false, errors, models: 0, swarms: 0, magnetsFound: 0 };

  let status;
  try {
    status = JSON.parse(readFileSync(join(mirrorDir, 'status.json'), 'utf8'));
  } catch (err) {
    errors.push(`Invalid status.json: ${err.message}`);
    return { ok: false, errors, models: 0, swarms: 0, magnetsFound: 0 };
  }
  if (status.edition !== 'offline-read-only') {
    errors.push(`Unexpected mirror edition in status.json: ${status.edition}`);
  }
  if (!Number.isFinite(status.models) || status.models <= 0) {
    errors.push('Mirror status.json reports zero models.');
  }
  if (!Number.isFinite(status.swarms) || status.swarms < 0) {
    errors.push('Mirror status.json reports invalid swarm count.');
  }

  const indexHtml = readFileSync(join(mirrorDir, 'index.html'), 'utf8');
  if (!indexHtml.includes('id="q"') || !indexHtml.includes('<script>')) {
    errors.push('index.html is missing embedded local search controls or script.');
  }
  const magnetMatches = indexHtml.match(/magnet:\?xt=urn:btih:[a-fA-F0-9]{40}/g) || [];
  if (status.swarms > 0 && magnetMatches.length === 0) {
    errors.push('index.html contains no usable magnet links despite non-zero swarm count.');
  }

  const ownersIndex = readFileSync(join(mirrorDir, 'owners', 'index.html'), 'utf8');
  const ownerLinks = [...ownersIndex.matchAll(/href="\.\/([^"]+\.html)"/g)].map(m => m[1]);
  if (ownerLinks.length === 0) {
    errors.push('owners/index.html contains no owner page links.');
  } else {
    const sampleFile = join(mirrorDir, 'owners', ownerLinks[0]);
    if (!existsSync(sampleFile) || statSync(sampleFile).size === 0) {
      errors.push(`Linked owner page missing: owners/${ownerLinks[0]}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    models: status.models || 0,
    swarms: status.swarms || 0,
    magnetsFound: magnetMatches.length,
  };
}

function readLatestMeta(outRoot) {
  const metaPath = join(outRoot, 'latest.json');
  if (!existsSync(metaPath)) return null;
  try {
    return JSON.parse(readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

function readCurrentGenerationId(outRoot) {
  const latestLink = join(outRoot, 'latest');
  if (existsSync(latestLink)) {
    try {
      const st = lstatSync(latestLink);
      if (st.isSymbolicLink()) {
        const target = readlinkSync(latestLink);
        const parts = target.split('/').filter(Boolean);
        return parts[parts.length - 1] || null;
      }
    } catch {
      // Fall back to latest.json
    }
  }
  return readLatestMeta(outRoot)?.current || null;
}

export function listGenerations(outRoot) {
  const gensDir = join(outRoot, 'generations');
  if (!existsSync(gensDir)) return [];
  return readdirSync(gensDir)
    .filter(name => {
      try {
        return statSync(join(gensDir, name)).isDirectory();
      } catch {
        return false;
      }
    })
    .sort();
}

function atomicSwapLatest(outRoot, generationId) {
  const tmpLink = join(outRoot, `.latest.tmp-${process.pid}-${Date.now()}`);
  const latestLink = join(outRoot, 'latest');
  symlinkSync(join('generations', generationId), tmpLink);
  renameSync(tmpLink, latestLink);
}

export function pruneGenerations(outRoot, retainCount = DEFAULT_RETAIN_GENERATIONS) {
  const keepMin = Math.max(DEFAULT_RETAIN_GENERATIONS, Number(retainCount) || DEFAULT_RETAIN_GENERATIONS);
  const gens = listGenerations(outRoot);
  if (gens.length <= keepMin) return gens;
  const current = readCurrentGenerationId(outRoot);
  const meta = readLatestMeta(outRoot);
  const protectedIds = new Set([current, meta?.previous].filter(Boolean));
  const keepSet = new Set(gens.slice(-keepMin));
  for (const id of protectedIds) {
    if (gens.includes(id)) keepSet.add(id);
  }
  for (const id of gens) {
    if (!keepSet.has(id)) {
      rmSync(join(outRoot, 'generations', id), { recursive: true, force: true });
    }
  }
  return listGenerations(outRoot);
}

export function rollbackMirror(outRoot, targetGenerationId = null) {
  const root = resolve(outRoot);
  const gens = listGenerations(root);
  if (gens.length === 0) {
    throw new Error('No published generations available for rollback.');
  }
  const current = readCurrentGenerationId(root);
  const meta = readLatestMeta(root);
  let target = targetGenerationId;
  if (!target) {
    if (meta?.previous && gens.includes(meta.previous) && meta.previous !== current) {
      target = meta.previous;
    } else {
      const candidates = gens.filter(g => g !== current);
      target = candidates[candidates.length - 1] || null;
    }
  }
  if (!target || !gens.includes(target)) {
    throw new Error(`Rollback target generation not found: ${target || '(none available)'}`);
  }
  const targetDir = join(root, 'generations', target);
  const check = verifyMirrorOutput(targetDir);
  if (!check.ok) {
    throw new Error(`Rollback target "${target}" failed verification: ${check.errors.join('; ')}`);
  }
  atomicSwapLatest(root, target);
  const nextMeta = {
    ...(meta || {}),
    current: target,
    previous: current && current !== target ? current : (meta?.previous || null),
    rolledBackAt: new Date().toISOString(),
    models: check.models,
    swarms: check.swarms,
  };
  writeFileSync(join(root, 'latest.json'), JSON.stringify(nextMeta, null, 2) + '\n', 'utf8');
  return { current: target, previous: nextMeta.previous, models: check.models, swarms: check.swarms };
}

function readSnapshotFile(path) {
  const buf = readFileSync(path);
  const isGz = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  return JSON.parse(isGz ? gunzipSync(buf).toString('utf8') : buf.toString('utf8'));
}

function defaultGenerationId(now) {
  const iso = new Date(now).toISOString().replace(/[:.]/g, '-');
  return `gen-${iso}`;
}

export async function publishMirror(opts = {}) {
  const now = opts.now ?? Date.now();
  const outRoot = resolve(opts.outRoot || opts.out || '');
  if (!opts.outRoot && !opts.out) {
    throw new Error('publishMirror requires --out <dir>.');
  }
  const identity = validateOperatorIdentity({
    operator: opts.operator,
    origin: opts.origin,
    signerId: opts.signerId,
    canonicalOrigin: opts.canonicalOrigin || CANONICAL_ORIGIN,
  });

  const minHealthySources = opts.minHealthySources ?? MIN_HEALTHY_SOURCES;
  const maxDropRatio = opts.maxDropRatio ?? DEFAULT_MAX_DROP_RATIO;
  const retain = Math.max(DEFAULT_RETAIN_GENERATIONS, opts.retain ?? DEFAULT_RETAIN_GENERATIONS);
  const generationId = opts.generationId || defaultGenerationId(now);

  mkdirSync(join(outRoot, 'generations'), { recursive: true });
  const priorGenId = readCurrentGenerationId(outRoot);
  const priorLatestDir = join(outRoot, 'latest');

  let priorModels = 0;
  if (existsSync(join(priorLatestDir, 'status.json'))) {
    try {
      const prevStatus = JSON.parse(readFileSync(join(priorLatestDir, 'status.json'), 'utf8'));
      if (Number.isFinite(prevStatus.models)) priorModels = prevStatus.models;
    } catch {
      // Ignore unreadable prior status
    }
  }

  // Cold-start builds intentionally pass an empty prior map ({}).
  let priorFeeds = {};
  let mode = 'cold-start';
  if (!opts.coldStart) {
    const priorPath = opts.priorSnapshot || (existsSync(join(priorLatestDir, 'catalog.json.gz'))
      ? join(priorLatestDir, 'catalog.json.gz')
      : null);
    if (priorPath && existsSync(priorPath)) {
      priorFeeds = readSnapshotFile(priorPath);
      mode = 'incremental';
    }
  }

  const collectFn = opts.collectFeeds || (async prev => refresh(prev));
  let feeds;
  if (opts.inputSnapshot) {
    feeds = readSnapshotFile(opts.inputSnapshot);
  } else {
    feeds = await withRetry429(
      attempt => collectFn(priorFeeds, attempt),
      {
        maxRetries: opts.maxRetries ?? 4,
        baseMs: opts.backoffBaseMs ?? 1000,
        maxMs: opts.backoffMaxMs ?? 60_000,
        sleep: opts.sleep,
        nowFn: () => now,
        jitterFn: opts.jitterFn,
        onRetry: opts.onRetry,
      },
    );
  }

  const sourceHealth = countHealthyCatalogueSources(feeds);
  if (sourceHealth.count < minHealthySources) {
    return {
      published: false,
      action: 'rejected',
      mode,
      reason: `Only ${sourceHealth.count} healthy distinct catalogue source(s) (${sourceHealth.sources.join(', ') || 'none'}); minimum required is ${minHealthySources}.`,
      healthySources: sourceHealth,
      priorGeneration: priorGenId,
    };
  }

  const stagingRoot = join(outRoot, '.staging', `${generationId}-${process.pid}`);
  const stagedCatalog = join(stagingRoot, 'catalog.json.gz');
  const stagedSite = join(stagingRoot, 'site');
  mkdirSync(stagingRoot, { recursive: true });

  try {
    const gz = gzipSync(JSON.stringify(feeds));
    writeFileSync(stagedCatalog, gz);

    const { status } = buildMirror(stagedCatalog, stagedSite, {
      now,
      origin: identity.origin,
      dumpMagnet: opts.dumpMagnet,
      dumpUrl: opts.dumpUrl,
      mirrors: opts.mirrors,
      sourceArchive: Boolean(opts.sourceArchive),
      manifest: Boolean(opts.manifest),
      publisher: identity.operator,
      sequence: opts.sequence,
      parentReleaseDigest: opts.parentReleaseDigest,
      codeChanged: opts.codeChanged,
      dataChanged: opts.dataChanged,
    });

    const drop = detectMassDrop({
      nextModels: status.models,
      prevModels: priorModels,
      maxDropRatio,
      allowDrop: Boolean(opts.allowDrop),
    });

    if (drop.dropped) {
      const qDir = join(outRoot, 'quarantine', generationId);
      mkdirSync(qDir, { recursive: true });
      copyFileSync(stagedCatalog, join(qDir, 'catalog.json.gz'));
      const record = {
        generationId,
        quarantinedAt: new Date(now).toISOString(),
        reason: `Model count dropped by ${Math.round(drop.ratio * 100)}% (${drop.prevModels} -> ${drop.nextModels}), exceeding ${Math.round(drop.threshold * 100)}% threshold.`,
        drop,
        healthySources: sourceHealth,
        operator: identity.operator,
        origin: identity.origin,
        priorGeneration: priorGenId,
      };
      writeFileSync(join(qDir, 'quarantine.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');
      rmSync(stagingRoot, { recursive: true, force: true });
      return {
        published: false,
        action: 'quarantined',
        mode,
        reason: record.reason,
        quarantineDir: qDir,
        drop,
        healthySources: sourceHealth,
        priorGeneration: priorGenId,
      };
    }

    const verify = verifyMirrorOutput(stagedSite);
    if (!verify.ok) {
      const qDir = join(outRoot, 'quarantine', generationId);
      mkdirSync(qDir, { recursive: true });
      copyFileSync(stagedCatalog, join(qDir, 'catalog.json.gz'));
      const record = {
        generationId,
        quarantinedAt: new Date(now).toISOString(),
        reason: `Mirror verification failed: ${verify.errors.join('; ')}`,
        verify,
        healthySources: sourceHealth,
        priorGeneration: priorGenId,
      };
      writeFileSync(join(qDir, 'quarantine.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');
      rmSync(stagingRoot, { recursive: true, force: true });
      return {
        published: false,
        action: 'quarantined',
        mode,
        reason: record.reason,
        quarantineDir: qDir,
        verify,
        healthySources: sourceHealth,
        priorGeneration: priorGenId,
      };
    }

    // Keep the compressed snapshot inside the generation so subsequent incremental runs can read it.
    copyFileSync(stagedCatalog, join(stagedSite, 'catalog.json.gz'));

    const genDir = join(outRoot, 'generations', generationId);
    if (existsSync(genDir)) {
      rmSync(genDir, { recursive: true, force: true });
    }
    renameSync(stagedSite, genDir);
    rmSync(stagingRoot, { recursive: true, force: true });

    atomicSwapLatest(outRoot, generationId);
    const meta = {
      current: generationId,
      previous: priorGenId && priorGenId !== generationId ? priorGenId : (readLatestMeta(outRoot)?.previous || null),
      updatedAt: new Date(now).toISOString(),
      mode,
      operator: identity.operator,
      origin: identity.origin,
      signerId: identity.signerId,
      models: status.models,
      swarms: status.swarms,
      healthySources: sourceHealth.sources,
    };
    writeFileSync(join(outRoot, 'latest.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');

    const retainedGenerations = pruneGenerations(outRoot, retain);
    return {
      published: true,
      action: 'published',
      mode,
      generationId,
      generationDir: genDir,
      status,
      verify,
      healthySources: sourceHealth,
      retainedGenerations,
      priorGeneration: priorGenId,
    };
  } catch (err) {
    rmSync(stagingRoot, { recursive: true, force: true });
    throw err;
  }
}

export function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opts.outRoot = argv[++i];
    else if (a === '--origin') opts.origin = argv[++i];
    else if (a === '--operator') opts.operator = argv[++i];
    else if (a === '--signer-id') opts.signerId = argv[++i];
    else if (a === '--prior') opts.priorSnapshot = argv[++i];
    else if (a === '--input') opts.inputSnapshot = argv[++i];
    else if (a === '--cold-start') opts.coldStart = true;
    else if (a === '--allow-drop') opts.allowDrop = true;
    else if (a === '--max-drop') opts.maxDropRatio = Number(argv[++i]);
    else if (a === '--retain') opts.retain = Number(argv[++i]);
    else if (a === '--dump-magnet') opts.dumpMagnet = argv[++i];
    else if (a === '--dump-url') opts.dumpUrl = argv[++i];
    else if (a === '--mirrors') opts.mirrors = argv[++i];
    else if (a === '--source-archive') opts.sourceArchive = true;
    else if (a === '--manifest') opts.manifest = true;
    else if (a === '--generation-id') opts.generationId = argv[++i];
    else if (a === '--rollback') {
      opts.rollback = true;
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        opts.rollbackTarget = argv[++i];
      }
    } else if (a.startsWith('--')) {
      throw new Error(`Unknown flag: ${a}`);
    } else {
      throw new Error(`Unexpected positional argument: ${a}`);
    }
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    try {
      const opts = parseCliArgs(process.argv.slice(2));
      if (opts.rollback) {
        if (!opts.outRoot) throw new Error('Rollback requires --out <dir>.');
        const res = rollbackMirror(opts.outRoot, opts.rollbackTarget || null);
        console.log(`Rolled back latest to ${res.current} (${res.models} models, ${res.swarms} swarms).`);
        process.exit(0);
      }
      const res = await publishMirror(opts);
      if (res.published) {
        console.log(`Published ${res.generationId} (${res.mode}): ${res.status.models} models, ${res.status.swarms} swarms, ${res.healthySources.count} healthy sources.`);
        process.exit(0);
      }
      console.error(`Mirror publish ${res.action}: ${res.reason}`);
      process.exit(res.action === 'quarantined' ? 2 : 1);
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  })();
}
