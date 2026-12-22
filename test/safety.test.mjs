import test from 'node:test';
import assert from 'node:assert/strict';
import { openFaceRow } from '../lib/sources.mjs';

// Fix 12, 21 December 2026 audit: OpenFace publishes whether a pack contains
// Python code and its attestation and witness counts. The row carries flags
// and counts, never file lists, and rows from an older mirror read as
// unknown rather than clean.
const entry = (manifest = {}, extra = {}) => ({
  manifest: { repo_id: 'org/model', infohash_v1: 'a'.repeat(40), ...manifest },
  tracker_scraped_at: Date.now(), fetchedAt: Date.now(),
  seeder_count: 1, tracker_leechers: 0, ...extra,
});

test('openFaceRow carries the safety fields as flags and counts', () => {
  const row = openFaceRow(entry({
    has_python_code: true,
    python_files: ['load.py', 'convert.py'],
    attestations: [{ id: 'x' }, { id: 'y' }],
    verified_witnesses: 3,
  }));
  assert.equal(row.hasPythonCode, true);
  assert.equal(row.pythonFiles, 2);
  assert.equal(row.attestations, 2);
  assert.equal(row.verifiedWitnesses, 3);

  const clean = openFaceRow(entry({ has_python_code: false, python_files: 0 }));
  assert.equal(clean.hasPythonCode, false);
  assert.equal(clean.pythonFiles, 0);

  const absent = openFaceRow(entry());
  assert.equal(absent.hasPythonCode, null);
  assert.equal(absent.pythonFiles, null);
  assert.equal(absent.attestations, null);
  assert.equal(absent.verifiedWitnesses, null);

  const junk = openFaceRow(entry({ has_python_code: 'yes', python_files: -1, attestations: 'many' }));
  assert.equal(junk.hasPythonCode, null);
  assert.equal(junk.pythonFiles, null);
  assert.equal(junk.attestations, null);
});
