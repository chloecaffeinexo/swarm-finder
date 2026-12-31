// Offline regression & stress suite — Bounded D1 retention, safe delta compaction,
// interrupted compaction recovery, lease protection, visitor DB pruning, portable
// backup/restore, and 90-cycle simulation with exact resource telemetry.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { d1Objects, cloudflareMirror } from '../../lib/hosting/cloudflare-d1.mjs';
import { compactAndPruneCollectorD1, pruneVisitorD1 } from '../../lib/hosting/d1-retention.mjs';
import { backupRemote, verifyBackup, restoreRemote } from '../../lib/hosting/portable-backup.mjs';
import { sha } from '../../lib/hosting/packed-storage.mjs';

const RUN_ROOT = join(tmpdir(), 'sf-test-runs', `suite15-${Date.now()}-${randomUUID().slice(0, 6)}`);
mkdirSync(RUN_ROOT, { recursive: true });

function createInstrumentedD1(schemaPath) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(schemaPath, 'utf8'));
  const stats = { apiCalls: 0, rowsRead: 0, rowsWritten: 0 };

  const query = async (sql, params = []) => {
    stats.apiCalls++;
    const trimmed = sql.trim().toUpperCase();
    const isWrite = trimmed.startsWith('INSERT') || trimmed.startsWith('UPDATE') || trimmed.startsWith('DELETE');
    const st = db.prepare(sql);
    if (trimmed.startsWith('SELECT') || trimmed.includes('RETURNING')) {
      const res = st.all(...params);
      if (isWrite) stats.rowsWritten += res.length || 1;
      else stats.rowsRead += res.length;
      return res;
    }
    const info = st.run(...params);
    if (isWrite) stats.rowsWritten += Number(info.changes || 0);
    return [];
  };

  function totalEncodedBytes() {
    const row = db.prepare(
      'SELECT COALESCE(SUM(LENGTH(data)), 0) AS chunkBytes FROM sf_collector_chunks'
    ).get();
    return Number(row?.chunkBytes || 0);
  }

  function visitorRowCount() {
    const tables = ['view_events', 'visit_daily', 'visit_uniques', 'seeder_history', 'rate_limits', 'sf_refresh_status'];
    let total = 0;
    for (const t of tables) total += Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
    return total;
  }

  return { db, query, stats, totalEncodedBytes, visitorRowCount };
}

function makeSyntheticEditionFiles(dayIdx, editionId) {
  // Realistic changing edition (~300 KB raw) where ~95% of catalogue entries remain
  // stable across days and ~5% change seeder counts, exercising real SFDELTA1 delta packs.
  const files = new Map();
  const models = [];
  for (let i = 0; i < 600; i++) {
    const changed = (i % 20) === (dayIdx % 20);
    const seeders = changed ? ((i * 7 + dayIdx * 3) % 25) : (i % 15);
    const pad = `magnet:?xt=urn:btih:${String(i).padStart(40, 'b')}&dn=org-model-${i}-Q4_K_M.gguf&tr=udp://tracker.opentrackr.org:1337/announce`;
    models.push({ repo: `org/model-${String(i).padStart(4, '0')}`, seeders, quant: 'Q4_K_M', format: 'gguf', license: 'apache-2.0', sizeBytes: 4200000000 + i * 1024, magnet: pad });
  }
  const indexBuf = Buffer.from(JSON.stringify({ editionId, day: dayIdx, models }));
  const indexSha = sha(indexBuf);
  const indexPath = `data/search-index.${indexSha.slice(0, 12)}.json`;
  files.set(indexPath, indexBuf);
  files.set('index.html', Buffer.from(`<!doctype html><html lang="en-AU"><body data-edition-id="${editionId}">Day ${dayIdx}</body></html>`));
  files.set('exports/catalog.json', Buffer.from(JSON.stringify({ total: models.length, day: dayIdx, items: models })));
  files.set('data/history.json', Buffer.from(JSON.stringify({ editionId, repos: { 'org/model-0000': [{ day: dayIdx, seeders: models[0].seeders }] } })));
  files.set('exports/snapshot.json.gz', gzipSync(Buffer.from(JSON.stringify({ pirateface: { fetchedAt: Date.parse('2026-12-31T00:00:00Z') + dayIdx * 86_400_000, rows: models } }))));
  for (let s = 0; s < 8; s++) {
    const shard = models.slice(s * 75, (s + 1) * 75);
    files.set(`data/models/0${s}.json`, Buffer.from(JSON.stringify({ models: Object.fromEntries(shard.map(m => [m.repo, m])) })));
  }
  const digests = {};
  for (const [p, b] of files) digests[p] = sha(b);
  const manifest = {
    editionId,
    completeness: 'complete',
    generatedAt: new Date(Date.parse('2026-12-31T00:00:00Z') + dayIdx * 86_400_000).toISOString(),
    searchIndexPath: indexPath,
    digests,
  };
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  return files;
}

