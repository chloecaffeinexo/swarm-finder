import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveFamily, familyRows, familyRow, FAMILY_BATCH, groupOf } from '../lib/family.mjs';

const row = (repoId, relation, over = {}) => ({ repoId, relation, depth: 1, seeded: false, seeders: 0, ...over });

test('lineage rows group the way Pirate Face groups them', () => {
  // Their rule, applied here too: an uncensored-style name is Modified whatever
  // its relation says; quantized is Quants; everything else is a Finetune.
  assert.equal(groupOf(row('unsloth/Qwen4-35B-A3B-GGUF', 'quantized')), 'quants');
  assert.equal(groupOf(row('huihui-ai/Huihui-Qwen4-35B-A3B-abliterated', 'quantized')), 'modified');
  assert.equal(groupOf(row('someorg/Some-Model-heretic-v2', 'finetune')), 'modified');
  assert.equal(groupOf(row('a/b-finetune', 'finetune')), 'derived');
  assert.equal(groupOf(row('a/b-merge', 'merge')), 'derived');
  assert.equal(groupOf(row('a/b-adapter', 'adapter')), 'derived');
});

test('the family shape keeps totals, seeded counts and the seeded head', () => {
  const rows = [
    row('Qwen/Qwen4-35B-A3B', null, { depth: 0, seeders: 267, seeded: true }), // the root: never counted
    row('unsloth/Qwen4-35B-A3B-GGUF', 'quantized', { seeded: true, seeders: 256 }),
    row('a/small-quant', 'quantized', { seeders: 3 }),
    row('a/dead-quant', 'quantized', { seeded: true, seeders: 0 }),
    row('a/finetune', 'finetune', { seeded: true, seeders: 12 }),
    row('a/abliterated', 'finetune', { seeders: 5 }),
  ];
  const f = deriveFamily(rows);
  assert.equal(f.quants.total, 3);
  assert.equal(f.quants.seeded, 2);
  assert.deepEqual(f.quants.top.map(t => t.repo), ['unsloth/Qwen4-35B-A3B-GGUF', 'a/small-quant', 'a/dead-quant']);
  assert.deepEqual(f.quants.top[0], { repo: 'unsloth/Qwen4-35B-A3B-GGUF', seeders: 256 });
  assert.equal(f.derived.total, 1);
  assert.equal(f.derived.top[0].seeders, 12);
  assert.equal(f.modified.total, 1);
  assert.equal(f.modified.seeded, 0);
});

test('the family pass is budgeted, seeded-first, persistent and self-pruning', async () => {
  const lineage = { quants: { total: 14, seeded: 9, top: [{ repo: 'a/q', seeders: 200 }] },
    derived: { total: 0, seeded: 0, top: [] }, modified: { total: 0, seeded: 0, top: [] } };
  let ok = true;
  let fetched = [];
  const fetcher = async repo => { fetched.push(repo); if (!ok) return null; return structuredClone(lineage); };
  const f = { openface: { rows: [
    { site: 'openface', repo: 'org/model', seeders: 40 },
    { site: 'openface', repo: 'org/quiet', seeders: 1 },
    { site: 'openface', repo: 'org/gone', seeders: 2 } ] } };
  const first = await familyRows(f, {}, fetcher, 2);
  assert.equal(first.checked, 2);
  assert.deepEqual(fetched, ['org/model', 'org/gone']); // best-seeded first
  assert.equal(first.pending, 1);
  assert.deepEqual(first.rows.map(r => r.repo).sort(), ['org/gone', 'org/model']);
  assert.equal(first.rows[0].site, 'family');
  assert.deepEqual(first.rows.find(r => r.repo === 'org/model').quants.top, lineage.quants.top);
  // A fresh cache answers without fetching; a model that left the catalogue is pruned.
  const f2 = { openface: { rows: [{ site: 'openface', repo: 'org/model', seeders: 40 }] } };
  fetched = [];
  const second = await familyRows(f2, first, fetcher, 2);
  assert.equal(second.checked, 0);
  assert.deepEqual(second.rows.map(r => r.repo), ['org/model']);
  // A failed re-fetch keeps the last good family.
  ok = false;
  const aged = { rows: first.rows.map(r => ({ ...r, at: r.at - 8 * 86400000 })) };
  const third = await familyRows(f2, aged, fetcher, 2);
  const kept = third.rows.find(r => r.repo === 'org/model');
  assert.equal(kept.failed, true);
  assert.equal(kept.fails, 1);
  assert.deepEqual(kept.quants.top, lineage.quants.top);
  assert.equal(kept.repo, familyRow(kept).repo);
});

import {rankFamily} from '../lib/family.mjs';

test('a child outside the saved head can lead and the remainder can be paged',()=>{
  const family=deriveFamily(Array.from({length:13},(_,i)=>row('child/'+i,'quantized',{seeders:100-i})));
  assert.equal(family.quants.top.some(child=>child.repo==='child/12'),false);
  const totals=new Map([['child/12',{reportedSeeds:200}],['child/1',{reportedSeeds:0}]]);
  const head=rankFamily(family.quants,totals);
  assert.equal(head.entries[0].repo,'child/12');
  assert.equal(head.entries[1].repo,'child/1');
  assert.equal(head.more,true);
  assert.equal(rankFamily(family.quants,totals,3).entries.length,3);
  const {members,...legacy}=family.quants;
  assert.equal(rankFamily(legacy,totals).sampled,true);
});
