// Provider-independent transactional mutable state store backed by Node 22+
// built-in node:sqlite (DatabaseSync) in WAL mode with BEGIN IMMEDIATE atomic
// transactions for concurrent writes.
//
// Preserves:
//   - Per-mirror viewing ranks & rolling 24-hour view counts
//   - Aggregate visitor statistics
//   - Daily seeder history, trends, and days-at-risk (plus fallback to saved edition)
//   - Rate limiting (atomic counter increments)
//   - Backup & restore to/from a file
// Voting has been completely removed per Chloe's decision.

import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

function hashToken(value) {
  return createHash('sha256').update(String(value || '')).digest('hex').slice(0, 24);
}

function dayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

function hourBucket(ts) {
  return Math.floor(ts / HOUR_MS);
}

export class LocalMutableStore {
  constructor(dbPath, { mirrorId = 'primary', memory = false, serialized = null } = {}) {
    this.mirrorId = mirrorId;
    if (memory) {
      this.dbPath = ':memory:';
      this.db = new DatabaseSync(':memory:');
      if (serialized) this.db.deserialize(Buffer.from(serialized));
    } else {
      this.dbPath = resolve(dbPath);
      mkdirSync(dirname(this.dbPath), { recursive: true });
      this.db = new DatabaseSync(this.dbPath);
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA busy_timeout = 5000;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }
    this.#initSchema();
  }

  // Create an in-memory copy using the same schema and queries as the Linux store.
  static fromSerialized(bytes = null, { mirrorId = 'primary' } = {}) {
    return new LocalMutableStore(':memory:', { mirrorId, memory: true, serialized: bytes });
  }

  serialize() {
    return Buffer.from(this.db.serialize());
  }

