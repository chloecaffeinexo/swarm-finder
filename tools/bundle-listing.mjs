// Emit the page script as one self-contained file.
//
// The page ran as a module that imported '/alerts.mjs' by absolute path. That
// works on the live site and breaks every archived copy: the Wayback Machine
// serves a module wrapped in a block (`{ ... }`) with its `export` statements
// intact, so the browser throws "Unexpected token 'export'" and no page script
// runs at all. Measured on the 23 December 2026 capture: the replay showed
// "Checking catalogue…" forever, with the site's own JSON sitting beside it
// unreachable. A self-contained script has no second request to fail, and its
// code is valid inside Wayback's wrapper.
//
// alerts.mjs stays the source of truth and stays importable, so
// test/alerts.test.mjs keeps testing it directly; only the emitted page script
// carries a copy.
import { readFileSync } from 'node:fs';

const here = new URL('..', import.meta.url);

export function bundledListing() {
  const alerts = readFileSync(new URL('public/alerts.mjs', here), 'utf8')
    // `export function f` and a bare `export { ... }` are both module-only
    // syntax; the functions themselves become script-scope declarations.
    .replace(/^export\s+(?=function|const|let|class)/gm, '')
    .replace(/^export\s*\{[^}]*\};?\s*$/gm, '');
  const listing = readFileSync(new URL('public/listing.js', here), 'utf8')
    .replace(/^import\s*\{[^}]*\}\s*from\s*['"]\/alerts\.mjs['"];?\s*$/m, '');
  const banner = '// One self-contained script: see tools/bundle-listing.mjs for why\n'
    + '// the archived copy needs no module import.\n';
  return `${banner}${alerts}\n${listing}`;
}

export function listingHasImport(source) {
  return /^\s*import\s/m.test(source) || /^\s*export\s/m.test(source);
}
