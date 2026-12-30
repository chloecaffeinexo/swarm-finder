// Local filesystem immutable edition store with atomic pointer switching,
// instant rollback without rebuilding, failed-attempt recording, and full
// backup/restore from an empty directory. NEVER runs destructive recursive deletion.

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateCandidateEdition, writeFailureReport } from '../publication-gate.mjs';
import { shareEditionInto } from './shared-edition.mjs';

function atomicWriteJson(filePath, obj) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

function atomicUpdateSymlink(linkPath, target) {
  mkdirSync(dirname(linkPath), { recursive: true });
  const tmpLink = `${linkPath}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  symlinkSync(target, tmpLink, 'dir');
  renameSync(tmpLink, linkPath);
}

export class LocalEditionStore {
  constructor(rootDir) {
    this.rootDir = resolve(rootDir);
    this.editionsDir = join(this.rootDir, 'editions');
    this.reportsDir = join(this.rootDir, 'reports');
    this.pointerPath = join(this.rootDir, 'current.json');
    this.currentLink = join(this.rootDir, 'current');
    mkdirSync(this.editionsDir, { recursive: true });
    mkdirSync(this.reportsDir, { recursive: true });
  }

  getPointer() {
    if (!existsSync(this.pointerPath)) return null;
    try {
      return JSON.parse(readFileSync(this.pointerPath, 'utf8'));
    } catch {
      return null;
    }
  }

  getEditionDir(editionId) {
    return join(this.editionsDir, editionId);
  }

  getCurrentEditionDir() {
    const ptr = this.getPointer();
    if (!ptr?.currentEditionId) return null;
    const dir = this.getEditionDir(ptr.currentEditionId);
    return existsSync(dir) ? dir : null;
  }

  listEditions() {
    if (!existsSync(this.editionsDir)) return [];
    return readdirSync(this.editionsDir)
      .filter(name => {
        const p = join(this.editionsDir, name);
        try { return lstatSync(p).isDirectory() && existsSync(join(p, 'manifest.json')); }
        catch { return false; }
      })
      .sort();
  }

  // Stage an already-built candidate edition directory into editions/<editionId> (immutable).
  // Refuses to overwrite an existing editionId to preserve immutability.
  stageEdition(editionId, sourceDir, { shareImmutableFiles = false } = {}) {
    const destDir = this.getEditionDir(editionId);
    if (existsSync(destDir)) {
      throw new Error(`Edition ${editionId} already exists; immutable editions cannot be overwritten in place`);
    }
    const stagingDir = join(this.editionsDir, `.${editionId}.staging.${randomUUID().slice(0, 8)}`);
    if (shareImmutableFiles) shareEditionInto(sourceDir, stagingDir);
    else cpSync(sourceDir, stagingDir, { recursive: true });
    renameSync(stagingDir, destDir);
    return destDir;
  }

  // Record a failed refresh attempt without modifying the active edition or its timestamps.
  recordFailedAttempt({ windowId = null, editionId = null, reason = 'refresh failed', reportPath = null, now = Date.now() } = {}) {
    const prev = this.getPointer() || {
      currentEditionId: null,
      previousEditionId: null,
      publishedAt: null,
      completeness: 'partial',
      history: [],
    };
    const next = {
      ...prev,
      lastAttempt: {
        at: new Date(now).toISOString(),
        atMs: now,
        ok: false,
        windowId,
        editionId,
        reason,
        reportPath,
      },
    };
    atomicWriteJson(this.pointerPath, next);
    return next;
  }

  // Validate a candidate edition through the mandatory publication gate and atomically
  // switch the live pointer only if ALL checks pass.
  publishEdition({
    editionId,
    candidateLedger,
    previousLedger = null,
    thresholds = undefined,
    allowPartialLegacy = false,
    now = Date.now(),
  }) {
    const editionDir = this.getEditionDir(editionId);
    if (!existsSync(editionDir)) {
      throw new Error(`Edition directory does not exist: ${editionDir}`);
    }

    const validation = validateCandidateEdition({
      candidateLedger,
      previousLedger,
      editionDir,
      thresholds,
      now,
      allowPartialLegacy,
    });

    if (!validation.ok) {
      const reportPath = writeFailureReport(this.reportsDir, validation, {
        editionId,
        windowId: candidateLedger?.windowId || null,
        now,
      });
      const reason = validation.status === 'quarantined'
        ? `Quarantined: ${validation.quarantineReasons.map(r => r.detail).join('; ')}`
        : `Rejected: ${validation.failures.map(f => f.detail).join('; ')}`;
      this.recordFailedAttempt({
        windowId: candidateLedger?.windowId || null,
        editionId,
        reason,
        reportPath,
        now,
      });
      return { published: false, status: validation.status, validation, reportPath };
    }

    const prev = this.getPointer();
    const prevCurrent = prev?.currentEditionId || null;
    const history = Array.isArray(prev?.history) ? [...prev.history] : [];
    if (!history.includes(editionId)) history.push(editionId);

    const manifest = JSON.parse(readFileSync(join(editionDir, 'manifest.json'), 'utf8'));
    const publishedAt = new Date(now).toISOString();

    const pointer = {
      currentEditionId: editionId,
      previousEditionId: prevCurrent && prevCurrent !== editionId ? prevCurrent : (prev?.previousEditionId || null),
      publishedAt,
      publishedAtMs: now,
      editionGeneratedAt: manifest.generatedAt || publishedAt,
      completeness: manifest.completeness || candidateLedger?.completeness || 'partial',
      history,
      lastAttempt: {
        at: publishedAt,
        atMs: now,
        ok: true,
        windowId: candidateLedger?.windowId || null,
        editionId,
        reason: null,
        reportPath: null,
      },
    };

    atomicUpdateSymlink(this.currentLink, join('editions', editionId));
    atomicWriteJson(this.pointerPath, pointer);

    return { published: true, status: 'accepted', pointer, validation };
  }

  // Instant atomic rollback to previousEditionId (or a specified editionId) without rebuilding.
  rollbackEdition(targetEditionId = null, { now = Date.now(), reason = 'manual rollback' } = {}) {
    const prev = this.getPointer();
    if (!prev) throw new Error('No published edition pointer exists');
    const target = targetEditionId || prev.previousEditionId;
    if (!target) throw new Error('No previous edition available for rollback');
    const targetDir = this.getEditionDir(target);
    if (!existsSync(join(targetDir, 'manifest.json'))) {
      throw new Error(`Rollback target edition not found or incomplete: ${target}`);
    }

    const manifest = JSON.parse(readFileSync(join(targetDir, 'manifest.json'), 'utf8'));
    const next = {
      ...prev,
      currentEditionId: target,
      previousEditionId: prev.currentEditionId !== target ? prev.currentEditionId : prev.previousEditionId,
      completeness: manifest.completeness || prev.completeness,
      rolledBackAt: new Date(now).toISOString(),
      rollbackReason: reason,
    };

    atomicUpdateSymlink(this.currentLink, join('editions', target));
    atomicWriteJson(this.pointerPath, next);
    return { rolledBack: true, pointer: next };
  }

  // Export all editions + pointer + reports into a fresh backup directory.
  exportBackup(backupDir) {
    const dest = resolve(backupDir);
    mkdirSync(dest, { recursive: true });
    if (existsSync(this.editionsDir)) {
      cpSync(this.editionsDir, join(dest, 'editions'), { recursive: true });
    }
    if (existsSync(this.pointerPath)) {
      cpSync(this.pointerPath, join(dest, 'current.json'));
    }
    if (existsSync(this.reportsDir)) {
      cpSync(this.reportsDir, join(dest, 'reports'), { recursive: true });
    }
    return { backupDir: dest, editions: this.listEditions() };
  }

  // Restore into this store (typically starting from an empty directory).
  restoreBackup(backupDir) {
    const src = resolve(backupDir);
    if (!existsSync(join(src, 'editions'))) {
      throw new Error(`Backup directory missing editions/: ${src}`);
    }
    mkdirSync(this.editionsDir, { recursive: true });
    cpSync(join(src, 'editions'), this.editionsDir, { recursive: true });
    if (existsSync(join(src, 'reports'))) {
      mkdirSync(this.reportsDir, { recursive: true });
      cpSync(join(src, 'reports'), this.reportsDir, { recursive: true });
    }
    if (existsSync(join(src, 'current.json'))) {
      cpSync(join(src, 'current.json'), this.pointerPath);
      const ptr = this.getPointer();
      if (ptr?.currentEditionId && existsSync(this.getEditionDir(ptr.currentEditionId))) {
        atomicUpdateSymlink(this.currentLink, join('editions', ptr.currentEditionId));
      }
    }
    return { restoredEditions: this.listEditions(), pointer: this.getPointer() };
  }
}
