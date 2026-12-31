import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { netlifyObjects, sha } from './packed-storage.mjs';
import { RemoteMirror, runRemoteDaily } from './remote-daily.mjs';
import { createRemoteReader } from './remote-reader.mjs';

function namespace(env) {
  const value = env.SF_NETLIFY_NAMESPACE || 'production';
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(value)) throw new Error('Invalid Netlify storage namespace');
  return value;
}

export function netlifyRuntime({ getStore, env = process.env, dataDir = null }) {
  const ns = namespace(env);
  const open = kind => netlifyObjects(getStore({ name: `swarm-finder-${ns}-${kind}`, consistency: 'strong' }));
  const editions = open('editions');
  const state = open('state');
  const mutable = open('visitors');
  const mirror = new RemoteMirror({ editions, state });

  let data = dataDir;
  if (!data) {
    const candidates = [
      env.LAMBDA_TASK_ROOT && join(env.LAMBDA_TASK_ROOT, 'sf-netlify-data'),
      join(process.cwd(), 'sf-netlify-data'),
      resolve(import.meta.dirname, '../../sf-netlify-data'),
    ].filter(Boolean);
    data = candidates.find(p => existsSync(join(p, 'config.json'))) || null;
  }
  let config = {};
  if (data) config = JSON.parse(readFileSync(join(data, 'config.json'), 'utf8'));
  return {
    mirror, state, mutable,
    fallbackDir: data && config.fallbackId ? join(data, 'fallback') : null,
    fallbackId: config.fallbackId || null,
    initialSnapshotPath: data ? join(data, 'initial-snapshot.json.gz') : null,
    ns,
  };
}

const isProduction = context => context?.deploy?.context === 'production';
const reply = (status, value) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

export function createNetlifyHandlers({
  runtime, env = process.env, dispatchFetch = globalThis.fetch,
  sourceFetch = globalThis.fetch, clock = Date.now, run = runRemoteDaily,
}) {
  let readers = new Map();
  function reader(production) {
    const key = production ? 'production' : 'preview';
    if (!readers.has(key)) {
      const r = runtime();
      readers.set(key, createRemoteReader({
        mirror: production ? r.mirror : null,
        mutable: production ? r.mutable : null,
        fallbackDir: r.fallbackDir, fallbackId: r.fallbackId,
        mirrorId: `netlify-${r.ns}`, readOnly: !production, clock,
      }));
    }
    return readers.get(key);
  }

  async function site(request, context = {}) {
    const url = new URL(request.url);
    const prefix = '/.netlify/functions/sf-site';
    let rewritten = request;
    if (url.pathname === prefix || url.pathname.startsWith(prefix + '/')) {
      url.pathname = url.pathname.slice(prefix.length) || '/';
      rewritten = new Request(url, request);
    }
    return reader(isProduction(context))(rewritten, { ip: context.ip || 'unknown' });
  }

  async function scheduled(request, context = {}) {
    if (env.SF_NETLIFY_COLLECTION_ENABLED !== 'true') return reply(200, { status: 'disabled' });
    if (!isProduction(context)) return reply(403, { status: 'production_only' });
    const r = runtime();
    const current = (await r.mirror.read()).value;
    const day = new Date(clock()).toISOString().slice(0, 10);
    if (current.lease && current.lease.expiresAt > clock()) return reply(200, { status: 'locked' });
    if (current.pointer?.lastAttempt?.ok && current.pointer.lastAttempt.windowId === day &&
        current.pointer.completeness === 'complete') return reply(200, { status: 'already_published' });

    // A rolled-back edition retains the original successful window in history;
    // the collector itself prevents republishing that window.
    const siteUrl = env.URL || context.site?.url;
    let target;
    try {
      target = new URL('/.netlify/functions/sf-refresh-background', siteUrl);
      if (target.protocol !== 'https:') throw new Error('HTTPS required');
    } catch {
      return reply(503, { status: 'site_url_unavailable' });
    }
    const token = randomBytes(32).toString('hex');
    const key = `jobs/${sha(token)}.json`;
    const job = { version: 1, createdAt: clock(), expiresAt: clock() + 5 * 60 * 1000, day };
    if (!await r.state.compareAndSet(key, Buffer.from(JSON.stringify(job)), null)) {
      return reply(503, { status: 'job_not_created' });
    }
    const res = await dispatchFetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: '{}',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (res.status !== 202) return reply(502, { status: 'dispatch_failed' });
    return reply(202, { status: 'accepted', job: sha(token) });
  }

  async function background(request, context = {}) {
    if (env.SF_NETLIFY_COLLECTION_ENABLED !== 'true') return reply(403, { status: 'disabled' });
    if (!isProduction(context)) return reply(403, { status: 'production_only' });
    if (request.method !== 'POST') return reply(405, { status: 'method_not_allowed' });
    const auth = request.headers.get('authorization') || '';
    const match = /^Bearer ([a-f0-9]{64})$/.exec(auth);
    if (!match) return reply(401, { status: 'unauthorized' });
    const r = runtime();
    const id = sha(match[1]);
    const key = `jobs/${id}.json`;
    const stored = await r.state.get(key);
    if (!stored) return reply(401, { status: 'unauthorized' });
    const job = JSON.parse(stored.bytes.toString('utf8'));
    const expected = Buffer.from(key.slice(5, 69), 'hex');
    const actual = Buffer.from(id, 'hex');
    if (!timingSafeEqual(expected, actual) || job.claimed || !Number.isFinite(job.expiresAt) ||
        job.expiresAt <= clock() || job.day !== new Date(clock()).toISOString().slice(0, 10)) {
      return reply(401, { status: 'unauthorized' });
    }
    if (!await r.state.compareAndSet(key, Buffer.from(JSON.stringify({ ...job, claimed: true })), stored)) {
      return reply(409, { status: 'already_claimed' });
    }

    let record;
    try {
      const integer = (name, fallback, min, max) => {
        const value = env[name] === undefined || env[name] === '' ? fallback : Number(env[name]);
        if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid setting: ${name}`);
        return value;
      };
      const result = await run({
        mirror: r.mirror,
        initialSnapshotPath: r.initialSnapshotPath,
        fetchImpl: sourceFetch,
        mode: 'live',
        clock,
        paceMs: integer('SF_PACE_MS', 100, 0, 60000),
        maxConcurrency: integer('SF_CONCURRENCY', 4, 1, 16),
        discoveryLimit: integer('SF_DISCOVERY_LIMIT', 16, 0, 1000),
        maxDurationMs: 10 * 60 * 1000,
      });
      record = { job: id, finishedAt: new Date(clock()).toISOString(), ...result };
    } catch (e) {
      record = { job: id, finishedAt: new Date(clock()).toISOString(), status: 'error', published: false, reason: String(e.message || e) };
    }
    await r.state.put(`completions/${id}.json`, Buffer.from(JSON.stringify(record)));
    return reply(record.status === 'error' ? 500 : 200, { status: record.status });
  }

  return { site, scheduled, background };
}