function makeSyntheticCheckpointFiles(dayIdx, historyIds = []) {
  const files = new Map();
  const ids = [...new Set([...historyIds, `ed-day-${String(dayIdx).padStart(3, '0')}`])];
  for (const id of ids) {
    files.set(`collection/ledgers/${id}.json`, Buffer.from(JSON.stringify({
      schemaVersion: 1,
      editionId: id,
      completeness: 'complete',
      records: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`pirateface:org/model-${i}`, { repo: `org/model-${i}`, editionId: id }])),
    })));
  }
  files.set('collection/pending-discoveries.json', Buffer.from(JSON.stringify({ day: dayIdx, pending: [] })));
  return files;
}

async function publishCycle(mirror, dayIdx, now) {
  const lease = await mirror.acquire();
  assert.ok(lease, `expected lease on day ${dayIdx}`);
  try {
    const editionId = `ed-day-${String(dayIdx).padStart(3, '0')}`;
    const files = makeSyntheticEditionFiles(dayIdx, editionId);
    const prevId = lease.value.pointer?.currentEditionId || null;
    const prevRef = prevId ? lease.value.editions[prevId] : null;
    const { ref } = await mirror.editions.save(files, { previous: prevRef });
    const prevHistory = Array.isArray(lease.value.pointer?.history) ? lease.value.pointer.history : [];
    const { ref: cpRef } = await mirror.private.save(makeSyntheticCheckpointFiles(dayIdx, prevHistory), { previous: lease.value.checkpoint || null });
    await mirror.update(v => {
      mirror.owned(v, lease.owner);
      v.editions[editionId] = ref;
      v.checkpoint = cpRef;
      const history = Array.isArray(v.pointer?.history) ? [...v.pointer.history] : [];
      history.push(editionId);
      v.pointer = {
        currentEditionId: editionId,
        previousEditionId: prevId,
        completeness: 'complete',
        publishedAt: new Date(now).toISOString(),
        publishedAtMs: now,
        editionGeneratedAt: new Date(now).toISOString(),
        history,
        lastAttempt: { ok: true, at: new Date(now).toISOString(), atMs: now, windowId: new Date(now).toISOString().slice(0, 10), editionId },
      };
      v.commitId = randomUUID();
      return v;
    });
    return { editionId, ref, files };
  } finally {
    await mirror.release(lease.owner);
  }
}

