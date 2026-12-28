// Local feed publication for hosts without the Vercel Runtime Cache.
//
// On Vercel the refresh cycle publishes the three feeds into the Runtime Cache
// and endpoints/feed.js serves them from there. Anywhere else (the local dev
// server, or a mirror that runs this code without VERCEL) there is no cache and
// no refresh cycle, so nothing was ever published and every feed answered 503.
//
// This module publishes from the catalogue snapshot the app has already loaded
// (lib/store.mjs snapshot(): SWARM_SNAPSHOT or the public GitHub snapshot). It
// never collects from a source and never contacts the primary site. It keeps
// the publication rules of the refresh cycle:
//   - a snapshot under 26 hours old can be published using its observation time
//     when it is too old to build a fresh ranking;
//   - a snapshot is published once, when it is first seen, and the publication
//     keeps that time as its "updated", so repeated feed requests cannot keep a
//     snapshot looking freshly published;
//   - entry state is carried from the previous publication, so entry IDs stay
//     stable while an item remains listed;
//   - the endpoint refuses a publication 26 hours old or more.
// State is kept in memory and, when the directory is writable, in a JSON file
// so a restart does not renumber entries. SWARM_FEED_STATE overrides the path.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { snapshot } from './store.mjs';
import { feedSnapshot } from './feed-snapshot.mjs';

const NOT_SOURCE = ['worthsaving', 'hfmeta', 'family', 'pings'];
let memory = null;
let loadedFile = false;
let chain = Promise.resolve();

export function feedStatePath() {
  return process.env.SWARM_FEED_STATE || path.join(os.homedir(), '.cache', 'swarm-finder', 'published-feeds-v1.json');
}

export function snapshotTime(feeds) {
  const sites = Object.entries(feeds || {}).filter(([name]) => !NOT_SOURCE.includes(name));
  return Math.max(0, ...sites.map(([, f]) => Number(f?.fetchedAt) || 0));
}

function valid(value) {
  return value && typeof value === 'object' && Number.isFinite(value.updated) &&
    Number.isFinite(value.snapshotTime) && value.xml && value.json && value.state;
}

async function readStored(file) {
  if (loadedFile) return memory;
  loadedFile = true;
  try {
    const value = JSON.parse(await readFile(file, 'utf8'));
    if (valid(value) && (!memory || value.snapshotTime > memory.snapshotTime)) memory = value;
  } catch { /* No earlier local publication, or it cannot be read. */ }
  return memory;
}

async function writeStored(file, value) {
  memory = value;
  try {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    await writeFile(tmp, JSON.stringify(value));
    await rename(tmp, file);
  } catch { /* Read-only host: keep the publication in memory. */ }
}

async function publishFromLoadedSnapshot(now, load, file) {
  const stored = await readStored(file);
  let feeds = null;
  try { feeds = (await load())?.feeds || null; } catch { feeds = null; }
  if (feeds) {
    const time = snapshotTime(feeds);
    // Publish only a snapshot newer than the one already published. The same
    // snapshot is never republished, so its publication time does not move.
    if (time > 0 && (!stored || time > stored.snapshotTime)) {
      try {
        if (time > now + 60000 || now-time >= 26*3600000) throw Error('Snapshot too old');
        const publishedAt = now-time >= 3600000 ? time : now;
        const result = feedSnapshot(feeds, stored?.state || {}, publishedAt);
        const next = { snapshotTime: time, updated: publishedAt, state: result.state, xml: result.xml, json: result.json };
        await writeStored(file, next);
        return next;
      } catch { /* Too old, incomplete or invalid: keep the previous publication. */ }
    }
  }
  return stored;
}

// Returns the current local publication ({updated, state, xml, json}) or null.
// The caller applies the 26-hour staleness rule.
export function readLocalPublishedFeeds({ now = Date.now(), load = snapshot, file = feedStatePath() } = {}) {
  const run = chain.then(() => publishFromLoadedSnapshot(now, load, file));
  chain = run.catch(() => {});
  return run;
}

// Test helper: forget in-memory state as a process restart would.
export function resetLocalFeedMemory() { memory = null; loadedFile = false; chain = Promise.resolve(); }
