import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { buildMirror } from '../tools/build-mirror.mjs';
import {
  LABELS,
  buildFileManifest,
  signPayload,
  verifyRelease,
} from '../lib/provenance.mjs';

const NOW = Date.parse('2026-12-26T12:00:00Z');

function genEd25519() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function makeFixture(dir) {
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Swarm Finder</title>', 'utf8');
  writeFileSync(join(dir, 'status.json'), '{"models":10,"swarms":15}\n', 'utf8');
  const rootKey = genEd25519();
  const releaseKey = genEd25519();
  const contKey = genEd25519();

  const root = {
    project: 'Swarm Finder',
    canonicalOrigin: 'https://swarm.qcai.uk',
    minSequence: 1,
    minReleaseSequence: 1,
    rootKeys: [
      { id: 'root-1', publicKeyPem: rootKey.publicKeyPem, status: 'active', scopes: ['origin-statement'] },
    ],
    knownContinuations: [
      { id: 'fork-1', publicKeyPem: contKey.publicKeyPem, status: 'active', scopes: ['release-manifest'] },
    ],
    revokedKeyIds: [],
  };

  const statementPayload = {
    project: 'Swarm Finder',
    canonicalOrigin: 'https://swarm.qcai.uk',
    officialMirrors: [
      { origin: 'https://swarmfinder.xyz', operator: 'Chloe', role: 'official-mirror' },
      { origin: 'swarmfinder.web3', operator: 'Chloe', role: 'official-mirror' },
    ],
    sequence: 2,
    issuedAt: '2026-12-26T00:00:00Z',
    expiresAt: '2027-06-26T00:00:00Z',
    authorisedKeys: [
      {
        id: 'rel-1',
        publicKeyPem: releaseKey.publicKeyPem,
        status: 'active',
        scopes: ['release-manifest'],
        expiresAt: '2027-06-26T00:00:00Z',
      },
    ],
  };

  const files = buildFileManifest(dir, ['index.html', 'status.json']);
  const manifestPayload = {
    version: 1,
    sequence: 5,
    publisher: 'Swarm Finder',
    publishedAt: '2026-12-26T06:00:00Z',
    expiresAt: '2027-01-26T06:00:00Z',
    parentReleaseDigest: '0'.repeat(64),
    codeChanged: false,
    dataChanged: false,
    files,
  };

  return {
    rootKey,
    releaseKey,
    contKey,
    root,
    statementPayload,
    statementEnv: signPayload(statementPayload, rootKey.privateKeyPem, 'root-1'),
    manifestPayload,
    manifestEnv: signPayload(manifestPayload, releaseKey.privateKeyPem, 'rel-1'),
  };
}