test('Retention protects active leases, live checkpoints, only usable copy, and recovers from interrupted compaction', async () => {
  const collector = createInstrumentedD1(join(process.cwd(), 'deploy/cloudflare/collector.sql'));
  let now = Date.parse('2026-12-31T01:00:00Z');
  const mirror = cloudflareMirror(collector.query, 'production', () => now);

  // Publish Day 1 (only usable copy)
  const d1 = await publishCycle(mirror, 1, now);
  // Pruning with only 1 edition must keep it intact
  const rSingle = await compactAndPruneCollectorD1({ query: collector.query, mirror, namespace: 'production', clock: () => now });
  assert.equal(rSingle.pruned, true);
  assert.deepEqual(rSingle.keptEditions, [d1.editionId]);
  await mirror.verifyEdition((await mirror.read()).value.editions[d1.editionId], d1.editionId);

  // Publish Day 2 and Day 3 (deltas on Day 1)
  now += 86_400_000;
  const d2 = await publishCycle(mirror, 2, now);
  now += 86_400_000;
  const d3 = await publishCycle(mirror, 3, now);

  // Inject an abandoned upload chunk (no parent row in sf_collector_objects)
  await collector.query(
    "INSERT INTO sf_collector_chunks(namespace,kind,object_key,chunk_group,part,data) VALUES('production','editions','packs/abandoned','abandoned-digest',0,'AAAA')"
  );

  // Active lease must block concurrent retention
  const externalLease = await mirror.acquire();
  assert.ok(externalLease);
  const locked = await compactAndPruneCollectorD1({ query: collector.query, mirror, namespace: 'production', clock: () => now });
  assert.equal(locked.status, 'locked');
  await mirror.release(externalLease.owner);

  // Inject interrupted compaction (crash right after pack_uploaded, before control.json update)
  await assert.rejects(compactAndPruneCollectorD1({
    query: collector.query, mirror, namespace: 'production', clock: () => now,
    onStep: async (step) => {
      if (step === 'pack_uploaded') throw new Error('Simulated crash mid-compaction');
    },
  }), /Simulated crash mid-compaction/);

  // After crash, active edition, rollback edition, and live checkpoint must all still be 100% readable!
  const afterCrash = (await mirror.read()).value;
  await mirror.verifyEdition(afterCrash.editions[d3.editionId], d3.editionId);
  await mirror.verifyEdition(afterCrash.editions[d2.editionId], d2.editionId);
  assert.ok(afterCrash.checkpoint);
  await mirror.private.index(afterCrash.checkpoint);

  // Subsequent normal compaction & pruning succeeds and sweeps abandoned chunks + old Day 1 edition + superseded control.json chunks
  const ok = await compactAndPruneCollectorD1({ query: collector.query, mirror, namespace: 'production', clock: () => now });
  assert.equal(ok.pruned, true);
  assert.deepEqual(ok.keptEditions.sort(), [d2.editionId, d3.editionId].sort());
  assert.equal(ok.prunedEditions, 1);
  assert.ok(ok.deletedObjects >= 1);
  assert.ok(ok.deletedChunks >= 1);

  // Abandoned chunk is gone
  const abandonedLeft = await collector.query("SELECT COUNT(*) AS n FROM sf_collector_chunks WHERE object_key='packs/abandoned'");
  assert.equal(Number(abandonedLeft[0].n), 0);

  // Only 1 control.json chunk_group remains (superseded versions bounded!)
  const ctrlGroups = await collector.query("SELECT COUNT(DISTINCT chunk_group) AS n FROM sf_collector_chunks WHERE object_key='control.json'");
  assert.equal(Number(ctrlGroups[0].n), 1);

  // Active edition, rollback edition, and checkpoint all verify cleanly
  const finalState = (await mirror.read()).value;
  await mirror.verifyEdition(finalState.editions[d3.editionId], d3.editionId);
  await mirror.verifyEdition(finalState.editions[d2.editionId], d2.editionId);
  await mirror.private.index(finalState.checkpoint);
});

