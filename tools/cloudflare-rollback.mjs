#!/usr/bin/env node
// Change the saved Cloudflare pointer. A later restore build deploys that edition.
import { cloudflareDatabases, cloudflareMirror, cloudflareNamespace } from '../lib/hosting/cloudflare-d1.mjs';

try {
  const args = process.argv.slice(2);
  if (args[0] !== '--live' || !(args.length === 1 || (args.length === 3 && args[1] === '--edition'))) {
    throw new Error('Usage: node tools/cloudflare-rollback.mjs --live [--edition <edition-id>]');
  }
  const dbs = cloudflareDatabases(process.env);
  const mirror = cloudflareMirror(dbs.collector, cloudflareNamespace(process.env));
  const result = await mirror.rollback(args[2] || null);
  console.log(JSON.stringify({
    ...result,
    next: result.rolledBack ? 'Run a Cloudflare build with SF_CLOUDFLARE_BUILD_MODE=restore to deploy this edition.' : undefined,
  }, null, 2));
  if (!result.rolledBack && result.status !== 'already_current') process.exitCode = 2;
} catch (e) {
  console.error(String(e.message || e));
  process.exitCode = 2;
}
