import test from 'node:test';
import assert from 'node:assert/strict';
import { bundledListing, listingHasImport } from '../tools/bundle-listing.mjs';
import { readFileSync } from 'node:fs';

const src = bundledListing();

test('the emitted page script carries no module syntax', () => {
  // A module that Wayback wraps in a block throws on its own `export`, and the
  // whole page script dies with it: the archived copy then shows
  // "Checking catalogue…" forever. The page script is therefore a classic
  // script, and it must stay one.
  assert.equal(listingHasImport(src), false);
  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.doesNotMatch(src, /^\s*export\s/m);
});

test('the emit keeps the alert helpers the page calls', () => {
  for (const fn of ['function evaluateAlerts', 'function fallingRun', 'function staleChecked']) {
    assert.ok(src.includes(fn), `${fn} survived the emit`);
  }
});

test('the emit keeps the whole page script, not a trimmed copy', () => {
  const listing = readFileSync(new URL('../public/listing.js', import.meta.url), 'utf8');
  // Every top-level function in the source is present in the emit.
  const names = [...listing.matchAll(/^function ([A-Za-z0-9_$]+)/gm)].map(m => m[1]);
  assert.ok(names.length > 20, 'the source really does define the page functions');
  for (const name of names) assert.ok(src.includes(`function ${name}(`), name);
});

test('the emit is a superset of alerts.mjs and listing.js content', () => {
  const alerts = readFileSync(new URL('../public/alerts.mjs', import.meta.url), 'utf8');
  const listing = readFileSync(new URL('../public/listing.js', import.meta.url), 'utf8');
  for (const marker of ['fallingRun', 'staleChecked', 'evaluateAlerts']) {
    assert.ok(alerts.includes(marker) && src.includes(marker), marker);
  }
  // The page's own entry points survived.
  for (const marker of ["el('refresh').onclick", 'function loadModel(', 'function render(']) {
    assert.ok(listing.includes(marker) && src.includes(marker), marker);
  }
});

test('the emit does not duplicate the alert functions', () => {
  // Concatenating two copies would redefine the page's own functions mid-run.
  for (const fn of ['evaluateAlerts', 'fallingRun', 'staleChecked']) {
    const count = (src.match(new RegExp(`function ${fn}\\(`, 'g')) || []).length;
    assert.equal(count, 1, `${fn} appears once`);
  }
});
