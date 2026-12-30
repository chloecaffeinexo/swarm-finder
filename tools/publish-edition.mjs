#!/usr/bin/env node
// Atomically stage, validate, and publish an immutable edition (or roll back / build recovery package).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LocalEditionStore } from '../lib/storage/local-edition-store.mjs';
import { buildRecoveryPackage } from '../lib/edition.mjs';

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
if (!args.store) {
  console.error('Usage: node tools/publish-edition.mjs --store <store-root> (--stage <dir> --edition-id <id> --ledger <ledger.json> [--allow-partial-legacy] [--recovery-out <dir>] | --rollback [edition-id])');
  process.exit(2);
}

const store = new LocalEditionStore(resolve(args.store));

if (args.rollback) {
  const target = typeof args.rollback === 'string' ? args.rollback : null;
  const res = store.rollbackEdition(target);
  console.log(JSON.stringify(res, null, 2));
  process.exit(0);
}

if (!args.stage || !args['edition-id'] || !args.ledger) {
  console.error('Missing --stage, --edition-id, or --ledger');
  process.exit(2);
}

store.stageEdition(args['edition-id'], resolve(args.stage));
const candidateLedger = JSON.parse(readFileSync(resolve(args.ledger), 'utf8'));
const previousLedger = args['previous-ledger'] ? JSON.parse(readFileSync(resolve(args['previous-ledger']), 'utf8')) : null;

const pub = store.publishEdition({
  editionId: args['edition-id'],
  candidateLedger,
  previousLedger,
  allowPartialLegacy: Boolean(args['allow-partial-legacy']),
});

if (pub.published && args['recovery-out']) {
  pub.recovery = buildRecoveryPackage(store.getEditionDir(args['edition-id']), resolve(args['recovery-out']));
}

console.log(JSON.stringify(pub, null, 2));
process.exit(pub.published ? 0 : 1);
