import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { PackedStore, listFiles, sha } from '../../lib/hosting/packed-storage.mjs';
import { isDelta, parseDelta } from '../../lib/hosting/delta-storage.mjs';
import { cloudflareMirror, d1Objects } from '../../lib/hosting/cloudflare-d1.mjs';

const ROOT = mkdtempSync(join(tmpdir(), 'sf-delta-test-'));
let seq = 0;

function memory() {
  const map = new Map();
  return {
    map,
    async exists(k) { return map.has(k); },
    async get(k) { return map.has(k) ? { bytes: map.get(k) } : null; },
    async put(k, v) { if (!map.has(k)) map.set(k, Buffer.from(v)); },
  };
}

function edition(day, { added = false } = {}) {
  const rows = Array.from({ length: 400 }, (_, i) => ({
    id: i, name: `Publisher ${i}/model-${i}`, seeders: (i * 17 + (i % 3 === 0 ? day : 0)) % 101,
    description: sha(String(i)),
  }));
  const raw = Buffer.from(JSON.stringify({ day, rows }));
  const unusual = Buffer.concat([gzipSync(raw, { level: 3 }), gzipSync(Buffer.from('extra gzip member'))]);
  const files = new Map([
    ['data/catalog.json', raw],
    ['data/catalog.json.gz', gzipSync(raw, { level: 6 })],
    [`data/search-index.${sha(raw)}.json.gz`, gzipSync(raw, { level: 9 })],
    [`collection/ledgers/ed-${String(day).padStart(2, '0')}.json.gz`, gzipSync(raw, { level: 3 })],
    ['data/unusual.json.gz', unusual],
    ['data/empty.json', Buffer.alloc(0)],
    ['model/a/index.html', Buffer.from(`<html><body data-edition-id="${day}">${raw.toString().slice(0, 2000)}</body></html>`)],
    ['assets/binary.bin', Buffer.from([0, 1, 2, 255, day])],
  ]);
  if (added) files.set('model/new/index.html', Buffer.from(`new ${day} ${sha('new')}\n`.repeat(100)));
  return files;
}

async function verify(objects, ref, expected, options = {}) {
  const dir = join(ROOT, String(++seq));
  const store = new PackedStore(objects, options);
  await store.restore(ref, dir);
  assert.deepEqual(listFiles(dir), [...expected.keys()].sort());
  for (const [path, data] of expected) {
    assert.ok(readFileSync(join(dir, path)).equals(data), path);
    assert.ok((await store.file(ref, path)).equals(data), path);
  }
}

function checkDepth(objects) {
  for (const [key, bytes] of objects.map) {
    if (!key.startsWith('packs/') || !isDelta(bytes)) continue;
    for (const base of parseDelta(bytes).header.bases) {
      assert.ok(objects.map.has(base));
      assert.equal(isDelta(objects.map.get(base)), false);
    }
  }
}

test('Cloudflare delta storage restores every file exactly across legacy and successive editions', async () => {
  const objects = memory();
  const legacy = new PackedStore(objects);
  const firstFiles = edition(0);
  const first = await legacy.save(firstFiles);
  const original = new Map([...objects.map].map(([k, v]) => [k, Buffer.from(v)]));
  let previous = first.ref;
  const saved = [[first.ref, firstFiles]];
  for (let day = 1; day <= 4; day++) {
    const store = new PackedStore(objects, { delta: true });
    const files = edition(day, { added: true });
    if (day === 4) files.delete('model/a/index.html');
    const result = await store.save(files, { previous });
    assert.equal((await store.index(result.ref)).version, 2);
    const index = await store.index(result.ref);
    if (day === 2 || day === 3) {
      const key = index.files['model/new/index.html'][0];
      assert.ok(isDelta(objects.map.get(key)));
    }
    saved.push([result.ref, files]);
    previous = result.ref;
  }
  checkDepth(objects);
  for (const [k, v] of original) assert.ok(objects.map.get(k).equals(v));
  for (const [ref, files] of saved) {
    await verify(objects, ref, files, { delta: true, cacheBytes: 1024 });
  }
});

test('Cloudflare delta storage falls back to an independent pack when data changes completely', async () => {
  const objects = memory();
  const store = new PackedStore(objects, { delta: true });
  const first = await store.save(edition(0));
  const changed = new Map([['data/catalog.json', randomBytes(10000)]]);
  const second = await store.save(changed, { previous: first.ref });
  assert.equal((await store.index(second.ref)).version, 1);
  await verify(objects, second.ref, changed, { delta: true });

  const netlify = new PackedStore(objects);
  const thirdFiles = edition(3);
  const third = await netlify.save(thirdFiles, { previous: first.ref });
  assert.equal((await netlify.index(third.ref)).version, 1);
  await verify(objects, third.ref, thirdFiles);
});

