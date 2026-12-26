import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, parseWatchlist, parseWatchlistFile, renderWatchlist, fmtDht, fmtBudgets, fmtHistory, fmtWorthSaving, collectMagnets } from '../tools/cli.mjs';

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

test('browser v2 watchlist export round-trips cleanly and deduplicates models and packs', () => {
  const browserExport = JSON.stringify({
    version: 2,
    exported: '2026-12-26T06:30:00.000Z',
    watches: ['Qwen/Qwen3-0.6B', 'mistralai/Mistral-7B-Instruct-v0.3', 'qwen/qwen3-0.6b'],
    packs: ['A'.repeat(40), 'a'.repeat(40), 'b'.repeat(64)],
  });
  assert.deepEqual(parseWatchlist(browserExport), [
    'Qwen/Qwen3-0.6B',
    'mistralai/Mistral-7B-Instruct-v0.3',
  ]);
  assert.deepEqual(parseWatchlistFile(browserExport), {
    watches: ['Qwen/Qwen3-0.6B', 'mistralai/Mistral-7B-Instruct-v0.3'],
    packs: ['a'.repeat(40), 'b'.repeat(64)],
  });
});

test('unknown and malformed watchlist JSON are rejected before any network call', async () => {
  const requests = [];
  const stub = async (path) => { requests.push(path); return { items: [] }; };

  await assert.rejects(() => renderWatchlist('{"unrelated": ["org/a"]}', stub), /Unrecognised watchlist JSON/);
  await assert.rejects(() => renderWatchlist('{"watches": ["org/a"', stub), /Invalid watchlist JSON/);
  await assert.rejects(() => renderWatchlist('{"version":2,"watches":[],"packs":["not-a-hash"]}', stub), /Invalid watchlist JSON/);
  assert.deepEqual(requests, []);
});

test('renderWatchlist resolves exact matches only, keeps full export off-device, and handles missing + pack entries', async () => {
  const requests = [];
  const browserExport = JSON.stringify({
    version: 2,
    exported: '2026-12-26T06:30:00.000Z',
    watches: ['Qwen/Qwen3-0.6B', 'org/missing-model'],
    packs: ['c'.repeat(40)],
  });
  const stub = async (path) => {
    requests.push(path);
    if (path.includes('Qwen3-0.6B')) {
      return {
        items: [
          { repo: 'Qwen/Qwen3-0.6B-Other', seeders: 99, leechers: 1, sizeBytes: 1000 },
          { repo: 'Qwen/Qwen3-0.6B', seeders: 12, leechers: 2, sizeBytes: 2048 },
        ],
      };
    }
    // Unrelated first item must NOT be substituted for org/missing-model.
    return { items: [{ repo: 'someone/unrelated', seeders: 50, leechers: 0, sizeBytes: 1024 }] };
  };

  const out = await renderWatchlist(browserExport, stub);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(r => !r.includes('version') && !r.includes('exported') && !r.includes('packs')));
  assert.match(out, /Qwen\/Qwen3-0\.6B — 12 seeders/);
  assert.match(out, /org\/missing-model — not found in the catalogue/);
  assert.doesNotMatch(out, /someone\/unrelated/);
  assert.match(out, new RegExp(`Torrent ${'c'.repeat(40)} — watched pack preserved`));
});

test('pack-only watchlist preserves entries and reports unsupported without network calls', async () => {
  const requests = [];
  const stub = async (path) => { requests.push(path); return { items: [] }; };
  const packOnly = JSON.stringify({ version: 2, exported: '2026-12-26T06:30:00.000Z', watches: [], packs: ['d'.repeat(40)] });
  const out = await renderWatchlist(packOnly, stub);
  assert.deepEqual(requests, []);
  assert.match(out, new RegExp(`Torrent ${'d'.repeat(40)} — watched pack preserved.*not supported`));
});

test('renderWatchlist stops sending requests when rate limited (429)', async () => {
  const requests = [];
  const stub = async (path) => {
    requests.push(path);
    throw new Error('Rate limit reached. Retry after 60: https://swarm.qcai.uk documents the limits.');
  };
  const out = await renderWatchlist(JSON.stringify({ version: 2, watches: ['org/one', 'org/two'], packs: [] }), stub);
  assert.equal(requests.length, 1);
  assert.match(out, /org\/one — unavailable \(Rate limit reached/);
  assert.match(out, /org\/two — skipped \(rate limit reached\)/);
});

test('parseArgs handles bulk-magnet filter and pagination flags', () => {
  const parsed = parseArgs([
    'magnets', '--view', 'at-risk', '--owner', 'Qwen', '--format', 'gguf',
    '--min-seeders', '2', '--hash', 'a'.repeat(40), '--page', '2', '--limit', '25', '--all-pages',
  ]);
  assert.equal(parsed.command, 'magnets');
  assert.equal(parsed.flags.view, 'at-risk');
  assert.equal(parsed.flags.owner, 'Qwen');
  assert.equal(parsed.flags.format, 'gguf');
  assert.equal(parsed.flags['min-seeders'], '2');
  assert.equal(parsed.flags.hash, 'a'.repeat(40));
  assert.equal(parsed.flags.page, '2');
  assert.equal(parsed.flags.limit, '25');
  assert.equal(parsed.flags['all-pages'], true);
});

test('collectMagnets exports at-risk packs with filters and warns on truncated and partial responses', async () => {
  const requests = [];
  const warnings = [];
  const stub = async (path) => {
    requests.push(path);
    return {
      rows: [
        { model: 'Qwen/Model-A', hash: 'a'.repeat(40) },
        { model: 'Qwen/Model-B', hash: 'b'.repeat(40) },
      ],
      totalRows: 5,
      page: 1,
      pages: 3,
      truncated: true,
      partial: true,
    };
  };

  const out = await collectMagnets(
    { view: 'at-risk', owner: 'Qwen', format: 'gguf', minSeeders: 1, limit: 2 },
    stub,
    msg => warnings.push(msg),
  );
  assert.equal(requests.length, 1);
  assert.match(requests[0], /export=1/);
  assert.match(requests[0], /view=at-risk/);
  assert.match(requests[0], /owner=Qwen/);
  assert.match(requests[0], /format=gguf/);
  assert.match(requests[0], /minSeeders=1/);
  assert.match(requests[0], /exportPage=1/);
  assert.match(requests[0], /exportLimit=2/);
  const lines = out.split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], new RegExp(`btih:${'a'.repeat(40)}`));
  assert.ok(warnings.some(w => /partial/i.test(w)));
  assert.ok(warnings.some(w => /truncated.*page 1 of 3/i.test(w)));
});

