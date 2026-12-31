// Daily collection for hosts whose local filesystem does not survive between runs.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { runDailyPipeline } from '../daily-pipeline.mjs';
import { storedJsonPath, readStoredJson } from '../storage/compressed-json.mjs';
import { renameSync } from 'node:fs';
import { isDelta } from './delta-storage.mjs';
import { PackedStore, editionFiles, listFiles, parallel, safeId, safePath, own, sha } from './packed-storage.mjs';

const CONTROL = 'control.json';
const encode = value => Buffer.from(JSON.stringify(value));

export function publicPointer(ptr) {
  if (!ptr) return null;
  const last = ptr.lastAttempt;
  return {
    currentEditionId: ptr.currentEditionId || null,
    previousEditionId: ptr.previousEditionId || null,
    publishedAt: ptr.publishedAt || null,
    publishedAtMs: ptr.publishedAtMs ?? null,
    editionGeneratedAt: ptr.editionGeneratedAt || null,
    completeness: ptr.completeness || 'partial',
    history: Array.isArray(ptr.history) ? [...ptr.history] : [],
    lastAttempt: last ? {
      at: last.at, atMs: last.atMs, ok: Boolean(last.ok),
      windowId: last.windowId || null, editionId: last.editionId || null,
      reason: last.ok ? null : 'The latest refresh attempt failed.',
      reportPath: null,
    } : null,
    ...(ptr.rolledBackAt ? { rolledBackAt: ptr.rolledBackAt } : {}),
  };
}

export class RemoteMirror {
  constructor({ editions, state, clock = Date.now, leaseMs = 20 * 60 * 1000, delta = false }) {
    if (!editions || !state || editions === state) throw new Error('Separate edition and private state stores are required');
    this.editions = new PackedStore(editions, { delta });
    this.private = new PackedStore(state, { cacheBytes: 16 * 1024 * 1024, delta });
    this.state = state;
    this.clock = clock;
    this.leaseMs = leaseMs;
  }

  async read() {
    const obj = await this.state.get(CONTROL);
    if (!obj) return { obj: null, value: { version: 1, pointer: null, editions: Object.create(null), checkpoint: null, progress: null, lease: null } };
    const value = JSON.parse(obj.bytes.toString('utf8'));
    if (value.version !== 1 || !value.editions || typeof value.editions !== 'object') throw new Error('Invalid remote mirror state');
    return { obj, value };
  }

  async update(fn) {
    for (let i = 0; i < 8; i++) {
      const { obj, value } = await this.read();
      const next = fn(structuredClone(value));
      const bytes = encode(next);
      if (await this.state.compareAndSet(CONTROL, bytes, obj)) return next;
    }
    throw new Error('Remote mirror state changed concurrently');
  }

  async acquire() {
    const owner = randomUUID();
    let acquired = false;
    const value = await this.update(v => {
      if (v.lease && v.lease.expiresAt > this.clock()) {
        acquired = false;
        return v;
      }
      acquired = true;
      v.lease = { owner, expiresAt: this.clock() + this.leaseMs };
      return v;
    });
    return acquired ? { owner, value } : null;
  }

  owned(v, owner) {
    if (!v.lease || v.lease.owner !== owner || v.lease.expiresAt <= this.clock()) {
      throw new Error('Remote collection lease was lost');
    }
  }

  async release(owner) {
    await this.update(v => {
      if (v.lease?.owner === owner) v.lease = null;
      return v;
    });
  }

  async verifyEdition(ref, id) {
    const manifestBytes = await this.editions.file(ref, 'manifest.json');
    if (!manifestBytes) throw new Error('Edition manifest is missing');
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    if (manifest.editionId !== id) throw new Error('Edition identifier mismatch');
    const index = await this.editions.index(ref);
    const keys = [...new Set(Object.values(index.files).map(e => e[0]))];
    await parallel(keys, 8, async key => {
      const obj = await this.editions.objects.get(key);
      if (!obj || `packs/${sha(obj.bytes)}` !== key) throw new Error('Rollback edition verification failed');
      if (isDelta(obj.bytes)) await this.editions.decode(key, obj.bytes);
    });
    return manifest;
  }

