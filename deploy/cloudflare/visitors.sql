-- Visitor database bound to Cloudflare Pages as SF_VISITORS.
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

-- Public refresh status for each independent Cloudflare mirror.
CREATE TABLE IF NOT EXISTS sf_refresh_status (
  namespace TEXT PRIMARY KEY,
  failed INTEGER NOT NULL,
  at_ms INTEGER NOT NULL,
  accepted_edition_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_sf_rate_limits_expiry ON rate_limits(expires_at);
