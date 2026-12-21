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
