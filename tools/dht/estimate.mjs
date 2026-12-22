#!/usr/bin/env node
// DHT peer estimator for Swarm Finder. Runs inside the daily GitHub Action
// (.github/workflows/dht-estimate.yml), never on the site: serverless cannot
// speak UDP to the DHT, and the K16 is off-limits for new jobs.
//
// What it does: fetch the catalogue export, collect every unique v1 infohash,
// walk the DHT for each (get_peers, no announce), count the distinct peers that
// claim to hold the swarm, and write dht-latest.json plus a dated copy into the
// checkout of the 'dht' data branch. The workflow commits and pushes them; the
// site's refresh cycle ingests the latest file. A failed run changes nothing.
//
// Honesty rules, same as the site's: a peer count is a point-in-time estimate
// of peers announcing in the DHT, never a seeder census; v2-only hashes cannot
// be walked with a v1 DHT and are counted and skipped, not guessed; a lookup
// that times out records no value rather than zero; and estimates older than
// the freshness window are carried forward with their original timestamp, so
// the site can expire them instead of trusting stale numbers.
//
// Usage:
//   node estimate.mjs --out <dir> [--catalog <url-or-file>] [--limit N]
//                     [--concurrency N] [--budget-minutes N] [--fresh-hours N]
//
// Exit 0: the run finished or hit its budget with at least one measurement.
// Exit 1: nothing was measured (the workflow then pushes nothing).

import { readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import DHT from 'bittorrent-dht';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const outDir = arg('out', '.');
const catalog = arg('catalog', 'https://swarm.qcai.uk/api/catalog?export=1');
const limit = Number(arg('limit', 0)) || 0;
const concurrency = Math.max(1, Number(arg('concurrency', 100)) || 100);
const budgetMinutes = Math.max(1, Number(arg('budget-minutes', 240)) || 240);
const freshHours = Math.max(1, Number(arg('fresh-hours', 20)) || 20);
const lookupTimeoutMs = 30000;
const checkpointEvery = 500;

const latestPath = path.join(outDir, 'dht-latest.json');
const nowIso = () => new Date().toISOString();

async function loadCatalog(source) {
  let text;
  if (source.startsWith('http://') || source.startsWith('https://')) {
    const res = await fetch(source, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error(`catalogue fetch failed: ${res.status}`);
    text = await res.text();
  } else {
    text = await readFile(source, 'utf8');
  }
  const data = JSON.parse(text);
  const rows = Array.isArray(data.rows) ? data.rows : [];
  if (!rows.length) throw Error('catalogue export is empty');
  const hashes = new Set();
  let skippedV2 = 0;
  for (const row of rows) {
    const hash = String(row.hash || '').toLowerCase();
    if (/^[0-9a-f]{40}$/.test(hash)) hashes.add(hash);
    else if (/^[0-9a-f]{64}$/.test(hash)) skippedV2++;
  }
  return { hashes: [...hashes], skippedV2 };
}

function loadPrevious() {
  if (!existsSync(latestPath)) return null;
  try {
    const prev = JSON.parse(readFileSync(latestPath, 'utf8'));
    return prev && typeof prev.hashes === 'object' ? prev : null;
  } catch { return null; }
}

// One DHT walk: distinct peers that answered having the swarm. A timeout or an
// empty walk records the count it saw, which may be zero: unlike the site's
// tracker observations, zero peers answering in the DHT is itself a signal,
// and the timestamp records when it was measured. Peer events are dispatched
// through a single listener keyed by infohash, so concurrency never stacks
// one listener per walk.
const pending = new Map();
function onPeer(peer, infoHash) {
  const hex = infoHash.toString('hex');
  const collectors = pending.get(hex);
  if (collectors) for (const collect of collectors) collect(peer);
}
function lookupPeers(dht, hash) {
  return new Promise((resolve) => {
    const seen = new Set();
    let settled = false;
    const collect = (peer) => seen.add(`${peer.host || peer.address}:${peer.port}`);
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const collectors = pending.get(hash);
      if (collectors) { collectors.delete(collect); if (!collectors.size) pending.delete(hash); }
      resolve({ peers: seen.size, at: Date.now() });
    };
    const timer = setTimeout(finish, lookupTimeoutMs);
    const collectors = pending.get(hash) || new Set();
    collectors.add(collect);
    pending.set(hash, collectors);
    dht.lookup(Buffer.from(hash, 'hex'), finish);
  });
}

async function main() {
  const startedAt = Date.now();
  const deadline = startedAt + budgetMinutes * 60000;
  console.log(`DHT estimator starting ${nowIso()}; catalogue: ${catalog}`);
  const { hashes, skippedV2 } = await loadCatalog(catalog);
  const previous = loadPrevious();
  const freshWindow = freshHours * 3600000;
  const results = { ...(previous?.hashes || {}) };
  const todo = [];
  let fresh = 0;
  for (const hash of hashes) {
    const prior = results[hash];
    if (prior && Date.now() - prior.at < freshWindow) { fresh++; continue; }
    todo.push(hash);
  }
  if (limit > 0) todo.splice(limit);
  console.log(`${hashes.length} unique v1 hashes (${skippedV2} v2-only skipped), ${fresh} fresh carried forward, ${todo.length} to walk`);
  if (!todo.length && !Object.keys(results).length) {
    console.error('nothing to measure and nothing carried forward');
    process.exit(1);
  }

  const dht = new DHT({ bootstrap: true });
  dht.listen();
  dht.on('peer', onPeer);
  await new Promise((resolve) => dht.once('listening', resolve));
  console.log('DHT listening');

  let done = 0;
  let measured = 0;
  const total = todo.length;
  const writeCheckpoint = async (force = false) => {
    if (!force && done % checkpointEvery !== 0) return;
    const payload = { generatedAt: Date.now(), count: Object.keys(results).length, skippedV2, hashes: results };
    await writeFile(latestPath, JSON.stringify(payload));
  };

  async function worker() {
    for (;;) {
      const hash = todo.shift();
      if (!hash || Date.now() > deadline) return;
      try { const r = await lookupPeers(dht, hash); results[hash] = r; measured++; }
      catch { /* no value rather than a wrong one */ }
      done++;
      if (done % 100 === 0) console.log(`${done}/${total} walked, ${measured} measured, ${Math.round((Date.now() - startedAt) / 60000)} min elapsed`);
      await writeCheckpoint();
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, total)) }, worker));
  dht.destroy();

  const payload = { generatedAt: Date.now(), count: Object.keys(results).length, skippedV2, hashes: results };
  const json = JSON.stringify(payload);
  await writeFile(latestPath, json);
  const dated = path.join(outDir, `dht-${new Date().toISOString().slice(0, 10)}.json`);
  await writeFile(dated, json);
  // Keep a week of dated copies on the data branch; the latest file is the live one.
  const datedFiles = (await readdir(outDir)).filter((f) => /^dht-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  for (const old of datedFiles.slice(0, Math.max(0, datedFiles.length - 7))) {
    await rm(path.join(outDir, old));
  }
  console.log(`done ${nowIso()}: ${measured} walked this run, ${payload.count} total, ${Math.round((Date.now() - startedAt) / 60000)} min`);
}

main().catch((error) => { console.error(String(error)); process.exit(1); });
