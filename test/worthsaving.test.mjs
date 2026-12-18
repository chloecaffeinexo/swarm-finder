import test from 'node:test';
import assert from 'node:assert/strict';
import { parseShortlist, parseRanking } from '../lib/worthsaving.mjs';

test('the shortlist is read from their page bundle, minus their excluded set', () => {
  const bundle = 'import{a as _}from"./index-1.js";const y=["Qwen/Qwen3.8-27B","deepseek-ai/DeepSeek-V4.1-Flash-1017","thinkingmachines/Inkling-2-Mini"];const T=new Set(["pirateface/anonymizer-cpu-v0.1"]);async function X(a){return a}';
  assert.deepEqual(parseShortlist(bundle),
    ['Qwen/Qwen3.8-27B', 'deepseek-ai/DeepSeek-V4.1-Flash-1017', 'thinkingmachines/Inkling-2-Mini']);
  // No picks, no guess: the parse fails closed and keeps the previous mirror.
  assert.equal(parseShortlist('const y=[1,2];async function X(){}'), null);
  assert.equal(parseShortlist(''), null);
});

test('the Artificial Analysis ranking parses the way their page does', () => {
  const html = 'Intelligence Index v5.0.2</h1><script>self.__next_f.push([1,\\"initialModels\\":[{\\"name\\":\\"Kimi K3.1 Pro\\",\\"intelligenceIndex\\":46.5,\\"modelWeightsSourceUrl\\":\\"https://huggingface.co/moonshotai/Kimi-K3.1-Pro\\"},{\\"name\\":\\"No Score\\",\\"slug\\":\\"x\\"}]])</script>';
  const ranking = parseRanking(html);
  assert.equal(ranking.version, '5.0.2');
  assert.deepEqual(ranking.models, [{ name: 'Kimi K3.1 Pro', score: 46.5, repo: 'moonshotai/Kimi-K3.1-Pro' }]);
  assert.equal(parseRanking('no table here'), null);
  // A repo without a Hugging Face weights URL still ranks, without a repo.
  const loose = parseRanking('v9.9\\"initialModels\\":[{\\"name\\":\\"N\\",\\"intelligenceIndex\\":1}]');
  assert.deepEqual(loose.models, [{ name: 'N', score: 1, repo: null }]);
});
