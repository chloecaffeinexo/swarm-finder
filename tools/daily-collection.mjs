#!/usr/bin/env node
// Live collection is explicit. Importing or running without --live makes no requests.
import { runDailyPipeline } from '../lib/daily-pipeline.mjs';

const usage = `Usage: node tools/daily-collection.mjs --live --root <private-data-dir> [--store <edition-store>] [--snapshot <initial-snapshot.json.gz>] [--pace-ms 100] [--concurrency 4] [--discovery-limit 16] [--max-minutes 120]`;

function parse(argv) {
  const args = {};
  const known = new Set(['live', 'root', 'store', 'snapshot', 'pace-ms', 'concurrency', 'discovery-limit', 'max-minutes', 'help']);
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].startsWith('--') ? argv[i].slice(2) : '';
    if (!known.has(name)) throw new Error(`Unknown argument: ${argv[i]}`);
    if (name === 'live' || name === 'help') args[name] = true;
    else {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Missing value for --${name}`);
      args[name] = argv[++i];
    }
  }
  return args;
}
function number(args, key, fallback, min, max) {
  const n = args[key] === undefined ? fallback : Number(args[key]);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${key} must be an integer from ${min} to ${max}`);
  return n;
}

try {
  const args = parse(process.argv.slice(2));
  if (args.help) {
    console.log(usage);
  } else if (!args.live || !args.root) {
    console.error(usage);
    console.error('No collection started. Live source requests require the explicit --live option.');
    process.exitCode = 2;
  } else {
    const result = await runDailyPipeline({
      root: args.root,
      storePath: args.store || null,
      snapshotPath: args.snapshot || null,
      fetchImpl: globalThis.fetch,
      mode: 'live',
      paceMs: number(args, 'pace-ms', 100, 0, 60000),
      maxConcurrency: number(args, 'concurrency', 4, 1, 16),
      discoveryLimit: number(args, 'discovery-limit', 16, 0, 1000),
      maxDurationMs: number(args, 'max-minutes', 120, 1, 720) * 60000,
    });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = ['published', 'already_published'].includes(result.status) && !result.recoveryError ? 0 : 1;
  }
} catch (e) {
  console.error(String(e.message || e));
  process.exitCode = 2;
}
