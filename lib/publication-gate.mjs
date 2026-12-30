// Provider-independent mandatory publication gate.
// Enforces 100% reconciliation of required known identities, zero unresolved
// required records, mandatory source health, pagination completeness,
// shrinkage/churn quarantine (>5% shrinkage or >10% infohash churn),
// artefact & editionId consistency, and SHA-256 integrity verification.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { RECORD_STATES } from './collection-ledger.mjs';

export const DEFAULT_GATE_THRESHOLDS = Object.freeze({
  maxShrinkageRatio: 0.05,  // Quarantine if catalogue shrinks > 5%
  maxHashChurnRatio: 0.10,  // Quarantine if infohash churn > 10%
  maxFutureSkewMs: 5 * 60 * 1000,
});

export function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function computeCatalogueChurn(previousRecords = {}, candidateRecords = {}) {
  const prevKeys = Object.keys(previousRecords).filter(k => previousRecords[k]?.site !== 'opentrackr');
  const candKeys = Object.keys(candidateRecords).filter(k => candidateRecords[k]?.site !== 'opentrackr');
  const prevCount = prevKeys.length;
  const candCount = candKeys.length;

  const shrinkageRatio = prevCount > 0 ? Math.max(0, (prevCount - candCount) / prevCount) : 0;

  const prevHashes = new Set(
    prevKeys.map(k => String(previousRecords[k]?.infohash || '').toLowerCase()).filter(Boolean),
  );
  const candHashes = new Set(
    candKeys.map(k => String(candidateRecords[k]?.infohash || '').toLowerCase()).filter(Boolean),
  );

  let removedHashes = 0;
  for (const h of prevHashes) if (!candHashes.has(h)) removedHashes++;
  let addedHashes = 0;
  for (const h of candHashes) if (!prevHashes.has(h)) addedHashes++;

  const unionSize = new Set([...prevHashes, ...candHashes]).size;
  const hashChurnRatio = unionSize > 0 ? (removedHashes + addedHashes) / unionSize : 0;

  return {
    prevCount,
    candCount,
    shrinkageRatio,
    prevHashCount: prevHashes.size,
    candHashCount: candHashes.size,
    removedHashes,
    addedHashes,
    hashChurnRatio,
  };
}

