// Bounded retention, safe delta compaction and orphan cleanup for Cloudflare D1.
// Invariants:
// - Never prune without holding an active collection lease.
// - Always verify the active edition (and rollback edition if present) before pruning.
// - Always compact delta packs whose ancestors would be pruned into verified independent
//   packs BEFORE updating control.json or deleting any dependency.
// - Never remove the only usable edition or any live checkpoint / progress state.
import { gzipSync, gunzipSync } from 'node:zlib';
import { isDelta, parseDelta } from './delta-storage.mjs';
import { own, parallel, sha } from './packed-storage.mjs';

/**
 * Return the set of delta base pack keys referenced by a packed store ref.
 */
async function deltaBasesOf(packedStore, ref) {
  const index = await packedStore.index(ref);
  const packKeys = [...new Set(Object.values(index.files).map(e => e[0]))];
  const bases = new Set();
  const deltaPacks = new Set();
  for (const key of packKeys) {
    const raw = await packedStore.load(key);
    if (isDelta(raw)) {
      deltaPacks.add(key);
      for (const b of parseDelta(raw).header.bases) bases.add(b);
    }
  }
  return { index, packKeys, deltaPacks, bases };
}

/**
 * Compact any delta packs in `ref` (optionally only those depending on keys outside
 * `keptPackKeys`) into verified independent packs and upload a new v1 index.
 * Original objects are never modified or deleted here.
 */
export async function compactPackedRef(packedStore, ref, { onlyIfOutside = null, onStep = null } = {}) {
  const { index, deltaPacks } = await deltaBasesOf(packedStore, ref);
  if (!deltaPacks.size) return { ref, compacted: false, compactedPacks: 0 };

  const toCompact = [];
  for (const key of deltaPacks) {
    const raw = await packedStore.load(key);
    const bases = parseDelta(raw).header.bases;
    if (!onlyIfOutside || bases.some(b => !onlyIfOutside.has(b))) {
      toCompact.push({ key, raw });
    }
  }
  if (!toCompact.length) return { ref, compacted: false, compactedPacks: 0 };

  const remap = new Map();
  await parallel(toCompact, 2, async ({ key, raw }) => {
    const decoded = await packedStore.decode(key, raw);
    const independent = gzipSync(decoded, { level: 3 });
    if (!gunzipSync(independent, { maxOutputLength: 64 * 1024 * 1024 }).equals(decoded)) {
      throw new Error('Independent pack round-trip verification failed');
    }
    const newKey = `packs/${sha(independent)}`;
    if (!(await packedStore.objects.exists(newKey))) {
      await packedStore.objects.put(newKey, independent);
    }
    if (onStep) await onStep('pack_uploaded', { oldKey: key, newKey, bytes: independent.length });
    remap.set(key, newKey);
  });

  const nextFiles = Object.create(null);
  let stillHasDelta = false;
  for (const [path, entry] of Object.entries(index.files)) {
    const nextPack = remap.get(entry[0]) || entry[0];
    if (deltaPacks.has(nextPack) && !remap.has(nextPack)) stillHasDelta = true;
    nextFiles[path] = [nextPack, entry[1], entry[2], entry[3]];
  }
  const nextIndex = { version: stillHasDelta ? 2 : 1, files: nextFiles };
  const indexBytes = gzipSync(Buffer.from(JSON.stringify(nextIndex)), { level: 6 });
  const newRef = `indexes/${sha(indexBytes)}`;
  if (!(await packedStore.objects.exists(newRef))) {
    await packedStore.objects.put(newRef, indexBytes);
  }
  if (onStep) await onStep('index_uploaded', { oldRef: ref, newRef, compactedPacks: remap.size });
  // Verify the newly written index is readable and valid before returning.
  await packedStore.index(newRef);
  return { ref: newRef, compacted: true, compactedPacks: remap.size };
}

/**
 * Compute all object keys (indexes, packs, and any remaining delta bases)
 * reachable from a list of root index refs.
 */
export async function collectReachableKeys(packedStore, refs) {
  const reachable = new Set();
  for (const ref of refs) {
    if (!ref) continue;
    reachable.add(ref);
    const { packKeys, bases } = await deltaBasesOf(packedStore, ref);
    for (const k of packKeys) reachable.add(k);
    for (const b of bases) reachable.add(b);
  }
  return reachable;
}

/**
 * Safely compact kept editions/checkpoints, update control.json atomically,
 * and sweep unreachable objects, abandoned upload chunks, and stale control versions.
 */