test('collectMagnets paginates across all export pages when --all-pages is set', async () => {
  const requests = [];
  const warnings = [];
  const stub = async (path) => {
    requests.push(path);
    if (path.includes('exportPage=1')) {
      return {
        rows: [{ model: 'org/One', hash: '1'.repeat(40) }],
        totalRows: 2,
        page: 1,
        pages: 2,
        truncated: true,
        partial: false,
      };
    }
    return {
      rows: [
        { model: 'org/One', hash: '1'.repeat(40) },
        { model: 'org/Two', hash: '2'.repeat(40) },
      ],
      totalRows: 2,
      page: 2,
      pages: 2,
      truncated: false,
      partial: false,
    };
  };

  const out = await collectMagnets(
    { view: 'at-risk', allPages: true },
    stub,
    msg => warnings.push(msg),
  );
  assert.equal(requests.length, 2);
  assert.deepEqual(warnings, []);
  const lines = out.split('\n');
  assert.equal(lines.length, 2, 'duplicate magnets across pages are deduplicated');
  assert.match(lines[0], new RegExp(`btih:${'1'.repeat(40)}`));
  assert.match(lines[1], new RegExp(`btih:${'2'.repeat(40)}`));
});

test('collectMagnets handles worth-saving live, retained (with timestamp) and unavailable states', async () => {
  const retainedWarnings = [];
  const retainedOut = await collectMagnets(
    { view: 'worth-saving', owner: 'org' },
    async () => ({
      sections: {
        historic: [{ repo: 'org/Historic-1', magnet: 'magnet:?xt=urn:btih:' + 'a'.repeat(40), seeders: 2 }],
        ranking: [{ repo: 'other/Skip-Me', magnet: 'magnet:?xt=urn:btih:' + 'b'.repeat(40), seeders: 5 }],
        needs: [{ repo: 'org/Needs-1', infohash: 'c'.repeat(40), seeders: 0 }],
      },
      meta: {
        state: 'retained',
        retained: true,
        retainedAt: Date.parse('2026-12-26T05:00:00.000Z'),
        observedAt: Date.parse('2026-12-26T02:00:00.000Z'),
      },
      partial: false,
    }),
    msg => retainedWarnings.push(msg),
  );
  assert.equal(retainedOut.split('\n').length, 2);
  assert.match(retainedOut, new RegExp('a'.repeat(40)));
  assert.match(retainedOut, new RegExp('c'.repeat(40)));
  assert.doesNotMatch(retainedOut, new RegExp('b'.repeat(40)));
  assert.ok(retainedWarnings.some(w => w.includes('retained') && w.includes('2026-12-26T05:00:00.000Z')));

  const unavailWarnings = [];
  const unavailOut = await collectMagnets(
    { view: 'worth-saving' },
    async () => ({
      sections: { historic: [], ranking: [], needs: [] },
      meta: { state: 'unavailable' },
    }),
    msg => unavailWarnings.push(msg),
  );
  assert.equal(unavailOut, '');
  assert.ok(unavailWarnings.some(w => /unavailable/i.test(w)));
});

test('fmtWorthSaving attributes Pirate Face and Artificial Analysis and reports unavailable state', () => {
  const warnings = [];
  const unavailable = fmtWorthSaving({
    sections: { historic: [], ranking: [], needs: [] },
    meta: { state: 'unavailable' },
  }, msg => warnings.push(msg));
  assert.match(unavailable, /currently unavailable/);
  assert.ok(warnings.some(w => /unavailable/i.test(w)));

  const live = fmtWorthSaving({
    sections: {
      historic: [{ repo: 'org/H', seeders: 3, leechers: 1, sizeBytes: 1024, magnet: 'magnet:?xt=urn:btih:' + 'a'.repeat(40) }],
      ranking: [{ repo: 'org/R', seeders: null, leechers: null, sizeBytes: null }],
      needs: [],
    },
    meta: { state: 'live' },
  });
  assert.ok(live.includes('Historic picks (Pirate Face selection)'));
  assert.ok(live.includes('Top ranked open models (Artificial Analysis)'));
  assert.match(live, /org\/R — unknown seeders/);
});
