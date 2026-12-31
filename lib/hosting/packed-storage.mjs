// Packed, content-addressed storage for asynchronous object stores.
// No dependency on a hosting SDK and no deletion of stored objects.
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { decodeDelta, encodeDelta, isDelta, matchPath, parseDelta } from './delta-storage.mjs';

export const sha = data => createHash('sha256').update(data).digest('hex');
export const own = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));

export function safePath(path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || /[\x00-\x1f\x7f]/.test(path)) {
    throw new Error('Invalid stored path');
  }
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..' || part === '__proto__' || part === 'constructor' || part === 'prototype') {
      throw new Error('Invalid stored path');
    }
  }
  return path;
}

export function safeId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(id) || ['constructor', 'prototype'].includes(id)) {
    throw new Error('Invalid edition identifier');
  }
  return id;
}

export async function parallel(items, limit, fn) {
  let next = 0;
  let failure = null;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failure && next < items.length) {
      const i = next++;
      try { await fn(items[i], i); } catch (e) { failure ||= e; }
    }
  });
  await Promise.all(workers);
  if (failure) throw failure;
}

export function listFiles(dir, select = () => true) {
  const out = [];
  function walk(rel) {
    const base = rel ? join(dir, rel) : dir;
    for (const name of readdirSync(base).sort()) {
      const child = rel ? `${rel}/${name}` : name;
      const st = lstatSync(join(dir, child));
      if (st.isSymbolicLink()) throw new Error(`Symbolic link refused: ${child}`);
      if (st.isDirectory()) walk(child);
      else if (st.isFile()) {
        if (select(child)) out.push(safePath(child));
      } else throw new Error(`Unsupported stored file: ${child}`);
    }
  }
  walk('');
  return out;
}

function toArrayBuffer(buf) {
  const b = Buffer.from(buf);
  const out = new Uint8Array(b.byteLength);
  out.set(b);
  return out.buffer;
}

// Adapt a Netlify Blobs store configured with strong consistency.
export function netlifyObjects(store) {
  if (!store) throw new Error('Netlify Blobs store is required');
  return {
    async get(key) {
      const r = await store.getWithMetadata(key, { type: 'arrayBuffer', consistency: 'strong' });
      if (!r) return null;
      return { bytes: Buffer.from(r.data), etag: r.etag };
    },
    async exists(key) {
      if (typeof store.getMetadata === 'function') {
        return Boolean(await store.getMetadata(key, { consistency: 'strong' }));
      }
      return Boolean(await store.getWithMetadata(key, { type: 'arrayBuffer', consistency: 'strong' }));
    },
    async put(key, bytes) {
      await store.set(key, toArrayBuffer(bytes));
    },
    async compareAndSet(key, bytes, previous) {
      if (previous && !previous.etag) throw new Error('Conditional write requires an ETag');
      const r = await store.set(key, toArrayBuffer(bytes), previous ? { onlyIfMatch: previous.etag } : { onlyIfNew: true });
      if (!r || typeof r.modified !== 'boolean') throw new Error('Storage did not confirm conditional write');
      return r.modified;
    },
  };
}

export class PackedStore {
  constructor(objects, { cacheBytes = 32 * 1024 * 1024, delta = false } = {}) {
    this.objects = objects;
    this.delta = delta;
    this.cacheBytes = cacheBytes;
    this.cache = new Map();
    this.cached = 0;
    this.decodedCache = new Map();
    this.decodedBytes = 0;
    this.packRoots = new Map();
    this.pending = new Map();
  }

  rootsOf(key, bytes) {
    if (this.packRoots.has(key)) return this.packRoots.get(key);
    let root = null;
    if (isDelta(bytes)) {
      const h = parseDelta(bytes).header;
      root = { bases: h.bases, mapping: new Map(h.files.map(f => [`${f[0]}:${f[1]}`, [f[2], f[3], f[4]]])) };
    }
    if (this.packRoots.size >= 512) this.packRoots.delete(this.packRoots.keys().next().value);
    this.packRoots.set(key, root);
    return root;
  }