test('Cloudflare delta restoration and rollback reject missing or corrupt base data', async () => {
  const objects = memory();
  const state = memory();
  const mirror = cloudflareMirror(nullDb(), 'production');
  assert.ok(mirror.editions.delta);
  const real = new (mirror.constructor)({ editions: objects, state: { ...state }, delta: true });
  const a = edition(0), b = edition(1);
  function withManifest(files, id) {
    files.set('manifest.json', Buffer.from(JSON.stringify({ editionId: id })));
    return files;
  }
  const first = await real.editions.save(withManifest(a, 'ed-a'));
  const second = await real.editions.save(withManifest(b, 'ed-b'), { previous: first.ref });
  const thirdFiles = withManifest(edition(2), 'ed-c');
  const third = await real.editions.save(thirdFiles, { previous: second.ref });

  await real.verifyEdition(third.ref, 'ed-c');
  const idx = await real.editions.index(third.ref);
  const deltaKey = idx.files['data/catalog.json'][0];
  assert.ok(isDelta(objects.map.get(deltaKey)));
  const base = parseDelta(objects.map.get(deltaKey)).header.bases[0];
  const original = objects.map.get(base);

  objects.map.set(base, Buffer.from('corrupt'));
  const fresh = new real.constructor({ editions: objects, state: {}, delta: true });
  await assert.rejects(() => fresh.editions.file(third.ref, 'data/catalog.json'), /checksum|verification/);
  await assert.rejects(() => fresh.verifyEdition(third.ref, 'ed-c'), /checksum|verification/);

  state.compareAndSet = async (key, input, previous) => {
    state.map.set(key, Buffer.from(input));
    return true;
  };
  fresh.state = {
    async get(key) {
      if (!state.map.has(key)) return null;
      return { bytes: state.map.get(key), etag: sha(state.map.get(key)) };
    },
    compareAndSet: state.compareAndSet,
  };
  const control = {
    version: 1,
    pointer: { currentEditionId: 'ed-b', previousEditionId: 'ed-c', history: ['ed-a', 'ed-b', 'ed-c'] },
    editions: { 'ed-a': first.ref, 'ed-b': second.ref, 'ed-c': third.ref },
    checkpoint: null, progress: null, lease: null,
  };
  state.map.set('control.json', Buffer.from(JSON.stringify(control)));
  await assert.rejects(() => fresh.rollback('ed-c'), /checksum|verification/);
  assert.equal((await fresh.read()).value.pointer.currentEditionId, 'ed-b');

  objects.map.delete(base);
  await assert.rejects(() => new PackedStore(objects).restore(third.ref, join(ROOT, String(++seq))), /missing/);
  objects.map.set(base, original);
  const result = await fresh.rollback('ed-c');
  assert.equal(result.rolledBack, true);
  assert.equal((await fresh.read()).value.pointer.currentEditionId, 'ed-c');

  const interrupted = memory();
  const writer = new PackedStore(interrupted, { delta: true });
  const baseSave = await writer.save(edition(0));
  const put = interrupted.put;
  interrupted.put = async (key, bytes) => {
    if (isDelta(bytes)) throw new Error('simulated upload failure');
    return put(key, bytes);
  };
  await assert.rejects(() => writer.save(edition(1), { previous: baseSave.ref }), /simulated upload failure/);
  await verify(interrupted, baseSave.ref, edition(0));
});

function nullDb() { return async () => []; }

test('Cloudflare D1 reads empty, single-chunk and multi-chunk objects and consistent control state', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(readFileSync(new URL('../../deploy/cloudflare/collector.sql', import.meta.url), 'utf8'));
    const query = async (sql, params = []) => db.prepare(sql).all(...params).map(r => ({ ...r }));
    const objects = d1Objects(query, 'production', 'state');
    assert.equal(await objects.get('missing'), null);
    for (const [i, size] of [0, 1, 192 * 1024, 192 * 1024 * 3, 192 * 1024 * 3 + 17].entries()) {
      const data = randomBytes(size);
      await objects.put(`packs/${i}`, data);
      assert.ok((await objects.get(`packs/${i}`)).bytes.equals(data));
    }
    const one = randomBytes(192 * 1024 * 4);
    const two = randomBytes(192 * 1024 * 4 + 1);
    assert.equal(await objects.compareAndSet('control.json', one, null), true);
    const before = await objects.get('control.json');
    let changed = false;
    const racing = d1Objects(async (sql, params) => {
      const rows = await query(sql, params);
      if (!changed) {
        changed = true;
        assert.equal(await objects.compareAndSet('control.json', two, before), true);
      }
      return rows;
    }, 'production', 'state');
    assert.ok((await racing.get('control.json')).bytes.equals(one));
    assert.ok((await objects.get('control.json')).bytes.equals(two));

    await query('DELETE FROM sf_collector_chunks WHERE object_key=?', ['packs/1']);
    await assert.rejects(() => objects.get('packs/1'), /chunk is missing/);
  } finally {
    db.close();
  }
});