test('90-cycle D1 simulation with changing data, failures, interrupted compaction, rollback, recovery and portable backup/restore', async () => {
  const collector = createInstrumentedD1(join(process.cwd(), 'deploy/cloudflare/collector.sql'));
  const visitors = createInstrumentedD1(join(process.cwd(), 'deploy/cloudflare/visitors.sql'));
  let now = Date.parse('2026-12-31T01:00:00Z');
  const mirror = cloudflareMirror(collector.query, 'production', () => now);

  let peakCollectorBytes = 0;
  let peakCycleDurationMs = 0;
  let peakCycleApiCalls = 0;
  let peakCycleRowsRead = 0;
  let peakCycleRowsWritten = 0;
  let injectedFailures = 0;
  let interruptedCompactions = 0;
  let rollbacks = 0;
  let latestPublished = null;

  for (let day = 1; day <= 90; day++) {
    now += 86_400_000;
    const t0 = performance.now();
    const api0 = collector.stats.apiCalls + visitors.stats.apiCalls;
    const rr0 = collector.stats.rowsRead + visitors.stats.rowsRead;
    const rw0 = collector.stats.rowsWritten + visitors.stats.rowsWritten;

    // Seed visitor DB rows (history + residual rate limits / views / visits) to verify pruning bounds visitor DB too
    const dayStr = new Date(now).toISOString().slice(0, 10);
    await visitors.query(
      'INSERT OR REPLACE INTO seeder_history(repo,day,seeders,at_risk,recorded_at,edition_id) VALUES(?,?,?,?,?,?)',
      ['org/model-0', dayStr, day % 20, 0, now, `ed-day-${day}`]
    );
    await visitors.query(
      'INSERT OR REPLACE INTO rate_limits(bucket_key,count,expires_at) VALUES(?,?,?)',
      [`bucket-${day}`, 1, now - 1000]
    );
    await visitors.query(
      'INSERT OR IGNORE INTO view_events(mirror_id,repo,hour_bucket,dedupe_key,created_at) VALUES(?,?,?,?,?)',
      ['cloudflare-production', 'org/model-0', day, `k-${day}`, now - 72 * 3600_000]
    );
    await visitors.query(
      'INSERT OR REPLACE INTO visit_daily(mirror_id,day,page_views,unique_visitors) VALUES(?,?,?,?)',
      ['cloudflare-production', dayStr, 10, 5]
    );

    // Inject collection failures on days 15, 45, 75 (previous edition must survive intact!)
    if (day === 15 || day === 45 || day === 75) {
      injectedFailures++;
      await visitors.query(
        'INSERT OR REPLACE INTO sf_refresh_status(namespace,failed,at_ms,accepted_edition_id) VALUES(?,?,?,?)',
        ['production', 1, now, latestPublished?.editionId || null]
      );
      const cur = (await mirror.read()).value;
      assert.equal(cur.pointer.currentEditionId, latestPublished.editionId);
      await mirror.verifyEdition(cur.editions[latestPublished.editionId], latestPublished.editionId);
    } else {
      latestPublished = await publishCycle(mirror, day, now);
      await visitors.query(
        'INSERT OR REPLACE INTO sf_refresh_status(namespace,failed,at_ms,accepted_edition_id) VALUES(?,?,?,?)',
        ['production', 0, now, latestPublished.editionId]
      );

      // Measure peak bytes BEFORE pruning (captures temporary copies!)
      peakCollectorBytes = Math.max(peakCollectorBytes, collector.totalEncodedBytes());

      // Inject interrupted compaction on days 30 and 60, then recover cleanly
      if (day === 30 || day === 60) {
        interruptedCompactions++;
        await assert.rejects(compactAndPruneCollectorD1({
          query: collector.query, mirror, namespace: 'production', clock: () => now,
          onStep: async (step) => {
            peakCollectorBytes = Math.max(peakCollectorBytes, collector.totalEncodedBytes());
            if (step === 'index_uploaded' || step === 'control_updated') throw new Error('Simulated interrupted compaction');
          },
        }), /Simulated interrupted compaction/);
        peakCollectorBytes = Math.max(peakCollectorBytes, collector.totalEncodedBytes());
      }

      // Run bounded retention (collector + visitor DB)
      await compactAndPruneCollectorD1({
        query: collector.query, mirror, namespace: 'production', clock: () => now,
        onStep: async () => {
          peakCollectorBytes = Math.max(peakCollectorBytes, collector.totalEncodedBytes());
        },
      });
      await pruneVisitorD1(visitors.query, { now, historyDays: 90, visitDays: 30 });
      peakCollectorBytes = Math.max(peakCollectorBytes, collector.totalEncodedBytes());

      // Exercise rollback & recovery on day 50
      if (day === 50) {
        rollbacks++;
        const beforeRb = (await mirror.read()).value;
        const prevId = beforeRb.pointer.previousEditionId;
        const rb = await mirror.rollback(prevId);
        assert.equal(rb.rolledBack, true);
        assert.equal(rb.editionId, prevId);
        // Roll forward back to day 50
        const rf = await mirror.rollback(latestPublished.editionId);
        assert.equal(rf.rolledBack, true);
        assert.equal(rf.editionId, latestPublished.editionId);
      }
    }

    const elapsed = performance.now() - t0;
    peakCycleDurationMs = Math.max(peakCycleDurationMs, elapsed);
    peakCycleApiCalls = Math.max(peakCycleApiCalls, (collector.stats.apiCalls + visitors.stats.apiCalls) - api0);
    peakCycleRowsRead = Math.max(peakCycleRowsRead, (collector.stats.rowsRead + visitors.stats.rowsRead) - rr0);
    peakCycleRowsWritten = Math.max(peakCycleRowsWritten, (collector.stats.rowsWritten + visitors.stats.rowsWritten) - rw0);
  }

  const endCollectorBytes = collector.totalEncodedBytes();
  const endState = (await mirror.read()).value;
  assert.equal(Object.keys(endState.editions).length, 2, 'Must retain exactly active + rollback edition');
  assert.ok(endState.checkpoint, 'Live checkpoint must be retained');
  assert.ok(endCollectorBytes < 500 * 1024 * 1024, 'Collector DB must remain well below 500 MB');

  // Visitor DB bounded checks
  const expiredRates = await visitors.query('SELECT COUNT(*) AS n FROM rate_limits');
  assert.equal(Number(expiredRates[0].n), 0);
  const oldViews = await visitors.query('SELECT COUNT(*) AS n FROM view_events');
  assert.equal(Number(oldViews[0].n), 0);
  const visitDays = await visitors.query('SELECT COUNT(*) AS n FROM visit_daily');
  assert.ok(Number(visitDays[0].n) <= 31);
  const histRows = await visitors.query('SELECT COUNT(*) AS n FROM seeder_history');
  assert.ok(Number(histRows[0].n) <= 91);

  // Portable backup and restore into a brand-new empty D1 database after 90 cycles
  const backupDir = join(RUN_ROOT, 'backup-after-90');
  await backupRemote({ mirror, out: backupDir, source: 'cloudflare-90-cycle', clock: () => now });
  const verified = await verifyBackup(backupDir);
  assert.ok(verified && Array.isArray(verified.editions) && verified.editions.length >= 2);

  const restoredCollector = createInstrumentedD1(join(process.cwd(), 'deploy/cloudflare/collector.sql'));
  const restoredMirror = cloudflareMirror(restoredCollector.query, 'production', () => now);
  await restoreRemote({ backup: backupDir, mirror: restoredMirror });
  const restoredState = (await restoredMirror.read()).value;
  assert.equal(restoredState.pointer.currentEditionId, endState.pointer.currentEditionId);
  assert.equal(restoredState.pointer.previousEditionId, endState.pointer.previousEditionId);

  // Verify byte-for-byte restoration of active edition files
  const outRestore = join(RUN_ROOT, 'restored-active');
  await restoredMirror.editions.restore(restoredState.editions[latestPublished.editionId], outRestore);
  for (const [rel, expectedBytes] of latestPublished.files) {
    assert.equal(existsSync(join(outRestore, rel)), true, `missing restored file: ${rel}`);
    assert.equal(sha(readFileSync(join(outRestore, rel))), sha(expectedBytes), `checksum mismatch on ${rel}`);
  }

  console.log('[METRICS] 90-cycle D1 retention:', JSON.stringify({
    cycles: 90,
    injectedFailures,
    interruptedCompactions,
    rollbacks,
    peakCollectorBytes,
    endCollectorBytes,
    totalApiCalls: collector.stats.apiCalls + visitors.stats.apiCalls,
    peakCycleApiCalls,
    totalRowsRead: collector.stats.rowsRead + visitors.stats.rowsRead,
    peakCycleRowsRead,
    totalRowsWritten: collector.stats.rowsWritten + visitors.stats.rowsWritten,
    peakCycleRowsWritten,
    peakCycleDurationMs: Number(peakCycleDurationMs.toFixed(1)),
    visitorRowsRemaining: visitors.visitorRowCount(),
  }));
});
