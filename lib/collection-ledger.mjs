// Provider-independent durable collection ledger and resumable collector.
// Implements two distinct processes:
//   A. Mandatory reconciliation of every previously known listing identity
//   B. Discovery of new listings and variants within remaining capacity
//
// Never assumes 1 repo = 1 torrent. Preserves original measurement timestamps,
// enforces licence-gate invariants (no direct magnets on gated rows), and tracks
// unresolved records explicitly so the publication gate can block incomplete editions.

import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { storedJsonPath, readStoredJson, writeCompressedJson } from './storage/compressed-json.mjs';

export const RECORD_STATES = Object.freeze({
  CONFIRMED_PRESENT: 'confirmed_present',
  CONFIRMED_CHANGED: 'confirmed_changed',
  AUTHORITATIVELY_REMOVED: 'authoritatively_removed',
  UNRESOLVED: 'unresolved',
});

export const BOOKKEEPING_FEEDS = new Set(['worthsaving', 'hfmeta', 'family', 'pings']);

// Extract a durable, source-specific identity for a listing row.
// Distinguishes repositories, individual packs, quantisations, twins, revisions,
// gated records, and tracker records so one repo can hold many independent identities.
export function extractListingIdentity(site, row) {
  const s = String(site || row?.site || 'unknown').toLowerCase();
  if (s === 'opentrackr') {
    const hash = String(row?.infohash || row?.hash || '').toLowerCase();
    return hash ? `tracker:opentrackr:${hash}` : `tracker:opentrackr:unknown:${row?.repo || ''}`;
  }
  const repo = String(row?.repo || row?.title || '').trim().toLowerCase();
  const hash = String(row?.infohash || '').trim().toLowerCase();
  const quant = String(row?.quantId || row?.quant || '').trim().toLowerCase();
  const spec = String(row?.spec || '').trim().toLowerCase();
  const rev = String(row?.revision || '').trim().toLowerCase();
  const gated = row?.gated ? 'gated' : 'open';

  if (s === 'pirateface') {
    // Pirate Face can have a served pack, additional v1.0/v1.1 packs, quant-specific swarms,
    // or a licence-gated listing with no infohash.
    if (row?.gated) {
      return `listing:pirateface:${repo}:gated:${quant || spec || 'base'}`;
    }
    const variant = quant ? `q:${quant}` : (spec ? `s:${spec}` : (rev ? `r:${rev.slice(0, 12)}` : 'base'));
    const suffix = hash ? `#${hash.slice(0, 12)}` : '';
    return `listing:pirateface:${repo}:${variant}${suffix}`;
  }

  // Other feeds may also list multiple packs/quants/hashes for the same repo.
  const parts = [`listing:${s}:${repo}`];
  if (quant) parts.push(`q:${quant}`);
  if (spec) parts.push(`s:${spec}`);
  if (rev) parts.push(`r:${rev.slice(0, 12)}`);
  if (hash) parts.push(`h:${hash.slice(0, 16)}`);
  if (parts.length === 1) parts.push(gated);
  return parts.join(':');
}

// Normalise a listing row while enforcing invariants:
// - Gated listings must NEVER carry direct magnets or infohashes.
// - Missing/unknown seeder counts remain null, never coerced to 0.
export function sanitiseListingRow(site, row) {
  if (!row || typeof row !== 'object') return null;
  const gated = Boolean(row.gated);
  const seeders = Number.isSafeInteger(row.seeders) && row.seeders >= 0 ? row.seeders : null;
  const leechers = Number.isSafeInteger(row.leechers) && row.leechers >= 0 ? row.leechers : null;
  const out = {
    ...row,
    site: row.site || site,
    seeders,
    leechers,
    gated,
  };
  if (gated) {
    out.magnet = null;
    out.infohash = null;
    if (!out.url && out.repo && out.site === 'pirateface') {
      out.url = `https://pirateface.co/${out.repo}`;
    }
  }
  return out;
}

// Detect whether two snapshots of the same listing changed materially.
export function rowChanged(prev, next) {
  if (!prev || !next) return true;
  const fields = ['infohash', 'magnet', 'seeders', 'leechers', 'sizeBytes', 'quantId', 'spec', 'revision', 'gated', 'license'];
  for (const f of fields) {
    if ((prev[f] ?? null) !== (next[f] ?? null)) return true;
  }
  return false;
}

