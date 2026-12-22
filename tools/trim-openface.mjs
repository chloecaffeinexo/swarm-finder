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
  // Safety fields (fix 12, 21 December 2026 audit): OpenFace publishes whether
  // a pack contains Python code and its attestation and witness counts. The
  // site shows these as warnings and positive signals on the model page. The
  // per-file lists and the free-form security object stay out of the mirror
  // so it stays small; only the flags and counts travel.
  has_python_code: m.has_python_code ?? null,
  python_files: Array.isArray(m.python_files) ? m.python_files.length : (m.python_files ?? null),
  attestations: Array.isArray(m.attestations) ? m.attestations.length : (m.attestations ?? null),
  verified_witnesses: Array.isArray(m.verified_witnesses) ? m.verified_witnesses.length : (m.verified_witnesses ?? null),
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