export function validateCandidateEdition({
  candidateLedger,
  previousLedger = null,
  editionDir = null,
  manifest = null,
  thresholds = DEFAULT_GATE_THRESHOLDS,
  now = Date.now(),
  allowPartialLegacy = false,
} = {}) {
  const t = { ...DEFAULT_GATE_THRESHOLDS, ...(thresholds || {}) };
  const checks = [];
  const failures = [];
  const quarantineReasons = [];
  const warnings = [];

  const recordCheck = (name, ok, detail, { quarantine = false } = {}) => {
    checks.push({ name, ok, detail, quarantine });
    if (!ok) {
      if (quarantine) quarantineReasons.push({ name, detail });
      else failures.push({ name, detail });
    }
  };

  if (!candidateLedger || typeof candidateLedger !== 'object') {
    recordCheck('ledger_present', false, 'Candidate collection ledger is missing');
    return {
      ok: false,
      status: 'rejected',
      checks,
      failures,
      quarantineReasons,
      warnings,
      unresolvedRecords: [],
      metrics: {},
    };
  }

  // 1. 100% of required known identities reconciled
  recordCheck('complete_collection', allowPartialLegacy ||
    (candidateLedger.completeness === 'complete' && previousLedger && Object.keys(previousLedger.records || {}).length > 0),
    'A complete collection and a prior inventory are required unless importing a legacy baseline.');
  const prevRequired = Object.values(previousLedger?.records || {}).filter(r => r.required !== false && r.site !== 'opentrackr');
  const candRecords = candidateLedger.records || {};
  const tombstones = candidateLedger.tombstones || {};
  const missingKnown = [];
  for (const rec of prevRequired) {
    const present = candRecords[rec.id];
    const removed = tombstones[rec.id];
    if (!present && !removed) {
      missingKnown.push({ id: rec.id, site: rec.site, repo: rec.repo, reason: 'missing from candidate ledger and tombstones' });
    } else if (present && present.state === RECORD_STATES.UNRESOLVED) {
      missingKnown.push({ id: rec.id, site: rec.site, repo: rec.repo, reason: 'marked unresolved' });
    }
  }
  recordCheck(
    'known_identities_reconciled',
    allowPartialLegacy || missingKnown.length === 0,
    missingKnown.length === 0
      ? `All ${prevRequired.length} required known identities reconciled`
      : `${missingKnown.length} of ${prevRequired.length} required known identities not reconciled`,
  );

  // 2. Zero unresolved required records
  const unresolvedList = Array.isArray(candidateLedger.unresolved) ? candidateLedger.unresolved : [];
  recordCheck(
    'zero_unresolved_records',
    allowPartialLegacy || unresolvedList.length === 0,
    unresolvedList.length === 0
      ? 'Zero unresolved required records'
      : `${unresolvedList.length} unresolved required record(s)`,
  );

  // 3. All mandatory sources successfully checked & pagination completed
  const sourceStatuses = Object.values(candidateLedger.sourceStatus || {});
  const failedMandatory = sourceStatuses.filter(s => s.mandatory !== false && !s.ok);
  const incompletePagination = sourceStatuses.filter(s => s.mandatory !== false && s.paginationComplete === false);
  const truncatedSources = sourceStatuses.filter(s => s.mandatory !== false && s.truncated === true);

  recordCheck(
    'mandatory_sources_healthy',
    allowPartialLegacy || failedMandatory.length === 0,
    failedMandatory.length === 0
      ? `All ${sourceStatuses.filter(s => s.mandatory !== false).length} mandatory sources healthy`
      : `Mandatory source failure(s): ${failedMandatory.map(s => `${s.id} (${s.failureReason || 'failed'})`).join(', ')}`,
  );
  recordCheck(
    'pagination_complete',
    allowPartialLegacy || incompletePagination.length === 0,
    incompletePagination.length === 0
      ? 'All mandatory source pagination complete'
      : `Incomplete pagination on: ${incompletePagination.map(s => s.id).join(', ')}`,
  );
  recordCheck(
    'no_silent_truncation',
    allowPartialLegacy || truncatedSources.length === 0,
    truncatedSources.length === 0
      ? 'No truncation flags reported'
      : `Truncation detected on: ${truncatedSources.map(s => s.id).join(', ')}`,
  );

  // 4. No unexplained duplicate identities
  const dupes = Array.isArray(candidateLedger.duplicateIdentities) ? candidateLedger.duplicateIdentities : [];
  recordCheck(
    'no_duplicate_identities',
    dupes.length === 0,
    dupes.length === 0 ? 'Zero unexplained duplicate identities' : `${dupes.length} duplicate identity collision(s)`,
  );

  // 5. Row validation & licence-gate invariants & valid timestamps
  const rowErrors = [];
  const timestampErrors = [];
  for (const rec of Object.values(candRecords)) {
    const row = rec.row;
    if (!row || typeof row !== 'object') {
      rowErrors.push(`${rec.id}: missing row payload`);
      continue;
    }
    if (rec.site !== 'opentrackr' && !row.repo && !row.title) {
      rowErrors.push(`${rec.id}: missing repo and title`);
    }
    if (row.gated) {
      if (row.magnet || row.infohash) {
        rowErrors.push(`${rec.id}: licence-gated row illegally carries magnet/infohash`);
      }
      if (!row.url) {
        rowErrors.push(`${rec.id}: licence-gated row missing source acceptance URL`);
      }
    }
    if (rec.successfulCheckAt != null && (!Number.isFinite(rec.successfulCheckAt) || rec.successfulCheckAt > now + t.maxFutureSkewMs)) {
      timestampErrors.push(`${rec.id}: invalid successfulCheckAt (${rec.successfulCheckAt})`);
    }
    if (rec.originalMeasurementAt != null && (!Number.isFinite(rec.originalMeasurementAt) || rec.originalMeasurementAt > now + t.maxFutureSkewMs)) {
      timestampErrors.push(`${rec.id}: invalid originalMeasurementAt (${rec.originalMeasurementAt})`);
    }
  }
  recordCheck(
    'rows_and_gates_valid',
    rowErrors.length === 0,
    rowErrors.length === 0 ? `Validated ${Object.keys(candRecords).length} listing rows and licence gates` : rowErrors.slice(0, 5).join('; '),
  );
  recordCheck(
    'timestamps_valid',
    timestampErrors.length === 0,
    timestampErrors.length === 0 ? 'All source timestamps valid' : timestampErrors.slice(0, 5).join('; '),
  );

  // 6. Shrinkage (>5%) & hash churn (>10%) quarantine checks
  const churn = computeCatalogueChurn(previousLedger?.records || {}, candRecords);
  if (churn.prevCount > 0) {
    recordCheck(
      'shrinkage_within_threshold',
      churn.shrinkageRatio <= t.maxShrinkageRatio,
      `Shrinkage ${(churn.shrinkageRatio * 100).toFixed(2)}% (${churn.prevCount} -> ${churn.candCount}, limit ${(t.maxShrinkageRatio * 100).toFixed(1)}%)`,
      { quarantine: true },
    );
    recordCheck(
      'hash_churn_within_threshold',
      churn.hashChurnRatio <= t.maxHashChurnRatio,
      `Infohash churn ${(churn.hashChurnRatio * 100).toFixed(2)}% (-${churn.removedHashes}/+${churn.addedHashes}, limit ${(t.maxHashChurnRatio * 100).toFixed(1)}%)`,
      { quarantine: true },
    );
  }

  // 7. Edition artefacts, editionId consistency, compressed snapshot, search index, exports, feeds & SHA-256 integrity
  if (editionDir) {
    const manifestPath = join(editionDir, 'manifest.json');
    const loadedManifest = manifest || (existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null);
    if (!loadedManifest || !loadedManifest.editionId) {
      recordCheck('manifest_present', false, 'manifest.json missing or lacks editionId');
    } else {
      recordCheck('edition_completeness', allowPartialLegacy || loadedManifest.completeness === 'complete',
        'A partial edition requires explicit legacy import.');
      recordCheck('manifest_present', true, `Manifest loaded for edition ${loadedManifest.editionId}`);

      const requiredArtefacts = [
        'exports/snapshot.json.gz',
        'exports/catalog.json',
        'exports/catalog.csv',
        'feeds/atom.xml',
        'feeds/feed.json',
        'data/status.json',
        'data/sources.json',
        'data/popular.json',
        'data/at-risk.json',
        'data/worth-saving.json',
        'sitemap.xml',
        'index.html',
      ];
      if (loadedManifest.searchIndexPath) requiredArtefacts.push(loadedManifest.searchIndexPath);
      if (loadedManifest.browserSearch) {
        requiredArtefacts.push(loadedManifest.browserSearch.clientPath, loadedManifest.browserSearch.runtimePath);
      }

      if (loadedManifest.pageAssets) {
        requiredArtefacts.push(...Object.values(loadedManifest.pageAssets));
      }

      const missingArtefacts = requiredArtefacts.filter(rel => !existsSync(join(editionDir, rel)));
      recordCheck(
        'required_artefacts_present',
        missingArtefacts.length === 0,
        missingArtefacts.length === 0
          ? `All ${requiredArtefacts.length} required edition artefacts present`
          : `Missing artefacts: ${missingArtefacts.join(', ')}`,
      );

      // Verify compressed snapshot decompresses and parses cleanly
      const snapPath = join(editionDir, 'exports/snapshot.json.gz');
      if (existsSync(snapPath)) {
        try {
          const parsedSnap = JSON.parse(gunzipSync(readFileSync(snapPath)).toString('utf8'));
          const okSnap = parsedSnap && typeof parsedSnap === 'object' && Object.keys(parsedSnap).length > 0;
          recordCheck('snapshot_valid_gzip_json', okSnap, okSnap ? 'Compressed snapshot valid' : 'Snapshot JSON empty');
        } catch (err) {
          recordCheck('snapshot_valid_gzip_json', false, `Snapshot decompression/parse failed: ${err.message}`);
        }
      }

      // Verify matching editionId across key JSON files
      const idCheckFiles = ['data/status.json', 'data/sources.json', 'data/popular.json', 'data/at-risk.json', 'data/worth-saving.json'];
      if (loadedManifest.searchIndexPath && loadedManifest.searchIndexPath.endsWith('.json')) {
        idCheckFiles.push(loadedManifest.searchIndexPath);
      }
      const mismatchedIds = [];
      for (const rel of idCheckFiles) {
        const p = join(editionDir, rel);
        if (!existsSync(p)) continue;
        try {
          const doc = JSON.parse(readFileSync(p, 'utf8'));
          if (doc.editionId !== loadedManifest.editionId) {
            mismatchedIds.push(`${rel} (${doc.editionId} !== ${loadedManifest.editionId})`);
          }
        } catch (err) {
          mismatchedIds.push(`${rel} (invalid JSON: ${err.message})`);
        }
      }
      recordCheck(
        'edition_ids_consistent',
        mismatchedIds.length === 0,
        mismatchedIds.length === 0 ? `All checked files carry editionId ${loadedManifest.editionId}` : `Mismatched editionId: ${mismatchedIds.join(', ')}`,
      );

      // Verify SHA-256 integrity digests
      const digests = loadedManifest.digests || {};
      const digestEntries = Object.entries(digests);
      const digestMismatches = [];
      const inventory = new Set();
      function inspect(path, prefix = '') {
        for (const entry of readdirSync(path, {withFileTypes:true})) {
          const rel = prefix + entry.name;
          if (entry.isDirectory()) inspect(join(path, entry.name), rel + '/');
          else if (entry.isFile() && rel !== 'manifest.json') inventory.add(rel);
          else if (!entry.isFile()) digestMismatches.push(rel + ': unsupported entry');
        }
      }
      inspect(editionDir);
      for (const rel of inventory) {
        if (!Object.hasOwn(digests, rel)) digestMismatches.push(rel + ': missing digest');
      }
      for (const [rel, expectedHash] of digestEntries) {
        if (!inventory.has(rel)) {
          digestMismatches.push(rel + ': absent from inventory');
          continue;
        }
        const full = join(editionDir, rel);
        if (!existsSync(full)) {
          digestMismatches.push(`${rel}: missing`);
          continue;
        }
        const actual = sha256File(full);
        if (actual !== expectedHash) {
          digestMismatches.push(`${rel}: hash mismatch`);
        }
      }
      recordCheck(
        'sha256_integrity_verified',
        digestEntries.length > 0 && digestMismatches.length === 0,
        digestEntries.length === 0
          ? 'Manifest contains no SHA-256 digests'
          : (digestMismatches.length === 0
            ? `Verified SHA-256 digests for ${digestEntries.length} file(s)`
            : `Digest failures: ${digestMismatches.slice(0, 5).join(', ')}`),
      );
    }
  }

  let status = 'accepted';
  if (failures.length > 0) status = 'rejected';
  else if (quarantineReasons.length > 0) status = 'quarantined';

  return {
    ok: status === 'accepted',
    status,
    checks,
    failures,
    quarantineReasons,
    warnings,
    unresolvedRecords: [...missingKnown, ...unresolvedList],
    metrics: churn,
  };
}

export function writeFailureReport(reportDir, validationResult, meta = {}) {
  mkdirSync(reportDir, { recursive: true });
  const ts = new Date(meta.now || Date.now()).toISOString().replace(/[:.]/g, '-');
  const filename = `failure-report-${meta.editionId || meta.windowId || ts}-${ts}.json`;
  const reportPath = join(reportDir, filename);
  const report = {
    generatedAt: new Date(meta.now || Date.now()).toISOString(),
    editionId: meta.editionId || null,
    windowId: meta.windowId || null,
    status: validationResult.status,
    failures: validationResult.failures,
    quarantineReasons: validationResult.quarantineReasons,
    unresolvedCount: validationResult.unresolvedRecords.length,
    unresolvedRecords: validationResult.unresolvedRecords,
    metrics: validationResult.metrics,
  };
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  return reportPath;
}
