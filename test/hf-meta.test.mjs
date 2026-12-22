import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveQuant, deriveSize, deriveLicense, enrichRows, dtypeFromTorch, deriveRevMeta, reviseRows, BATCH } from '../lib/hf-meta.mjs';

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
  const repos = Array.from({ length: BATCH + 5 }, (_, i) => `org/model${i}`);
  let fetched = 0;
  const fetcher = async () => { fetched++; return { quant: 'BF16', sizeBytes: null, license: null }; };
  const f = feeds(repos.map(repo => ({ site: 'openface', repo, quant: null, sizeBytes: null, license: null })));
  const meta = await enrichRows(f, {}, fetcher);
  assert.equal(fetched, BATCH);
  assert.equal(meta.partial, true);
  assert.equal(meta.pending, 5);
  assert.equal(meta.rows.length, BATCH); // bookkeeping exists only for repos actually fetched
});

test('the best-seeded models lead the queue, not the alphabet', async () => {
  const order = [];
  const fetcher = async repo => { order.push(repo); return { quant: 'BF16', sizeBytes: null, license: null }; };
  // Alphabetical feed order puts the flagship last; its seeders must lift it
  // into the batch ahead of everything with a smaller swarm.
  const f = feeds([
    { site: 'openface', repo: 'aaa/small', quant: null, sizeBytes: null, license: null, seeders: 3 },
    { site: 'openface', repo: 'bbb/mid', quant: null, sizeBytes: null, license: null, seeders: 12 },
    { site: 'openface', repo: 'Qwen/Qwen4-35B-A3B', quant: null, sizeBytes: null, license: null, seeders: 165 },
    { site: 'openface', repo: 'ccc/none', quant: null, sizeBytes: null, license: null }
  ]);
  await enrichRows(f, {}, fetcher, 2);
  assert.deepEqual(order, ['Qwen/Qwen4-35B-A3B', 'bbb/mid']);
});

test('config.json torch_dtype maps onto the quant vocabulary, unknowns stay unknown', () => {
  assert.equal(dtypeFromTorch('bfloat16'), 'BF16');
  assert.equal(dtypeFromTorch('float16'), 'F16');
  assert.equal(dtypeFromTorch('float32'), 'F32');
  assert.equal(dtypeFromTorch('float'), 'F32');
  assert.equal(dtypeFromTorch('float8_e4m3fn'), 'FP8');
  assert.equal(dtypeFromTorch('auto'), null);
  assert.equal(dtypeFromTorch(null), null);
  assert.equal(dtypeFromTorch(''), null);
});
test('the revision tree yields a quant, size-matchable weights, or bundle facts', () => {
  // One quant in the tree: every pack cut from this revision is that quant.
  const single = deriveRevMeta({ siblings: [
    { rfilename: 'UD-Q6_K_XL/model-Q6_K_XL.gguf', size: 4000 },
    { rfilename: 'README.md', size: 10 } ] });
  assert.equal(single.quant, 'Q6_K_XL');
  assert.deepEqual(single.weights, []);
  assert.equal(single.bundle, null);
  // Several quants: no quant claim, but the weight files carry their tags and
  // the whole-repo shape is recorded for the bundle test.
  const multi = deriveRevMeta({ siblings: [
    { rfilename: 'model-Q4_K_M.gguf', size: 4000 },
    { rfilename: 'model-Q8_0.gguf', size: 8000 },
    { rfilename: 'README.md', size: 10 } ] });
  assert.equal(multi.quant, null);
  assert.deepEqual(multi.weights, [{ quant: 'Q4_K_M', sizeBytes: 4000 }, { quant: 'Q8_0', sizeBytes: 8000 }]);
  assert.deepEqual(multi.bundle, { files: 3, bytes: 12010, quants: 2 });
  // No filename tags: the dominant dtype at this revision is the quant.
  const dtype = deriveRevMeta({ siblings: [{ rfilename: 'model.safetensors', size: 100 }],
    safetensors: { parameters: { BF16: 7000000000 } } });
  assert.equal(dtype.quant, 'BF16');
});

