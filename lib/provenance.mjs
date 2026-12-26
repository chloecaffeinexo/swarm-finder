// Signed release provenance verification for Swarm Finder.
// Uses Node built-in crypto (Ed25519 + SHA-256) with zero external dependencies.
// Separates data publisher, code integrity, freshness, and host address.
import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const LABELS = {
  ORIGINAL: 'Original Swarm Finder',
  OFFICIAL_MIRROR: 'Official mirror',
  INDEPENDENT_MIRROR: 'Independent mirror',
  CONTINUATION: 'Independent continuation or fork',
  UNVERIFIED: 'Unverified or historical',
};

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function keyFingerprint(publicKeyPem) {
  const der = createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  return sha256Hex(der);
}

export function normaliseOrigin(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Support Web3 aliases such as "swarmfinder.web3" alongside full HTTP(S) origins.
  if (/^[a-z0-9-]+\.[a-z0-9.-]+$/i.test(trimmed) && !trimmed.includes('://')) {
    return trimmed.toLowerCase().replace(/\.+$/, '');
  }
  try {
    const u = new URL(trimmed);
    if (!['https:', 'http:'].includes(u.protocol)) return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function signPayload(payloadObj, privateKeyPem, keyId) {
  const payload = Buffer.from(canonicalJson(payloadObj), 'utf8').toString('base64');
  const signature = sign(null, Buffer.from(payload, 'base64'), privateKeyPem).toString('base64');
  return { keyId, algorithm: 'ed25519', payload, signature };
}

function verifyEd25519(envelope, publicKeyPem) {
  if (!envelope || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') {
    return { ok: false, reason: 'Missing payload or signature in envelope.' };
  }
  if (!publicKeyPem) {
    return { ok: false, reason: 'Public key PEM is missing.' };
  }
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') {
      return { ok: false, reason: 'Public key is not Ed25519.' };
    }
    const payloadBuf = Buffer.from(envelope.payload, 'base64');
    const sigBuf = Buffer.from(envelope.signature, 'base64');
    const valid = verify(null, payloadBuf, key, sigBuf);
    if (!valid) return { ok: false, reason: 'Ed25519 signature verification failed.' };
    return { ok: true, payloadBuf, data: JSON.parse(payloadBuf.toString('utf8')) };
  } catch (err) {
    return { ok: false, reason: `Signature verification error: ${err.message}` };
  }
}

function parseTime(iso) {
  if (typeof iso !== 'string') return NaN;
  return Date.parse(iso);
}

function isKeyRevoked(keyObj, revokedSet) {
  if (!keyObj) return true;
  if (keyObj.status === 'revoked') return true;
  if (revokedSet.has(keyObj.id)) return true;
  if (keyObj.publicKeyPem) {
    try {
      if (revokedSet.has(keyFingerprint(keyObj.publicKeyPem))) return true;
    } catch {
      return true;
    }
  }
  return false;
}

export function buildFileManifest(dir, relPaths) {
  const files = {};
  for (const rel of relPaths) {
    const full = join(resolve(dir), rel);
    const buf = readFileSync(full);
    files[rel] = { sha256: sha256Hex(buf), bytes: buf.length };
  }
  return files;
}