// Parse HTTP Retry-After header (seconds or HTTP-date) into milliseconds.
export function parseRetryAfterMs(headerValue, now = Date.now()) {
  if (headerValue == null) return null;
  const trimmed = String(headerValue).trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    return Math.max(0, Number(trimmed) * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - now);
  }
  return null;
}

// Atomic JSON write via sibling temp file + rename.
export function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

// Acquire a lease-based lockfile using exclusive O_EXCL creation.
// Prevents duplicate/overlapping collection runs while safely recovering stale leases.
export function acquireCollectionLock(lockPath, { ownerId = randomUUID(), leaseMs = 30 * 60 * 1000, now = Date.now } = {}) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const currentNow = now();
  const payload = JSON.stringify({ ownerId, pid: process.pid, acquiredAt: currentNow, expiresAt: currentNow + leaseMs });

  const tryCreate = () => {
    const fd = openSync(lockPath, 'wx');
    try {
      writeFileSync(fd, payload, 'utf8');
    } finally {
      closeSync(fd);
    }
  };

  try {
    tryCreate();
    return { acquired: true, ownerId, lockPath };
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
    // Check if existing lock is expired.
    try {
      const existing = JSON.parse(readFileSync(lockPath, 'utf8'));
      if (existing && Number.isFinite(existing.expiresAt) && existing.expiresAt <= currentNow) {
        try { unlinkSync(lockPath); } catch { /* raced */ }
        tryCreate();
        return { acquired: true, ownerId, lockPath, recoveredStale: true };
      }
      return { acquired: false, holder: existing, lockPath };
    } catch {
      return { acquired: false, holder: null, lockPath };
    }
  }
}

export function releaseCollectionLock(lockPath, ownerId) {
  if (!existsSync(lockPath)) return false;
  try {
    const existing = JSON.parse(readFileSync(lockPath, 'utf8'));
    if (ownerId && existing?.ownerId && existing.ownerId !== ownerId) return false;
    unlinkSync(lockPath);
    return true;
  } catch {
    return false;
  }
}

// Create a durable ledger seeded from an existing (legacy) snapshot.
// Preserves original timestamps and marks completeness as 'partial' until a full verified sweep passes.
export function seedLedgerFromSnapshot(feeds, { now = Date.now() } = {}) {
  const records = {};
  const tombstones = {};
  const enrichments = {};
  const sourceMeta = {};

  for (const [site, feed] of Object.entries(feeds || {})) {
    if (!feed || typeof feed !== 'object') continue;
    if (BOOKKEEPING_FEEDS.has(site)) {
      enrichments[site] = {
        fetchedAt: feed.fetchedAt ?? null,
        attemptedAt: feed.attemptedAt ?? null,
        count: Array.isArray(feed.rows) ? feed.rows.length : 0,
        failed: Boolean(feed.failed),
      };
      continue;
    }
    const rows = Array.isArray(feed.rows) ? feed.rows : [];
    sourceMeta[site] = {
      fetchedAt: feed.fetchedAt ?? null,
      attemptedAt: feed.attemptedAt ?? null,
      rowCount: rows.length,
      failed: Boolean(feed.failed),
    };
    for (const rawRow of rows) {
      const row = sanitiseListingRow(site, rawRow);
      if (!row) continue;
      const id = extractListingIdentity(site, row);
      const originalMeasurementAt = Number.isFinite(row.observedAt)
        ? row.observedAt
        : (Number.isFinite(row.fetchedAt) ? row.fetchedAt : (Number.isFinite(feed.fetchedAt) ? feed.fetchedAt : null));
      records[id] = {
        id,
        site,
        repo: row.repo || null,
        infohash: row.infohash || null,
        quantId: row.quantId || null,
        spec: row.spec || null,
        revision: row.revision || null,
        gated: Boolean(row.gated),
        required: true,
        state: RECORD_STATES.CONFIRMED_PRESENT,
        collectionAttemptAt: feed.attemptedAt ?? null,
        successfulCheckAt: row.fetchedAt ?? feed.fetchedAt ?? null,
        originalMeasurementAt,
        editionGeneratedAt: null,
        editionPublishedAt: null,
        row,
      };
    }
  }

  return {
    schemaVersion: 1,
    completeness: 'partial',
    seededAt: now,
    lastWindowId: null,
    records,
    tombstones,
    enrichments,
    sourceMeta,
  };
}

