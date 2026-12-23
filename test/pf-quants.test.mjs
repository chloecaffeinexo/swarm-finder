import test from 'node:test';
import assert from 'node:assert/strict';
import { pfPackRows, pfQuantIds, pfQuantLabel, pfQuantRow } from '../lib/sources.mjs';
import { planQuantWork } from '../lib/import.mjs';

// The measured shape of a multi-quant repo (22 December 2026,
// unsloth/Qwen4-35B-A3B-GGUF): a served pack plus 13 more quants, each entry
// carrying its own revision and file manifest.
const repoResponse = {
  quant: '4a7417253a0de22a7e01b1e48b022315',
  servedSpec: 'v1.0',
  revision: '3260a77d6f04ad2a5b227b1915b6a1d148140fad',
  infohash: '1b5b00e56814fdcbf01ef0823cf410dac6725d8b',
  quants: [
    { quant: '4a7417253a0de22a7e01b1e48b022315',
      revision: '3260a77d6f04ad2a5b227b1915b6a1d148140fad',
      files: [{ path: 'README.md' }, { path: 'Qwen4-35B-A3B-Q4_K_M-00001-of-00002.gguf' }] },
    { quant: '45002cba370fd1514725e643ddd9a7c7',
      revision: '3260a77d6f04ad2a5b227b1915b6a1d148140fad',
      files: [{ path: 'README.md' }, { path: 'UD-Q6_K_XL/Qwen4-35B-A3B-UD-Q6_K_XL-00001-of-00002.gguf' }] },
    { quant: 'ba16dfcd668ede67611ce49c1a4b', revision: 'd41d8cd98f00b204e9800998ecf8427e',
      files: [{ path: 'model-00001-of-00003.safetensors' }] },
  ],
};

test('pfQuantIds lists every pack except the served one', () => {
  const ids = pfQuantIds(repoResponse);
  assert.equal(ids.length, 2);
  assert.deepEqual(ids.map(q => q.quant), ['45002cba370fd1514725e643ddd9a7c7', 'ba16dfcd668ede67611ce49c1a4b']);
  assert.equal(ids[0].revision, '3260a77d6f04ad2a5b227b1915b6a1d148140fad');
  assert.equal(ids[0].label, 'UD-Q6_K_XL');
});

test('pfQuantIds returns null for single-quant and qualsess repos', () => {
  assert.equal(pfQuantIds({ quant: 'a', quants: [{ quant: 'a' }] }), null);
  assert.equal(pfQuantIds({ quant: 'a' }), null);
  assert.equal(pfQuantIds({}), null);
});

test('pfQuantLabel derives the label from directory then file name, never invents one', () => {
  assert.equal(pfQuantLabel([{ path: 'UD-Q6_K_XL/repo-UD-Q6_K_XL.gguf' }]), 'UD-Q6_K_XL');
  assert.equal(pfQuantLabel([{ path: 'Qwen4-35B-A3B-Q4_K_M-00001-of-00002.gguf' }]), 'Q4_K_M');
  assert.equal(pfQuantLabel([{ path: 'bf16/model-00001-of-00002.safetensors' }]), 'BF16');
  assert.equal(pfQuantLabel([{ path: 'model-00001-of-00003.safetensors' }]), null);
  assert.equal(pfQuantLabel([]), null);
  assert.equal(pfQuantLabel(null), null);
  // A repo name must never read as a quant: Qwen4 is not Q4.
  assert.equal(pfQuantLabel([{ path: 'Qwen4-35B-A3B/model.safetensors' }]), null);
});

test('pfQuantRow shapes a resolved quant pack', () => {
  const row = pfQuantRow('unsloth/Qwen4-35B-A3B-GGUF', '45002cba370fd1514725e643ddd9a7c7', 'UD-Q6_K_XL', {
    infohash: '32d1be60436cdde121cebb18c9b39198217a111d',
    magnet: 'magnet:?xt=urn:btih:32d1be60436cdde121cebb18c9b39198217a111d',
    servedSpec: 'v1.0', seeders: 0, leechers: 1, revision: '3260a77d6f04ad2a5b227b1915b6a1d148140fad',
    files: [{ path: 'README.md' }, { path: 'UD-Q6_K_XL/x.gguf' }],
  });
  assert.equal(row.site, 'pirateface');
  assert.equal(row.repo, 'unsloth/Qwen4-35B-A3B-GGUF');
  assert.equal(row.quant, 'UD-Q6_K_XL');
  assert.equal(row.quantId, '45002cba370fd1514725e643ddd9a7c7');
  assert.equal(row.infohash, '32d1be60436cdde121cebb18c9b39198217a111d');
  assert.equal(row.seeders, 0);
  assert.equal(row.leechers, 1);
  assert.equal(row.spec, 'v1.0');
  assert.equal(row.fileCount, 2);
  assert.equal(row.listed, true);
  assert.equal(row.gated, false);
  // A quant record without an infohash is not a swarm: it lists as unlisted,
  // never as a zero-seeder pack with a magnet that cannot resolve.
  const empty = pfQuantRow('org/a', 'q1', null, {});
  assert.equal(empty.listed, false);
  assert.equal(empty.magnet, null);
  assert.equal(empty.seeders, null);
  assert.equal(empty.quant, null);
});

