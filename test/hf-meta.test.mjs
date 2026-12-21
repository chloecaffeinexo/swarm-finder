import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveQuant, deriveSize, deriveLicense, enrichRows } from '../lib/hf-meta.mjs';

test('quantisation comes from one filename tag, or the dominant dtype', () => {
  assert.equal(deriveQuant(['model-Q4_K_M.gguf']), 'Q4_K_M');
  assert.equal(deriveQuant(['model-IQ4_XS.gguf', 'README.md']), 'IQ4_XS');
  assert.equal(deriveQuant(['model-Q4_K_M.gguf', 'model-Q8_0.gguf']), null); // two quants, one torrent: not claimable
  // Qwen4 is a name, never a quant: the tag is anchored on a separator.
  assert.equal(deriveQuant(['Qwen4-32B.safetensors'], { BF16: 7000000000 }), 'BF16');
  assert.equal(deriveQuant(['model.safetensors'], { F32: 123, BF16: 7000000000 }), 'BF16');
  assert.equal(deriveQuant(['model.safetensors'], {}), null);
  assert.equal(deriveQuant(['README.md'], null), null);
});

test('size is only taken from a single weight file, never a stub', () => {
  assert.equal(deriveSize([{ rfilename: 'model.safetensors', size: 5000000000 }]), 5000000000);
  assert.equal(deriveSize([{ rfilename: 'model.safetensors', size: 500000 }]), null); // under the model floor
  assert.equal(deriveSize([{ rfilename: 'a.safetensors', size: 1 }, { rfilename: 'b.safetensors', size: 2 }]), null);
  assert.equal(deriveSize([{ rfilename: 'model.safetensors' }]), null); // no size published
});

test('the licence placeholder is not a licence', () => {
  assert.equal(deriveLicense({ license: 'apache-2.0' }), 'apache-2.0');
  assert.equal(deriveLicense({ license: 'other' }), null);
  assert.equal(deriveLicense({ license: '' }), null);
  assert.equal(deriveLicense(null), null);
});

const feeds = (rows) => ({ openface: { rows } });

test('enrichment fills missing fields and marks the row', async () => {
  let fetched = 0;
  const fetcher = async repo => { fetched++; return repo === 'org/model'
    ? { quant: 'BF16', sizeBytes: 4000000000, license: 'mit', revision: 'abc' } : null; };
  const f = feeds([{ site: 'openface', repo: 'org/model', quant: null, sizeBytes: null, license: null },
    { site: 'openface', repo: 'other/model', quant: 'Q4_K_M', sizeBytes: 1, license: 'mit' }]);
  const meta = await enrichRows(f, {}, fetcher);
  assert.equal(fetched, 1);
  const row = f.openface.rows[0];
  assert.equal(row.quant, 'BF16');
  assert.equal(row.sizeBytes, 4000000000);
  assert.equal(row.license, 'mit');
  assert.equal(row.hfMeta, true);
  // A model whose packs already carry everything keeps no bookkeeping row.
  assert.deepEqual(meta.rows.map(r => r.repo), ['org/model']);
  assert.equal(meta.rows[0].site, 'hfmeta');
  assert.equal(meta.failed, false);
});

test('a fresh cache answers without a fetch, a failure is cached and skipped', async () => {
  let fetched = 0;
  const fetcher = async () => { fetched++; throw Error('network'); };
  const f = feeds([{ site: 'openface', repo: 'org/model', quant: null, sizeBytes: null, license: null }]);
  const first = await enrichRows(f, {}, fetcher);
  assert.equal(fetched, 1);
  assert.equal(first.rows[0].failed, true); // a failure is remembered so it is not retried every cycle
  const f2 = feeds([{ site: 'openface', repo: 'org/model', quant: null, sizeBytes: null, license: null }]);
  const second = await enrichRows(f2, first, fetcher);
  assert.equal(fetched, 1); // still inside the failed cache window
  assert.equal(second.checked, 0);
  // A cached success is applied without any fetch.
  const cached = { rows: [{ site: 'hfmeta', repo: 'org/model', quant: 'F32', sizeBytes: 900000000, license: 'mit', at: Date.now(), failed: false }] };
  const f3 = feeds([{ site: 'openface', repo: 'org/model', quant: null, sizeBytes: null, license: null }]);
  await enrichRows(f3, cached, fetcher);
  assert.equal(fetched, 1);
  assert.equal(f3.openface.rows[0].quant, 'F32');
});

test('the batch is capped per cycle and the remainder is reported', async () => {
  const repos = Array.from({ length: 45 }, (_, i) => `org/model${i}`);
  let fetched = 0;
  const fetcher = async () => { fetched++; return { quant: 'BF16', sizeBytes: null, license: null }; };
  const f = feeds(repos.map(repo => ({ site: 'openface', repo, quant: null, sizeBytes: null, license: null })));
  const meta = await enrichRows(f, {}, fetcher);
  assert.equal(fetched, 40);
  assert.equal(meta.partial, true);
  assert.equal(meta.pending, 5);
  assert.equal(meta.rows.length, 40); // bookkeeping exists only for repos actually fetched
});
