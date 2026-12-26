import test from 'node:test';
import assert from 'node:assert/strict';
import { compareFiles, verifyPacks } from '../lib/verify.mjs';

test('compareFiles: exact match', () => {
  const v = compareFiles(['README.md', 'model.safetensors'], ['README.md', 'model.safetensors']);
  assert.equal(v.status, 'match');
  assert.equal(v.packFiles, 2);
  assert.equal(v.hfFiles, 2);
  assert.equal(v.extraCount, 0);
  assert.equal(v.missingCount, 0);
});

test('compareFiles: a quant pack is a subset, which is healthy', () => {
  const v = compareFiles(['README.md', 'UD-Q6_K_XL/x.gguf'],
    ['.gitattributes', 'README.md', 'model-00001.safetensors', 'UD-Q6_K_XL/x.gguf']);
  assert.equal(v.status, 'subset');
  assert.equal(v.extraCount, 0);
  assert.equal(v.missingCount, 2);
  assert.deepEqual(v.missing, ['.gitattributes', 'model-00001.safetensors']);
});

test('compareFiles: files outside the repo are foreign, with samples capped', () => {
  const pack = ['extra1.bin', 'extra2.bin', 'extra3.bin', 'extra4.bin', 'README.md'];
  const v = compareFiles(pack, ['README.md']);
  assert.equal(v.status, 'foreign');
  assert.equal(v.extraCount, 4);
  assert.equal(v.extra.length, 3);
  assert.deepEqual(v.extra, ['extra1.bin', 'extra2.bin', 'extra3.bin']);
});

test('compareFiles stays silent without both sides', () => {
  assert.equal(compareFiles([], ['a']), null);
  assert.equal(compareFiles(null, ['a']), null);
  assert.equal(compareFiles(['a'], []), null);
  assert.equal(compareFiles(['a'], null), null);
});

test('verifyPacks writes summaries onto swept pack rows', async () => {
  const packFiles = new Map([['aa'.repeat(20), ['README.md', 'x.gguf']], ['bb'.repeat(20), ['README.md', 'y.gguf']]]);
  const served = { repo: 'org/a', infohash: 'aa'.repeat(20) };
  const quant = { repo: 'org/a', infohash: 'bb'.repeat(20) };
  const feeds = { pirateface: { rows: [served, quant] } };
  const result = await verifyPacks(feeds, packFiles, async () => ['.gitattributes', 'README.md', 'x.gguf', 'y.gguf']);
  assert.equal(result.verified, 1);
  assert.equal(result.pending, 0);
  assert.equal(served.verification.status, 'subset');
  assert.equal(quant.verification.status, 'subset');
});

test('verifyPacks leaves verified rows alone and survives fetch failures', async () => {
  const packFiles = new Map([['cc'.repeat(20), ['x.gguf']]]);
  const done = { repo: 'org/a', infohash: 'cc'.repeat(20), verification: { status: 'match' } };
  const fresh = { repo: 'org/b', infohash: 'dd'.repeat(20) };
  const feeds = { pirateface: { rows: [done, fresh] } };
  const result = await verifyPacks(feeds, packFiles, async (repo) => {
    if (repo === 'org/b') throw Error('network');
    return ['x.gguf'];
  });
  // org/a already carries a verification; org/b has none in packFiles, so the
  // failing fetcher is never called and nothing changes.
  assert.equal(result.verified, 0);
  assert.equal(done.verification.status, 'match');
  assert.equal(fresh.verification, undefined);
});

test('verifyPacks fetches once per repo and bounds the batch', async () => {
  const rows = [];
  const packFiles = new Map();
  for (let i = 0; i < 20; i++) {
    const h = String(i).padStart(2, '0').repeat(20);
    rows.push({ repo: `org/r${i % 20}`, infohash: h });
    packFiles.set(h, ['x.gguf']);
  }
  const feeds = { pirateface: { rows } };
  const seen = [];
  const result = await verifyPacks(feeds, packFiles, async (repo) => { seen.push(repo); return ['x.gguf']; });
  assert.equal(seen.length, 16);
  assert.equal(new Set(seen).size, 16);
  assert.equal(result.verified, 16);
  assert.equal(result.pending, 4);
});

import { readFileSync } from 'node:fs';
import { listing } from '../lib/catalog.mjs';

test('F3 regression fixture: matching mirrors merge trackers, divergent revisions stay distinct, unknown licences stay null, and subsets stay healthy', () => {
  const now = Date.now();
  const sharedHash = 'a'.repeat(40);
  const divergentHash = 'b'.repeat(40);
  const rows = [
    {
      site: 'openface', repo: 'org/Model-8B', infohash: sharedHash,
      magnet: 'magnet:?xt=urn:btih:' + sharedHash + '&tr=udp%3A%2F%2Ftracker.one%3A6969%2Fannounce',
      revision: 'rev111111111', spec: 'v1.1', license: null, seeders: 5, leechers: 1, fetchedAt: now, observedAt: now,
    },
    {
      site: 'nostrface', repo: 'org/Model-8B', infohash: sharedHash,
      magnet: 'magnet:?xt=urn:btih:' + sharedHash + '&tr=udp%3A%2F%2Ftracker.two%3A6969%2Fannounce',
      revision: 'rev111111111', spec: 'v1.1', license: null, seeders: 3, leechers: 0, fetchedAt: now, observedAt: now,
    },
    {
      site: 'pirateface', repo: 'org/Model-8B', infohash: divergentHash, listed: true,
      magnet: 'magnet:?xt=urn:btih:' + divergentHash + '&tr=udp%3A%2F%2Ftracker.three%3A6969%2Fannounce',
      revision: 'rev222222222', spec: 'v1.0', license: null, seeders: 2, leechers: 0, fetchedAt: now, observedAt: now,
    },
  ];
  const [item] = listing(rows, { view: 'browse' }, now).items;
  assert.equal(item.packs.length, 2);
  const sharedPack = item.packs.find(p => p.hash === sharedHash);
  const divPack = item.packs.find(p => p.hash === divergentHash);
  assert.ok(sharedPack && divPack);
  assert.equal(sharedPack.license, null);
  assert.equal(divPack.license, null);
  assert.ok(sharedPack.magnet.includes('tracker.one'));
  assert.ok(sharedPack.magnet.includes('tracker.two'));
  assert.ok(!sharedPack.magnet.includes('tracker.three'));
  assert.ok(!divPack.magnet.includes('tracker.one'));

  const sub = compareFiles(['Q4_K_M/model.gguf'], ['README.md', 'Q4_K_M/model.gguf', 'Q8_0/model.gguf']);
  assert.equal(sub.status, 'subset');
  const docs = readFileSync(new URL('../public/docs.html', import.meta.url), 'utf8');
  assert.ok(docs.includes('id="packing"'));
  assert.match(docs, /never proves file contents, weights or safety/i);
  assert.match(docs, /does not issue blanket packing compliance badges/i);
  assert.match(docs, /no blanket legal claims/i);
  assert.ok(docs.includes('/api/catalog?view=popular'));
});
