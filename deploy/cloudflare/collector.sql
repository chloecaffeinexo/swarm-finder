-- Private collector database. Do not bind this database to the public Pages project.
CREATE TABLE IF NOT EXISTS sf_collector_objects (
  namespace TEXT NOT NULL,
  kind TEXT NOT NULL,
  object_key TEXT NOT NULL,
  version TEXT NOT NULL,
  digest TEXT NOT NULL,
  byte_length INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  PRIMARY KEY (namespace, kind, object_key)
);
CREATE TABLE IF NOT EXISTS sf_collector_chunks (
  namespace TEXT NOT NULL,
  kind TEXT NOT NULL,
  object_key TEXT NOT NULL,
  chunk_group TEXT NOT NULL,
  part INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (namespace, kind, object_key, chunk_group, part)
);

-- Bounded daily/monthly build-trigger ledger for build-storm prevention and retry limits.
CREATE TABLE IF NOT EXISTS sf_scheduler_runs (
  namespace TEXT NOT NULL,
  triggered_at INTEGER NOT NULL,
  day TEXT NOT NULL,
  month TEXT NOT NULL,
  outcome TEXT NOT NULL,
  PRIMARY KEY (namespace, triggered_at)
);
CREATE INDEX IF NOT EXISTS idx_sf_scheduler_runs_month ON sf_scheduler_runs(namespace, month);

-- Fail-closed scheduler capacity. One row per namespace; reservations are
-- conditional updates guarded by the row version. Apply before enabling the
-- scheduler: if this table is missing, the scheduler does not trigger builds.
CREATE TABLE IF NOT EXISTS sf_scheduler_capacity (
  namespace TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  last_reserved_at INTEGER,
  day TEXT NOT NULL,
  day_count INTEGER NOT NULL,
  month TEXT NOT NULL,
  month_count INTEGER NOT NULL,
  retry_day TEXT NOT NULL,
  retry_day_count INTEGER NOT NULL,
  last_reservation_id TEXT,
  last_outcome TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
