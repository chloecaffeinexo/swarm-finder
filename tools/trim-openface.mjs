// Trim an OpenFace catalogue snapshot down to the fields Swarm Finder reads.
//
// OpenFace publishes a JSONL snapshot of about 73 MB, and most of that is the per-torrent file
// lists, which the site never uses. The snapshot is also slow to serve at times (about 70 KB/s on
// 12 December 2026), so it is mirrored on a schedule and trimmed here to keep the mirror small and
// quick to fetch. Run as:
//
//   node tools/trim-openface.mjs <input.jsonl> <output.jsonl>
import { readFileSync, writeFileSync, statSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: node tools/trim-openface.mjs <input.jsonl> <output.jsonl>');
  process.exit(2);
}

const keep = (m) => ({
  repo_id: m.repo_id,
  repo_type: m.repo_type,
  packing_version: m.packing_version,
  revision: m.revision,
  created_at: m.created_at,
  license: m.license,
  total_size_bytes: m.total_size_bytes,
  magnet_uri: m.magnet_uri,
  infohash_v1: m.infohash_v1,
  infohash_v2: m.infohash_v2,
  piece_length: m.piece_length,
  tier: m.tier,
});

const fetchedAt = Date.now();
const out = [];
let skipped = 0;
for (const line of readFileSync(input, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  let entry;
  try { entry = JSON.parse(line); } catch { skipped++; continue; }
  const m = entry.manifest || {};
  if (!m.repo_id) { skipped++; continue; }
  out.push(JSON.stringify({
    manifest: keep(m),
    fetchedAt,
    tracker_scraped_at: entry.tracker_scraped_at,
    seeder_count: entry.seeder_count ?? null,
    tracker_seeders: entry.tracker_seeders ?? null,
    tracker_leechers: entry.tracker_leechers ?? null,
    file_count: entry.file_count ?? (Array.isArray(m.files) ? m.files.length : null),
  }));
}

writeFileSync(output, out.join('\n') + '\n');
if (out.length === 0) {
  // An empty result almost always means the snapshot changed shape or served garbage, and
  // publishing it would blank the mirror that every search fetches first. Keep the previous
  // good mirror instead and let this failure stop the workflow.
  console.error('refusing to publish an empty mirror: 0 rows parsed');
  process.exit(1);
}
console.log(`rows: ${out.length}, skipped: ${skipped}, bytes: ${statSync(output).size}`);
