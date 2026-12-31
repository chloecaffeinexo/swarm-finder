#!/usr/bin/env node
// Prepare local fallback data for a later Cloudflare Pages deployment. Makes no network requests.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { editionFiles } from '../lib/hosting/packed-storage.mjs';
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const allowed = new Set(['edition', 'store', 'edition-id', 'out']);
try {
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.replace(/^--/, '');
    if (!args[i]?.startsWith('--') || !allowed.has(key) || !args[i + 1]) throw new Error('Invalid arguments');
    opts[key] = args[i + 1];
  }
  let dir = opts.edition ? resolve(opts.edition) : null;
  let id = opts['edition-id'];
  if (opts.store) {
    if (dir) throw new Error('Choose either --store or --edition');
    const pointer = JSON.parse(readFileSync(join(resolve(opts.store), 'current.json'), 'utf8'));
    id = pointer.currentEditionId;
    if (!id) throw new Error('Store has no published edition');
    dir = join(resolve(opts.store), 'editions', id);
  }
  if (!dir) throw new Error('Usage: node tools/prepare-cloudflare.mjs (--store <edition-store> | --edition <directory>) [--out <fresh-directory>]');
  id ||= JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).editionId;
  const files = editionFiles(dir, id);
  const snapshot = files.get('exports/snapshot.json.gz');
  if (!snapshot) throw new Error('Edition has no saved snapshot');
  JSON.parse(gunzipSync(snapshot).toString('utf8'));
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const out = opts.out ? resolve(opts.out) : join(root, 'sf-cloudflare-data');
  if (existsSync(out)) throw new Error(`Output already exists; refusing to overwrite: ${out}`);
  mkdirSync(out, { recursive: true });
  for (const [path, data] of files) {
    const dest = join(out, 'fallback', path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data);
  }
  writeFileSync(join(out, 'initial-snapshot.json.gz'), snapshot);
  writeFileSync(join(out, 'config.json'), JSON.stringify({ fallbackId: id }, null, 2) + '\n');
  console.log(JSON.stringify({ out, fallbackId: id, files: files.size }, null, 2));
} catch (e) {
  console.error(String(e.message || e));
  process.exitCode = 2;
}
