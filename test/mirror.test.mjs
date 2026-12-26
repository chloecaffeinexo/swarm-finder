import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { listing } from '../lib/catalog.mjs';
import { buildMirror, collectApprovedSourceFiles, extractModelRows, isExcludedSourcePath, safeUrl, validateFeedMap } from '../tools/build-mirror.mjs';

const NOW = Date.parse('2026-12-26T06:00:00Z');
const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
const H3 = 'c'.repeat(40);

function sampleFeeds() {
  return {
    openface: {
      fetchedAt: NOW - 10 * 60_000,
      attemptedAt: NOW - 10 * 60_000,
      failed: false,
      rows: [
        {
          site: 'openface',
          repo: 'acme/Model-7B-GGUF',
          title: 'Model 7B Q4_K_M',
          infohash: H1,
          magnet: `magnet:?xt=urn:btih:${H1}&dn=Model-7B`,
          quant: 'Q4_K_M',
          format: 'gguf',
          license: 'apache-2.0',
          sizeBytes: 4_500_000_000,
          seeders: 12,
          leechers: 2,
          observedAt: NOW - 10 * 60_000,
          url: 'https://openface.example/model-7b',
        },
        {
          site: 'openface',
          repo: 'acme/Model-7B-GGUF',
          title: 'Model 7B Q8_0',
          infohash: H2,
          magnet: `magnet:?xt=urn:btih:${H2}&dn=Model-7B-Q8`,
          quant: 'Q8_0',
          format: 'gguf',
          sizeBytes: 8_200_000_000,
          seeders: 3,
          leechers: 1,
          observedAt: NOW - 10 * 60_000,
        },
      ],
    },
    pirateface: {
      fetchedAt: NOW - 15 * 60_000,
      attemptedAt: NOW - 15 * 60_000,
      failed: false,
      rows: [
        // Duplicate infohash H1 reported by a second source: must fold into one swarm, not sum seeders.
        {
          site: 'pirateface',
          repo: 'acme/Model-7B-GGUF',
          title: 'Model 7B Q4_K_M',
          infohash: H1,
          magnet: `magnet:?xt=urn:btih:${H1}&dn=Model-7B`,
          seeders: 9,
          leechers: 1,
          listed: true,
          observedAt: NOW - 15 * 60_000,
          url: 'https://pirateface.example/model-7b',
        },
        // Metadata-only row with missing metadata and no magnet/hash
        {
          site: 'pirateface',
          repo: 'beta/Metadata-Only-3B',
          title: 'Metadata Only 3B',
          listed: true,
          observedAt: NOW - 15 * 60_000,
        },
      ],
    },
    nostrface: {
      // Stale and partial/failed source retaining an older row
      fetchedAt: NOW - 48 * 3600_000,
      attemptedAt: NOW - 10 * 60_000,
      failed: true,
      rows: [
        {
          site: 'nostrface',
          repo: 'gamma/Stale-Model-1B',
          title: 'Stale Model 1B',
          infohash: H3,
          magnet: `magnet:?xt=urn:btih:${H3}&dn=Stale-1B`,
          seeders: 4,
          observedAt: NOW - 48 * 3600_000,
        },
      ],
    },
    worthsaving: {
      fetchedAt: NOW - 20 * 60_000,
      rows: [
        { repo: 'acme/Model-7B-GGUF', section: 'historic', note: 'Reference open checkpoint' },
      ],
    },
  };
}