// Run a bounded-concurrency worker pool with optional pacing between starts.
export async function runBoundedQueue(items, worker, { maxConcurrency = 4, paceMs = 0, sleep = (ms) => new Promise(r => setTimeout(r, ms)) } = {}) {
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      if (paceMs > 0 && idx > 0) await sleep(paceMs);
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(Math.max(1, maxConcurrency), Math.max(1, items.length)) }, () => next());
  await Promise.all(workers);
  return results;
}

// Execute a single request with retry budget and Retry-After support.
export async function withRetryBudget(fn, {
  maxRetries = 2,
  baseDelayMs = 25,
  clock = Date.now,
  sleep = (ms) => new Promise(r => setTimeout(r, ms)),
  budget = { remaining: 50 },
} = {}) {
  let attempts = 0;
  let lastError = null;
  while (attempts <= maxRetries) {
    attempts++;
    try {
      return { ok: true, value: await fn(attempts), attempts };
    } catch (err) {
      lastError = err;
      const retryable = err?.retryable !== false && (err?.status === 429 || err?.status === 503 || err?.status === 502 || err?.status === 504 || err?.code === 'ETIMEDOUT' || err?.name === 'AbortError' || err?.retryAfter != null);
      if (!retryable || attempts > maxRetries || budget.remaining <= 0) {
        return { ok: false, error: lastError, attempts };
      }
      budget.remaining--;
      const retryAfterMs = parseRetryAfterMs(err?.retryAfter, clock());
      const waitMs = retryAfterMs != null ? retryAfterMs : baseDelayMs * attempts;
      if (waitMs > 0) await sleep(waitMs);
    }
  }
  return { ok: false, error: lastError, attempts };
}

/**
 * Resumable, idempotent, two-phase collection runner.
 *
 * Process A: Mandatory reconciliation of EVERY previously known required identity:
 *   1. Bulk source fetches (with pagination completeness validation).
 *   2. Individual resolution for any previously known identity missing from bulk
 *      (e.g. Pirate Face repos outside the rotating discovery cursor, or individual quants/packs).
 *   3. Mandatory tracker reconciliation for all eligible known + discovered infohashes.
 *
 * Process B: Discovery of new listings and variants within remaining capacity.
 *
 * Checkpoints are persisted after each source/phase so interrupted jobs resume cleanly.
 */
