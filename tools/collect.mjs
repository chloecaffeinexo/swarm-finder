#!/usr/bin/env node
// Provider-independent CLI for running complete collection & reconciliation.
// Supports --offline --snapshot <path.gz> for offline ledger seeding / mock runs.
// NEVER makes live requests unless explicitly invoked with live adapters by Codex.

import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import {
  seedLedgerFromSnapshot,
  writeJsonAtomic,
} from '../lib/collection-ledger.mjs';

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
if (!args.snapshot || !args.out) {
  console.error('Usage: node tools/collect.mjs --snapshot <snapshot.json.gz> --out <ledger.json>');
  process.exit(2);
}

const snapPath = resolve(args.snapshot);
if (!existsSync(snapPath)) {
  console.error('Snapshot not found:', snapPath);
  process.exit(1);
}

const raw = readFileSync(snapPath);
const jsonText = snapPath.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
const feeds = JSON.parse(jsonText);
const ledger = seedLedgerFromSnapshot(feeds);
writeJsonAtomic(resolve(args.out), ledger);

console.log(JSON.stringify({
  ok: true,
  completeness: ledger.completeness,
  recordCount: Object.keys(ledger.records).length,
  out: resolve(args.out),
}));