export async function compactAndPruneCollectorD1({
  query,
  mirror,
  namespace = 'production',
  clock = Date.now,
  maxHistoryEntries = 90,
  leaseOwner = null,
  onStep = null,
} = {}) {
  if (!query || !mirror) throw new Error('D1 query adapter and RemoteMirror are required');
  let acquired = null;
  let owner = leaseOwner;
  if (!owner) {
    acquired = await mirror.acquire();
    if (!acquired) return { pruned: false, status: 'locked' };
    owner = acquired.owner;
  }

  try {
    const { value: initial } = await mirror.read();
    mirror.owned(initial, owner);
    const currentId = initial.pointer?.currentEditionId;
    if (!currentId || !own(initial.editions, currentId)) {
      return { pruned: false, status: 'no_active_edition' };
    }

    // Verify active edition before touching anything.
    await mirror.verifyEdition(initial.editions[currentId], currentId);

    const keepIds = [currentId];
    const prevId = initial.pointer?.previousEditionId;
    if (prevId && prevId !== currentId && own(initial.editions, prevId)) {
      await mirror.verifyEdition(initial.editions[prevId], prevId);
      keepIds.push(prevId);
    }

    // Determine independent packs already owned directly by kept editions.
    const keptIndependentPacks = new Set();
    for (const id of keepIds) {
      const { packKeys, deltaPacks } = await deltaBasesOf(mirror.editions, initial.editions[id]);
      for (const k of packKeys) {
        if (!deltaPacks.has(k)) keptIndependentPacks.add(k);
      }
    }

    // Step 1: Compact any kept edition whose delta bases lie outside keptIndependentPacks
    // into verified independent packs BEFORE updating control.json or pruning.
    const updatedEditions = Object.create(null);
    let compactedEditions = 0;
    let compactedPacks = 0;
    for (const id of keepIds) {
      const ref = initial.editions[id];
      const res = await compactPackedRef(mirror.editions, ref, {
        onlyIfOutside: keptIndependentPacks,
        onStep,
      });
      if (res.compacted) {
        await mirror.verifyEdition(res.ref, id);
        updatedEditions[id] = res.ref;
        compactedEditions++;
        compactedPacks += res.compactedPacks;
        // Newly independent packs can now serve as bases for remaining kept editions.
        const { packKeys, deltaPacks } = await deltaBasesOf(mirror.editions, res.ref);
        for (const k of packKeys) if (!deltaPacks.has(k)) keptIndependentPacks.add(k);
      } else {
        updatedEditions[id] = ref;
      }
    }

    // Compact live checkpoint and progress state if they depend on pruned state packs.
    const stateIndependentPacks = new Set();
    for (const ref of [initial.checkpoint, initial.progress].filter(Boolean)) {
      const { packKeys, deltaPacks } = await deltaBasesOf(mirror.private, ref);
      for (const k of packKeys) if (!deltaPacks.has(k)) stateIndependentPacks.add(k);
    }
    let nextCheckpoint = initial.checkpoint || null;
    if (nextCheckpoint) {
      const c = await compactPackedRef(mirror.private, nextCheckpoint, {
        onlyIfOutside: stateIndependentPacks,
        onStep,
      });
      if (c.compacted) {
        nextCheckpoint = c.ref;
        compactedPacks += c.compactedPacks;
      }
    }
    let nextProgress = initial.progress || null;
    if (nextProgress) {
      const p = await compactPackedRef(mirror.private, nextProgress, {
        onlyIfOutside: stateIndependentPacks,
        onStep,
      });
      if (p.compacted) {
        nextProgress = p.ref;
        compactedPacks += p.compactedPacks;
      }
    }

    const prunedEditionIds = Object.keys(initial.editions).filter(id => !keepIds.includes(id));

    // Step 2: Atomically update control.json via compareAndSet while holding the lease.
    await mirror.update(v => {
      mirror.owned(v, owner);
      // Re-verify active edition hasn't changed concurrently.
      if (v.pointer?.currentEditionId !== currentId) {
        throw new Error('Active edition changed during retention compaction');
      }
      const nextEdMap = Object.create(null);
      for (const id of keepIds) nextEdMap[id] = updatedEditions[id];
      v.editions = nextEdMap;
      if (v.checkpoint === initial.checkpoint) v.checkpoint = nextCheckpoint;
      if (v.progress === initial.progress) v.progress = nextProgress;
      if (Array.isArray(v.pointer?.history) && v.pointer.history.length > maxHistoryEntries) {
        v.pointer.history = v.pointer.history.slice(-maxHistoryEntries);
      }
      v.lease.expiresAt = clock() + mirror.leaseMs;
      return v;
    });
    if (onStep) await onStep('control_updated', { keepIds, prunedEditionIds });

    // Step 3: Re-read committed control.json and compute exact reachability before deleting.
    const { obj: committedObj, value: committed } = await mirror.read();
    mirror.owned(committed, owner);
    const controlVersion = committedObj?.etag;
    if (!controlVersion) throw new Error('Committed control.json version is missing');

    const reachableEditions = await collectReachableKeys(mirror.editions, Object.values(committed.editions));
    const reachableState = await collectReachableKeys(
      mirror.private,
      [committed.checkpoint, committed.progress].filter(Boolean)
    );
    reachableState.add('control.json');

    let deletedObjects = 0;
    let deletedChunks = 0;

    async function sweepKind(kind, reachable) {
      const existing = await query(
        'SELECT object_key, version, digest FROM sf_collector_objects WHERE namespace=? AND kind=?',
        [namespace, kind]
      );
      const keepSet = new Set();
      for (const row of existing) {
        const key = row.object_key;
        if (reachable.has(key)) {
          keepSet.add(key);
          continue;
        }
        if (kind === 'state' && key === 'control.json') continue;
        await query(
          'DELETE FROM sf_collector_chunks WHERE namespace=? AND kind=? AND object_key=?',
          [namespace, kind, key]
        );
        await query(
          'DELETE FROM sf_collector_objects WHERE namespace=? AND kind=? AND object_key=?',
          [namespace, kind, key]
        );
        deletedObjects++;
      }

      // Sweep abandoned upload chunks (no parent object) and stale chunk groups
      // (including superseded control.json versions).
      const orphanChunks = await query(
        `SELECT DISTINCT c.object_key, c.chunk_group
         FROM sf_collector_chunks c
         LEFT JOIN sf_collector_objects o
           ON o.namespace=c.namespace AND o.kind=c.kind AND o.object_key=c.object_key
         WHERE c.namespace=? AND c.kind=?
           AND (
             o.object_key IS NULL
             OR (c.object_key='control.json' AND c.chunk_group!=o.version)
             OR (c.object_key!='control.json' AND c.chunk_group!=o.digest)
           )`,
        [namespace, kind]
      );
      for (const row of orphanChunks) {
        await query(
          'DELETE FROM sf_collector_chunks WHERE namespace=? AND kind=? AND object_key=? AND chunk_group=?',
          [namespace, kind, row.object_key, row.chunk_group]
        );
        deletedChunks++;
      }
    }

    await sweepKind('editions', reachableEditions);
    await sweepKind('state', reachableState);

    return {
      pruned: true,
      status: 'ok',
      keptEditions: keepIds,
      prunedEditions: prunedEditionIds.length,
      compactedEditions,
      compactedPacks,
      deletedObjects,
      deletedChunks,
    };
  } finally {
    if (acquired) {
      try {
        const cur = await mirror.read();
        if (cur.value.lease?.owner === owner) {
          await mirror.release(owner);
          // Sweep the superseded control.json chunk group created by lease release.
          await query(
            `DELETE FROM sf_collector_chunks
             WHERE namespace=? AND kind='state' AND object_key='control.json'
               AND chunk_group != (
                 SELECT version FROM sf_collector_objects
                 WHERE namespace=? AND kind='state' AND object_key='control.json'
               )`,
            [namespace, namespace]
          );
        }
      } catch { /* Lease will expire naturally if release fails. */ }
    }
  }
}

/**
 * Bound visitor database growth: remove expired rate-limit buckets, old view events,
 * old daily visit aggregates/uniques, and history beyond the retention window.
 */
export async function pruneVisitorD1(query, {
  now = Date.now(),
  historyDays = 90,
  visitDays = 30,
  viewRetentionMs = 48 * 3600 * 1000,
} = {}) {
  if (!query) throw new Error('Visitor D1 query adapter is required');
  const dayCutoff = days => new Date(now - days * 86_400_000).toISOString().slice(0, 10);
  const viewCutoff = now - viewRetentionMs;
  const visitCutoff = dayCutoff(visitDays);
  const historyCutoff = dayCutoff(historyDays);

  await query('DELETE FROM rate_limits WHERE expires_at <= ?', [now]);
  await query('DELETE FROM view_events WHERE created_at < ?', [viewCutoff]);
  await query('DELETE FROM visit_uniques WHERE day < ?', [visitCutoff]);
  await query('DELETE FROM visit_daily WHERE day < ?', [visitCutoff]);
  await query('DELETE FROM seeder_history WHERE day < ?', [historyCutoff]);

  return {
    pruned: true,
    viewCutoff,
    visitCutoff,
    historyCutoff,
  };
}
