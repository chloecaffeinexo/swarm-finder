// Portable, operator-run catalogue recovery. No visitor data or credentials.
// The source is read-only. No stored data is deleted.
import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { PackedStore, editionFiles, listFiles, own, safeId, safePath, sha } from './packed-storage.mjs';

const FORMAT = 'swarm-finder-portable-backup';
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const jsonBytes = v => Buffer.from(JSON.stringify(v, null, 2) + '\n');

function present(path) {
  try { lstatSync(path); return true; }
  catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

function regular(path) {
  const st = lstatSync(path);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`Expected a regular file: ${path}`);
  return readFileSync(path);
}

function directory(path) {
  const st = lstatSync(path);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`Expected a directory: ${path}`);
}

function checked(base, path) {
  safePath(path);
  directory(base);
  const parts = path.split('/');
  let current = base;
  for (let i = 0; i < parts.length - 1; i++) {
    current = join(current, parts[i]);
    directory(current);
  }
  return regular(join(base, ...parts));
}

function within(parent, child) {
  const r = relative(resolve(parent), resolve(child));
  return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !r.startsWith(sep));
}

function fresh(out) {
  out = resolve(out);
  if (present(out)) throw new Error(`Output already exists; refusing to overwrite: ${out}`);
  mkdirSync(out, { recursive: false, mode: 0o700 });
  return out;
}

function write(base, path, data, mode = 0o600) {
  safePath(path);
  const dest = join(base, ...path.split('/'));
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  writeFileSync(dest, data, { flag: 'wx', mode });
}

function diskObjects(root, section) {
  const valid = key => {
    if (typeof key !== 'string' || !/^(packs|indexes)\/[a-f0-9]{64}$/.test(key)) throw new Error('Invalid backup object reference');
    return `${section}/${key}`;
  };
  return {
    async exists(key) {
      const p = valid(key);
      return present(join(root, p));
    },
    async get(key) {
      const p = valid(key);
      if (!present(join(root, p))) return null;
      return { bytes: checked(root, p) };
    },
    async put(key, data) { write(root, valid(key), data); },
  };
}

async function readPacked(store, ref) {
  if (typeof ref !== 'string' || !/^indexes\/[a-f0-9]{64}$/.test(ref)) throw new Error('Invalid catalogue storage reference');
  const index = await store.index(ref);
  const groups = new Map();
  const files = new Map();
  for (const [path, entry] of Object.entries(index.files)) {
    safePath(path);
    if (!Array.isArray(entry) || entry.length !== 4) throw new Error('Invalid stored file entry');
    const [key] = entry;
    if (typeof key !== 'string' || !/^packs\/[a-f0-9]{64}$/.test(key)) throw new Error('Invalid stored pack reference');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([path, entry]);
  }
  for (const [key, entries] of groups) {
    const decoded = await store.decode(key);
    for (const [path, [, offset, length, digest]] of entries) {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 ||
          offset + length > decoded.length) throw new Error('Invalid stored file range');
      const data = decoded.subarray(offset, offset + length);
      if (sha(data) !== digest) throw new Error(`Stored file checksum mismatch: ${path}`);
      files.set(path, data);
    }
  }
  assertPaths(files.keys());
  return files;
}

function assertPaths(paths) {
  const set = new Set(paths);
  for (const path of set) {
    safePath(path);
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      if (set.has(parts.slice(0, i).join('/'))) throw new Error('Conflicting backup file paths');
    }
  }
}

function validPrivatePath(path) {
  safePath(path);
  if (path.startsWith('reports/')) return true;
  if (path === 'collection/pending-discoveries.json') return true;
  if (/^collection\/ledgers\/[^/]+\.json(?:\.gz)?$/.test(path)) {
    safeId(path.slice('collection/ledgers/'.length).replace(/\.json(?:\.gz)?$/, ''));
    return true;
  }
  if (/^collection\/windows\/\d{4}-\d{2}-\d{2}\/state\.json$/.test(path)) return true;
  if (/^collection\/windows\/\d{4}-\d{2}-\d{2}\/responses\/.+/.test(path)) {
    return !path.includes('.tmp.') && !path.includes('.invalid.');
  }
  return false;
}

