import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SOURCE_ADAPTERS,
  listAdapters,
  getAdapter,
  buildFeedLoaders,
  NORMALIZED_ROW_FIELDS,
  normalizeAdapterRow,
  validateAdapterRow,
  defineAdapter,
  planQuantWork as planQuantFromAdapters,
} from '../lib/adapters/index.mjs';
import { planQuantWork as planQuantFromImport } from '../lib/import.mjs';

test('SOURCE_ADAPTERS registry exposes all expected catalogue adapters', () => {
  const expected = [
    'atomicchat',
    'openface',
    'nostrface',
    'aiseedbank',
    'drforbin',
    'modelregistry',
    'libreagi',
    'mistral',
  ];
  assert.deepEqual(SOURCE_ADAPTERS.map(a => a.id), expected);
  assert.deepEqual(listAdapters().map(a => a.id), expected);
  for (const id of expected) {
    const adapter = getAdapter(id);
    assert.ok(adapter, `missing adapter ${id}`);
    assert.equal(typeof adapter.load, 'function');
    assert.equal(typeof adapter.name, 'string');
    assert.equal(typeof adapter.kind, 'string');
  }
  assert.equal(getAdapter('mistral').staticTimestamps, true);
  assert.equal(getAdapter('openface').staticTimestamps, false);
  assert.equal(getAdapter('unknown-source'), null);
});

test('buildFeedLoaders returns one loader per registered adapter', () => {
  const loaders = buildFeedLoaders({}, { mirrorText: '' });
  assert.deepEqual(Object.keys(loaders), SOURCE_ADAPTERS.map(a => a.id));
  for (const loader of Object.values(loaders)) {
    assert.equal(typeof loader, 'function');
  }
});

test('openface adapter parses supplied mirrorText offline without network calls', async () => {
  const mirrorText = JSON.stringify({
    manifest: { repo_type: 'model', repo_id: 'org/Offline-Test-7B', total_size: 12345 },
    infohash: '0123456789abcdef0123456789abcdef01234567',
    seeders: 3,
    leechers: 0,
  });
  const loaders = buildFeedLoaders({}, { mirrorText });
  const rows = await loaders.openface();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].repo, 'org/Offline-Test-7B');
  assert.equal(rows[0].site, 'openface');
});

test('mistral adapter emits static official drops with timestamps', async () => {
  const loaders = buildFeedLoaders({});
  const rows = await loaders.mistral();
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal(row.site, 'mistral');
    assert.equal(row.listed, true);
    assert.equal(typeof row.repo, 'string');
  }
});

test('normalizeAdapterRow and validateAdapterRow enforce Swarm Finder accuracy rules', () => {
  assert.deepEqual(NORMALIZED_ROW_FIELDS.required, ['site', 'repo', 'listed']);

  const unknownSeeders = normalizeAdapterRow({
    site: 'Example',
    repo: 'org/Model-A',
    infohash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
    seeders: null,
    leechers: undefined,
  });
  assert.equal(unknownSeeders.site, 'example');
  assert.equal(unknownSeeders.infohash, 'abcdef0123456789abcdef0123456789abcdef01');
  assert.equal(unknownSeeders.seeders, null, 'unknown seeders must stay null, not 0');
  assert.equal(unknownSeeders.leechers, null);
  assert.deepEqual(validateAdapterRow(unknownSeeders), { ok: true, errors: [] });

  const zeroSeeders = normalizeAdapterRow({
    site: 'example',
    repo: 'org/Model-Zero',
    seeders: 0,
  });
  assert.equal(zeroSeeders.seeders, 0, 'explicit zero must remain 0');
  assert.deepEqual(validateAdapterRow(zeroSeeders), { ok: true, errors: [] });

  const invalid = validateAdapterRow({
    site: '',
    repo: '',
    listed: 'yes',
    infohash: 'xyz',
    seeders: -1,
    observedAt: -5,
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.length >= 5);
});

test('example source-adapter fixture parses cleanly through the normalised contract', () => {
  const fixture = JSON.parse(
    readFileSync(new URL('./fixtures/source-adapter-example.json', import.meta.url), 'utf8')
  );
  const rows = fixture.items
    .map(item => normalizeAdapterRow(item, { site: fixture.source }))
    .filter(Boolean);

  assert.equal(rows.length, 2, 'malformed entry with empty repo is dropped');
  for (const row of rows) {
    assert.deepEqual(validateAdapterRow(row), { ok: true, errors: [] });
  }
  assert.equal(rows[0].site, 'example-tracker');
  assert.equal(rows[0].infohash, 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678');
  assert.equal(rows[0].seeders, 4);
  assert.equal(rows[1].seeders, null);
  assert.equal(rows[1].observedAt, null);
});

test('defineAdapter rejects missing id or load function', () => {
  assert.throws(() => defineAdapter({ load: () => [] }), /non-empty string id/);
  assert.throws(() => defineAdapter({ id: 'bad' }), /requires a load function/);
});

test('planQuantWork remains re-exported identically from lib/import.mjs', () => {
  assert.equal(planQuantFromImport, planQuantFromAdapters);
  const plan = planQuantFromImport([
    {
      rows: [{ listed: true, repo: 'org/Demo' }],
      quantIds: [{ quant: 'q1', label: 'Q4_K_M' }, { quant: 'q2', label: 'Q8_0' }],
    },
  ], 1);
  assert.deepEqual(plan, [{ repo: 'org/Demo', quantId: 'q1', label: 'Q4_K_M' }]);
});