test('planQuantWork spends the per-cycle budget on listed repos only', () => {
  const values = [
    { rows: [{ repo: 'org/a', listed: true }], quantIds: [{ quant: 'q1' }, { quant: 'q2' }, { quant: 'q3' }] },
    { rows: [{ repo: 'org/b', listed: false }], quantIds: [{ quant: 'q9' }] },
    { rows: [{ repo: 'org/c', listed: true }] },
    null,
  ];
  const plan = planQuantWork(values, 2);
  assert.deepEqual(plan, [
    { repo: 'org/a', quantId: 'q1', label: undefined },
    { repo: 'org/a', quantId: 'q2', label: undefined },
  ]);
  assert.equal(planQuantWork(values).length, 3);
  assert.deepEqual(planQuantWork([]), []);
  assert.deepEqual(planQuantWork(null), []);
  // A repo whose lookup failed or is unlisted contributes nothing even when the
  // quant list survived on its value.
  assert.equal(planQuantWork([{ rows: null, quantIds: [{ quant: 'q1' }] }]).length, 0);
});

// The measured shape of the packs[] array, live since 22 December 2026 (issue #467,
// closed as fixed): the served pack's own entry plus one entry per other live pack,
// each with spec, infohash, magnet, torrent, seeders and revision.
const packsResponse = {
  infohash: '3cde64a976b4935500d86ba090b14cd47ffebfa7',
  servedSpec: 'v1.0',
  revision: 'c1899de289a04d12100db370d81485cdf75e47ca',
  license: 'apache-2.0',
  files: [{ path: 'model.safetensors' }],
  packs: [
    { spec: 'v1.0', infohash: '3cde64a976b4935500d86ba090b14cd47ffebfa7',
      magnet: 'magnet:?xt=urn:btih:3cde64a976b4935500d86ba090b14cd47ffebfa7', seeders: 13,
      revision: 'c1899de289a04d12100db370d81485cdf75e47ca' },
    { spec: 'v1.1', infohash: 'f14bb230e35572a3d62ade8ae28074853acfe969',
      magnet: 'magnet:?xt=urn:btih:f14bb230e35572a3d62ade8ae28074853acfe969&tr=udp%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce',
      seeders: 1, revision: 'c1899de289a04d12100db370d81485cdf75e47ca' },
  ],
};

test('pfPackRows lists every packs[] entry except the served one, with Pirate Face magnets', () => {
  const rows = pfPackRows('Qwen/Qwen3-0.6B', packsResponse);
  assert.equal(rows.length, 1);
  const [v11] = rows;
  assert.equal(v11.site, 'pirateface');
  assert.equal(v11.repo, 'Qwen/Qwen3-0.6B');
  assert.equal(v11.spec, 'v1.1');
  assert.equal(v11.infohash, 'f14bb230e35572a3d62ade8ae28074853acfe969');
  assert.equal(v11.magnet, 'magnet:?xt=urn:btih:f14bb230e35572a3d62ade8ae28074853acfe969&tr=udp%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce');
  assert.equal(v11.seeders, 1);
  assert.equal(v11.revision, 'c1899de289a04d12100db370d81485cdf75e47ca');
  assert.equal(v11.license, 'apache-2.0');
  assert.equal(v11.fileCount, 1);
  assert.equal(v11.listed, true);
  assert.equal(v11.gated, false);
  assert.equal(v11.seedersSource, 'pirateface packs');
});

test('pfPackRows invents nothing: absent or malformed packs, missing seeders, missing magnet', () => {
  assert.deepEqual(pfPackRows('org/a', {}), []);
  assert.deepEqual(pfPackRows('org/a', null), []);
  assert.deepEqual(pfPackRows('org/a', { packs: [] }), []);
  // An entry without a 40-hex infohash is not a swarm and is skipped whole.
  assert.deepEqual(pfPackRows('org/a', { packs: [{ infohash: 'not-a-hash', spec: 'v1.1' }] }), []);
  // An entry without a magnet falls back to its own published infohash, no tracker invented.
  const [bare] = pfPackRows('org/a', {
    infohash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    servedSpec: 'v1.0',
    packs: [{ spec: 'v1.1', infohash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }],
  });
  assert.equal(bare.magnet, 'magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb&dn=org%2Fa');
  assert.equal(bare.seeders, null);
  assert.equal(bare.revision, null);
  assert.equal(bare.spec, 'v1.1');
});

test('pfPackRows is symmetric: a v1.1-served repo lists its v1.0 sibling', () => {
  const rows = pfPackRows('org/a', {
    infohash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    servedSpec: 'v1.1',
    packs: [
      { spec: 'v1.1', infohash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', seeders: 2 },
      { spec: 'v1.0', infohash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', seeders: 7 },
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].spec, 'v1.0');
  assert.equal(rows[0].seeders, 7);
  assert.match(rows[0].note, /served v1\.1 pack/);
});
