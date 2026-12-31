// One independent daily collection, reconciliation and publication cycle.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import {
  acquireCollectionLock, releaseCollectionLock, runCollection, seedLedgerFromSnapshot,
  writeJsonAtomic, extractListingIdentity, sanitiseListingRow, BOOKKEEPING_FEEDS,
} from './collection-ledger.mjs';
import { createDailySources, DailyTransport, DAILY_SOURCE_IDS } from './daily-sources.mjs';
import { LocalEditionStore } from './storage/local-edition-store.mjs';
import { storedJsonPath, readStoredJson, writeCompressedJson } from './storage/compressed-json.mjs';
import { reusePreviousEditionFiles } from './storage/shared-edition.mjs';
import { refreshDailyWorthSaving, enforceWorthSavingGates } from './daily-worth-saving.mjs';
import { buildEdition, buildRecoveryPackage } from './edition.mjs';
import { sha256File, writeFailureReport } from './publication-gate.mjs';

const dayOf = ms => new Date(ms).toISOString().slice(0, 10);
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));

export function readSnapshot(path) {
  const raw = readFileSync(path);
  return JSON.parse((raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('utf8'));
}

const privateJson = writeJsonAtomic;

function verifiedFile(dir, manifest, name) {
  const path = join(dir, name);
  if (!manifest.digests?.[name] || sha256File(path) !== manifest.digests[name]) {
    throw new Error(`Current edition integrity check failed: ${name}`);
  }
  return path;
}

export async function runDailyPipeline({
  root, storePath = null, snapshotPath = null, fetchImpl,
  clock = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)),
  paceMs = 100, maxConcurrency = 4, discoveryLimit = 16,
  maxAttempts = 3, maxDurationMs = 2 * 60 * 60 * 1000,
  generateModelHtmlPages = true, mode = 'simulated', refreshWorthSaving = true,
  allowUnknownTrackerMeasurements = false,
} = {}) {
  if (!root) throw new Error('root directory is required');
  if (typeof fetchImpl !== 'function') throw new Error('fetch implementation is required');
  root = resolve(root);
  const state = join(root, 'collection');
  const storeDir = storePath ? resolve(storePath) : join(root, 'store');
  const within = (parent, child) => {
    const rel = relative(parent, child);
    return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !rel.startsWith(sep));
  };
  if (within(storeDir, state)) throw new Error('Private collection state must be outside the edition store');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const lockPath = join(state, 'daily.lock');
  const lock = acquireCollectionLock(lockPath);
  if (!lock.acquired) return { status: 'locked', published: false };

  const heartbeat = setInterval(() => {
    try {
      const current = readJson(lockPath);
      if (current.ownerId === lock.ownerId) {
        writeJsonAtomic(lockPath, { ...current, expiresAt: Date.now() + 30 * 60 * 1000 });
      }
    } catch { /* A later check below prevents publishing without ownership. */ }
  }, 60000);
  heartbeat.unref();

  let store = null;
  let windowId = dayOf(clock());
  let editionId = null;
  let windowStatePath = null;
  let windowState = null;
  let transport = null;

  function reject(reason, ledger = null, status = 'rejected') {
    const now = clock();
    const failures = [{ name: 'daily_collection', detail: reason }];
    const reportPath = writeFailureReport(join(storeDir, 'reports'), {
      status, failures, quarantineReasons: [],
      unresolvedRecords: ledger?.unresolved || [], metrics: {},
    }, { editionId, windowId, now });
    store.recordFailedAttempt({ windowId, editionId, reason, reportPath, now });
    return { status, published: false, windowId, editionId, reason, reportPath };
  }

  try {
    const pointerPath = join(storeDir, 'current.json');
    if (existsSync(pointerPath)) readJson(pointerPath); // Never replace a corrupt pointer.
    store = new LocalEditionStore(storeDir);
    const pointer = existsSync(pointerPath) ? readJson(pointerPath) : null;
    if (pointer?.currentEditionId && !store.getCurrentEditionDir()) {
      throw new Error('Current edition pointer refers to a missing edition');
    }

    const windowDir = join(state, 'windows', windowId);
    mkdirSync(windowDir, { recursive: true });
    windowStatePath = join(windowDir, 'state.json');
    windowState = existsSync(windowStatePath) ? readJson(windowStatePath) :
      { windowId, attempts: 0, publishedEditionId: null, invalidate: [] };

    if (pointer?.lastAttempt?.ok && pointer.lastAttempt.windowId === windowId && pointer.completeness === 'complete') {
      return { status: 'already_published', published: false, windowId, editionId: pointer.currentEditionId };
    }
    if (windowState.publishedEditionId ||
        (windowState.pendingEditionId && pointer?.history?.includes(windowState.pendingEditionId))) {
      return { status: 'already_published', published: false, windowId,
        editionId: windowState.publishedEditionId || windowState.pendingEditionId };
    }
    if (windowState.attempts >= maxAttempts) {
      return { status: 'retry_limit', published: false, windowId, attempts: windowState.attempts };
    }

    let previousFeeds;
    let previousHistory = null;
    const currentDir = store.getCurrentEditionDir();
    if (currentDir) {
      const manifest = readJson(join(currentDir, 'manifest.json'));
      previousFeeds = readSnapshot(verifiedFile(currentDir, manifest, 'exports/snapshot.json.gz'));
      previousHistory = readJson(verifiedFile(currentDir, manifest, 'data/history.json'));
    } else {
      if (!snapshotPath) throw new Error('Initial collection requires a saved snapshot');
      previousFeeds = readSnapshot(resolve(snapshotPath));
    }

    for (const [id, feed] of Object.entries(previousFeeds)) {
      if (feed && Array.isArray(feed.rows) && feed.rows.length &&
          !DAILY_SOURCE_IDS.includes(id) && id !== 'opentrackr' && !BOOKKEEPING_FEEDS.has(id)) {
        throw new Error(`No daily collection adapter exists for saved source ${id}`);
      }
    }

    const ledgerDir = join(state, 'ledgers');
    mkdirSync(ledgerDir, { recursive: true });
    const currentLedgerPath = pointer?.currentEditionId ? join(ledgerDir, `${pointer.currentEditionId}.json`) : null;
    let previousLedger = currentLedgerPath && storedJsonPath(currentLedgerPath)
      ? readStoredJson(currentLedgerPath) : seedLedgerFromSnapshot(previousFeeds, { now: clock() });

    // A rollback changes what is served, but must not erase knowledge of listings
    // discovered by a later published edition.
    for (const id of pointer?.history || []) {
      if (id === pointer.currentEditionId) continue;
      const path = join(ledgerDir, `${id}.json`);
      if (!storedJsonPath(path)) continue;
      const later = readStoredJson(path);
      for (const [key, rec] of Object.entries(later.records || {})) {
        if (!previousLedger.records[key] && !previousLedger.tombstones?.[key]) {
          if (key !== '__proto__') previousLedger.records[key] = rec;
        }
      }
      previousLedger.tombstones = { ...(later.tombstones || {}), ...(previousLedger.tombstones || {}) };
    }

    // Carry forward discoveries recorded by rejected runs in earlier windows.
    const pendingPath = join(state, 'pending-discoveries.json');
    if (existsSync(pendingPath)) {
      const pending = readJson(pendingPath);
      for (const [key, rec] of Object.entries(pending)) {
        if (key !== '__proto__' && !previousLedger.records[key] && !previousLedger.tombstones?.[key]) {
          previousLedger.records[key] = rec;
        }
      }
    }

    windowState.attempts++;
    const attemptId = `${windowId}-${windowState.attempts}-${randomUUID().slice(0, 8)}`;
    editionId = `ed-${attemptId}`;
    privateJson(windowStatePath, windowState);

    transport = new DailyTransport({
      fetchImpl, cacheDir: join(windowDir, 'responses'), clock, sleep, paceMs, maxDurationMs, compressCache: true,
    });
    if (windowState.invalidate?.length) {
      transport.invalidate(windowState.invalidate);
      windowState.invalidate = [];
      privateJson(windowStatePath, windowState);
    }

    const adapters = createDailySources({ previousLedger, previousFeeds, transport, maxConcurrency, discoveryLimit });
    const observed = new Map();
    const discoveryErrors = [];
    const remember = (site, rows) => {
      for (const row of rows || []) observed.set(extractListingIdentity(site, row), row);
    };
    const sources = adapters.sources.map(src => ({
      ...src,
      async fetchBulk() {
        const value = await src.fetchBulk();
        remember(src.id, value.rows);
        return value;
      },
      ...(src.discoverNew ? {
        async discoverNew(ctx) {
          try {
            const value = await src.discoverNew(ctx);
            remember(src.id, value.rows);
            return value;
          } catch (e) {
            discoveryErrors.push({ site: src.id, reason: String(e.message || e) });
            throw e;
          }
        },
      } : {}),
    }));

    // A fresh reconciliation state lets same-day retries recheck failed sources.
    // The transport cache retains successful responses from interrupted runs.
    const result = await runCollection({
      windowId, previousLedger, sources, trackerAdapter: adapters.trackerAdapter,
      allowUnknownTrackerMeasurements,
      stateDir: join(windowDir, 'attempts', attemptId), compressCheckpoints: true,
      maxConcurrency, paceMs: 0, maxRetries: 0, clock, sleep,
    });
    if (result.status !== 'completed') throw new Error(result.error || `Collection ended with ${result.status}`);

    const { ledger, feeds } = result;
    ledger.collectionMode = mode;

    function unresolved(site, id, reason) {
      ledger.unresolved.push({ id, site, repo: null, reason, attempts: 1 });
    }
    for (const e of discoveryErrors) unresolved(e.site, `discovery:${e.site}`, `Discovery failed: ${e.reason}`);

    // runCollection writes its processing time onto rows. Restore the actual
    // response time, including when a resumed run reads a cached response.
    const requiredObservation = new Set(['openface', 'nostrface', 'aiseedbank', 'drforbin']);
    const tracker = new Map((feeds.opentrackr?.rows || []).map(r => [r.infohash, r]));
    for (const rec of Object.values(ledger.records)) {
      const original = observed.get(rec.id);
      if (!original) continue;
      const fetchedAt = Number.isFinite(original.fetchedAt) ? original.fetchedAt :
        (original.curated ? null : rec.successfulCheckAt);
      let observedAt = Number.isFinite(original.observedAt) ? original.observedAt : null;
      if (observedAt === null && !requiredObservation.has(rec.site)) observedAt = fetchedAt;
      rec.row = { ...rec.row, fetchedAt, observedAt };
      if (original.curated) delete rec.row.curated;
      rec.originalMeasurementAt = observedAt;
      if (rec.site !== 'mistral' && !original.curated && Number.isFinite(fetchedAt)) {
        rec.successfulCheckAt = fetchedAt;
      } else if (original.curated) {
        rec.successfulCheckAt = previousLedger.records[rec.id]?.successfulCheckAt ?? fetchedAt;
      }
      if (rec.site === 'drforbin' && rec.row.infohash) {
        const hit = tracker.get(rec.row.infohash.toLowerCase());
        if (hit) {
          rec.row.seeders = hit.seeders;
          rec.row.leechers = hit.leechers;
          rec.row.completed = hit.completed;
          rec.row.observedAt = hit.observedAt;
          rec.row.seedersSource = 'opentrackr';
          rec.originalMeasurementAt = hit.observedAt;
          if (!String(rec.row.note || '').includes('seeders per opentrackr')) {
            rec.row.note += '; seeders per opentrackr scrape, the one tracker in its magnet that answers HTTP scrape';
          }
        }
      }
    }
    for (const row of feeds.opentrackr.rows) {
      row.fetchedAt = row.observedAt;
      row.url = 'https://opentrackr.org/';
      row.seedersSource = 'opentrackr';
    }
    for (const id of DAILY_SOURCE_IDS) {
      feeds[id].rows = Object.values(ledger.records).filter(r => r.site === id).map(r => r.row);
      const times = feeds[id].rows.filter(r => r.fetchedAt != null).map(r => r.fetchedAt);
      if (id === 'mistral') {
        feeds[id].fetchedAt = null;
        feeds[id].attemptedAt = null;
      } else if (feeds[id].fetchedAt != null && times.length) {
        feeds[id].fetchedAt = Math.max(...times);
      }
      ledger.sourceStatus[id].fetchedAt = feeds[id].fetchedAt;
    }

    // Optional saved content remains dated exactly as before.
    for (const id of BOOKKEEPING_FEEDS) {
      if (!previousFeeds[id]) continue;
      const old = structuredClone(previousFeeds[id]);
      if (Array.isArray(old.rows)) {
        old.rows = old.rows.map(row => {
          if (!row?.gated) return row;
          const safe = sanitiseListingRow(id, row);
          delete safe.infohashV2;
          delete safe.torrentUrl;
          return safe;
        });
      }
      feeds[id] = old;
    }

    // Until now a vanished listing has blocked publication. Retain any newly
    // discovered identities so the next daily window also checks them.
    const pending = {};
    for (const [key, rec] of Object.entries(ledger.records)) {
      if (!previousLedger.records[key] && rec.site !== 'opentrackr' && key !== '__proto__') pending[key] = rec;
    }

    const failedSources = new Set();
    for (const s of Object.values(ledger.sourceStatus)) if (!s.ok) failedSources.add(s.id);
    for (const u of ledger.unresolved) failedSources.add(u.site);
    for (const d of ledger.duplicateIdentities) failedSources.add(d.site);

    if (dayOf(clock()) !== windowId) {
      return reject('Collection crossed into another UTC day; the next window must check the catalogue again', ledger);
    }
    if (transport.interrupted) {
      const out = reject('Collection reached its time budget; saved responses can be reused on retry', ledger, 'interrupted');
      privateJson(pendingPath, { ...(existsSync(pendingPath) ? readJson(pendingPath) : {}), ...pending });
      return out;
    }
    if (ledger.completeness !== 'complete' || ledger.unresolved.length || failedSources.size) {
      ledger.completeness = 'partial';
      if (failedSources.size) windowState.invalidate = [...failedSources];
      else windowState.invalidate = [...DAILY_SOURCE_IDS];
      privateJson(windowStatePath, windowState);
      privateJson(pendingPath, { ...(existsSync(pendingPath) ? readJson(pendingPath) : {}), ...pending });
      return reject(`Collection incomplete: ${ledger.unresolved.length} unresolved record(s); failed source(s): ${[...failedSources].join(', ') || 'none'}`, ledger);
    }

    // Optional picks are fetched only after every required source has passed.
    // Their failure retains saved picks and does not block the catalogue.
    if (refreshWorthSaving) {
      try {
        feeds.worthsaving = await refreshDailyWorthSaving({
          previous: feeds.worthsaving || {}, feeds, transport, clock,
        });
      } catch {
        if (feeds.worthsaving) {
          const old = feeds.worthsaving;
          const oldRows = Array.isArray(old.rows) ? old.rows : [];
          feeds.worthsaving = {
            ...old, dailyRefresh: true, attemptedAt: clock(), failed: true, partial: true,
            retained: oldRows.length > 0, retainedAt: oldRows.length ? clock() : null,
            state: oldRows.length ? 'retained' : 'unavailable',
            sectionsMeta: Object.fromEntries(['historic', 'ranking', 'needs'].map(section => {
              const present = oldRows.some(r => r.section === section);
              return [section, {
                state: present ? 'retained' : 'unavailable',
                observedAt: old.sectionsMeta?.[section] ? old.sectionsMeta[section].observedAt ?? null :
                  old.observedAt ?? old.fetchedAt ?? null,
                retainedAt: present ? clock() : null,
              }];
            })),
          };
        }
      }
    }
    if (feeds.worthsaving) feeds.worthsaving = enforceWorthSavingGates(feeds.worthsaving, feeds);
    if (dayOf(clock()) !== windowId) {
      return reject('Collection crossed into another UTC day; the next window must check the catalogue again', ledger);
    }

    const stage = join(state, 'staging', editionId);
    buildEdition({
      feeds, outDir: stage, editionId, completeness: 'complete', now: clock(),
      lastCollectionAttemptAt: ledger.collectionAttemptAt,
      previousHistory, generateModelHtmlPages,
    });
    const previousDirs = [pointer?.currentEditionId, pointer?.previousEditionId]
      .filter(Boolean).map(id => store.getEditionDir(id));
    reusePreviousEditionFiles(stage, previousDirs);
    store.stageEdition(editionId, stage, { shareImmutableFiles: true });
    writeCompressedJson(join(ledgerDir, `${editionId}.json`), ledger);
    windowState.pendingEditionId = editionId;
    privateJson(windowStatePath, windowState);

    if (readJson(lockPath).ownerId !== lock.ownerId) throw new Error('Daily collection lock ownership changed');
    const pub = store.publishEdition({ editionId, candidateLedger: ledger, previousLedger, allowPartialLegacy: false, now: clock() });
    if (!pub.published) {
      privateJson(pendingPath, { ...(existsSync(pendingPath) ? readJson(pendingPath) : {}), ...pending });
      windowState.invalidate = pub.status === 'quarantined' ? [] : [...DAILY_SOURCE_IDS, 'opentrackr'];
      // Quarantined editions need human review; do not automatically publish a
      // later repetition against an older inventory during the same window.
      if (pub.status === 'quarantined') windowState.attempts = maxAttempts;
      privateJson(windowStatePath, windowState);
      return { status: pub.status, published: false, windowId, editionId, reportPath: pub.reportPath,
        failures: pub.validation.failures, quarantineReasons: pub.validation.quarantineReasons };
    }

    windowState.publishedEditionId = editionId;
    privateJson(windowStatePath, windowState);
    privateJson(pendingPath, {});
    const out = {
      status: 'published', published: true, windowId, editionId, mode,
      requests: transport.requests, cachedResponses: transport.cacheHits,
    };
    try {
      const recovery = join(state, 'recovery', editionId);
      buildRecoveryPackage(store.getEditionDir(editionId), recovery);
      out.recoveryDir = recovery;
    } catch (e) {
      out.recoveryError = String(e.message || e);
    }
    return out;
  } catch (e) {
    const reason = String(e.message || e);
    // If publication already switched the pointer, do not mark that edition as failed.
    try {
      if (store && existsSync(store.pointerPath)) {
        const p = readJson(store.pointerPath);
        if (editionId && p.currentEditionId === editionId) {
          return { status: 'published', published: true, windowId, editionId, warning: reason };
        }
      }
      if (store) {
        if (transport && !transport.interrupted && windowState) {
          windowState.invalidate = [...DAILY_SOURCE_IDS, 'opentrackr'];
          privateJson(windowStatePath, windowState);
        }
        return reject(reason);
      }
    } catch { /* Preserve the original error if the store itself is corrupt. */ }
    return { status: 'rejected', published: false, windowId, editionId, reason };
  } finally {
    clearInterval(heartbeat);
    releaseCollectionLock(lockPath, lock.ownerId);
  }
}
