# Swarm Finder release provenance

Swarm Finder separates **who published the data** from **who runs the address serving it**. A byte-for-byte copy of the site can carry a valid signature from the original publisher, but copying a badge does not turn another host into the original site.

## Visible labels

Every verified inspection resolves to one of five distinct labels:

| Visible label | Required evidence |
| --- | --- |
| **Original Swarm Finder** | Verified origin statement from a separately obtained trust root, exact match to the canonical origin (`https://swarm.qcai.uk`), and a verified release whose file digests match on disk. |
| **Official mirror** | Verified origin statement explicitly designating the exact origin (such as `https://swarmfinder.xyz` or `swarmfinder.web3`) as an official mirror, serving a verified unmodified release. |
| **Independent mirror** | Verified unmodified original release served from an address not listed as the canonical origin or an official mirror. The data publisher is Swarm Finder; the host operator is independent. |
| **Independent continuation or fork** | Modified code or fresh independently published data signed by an independent continuation key, identifying its own signer, parent release digest and whether code or data changed. |
| **Unverified or historical** | Missing or invalid signature, unsigned statement, tampered bytes, revoked key, sequence rollback, conflicting statements, or an expired statement/release. Never silently promoted. |

## Four-part verification report

`tools/verify-release.mjs` reports four dimensions separately rather than collapsing them into one pass/fail badge:

1. **Data**: who signed the catalogue data, whether file SHA-256 digests match, and when the release was published.
2. **Code**: whether the release matches the original build code or declares code modifications.
3. **Freshness**: issued and expiry timestamps, and whether an expired release remains inspectable as an explicitly dated historical read.
4. **Address**: the origin being checked, whether it matches the canonical origin or a designated official mirror, and who operates the host.

## Key roles, rotation, expiry and rollback protection

- **Root key (`origin-statement`)**: kept offline. Signs `origin.json` and authorises day-to-day signing keys with explicit scopes and expiry dates.
- **Release key (`release-manifest`)**: signs dated release manifests binding exact file SHA-256 digests, byte sizes, sequence numbers and parent release digests.
- **Daily dump key (`daily-dump`)**: signs the daily catalogue torrent manifest (`endpoints/dump.js`).
- **Key rotation**: publish a new `origin.json` with a higher `sequence` number and `previousStatementDigest`, adding the new key and marking superseded keys `rotated` or `revoked`.
- **Revocation**: any key listed in the trust root's `revokedKeyIds` or marked `status: "revoked"` causes verification to fail closed.
- **Rollback protection**: trust roots can pin `minSequence` and `minReleaseSequence`. Any statement or release with a lower sequence number fails closed.
- **Expiry and historical reads**: expired statements or releases fail closed for new trusted publication (`trustedForNewPublication: false`), while explicitly dated historical artefacts whose digests still match remain inspectable (`historicalInspectable: true`).

## Verifying a mirror or release

Never rely solely on JavaScript served by the site you are verifying. Obtain `trusted-root.json` from an independent channel (source archive, printed recovery note, or previously saved copy), then run:

```bash
node tools/verify-release.mjs \
  --root trusted-root.json \
  --dir mirror-out \
  --origin https://swarm.qcai.uk
```

Optional flags:

- `--statement <path>`: path to `origin.json` (defaults to `<dir>/origin.json`, falling back to `public/origin.json`).
- `--manifest <path>`: path to `release-manifest.json` (defaults to `<dir>/release-manifest.json`).
- `--now <ISO-8601>`: evaluate freshness against a specific timestamp.
- `--json`: emit machine-readable JSON output.

Exit code `0` indicates a verified non-expired result; exit code `2` indicates `Unverified or historical` (fail-closed).