export function verifyOriginStatements({ root, statements = [], now = Date.now() }) {
  const errors = [];
  const warnings = [];
  const revokedSet = new Set(Array.isArray(root?.revokedKeyIds) ? root.revokedKeyIds : []);
  const rootKeys = new Map();
  for (const k of Array.isArray(root?.rootKeys) ? root.rootKeys : []) {
    if (k && k.id) rootKeys.set(k.id, k);
  }

  if (!statements.length) {
    errors.push('No signed origin statement supplied.');
    return { ok: false, expired: false, statement: null, errors, warnings, revokedSet };
  }

  const verified = [];
  for (const env of statements) {
    if (!env || env.signatureStatus === 'unsigned' || (!env.signature && !env.payload)) {
      errors.push('Origin statement is unsigned.');
      continue;
    }
    const key = rootKeys.get(env.keyId);
    if (!key) {
      errors.push(`Origin statement signer "${env.keyId || 'unknown'}" is not in the trusted root.`);
      continue;
    }
    if (isKeyRevoked(key, revokedSet)) {
      errors.push(`Origin statement signer "${key.id}" is revoked.`);
      continue;
    }
    if (Array.isArray(key.scopes) && !key.scopes.includes('origin-statement')) {
      errors.push(`Key "${key.id}" does not have origin-statement scope.`);
      continue;
    }
    const check = verifyEd25519(env, key.publicKeyPem);
    if (!check.ok) {
      errors.push(`Origin statement signature invalid: ${check.reason}`);
      continue;
    }
    const data = check.data;
    const digest = sha256Hex(check.payloadBuf);
    const issuedMs = parseTime(data.issuedAt);
    const expiresMs = parseTime(data.expiresAt);
    if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs) || expiresMs <= issuedMs) {
      errors.push('Origin statement has invalid issuedAt/expiresAt timestamps.');
      continue;
    }
    if (typeof data.sequence !== 'number' || !Number.isInteger(data.sequence) || data.sequence < 1) {
      errors.push('Origin statement has invalid sequence number.');
      continue;
    }
    if (typeof root?.minSequence === 'number' && data.sequence < root.minSequence) {
      errors.push(`Origin statement rollback detected (sequence ${data.sequence} < minSequence ${root.minSequence}).`);
      continue;
    }
    if (root?.canonicalOrigin && normaliseOrigin(data.canonicalOrigin) !== normaliseOrigin(root.canonicalOrigin)) {
      errors.push(`Origin statement canonicalOrigin "${data.canonicalOrigin}" conflicts with trusted root "${root.canonicalOrigin}".`);
      continue;
    }
    verified.push({ data, digest, issuedMs, expiresMs, keyId: key.id });
  }

  if (!verified.length) {
    return { ok: false, expired: false, statement: null, errors, warnings, revokedSet };
  }

  // Detect conflicting statements: same sequence with different digests, or conflicting canonicalOrigin.
  const bySeq = new Map();
  for (const v of verified) {
    if (bySeq.has(v.data.sequence) && bySeq.get(v.data.sequence).digest !== v.digest) {
      errors.push(`Conflicting origin statements detected for sequence ${v.data.sequence}.`);
      return { ok: false, expired: false, statement: null, errors, warnings, revokedSet };
    }
    bySeq.set(v.data.sequence, v);
  }

  verified.sort((a, b) => b.data.sequence - a.data.sequence);
  const latest = verified[0];
  let expired = false;
  if (now > latest.expiresMs) {
    expired = true;
    warnings.push(`Origin statement expired at ${latest.data.expiresAt}.`);
  }
  if (now < latest.issuedMs) {
    errors.push(`Origin statement is not yet valid (issuedAt ${latest.data.issuedAt}).`);
    return { ok: false, expired: false, statement: latest.data, errors, warnings, revokedSet };
  }

  // Collect any revoked keys declared in the verified origin statement.
  for (const k of Array.isArray(latest.data.authorisedKeys) ? latest.data.authorisedKeys : []) {
    if (k?.status === 'revoked' && k.id) revokedSet.add(k.id);
  }

  return {
    ok: errors.length === 0,
    expired,
    statement: latest.data,
    statementDigest: latest.digest,
    errors,
    warnings,
    revokedSet,
  };
}

