// Offline regression suite — fail-closed Cloudflare scheduler capacity.
// Every case asserts that the deploy hook is not called unless capacity was
// verified and atomically reserved.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const project = process.cwd();
const schedulerPath = process.env.SF_SCHEDULER_UNDER_TEST || join(project, 'deploy/cloudflare/scheduler.mjs');
const { triggerCloudflareBuild } = await import(pathToFileURL(schedulerPath).href);

const ACCOUNT = 'a'.repeat(32);
const HOOK = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/pages/projects/swarm/deploy_hooks/test-hook`;
const T0 = Date.parse('2026-12-31T01:15:00Z');

// Local D1 stand-in backed by a SQLite file so concurrent invocations can use
// separate connections to the same database.
function openDb(path, { faults = {} } = {}) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000');
  const log = [];
  const binding = {
    log,
    db,
    prepare(sql) {
      const make = params => ({
        bind: (...values) => make(values),
        all: async () => exec('all'),
        first: async () => {
          const r = await exec('all');
          return r.results[0] ?? null;
        },
        run: async () => exec('run'),
      });
      async function exec(kind) {
        log.push(sql.replace(/\s+/g, ' ').trim().slice(0, 80));
        const fault = faults.match?.(sql);
        if (fault === 'throw') throw new Error('simulated D1 failure');
        if (fault === 'hang') return new Promise(() => {});
        if (fault === 'unknown') {
          db.prepare(sql).all(...(binding._params || []));
          return undefined;
        }
        const stmt = db.prepare(sql);
        const params = binding._params || [];
        if (kind === 'run' && !/RETURNING/i.test(sql)) {
          stmt.run(...params);
          return { success: true };
        }
        return { success: true, results: stmt.all(...params).map(r => ({ ...r })) };
      }
      // Track bound params per statement object.
      const wrapper = {
        bind(...values) {
          const inner = make(values);
          const run = async kind => {
            binding._params = values;
            try { return await inner[kind](); } finally { binding._params = null; }
          };
          return { all: () => run('all'), first: () => run('first'), run: () => run('run') };
        },
      };
      return wrapper;
    },
  };
  return binding;
}

function freshFiles() {
  const dir = mkdtempSync(join(tmpdir(), 'sf-scheduler-test-'));
  const collector = join(dir, 'collector.sqlite');
  const visitors = join(dir, 'visitors.sqlite');
  const c = new DatabaseSync(collector);
  c.exec(readFileSync(join(project, 'deploy/cloudflare/collector.sql'), 'utf8'));
  c.close();
  const v = new DatabaseSync(visitors);
  v.exec(readFileSync(join(project, 'deploy/cloudflare/visitors.sql'), 'utf8'));
  v.close();
  return { dir, collector, visitors };
}

function envFor(collector, visitors, extra = {}) {
  return {
    SF_CLOUDFLARE_COLLECTION_ENABLED: 'true',
    SF_CLOUDFLARE_NAMESPACE: 'production',
    SF_COLLECTOR: collector,
    SF_VISITORS: visitors,
    SF_CLOUDFLARE_DEPLOY_HOOK: HOOK,
    ...extra,
  };
}

function hookCounter(responder = () => Response.json({ success: true })) {
  const state = { calls: 0 };
  state.fetch = async () => { state.calls++; return responder(state.calls); };
  return state;
}

const fast = { sleep: async () => {}, dbTimeoutMs: 200, hookTimeoutMs: 200 };

async function run(env, hook, options = {}) {
  return triggerCloudflareBuild(env, { clock: () => T0, fetchImpl: hook.fetch, ...fast, ...options });
}

function capacity(path) {
  const db = new DatabaseSync(path);
  try { return db.prepare('SELECT * FROM sf_scheduler_capacity').all().map(r => ({ ...r })); }
  finally { db.close(); }
}

async function outcome(promise) {
  try { return await promise; } catch (e) { return { status: 'threw', message: String(e?.message || e) }; }
}

function assertBlocked(result, reason = null) {
  assert.equal(result?.status, 'blocked', `expected blocked, got ${JSON.stringify(result)}`);
  assert.equal(result.triggered, false);
  if (reason) assert.equal(result.reason, reason);
}

test('Scheduler baseline: a verified, reserved slot triggers exactly once and records the reservation first', async () => {
  const f = freshFiles();
  const c = openDb(f.collector);
  const v = openDb(f.visitors);
  const hook = hookCounter();
  const r = await run(envFor(c, v), hook);
  assert.equal(r.status, 'triggered');
  assert.equal(hook.calls, 1);
  const rows = capacity(f.collector);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].day_count, 1);
  assert.equal(rows[0].last_outcome, 'triggered');
});

test('The current Pages deploy hook works during the trial and the cutoff prevents any build', async () => {
  const f = freshFiles();
  const hook = hookCounter();
  const env = envFor(openDb(f.collector), openDb(f.visitors), {
    SF_CLOUDFLARE_DEPLOY_HOOK: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/test-hook',
    SF_CLOUDFLARE_TRIAL_END_MS: String(T0 + 1000),
  });
  assert.equal((await run(env, hook)).status, 'triggered');
  const expired = await run(env, hook, { clock: () => T0 + 1000 });
  assert.deepEqual(expired, { status: 'trial_ended', triggered: false });
  assert.equal(hook.calls, 1);
});

test('Database read failure (capacity or control state) never triggers the hook', async () => {
  for (const pattern of [/FROM sf_scheduler_capacity/, /FROM sf_collector_objects/]) {
    const f = freshFiles();
    const c = openDb(f.collector, { faults: { match: sql => pattern.test(sql) ? 'throw' : null } });
    const hook = hookCounter();
    const r = await run(envFor(c, openDb(f.visitors)), hook);
    assertBlocked(r, pattern.source.includes('capacity') ? 'capacity_read_failed' : 'state_read_failed');
    assert.equal(hook.calls, 0);
  }
});

test('Database write failure during reservation or initialisation never triggers the hook', async () => {
  for (const pattern of [/^\s*UPDATE sf_scheduler_capacity/, /INSERT OR IGNORE INTO sf_scheduler_capacity/]) {
    const f = freshFiles();
    const c = openDb(f.collector, { faults: { match: sql => pattern.test(sql) ? 'throw' : null } });
    const hook = hookCounter();
    const r = await run(envFor(c, openDb(f.visitors)), hook);
    assertBlocked(r, pattern.source.startsWith('^') ? 'reservation_write_failed' : 'capacity_write_failed');
    assert.equal(hook.calls, 0);
  }
});

test('Database timeouts on reads or on the reservation never trigger the hook', async () => {
  for (const [pattern, reason] of [
    [/FROM sf_scheduler_capacity/, 'capacity_read_timeout'],
    [/FROM sf_collector_objects/, 'state_read_timeout'],
    [/^\s*UPDATE sf_scheduler_capacity/, 'reservation_timeout'],
  ]) {
    const f = freshFiles();
    const c = openDb(f.collector, { faults: { match: sql => pattern.test(sql) ? 'hang' : null } });
    const hook = hookCounter();
    const started = Date.now();
    const r = await run(envFor(c, openDb(f.visitors)), hook, { dbTimeoutMs: 100 });
    assertBlocked(r, reason);
    assert.equal(hook.calls, 0);
    assert.ok(Date.now() - started < 5000, 'timeout must not hang');
  }
});

test('Malformed or missing capacity state, and malformed control state, never trigger the hook', async () => {
  // Missing capacity table.
  {
    const f = freshFiles();
    const raw = new DatabaseSync(f.collector);
    raw.exec('DROP TABLE sf_scheduler_capacity');
    raw.close();
    const hook = hookCounter();
    assertBlocked(await run(envFor(openDb(f.collector), openDb(f.visitors)), hook), 'capacity_read_failed');
    assert.equal(hook.calls, 0);
  }
  // Malformed capacity rows.
  for (const mutation of [
    "UPDATE sf_scheduler_capacity SET day_count = -1",
    "UPDATE sf_scheduler_capacity SET month = 'bad'",
    "UPDATE sf_scheduler_capacity SET last_outcome = 'mystery'",
    "UPDATE sf_scheduler_capacity SET version = 0",
  ]) {
    const f = freshFiles();
    const seed = openDb(f.collector);
    await run(envFor(seed, openDb(f.visitors)), hookCounter(), { clock: () => T0 - 86400000 });
    const raw = new DatabaseSync(f.collector);
    raw.exec(mutation);
    raw.close();
    const hook = hookCounter();
    assertBlocked(await run(envFor(openDb(f.collector), openDb(f.visitors)), hook), 'capacity_malformed');
    assert.equal(hook.calls, 0, mutation);
  }
  // Malformed control state: corrupt chunk and invalid JSON shape.
  for (const mutation of [
    "UPDATE sf_collector_chunks SET data='!!!not-base64-json' WHERE object_key='control.json'",
    "DELETE FROM sf_collector_chunks WHERE object_key='control.json'",
  ]) {
    const f = freshFiles();
    const raw = new DatabaseSync(f.collector);
    const bad = Buffer.from('{"version":2}').toString('base64');
    raw.prepare(`INSERT INTO sf_collector_objects(namespace,kind,object_key,version,digest,byte_length,chunk_count)
      VALUES('production','state','control.json','v1','d',1,1)`).run();
    raw.prepare(`INSERT INTO sf_collector_chunks(namespace,kind,object_key,chunk_group,part,data)
      VALUES('production','state','control.json','v1',0,?)`).run(bad);
    raw.exec(mutation);
    raw.close();
    const hook = hookCounter();
    assertBlocked(await run(envFor(openDb(f.collector), openDb(f.visitors)), hook), 'state_malformed');
    assert.equal(hook.calls, 0, mutation);
  }
});

test('Unknown reservation write result never triggers the hook', async () => {
  const f = freshFiles();
  const c = openDb(f.collector, {
    faults: { match: sql => /^\s*UPDATE sf_scheduler_capacity[\s\S]*version=version\+1/.test(sql) ? 'unknown' : null },
  });
  const hook = hookCounter();
  assertBlocked(await run(envFor(c, openDb(f.visitors)), hook), 'reservation_result_unknown');
  assert.equal(hook.calls, 0);
  // The write was applied, so the slot is consumed and a later run is in cooldown.
  const later = hookCounter();
  const r2 = await run(envFor(openDb(f.collector), openDb(f.visitors)), later);
  assert.equal(r2.status, 'cooldown');
  assert.equal(later.calls, 0);
});

test('Reservation conflict: a competing write between read and update prevents the trigger', async () => {
  const f = freshFiles();
  const base = openDb(f.collector);
  // Seed the capacity row.
  await run(envFor(base, openDb(f.visitors)), hookCounter(), { clock: () => T0 - 86400000 });
  const other = new DatabaseSync(f.collector);
  const racing = openDb(f.collector);
  const originalPrepare = racing.prepare.bind(racing);
  let raced = false;
  racing.prepare = sql => {
    const stmt = originalPrepare(sql);
    if (!/^\s*UPDATE sf_scheduler_capacity[\s\S]*version=version\+1/.test(sql) || raced) return stmt;
    return {
      bind: (...values) => {
        const bound = stmt.bind(...values);
        return {
          ...bound,
          all: async () => {
            raced = true;
            other.exec('UPDATE sf_scheduler_capacity SET version = version + 1');
            return bound.all();
          },
        };
      },
    };
  };
  const hook = hookCounter();
  assertBlocked(await run(envFor(racing, openDb(f.visitors)), hook), 'reservation_conflict');
  assert.equal(hook.calls, 0);
  other.close();
});

test('Partial failure after reservation but before the hook keeps the slot consumed; later retries stay bounded', async () => {
  const f = freshFiles();
  const crashed = hookCounter();
  const r = await run(envFor(openDb(f.collector), openDb(f.visitors)), crashed, {
    afterReserve: async () => { throw new Error('simulated crash after reservation'); },
  });
  assertBlocked(r, 'unexpected_error');
  assert.equal(crashed.calls, 0, 'hook must not be called after a crash following reservation');
  const rows = capacity(f.collector);
  assert.equal(rows[0].day_count, 1, 'reservation remains consumed');
  assert.equal(rows[0].last_outcome, 'aborted');

  // An immediate retry is refused by the cooldown without calling the hook.
  const retry = hookCounter();
  const r2 = await run(envFor(openDb(f.collector), openDb(f.visitors)), retry, { clock: () => T0 + 60000 });
  assert.equal(r2.status, 'cooldown');
  assert.equal(retry.calls, 0);

  // Later retries on the same UTC day stay bounded by the daily cap, even
  // though every attempt crashes after reserving.
  let reservedAttempts = 1;
  for (let i = 1; i <= 6; i++) {
    const h = hookCounter();
    const rr = await run(envFor(openDb(f.collector), openDb(f.visitors)), h, {
      clock: () => T0 + i * 2 * 3600000,
      afterReserve: async () => { throw new Error('simulated crash after reservation'); },
    });
    assert.equal(h.calls, 0);
    if (rr.reason === 'unexpected_error') reservedAttempts++;
  }
  assert.equal(reservedAttempts, 3, 'crashed reservations still count toward the daily cap');
  assert.equal(capacity(f.collector)[0].day_count, 3);
});

test('Hook failures are recorded against the reservation and never retried beyond the bound', async () => {
  const f = freshFiles();
  let calls = 0;
  const env = envFor(openDb(f.collector), openDb(f.visitors));
  await assert.rejects(triggerCloudflareBuild(env, {
    clock: () => T0, sleep: async () => {}, maxHookRetries: 2,
    fetchImpl: async () => { calls++; return new Response('', { status: 503 }); },
  }), /HTTP 503/);
  assert.equal(calls, 3, 'initial attempt plus two retries');
  const recorded = capacity(f.collector);
  assert.equal(recorded.length, 1, 'failed hook attempt must still hold its reservation');
  assert.equal(recorded[0].last_outcome, 'hook_failed');

  let four = 0;
  await assert.rejects(triggerCloudflareBuild(env, {
    clock: () => T0 + 3600000, sleep: async () => {}, maxHookRetries: 2,
    fetchImpl: async () => { four++; return new Response('', { status: 403 }); },
  }), /HTTP 403/);
  assert.equal(four, 1);

  // Invalid hook configuration is rejected before reserving.
  const g = freshFiles();
  const bad = hookCounter();
  const rb = await run(envFor(openDb(g.collector), openDb(g.visitors), { SF_CLOUDFLARE_DEPLOY_HOOK: 'https://example.com/hook' }), bad);
  assertBlocked(rb, 'deploy_hook_invalid');
  assert.equal(bad.calls, 0);
  assert.equal(capacity(g.collector).length, 0);
});

test('Clock problems and invalid configuration never trigger the hook', async () => {
  for (const clock of [() => NaN, () => 'yesterday', () => { throw new Error('clock'); }, () => 0]) {
    const f = freshFiles();
    const hook = hookCounter();
    const result = await outcome(run(envFor(openDb(f.collector), openDb(f.visitors)), hook, { clock }));
    assert.equal(hook.calls, 0, 'invalid clock must not trigger');
    assert.ok(result.status === 'blocked' || result.status === 'threw', JSON.stringify(result));
    if (result.status === 'blocked') assert.equal(result.reason, 'clock_invalid');
  }
  {
    const f = freshFiles();
    await run(envFor(openDb(f.collector), openDb(f.visitors)), hookCounter());
    const hook = hookCounter();
    assertBlocked(await run(envFor(openDb(f.collector), openDb(f.visitors)), hook, { clock: () => T0 - 3600000 }), 'clock_went_backwards');
    assert.equal(hook.calls, 0);
  }
  {
    const f = freshFiles();
    const hook = hookCounter();
    assertBlocked(await run(envFor(openDb(f.collector), openDb(f.visitors)), hook, { maxTriggersPerDay: 'many' }), 'invalid_configuration');
    assert.equal(hook.calls, 0);
  }
});

async function concurrent(n, { preset = null, options = {} } = {}) {
  const f = freshFiles();
  if (preset) {
    const seed = openDb(f.collector);
    await preset(seed, f);
  }
  const hook = hookCounter();
  const results = await Promise.all(Array.from({ length: n }, () => {
    const c = openDb(f.collector);
    const v = openDb(f.visitors);
    return triggerCloudflareBuild(envFor(c, v), { clock: () => T0, fetchImpl: hook.fetch, ...fast, ...options })
      .catch(e => ({ status: 'threw', message: e.message }));
  }));
  return { hookCalls: hook.calls, results, file: f.collector };
}

test('Concurrent triggers: 10, 25 and 50 simultaneous invocations reserve exactly one slot', async () => {
  for (const n of [10, 25, 50]) {
    const { hookCalls, results, file } = await concurrent(n);
    assert.equal(hookCalls, 1, `${n} concurrent invocations must call the hook exactly once`);
    assert.equal(results.filter(r => r.status === 'triggered').length, 1);
    assert.equal(capacity(file)[0].day_count, 1);
  }
});

test('Concurrent triggers: zero hook calls when capacity is exhausted or unverifiable', async () => {
  // Use up the three daily slots with sequential, spaced reservations.
  const f = freshFiles();
  for (let i = 0; i < 3; i++) {
    const h = hookCounter();
    const r = await run(envFor(openDb(f.collector), openDb(f.visitors)), h, { clock: () => T0 + i * 3600000 });
    assert.equal(r.status, 'triggered');
  }
  const hook = hookCounter();
  const results = await Promise.all(Array.from({ length: 30 }, () =>
    triggerCloudflareBuild(envFor(openDb(f.collector), openDb(f.visitors)), {
      clock: () => T0 + 4 * 3600000, fetchImpl: hook.fetch, ...fast,
    })));
  assert.equal(hook.calls, 0);
  assert.ok(results.every(r => r.status === 'daily_limit_reached'), JSON.stringify(results.map(r => r.status)));

  // Capacity table missing.
  const g = freshFiles();
  const raw = new DatabaseSync(g.collector);
  raw.exec('DROP TABLE sf_scheduler_capacity');
  raw.close();
  const hook2 = hookCounter();
  const results2 = await Promise.all(Array.from({ length: 30 }, () =>
    triggerCloudflareBuild(envFor(openDb(g.collector), openDb(g.visitors)), { clock: () => T0, fetchImpl: hook2.fetch, ...fast })));
  assert.equal(hook2.calls, 0);
  assert.ok(results2.every(r => r.status === 'blocked'));
});
