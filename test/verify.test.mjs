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