test('buildMirror produces offline HTML, owner pages, status.json, recovery.txt and matches live (repo, hash) grouping', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-mirror-'));
  try {
    const feeds = sampleFeeds();
    const gzPath = join(dir, 'catalog.json.gz');
    const outDir = join(dir, 'out');
    writeFileSync(gzPath, gzipSync(JSON.stringify(feeds)));

    const { status } = buildMirror(gzPath, outDir, {
      now: NOW,
      dumpMagnet: `magnet:?xt=urn:btih:${H1}&dn=swarmfinder-catalog-2026-12-26`,
    });

    // Compare grouped (repo, hash) pairs against live lib/catalog.mjs listing()
    const live = listing(extractModelRows(feeds), { all: true, sort: 'repo', dir: 'asc' }, NOW);
    const livePairs = new Set(
      live.items.flatMap(m => m.packs.map(p => `${m.repo.toLowerCase()}|${p.hash || ''}`)),
    );
    const indexHtml = readFileSync(join(outDir, 'index.html'), 'utf8');
    const jsonMatch = indexHtml.match(/<script id="swarm-data" type="application\/json">([\s\S]*?)<\/script>/);
    assert.ok(jsonMatch, 'embedded swarm-data script should exist');
    const embedded = JSON.parse(jsonMatch[1]);
    const mirrorPairs = new Set(
      embedded.models.flatMap(m => m.packs.map(p => `${m.repo.toLowerCase()}|${p.hash || ''}`)),
    );
    assert.deepEqual(mirrorPairs, livePairs);

    // Duplicate hash H1 must remain one pack with two separate source reports (12 and 9, never summed to 21)
    const acme = embedded.models.find(m => m.repo === 'acme/Model-7B-GGUF');
    assert.equal(acme.packCount, 2);
    const packH1 = acme.packs.find(p => p.hash === H1);
    assert.equal(packH1.sites.length, 2);
    assert.equal(packH1.seeders, 12);

    // Stale feed pack is marked stale
    const gamma = embedded.models.find(m => m.repo === 'gamma/Stale-Model-1B');
    assert.equal(gamma.packs[0].stale, true);

    // Missing metadata row is labelled metadata-only
    const beta = embedded.models.find(m => m.repo === 'beta/Metadata-Only-3B');
    assert.equal(beta.metadataOnly, true);
    assert.equal(beta.packs[0].metadataOnly, true);

    // Worth saving preserved when attributed input exists
    assert.equal(status.worthSavingIncluded, true);
    assert.match(indexHtml, /Pirate Face/);

    // No network calls or remote fonts/analytics in offline index.html
    assert.doesNotMatch(indexHtml, /\bfetch\s*\(/);
    assert.doesNotMatch(indexHtml, /fonts\.googleapis\.com|googletagmanager|analytics/i);

    // Script-free owner pages, status.json and recovery.txt exist and use relative paths
    const ownersIndex = readFileSync(join(outDir, 'owners', 'index.html'), 'utf8');
    assert.match(ownersIndex, /href="\.\/acme\.html"/);
    const acmePage = readFileSync(join(outDir, 'owners', 'acme.html'), 'utf8');
    assert.match(acmePage, /acme\/Model-7B-GGUF/);
    assert.match(acmePage, /Metadata-only|Open magnet/);

    const statusJson = JSON.parse(readFileSync(join(outDir, 'status.json'), 'utf8'));
    assert.equal(statusJson.models, live.total);
    assert.equal(statusJson.swarms, live.swarms);
    assert.ok(Array.isArray(statusJson.omittedFeatures) && statusJson.omittedFeatures.length >= 3);
    const nostrDetail = statusJson.sources.detail.find(d => d.site === 'nostrface');
    assert.equal(nostrDetail.retained, true);

    const recovery = readFileSync(join(outDir, 'recovery.txt'), 'utf8');
    assert.match(recovery, /https:\/\/swarm\.qcai\.uk/);
    assert.match(recovery, /swarmfinder-catalog-2026-12-26/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildMirror escapes hostile XSS text and strips javascript:/data: links', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-mirror-xss-'));
  try {
    const feeds = {
      openface: {
        fetchedAt: NOW - 5 * 60_000,
        rows: [
          {
            site: 'openface',
            repo: 'evil/<script>alert(1)</script>',
            title: '</script><img src=x onerror=alert(2)>',
            infohash: H1,
            magnet: 'javascript:alert(3)',
            url: 'data:text/html,<script>alert(4)</script>',
            seeders: 1,
            observedAt: NOW - 5 * 60_000,
          },
        ],
      },
    };
    const jsonPath = join(dir, 'hostile.json');
    const outDir = join(dir, 'out');
    writeFileSync(jsonPath, JSON.stringify(feeds));
    buildMirror(jsonPath, outDir, { now: NOW });

    const indexHtml = readFileSync(join(outDir, 'index.html'), 'utf8');
    assert.doesNotMatch(indexHtml, /<script>alert\(1\)<\/script>/);
    assert.doesNotMatch(indexHtml, /javascript:alert\(3\)/i);
    assert.doesNotMatch(indexHtml, /data:text\/html/i);

    const ownerPage = readFileSync(join(outDir, 'owners', 'evil.html'), 'utf8');
    assert.doesNotMatch(ownerPage, /<script>alert/i);
    assert.doesNotMatch(ownerPage, /onerror=alert/i);
    assert.doesNotMatch(ownerPage, /javascript:/i);
    assert.equal(safeUrl('javascript:alert(1)'), null);
    assert.equal(safeUrl('data:text/html,hi'), null);
    assert.ok(safeUrl(`magnet:?xt=urn:btih:${H1}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildMirror omits Worth saving when no attributed input exists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-mirror-nows-'));
  try {
    const feeds = sampleFeeds();
    delete feeds.worthsaving;
    const jsonPath = join(dir, 'feeds.json');
    const outDir = join(dir, 'out');
    writeFileSync(jsonPath, JSON.stringify(feeds));
    const { status } = buildMirror(jsonPath, outDir, { now: NOW });
    assert.equal(status.worthSavingIncluded, false);
    const indexHtml = readFileSync(join(outDir, 'index.html'), 'utf8');
    assert.doesNotMatch(indexHtml, /id="worth-heading"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildMirror rejects corrupt gzip, oversized expansion, public row exports, and keeps previous output intact on failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-mirror-err-'));
  try {
    // 1. Corrupt gzip
    const badGz = join(dir, 'bad.json.gz');
    writeFileSync(badGz, Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0xff]));
    assert.throws(() => buildMirror(badGz, join(dir, 'out1'), { now: NOW }), /decompress gzip/i);

    // 2. Oversized gzip expansion
    const bombPath = join(dir, 'bomb.json.gz');
    const huge = JSON.stringify({ openface: { fetchedAt: NOW, rows: [{ title: 'A'.repeat(200_000) }] } });
    writeFileSync(bombPath, gzipSync(huge));
    assert.throws(
      () => buildMirror(bombPath, join(dir, 'out2'), { now: NOW, maxExpandedBytes: 10_000 }),
      /decompress gzip|exceeds/i,
    );

    // 3. Rejects capped public row export
    assert.throws(() => validateFeedMap({ items: [{ repo: 'a/b' }], total: 1 }, NOW), /public row export/i);

    // 4. Staging protects existing output directory on incomplete build failure
    const goodPath = join(dir, 'good.json');
    writeFileSync(goodPath, JSON.stringify(sampleFeeds()));
    const outDir = join(dir, 'existing');
    buildMirror(goodPath, outDir, { now: NOW });
    const sentinel = join(outDir, 'index.html');
    const before = readFileSync(sentinel, 'utf8');
    assert.throws(
      () => buildMirror(goodPath, outDir, { now: NOW, failBeforeCommit: true }),
      /Simulated incomplete build/,
    );
    assert.equal(existsSync(sentinel), true);
    assert.equal(readFileSync(sentinel, 'utf8'), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tools/build-mirror.mjs CLI runs cleanly end-to-end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-mirror-cli-'));
  try {
    const gzPath = join(dir, 'in.json.gz');
    const outDir = join(dir, 'mirror');
    writeFileSync(gzPath, gzipSync(JSON.stringify(sampleFeeds())));
    const stdout = execFileSync(process.execPath, ['tools/build-mirror.mjs', gzPath, outDir], { encoding: 'utf8' });
    assert.match(stdout, /Built offline mirror/);
    assert.equal(existsSync(join(outDir, 'index.html')), true);
    assert.equal(existsSync(join(outDir, 'status.json')), true);
    assert.equal(existsSync(join(outDir, 'recovery.txt')), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildMirror --source-archive and --manifest emit verified public source bundle excluding private files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-mirror-archive-'));
  try {
    // Verify synthetic repo with private files excludes every private/untracked path
    const fakeRepo = join(dir, 'repo');
    mkdirSync(join(fakeRepo, 'lib'), { recursive: true });
    mkdirSync(join(fakeRepo, 'tools'), { recursive: true });
    mkdirSync(join(fakeRepo, 'public'), { recursive: true });
    mkdirSync(join(fakeRepo, 'docs'), { recursive: true });
    mkdirSync(join(fakeRepo, 'Backups'), { recursive: true });
    mkdirSync(join(fakeRepo, '.git'), { recursive: true });

    writeFileSync(join(fakeRepo, 'package.json'), '{"name":"swarm-finder"}\n');
    writeFileSync(join(fakeRepo, 'README.md'), '# Swarm Finder\n');
    writeFileSync(join(fakeRepo, 'lib', 'catalog.mjs'), 'export const ok = 1;\n');
    writeFileSync(join(fakeRepo, 'tools', 'build-mirror.mjs'), '// ok\n');
    writeFileSync(join(fakeRepo, 'tools', 'publish-mirror.mjs'), '// ok\n');
    writeFileSync(join(fakeRepo, 'public', 'origin.json'), '{}\n');
    writeFileSync(join(fakeRepo, 'docs', 'continuity.md'), '# Continuity\n');

    // Private files that must never enter source-archive.json.gz
    writeFileSync(join(fakeRepo, 'HANDOFF.md'), 'private handoff');
    writeFileSync(join(fakeRepo, 'ROADMAP.md'), 'private roadmap');
    writeFileSync(join(fakeRepo, 'ROADMAP-GROK.md'), 'private roadmap');
    writeFileSync(join(fakeRepo, 'AUDIT-2026-12-25.md'), 'private audit');
    writeFileSync(join(fakeRepo, 'feedback-grok-20261218.md'), 'private feedback');
    writeFileSync(join(fakeRepo, 'Backups', 'secret.tar'), 'backup');
    writeFileSync(join(fakeRepo, 'tools', 'views.mjs'), '// old views');
    writeFileSync(join(fakeRepo, '.env'), 'SECRET=123');
    writeFileSync(join(fakeRepo, '.git', 'HEAD'), 'ref: refs/heads/main');

    const collected = collectApprovedSourceFiles(fakeRepo);
    assert.ok(collected.includes('package.json'));
    assert.ok(collected.includes('lib/catalog.mjs'));
    assert.ok(collected.includes('tools/build-mirror.mjs'));
    assert.ok(collected.includes('docs/continuity.md'));
    for (const forbidden of [
      'HANDOFF.md',
      'ROADMAP.md',
      'ROADMAP-GROK.md',
      'AUDIT-2026-12-25.md',
      'feedback-grok-20261218.md',
      'Backups/secret.tar',
      'tools/views.mjs',
      '.env',
      '.git/HEAD',
    ]) {
      assert.equal(collected.includes(forbidden), false, `Private file leaked: ${forbidden}`);
      assert.equal(isExcludedSourcePath(forbidden), true);
    }

    // Build against the real repository root and verify archive + manifest
    const gzPath = join(dir, 'catalog.json.gz');
    const outDir = join(dir, 'mirror-out');
    writeFileSync(gzPath, gzipSync(JSON.stringify(sampleFeeds())));

    const { sourceArchive, manifest } = buildMirror(gzPath, outDir, {
      now: NOW,
      sourceArchive: true,
      manifest: true,
      sequence: 4,
    });

    assert.ok(sourceArchive && sourceArchive.fileCount > 5);
    assert.equal(existsSync(join(outDir, 'source-archive.json.gz')), true);
    assert.equal(existsSync(join(outDir, 'release-manifest.json')), true);

    const unpacked = JSON.parse(gunzipSync(readFileSync(join(outDir, 'source-archive.json.gz'))).toString('utf8'));
    assert.equal(unpacked.schema, 'swarm-finder-source-archive/v1');
    const paths = unpacked.files.map(f => f.path);
    assert.ok(paths.includes('package.json'));
    assert.ok(paths.includes('tools/build-mirror.mjs'));
    assert.ok(paths.includes('tools/verify-release.mjs'));
    assert.ok(paths.includes('tools/publish-mirror.mjs'));
    assert.ok(paths.includes('docs/provenance.md'));
    assert.ok(paths.includes('docs/mirroring.md'));
    assert.ok(paths.includes('docs/continuity.md'));
    assert.equal(paths.some(p => /ROADMAP|AUDIT-|feedback-|HANDOFF|Backups|tools\/views\.mjs|\.env/i.test(p)), false);

    const savedManifest = JSON.parse(readFileSync(join(outDir, 'release-manifest.json'), 'utf8'));
    assert.equal(savedManifest.sequence, 4);
    assert.equal(savedManifest.origin, 'https://swarm.qcai.uk');
    assert.ok(savedManifest.catalogue.sha256 && savedManifest.catalogue.bytes > 0);
    assert.ok(savedManifest.files['index.html']);
    assert.ok(savedManifest.files['status.json']);
    assert.ok(savedManifest.files['recovery.txt']);
    assert.ok(savedManifest.files['owners/index.html']);
    assert.ok(savedManifest.files['source-archive.json.gz']);
    assert.equal(savedManifest.files['source-archive.json.gz'].sha256, manifest.files['source-archive.json.gz'].sha256);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
