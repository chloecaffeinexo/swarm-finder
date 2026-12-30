#!/usr/bin/env node
// Validate a candidate edition directory + ledger against the mandatory publication gate.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateCandidateEdition } from '../lib/publication-gate.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { args[k] = next; i++; }
      else args[k] = true;
    }
  }
  return args;
}

const args = parseArgs(process.argv);
if (!args['edition-dir'] || !args.ledger) {
  console.error('Usage: node tools/validate-edition.mjs --edition-dir <dir> --ledger <ledger.json> [--previous-ledger <prev.json>] [--allow-partial-legacy]');
  process.exit(2);
}

const candidateLedger = JSON.parse(readFileSync(resolve(args.ledger), 'utf8'));
const previousLedger = args['previous-ledger'] ? JSON.parse(readFileSync(resolve(args['previous-ledger']), 'utf8')) : null;

const result = validateCandidateEdition({
  candidateLedger,
  previousLedger,
  editionDir: resolve(args['edition-dir']),
  allowPartialLegacy: Boolean(args['allow-partial-legacy']),
});

console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