  async rollback(target = null) {
    const lease = await this.acquire();
    if (!lease) return { rolledBack: false, status: 'locked' };
    try {
      const v = lease.value;
      const id = safeId(target || v.pointer?.previousEditionId);
      if (!v.pointer || !own(v.editions, id)) throw new Error('Rollback target is not a published edition');
      if (id === v.pointer.currentEditionId) return { rolledBack: false, status: 'already_current' };
      const manifest = await this.verifyEdition(v.editions[id], id);
      const next = await this.update(c => {
        this.owned(c, lease.owner);
        c.pointer = {
          ...c.pointer,
          currentEditionId: id,
          previousEditionId: c.pointer.currentEditionId,
          completeness: manifest.completeness || 'partial',
          editionGeneratedAt: manifest.generatedAt,
          rolledBackAt: new Date(this.clock()).toISOString(),
        };
        c.lease = null;
        return c;
      });
      return { rolledBack: true, editionId: next.pointer.currentEditionId };
    } finally {
      const current = await this.read();
      if (current.value.lease?.owner === lease.owner) await this.release(lease.owner);
    }
  }
}

function privateFiles(root, store, day) {
  const files = new Map();
  const state = join(root, 'collection');
  if (existsSync(state)) {
    for (const path of listFiles(state, p => {
      if (p === 'pending-discoveries.json') return true;
      if (/^ledgers\/[^/]+\.json(?:\.gz)?$/.test(p)) return true;
      if (/^windows\/\d{4}-\d{2}-\d{2}\/state\.json$/.test(p)) return true;
      if (p.startsWith(`windows/${day}/responses/`)) {
        return !p.includes('.tmp.') && !p.includes('.invalid.');
      }
      return false;
    })) {
      files.set(`collection/${path}`, readFileSync(join(state, path)));
    }
  }
  const reports = join(store, 'reports');
  if (existsSync(reports)) {
    for (const path of listFiles(reports)) files.set(`reports/${path}`, readFileSync(join(reports, path)));
  }
  return files;
}

// An interrupted process may have saved responses but not the rejected run's
// final status. Preserve those responses and its attempt count for the retry.
function restoreLocation(base, path) {
  safePath(path);
  if (path.startsWith('collection/')) return join(base, 'run', ...path.split('/'));
  if (path.startsWith('reports/')) return join(base, 'run', 'store', ...path.split('/'));
  throw new Error('Unexpected private checkpoint path');
}

