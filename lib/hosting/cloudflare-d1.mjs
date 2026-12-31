// Build-time access to private Cloudflare D1 storage over the standard API.
import { randomUUID } from 'node:crypto';
import { sha, parallel } from './packed-storage.mjs';
import { RemoteMirror } from './remote-daily.mjs';

const CHUNK = 192 * 1024;
const BATCH = 3;

export function cloudflareNamespace(env) {
  const ns = env.SF_CLOUDFLARE_NAMESPACE || 'production';
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(ns)) throw new Error('Invalid Cloudflare storage namespace');
  return ns;
}

export function d1Http({ accountId, databaseId, token, fetchImpl = globalThis.fetch }) {
  if (!/^[a-fA-F0-9]{32}$/.test(accountId || '')) throw new Error('SF_CLOUDFLARE_ACCOUNT_ID is missing or invalid');
  if (!/^[a-fA-F0-9-]{36}$/.test(databaseId || '')) throw new Error('Cloudflare D1 database identifier is missing or invalid');
  if (!token) throw new Error('SF_CLOUDFLARE_D1_TOKEN is required');
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  return async (sql, params = []) => {
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql, params }),
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new Error('Cloudflare D1 request failed');
    }
    if (!res.ok) throw new Error(`Cloudflare D1 returned HTTP ${res.status}`);
    let body;
    try { body = await res.json(); } catch { throw new Error('Cloudflare D1 returned invalid JSON'); }
    const results = body?.result;
    if (body?.success !== true || !Array.isArray(results) || results.length !== 1 ||
        results[0].success !== true) throw new Error('Cloudflare D1 query failed');
    return results[0].results || [];
  };
}