export async function runCollection({
  windowId,
  previousLedger,
  sources, // Array<{ id, mandatory?: boolean, fetchBulk: () => Promise<{ rows, paginationComplete?, truncated?, malformed? }>, resolveIdentity?: (rec) => Promise<{ status: 'present'|'removed'|'unresolved', rows?, reason?, evidence? }>, discoverNew?: (ctx) => Promise<{ rows }> }>
  trackerAdapter = null, // { checkBatch: (hashes) => Promise<{ results: Map|Object, failedHashes?: string[] }>, batchSize?: number }
  allowUnknownTrackerMeasurements = false,
  enrichmentAdapters = {}, // optional: { worthsaving, hfmeta, family, dht, pings }
  stateDir,
  maxConcurrency = 4,
  paceMs = 0,
  maxRetries = 2,
  retryBudgetPerSource = 20,
  clock = Date.now,
  sleep = (ms) => new Promise(r => setTimeout(r, ms)),
  interruptAfterSource = null, // test hook to simulate mid-run crash/interruption
  compressCheckpoints = false,
} = {}) {
  if (!windowId) throw new Error('windowId is required');
  if (!stateDir) throw new Error('stateDir is required');
  mkdirSync(stateDir, { recursive: true });

  const lockPath = join(stateDir, 'collection.lock');
  const checkpointPath = join(stateDir, `checkpoint-${windowId.replace(/[^a-zA-Z0-9._-]/g, '_')}.json`);

  const lock = acquireCollectionLock(lockPath, { now: clock });
  if (!lock.acquired) {
    return {
      status: 'locked',
      windowId,
      holder: lock.holder,
      error: 'Another collection job already holds the active lease',
    };
  }

  try {
    // Load existing checkpoint for this windowId if resuming an interrupted run.
    let checkpoint = null;
    if (storedJsonPath(checkpointPath)) {
      try {
        const parsed = readStoredJson(checkpointPath);
        if (parsed && parsed.windowId === windowId) checkpoint = parsed;
      } catch {
        checkpoint = null;
      }
    }

    const attemptAt = checkpoint?.attemptAt ?? clock();
    const completedSources = new Set(checkpoint?.completedSources || []);
    const bulkResults = checkpoint?.bulkResults || {};
    const sourceStatus = checkpoint?.sourceStatus || {};
    const reconciledRecords = checkpoint?.reconciledRecords || {};
    const discoveredRecords = checkpoint?.discoveredRecords || {};
    const tombstones = { ...(previousLedger?.tombstones || {}), ...(checkpoint?.tombstones || {}) };
    const unresolved = checkpoint?.unresolved || [];
    const duplicateIdentities = checkpoint?.duplicateIdentities || [];
    const trackerChecked = checkpoint?.trackerChecked || false;
    const trackerRows = checkpoint?.trackerRows || [];
    const trackerFailures = checkpoint?.trackerFailures || [];

    let savedCheckpointPath = storedJsonPath(checkpointPath) || checkpointPath;
    const saveCheckpoint = () => {
      const write = compressCheckpoints ? writeCompressedJson : writeJsonAtomic;
      savedCheckpointPath = compressCheckpoints ? `${checkpointPath}.gz` : checkpointPath;
      write(checkpointPath, {
        windowId,
        attemptAt,
        updatedAt: clock(),
        completedSources: [...completedSources],
        bulkResults,
        sourceStatus,
        reconciledRecords,
        discoveredRecords,
        tombstones,
        unresolved,
        duplicateIdentities,
        trackerChecked,
        trackerRows,
        trackerFailures,
      });
    };

    const prevRecordsBySite = new Map();
    for (const rec of Object.values(previousLedger?.records || {})) {
      if (!prevRecordsBySite.has(rec.site)) prevRecordsBySite.set(rec.site, []);
      prevRecordsBySite.get(rec.site).push(rec);
    }

    // --- PROCESS A: Mandatory reconciliation per source ---
    for (const src of sources) {
      if (completedSources.has(src.id)) continue;

      const budget = { remaining: retryBudgetPerSource };
      const srcAttemptAt = clock();
      const bulkRes = await withRetryBudget(() => src.fetchBulk(), {
        maxRetries,
        clock,
        sleep,
        budget,
      });

      const knownForSite = prevRecordsBySite.get(src.id) || [];

      if (!bulkRes.ok) {
        const reason = String(bulkRes.error?.message || bulkRes.error || 'bulk fetch failed');
        sourceStatus[src.id] = {
          id: src.id,
          mandatory: src.mandatory !== false,
          ok: false,
          paginationComplete: false,
          truncated: false,
          attemptedAt: srcAttemptAt,
          fetchedAt: null,
          attempts: bulkRes.attempts,
          failureReason: reason,
        };
        // Every known record for this source becomes explicitly UNRESOLVED (never erased, never re-dated as fresh).
        for (const prevRec of knownForSite) {
          reconciledRecords[prevRec.id] = {
            ...prevRec,
            state: RECORD_STATES.UNRESOLVED,
            collectionAttemptAt: srcAttemptAt,
            // Preserve previous successfulCheckAt & originalMeasurementAt untouched!
          };
          unresolved.push({
            id: prevRec.id,
            site: src.id,
            repo: prevRec.repo,
            reason: `source bulk fetch failed: ${reason}`,
            attempts: bulkRes.attempts,
          });
        }
        completedSources.add(src.id);
        saveCheckpoint();
        if (interruptAfterSource === src.id) {
          return { status: 'interrupted', windowId, checkpointPath: savedCheckpointPath, completedSources: [...completedSources] };
        }
        continue;
      }

      const payload = bulkRes.value;
      const paginationComplete = payload?.paginationComplete !== false;
      const truncated = Boolean(payload?.truncated);
      const malformed = Boolean(payload?.malformed) || !Array.isArray(payload?.rows);

      if (malformed || !paginationComplete || truncated) {
        const reason = malformed
          ? 'malformed JSON or non-array rows'
          : (truncated ? 'silent or explicit truncation detected' : 'incomplete pagination');
        sourceStatus[src.id] = {
          id: src.id,
          mandatory: src.mandatory !== false,
          ok: false,
          paginationComplete,
          truncated,
          malformed,
          attemptedAt: srcAttemptAt,
          fetchedAt: null,
          attempts: bulkRes.attempts,
          failureReason: reason,
        };
        for (const prevRec of knownForSite) {
          reconciledRecords[prevRec.id] = {
            ...prevRec,
            state: RECORD_STATES.UNRESOLVED,
            collectionAttemptAt: srcAttemptAt,
          };
          unresolved.push({
            id: prevRec.id,
            site: src.id,
            repo: prevRec.repo,
            reason,
            attempts: bulkRes.attempts,
          });
        }
        completedSources.add(src.id);
        saveCheckpoint();
        if (interruptAfterSource === src.id) {
          return { status: 'interrupted', windowId, checkpointPath: savedCheckpointPath, completedSources: [...completedSources] };
        }
        continue;
      }

      const fetchedAt = clock();
      const bulkById = new Map();
      for (const rawRow of payload.rows) {
        const row = sanitiseListingRow(src.id, rawRow);
        if (!row) continue;
        const id = extractListingIdentity(src.id, row);
        if (bulkById.has(id)) {
          duplicateIdentities.push({ id, site: src.id, repo: row.repo || null });
          continue;
        }
        bulkById.set(id, row);
      }

      const missingFromBulk = [];
      for (const prevRec of knownForSite) {
        const match = bulkById.get(prevRec.id);
        if (match) {
          const changed = rowChanged(prevRec.row, match);
          const originalMeasurementAt = Number.isFinite(match.observedAt)
            ? match.observedAt
            : (changed ? fetchedAt : (prevRec.originalMeasurementAt ?? fetchedAt));
          reconciledRecords[prevRec.id] = {
            ...prevRec,
            infohash: match.infohash || null,
            gated: Boolean(match.gated),
            state: changed ? RECORD_STATES.CONFIRMED_CHANGED : RECORD_STATES.CONFIRMED_PRESENT,
            collectionAttemptAt: srcAttemptAt,
            successfulCheckAt: fetchedAt,
            originalMeasurementAt,
            row: { ...match, fetchedAt, observedAt: originalMeasurementAt },
          };
          bulkById.delete(prevRec.id);
        } else {
          missingFromBulk.push(prevRec);
        }
      }

      // Resolve unmatched known identities individually (NEVER assume missing from bulk = removed).
      if (missingFromBulk.length > 0) {
        if (typeof src.resolveIdentity === 'function') {
          await runBoundedQueue(missingFromBulk, async (prevRec) => {
            const resAttemptAt = clock();
            const res = await withRetryBudget(() => src.resolveIdentity(prevRec), {
              maxRetries,
              clock,
              sleep,
              budget,
            });
            if (!res.ok || !res.value || res.value.status === 'unresolved') {
              const reason = !res.ok
                ? String(res.error?.message || res.error || 'individual lookup failed')
                : String(res.value?.reason || 'unresolved during individual lookup');
              reconciledRecords[prevRec.id] = {
                ...prevRec,
                state: RECORD_STATES.UNRESOLVED,
                collectionAttemptAt: resAttemptAt,
              };
              unresolved.push({
                id: prevRec.id,
                site: src.id,
                repo: prevRec.repo,
                reason,
                attempts: res.attempts,
              });
              return;
            }
            if (res.value.status === 'removed') {
              const removedAt = clock();
              reconciledRecords[prevRec.id] = {
                ...prevRec,
                state: RECORD_STATES.AUTHORITATIVELY_REMOVED,
                collectionAttemptAt: resAttemptAt,
                successfulCheckAt: removedAt,
              };
              tombstones[prevRec.id] = {
                id: prevRec.id,
                site: src.id,
                repo: prevRec.repo,
                infohash: prevRec.infohash || null,
                removedAt,
                reason: res.value.reason || 'authoritative upstream removal',
                evidence: res.value.evidence || null,
              };
              return;
            }
            // Confirmed present via individual lookup (may return multiple rows for packs/quants).
            const returnedRows = (Array.isArray(res.value.rows) ? res.value.rows : [res.value.row]).filter(Boolean);
            let matchedPrev = false;
            for (const rawRow of returnedRows) {
              const row = sanitiseListingRow(src.id, rawRow);
              if (!row) continue;
              const id = extractListingIdentity(src.id, row);
              const checkedAt = clock();
              if (id === prevRec.id) {
                matchedPrev = true;
                const changed = rowChanged(prevRec.row, row);
                const originalMeasurementAt = Number.isFinite(row.observedAt)
                  ? row.observedAt
                  : (changed ? checkedAt : (prevRec.originalMeasurementAt ?? checkedAt));
                reconciledRecords[prevRec.id] = {
                  ...prevRec,
                  infohash: row.infohash || null,
                  gated: Boolean(row.gated),
                  state: changed ? RECORD_STATES.CONFIRMED_CHANGED : RECORD_STATES.CONFIRMED_PRESENT,
                  collectionAttemptAt: resAttemptAt,
                  successfulCheckAt: checkedAt,
                  originalMeasurementAt,
                  row: { ...row, fetchedAt: checkedAt, observedAt: originalMeasurementAt },
                };
              } else if (!reconciledRecords[id]) {
                discoveredRecords[id] = {
                  id,
                  site: src.id,
                  repo: row.repo || null,
                  infohash: row.infohash || null,
                  quantId: row.quantId || null,
                  spec: row.spec || null,
                  revision: row.revision || null,
                  gated: Boolean(row.gated),
                  required: true,
                  state: RECORD_STATES.CONFIRMED_PRESENT,
                  collectionAttemptAt: resAttemptAt,
                  successfulCheckAt: checkedAt,
                  originalMeasurementAt: Number.isFinite(row.observedAt) ? row.observedAt : checkedAt,
                  row: { ...row, fetchedAt: checkedAt, observedAt: Number.isFinite(row.observedAt) ? row.observedAt : checkedAt },
                };
              }
            }
            if (!matchedPrev) {
              reconciledRecords[prevRec.id] = {
                ...prevRec,
                state: RECORD_STATES.UNRESOLVED,
                collectionAttemptAt: resAttemptAt,
              };
              unresolved.push({
                id: prevRec.id,
                site: src.id,
                repo: prevRec.repo,
                reason: 'individual lookup did not return expected listing identity',
                attempts: res.attempts,
              });
            }
          }, { maxConcurrency, paceMs, sleep });
        } else {
          // No individual resolver available: missing known records stay UNRESOLVED, never silently removed.
          for (const prevRec of missingFromBulk) {
            reconciledRecords[prevRec.id] = {
              ...prevRec,
              state: RECORD_STATES.UNRESOLVED,
              collectionAttemptAt: srcAttemptAt,
            };
            unresolved.push({
              id: prevRec.id,
              site: src.id,
              repo: prevRec.repo,
              reason: 'missing from bulk response and no authoritative removal evidence',
              attempts: 1,
            });
          }
        }
      }

      // Any remaining rows in bulkById are newly discovered listings from the bulk sweep.
      for (const [id, row] of bulkById.entries()) {
        const originalMeasurementAt = Number.isFinite(row.observedAt) ? row.observedAt : fetchedAt;
        discoveredRecords[id] = {
          id,
          site: src.id,
          repo: row.repo || null,
          infohash: row.infohash || null,
          quantId: row.quantId || null,
          spec: row.spec || null,
          revision: row.revision || null,
          gated: Boolean(row.gated),
          required: true,
          state: RECORD_STATES.CONFIRMED_PRESENT,
          collectionAttemptAt: srcAttemptAt,
          successfulCheckAt: fetchedAt,
          originalMeasurementAt,
          row: { ...row, fetchedAt, observedAt: originalMeasurementAt },
        };
      }

      // --- PROCESS B: Discovery of new listings and variants ---
      if (typeof src.discoverNew === 'function') {
        const discRes = await withRetryBudget(() => src.discoverNew({
          knownRepos: new Set(knownForSite.map(r => r.repo).filter(Boolean)),
          reconciledCount: knownForSite.length,
        }), { maxRetries: 1, clock, sleep, budget });
        if (discRes.ok && Array.isArray(discRes.value?.rows)) {
          const discAt = clock();
          for (const rawRow of discRes.value.rows) {
            const row = sanitiseListingRow(src.id, rawRow);
            if (!row) continue;
            const id = extractListingIdentity(src.id, row);
            if (reconciledRecords[id] || discoveredRecords[id]) continue;
            discoveredRecords[id] = {
              id,
              site: src.id,
              repo: row.repo || null,
              infohash: row.infohash || null,
              quantId: row.quantId || null,
              spec: row.spec || null,
              revision: row.revision || null,
              gated: Boolean(row.gated),
              required: true,
              state: RECORD_STATES.CONFIRMED_PRESENT,
              collectionAttemptAt: srcAttemptAt,
              successfulCheckAt: discAt,
              originalMeasurementAt: Number.isFinite(row.observedAt) ? row.observedAt : discAt,
              row: { ...row, fetchedAt: discAt, observedAt: Number.isFinite(row.observedAt) ? row.observedAt : discAt },
            };
          }
        }
      }

      sourceStatus[src.id] = {
        id: src.id,
        mandatory: src.mandatory !== false,
        ok: true,
        paginationComplete: true,
        truncated: false,
        attemptedAt: srcAttemptAt,
        fetchedAt,
        attempts: bulkRes.attempts,
        failureReason: null,
      };
      completedSources.add(src.id);
      saveCheckpoint();

      if (interruptAfterSource === src.id) {
        return { status: 'interrupted', windowId, checkpointPath: savedCheckpointPath, completedSources: [...completedSources] };
      }
    }

    // --- Mandatory Tracker Reconciliation ---
    const allActiveRecords = { ...reconciledRecords, ...discoveredRecords };
    if (trackerAdapter && !trackerChecked) {
      const eligibleHashes = [...new Set(
        Object.values(allActiveRecords)
          .filter(r => r.site !== 'opentrackr' && r.state !== RECORD_STATES.AUTHORITATIVELY_REMOVED && !r.gated && /^[a-f0-9]{40}$/i.test(r.infohash || ''))
          .map(r => r.infohash.toLowerCase()),
      )].sort();
      if (typeof trackerAdapter.selectHashes === 'function') {
        const selectionFeeds = {};
        for (const r of Object.values(allActiveRecords)) {
          if (r.state === RECORD_STATES.AUTHORITATIVELY_REMOVED || !r.row) continue;
          (selectionFeeds[r.site] ||= { rows: [] }).rows.push(r.row);
        }
        const selected = trackerAdapter.selectHashes(selectionFeeds);
        const filtered = eligibleHashes.filter(h => selected.has(h));
        eligibleHashes.splice(0, eligibleHashes.length, ...filtered);
      }

      const batchSize = trackerAdapter.batchSize || 64;
      const batches = [];
      for (let i = 0; i < eligibleHashes.length; i += batchSize) {
        batches.push(eligibleHashes.slice(i, i + batchSize));
      }

      const trackerAttemptAt = clock();
      const budget = { remaining: Math.max(20, batches.length) };
      let anyBatchFailed = false;
      let unknownMeasurements = 0;

      await runBoundedQueue(batches, async (batch, batchIdx) => {
        const res = await withRetryBudget(() => trackerAdapter.checkBatch(batch), {
          maxRetries,
          clock,
          sleep,
          budget,
        });
        if (!res.ok) {
          anyBatchFailed = true;
          const reason = String(res.error?.message || res.error || 'tracker batch failed');
          for (const hash of batch) {
            trackerFailures.push({ hash, batchIdx, reason });
            unresolved.push({
              id: `tracker:opentrackr:${hash}`,
              site: 'opentrackr',
              repo: null,
              reason: `tracker batch failed: ${reason}`,
              attempts: res.attempts,
            });
          }
          return;
        }
        const checkedAt = clock();
        const failedSet = new Set((res.value?.failedHashes || []).map(h => String(h).toLowerCase()));
        const map = res.value?.results instanceof Map
          ? res.value.results
          : new Map(Object.entries(res.value?.results || {}));

        for (const hash of batch) {
          if (allowUnknownTrackerMeasurements && !failedSet.has(hash) && !map.has(hash)) {
            unknownMeasurements++;
            continue;
          }
          if (failedSet.has(hash) || !map.has(hash)) {
            anyBatchFailed = true;
            trackerFailures.push({ hash, batchIdx, reason: 'missing tracker scrape response' });
            unresolved.push({
              id: `tracker:opentrackr:${hash}`,
              site: 'opentrackr',
              repo: null,
              reason: 'missing tracker scrape response',
              attempts: res.attempts,
            });
            continue;
          }
          const entry = map.get(hash);
          trackerRows.push({
            site: 'opentrackr',
            infohash: hash,
            seeders: Number.isSafeInteger(entry?.seeders) && entry.seeders >= 0 ? entry.seeders : null,
            leechers: Number.isSafeInteger(entry?.leechers) && entry.leechers >= 0 ? entry.leechers : null,
            completed: Number.isSafeInteger(entry?.completed) && entry.completed >= 0 ? entry.completed : null,
            fetchedAt: checkedAt,
            observedAt: Number.isFinite(entry?.observedAt) ? entry.observedAt : checkedAt,
            scrapeFailed: false,
          });
        }
      }, { maxConcurrency, paceMs, sleep });

      sourceStatus.opentrackr = {
        id: 'opentrackr',
        mandatory: true,
        ok: !anyBatchFailed,
        paginationComplete: true,
        truncated: false,
        attemptedAt: trackerAttemptAt,
        fetchedAt: anyBatchFailed ? null : clock(),
        eligibleHashes: eligibleHashes.length,
        checkedHashes: trackerRows.length,
        failedHashes: trackerFailures.length,
        ...(allowUnknownTrackerMeasurements ? { unknownMeasurements } : {}),
        failureReason: anyBatchFailed ? `${trackerFailures.length} tracker hash(es) failed` : null,
      };
      saveCheckpoint();
    }

    // --- Optional / supplementary enrichments (separately dated, never block or erase listings) ---
    const enrichments = { ...(previousLedger?.enrichments || {}) };
    const enrichmentFeeds = {};
    for (const [name, fn] of Object.entries(enrichmentAdapters || {})) {
      const eAttemptAt = clock();
      try {
        const res = await fn();
        const eFetchedAt = clock();
        enrichments[name] = {
          attemptedAt: eAttemptAt,
          fetchedAt: eFetchedAt,
          failed: false,
          count: Array.isArray(res?.rows) ? res.rows.length : (res?.hashes ? Object.keys(res.hashes).length : 0),
        };
        enrichmentFeeds[name] = { ...res, attemptedAt: eAttemptAt, fetchedAt: eFetchedAt, failed: false };
      } catch (err) {
        enrichments[name] = {
          ...(enrichments[name] || {}),
          attemptedAt: eAttemptAt,
          failed: true,
          failureReason: String(err?.message || err || 'enrichment failed'),
        };
      }
    }

    // Assemble candidate feeds + candidate ledger.
    const candidateRecords = {};
    for (const [id, rec] of Object.entries(reconciledRecords)) {
      if (rec.state !== RECORD_STATES.AUTHORITATIVELY_REMOVED) {
        candidateRecords[id] = rec;
      }
    }
    for (const [id, rec] of Object.entries(discoveredRecords)) {
      candidateRecords[id] = rec;
    }

    const feeds = {};
    for (const src of sources) {
      const st = sourceStatus[src.id] || {};
      const rows = Object.values(candidateRecords)
        .filter(r => r.site === src.id && r.row)
        .map(r => r.row);
      feeds[src.id] = {
        attemptedAt: st.attemptedAt ?? attemptAt,
        fetchedAt: st.fetchedAt ?? null,
        failed: !st.ok,
        failureReason: st.failureReason || null,
        paginationComplete: st.paginationComplete !== false,
        rows,
      };
    }
    if (trackerAdapter) {
      const st = sourceStatus.opentrackr || {};
      feeds.opentrackr = {
        attemptedAt: st.attemptedAt ?? attemptAt,
        fetchedAt: st.fetchedAt ?? null,
        failed: !st.ok,
        failureReason: st.failureReason || null,
        ...(st.unknownMeasurements > 0 ? { partial: true, unknown: st.unknownMeasurements } : {}),
        rows: trackerRows,
      };
    }
    for (const [name, feed] of Object.entries(enrichmentFeeds)) {
      feeds[name] = feed;
    }

    const candidateLedger = {
      schemaVersion: 1,
      completeness: unresolved.length === 0 && Object.values(sourceStatus).every(s => !s.mandatory || s.ok) ? 'complete' : 'partial',
      windowId,
      collectionAttemptAt: attemptAt,
      completedAt: clock(),
      records: candidateRecords,
      tombstones,
      enrichments,
      sourceStatus,
      unresolved,
      duplicateIdentities,
      reconciledKnownCount: Object.keys(reconciledRecords).length,
      discoveredCount: Object.keys(discoveredRecords).length,
      removedCount: Object.values(reconciledRecords).filter(r => r.state === RECORD_STATES.AUTHORITATIVELY_REMOVED).length,
    };

    return {
      status: 'completed',
      windowId,
      checkpointPath: savedCheckpointPath,
      feeds,
      ledger: candidateLedger,
    };
  } finally {
    releaseCollectionLock(lockPath, lock.ownerId);
  }
}