function parseData(path, data) {
  try {
    return JSON.parse((path.endsWith('.gz') ? gunzipSync(data, { maxOutputLength: 128 * 1024 * 1024 }) : data).toString('utf8'));
  } catch {
    throw new Error(`Invalid saved JSON: ${path}`);
  }
}

function checkEdition(files, id) {
  safeId(id);
  if (!files.has('manifest.json')) throw new Error('Edition manifest is missing');
  const manifest = parseData('manifest.json', files.get('manifest.json'));
  if (!isObject(manifest) || manifest.editionId !== id || !isObject(manifest.digests) || !Object.keys(manifest.digests).length) {
    throw new Error('Invalid edition manifest');
  }
  for (const [path, digest] of Object.entries(manifest.digests)) {
    safePath(path);
    if (!files.has(path) || sha(files.get(path)) !== digest) throw new Error(`Edition integrity check failed: ${path}`);
  }
  if (files.size >= 20000) throw new Error('Edition exceeds hosting file-count limit');
  for (const data of files.values()) {
    if (data.length > 25 * 1024 * 1024) throw new Error('Edition file exceeds hosting size limit');
  }
  for (const path of ['exports/snapshot.json.gz', 'data/history.json']) {
    if (!own(manifest.digests, path)) throw new Error(`Edition is missing recovery data: ${path}`);
    parseData(path, files.get(path));
  }
  return manifest;
}

function checkPrivate(files, pointer) {
  assertPaths(files.keys());
  for (const [path, data] of files) {
    if (!validPrivatePath(path)) throw new Error(`Unexpected private checkpoint path: ${path}`);
    if (path.startsWith('collection/') && !path.includes('/responses/')) {
      const value = parseData(path, data);
      if (!isObject(value)) throw new Error(`Invalid private collection state: ${path}`);
      if (path.startsWith('collection/ledgers/') && !isObject(value.records)) {
        throw new Error(`Invalid collection ledger: ${path}`);
      }
    }
  }
  // Every published edition contributes identities and removals, including
  // editions hidden by a later rollback. Do not silently lose those records.
  const ids = new Set([pointer.currentEditionId, pointer.previousEditionId, ...pointer.history].filter(Boolean));
  for (const id of ids) {
    safeId(id);
    const plain = `collection/ledgers/${id}.json`;
    if (!files.has(plain) && !files.has(plain + '.gz')) throw new Error(`Collection ledger is missing for ${id}`);
  }
}

function checkPointer(pointer, available) {
  if (!isObject(pointer) || !pointer.currentEditionId || !Array.isArray(pointer.history)) {
    throw new Error('No published catalogue is available for backup or recovery');
  }
  safeId(pointer.currentEditionId);
  if (pointer.previousEditionId != null) safeId(pointer.previousEditionId);
  for (const id of pointer.history) safeId(id);
  for (const id of [pointer.currentEditionId, pointer.previousEditionId].filter(Boolean)) {
    if (!available.includes(id)) throw new Error(`Backup is missing edition ${id}`);
  }
}

function selected(pointer, all, editions) {
  checkPointer(pointer, Object.keys(editions));
  const ordered = [...new Set([...pointer.history, ...Object.keys(editions)])].filter(id => own(editions, id));
  for (const id of ordered) safeId(id);
  return all ? ordered : ordered.filter(id => id === pointer.currentEditionId || id === pointer.previousEditionId);
}