  remember(key, value, size) {
    if (size > this.cacheBytes) return;
    if (this.cache.has(key)) {
      this.cached -= this.cache.get(key).size;
      this.cache.delete(key);
    }
    this.cache.set(key, { value, size });
    this.cached += size;
    while (this.cached > this.cacheBytes) {
      const first = this.cache.keys().next().value;
      this.cached -= this.cache.get(first).size;
      this.cache.delete(first);
    }
  }

  async load(key) {
    if (typeof key !== 'string' || !/^(packs|indexes)\/[a-f0-9]{64}$/.test(key)) throw new Error('Invalid object reference');
    if (this.cache.has(key)) {
      const hit = this.cache.get(key);
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit.value;
    }
    if (this.delta && this.pending.has(key)) return this.pending.get(key);
    if (this.delta) {
      const task = this.readObject(key);
      this.pending.set(key, task);
      try { return await task; }
      finally { this.pending.delete(key); }
    }
    return this.readObject(key);
  }

  async readObject(key) {
    const obj = await this.objects.get(key);
    if (!obj) throw new Error('Stored object is missing');
    if (sha(obj.bytes) !== key.split('/')[1]) throw new Error('Stored object checksum mismatch');
    let value = obj.bytes;
    let size = value.length;
    if (key.startsWith('indexes/')) {
      const raw = gunzipSync(value, { maxOutputLength: 32 * 1024 * 1024 });
      value = JSON.parse(raw.toString('utf8'));
      if (![1, 2].includes(value.version) || !value.files || typeof value.files !== 'object') throw new Error('Invalid storage index');
      size = raw.length;
    }
    this.remember(key, value, size);
    return value;
  }