export function d1Objects(query, namespace, kind) {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(namespace)) throw new Error('Invalid storage namespace');
  if (!['editions', 'state'].includes(kind)) throw new Error('Invalid storage kind');
  const prefix = [namespace, kind];

  async function metadata(key) {
    const rows = await query(
      'SELECT version, digest, byte_length, chunk_count FROM sf_collector_objects WHERE namespace=? AND kind=? AND object_key=?',
      [...prefix, key]);
    return rows[0] || null;
  }

  async function writeChunks(key, bytes, group) {
    const count = Math.ceil(bytes.length / CHUNK);
    const starts = Array.from({ length: Math.ceil(count / BATCH) }, (_, i) => i * BATCH);
    await parallel(starts, 6, async start => {
      if (count === 1) {
        await query(
          'INSERT OR IGNORE INTO sf_collector_chunks(namespace,kind,object_key,chunk_group,part,data) VALUES(?,?,?,?,?,?)',
          [...prefix, key, group, 0, bytes.toString('base64')]);
        return;
      }
      const end = Math.min(count, start + BATCH);
      const parts = [];
      for (let i = start; i < end; i++) parts.push(bytes.subarray(i * CHUNK, (i + 1) * CHUNK).toString('base64'));
      await query(
        `INSERT OR IGNORE INTO sf_collector_chunks(namespace,kind,object_key,chunk_group,part,data)
         SELECT ?,?,?,?,CAST(j.key AS INTEGER)+?,j.value FROM json_each(?) AS j`,
        [...prefix, key, group, start, JSON.stringify(parts)]);
    });
    return count;
  }

  return {
    async exists(key) { return Boolean(await metadata(key)); },

    async get(key) {
      // Read metadata and the first chunks together, from the same stored version.
      const first = await query(
        `SELECT o.version,o.digest,o.byte_length,o.chunk_count,c.part,c.data
         FROM sf_collector_objects o
         LEFT JOIN sf_collector_chunks c
           ON c.namespace=o.namespace AND c.kind=o.kind AND c.object_key=o.object_key
           AND c.chunk_group=CASE WHEN o.object_key='control.json' THEN o.version ELSE o.digest END
           AND c.part>=0 AND c.part<?
         WHERE o.namespace=? AND o.kind=? AND o.object_key=?
         ORDER BY c.part`,
        [BATCH, ...prefix, key]);
      if (!first.length) return null;
      const m = first[0];
      const count = Number(m.chunk_count);
      const length = Number(m.byte_length);
      if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(length) ||
          length < 0 || length > 128 * 1024 * 1024 || count !== Math.ceil(length / CHUNK)) {
        throw new Error('Invalid Cloudflare stored object metadata');
      }
      const group = key === 'control.json' ? m.version : m.digest;
      const parts = new Array(count);
      const starts = Array.from({ length: Math.ceil(count / BATCH) }, (_, i) => i * BATCH);
      await parallel(starts, 6, async start => {
        const end = Math.min(count, start + BATCH);
        const rows = start === 0 ? first : await query(
          'SELECT part,data FROM sf_collector_chunks WHERE namespace=? AND kind=? AND object_key=? AND chunk_group=? AND part>=? AND part<? ORDER BY part',
          [...prefix, key, group, start, end]);
        if (rows.length !== end - start) throw new Error('Cloudflare stored object chunk is missing');
        for (let i = 0; i < rows.length; i++) {
          if (rows[i].part === null || Number(rows[i].part) !== start + i || typeof rows[i].data !== 'string') {
            throw new Error('Cloudflare stored object chunk is missing');
          }
          parts[start + i] = Buffer.from(rows[i].data, 'base64');
        }
      });
      const bytes = Buffer.concat(parts);
      if (bytes.length !== length || sha(bytes) !== m.digest) throw new Error('Cloudflare stored object checksum mismatch');
      return { bytes, etag: m.version };
    },

    async put(key, input) {
      if (key === 'control.json') throw new Error('Control state requires a conditional write');
      const bytes = Buffer.from(input);
      const digest = sha(bytes);
      const count = await writeChunks(key, bytes, digest);
      await query(
        'INSERT OR IGNORE INTO sf_collector_objects(namespace,kind,object_key,version,digest,byte_length,chunk_count) VALUES(?,?,?,?,?,?,?)',
        [...prefix, key, digest, digest, bytes.length, count]);
    },

    async compareAndSet(key, input, previous) {
      if (key !== 'control.json') throw new Error('Only control state supports conditional writes');
      if (previous && !previous.etag) throw new Error('Conditional write requires a previous version');
      const bytes = Buffer.from(input);
      const digest = sha(bytes);
      const version = randomUUID();
      const count = await writeChunks(key, bytes, version);
      let rows;
      if (!previous) {
        rows = await query(
          'INSERT OR IGNORE INTO sf_collector_objects(namespace,kind,object_key,version,digest,byte_length,chunk_count) VALUES(?,?,?,?,?,?,?) RETURNING version',
          [...prefix, key, version, digest, bytes.length, count]);
      } else {
        rows = await query(
          'UPDATE sf_collector_objects SET version=?,digest=?,byte_length=?,chunk_count=? WHERE namespace=? AND kind=? AND object_key=? AND version=? RETURNING version',
          [version, digest, bytes.length, count, ...prefix, key, previous.etag]);
      }
      return rows.length === 1 && rows[0].version === version;
    },
  };
}

export function cloudflareDatabases(env, fetchImpl = globalThis.fetch) {
  if (!env.SF_CLOUDFLARE_COLLECTOR_DB || !env.SF_CLOUDFLARE_VISITOR_DB) {
    throw new Error('Separate Cloudflare collector and visitor databases are required');
  }
  if (env.SF_CLOUDFLARE_COLLECTOR_DB.toLowerCase() === env.SF_CLOUDFLARE_VISITOR_DB.toLowerCase()) {
    throw new Error('Collector and visitor databases must be different');
  }
  const open = databaseId => d1Http({
    accountId: env.SF_CLOUDFLARE_ACCOUNT_ID, databaseId,
    token: env.SF_CLOUDFLARE_D1_TOKEN, fetchImpl,
  });
  return { collector: open(env.SF_CLOUDFLARE_COLLECTOR_DB), visitors: open(env.SF_CLOUDFLARE_VISITOR_DB) };
}

export function cloudflareMirror(query, namespace, clock = Date.now) {
  return new RemoteMirror({
    editions: d1Objects(query, namespace, 'editions'),
    state: d1Objects(query, namespace, 'state'),
    clock,
    leaseMs: 25 * 60 * 1000,
    delta: true,
  });
}
