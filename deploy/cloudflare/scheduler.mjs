// Cloudflare Cron Trigger for an independent Pages mirror.
//
// Fail-closed build capacity: before the deploy hook is called, the scheduler
// must verify and atomically reserve build capacity (cooldown, daily cap,
// monthly cap and retry budget). Any read error, write error, timeout,
// malformed or missing state, failed or ambiguous reservation, clock problem
// or unexpected exception stops the run without triggering the hook.
//
// Capacity is held in one row per namespace in sf_scheduler_capacity. A
// reservation is a conditional UPDATE guarded by the row version, so of any
// number of concurrent invocations that read the same version, at most one
// can reserve. The reservation is recorded before the hook is called, so a
// crash or failure after reserving consumes the slot rather than allowing a
// second trigger.

const DAY_MS = 86_400_000;
const MIN_CLOCK_MS = Date.UTC(2020, 0, 1);
const MAX_CLOCK_MS = Date.UTC(2100, 0, 1);
const OUTCOMES = new Set(['reserved', 'triggered', 'hook_failed', 'hook_unknown', 'aborted']);

class SchedulerStop extends Error {
  constructor(reason, detail = null) {
    super(reason);
    this.reason = reason;
    this.detail = detail;
  }
}

function stop(reason, detail = null) {
  throw new SchedulerStop(reason, detail);
}

function integerSetting(value, name, min, max) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) stop('invalid_configuration', name);
  return n;
}

function withTimeout(promise, ms, reason) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new SchedulerStop(reason)), ms);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

function utcDay(ms) {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) stop('clock_invalid');
  return d.toISOString().slice(0, 10);
}

function decodeBase64(text) {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function validCapacityRow(row) {
  if (!row || typeof row !== 'object') return false;
  const ints = ['version', 'day_count', 'month_count', 'retry_day_count', 'updated_at'];
  for (const k of ints) {
    if (!Number.isSafeInteger(Number(row[k])) || Number(row[k]) < 0) return false;
  }
  if (Number(row.version) < 1) return false;
  if (typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day)) return false;
  if (typeof row.month !== 'string' || !/^\d{4}-\d{2}$/.test(row.month)) return false;
  if (typeof row.retry_day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.retry_day)) return false;
  if (row.last_reserved_at !== null && row.last_reserved_at !== undefined &&
      (!Number.isSafeInteger(Number(row.last_reserved_at)) || Number(row.last_reserved_at) < 0)) return false;
  if (typeof row.last_outcome !== 'string' || !OUTCOMES.has(row.last_outcome)) return false;
  return true;
}

