import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, parseWatchlist, fmtDht, fmtBudgets, fmtHistory } from '../tools/cli.mjs';

test('parseArgs separates flags from a free-text query', () => {
  assert.deepEqual(parseArgs(['search', 'qwen', '3']).query, 'qwen 3');
  const view = parseArgs(['magnets', '--view', 'at-risk', '--limit', '50']);
  assert.equal(view.command, 'magnets');
  assert.equal(view.flags.view, 'at-risk');
  assert.equal(view.flags.limit, '50');
  assert.equal(view.query, '');
  // The inline form works too, and a bare flag is boolean rather than eating
  // the next word.
  assert.equal(parseArgs(['history', 'org/a', '--days=30']).flags.days, '30');
  assert.equal(parseArgs(['watchlist', '--all']).flags.all, true);
});

test('parseWatchlist reads the browser array, an export, a response and plain lines', () => {
  // What localStorage 'sf-watch' actually holds.
  assert.deepEqual(parseWatchlist('["org/a","org/b","org/a"]'), ['org/a', 'org/b']);
  // An export's rows and a catalogue response both carry the id under a key.
  assert.deepEqual(parseWatchlist('{"rows":[{"model":"org/c"}]}'), ['org/c']);
  assert.deepEqual(parseWatchlist('{"items":[{"repo":"org/d"}]}'), ['org/d']);
  // A plain list survives comments, blank lines and stray non-model text.
  assert.deepEqual(parseWatchlist('# mine\norg/e\n\nnot-a-model\nmagnet:?xt=urn:btih:x'),
    ['org/e']);
  assert.deepEqual(parseWatchlist(''), []);
});

test('fmtDht names a stopped estimator rather than leaving it silent', () => {
  assert.match(fmtDht(null), /nothing published yet/);
  const live = fmtDht({ published: true, hashes: 100, ageHours: 3, coverage: 0.42, stale: false, expired: false });
  assert.match(live, /100 hashes/);
  assert.match(live, /42% of listed swarms/);
  assert.match(live, /live/);
  const stopped = fmtDht({ published: true, hashes: 100, ageHours: 90, coverage: 0, stale: true, expired: true });
  assert.match(stopped, /STOPPED/);
  assert.match(stopped, /0% of listed swarms/);
});

test('fmtBudgets reports each enrichment queue, and nothing when absent', () => {
  assert.equal(fmtBudgets(null), '');
  const text = fmtBudgets({
    enrichment: { checked: 200, pending: 3400 },
    pirateface: { checked: 12, partial: true },
  });
  assert.match(text, /Enrichment queue: 200 checked this cycle, 3400 still queued/);
  // A partial sweep is the normal state of a budgeted pass, not a fault.
  assert.match(text, /Pirate Face sweep: 12 repositories checked this cycle, partial by design/);
});

test('fmtHistory names the window it was asked for and the at-risk streak', () => {
  const text = fmtHistory({ days: ['2026-12-20', '2026-12-21', '2026-12-22'],
    seeders: [5, 2, 1], direction: 'falling', delta: -4, window: 30, streak: 2 });
  assert.match(text, /over 30 days/);
  assert.match(text, /At risk for 2 consecutive days/);
  // One day is singular, and no streak prints no line.
  assert.match(fmtHistory({ days: ['2026-12-22'], seeders: [0], direction: 'unknown', delta: null, streak: 1 }),
    /At risk for 1 consecutive day \(/);
  assert.doesNotMatch(fmtHistory({ days: ['2026-12-22'], seeders: [9], direction: 'unknown', delta: null, streak: 0 }),
    /At risk for/);
});