export async function runRemoteDaily({
  mirror, workParent = tmpdir(), initialSnapshotPath = null, fetchImpl,
  discardCompletedResponseCache = false,
  clock = Date.now, sleep, paceMs = 100, maxConcurrency = 4, discoveryLimit = 16,
  maxDurationMs = 10 * 60 * 1000, generateModelHtmlPages = true,
  mode = 'simulated', checkpointIntervalMs = 120000,
  allowUnknownTrackerMeasurements = false,
  pipeline = runDailyPipeline,
} = {}) {
  if (!mirror) throw new Error('Remote mirror is required');
  if (typeof fetchImpl !== 'function') throw new Error('Fetch implementation is required');
  const lease = await mirror.acquire();
  if (!lease) return { status: 'locked', published: false, committed: false };
  const { owner, value: initial } = lease;
  let serial = Promise.resolve();
  const exclusive = fn => {
    const result = serial.then(fn, fn);
    serial = result.catch(() => {});
    return result;
  };
  let lost = null;
  let checkpointError = null;
  let closed = false;

  const renew = () => exclusive(() => mirror.update(v => {
    mirror.owned(v, owner);
    v.lease.expiresAt = mirror.clock() + mirror.leaseMs;
    return v;
  }).catch(e => { lost = e; throw e; }));

  let lastRenew = mirror.clock();
  const keepAlive = async () => {
    if (lost) throw lost;
    if (mirror.clock() - lastRenew >= 60000) {
      lastRenew = mirror.clock();
      await renew();
    }
  };
  const timer = setInterval(() => {
    if (!closed) renew().then(() => { lastRenew = mirror.clock(); }).catch(() => {});
  }, Math.max(1000, Math.min(60000, Math.floor(mirror.leaseMs / 3))));
  timer.unref();

  try {
    const base = mkdtempSync(join(workParent, 'sf-remote-daily-'));
    const root = join(base, 'run');
    const store = join(root, 'store');
    mkdirSync(join(store, 'editions'), { recursive: true });
    mkdirSync(join(root, 'collection'), { recursive: true, mode: 0o700 });
    const day = new Date(clock()).toISOString().slice(0, 10);

    const restoreRef = initial.progress || initial.checkpoint;
    if (restoreRef) {
      const restored = join(base, 'private');
      await mirror.private.restore(restoreRef, restored, { privateFiles: true });
      for (const path of listFiles(restored)) {
        const dest = restoreLocation(base, path);
        mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
        renameSync(join(restored, path), dest);
      }
    }

    const restoreIds = new Set([initial.pointer?.currentEditionId, initial.pointer?.previousEditionId].filter(Boolean));
    for (const id of restoreIds) {
      safeId(id);
      if (!own(initial.editions, id)) throw new Error('Remote pointer refers to a missing edition');
      await mirror.editions.restore(initial.editions[id], join(store, 'editions', id));
    }
    if (initial.pointer) {
      writeFileSync(join(store, 'current.json'), JSON.stringify(initial.pointer, null, 2));
      if (initial.pointer.currentEditionId) {
        symlinkSync(join('editions', initial.pointer.currentEditionId), join(store, 'current'));
      }
    }
    let snapshotPath = initialSnapshotPath;
    if (!initial.pointer?.currentEditionId) {
      if (!initialSnapshotPath) throw new Error('Initial collection requires a saved snapshot');
      snapshotPath = join(base, 'initial-snapshot');
      copyFileSync(initialSnapshotPath, snapshotPath);
    }

    let lastCheckpoint = 0;
    let checkpointing = null;
    const saveProgress = () => {
      if (checkpointing) return checkpointing;
      lastCheckpoint = mirror.clock();
      // Capture synchronously so individual atomic files form a consistent set
      // with respect to this process's synchronous writes.
      let captured;
      try { captured = privateFiles(root, store, day); }
      catch (e) { checkpointError = String(e.message || e); return Promise.resolve(); }
      checkpointing = (async () => {
        try {
          const saved = await mirror.private.save(captured, { previous: initial.progress || initial.checkpoint });
          await exclusive(() => mirror.update(v => {
            mirror.owned(v, owner);
            v.progress = saved.ref;
            v.lease.expiresAt = mirror.clock() + mirror.leaseMs;
            return v;
          }));
        } catch (e) {
          checkpointError = String(e.message || e);
        } finally {
          checkpointing = null;
        }
      })();
      return checkpointing;
    };

    const wrappedFetch = async (url, opts) => {
      if (lost) throw lost;
      if (mirror.clock() - lastCheckpoint >= checkpointIntervalMs) await saveProgress();
      else if (checkpointing) await checkpointing;
      await keepAlive();
      return fetchImpl(url, opts);
    };

    const result = await pipeline({
      root, storePath: store, snapshotPath, fetchImpl: wrappedFetch,
      clock, ...(sleep ? { sleep } : {}), paceMs, maxConcurrency, discoveryLimit,
      maxDurationMs, generateModelHtmlPages, mode,
      allowUnknownTrackerMeasurements,
    });
    if (checkpointing) await checkpointing;
    if (lost) throw lost;

    if (result.status === 'locked') return { ...publicResult(result), committed: false };

    const localPath = join(store, 'current.json');
    let local = existsSync(localPath) ? JSON.parse(readFileSync(localPath, 'utf8')) : initial.pointer;
    if (result.status === 'already_published') {
      return { ...publicResult(result), committed: false };
    }

    const editions = { ...initial.editions };
    const transfers = {};
    let uploadError = null;
    if (result.published) {
      try {
        const id = safeId(result.editionId);
        if (local?.currentEditionId !== id || !local.history?.includes(id)) throw new Error('Local publication does not match the collected edition');
        if (own(editions, id)) throw new Error('Remote edition already exists');
        const currentId = initial.pointer?.currentEditionId;
        const previous = currentId && own(initial.editions, currentId) ? initial.editions[currentId] : null;
        const saved = await mirror.editions.save(editionFiles(join(store, 'editions', id), id), { checkpoint: keepAlive, previous });
        editions[id] = saved.ref;
        transfers.edition = { files: saved.files, packs: saved.packs, uploaded: saved.uploaded, uploadedBytes: saved.uploadedBytes };
      } catch (e) {
        uploadError = e;
      }
    }

    const captured = privateFiles(root, store, day);
    if (uploadError) {
      if (lost) throw lost;
      const now = clock();
      local = {
        ...(initial.pointer || { currentEditionId: null, previousEditionId: null, publishedAt: null, completeness: 'partial', history: [] }),
        lastAttempt: { at: new Date(now).toISOString(), atMs: now, ok: false, windowId: day, editionId: result.editionId },
      };
      const windowPath = `collection/windows/${day}/state.json`;
      if (captured.has(windowPath)) {
        const w = JSON.parse(captured.get(windowPath).toString('utf8'));
        w.publishedEditionId = null;
        delete w.pendingEditionId;
        captured.set(windowPath, encode(w));
      }
      captured.delete(`collection/ledgers/${result.editionId}.json`);
      captured.delete(`collection/ledgers/${result.editionId}.json.gz`);
      // Preserve newly discovered identities even though the edition was not uploaded.
      const unpublished = join(root, 'collection', 'ledgers', `${result.editionId}.json`);
      if (storedJsonPath(unpublished)) {
        const ledger = readStoredJson(unpublished);
        const pendingKey = 'collection/pending-discoveries.json';
        const pending = captured.has(pendingKey) ? JSON.parse(captured.get(pendingKey).toString('utf8')) : {};
        const previousId = initial.pointer?.currentEditionId;
        const previousPath = previousId ? join(root, 'collection', 'ledgers', `${previousId}.json`) : null;
        const previous = previousPath && storedJsonPath(previousPath) ? readStoredJson(previousPath) : { records: {} };
        for (const [key, rec] of Object.entries(ledger.records || {})) {
          if (key !== '__proto__' && rec.site !== 'opentrackr' && !own(previous.records, key)) pending[key] = rec;
        }
        captured.set(pendingKey, encode(pending));
      }
    }

    // Only discard cached responses after a verified edition has been uploaded.
    // Failed or interrupted collections retain them for the next retry.
    if (discardCompletedResponseCache && result.published && !uploadError) {
      for (const path of captured.keys()) {
        if (path.startsWith('collection/windows/') && path.includes('/responses/')) captured.delete(path);
      }
    }
    const savedPrivate = await mirror.private.save(captured, { checkpoint: keepAlive, previous: initial.progress || initial.checkpoint });
    transfers.privateState = { files: savedPrivate.files, packs: savedPrivate.packs, uploaded: savedPrivate.uploaded, uploadedBytes: savedPrivate.uploadedBytes };
    const commitId = randomUUID();
    const pointer = publicPointer(local);
    try {
      await exclusive(() => mirror.update(v => {
        mirror.owned(v, owner);
        v.pointer = pointer;
        v.editions = editions;
        v.checkpoint = savedPrivate.ref;
        v.progress = null;
        v.commitId = commitId;
        v.lease = null;
        return v;
      }));
    } catch (e) {
      let check;
      try { check = await mirror.read(); } catch { throw e; }
      if (check.value.commitId !== commitId) throw e;
    }
    if (uploadError) {
      return {
        status: 'upload_failed', published: false, committed: true, windowId: day,
        editionId: initial.pointer?.currentEditionId || null,
        reason: String(uploadError.message || uploadError), transfers,
      };
    }
    return {
      ...publicResult(result), committed: true, transfers,
      ...(checkpointError ? { checkpointWarning: checkpointError } : {}),
    };
  } finally {
    closed = true;
    clearInterval(timer);
    await serial;
    const current = await mirror.read();
    if (current.value.lease?.owner === owner) await mirror.release(owner);
  }
}

function publicResult(r) {
  const out = {};
  for (const key of ['status', 'published', 'windowId', 'editionId', 'mode', 'requests', 'cachedResponses', 'attempts', 'reason', 'warning', 'recoveryError']) {
    if (r[key] !== undefined) out[key] = r[key];
  }
  return out;
}
