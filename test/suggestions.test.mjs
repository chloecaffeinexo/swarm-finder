import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {suggestions} from '../lib/suggestions.mjs';

test('suggestions rank exact names first and deduplicate source rows',()=>{
  const rows=[{repo:'owner/Qwen3'}, {repo:'OWNER/qwen3'}, {repo:'owner/Qwen4'}, {repo:'other/CompletelyDifferent'}];
  assert.deepEqual(suggestions(rows,'Qwen3'),['owner/Qwen3','owner/Qwen4']);
  assert.deepEqual(suggestions(rows,'Qwen33'),['owner/Qwen3','owner/Qwen4']);
});
test('hashes and unreasonably short or long input never get suggestions',()=>{
  const rows=[{repo:'owner/Qwen3'}];
  for (const q of ['qw','a'.repeat(40),'a'.repeat(64),'a'.repeat(81)]) assert.deepEqual(suggestions(rows,q),[]);
});

test('titles suggest alongside repository ids',()=>{
  const rows=[{repo:'owner/x',title:'Qwen 3 32B'},{repo:'owner/Qwen4'}];
  assert.ok(suggestions(rows,'Qwem 3 32').includes('Qwen 3 32B'));
});
test('separator-free queries still find underscored names, and quant tags match',async ()=>{
  const {matches}=await import('../lib/sources.mjs');
  assert.equal(matches('org/model-Q4_K_M','q4km'),true);
  assert.equal(matches('mistralai/Mistral_7B','mistral7b'),true);
  assert.equal(matches('org/model-Q4_K_S','q4km'),false);
});
