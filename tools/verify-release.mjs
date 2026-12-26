#!/usr/bin/env node
// Release provenance verifier for Swarm Finder.
// Usage:
//   node tools/verify-release.mjs --root <trusted-root.json> --dir <mirror-out> --origin <url> [--statement <file>] [--manifest <file>] [--now <iso>] [--json]
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyRelease } from '../lib/provenance.mjs';

function readJson(p, label) {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch (err) {
    throw new Error(`Could not read ${label} (${p}): ${err.message}`);
  }
}

function loadEnvelope(filePath, label) {
  const obj = readJson(filePath, label);
  if (obj && typeof obj.payload === 'string' && typeof obj.signature === 'string') {
    return obj;
  }
  const sigPath = filePath + '.sig';
  if (existsSync(sigPath)) {
    const sig = readJson(sigPath, label + ' signature');
    return {
      keyId: sig.keyId,
      algorithm: sig.algorithm || 'ed25519',
      payload: Buffer.from(readFileSync(filePath, 'utf8'), 'utf8').toString('base64'),
      signature: sig.signature,
    };
  }
  return obj;
}

function parseArgs(argv) {
  const opts = { statements: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') opts.root = argv[++i];
    else if (a === '--dir') opts.dir = argv[++i];
    else if (a === '--origin') opts.origin = argv[++i];
    else if (a === '--statement') opts.statements.push(argv[++i]);
    else if (a === '--manifest') opts.manifest = argv[++i];
    else if (a === '--now') opts.now = Date.parse(argv[++i]);
    else if (a === '--json') opts.json = true;
    else throw new Error(`Unknown flag: ${a}`);
  }
  if (!opts.root || !opts.dir || !opts.origin) {
    throw new Error('Usage: node tools/verify-release.mjs --root <trusted-root.json> --dir <mirror-out> --origin <url> [--statement <file>] [--manifest <file>] [--now <iso>] [--json]');
  }
  return opts;
}

function formatReport(res) {
  const lines = [
    `Label:     ${res.label}`,
    `Trusted:   ${res.trustedForNewPublication ? 'yes (new publication)' : 'no (fail-closed)'}`,
    `Historical:${res.historicalInspectable ? ' yes (dated read inspectable)' : ' no'}`,
    `Data:      ${res.data.status} (publisher: ${res.data.publisher}, observed: ${res.data.observedAt || 'unknown'})`,
    `Code:      ${res.code.status} (modified: ${res.code.modified ? 'yes' : 'no'})`,
    `Freshness: ${res.freshness.status} (issued: ${res.freshness.issuedAt || 'unknown'}, expires: ${res.freshness.expiresAt || 'unknown'})`,
    `Address:   ${res.address.origin || 'invalid'} (${res.address.role}, operator: ${res.address.operator})`,
  ];
  for (const w of res.warnings) lines.push(`Warning:   ${w}`);
  for (const e of res.errors) lines.push(`Error:     ${e}`);
  return lines.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const root = readJson(opts.root, 'trust root');
    const statementPaths = opts.statements.length
      ? opts.statements
      : [
          existsSync(join(opts.dir, 'origin.json'))
            ? join(opts.dir, 'origin.json')
            : resolve(dirname(fileURLToPath(import.meta.url)), '../public/origin.json'),
        ];
    const statements = statementPaths.map(p => loadEnvelope(p, 'origin statement'));
    const manifestPath = opts.manifest || join(opts.dir, 'release-manifest.json');
    const manifestEnvelope = existsSync(manifestPath) ? loadEnvelope(manifestPath, 'release manifest') : null;
    const result = verifyRelease({
      root,
      statements,
      manifestEnvelope,
      dir: opts.dir,
      origin: opts.origin,
      now: Number.isFinite(opts.now) ? opts.now : Date.now(),
    });
    console.log(opts.json ? JSON.stringify(result, null, 2) : formatReport(result));
    process.exit(result.trustedForNewPublication ? 0 : 2);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