export async function triggerCloudflareBuild(env, {
  clock = Date.now,
  fetchImpl = globalThis.fetch,
  sleep = ms => new Promise(r => setTimeout(r, ms)),
  minIntervalMs = 30 * 60 * 1000,
  maxTriggersPerDay = 3,
  maxTriggersPerMonth = 120,
  maxHookRetries = 2,
  retryBaseMs = 1000,
  maxHookAttemptsPerDay = 30,
  dbTimeoutMs = 10_000,
  hookTimeoutMs = 30_000,
  clockSkewMs = 5 * 60 * 1000,
  afterReserve = null,
} = {}) {
  if (!env || env.SF_CLOUDFLARE_COLLECTION_ENABLED !== 'true') return { status: 'disabled' };
  const ns = env.SF_CLOUDFLARE_NAMESPACE || 'production';
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(ns)) {
    return { status: 'blocked', reason: 'invalid_namespace', triggered: false };
  }

  const db = env.SF_COLLECTOR;
  let now = null;
  let day = null;
  let month = null;
  let reserved = null; // { reservationId, version }
  let hookAttempted = false;

  const dbCall = (promise, reason) => withTimeout(promise, dbTimeoutMs, reason);

  // Best-effort audit record. Never throws and never causes a trigger.
  async function audit(outcome) {
    if (!db || now === null) return;
    try {
      await dbCall(db.prepare(
        'INSERT OR REPLACE INTO sf_scheduler_runs(namespace,triggered_at,day,month,outcome) VALUES(?,?,?,?,?)'
      ).bind(ns, now, day, month, outcome).run(), 'audit_timeout');
      await dbCall(db.prepare(
        'DELETE FROM sf_scheduler_runs WHERE namespace=? AND triggered_at < ?'
      ).bind(ns, now - 60 * DAY_MS).run(), 'audit_timeout');
    } catch { /* Audit failures are ignored; capacity state is authoritative. */ }
  }

  // Best-effort public failure marker in the visitor database.
  async function markRefreshFailed() {
    if (!env.SF_VISITORS || now === null) return;
    try {
      await dbCall(env.SF_VISITORS.prepare(
        `INSERT INTO sf_refresh_status(namespace,failed,at_ms,accepted_edition_id) VALUES(?,1,?,NULL)
         ON CONFLICT(namespace) DO UPDATE SET failed=1,at_ms=excluded.at_ms`
      ).bind(ns, now).run(), 'visitor_timeout');
    } catch { /* The scheduling result below is unaffected. */ }
  }

  // Record the outcome of a reservation we own. Guarded by reservation id so a
  // later reservation is never overwritten. Failure here never triggers anything.
  async function finishReservation(outcome) {
    if (!reserved || !db) return false;
    try {
      const res = await dbCall(db.prepare(
        `UPDATE sf_scheduler_capacity SET last_outcome=?, updated_at=?
         WHERE namespace=? AND last_reservation_id=? RETURNING version`
      ).bind(outcome, now, ns, reserved.reservationId).all(), 'outcome_timeout');
      return Boolean(res && res.success !== false && Array.isArray(res.results) && res.results.length === 1);
    } catch {
      return false;
    }
  }

  async function blocked(reason, detail = null) {
    await audit(`blocked:${reason}`);
    const result = { status: 'blocked', reason, triggered: false };
    if (detail) result.detail = String(detail).slice(0, 200);
    return result;
  }

  try {
    // ---- Configuration and clock -------------------------------------------------
    const limits = {
      minIntervalMs: integerSetting(minIntervalMs, 'minIntervalMs', 0, 7 * DAY_MS),
      maxTriggersPerDay: integerSetting(maxTriggersPerDay, 'maxTriggersPerDay', 1, 50),
      maxTriggersPerMonth: integerSetting(maxTriggersPerMonth, 'maxTriggersPerMonth', 1, 450),
      maxHookRetries: integerSetting(maxHookRetries, 'maxHookRetries', 0, 5),
      retryBaseMs: integerSetting(retryBaseMs, 'retryBaseMs', 0, 60_000),
      maxHookAttemptsPerDay: integerSetting(maxHookAttemptsPerDay, 'maxHookAttemptsPerDay', 1, 100),
      dbTimeoutMs: integerSetting(dbTimeoutMs, 'dbTimeoutMs', 1, 120_000),
      hookTimeoutMs: integerSetting(hookTimeoutMs, 'hookTimeoutMs', 1, 120_000),
      clockSkewMs: integerSetting(clockSkewMs, 'clockSkewMs', 0, DAY_MS),
    };
    try { now = clock(); } catch { stop('clock_invalid'); }
    if (typeof now !== 'number' || !Number.isSafeInteger(now) || now < MIN_CLOCK_MS || now > MAX_CLOCK_MS) {
      stop('clock_invalid');
    }
    if (env.SF_CLOUDFLARE_TRIAL_END_MS !== undefined) {
      const end = integerSetting(env.SF_CLOUDFLARE_TRIAL_END_MS, 'SF_CLOUDFLARE_TRIAL_END_MS', MIN_CLOCK_MS, MAX_CLOCK_MS);
      if (now >= end) return { status: 'trial_ended', triggered: false };
    }
    day = utcDay(now);
    month = day.slice(0, 7);

    if (!db || typeof db.prepare !== 'function') stop('collector_binding_missing');

    // ---- Deploy hook validation (before reserving, so a bad hook uses no slot) ----
    let hook;
    try {
      hook = new URL(env.SF_CLOUDFLARE_DEPLOY_HOOK);
      const currentPagesHook = /^\/client\/v4\/pages\/webhooks\/deploy_hooks\/[^/]+$/.test(hook.pathname);
      const legacyPagesHook = /^\/client\/v4\/accounts\/[^/]+\/pages\/projects\/[^/]+\/deploy_hooks\/[^/]+$/.test(hook.pathname);
      if (hook.protocol !== 'https:' || hook.hostname !== 'api.cloudflare.com' ||
          hook.port || hook.username || hook.password || hook.search || hook.hash ||
          (!currentPagesHook && !legacyPagesHook)) {
        throw new Error('Invalid hook');
      }
    } catch {
      await markRefreshFailed();
      return blocked('deploy_hook_invalid');
    }

    // ---- Collector control state ---------------------------------------------------
    let meta;
    try {
      meta = await dbCall(db.prepare(
        `SELECT version,chunk_count FROM sf_collector_objects
         WHERE namespace=? AND kind='state' AND object_key='control.json'`
      ).bind(ns).first(), 'state_read_timeout');
    } catch (e) {
      if (e instanceof SchedulerStop) throw e;
      stop('state_read_failed', e?.message);
    }
    if (meta !== null && meta !== undefined) {
      if (typeof meta !== 'object' || typeof meta.version !== 'string' || !meta.version ||
          !Number.isSafeInteger(Number(meta.chunk_count)) || Number(meta.chunk_count) < 1) {
        stop('state_malformed', 'control metadata');
      }
      let chunks;
      try {
        chunks = await dbCall(db.prepare(
          `SELECT part,data FROM sf_collector_chunks
           WHERE namespace=? AND kind='state' AND object_key='control.json' AND chunk_group=?
           ORDER BY part`
        ).bind(ns, meta.version).all(), 'state_read_timeout');
      } catch (e) {
        if (e instanceof SchedulerStop) throw e;
        stop('state_read_failed', e?.message);
      }
      if (!chunks || chunks.success === false || !Array.isArray(chunks.results) ||
          chunks.results.length !== Number(meta.chunk_count)) {
        stop('state_malformed', 'control chunks incomplete');
      }
      let state;
      try {
        const parts = chunks.results.map((c, i) => {
          if (!c || Number(c.part) !== i || typeof c.data !== 'string') throw new Error('chunk');
          return decodeBase64(c.data);
        });
        const all = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
        let offset = 0;
        for (const b of parts) { all.set(b, offset); offset += b.length; }
        state = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all));
      } catch {
        stop('state_malformed', 'control content');
      }
      if (!state || typeof state !== 'object' || Array.isArray(state) || state.version !== 1 ||
          !state.editions || typeof state.editions !== 'object') {
        stop('state_malformed', 'control shape');
      }
      if (state.lease !== null && state.lease !== undefined) {
        if (typeof state.lease !== 'object' || !Number.isFinite(state.lease.expiresAt)) {
          stop('state_malformed', 'lease');
        }
        if (state.lease.expiresAt > now) {
          await audit('locked');
          return { status: 'locked', triggered: false };
        }
      }
      if (state.pointer !== null && state.pointer !== undefined) {
        if (typeof state.pointer !== 'object') stop('state_malformed', 'pointer');
        const last = state.pointer.lastAttempt;
        if (last !== null && last !== undefined && typeof last !== 'object') stop('state_malformed', 'lastAttempt');
        if (last?.ok === true && last.windowId === day && state.pointer.currentEditionId) {
          // A rollback may change completeness; the build itself also enforces
          // the saved daily publication window.
          if (state.pointer.completeness === 'complete') {
            await audit('already_published');
            return { status: 'already_published', triggered: false };
          }
        }
      }
    }

    // ---- Capacity state --------------------------------------------------------------
    const readCapacity = async () => {
      let res;
      try {
        res = await dbCall(db.prepare(
          `SELECT version,last_reserved_at,day,day_count,month,month_count,retry_day,retry_day_count,
                  last_reservation_id,last_outcome,updated_at
           FROM sf_scheduler_capacity WHERE namespace=?`
        ).bind(ns).all(), 'capacity_read_timeout');
      } catch (e) {
        if (e instanceof SchedulerStop) throw e;
        stop('capacity_read_failed', e?.message);
      }
      if (!res || res.success === false || !Array.isArray(res.results)) stop('capacity_read_failed', 'unexpected result');
      if (res.results.length > 1) stop('capacity_malformed', 'duplicate rows');
      return res.results[0] ?? null;
    };

    let row = await readCapacity();
    if (row === null) {
      // First use for this namespace: create the row atomically. A concurrent
      // creator wins; this invocation then re-reads and competes on the version.
      try {
        await dbCall(db.prepare(
          `INSERT OR IGNORE INTO sf_scheduler_capacity
             (namespace,version,last_reserved_at,day,month,day_count,month_count,retry_day,retry_day_count,
              last_reservation_id,last_outcome,updated_at)
           VALUES(?,1,NULL,?,?,0,0,?,0,NULL,'reserved',?)`
        ).bind(ns, day, month, day, now).run(), 'capacity_init_timeout');
      } catch (e) {
        if (e instanceof SchedulerStop) throw e;
        stop('capacity_write_failed', e?.message);
      }
      row = await readCapacity();
      if (row === null) stop('capacity_state_missing');
    }
    if (!validCapacityRow(row)) stop('capacity_malformed');

    const version = Number(row.version);
    const lastReserved = row.last_reserved_at === null || row.last_reserved_at === undefined
      ? null : Number(row.last_reserved_at);
    const updatedAt = Number(row.updated_at);
    if ((lastReserved !== null && lastReserved > now + limits.clockSkewMs) || updatedAt > now + limits.clockSkewMs) {
      stop('clock_went_backwards');
    }
    if (row.day > day || row.month > month || row.retry_day > day) stop('clock_went_backwards', 'stored day');

    const dayCount = row.day === day ? Number(row.day_count) : 0;
    const monthCount = row.month === month ? Number(row.month_count) : 0;
    const retryCount = row.retry_day === day ? Number(row.retry_day_count) : 0;
    const attemptsNeeded = limits.maxHookRetries + 1;

    if (monthCount >= limits.maxTriggersPerMonth) {
      await audit('monthly_limit_reached');
      return { status: 'monthly_limit_reached', monthCount, maxTriggersPerMonth: limits.maxTriggersPerMonth, triggered: false };
    }
    if (dayCount >= limits.maxTriggersPerDay) {
      await audit('daily_limit_reached');
      return { status: 'daily_limit_reached', dayCount, maxTriggersPerDay: limits.maxTriggersPerDay, triggered: false };
    }
    if (lastReserved !== null && now - lastReserved < limits.minIntervalMs) {
      await audit('cooldown');
      return { status: 'cooldown', retryAfterMs: limits.minIntervalMs - (now - lastReserved), triggered: false };
    }
    if (retryCount + attemptsNeeded > limits.maxHookAttemptsPerDay) {
      await audit('retry_budget_exhausted');
      return { status: 'retry_budget_exhausted', retryCount, maxHookAttemptsPerDay: limits.maxHookAttemptsPerDay, triggered: false };
    }

    // ---- Atomic reservation ----------------------------------------------------------
    const reservationId = crypto.randomUUID();
    let upd;
    try {
      upd = await dbCall(db.prepare(
        `UPDATE sf_scheduler_capacity
         SET version=version+1, last_reserved_at=?, day=?, day_count=?, month=?, month_count=?,
             retry_day=?, retry_day_count=?, last_reservation_id=?, last_outcome='reserved', updated_at=?
         WHERE namespace=? AND version=?
         RETURNING version, last_reservation_id`
      ).bind(now, day, dayCount + 1, month, monthCount + 1, day, retryCount + attemptsNeeded,
        reservationId, now, ns, version).all(), 'reservation_timeout');
    } catch (e) {
      // The write may or may not have been applied. Never trigger; the slot, if
      // taken, simply expires through the normal cooldown and caps.
      if (e instanceof SchedulerStop) stop('reservation_timeout');
      stop('reservation_write_failed', e?.message);
    }
    if (!upd || upd.success === false || !Array.isArray(upd.results)) stop('reservation_result_unknown');
    if (upd.results.length === 0) stop('reservation_conflict');
    if (upd.results.length !== 1 || Number(upd.results[0].version) !== version + 1 ||
        upd.results[0].last_reservation_id !== reservationId) {
      stop('reservation_result_unknown');
    }
    reserved = { reservationId, version: version + 1 };
    // Test seam for simulating a crash between reservation and the hook call.
    if (typeof afterReserve === 'function') await afterReserve({ reservationId });

    // ---- Deploy hook (bounded retries; 4xx never retried) -----------------------------
    const attempts = attemptsNeeded;
    let lastError = null;
    let used = 0;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      used = attempt;
      let response;
      hookAttempted = true;
      try {
        response = await withTimeout(
          fetchImpl(hook, { method: 'POST', redirect: 'error' }), limits.hookTimeoutMs, 'hook_timeout');
      } catch (e) {
        lastError = e instanceof SchedulerStop
          ? 'Cloudflare Pages deployment hook request timed out'
          : 'Cloudflare Pages deployment hook request failed';
        if (attempt < attempts) { await sleep(limits.retryBaseMs * attempt); continue; }
        break;
      }
      if (!response || typeof response.ok !== 'boolean' || !Number.isInteger(response.status)) {
        lastError = 'Cloudflare Pages deployment hook returned an invalid response';
        break;
      }
      if (!response.ok) {
        lastError = `Cloudflare Pages deployment hook returned HTTP ${response.status}`;
        if ((response.status >= 500 || response.status === 429) && attempt < attempts) {
          await sleep(limits.retryBaseMs * attempt);
          continue;
        }
        break;
      }
      let body;
      try {
        body = await withTimeout(response.json(), limits.hookTimeoutMs, 'hook_timeout');
      } catch {
        lastError = 'Cloudflare Pages deployment hook returned an invalid response';
        break;
      }
      if (!body || typeof body !== 'object' || body.success !== true) {
        lastError = body?.success === false
          ? 'Cloudflare Pages deployment hook was rejected'
          : 'Cloudflare Pages deployment hook returned an invalid response';
        break;
      }
      await finishReservation('triggered');
      await audit('triggered');
      return { status: 'triggered', attempts: attempt, reservationId };
    }

    await finishReservation('hook_failed');
    await audit('failed');
    await markRefreshFailed();
    throw Object.assign(new Error(lastError || 'Cloudflare Pages deployment hook failed'), {
      schedulerReason: 'hook_failed', attempts: used, reservationId,
    });
  } catch (e) {
    if (e && e.schedulerReason === 'hook_failed') throw e;
    const reason = e instanceof SchedulerStop ? e.reason : 'unexpected_error';
    if (reserved) {
      // Reserved but the hook was not confirmed. Keep the slot consumed.
      await finishReservation(hookAttempted ? 'hook_unknown' : 'aborted');
    }
    return blocked(reason, e instanceof SchedulerStop ? e.detail : e?.message);
  }
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(triggerCloudflareBuild(env).then(result => {
      if (result && result.status === 'blocked') {
        console.error(`Swarm Finder scheduler blocked: ${result.reason}`);
      }
      return result;
    }));
  },
  async fetch() {
    return new Response('Not found', { status: 404 });
  },
};