async function createBackup({ out, snapshot, allEditions = false, source, clock = Date.now }) {
  const initial = await snapshot.read();
  const { pointer, editions } = initial;
  const ids = selected(pointer, allEditions, editions);
  const priv = await snapshot.privateFiles(initial);
  checkPrivate(priv, pointer);

  out = fresh(out);
  const publicStore = new PackedStore(diskObjects(out, 'public'));
  const privateStore = new PackedStore(diskObjects(out, 'private'));
  const stored = Object.create(null);
  // Decode provider-specific differences now. Every backup pack is independent.
  for (const id of ids) {
    const files = await snapshot.editionFiles(initial, id);
    checkEdition(files, id);
    stored[id] = (await publicStore.save(files)).ref;
  }
  const privateRef = (await privateStore.save(priv)).ref;
  const after = await snapshot.read();
  if (after.signature !== initial.signature) throw new Error('Catalogue changed during backup; the incomplete backup was not finalised');

  const payload = {
    format: FORMAT, version: 1, createdAt: new Date(clock()).toISOString(), source,
    pointer: structuredClone(pointer), editions: stored, private: privateRef,
    omittedEditions: Object.keys(editions).filter(id => !own(stored, id)),
  };
  const manifest = { ...payload, checksum: sha(Buffer.from(JSON.stringify(payload))) };
  const temp = join(out, `backup.${randomUUID()}.tmp`);
  writeFileSync(temp, jsonBytes(manifest), { flag: 'wx', mode: 0o600 });
  renameSync(temp, join(out, 'backup.json'));
  await verifyBackup(out);
  return { out, currentEditionId: pointer.currentEditionId, previousEditionId: pointer.previousEditionId || null,
    editions: ids, omittedEditions: payload.omittedEditions };
}

export async function backupRemote({ mirror, out, allEditions = false, source = 'remote', clock = Date.now }) {
  const snapshot = {
    async read() {
      const { obj, value } = await mirror.read();
      if (value.lease && (!Number.isFinite(value.lease.expiresAt) || value.lease.expiresAt > clock())) {
        throw new Error('A collection or restoration is running; try the backup after it finishes');
      }
      return { ...value, signature: obj ? sha(obj.bytes) : null };
    },
    editionFiles: (s, id) => readPacked(mirror.editions, s.editions[id]),
    privateFiles: async s => {
      const ref = s.progress || s.checkpoint;
      if (!ref) throw new Error('Private collection checkpoint is missing');
      return readPacked(mirror.private, ref);
    },
  };
  return createBackup({ out, snapshot, allEditions, source, clock });
}

