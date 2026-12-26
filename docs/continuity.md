# Swarm Finder Operator Continuity and Handover Kit

This document explains how an independent maintainer can restore, verify and operate a copy of Swarm Finder from public inputs alone, without production credentials, private signing keys or Chloe's personal computers.

## Public inputs required

An independent operator needs only public artefacts:

1. **Approved source code**: either a clone of the public repository or a verified `source-archive.json.gz` bundle shipped inside an offline mirror edition.
2. **Pinned dependencies**: `package.json` and `package-lock.json` (Node.js 22 or newer).
3. **Latest catalogue snapshot (optional)**: the daily catalogue dump torrent (`swarm-catalog.json.gz`) or a cold-start collection directly from upstream catalogue sources via `tools/publish-mirror.mjs --cold-start`.
4. **Trusted origin statement**: a separately obtained `trusted-root.json` and `origin.json` (see `docs/provenance.md`) so you can verify parent releases before building or continuing from them.

No Vercel tokens, GitHub secrets, domain registrar logins, cloud keys or private signing keys are required or included in this kit.

## Restore procedure from a blank host

1. Provision your own static web host and Node.js 22+ runtime under your own account.
2. Verify the source archive or release bundle you are starting from using `tools/verify-release.mjs` against a separately obtained trust root:

```bash
node tools/verify-release.mjs \
  --root trusted-root.json \
  --dir /path/to/downloaded-mirror \
  --origin https://swarm.qcai.uk
```

3. Install pinned dependencies with `npm ci` (or run the zero-dependency offline mirror tools directly with Node 22+).
4. Run an initial cold-start build into your own publish root under your own operator identity and HTTPS origin:

```bash
node tools/publish-mirror.mjs \
  --out /srv/swarm-mirror \
  --origin https://mirror.example.org \
  --operator "Example Continuation" \
  --cold-start \
  --source-archive \
  --manifest
```

5. Confirm that `/srv/swarm-mirror/latest/index.html` loads without network calls, search filters return models, magnet links copy cleanly and `/srv/swarm-mirror/latest/owners/index.html` works without JavaScript.
6. Enable the hourly refresh timer with jitter (see `docs/mirroring.md`) and retain at least two verified generations for immediate rollback.

## Isolation exercises and acceptance checklist

Run these drills in an isolated environment and record the results in your operator log (and in `OPERATIONS.md` for project-run drills):

| Exercise | Passing evidence |
|---|---|
| **All personal devices absent for 30 days** | Remote build logs, domain/host renewal inventory, automated publications and independent client retrieval across a full billing boundary. |
| **Primary, GitHub and qcai.uk simultaneously unreachable for 72 hours** | Independent static search immediately available; new upstream observation completed within 2 hours; daily dump downloadable; complete restore on a fresh host within 4 hours using only public inputs. |
| **One corrupt mirror, one expired signer, one failed upstream** | Bad updates rejected or quarantined; prior verified generation and snapshot dates preserved; readers shown clear freshness/unverified state; clean recovery after a valid release. |
| **No maintainer response or funding** | Alternate operator restores from public inputs, verifies the parent release digest, and publishes under their own name and infrastructure with no charge to Chloe. |
| **Quarterly restore and post-provider-change drill** | Log entry recording UTC timestamp, operator role, simulated lost dependencies, observed recovery time, last good snapshot age, sample verified infohash and any remaining gaps. |

## Storage, transfer and 75% quota hard-limit rules

Operators must budget capacity explicitly and prefer hard provider limits over surprise overage bills:

- **Monthly storage formula**: `(single mirror generation size x retained copies) + staging copy + build inputs + quarantine headroom`.
- **Monthly transfer formula**: `(actual page and bundle downloads x average bytes) + upstream feed fetches + mirror replication + torrent upload`.
- **Other fixed costs**: track domain renewals (review at 90, 30 and 7 days before expiry), compute allowances and provider overage rules.
- **75% quota alert and hard-limit behaviour**: alert at **75% of any storage, transfer or compute quota**. Before exceeding covered capacity, drop optional jobs (such as extra refreshes, source archives or non-essential enrichment) and keep serving the last verified static edition from `latest`. Never rely on unbounded billing or trials that convert to paid plans.

## Identity and succession boundaries

- **No automatic transfer by timeout**: nobody inherits the original Swarm Finder name, canonical origin (`https://swarm.qcai.uk`), official mirror designations, domain names, donation wallets or signing authority simply because time has passed or a maintainer is unreachable.
- **Explicit decision required**: any future transfer of the original project identity, domains or signing authority requires Chloe's explicit succession decision.
- **Preserving the original and continuing separately**: if an authorised delegation or release key expires, preserve the last dated verified original release for historical inspection (`Unverified or historical`, inspectable with its exact date) and publish any new code or data under your own operator name, origin and signing key as an `Independent continuation or fork`, referencing the verified parent release digest.