test('classifies Original Swarm Finder, Official mirror, Independent mirror, and Independent continuation or fork', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-prov-'));
  try {
    const fx = makeFixture(dir);

    // 1. Original Swarm Finder
    const orig = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv],
      manifestEnvelope: fx.manifestEnv,
      dir,
      origin: 'https://swarm.qcai.uk',
      now: NOW,
    });
    assert.equal(orig.label, LABELS.ORIGINAL);
    assert.equal(orig.trustedForNewPublication, true);
    assert.equal(orig.data.status, 'verified-original');
    assert.equal(orig.code.status, 'verified-original');
    assert.equal(orig.address.matchesCanonical, true);

    // 2. Official mirror (HTTPS and Web3)
    const official = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv],
      manifestEnvelope: fx.manifestEnv,
      dir,
      origin: 'https://swarmfinder.xyz',
      now: NOW,
    });
    assert.equal(official.label, LABELS.OFFICIAL_MIRROR);
    assert.equal(official.trustedForNewPublication, true);
    assert.equal(official.address.matchesOfficialMirror, true);

    const officialWeb3 = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv],
      manifestEnvelope: fx.manifestEnv,
      dir,
      origin: 'swarmfinder.web3',
      now: NOW,
    });
    assert.equal(officialWeb3.label, LABELS.OFFICIAL_MIRROR);

    // 3. Independent mirror (copied pages on a different host)
    const indep = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv],
      manifestEnvelope: fx.manifestEnv,
      dir,
      origin: 'https://mirror.community.example',
      now: NOW,
    });
    assert.equal(indep.label, LABELS.INDEPENDENT_MIRROR);
    assert.equal(indep.trustedForNewPublication, true);
    assert.equal(indep.data.publisher, 'Swarm Finder');
    assert.equal(indep.address.role, 'independent-host');

    // 4. Independent continuation or fork
    const forkManifest = signPayload(
      { ...fx.manifestPayload, publisher: 'Community Fork', codeChanged: true, dataChanged: true },
      fx.contKey.privateKeyPem,
      'fork-1',
    );
    const fork = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv],
      manifestEnvelope: forkManifest,
      dir,
      origin: 'https://fork.example',
      now: NOW,
    });
    assert.equal(fork.label, LABELS.CONTINUATION);
    assert.equal(fork.code.modified, true);
    assert.equal(fork.data.status, 'independent-data');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('detects modified bytes and ignores forged labels', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-prov-tamper-'));
  try {
    const fx = makeFixture(dir);

    // Forged label claiming Original Swarm Finder on an independent host
    const forgedManifest = signPayload(
      { ...fx.manifestPayload, claimedLabel: LABELS.ORIGINAL },
      fx.releaseKey.privateKeyPem,
      'rel-1',
    );
    const forgedRes = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv],
      manifestEnvelope: forgedManifest,
      dir,
      origin: 'https://fake-original.example',
      now: NOW,
    });
    assert.equal(forgedRes.label, LABELS.INDEPENDENT_MIRROR);
    assert.ok(forgedRes.warnings.some(w => /ignored/i.test(w)));

    // Modified bytes fail closed
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Tampered</title>', 'utf8');
    const tampered = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv],
      manifestEnvelope: fx.manifestEnv,
      dir,
      origin: 'https://swarm.qcai.uk',
      now: NOW,
    });
    assert.equal(tampered.label, LABELS.UNVERIFIED);
    assert.equal(tampered.trustedForNewPublication, false);
    assert.equal(tampered.data.status, 'tampered');
    assert.ok(tampered.errors.some(e => /Modified bytes/i.test(e)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fails closed on revoked keys, rollback, expiry (keeping historical inspectable), key rotation, and conflicting statements', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-prov-edge-'));
  try {
    const fx = makeFixture(dir);

    // 1. Revoked release key
    const revokedRoot = { ...fx.root, revokedKeyIds: ['rel-1'] };
    const revRes = verifyRelease({
      root: revokedRoot,
      statements: [fx.statementEnv],
      manifestEnvelope: fx.manifestEnv,
      dir,
      origin: 'https://swarm.qcai.uk',
      now: NOW,
    });
    assert.equal(revRes.label, LABELS.UNVERIFIED);
    assert.equal(revRes.trustedForNewPublication, false);
    assert.ok(revRes.errors.some(e => /revoked/i.test(e)));

    // 2. Rollback (lower sequence than minSequence / minReleaseSequence)
    const rollbackRoot = { ...fx.root, minSequence: 10 };
    const rbRes = verifyRelease({
      root: rollbackRoot,
      statements: [fx.statementEnv],
      manifestEnvelope: fx.manifestEnv,
      dir,
      origin: 'https://swarm.qcai.uk',
      now: NOW,
    });
    assert.equal(rbRes.label, LABELS.UNVERIFIED);
    assert.ok(rbRes.errors.some(e => /rollback/i.test(e)));

    // 3. Expiry fails closed for new publication, but keeps dated historical read inspectable
    const futureNow = Date.parse('2028-01-01T00:00:00Z');
    const expRes = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv],
      manifestEnvelope: fx.manifestEnv,
      dir,
      origin: 'https://swarm.qcai.uk',
      now: futureNow,
    });
    assert.equal(expRes.label, LABELS.UNVERIFIED);
    assert.equal(expRes.trustedForNewPublication, false);
    assert.equal(expRes.historicalInspectable, true);
    assert.equal(expRes.freshness.status, 'expired-historical');

    // 4. Key rotation: old rel-1 marked revoked, new rel-2 authorised in sequence 3
    const rel2 = genEd25519();
    const rotatedStatement = signPayload(
      {
        ...fx.statementPayload,
        sequence: 3,
        authorisedKeys: [
          { id: 'rel-1', publicKeyPem: fx.releaseKey.publicKeyPem, status: 'revoked', scopes: ['release-manifest'] },
          { id: 'rel-2', publicKeyPem: rel2.publicKeyPem, status: 'active', scopes: ['release-manifest'], expiresAt: '2027-06-26T00:00:00Z' },
        ],
      },
      fx.rootKey.privateKeyPem,
      'root-1',
    );
    const manifestRel2 = signPayload(fx.manifestPayload, rel2.privateKeyPem, 'rel-2');
    const rotGood = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv, rotatedStatement],
      manifestEnvelope: manifestRel2,
      dir,
      origin: 'https://swarm.qcai.uk',
      now: NOW,
    });
    assert.equal(rotGood.label, LABELS.ORIGINAL);
    assert.equal(rotGood.trustedForNewPublication, true);

    const rotOldRejected = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv, rotatedStatement],
      manifestEnvelope: fx.manifestEnv,
      dir,
      origin: 'https://swarm.qcai.uk',
      now: NOW,
    });
    assert.equal(rotOldRejected.label, LABELS.UNVERIFIED);

    // 5. Conflicting statements at same sequence
    const conflictStatement = signPayload(
      { ...fx.statementPayload, officialMirrors: [] },
      fx.rootKey.privateKeyPem,
      'root-1',
    );
    const confRes = verifyRelease({
      root: fx.root,
      statements: [fx.statementEnv, conflictStatement],
      manifestEnvelope: fx.manifestEnv,
      dir,
      origin: 'https://swarm.qcai.uk',
      now: NOW,
    });
    assert.equal(confRes.label, LABELS.UNVERIFIED);
    assert.ok(confRes.errors.some(e => /Conflicting origin statements/i.test(e)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('public/origin.json is explicitly marked unsigned and verify-release.mjs CLI runs cleanly', () => {
  const pubOrigin = JSON.parse(readFileSync('public/origin.json', 'utf8'));
  assert.equal(pubOrigin.canonicalOrigin, 'https://swarm.qcai.uk');
  assert.equal(pubOrigin.signatureStatus, 'unsigned');

  const dir = mkdtempSync(join(tmpdir(), 'sf-prov-cli-'));
  try {
    const fx = makeFixture(dir);
    writeFileSync(join(dir, 'root.json'), JSON.stringify(fx.root));
    writeFileSync(join(dir, 'origin.json'), JSON.stringify(fx.statementEnv));
    writeFileSync(join(dir, 'release-manifest.json'), JSON.stringify(fx.manifestEnv));

    const out = execFileSync(
      process.execPath,
      [
        'tools/verify-release.mjs',
        '--root', join(dir, 'root.json'),
        '--dir', dir,
        '--origin', 'https://swarm.qcai.uk',
        '--now', '2026-12-26T12:00:00Z',
        '--json',
      ],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(out);
    assert.equal(parsed.label, LABELS.ORIGINAL);
    assert.equal(parsed.trustedForNewPublication, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mirror built by tools/build-mirror.mjs verifies end-to-end through lib/provenance.mjs and tools/verify-release.mjs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-prov-e2e-'));
  try {
    const H1 = 'd'.repeat(40);
    const feeds = {
      openface: {
        fetchedAt: NOW - 600_000,
        attemptedAt: NOW - 600_000,
        failed: false,
        rows: [
          {
            site: 'openface',
            repo: 'acme/Provenance-7B-GGUF',
            title: 'Provenance 7B Q4_K_M',
            infohash: H1,
            magnet: `magnet:?xt=urn:btih:${H1}&dn=Provenance-7B`,
            quant: 'Q4_K_M',
            format: 'gguf',
            sizeBytes: 4_200_000_000,
            seeders: 8,
            leechers: 1,
            observedAt: NOW - 600_000,
          },
        ],
      },
    };
    const gzPath = join(dir, 'catalog.json.gz');
    const outDir = join(dir, 'mirror-out');
    writeFileSync(gzPath, gzipSync(JSON.stringify(feeds)));

    const { manifest } = buildMirror(gzPath, outDir, {
      now: NOW - 300_000,
      origin: 'https://swarm.qcai.uk',
      sourceArchive: true,
      manifest: true,
      sequence: 7,
    });

    const rootKey = genEd25519();
    const releaseKey = genEd25519();
    const root = {
      project: 'Swarm Finder',
      canonicalOrigin: 'https://swarm.qcai.uk',
      minSequence: 1,
      minReleaseSequence: 1,
      rootKeys: [
        { id: 'root-e2e', publicKeyPem: rootKey.publicKeyPem, status: 'active', scopes: ['origin-statement'] },
      ],
      knownContinuations: [],
      revokedKeyIds: [],
    };
    const statementEnv = signPayload(
      {
        project: 'Swarm Finder',
        canonicalOrigin: 'https://swarm.qcai.uk',
        officialMirrors: [{ origin: 'https://swarmfinder.xyz', operator: 'Chloe', role: 'official-mirror' }],
        sequence: 1,
        issuedAt: '2026-12-26T00:00:00Z',
        expiresAt: '2027-06-26T00:00:00Z',
        authorisedKeys: [
          {
            id: 'rel-e2e',
            publicKeyPem: releaseKey.publicKeyPem,
            status: 'active',
            scopes: ['release-manifest'],
            expiresAt: '2027-06-26T00:00:00Z',
          },
        ],
      },
      rootKey.privateKeyPem,
      'root-e2e',
    );

    const signedManifest = signPayload(manifest, releaseKey.privateKeyPem, 'rel-e2e');
    writeFileSync(join(outDir, 'origin.json'), JSON.stringify(statementEnv, null, 2));
    writeFileSync(join(outDir, 'release-manifest.json'), JSON.stringify(signedManifest, null, 2));
    writeFileSync(join(dir, 'trusted-root.json'), JSON.stringify(root, null, 2));

    // 1. Verify via library at canonical origin -> Original Swarm Finder
    const orig = verifyRelease({
      root,
      statements: [statementEnv],
      manifestEnvelope: signedManifest,
      dir: outDir,
      origin: 'https://swarm.qcai.uk',
      now: NOW,
    });
    assert.equal(orig.label, LABELS.ORIGINAL);
    assert.equal(orig.trustedForNewPublication, true);
    assert.equal(orig.errors.length, 0);

    // 2. Verify via CLI at an independent host -> Independent mirror
    const cliOut = execFileSync(
      process.execPath,
      [
        'tools/verify-release.mjs',
        '--root', join(dir, 'trusted-root.json'),
        '--dir', outDir,
        '--origin', 'https://mirror.example.org',
        '--now', '2026-12-26T12:00:00Z',
        '--json',
      ],
      { encoding: 'utf8' },
    );
    const cliParsed = JSON.parse(cliOut);
    assert.equal(cliParsed.label, LABELS.INDEPENDENT_MIRROR);
    assert.equal(cliParsed.trustedForNewPublication, true);

    // 3. Tampering with source-archive.json.gz fails closed
    writeFileSync(join(outDir, 'source-archive.json.gz'), Buffer.from('tampered-bytes'));
    const tampered = verifyRelease({
      root,
      statements: [statementEnv],
      manifestEnvelope: signedManifest,
      dir: outDir,
      origin: 'https://swarm.qcai.uk',
      now: NOW,
    });
    assert.equal(tampered.label, LABELS.UNVERIFIED);
    assert.equal(tampered.trustedForNewPublication, false);
    assert.ok(tampered.errors.some(e => /source-archive\.json\.gz/.test(e)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