  async decode(key, stored = null) {
    if (stored) {
      if (sha(stored) !== key.split('/')[1]) throw new Error('Stored object checksum mismatch');
    }
    if (this.decodedCache.has(key)) {
      const hit = this.decodedCache.get(key);
      this.decodedCache.delete(key);
      this.decodedCache.set(key, hit);
      return hit;
    }
    const bytes = stored || await this.load(key);
    let decoded;
    if (isDelta(bytes)) {
      decoded = await decodeDelta(bytes, base => this.decodeBase(base));
    } else {
      decoded = gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 });
    }
    const limit = Math.floor(this.cacheBytes / 2);
    if (decoded.length <= limit) {
      if (this.decodedCache.has(key)) {
        this.decodedBytes -= this.decodedCache.get(key).length;
        this.decodedCache.delete(key);
      }
      this.decodedCache.set(key, decoded);
      this.decodedBytes += decoded.length;
      while (this.decodedBytes > limit) {
        const first = this.decodedCache.keys().next().value;
        this.decodedBytes -= this.decodedCache.get(first).length;
        this.decodedCache.delete(first);
      }
    }
    return decoded;
  }

  async decodeBase(key) {
    const bytes = await this.load(key);
    if (isDelta(bytes)) throw new Error('Delta storage base must be an independent pack');
    return this.decode(key, bytes);
  }

  async previousFiles(ref) {
    const index = await this.index(ref);
    const result = new Map();
    const roots = new Map();
    const paths = [...Object.keys(index.files)].sort();
    for (const path of paths) {
      safePath(path);
      const [key, offset, length] = index.files[path];
      if (!roots.has(key)) {
        const root = this.packRoots.has(key) ? this.packRoots.get(key) : this.rootsOf(key, await this.load(key));
        roots.set(key, root);
      }
      const root = roots.get(key);
      let base = { key, offset, length };
      if (root) {
        const f = root.mapping.get(`${offset}:${length}`);
        if (!f || f[0] === -1) continue;
        base = { key: root.bases[f[0]], offset: f[1], length: f[2] };
      }
      // Sorted paths make the latest dated ledger the last one for that pattern.
      result.set(matchPath(path), base);
    }
    return result;
  }

  async save(files, { checkpoint = async () => {}, previous = null } = {}) {
    const index = { version: 1, files: Object.create(null) };
    const packs = new Map();
    const groups = [];
    const known = new Map();
    const previousFiles = this.delta && previous ? await this.previousFiles(previous) : null;
    let group = [];
    let groupSize = 0;
    let groupKind = null;

    const flush = () => {
      if (!group.length) return;
      const parts = group.map(f => f.data);
      const packed = gzipSync(Buffer.concat(parts), { level: 3 });
      const key = `packs/${sha(packed)}`;
      packs.set(key, packed);
      if (previousFiles) groups.push({ key, packed, files: group });
      let offset = 0;
      for (const f of group) {
        index.files[f.path] = [key, offset, f.data.length, sha(f.data)];
        offset += f.data.length;
      }
      group = [];
      groupSize = 0;
    };

    for (const path of [...files.keys()].sort()) {
      safePath(path);
      const data = Buffer.from(files.get(path));
      const kind = path.startsWith('model/') ? 'model'
        : path.startsWith('data/models/') ? 'shard'
        : path.startsWith('exports/') || path.startsWith('data/') || path.startsWith('assets/') ? path
        : path.split('/')[0];
      if (group.length && (kind !== groupKind || groupSize + data.length > 1024 * 1024)) flush();
      groupKind = kind;
      group.push({ path, data });
      groupSize += data.length;
      if (groupSize >= 1024 * 1024) flush();
    }
    flush();

    if (previousFiles) {
      const remap = new Map();
      await parallel(groups, 2, async group => {
        // Reuse an identical independent pack when one is already stored.
        const exists = await this.objects.exists(group.key);
        known.set(group.key, exists);
        if (exists) return;
        const delta = await encodeDelta(group.files, previousFiles, key => this.decodeBase(key));
        if (delta && delta.length < group.packed.length * 0.9) {
          // Verify the new representation locally before uploading it.
          const restored = await decodeDelta(delta, key => this.decodeBase(key));
          if (!restored.equals(Buffer.concat(group.files.map(f => f.data)))) {
            throw new Error('Delta storage verification failed');
          }
          const key = `packs/${sha(delta)}`;
          remap.set(group.key, key);
          packs.delete(group.key);
          packs.set(key, delta);
          this.rootsOf(key, delta);
        }
      });
      for (const entry of Object.values(index.files)) {
        if (remap.has(entry[0])) entry[0] = remap.get(entry[0]);
      }
      if (remap.size) {
        index.version = 2;
        // Give newly added files an independent base so later editions can
        // store only their changes as well.
        const added = Object.keys(index.files).filter(path => {
          const delta = packs.get(index.files[path][0]);
          return isDelta(delta) && !previousFiles.has(matchPath(path));
        });
        let batch = [];
        let bytes = 0;
        const saveAdded = () => {
          if (!batch.length) return;
          const packed = gzipSync(Buffer.concat(batch.map(path => Buffer.from(files.get(path)))), { level: 3 });
          const key = `packs/${sha(packed)}`;
          packs.set(key, packed);
          let offset = 0;
          for (const path of batch) {
            const length = Buffer.from(files.get(path)).length;
            index.files[path][0] = key;
            index.files[path][1] = offset;
            offset += length;
          }
          batch = [];
          bytes = 0;
        };
        for (const path of added) {
          const length = Buffer.from(files.get(path)).length;
          if (batch.length && bytes + length > 1024 * 1024) saveAdded();
          batch.push(path);
          bytes += length;
        }
        saveAdded();
      }
    }

    const entries = [...packs.entries()];
    let uploaded = 0;
    let uploadedBytes = 0;
    await parallel(entries, 8, async ([key, data]) => {
      const exists = known.has(key) ? known.get(key) : await this.objects.exists(key);
      if (!exists) {
        await this.objects.put(key, data);
        uploaded++;
        uploadedBytes += data.length;
      }
      // Read back both new and reused objects before making them visible.
      const saved = await this.objects.get(key);
      if (!saved || sha(saved.bytes) !== key.split('/')[1]) throw new Error('Uploaded object verification failed');
      await checkpoint();
    });

    const rawIndex = gzipSync(Buffer.from(JSON.stringify(index)), { level: 3 });
    const ref = `indexes/${sha(rawIndex)}`;
    if (!(await this.objects.exists(ref))) {
      await this.objects.put(ref, rawIndex);
      uploaded++;
      uploadedBytes += rawIndex.length;
    }
    if (this.cache.has(ref)) {
      this.cached -= this.cache.get(ref).size;
      this.cache.delete(ref);
    }
    await this.load(ref);
    return { ref, uploaded, uploadedBytes, files: files.size, packs: packs.size };
  }

  async index(ref) {
    return this.load(ref);
  }

  async file(ref, path) {
    safePath(path);
    const index = await this.load(ref);
    if (!own(index.files, path)) return null;
    const [key, offset, length, digest] = index.files[path];
    let decoded;
    decoded = await this.decode(key);
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > decoded.length) {
      throw new Error('Invalid stored file range');
    }
    const data = decoded.subarray(offset, offset + length);
    if (sha(data) !== digest) throw new Error('Stored file checksum mismatch');
    return data;
  }

  async restore(ref, dir, { privateFiles = false } = {}) {
    mkdirSync(dir, { recursive: true, mode: privateFiles ? 0o700 : 0o755 });
    const index = await this.load(ref);
    const groups = new Map();
    for (const [path, entry] of Object.entries(index.files)) {
      safePath(path);
      if (!groups.has(entry[0])) groups.set(entry[0], []);
      groups.get(entry[0]).push([path, entry]);
    }
    await parallel([...groups.entries()], 8, async ([key, entries]) => {
      const obj = await this.objects.get(key);
      if (!obj || `packs/${sha(obj.bytes)}` !== key) throw new Error('Restore object verification failed');
      let decoded;
      if (this.delta || isDelta(obj.bytes)) {
        this.rootsOf(key, obj.bytes);
        if (!this.cache.has(key)) this.remember(key, obj.bytes, obj.bytes.length);
        if (isDelta(obj.bytes)) decoded = await this.decode(key, obj.bytes);
        else decoded = gunzipSync(obj.bytes, { maxOutputLength: 64 * 1024 * 1024 });
      } else {
        decoded = gunzipSync(obj.bytes, { maxOutputLength: 64 * 1024 * 1024 });
      }
      for (const [path, [, offset, length, digest]] of entries) {
        const data = decoded.subarray(offset, offset + length);
        if (data.length !== length || sha(data) !== digest) throw new Error('Restore file verification failed');
        const dest = join(dir, ...path.split('/'));
        mkdirSync(dirname(dest), { recursive: true, mode: privateFiles ? 0o700 : 0o755 });
        writeFileSync(dest, data, { flag: 'wx', mode: privateFiles ? 0o600 : 0o644 });
      }
    });
  }
}

export function editionFiles(dir, editionId) {
  safeId(editionId);
  const files = new Map(listFiles(dir).map(path => [path, readFileSync(join(dir, path))]));
  if (!files.has('manifest.json')) throw new Error('Edition manifest is missing');
  const manifest = JSON.parse(files.get('manifest.json').toString('utf8'));
  if (manifest.editionId !== editionId) throw new Error('Edition identifier mismatch');
  if (!manifest.digests || !Object.keys(manifest.digests).length) throw new Error('Edition digests are missing');
  for (const [path, digest] of Object.entries(manifest.digests)) {
    safePath(path);
    if (!files.has(path) || sha(files.get(path)) !== digest) throw new Error(`Edition integrity check failed: ${path}`);
  }
  if (files.size >= 20000) throw new Error('Edition exceeds hosting file-count limit');
  for (const [path, data] of files) {
    if (data.length > 25 * 1024 * 1024) throw new Error(`Edition file exceeds hosting size limit: ${path}`);
  }
  return files;
}