  #initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS view_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mirror_id TEXT NOT NULL,
        repo TEXT NOT NULL,
        hour_bucket INTEGER NOT NULL,
        dedupe_key TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(mirror_id, repo, hour_bucket, dedupe_key)
      );
      CREATE INDEX IF NOT EXISTS idx_view_events_window ON view_events(mirror_id, created_at);

      CREATE TABLE IF NOT EXISTS visit_daily (
        mirror_id TEXT NOT NULL,
        day TEXT NOT NULL,
        page_views INTEGER NOT NULL DEFAULT 0,
        unique_visitors INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (mirror_id, day)
      );

      CREATE TABLE IF NOT EXISTS visit_uniques (
        mirror_id TEXT NOT NULL,
        day TEXT NOT NULL,
        visitor_hash TEXT NOT NULL,
        PRIMARY KEY (mirror_id, day, visitor_hash)
      );

      CREATE TABLE IF NOT EXISTS seeder_history (
        repo TEXT NOT NULL,
        day TEXT NOT NULL,
        seeders INTEGER,
        at_risk INTEGER NOT NULL DEFAULT 0,
        recorded_at INTEGER NOT NULL,
        edition_id TEXT,
        PRIMARY KEY (repo, day)
      );
      CREATE INDEX IF NOT EXISTS idx_seeder_history_repo ON seeder_history(repo, day);

      CREATE TABLE IF NOT EXISTS rate_limits (
        bucket_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);
  }

  #withImmediateTx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  }

  // Record a model page view with per-hour deduplication per client/IP.
  recordView({ repo, client = '', ip = '', known = null, mirrorId = this.mirrorId }, now = Date.now()) {
    if (!repo || typeof repo !== 'string') return { ok: false, reason: 'invalid_repo' };
    if (known && !known.has(repo)) return { ok: false, reason: 'unknown_repo' };
    const bucket = hourBucket(now);
    const dedupe = hashToken(`${client || ip || 'anon'}:${bucket}`);

    return this.#withImmediateTx(() => {
      const stmt = this.db.prepare(`
        INSERT OR IGNORE INTO view_events (mirror_id, repo, hour_bucket, dedupe_key, created_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      const info = stmt.run(mirrorId, repo, bucket, dedupe, now);
      return { ok: true, counted: info.changes > 0 };
    });
  }

  // Rolling 24-hour view counts per repo for this mirror.
  counts24(now = Date.now(), mirrorId = this.mirrorId) {
    const cutoff = now - DAY_MS;
    const rows = this.db.prepare(`
      SELECT repo, COUNT(*) as views
      FROM view_events
      WHERE mirror_id = ? AND created_at >= ?
      GROUP BY repo
      ORDER BY views DESC, repo ASC
    `).all(mirrorId, cutoff);
    const out = {};
    for (const r of rows) out[r.repo] = Number(r.views);
    return out;
  }

  // Ranked list of top viewed models on this mirror over the rolling 24h window.
  viewingRanks(now = Date.now(), { limit = 100, mirrorId = this.mirrorId } = {}) {
    const cutoff = now - DAY_MS;
    return this.db.prepare(`
      SELECT repo, COUNT(*) as views
      FROM view_events
      WHERE mirror_id = ? AND created_at >= ?
      GROUP BY repo
      ORDER BY views DESC, repo ASC
      LIMIT ?
    `).all(mirrorId, cutoff, limit).map((r, i) => ({ rank: i + 1, repo: r.repo, views: Number(r.views) }));
  }

  // Record aggregate page view + daily unique visitor (privacy-preserving salted daily hash).
  recordVisit({ ip = '', userAgent = '', mirrorId = this.mirrorId } = {}, now = Date.now()) {
    const day = dayKey(now);
    const visitorHash = hashToken(`${day}:${ip}:${userAgent}`);

    return this.#withImmediateTx(() => {
      const uniqInfo = this.db.prepare(`
        INSERT OR IGNORE INTO visit_uniques (mirror_id, day, visitor_hash) VALUES (?, ?, ?)
      `).run(mirrorId, day, visitorHash);
      const addedUnique = uniqInfo.changes > 0 ? 1 : 0;

      this.db.prepare(`
        INSERT INTO visit_daily (mirror_id, day, page_views, unique_visitors)
        VALUES (?, ?, 1, ?)
        ON CONFLICT(mirror_id, day) DO UPDATE SET
          page_views = page_views + 1,
          unique_visitors = unique_visitors + excluded.unique_visitors
      `).run(mirrorId, day, addedUnique);

      return { ok: true, day, uniqueAdded: addedUnique === 1 };
    });
  }

  visitStats(now = Date.now(), { days = 7, mirrorId = this.mirrorId } = {}) {
    const rows = this.db.prepare(`
      SELECT day, page_views, unique_visitors
      FROM visit_daily
      WHERE mirror_id = ?
      ORDER BY day DESC
      LIMIT ?
    `).all(mirrorId, days);
    const totalViews = rows.reduce((s, r) => s + Number(r.page_views), 0);
    const totalUniques = rows.reduce((s, r) => s + Number(r.unique_visitors), 0);
    return {
      mirrorId,
      days: rows.reverse().map(r => ({ day: r.day, pageViews: Number(r.page_views), uniqueVisitors: Number(r.unique_visitors) })),
      totals: { pageViews: totalViews, uniqueVisitors: totalUniques },
    };
  }

  // Append a daily history snapshot ONLY after an edition passes the publication gate.
  appendHistory(items = [], { editionId = null, now = Date.now() } = {}) {
    const day = dayKey(now);
    return this.#withImmediateTx(() => {
      const stmt = this.db.prepare(`
        INSERT INTO seeder_history (repo, day, seeders, at_risk, recorded_at, edition_id)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(repo, day) DO UPDATE SET
          seeders = excluded.seeders,
          at_risk = excluded.at_risk,
          recorded_at = excluded.recorded_at,
          edition_id = excluded.edition_id
      `);
      let written = 0;
      for (const item of items) {
        if (!item?.repo) continue;
        const seeders = Number.isSafeInteger(item.seeders) ? item.seeders : null;
        const atRisk = seeders === 0 || (seeders != null && seeders <= 2) ? 1 : 0;
        stmt.run(item.repo, day, seeders, atRisk, now, editionId);
        written++;
      }
      return { day, written };
    });
  }

  // Read 30-day history, trend, and days-at-risk streak for a repo.
  readHistory(repo, { days = 30 } = {}) {
    const rows = this.db.prepare(`
      SELECT day, seeders, at_risk, recorded_at, edition_id
      FROM seeder_history
      WHERE repo = ?
      ORDER BY day DESC
      LIMIT ?
    `).all(repo, days).reverse();

    let streak = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].at_risk === 1) streak++;
      else break;
    }

    let trend = { direction: 'unknown', delta: 0 };
    const measured = rows.filter(r => r.seeders != null);
    if (measured.length >= 2) {
      const first = Number(measured[0].seeders);
      const last = Number(measured[measured.length - 1].seeders);
      const delta = last - first;
      trend = { direction: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat', delta };
    }

    return {
      repo,
      days: rows.map(r => ({ day: r.day, seeders: r.seeders, atRisk: r.at_risk === 1, recordedAt: r.recorded_at, editionId: r.edition_id })),
      trend,
      atRiskStreak: streak,
    };
  }

  // Atomic fixed-window rate limiter safe under concurrent local requests.
  allowRateLimit(key, { limit = 120, windowMs = 60 * 1000 } = {}, now = Date.now()) {
    const windowId = Math.floor(now / windowMs);
    const bucketKey = `${key}:${windowId}`;
    const expiresAt = (windowId + 1) * windowMs;

    return this.#withImmediateTx(() => {
      this.db.prepare('DELETE FROM rate_limits WHERE expires_at <= ?').run(now);
      const existing = this.db.prepare('SELECT count FROM rate_limits WHERE bucket_key = ?').get(bucketKey);
      const nextCount = (existing ? Number(existing.count) : 0) + 1;
      if (existing) {
        this.db.prepare('UPDATE rate_limits SET count = ? WHERE bucket_key = ?').run(nextCount, bucketKey);
      } else {
        this.db.prepare('INSERT INTO rate_limits (bucket_key, count, expires_at) VALUES (?, ?, ?)').run(bucketKey, nextCount, expiresAt);
      }
      const ok = nextCount <= limit;
      return {
        ok,
        count: nextCount,
        remaining: Math.max(0, limit - nextCount),
        retryAfter: ok ? 0 : Math.max(1, Math.ceil((expiresAt - now) / 1000)),
      };
    });
  }

  backupToFile(destPath) {
    const target = resolve(destPath);
    mkdirSync(dirname(target), { recursive: true });
    // Flush WAL into main database file before copying.
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    copyFileSync(this.dbPath, target);
    return target;
  }

  restoreFromFile(srcPath) {
    const source = resolve(srcPath);
    if (!existsSync(source)) throw new Error(`Mutable DB backup not found: ${source}`);
    this.close();
    mkdirSync(dirname(this.dbPath), { recursive: true });
    copyFileSync(source, this.dbPath);
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    return this.dbPath;
  }

  close() {
    if (this.db) {
      try { this.db.close(); } catch { /* ignore */ }
      this.db = null;
    }
  }
}