export function verifyRelease({ root, statements = [], manifestEnvelope, dir, origin, now = Date.now() }) {
  const errors = [];
  const warnings = [];
  const normOrigin = normaliseOrigin(origin);
  if (!normOrigin) {
    errors.push(`Invalid --origin value: ${origin}`);
  }

  const originCheck = verifyOriginStatements({ root, statements, now });
  errors.push(...originCheck.errors);
  warnings.push(...originCheck.warnings);

  const revokedSet = originCheck.revokedSet || new Set();
  const statement = originCheck.statement;

  // Gather authorised release keys (from verified statement + root) and continuation keys.
  const authorisedReleaseKeys = new Map();
  const continuationKeys = new Map();
  for (const k of Array.isArray(root?.rootKeys) ? root.rootKeys : []) {
    if (k?.id && (!Array.isArray(k.scopes) || k.scopes.includes('release-manifest'))) {
      authorisedReleaseKeys.set(k.id, k);
    }
  }
  if (statement && Array.isArray(statement.authorisedKeys)) {
    for (const k of statement.authorisedKeys) {
      if (k?.id && (!Array.isArray(k.scopes) || k.scopes.includes('release-manifest'))) {
        authorisedReleaseKeys.set(k.id, k);
      }
    }
  }
  for (const k of Array.isArray(root?.knownContinuations) ? root.knownContinuations : []) {
    if (k?.id) continuationKeys.set(k.id, k);
  }

  let manifest = null;
  let manifestSigValid = false;
  let signerType = 'unknown'; // 'original' | 'continuation' | 'unknown'
  let releaseExpired = false;
  let digestsMatch = false;
  const tamperedFiles = [];
  const missingFiles = [];

  if (!manifestEnvelope || (!manifestEnvelope.payload && !manifestEnvelope.signature)) {
    errors.push('Missing signed release manifest.');
  } else {
    const keyId = manifestEnvelope.keyId;
    let signerKey = authorisedReleaseKeys.get(keyId);
    if (signerKey) {
      signerType = 'original';
    } else if (continuationKeys.has(keyId)) {
      signerKey = continuationKeys.get(keyId);
      signerType = 'continuation';
    }

    if (!signerKey) {
      errors.push(`Release signer "${keyId || 'unknown'}" is not authorised.`);
    } else if (isKeyRevoked(signerKey, revokedSet)) {
      errors.push(`Release signer "${signerKey.id}" is revoked.`);
    } else {
      const keyExp = signerKey.expiresAt ? parseTime(signerKey.expiresAt) : Infinity;
      const check = verifyEd25519(manifestEnvelope, signerKey.publicKeyPem);
      if (!check.ok) {
        errors.push(`Release manifest signature invalid: ${check.reason}`);
      } else {
        manifest = check.data;
        manifestSigValid = true;

        const pubMs = parseTime(manifest.publishedAt);
        const expMs = parseTime(manifest.expiresAt);
        if (!Number.isFinite(pubMs) || !Number.isFinite(expMs) || expMs <= pubMs) {
          errors.push('Release manifest has invalid publishedAt/expiresAt timestamps.');
        } else {
          if (now > expMs) {
            releaseExpired = true;
            warnings.push(`Release manifest expired at ${manifest.expiresAt}.`);
          }
          if (Number.isFinite(keyExp) && now > keyExp) {
            releaseExpired = true;
            warnings.push(`Release signing key "${signerKey.id}" expired at ${signerKey.expiresAt}.`);
          }
          if (now < pubMs) {
            errors.push(`Release manifest publishedAt (${manifest.publishedAt}) is in the future.`);
          }
        }

        if (typeof manifest.sequence !== 'number' || !Number.isInteger(manifest.sequence) || manifest.sequence < 1) {
          errors.push('Release manifest has invalid sequence number.');
        } else if (typeof root?.minReleaseSequence === 'number' && manifest.sequence < root.minReleaseSequence) {
          errors.push(`Release rollback detected (sequence ${manifest.sequence} < minReleaseSequence ${root.minReleaseSequence}).`);
        }

        // Verify exact SHA-256 digests and byte lengths for every listed file.
        if (!manifest.files || typeof manifest.files !== 'object' || Object.keys(manifest.files).length === 0) {
          errors.push('Release manifest contains no file digests.');
        } else {
          const baseDir = resolve(dir);
          for (const [relPath, expected] of Object.entries(manifest.files)) {
            if (relPath.includes('..') || relPath.startsWith('/')) {
              errors.push(`Unsafe file path in release manifest: ${relPath}`);
              continue;
            }
            const fullPath = join(baseDir, relPath);
            if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
              missingFiles.push(relPath);
              continue;
            }
            const buf = readFileSync(fullPath);
            const actualHash = sha256Hex(buf);
            if (actualHash !== expected.sha256 || (typeof expected.bytes === 'number' && buf.length !== expected.bytes)) {
              tamperedFiles.push(relPath);
            }
          }
          if (missingFiles.length) errors.push(`Missing release files: ${missingFiles.join(', ')}`);
          if (tamperedFiles.length) errors.push(`Modified bytes detected in: ${tamperedFiles.join(', ')}`);
          digestsMatch = missingFiles.length === 0 && tamperedFiles.length === 0;
        }
      }
    }
  }

  // Evaluate address role independently of any claimed label in the manifest or HTML.
  const canonicalNorm = statement ? normaliseOrigin(statement.canonicalOrigin) : normaliseOrigin(root?.canonicalOrigin);
  const officialMirrors = Array.isArray(statement?.officialMirrors) ? statement.officialMirrors : [];
  const matchedOfficial = officialMirrors.find(m => normaliseOrigin(m.origin) === normOrigin) || null;
  const matchesCanonical = Boolean(normOrigin && canonicalNorm && normOrigin === canonicalNorm);
  const matchesOfficialMirror = Boolean(matchedOfficial);

  const isContinuation = signerType === 'continuation' || Boolean(manifest?.codeChanged) || Boolean(manifest?.dataChanged);
  const expired = originCheck.expired || releaseExpired;
  const hardFailure = errors.length > 0 || !manifestSigValid || !digestsMatch || !statement;

  let label = LABELS.UNVERIFIED;
  let trustedForNewPublication = false;
  let historicalInspectable = false;

  if (!hardFailure && !expired) {
    trustedForNewPublication = true;
    if (isContinuation) {
      label = LABELS.CONTINUATION;
    } else if (matchesCanonical) {
      label = LABELS.ORIGINAL;
    } else if (matchesOfficialMirror) {
      label = LABELS.OFFICIAL_MIRROR;
    } else {
      label = LABELS.INDEPENDENT_MIRROR;
    }
  } else if (!hardFailure && expired && manifestSigValid && digestsMatch && manifest?.publishedAt) {
    // Fail closed for new publication, but keep explicitly dated historical reads inspectable.
    label = LABELS.UNVERIFIED;
    trustedForNewPublication = false;
    historicalInspectable = true;
  }

  // Never let a forged claimedLabel elevate trust; record a warning if it disagrees.
  if (manifest?.claimedLabel && manifest.claimedLabel !== label) {
    warnings.push(`Release claimed label "${manifest.claimedLabel}" ignored; verified evidence establishes "${label}".`);
  }

  const addressRole = matchesCanonical
    ? 'canonical-origin'
    : matchesOfficialMirror
      ? 'official-mirror'
      : 'independent-host';

  return {
    label,
    trustedForNewPublication,
    historicalInspectable,
    data: {
      status: !manifestSigValid ? 'unverified' : !digestsMatch ? 'tampered' : manifest?.dataChanged ? 'independent-data' : 'verified-original',
      publisher: manifest?.publisher || (signerType === 'original' ? 'Swarm Finder' : 'Unknown'),
      verified: manifestSigValid && digestsMatch && errors.length === 0,
      observedAt: manifest?.publishedAt || null,
      parentReleaseDigest: manifest?.parentReleaseDigest || null,
      notes: tamperedFiles.length ? `Modified files: ${tamperedFiles.join(', ')}` : null,
    },
    code: {
      status: !manifestSigValid ? 'unverified' : !digestsMatch ? 'tampered' : manifest?.codeChanged ? 'modified-fork' : 'verified-original',
      modified: Boolean(manifest?.codeChanged) || tamperedFiles.length > 0,
      verified: manifestSigValid && digestsMatch && errors.length === 0,
      notes: manifest?.codeChanged ? 'Release declares code modifications from parent release.' : null,
    },
    freshness: {
      status: !manifestSigValid ? 'unknown' : expired ? 'expired-historical' : 'current',
      issuedAt: manifest?.publishedAt || statement?.issuedAt || null,
      expiresAt: manifest?.expiresAt || statement?.expiresAt || null,
      historical: expired,
      notes: expired ? 'Expired for new trusted publication; dated historical snapshot remains inspectable.' : null,
    },
    address: {
      origin: normOrigin,
      role: addressRole,
      operator: matchesCanonical
        ? 'Chloe (Original Swarm Finder)'
        : matchesOfficialMirror
          ? (matchedOfficial.operator || 'Chloe (Official mirror)')
          : 'Independent host operator',
      matchesCanonical,
      matchesOfficialMirror,
      notes: !matchesCanonical && !matchesOfficialMirror && manifestSigValid && digestsMatch
        ? 'Host is not the canonical origin or a designated official mirror.'
        : null,
    },
    errors,
    warnings,
  };
}
