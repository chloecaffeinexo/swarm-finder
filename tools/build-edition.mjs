#!/usr/bin/env node
// Build an immutable static edition into a fresh uniquely named directory.
// NEVER deletes existing directories.

import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { buildEdition } from '../lib/edition.mjs';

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
  console.error('Usage: node tools/build-edition.mjs --snapshot <snapshot.json.gz> --out <fresh-dir> [--edition-id <id>] [--completeness partial|complete] [--no-model-pages]');
  process.exit(2);
}

const snapPath = resolve(args.snapshot);
if (!existsSync(snapPath)) {
  console.error('Snapshot not found:', snapPath);
  process.exit(1);
}

const raw = readFileSync(snapPath);
const feeds = JSON.parse(snapPath.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8'));
const editionId = args['edition-id'] || `ed-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const completeness = args.completeness === 'complete' ? 'complete' : 'partial';

const res = buildEdition({
  feeds,
  outDir: resolve(args.out),
  editionId,
  completeness,
  generateModelHtmlPages: !args['no-model-pages'],
});

console.log(JSON.stringify({
  ok: true,
  editionId,
  outDir: res.outDir,
  counts: res.manifest.counts,
  limits: res.manifest.limits,
  searchIndexGzipBytes: res.manifest.searchIndexGzipBytes,
}, null, 2));