test('the revision pass labels packs the model pass cannot', async () => {
  const tree = {
    siblings: [
      { rfilename: 'model-Q4_K_M.gguf', size: 4000 },
      { rfilename: 'model-Q8_0.gguf', size: 8000 },
      { rfilename: 'README.md', size: 10 } ] };
  // sha1 resolves to a multi-quant tree; sha2 fails, like an absent revision.
  const fetcher = async (repo, rev) => rev === 'sha1' ? deriveRevMeta(tree) : null;
  const row = (over = {}) => ({ site: 'openface', repo: 'org/model', revision: 'sha1',
    quant: null, sizeBytes: null, license: null, seeders: 5, ...over });
  const f = { openface: { rows: [
    row({ sizeBytes: 8000, fileCount: 1 }),   // a single quant file, matched by size
    row({ sizeBytes: 12010, fileCount: 3 }),   // the whole repository
    row({ quant: 'BF16' })                     // already labelled: untouched
  ] } };
  // A model entry rides the same feed and must survive the revision pass.
  const previous = { rows: [{ site: 'hfmeta', repo: 'org/model', quant: null,
    sizeBytes: null, license: null, revision: null, at: Date.now(), failed: true }] };
  const rev = await reviseRows(f, previous, fetcher, 5);
  const [sized, bundled, labelled] = f.openface.rows;
  assert.equal(sized.quant, 'Q8_0');
  assert.equal(sized.hfMeta, true);
  assert.equal(bundled.quant, null);
  assert.equal(bundled.quantBundle, 2);
  assert.equal(bundled.hfMeta, true);
  assert.equal(labelled.quant, 'BF16');
  assert.equal(labelled.hfMeta, undefined);
  assert.deepEqual(rev.rows.map(r => r.repo).sort(), ['org/model', 'org/model@sha1']);
  // A fresh revision cache answers without fetching again.
  let refetched = 0;
  await reviseRows(f, rev, async () => { refetched++; return deriveRevMeta(tree); }, 5);
  assert.equal(refetched, 0);
});

test('the revision queue leads with the best-seeded pair', async () => {
  const order = [];
  const fetcher = async (repo) => { order.push(repo); return deriveRevMeta({ siblings: [{ rfilename: 'm.safetensors', size: 1 }] }); };
  const f = { openface: { rows: [
    { site: 'openface', repo: 'aaa/small', revision: 'r1', quant: null, seeders: 2 },
    { site: 'openface', repo: 'zzz/big', revision: 'r2', quant: null, seeders: 90 } ] } };
  await reviseRows(f, {}, fetcher, 1);
  assert.deepEqual(order, ['zzz/big']);
});

test('a failed re-fetch keeps the last good facts, and dead repos back off', async () => {
  let ok = true;
  const fetcher = async () => { if (!ok) throw Error('gone'); return { quant: 'BF16', sizeBytes: 4000000000, license: 'mit' }; };
  const rows = () => feeds([{ site: 'openface', repo: 'org/model', quant: null, sizeBytes: null, license: null }]);
  const first = await enrichRows(rows(), {}, fetcher);
  assert.equal(first.rows[0].quant, 'BF16');
  // A week passes, the repository is deleted from Hugging Face.
  ok = false;
  const aged = r => ({ rows: r.rows.map(e => ({ ...e, at: e.at - 8 * 86400000 })) });
  const second = await enrichRows(rows(), aged(first), fetcher);
  assert.equal(second.rows[0].failed, true);
  assert.equal(second.rows[0].quant, 'BF16');   // the facts survive the failure
  assert.equal(second.rows[0].fails, 1);
  assert.equal(second.checked, 1);
  assert.equal(second.items === undefined, true);
  // The next cycle re-checks (daily window) and fills the rows from the retained facts.
  const f3 = rows();
  const third = await enrichRows(f3, { rows: second.rows.map(e => ({ ...e, at: e.at - 2 * 86400000 })) }, fetcher);
  assert.equal(third.checked, 1);              // still inside the daily-retry regime
  assert.equal(f3.openface.rows[0].quant, 'BF16');
  // After seven failures the retry backs off to weekly: two days stale is fresh.
  const dead = { rows: third.rows.map(e => ({ ...e, fails: 7, at: e.at - 2 * 86400000 })) };
  const f4 = rows();
  const fourth = await enrichRows(f4, dead, fetcher);
  assert.equal(fourth.checked, 0);
  assert.equal(f4.openface.rows[0].quant, 'BF16'); // and the labels still apply
});

test('a revision whose tree is gone keeps its bundle facts', async () => {
  const tree = { siblings: [
    { rfilename: 'model-Q4_K_M.gguf', size: 4000 },
    { rfilename: 'model-Q8_0.gguf', size: 8000 },
    { rfilename: 'README.md', size: 10 } ] };
  let ok = true;
  const fetcher = async () => ok ? deriveRevMeta(tree) : null;
  const pack = { site: 'openface', repo: 'org/model', revision: 'sha1', quant: null, sizeBytes: 12010, fileCount: 3, seeders: 1 };
  const f = { openface: { rows: [{ ...pack }] } };
  const first = await reviseRows(f, {}, fetcher, 5);
  assert.equal(f.openface.rows[0].quantBundle, 2);
  // The revision is deleted; the tree facts must survive the failure.
  ok = false;
  const aged = { rows: first.rows.map(e => ({ ...e, at: e.at - 8 * 86400000 })) };
  const f2 = { openface: { rows: [{ ...pack }] } };
  const second = await reviseRows(f2, aged, fetcher, 5);
  assert.equal(second.rows.filter(r => r.repo.includes('@'))[0].failed, true);
  assert.equal(f2.openface.rows[0].quantBundle, 2);
  assert.equal(f2.openface.rows[0].quant, null);
});
