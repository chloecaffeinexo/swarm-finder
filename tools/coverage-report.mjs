#!/usr/bin/env node
// Offline coverage, metadata gap and DHT efficiency report over local snapshot files.
// Usage: node tools/coverage-report.mjs <snapshot.json|snapshot.gz> [--dht <dht.json>] [--compare <before.json|before.gz>] [--json]

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { auditCoverage, compareCoverage, formatCoverageReport } from '../lib/coverage.mjs';

function loadJson(filePath) {
  const raw = readFileSync(filePath);
  const text = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b
    ? gunzipSync(raw).toString('utf8')
    : raw.toString('utf8');
  return JSON.parse(text);
}

function main() {
  const args = process.argv.slice(2);
  let snapshotPath = null;
  let dhtPath = null;
  let comparePath = null;
  let asJson = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') asJson = true;
    else if (a === '--dht' && args[i + 1]) dhtPath = args[++i];
    else if (a === '--compare' && args[i + 1]) comparePath = args[++i];
    else if (!a.startsWith('-') && !snapshotPath) snapshotPath = a;
  }

  if (!snapshotPath) {
    console.error('Usage: node tools/coverage-report.mjs <snapshot.json|snapshot.gz> [--dht <dht.json>] [--compare <before.json|before.gz>] [--json]');
    process.exit(1);
  }

  const snapshot = loadJson(snapshotPath);
  const dht = dhtPath ? loadJson(dhtPath) : null;
  const report = auditCoverage(snapshot, { dht });
  const delta = comparePath ? compareCoverage(auditCoverage(loadJson(comparePath), { dht }), report) : null;

  if (asJson) {
    console.log(JSON.stringify(delta ? { report, delta } : report, null, 2));
  } else {
    console.log(formatCoverageReport(report));
    if (delta) {
      const sign = (n) => (n >= 0 ? '+' + n : String(n));
      console.log('');
      console.log('Delta vs baseline: rows ' + sign(delta.rowsDelta) + ', unique hashes ' + sign(delta.uniqueHashesDelta) + ', unknown quant ' + (delta.unknownQuantShareDelta * 100).toFixed(1) + 'pp, revision ' + (delta.revisionCompletenessDelta * 100).toFixed(1) + 'pp, DHT coverage ' + (delta.dhtCoverageDelta * 100).toFixed(1) + 'pp');
    }
  }
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  main();
}
