// Lossless private storage. Earlier daily runs stored the same documents as plain JSON.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

export function storedJsonPath(path) {
  const compressed = `${path}.gz`;
  if (existsSync(compressed)) return compressed;
  return existsSync(path) ? path : null;
}

export function readStoredJsonFile(actualPath) {
  const raw = readFileSync(actualPath);
  const base = actualPath.replace(/\.invalid\.[^.]+$/, '');
  const content = base.endsWith('.gz') ? gunzipSync(raw) : raw;
  return JSON.parse(content.toString('utf8'));
}

export function readStoredJson(path) {
  const actual = storedJsonPath(path);
  if (!actual) throw Object.assign(new Error(`Stored JSON not found: ${path}`), { code: 'ENOENT' });
  return readStoredJsonFile(actual);
}

export function writeCompressedJson(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const dest = `${path}.gz`;
  const tmp = `${dest}.tmp.${process.pid}.${randomUUID()}`;
  writeFileSync(tmp, gzipSync(Buffer.from(JSON.stringify(data), 'utf8'), { level: 3 }));
  renameSync(tmp, dest);
  return dest;
}
