#!/usr/bin/env node
import { resolve } from 'node:path';
import { buildCloudflare } from '../lib/hosting/cloudflare-build.mjs';

try {
  const args = process.argv.slice(2);
  let live = false, offlinePreview = false, dataDir, profile;
  let out = resolve(import.meta.dirname, '../sf-cloudflare-pages');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--live') live = true;
    else if (args[i] === '--offline-preview') offlinePreview = true;
    else if (args[i] === '--free') profile = 'free';
    else if ((args[i] === '--out' || args[i] === '--data' || args[i] === '--profile') && args[i + 1]) {
      const key = args[i++];
      if (key === '--out') out = resolve(args[i]);
      else if (key === '--data') dataDir = resolve(args[i]);
      else profile = args[i];
    } else throw new Error('Invalid arguments');
  }
  if (live === offlinePreview) {
    throw new Error('Use --offline-preview for a local preview, or --live --out <directory> only for an authorised Cloudflare build');
  }
  const env = { ...process.env, SF_CLOUDFLARE_PROFILE: profile || process.env.SF_CLOUDFLARE_PROFILE || 'free' };
  const r = await buildCloudflare({ env, out, ...(dataDir ? { dataDir } : {}), offlinePreview });
  const { deployment, ...summary } = r;
  console.log(JSON.stringify(summary, null, 2));
} catch (e) {
  console.error(String(e.message || e));
  process.exitCode = 2;
}
