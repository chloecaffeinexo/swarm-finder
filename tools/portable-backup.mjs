#!/usr/bin/env node
// Operator command. Remote storage is contacted only with --live.
import { backupLocal, backupRemote, restoreLocal, restoreRemote, verifyBackup } from '../lib/hosting/portable-backup.mjs';

const usage = `Usage:
  node tools/portable-backup.mjs backup --from local --root <data-dir> [--store <edition-store>] --out <fresh-dir> [--all-editions]
  node tools/portable-backup.mjs backup --live --from cloudflare|netlify --out <fresh-dir> [--all-editions]
  node tools/portable-backup.mjs verify --backup <backup-dir>
  node tools/portable-backup.mjs restore --to local --backup <backup-dir> --out <fresh-dir>
  node tools/portable-backup.mjs restore --live --to cloudflare|netlify --backup <backup-dir>

Remote providers use the same operator environment variables as their rollback commands.
Backups contain private collection records. Keep them private and unserved.`;

try {
  const [command, ...argv] = process.argv.slice(2);
  if (!command && argv.length === 0 || command === '--help') {
    console.log(usage);
  } else {
    const allowed = {
      backup: ['from', 'root', 'store', 'out', 'all-editions', 'live'],
      verify: ['backup'],
      restore: ['to', 'backup', 'out', 'live'],
    };
    if (!Object.hasOwn(allowed, command)) throw new Error(`Unknown command: ${command}\n${usage}`);
    const args = Object.create(null);
    for (let i = 0; i < argv.length; i++) {
      const key = argv[i].startsWith('--') ? argv[i].slice(2) : '';
      if (!allowed[command].includes(key)) throw new Error(`Unknown argument: ${argv[i]}`);
      if (Object.hasOwn(args, key)) throw new Error(`Duplicate argument: ${argv[i]}`);
      if (key === 'live' || key === 'all-editions') args[key] = true;
      else {
        if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Missing value for --${key}`);
        args[key] = argv[++i];
      }
    }
    const need = key => {
      if (!args[key]) throw new Error(`Missing --${key}\n${usage}`);
      return args[key];
    };
    async function remote(provider) {
      if (!args.live) throw new Error('No connection made. Remote storage requires --live.');
      if (provider === 'cloudflare') {
        const { cloudflareDatabases, cloudflareMirror, cloudflareNamespace } = await import('../lib/hosting/cloudflare-d1.mjs');
        const dbs = cloudflareDatabases(process.env);
        return cloudflareMirror(dbs.collector, cloudflareNamespace(process.env));
      }
      if (provider === 'netlify') {
        const { NETLIFY_SITE_ID, NETLIFY_AUTH_TOKEN } = process.env;
        if (!NETLIFY_SITE_ID || !NETLIFY_AUTH_TOKEN) throw new Error('NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN are required in the operator environment');
        const { getStore } = await import('@netlify/blobs');
        const { netlifyRuntime } = await import('../lib/hosting/netlify.mjs');
        return netlifyRuntime({
          getStore: options => getStore({ ...options, siteID: NETLIFY_SITE_ID, token: NETLIFY_AUTH_TOKEN }),
        }).mirror;
      }
      throw new Error(`Unknown provider: ${provider}`);
    }
    let result;
    if (command === 'verify') result = await verifyBackup(need('backup'));
    else if (command === 'backup') {
      const from = need('from'), out = need('out');
      if (from === 'local') {
        if (args.live) throw new Error('--live is only for remote providers');
        result = await backupLocal({ root: need('root'), storePath: args.store || null, out, allEditions: Boolean(args['all-editions']) });
      } else {
        if (args.root || args.store) throw new Error('--root and --store are only for local storage');
        result = await backupRemote({ mirror: await remote(from), out, allEditions: Boolean(args['all-editions']), source: from });
      }
    } else {
      const to = need('to'), backup = need('backup');
      if (to === 'local') {
        if (args.live) throw new Error('--live is only for remote providers');
        result = await restoreLocal({ backup, out: need('out') });
      } else {
        if (args.out) throw new Error('--out is only for local restoration');
        if (!args.live) throw new Error('No connection made. Remote storage requires --live.');
        await verifyBackup(backup);
        result = await restoreRemote({ backup, mirror: await remote(to) });
        if (to === 'cloudflare') result.next = 'Run a Cloudflare build with SF_CLOUDFLARE_BUILD_MODE=restore, then return to collection mode.';
      }
    }
    console.log(JSON.stringify(result, null, 2));
  }
} catch (e) {
  console.error(String(e.message || e));
  process.exitCode = 2;
}