export async function backupLocal({ root, storePath = null, out, allEditions = false, clock = Date.now }) {
  root = resolve(root);
  const store = resolve(storePath || join(root, 'store'));
  const dest = resolve(out);
  if (within(root, dest) || within(store, dest)) throw new Error('Backup output must be outside the source data');
  directory(root);
  directory(store);
  const state = join(root, 'collection');
  directory(state);

  function capturePrivate() {
    const files = new Map();
    for (const path of listFiles(state, p => {
      // Ignore local locks, staging work and generated recovery copies.
      const full = `collection/${p}`;
      return validPrivatePath(full);
    })) files.set(`collection/${path}`, checked(root, `collection/${path}`));
    const reports = join(store, 'reports');
    if (present(reports)) {
      directory(reports);
      for (const path of listFiles(reports)) files.set(`reports/${path}`, checked(store, `reports/${path}`));
    }
    return files;
  }

  let firstPrivate = null;
  const snapshot = {
    async read() {
      const lock = join(state, 'daily.lock');
      if (present(lock)) {
        const value = JSON.parse(checked(root, 'collection/daily.lock').toString('utf8'));
        if (!Number.isFinite(value.expiresAt) || value.expiresAt > clock()) {
          throw new Error('A local collection is running; try the backup after it finishes');
        }
      }
      const raw = checked(store, 'current.json');
      const pointer = JSON.parse(raw.toString('utf8'));
      directory(join(store, 'editions'));
      const editions = Object.create(null);
      for (const id of readdirSync(join(store, 'editions')).sort()) {
        if (id.startsWith('.')) continue;
        safeId(id);
        directory(join(store, 'editions', id));
        editions[id] = id;
      }
      const priv = capturePrivate();
      // Cached responses from earlier days are not needed by the next collection.
      const days = [...priv.keys()].flatMap(p => {
        const m = p.match(/^collection\/windows\/(\d{4}-\d{2}-\d{2})\//);
        return m ? [m[1]] : [];
      }).sort();
      const latestDay = days.at(-1);
      for (const path of priv.keys()) {
        if (path.includes('/responses/') && !path.startsWith(`collection/windows/${latestDay}/responses/`)) priv.delete(path);
      }
      const signature = sha(Buffer.from(JSON.stringify([sha(raw), Object.keys(editions),
        [...priv].map(([p, b]) => [p, sha(b)])])));
      if (!firstPrivate) firstPrivate = priv;
      return { pointer, editions, signature };
    },
    async editionFiles(_s, id) { return editionFiles(join(store, 'editions', safeId(id)), id); },
    async privateFiles() { return firstPrivate; },
  };
  return createBackup({ out: dest, snapshot, allEditions, source: 'local', clock });
}

function openBackup(dir) {
  dir = resolve(dir);
  const m = JSON.parse(checked(dir, 'backup.json').toString('utf8'));
  if (!isObject(m) || m.format !== FORMAT || m.version !== 1 || !isObject(m.editions)) throw new Error('Invalid portable backup');
  const { checksum, ...payload } = m;
  if (checksum !== sha(Buffer.from(JSON.stringify(payload)))) throw new Error('Backup manifest checksum mismatch');
  checkPointer(m.pointer, Object.keys(m.editions));
  for (const id of Object.keys(m.editions)) safeId(id);
  const publicStore = new PackedStore(diskObjects(dir, 'public'));
  const privateStore = new PackedStore(diskObjects(dir, 'private'));
  return { dir, m, publicStore, privateStore, checksum };
}

export async function verifyBackup(dir) {
  const b = openBackup(dir);
  const priv = await readPacked(b.privateStore, b.m.private);
  checkPrivate(priv, b.m.pointer);
  let files = 0;
  for (const [id, ref] of Object.entries(b.m.editions)) {
    const edition = await readPacked(b.publicStore, ref);
    checkEdition(edition, id);
    files += edition.size;
  }
  return {
    valid: true, currentEditionId: b.m.pointer.currentEditionId,
    previousEditionId: b.m.pointer.previousEditionId || null,
    editions: Object.keys(b.m.editions), omittedEditions: b.m.omittedEditions || [],
    files, privateFiles: priv.size,
  };
}

export async function restoreRemote({ backup, mirror }) {
  await verifyBackup(backup);
  const b = openBackup(backup);
  const original = await mirror.read();
  const prior = original.value;
  let retry = false;
  if (original.obj) {
    retry = prior.restoring?.backup === b.checksum && !prior.pointer &&
      (!prior.lease || prior.lease.expiresAt <= mirror.clock());
    if (!retry) throw new Error('Destination mirror is not empty; use a new namespace or database');
  }

  const owner = randomUUID();
  const empty = () => ({
    version: 1, pointer: null, editions: Object.create(null), checkpoint: null, progress: null,
    lease: { owner, expiresAt: mirror.clock() + mirror.leaseMs },
    restoring: { backup: b.checksum },
  });
  if (!await mirror.state.compareAndSet('control.json', Buffer.from(JSON.stringify(empty())), original.obj)) {
    throw new Error('Destination mirror changed before restoration');
  }

  const renew = () => mirror.update(v => {
    mirror.owned(v, owner);
    v.lease.expiresAt = mirror.clock() + mirror.leaseMs;
    return v;
  });
  let lastRenew = mirror.clock();
  let renewal = Promise.resolve();
  const checkpoint = async () => {
    if (mirror.clock() - lastRenew >= Math.min(60000, mirror.leaseMs / 3)) {
      lastRenew = mirror.clock();
      renewal = renewal.then(renew);
    }
    await renewal;
  };
  const timer = setInterval(() => { renewal = renewal.then(renew).catch(() => {}); }, Math.max(1000, Math.floor(mirror.leaseMs / 3)));
  timer.unref();

  try {
    const editions = Object.create(null);
    let previous = null;
    for (const [id, ref] of Object.entries(b.m.editions)) {
      const files = await readPacked(b.publicStore, ref);
      checkEdition(files, id);
      editions[id] = (await mirror.editions.save(files, { previous, checkpoint })).ref;
      previous = editions[id];
    }
    const priv = await readPacked(b.privateStore, b.m.private);
    checkPrivate(priv, b.m.pointer);
    const savedPrivate = await mirror.private.save(priv, { checkpoint });
    clearInterval(timer);
    await renewal;
    const commitId = randomUUID();
    const next = {
      version: 1, pointer: structuredClone(b.m.pointer), editions,
      checkpoint: savedPrivate.ref, progress: null, lease: null, commitId,
    };
    try {
      await mirror.update(v => {
        mirror.owned(v, owner);
        return next;
      });
    } catch (e) {
      let check;
      try { check = await mirror.read(); } catch { throw e; }
      if (check.value.commitId !== commitId) throw e;
    }
    return { restored: true, currentEditionId: b.m.pointer.currentEditionId,
      previousEditionId: b.m.pointer.previousEditionId || null, editions: Object.keys(editions), retried: retry };
  } finally {
    clearInterval(timer);
    await renewal;
    const current = await mirror.read();
    if (current.value.lease?.owner === owner) await mirror.release(owner);
  }
}

export async function restoreLocal({ backup, out }) {
  await verifyBackup(backup);
  const b = openBackup(backup);
  if (within(b.dir, resolve(out)) || within(resolve(out), b.dir)) throw new Error('Restore output and backup must be separate directories');
  out = fresh(out);
  const store = join(out, 'store');
  mkdirSync(join(store, 'editions'), { recursive: true, mode: 0o700 });
  mkdirSync(join(store, 'reports'), { recursive: true, mode: 0o700 });
  mkdirSync(join(out, 'collection'), { recursive: true, mode: 0o700 });

  const shared = new Map();
  for (const [id, ref] of Object.entries(b.m.editions)) {
    const files = await readPacked(b.publicStore, ref);
    checkEdition(files, id);
    for (const [path, data] of files) {
      const target = `store/editions/${id}/${path}`;
      const key = sha(data);
      if (shared.has(key)) {
        const dest = join(out, ...safePath(target).split('/'));
        mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
        let linked = false;
        try { linkSync(shared.get(key), dest); linked = true; }
        catch (e) {
          if (!['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK'].includes(e.code)) throw e;
        }
        if (linked) continue;
      }
      write(out, target, data, 0o600);
      shared.set(key, join(out, target));
    }
  }
  const priv = await readPacked(b.privateStore, b.m.private);
  checkPrivate(priv, b.m.pointer);
  for (const [path, data] of priv) {
    write(out, path.startsWith('reports/') ? `store/${path}` : path, data);
  }
  symlinkSync(join('editions', b.m.pointer.currentEditionId), join(store, 'current'), 'dir');
  const temp = join(store, `current.${randomUUID()}.tmp`);
  writeFileSync(temp, jsonBytes(b.m.pointer), { flag: 'wx', mode: 0o600 });
  renameSync(temp, join(store, 'current.json'));
  return { restored: true, root: out, store, currentEditionId: b.m.pointer.currentEditionId,
    previousEditionId: b.m.pointer.previousEditionId || null, editions: Object.keys(b.m.editions) };
}
