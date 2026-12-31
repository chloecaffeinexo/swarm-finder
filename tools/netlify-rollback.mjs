#!/usr/bin/env node
// Operator command for a later authorised Netlify trial.
// Without --live it does not connect to Netlify.
try {
  const args = process.argv.slice(2);
  if (!args.includes('--live')) {
    console.log('Usage: node tools/netlify-rollback.mjs --live [--edition <edition-id>]');
    console.log('No connection made. --live rolls back the independently stored Netlify catalogue.');
    process.exitCode = args.length ? 2 : 0;
  } else {
    let target = null;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--live') continue;
      if (args[i] === '--edition' && args[i + 1] && !args[i + 1].startsWith('--')) {
        target = args[++i];
        continue;
      }
      throw new Error(`Unknown or incomplete argument: ${args[i]}`);
    }
    const { getStore } = await import('@netlify/blobs');
    const { netlifyRuntime } = await import('../lib/hosting/netlify.mjs');
    const { NETLIFY_SITE_ID, NETLIFY_AUTH_TOKEN } = process.env;
    if (!NETLIFY_SITE_ID || !NETLIFY_AUTH_TOKEN) {
      throw new Error('NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN are required in the operator environment');
    }
    const runtime = netlifyRuntime({
      getStore: options => getStore({ ...options, siteID: NETLIFY_SITE_ID, token: NETLIFY_AUTH_TOKEN }),
    });
    const result = await runtime.mirror.rollback(target);
    console.log(JSON.stringify(result, null, 2));
    if (!result.rolledBack) process.exitCode = 1;
  }
} catch (e) {
  console.error(String(e.message || e));
  process.exitCode = 2;
}
