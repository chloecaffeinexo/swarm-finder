// Unit tests for the pure parts of lib/sources.mjs.
//
//   npm test
//
// No network, no fixtures: every case is a value the real sites have produced or could
// produce. The tests lock the behaviours the page depends on: token matching, ranking,
// infohash clustering across differently named listings, neutral magnet composition, and
// the orphan path for rows with no repository id.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matches, tokens, relevance, widestToken, health, assemble,
} from '../lib/sources.mjs';

const H1 = 'aa'.repeat(20);
const H2 = 'bb'.repeat(20);
const H3 = 'cc'.repeat(20);

test('tokens: splits on non-alphanumerics and drops single letters', () => {
  assert.deepEqual(tokens('Qwen 3.8 next'), ['qwen', 'next']);
  assert.deepEqual(tokens('q x next'), ['next']);
  assert.deepEqual(tokens(''), []);
});

test('matches: whole string or every token, order free, case free', () => {
  assert.equal(matches('Qwen/Qwen3.8-Flash-Next', 'qwen next'), true);
  assert.equal(matches('Qwen/Qwen3.8-Flash-Next', 'next flash'), true);
  assert.equal(matches('Qwen/Qwen3.8-Flash-Next', 'qwen llama'), false);
  assert.equal(matches('foo/bar', ''), false);
  assert.equal(matches('', 'qwen'), false);
});

test('widestToken: the longest token is the retry term', () => {
  assert.equal(widestToken('llama 70b gguf'), 'llama');
  assert.equal(widestToken('llama'), 'llama');
});

test('relevance: exact > tail > prefix > substring > anywhere > floor', () => {
  assert.equal(relevance('qwen/qwen', 'qwen/qwen'), 100);
  assert.equal(relevance('qwen/Qwen3.8-Flash', 'qwen3.8-flash'), 90);
  assert.equal(relevance('qwen/Qwen3.8', 'qwen'), 70);
  assert.equal(relevance('qwen/myqwen', 'qwen'), 50);
  assert.equal(relevance('myqwenorg/thing', 'qwen'), 30);
  assert.equal(relevance('unrelated/thing', 'qwen'), 10);
});

test('health: bands and the not-published case', () => {
  assert.equal(health(0).label, 'dead');
  assert.equal(health(2).label, 'endangered');
  assert.equal(health(4).label, 'vulnerable');
  assert.equal(health(9).label, 'healthy');
  assert.equal(health(10).label, 'immortal');
  assert.equal(health(null).label, 'not published');
  assert.equal(health(undefined).label, 'not published');
});

test('assemble: same infohash under different repo ids merges into one card', () => {
  const pf = {
    site: 'pirateface', repo: 'mistralai/NemoChonk-Nano', infohash: H1, seeders: 5, leechers: 1,
    listed: true, license: 'mit', sizeBytes: 100,
    magnet: `magnet:?xt=urn:btih:${H1}&tr=udp%3A%2F%2Ft1%2Fannounce`,
  };
  const of = {
    site: 'openface', repo: 'scene/NemoChonk.Nano.MXFP4', infohash: H1, seeders: null,
    listed: true,
    magnet: `magnet:?xt=urn:btih:${H1}&tr=udp%3A%2F%2Ft2%2Fannounce`,
  };
  const out = assemble('nemochonk', [[pf, of]]);
  assert.equal(out.results.length, 1);
  const g = out.results[0];
  assert.equal(g.repo, 'mistralai/NemoChonk-Nano');            // majority name wins
  assert.ok(g.primaryMagnet.includes('t1') && g.primaryMagnet.includes('t2'), 'both trackers carried');
  assert.equal(g.primaryTrackers.length, 2);
  assert.equal(g.totalKnownSeeders, 5);
  assert.ok(g.sites.every((s) => s.sameSwarm && s.sameSwarm.length === 1), 'rows name the other site');
  assert.equal(g.primarySwarm.seeders, 5);
});

test('assemble: two swarms for one repo stay separate; primary needs a magnet', () => {
  const withMagnet = { site: 'pirateface', repo: 'x/model', infohash: H2, seeders: 1, listed: true, magnet: `magnet:?xt=urn:btih:${H2}` };
  const betterNoMagnet = { site: 'nostrface', repo: 'x/model', infohash: H3, seeders: 50, listed: true };
  const out = assemble('x', [[withMagnet], [betterNoMagnet]]);
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].swarms.length, 2);
  assert.equal(out.results[0].primarySwarm.infohash, H2);
});

test('assemble: rows with no repo id go to indexOnly, not results', () => {
  const orphan = {
    site: 'drforbin', repo: null, title: 'Weird Pack v2', infohash: H3, seeders: null,
    listed: true, magnet: `magnet:?xt=urn:btih:${H3}`,
  };
  const out = assemble('weird', [[orphan]]);
  assert.equal(out.results.length, 0);
  assert.equal(out.indexOnly.length, 1);
  assert.equal(out.indexOnly[0].sites.length, 1);
});

test('assemble: hasSwarm outranks relevance in ordering', () => {
  const swarmed = { site: 'pirateface', repo: 'a/model', infohash: H1, listed: true, magnet: `magnet:?xt=urn:btih:${H1}`, seeders: 1 };
  const filesOnly = { site: 'huggingface', repo: 'b/model', seeders: null, listed: true, downloads: 1e6 };
  const out = assemble('model', [[swarmed], [filesOnly]]);
  assert.equal(out.results[0].repo, 'a/model');
});

test('assemble: generatedAt is ISO and gaps ride along', () => {
  const out = assemble('anything', [[]]);
  assert.ok(!Number.isNaN(Date.parse(out.generatedAt)));
  assert.ok(Array.isArray(out.gaps) && out.gaps.length > 0);
});
