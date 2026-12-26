# Running an Independent Swarm Finder Mirror

This guide explains how an independent operator builds, refreshes, verifies and rolls back a static Swarm Finder mirror using `tools/publish-mirror.mjs` and `tools/build-mirror.mjs`.

A mirror must serve its own static files from its own origin. A redirect to `https://swarm.qcai.uk` is not a mirror.

## Requirements

- Node.js 22 or newer (no third-party build dependencies beyond the standard repository install).
- A local copy of the approved Swarm Finder source code with pinned dependencies (`package.json` and `package-lock.json`).
- Your own HTTPS origin and your own operator identity. Never reuse the original project's canonical origin (`https://swarm.qcai.uk`) or signing keys.

## Cold-start vs incremental builds

`tools/publish-mirror.mjs` supports both cold-start and incremental refreshes:

- **Cold-start build** (`--cold-start`): runs with no prior snapshot so you can verify that your host can rebuild the catalogue from scratch when no previous snapshot is available.
- **Incremental build** (default): reads `<out>/latest/catalog.json.gz` (or `--prior <file>`) so transient single-source failures retain their previous rows with explicit timestamps instead of dropping them.

Example cold-start run:

```bash
node tools/publish-mirror.mjs \
  --out /srv/swarm-mirror \
  --origin https://mirror.example.org \
  --operator "Example Mirror" \
  --cold-start \
  --source-archive \
  --manifest
```

Example hourly incremental run:

```bash
node tools/publish-mirror.mjs \
  --out /srv/swarm-mirror \
  --origin https://mirror.example.org \
  --operator "Example Mirror" \
  --retain 3 \
  --source-archive \
  --manifest
```

## Hourly timer with jitter

Run refreshes on an hourly timer with randomised jitter so independent mirrors do not hit upstream feeds simultaneously.

Example systemd service (`/etc/systemd/system/swarm-mirror.service`):

```ini
[Unit]
Description=Swarm Finder independent mirror refresh
After=network-online.target

[Service]
Type=oneshot
WorkingDirectory=/opt/swarm-finder
ExecStart=/usr/bin/node tools/publish-mirror.mjs --out /srv/swarm-mirror --origin https://mirror.example.org --operator "Example Mirror" --retain 3
```

Example systemd timer (`/etc/systemd/system/swarm-mirror.timer`):

```ini
[Unit]
Description=Hourly Swarm Finder mirror refresh with jitter

[Timer]
OnCalendar=hourly
RandomizedDelaySec=600
Persistent=true

[Install]
WantedBy=timers.target
```

## Safety gates, quarantine and rollback

Every run builds into a fresh staging directory and only advances `latest` after all checks pass:

1. **Three-source floor**: at least 3 distinct healthy catalogue sources must return model rows. Bookkeeping feeds (`worthsaving`, `hfmeta`, `family`, `pings`), tracker scrapes (`opentrackr`) and repacks never count toward the three-source floor.
2. **429 backoff**: HTTP 429 responses trigger bounded exponential backoff and honour `Retry-After` headers before failing.
3. **Mass-drop quarantine**: if the new model count drops by more than 35% compared with the current `latest` generation, the run is quarantined under `<out>/quarantine/<generation-id>/` with a `quarantine.json` report and `latest` stays untouched. Pass `--allow-drop` only after manually confirming a legitimate upstream contraction.
4. **Output verification**: before advancing `latest`, the publisher checks that `index.html`, `status.json`, `recovery.txt`, `owners/index.html` and at least one linked owner page exist, that embedded search controls are present, and that usable magnet links appear when swarms are non-zero.
5. **Generation retention and instant rollback**: at least two verified generations are always kept under `<out>/generations/<generation-id>/`. Point your web server root at `<out>/latest`.

To roll back immediately to the previous verified generation:

```bash
node tools/publish-mirror.mjs --out /srv/swarm-mirror --rollback
```

To roll back to a specific generation:

```bash
node tools/publish-mirror.mjs --out /srv/swarm-mirror --rollback gen-2026-12-26T06-00-00-000Z
```

## Identity and signing

- Independent operators must publish under their own `--operator` name, their own `--origin`, and (if signing releases) their own Ed25519 keypair.
- `tools/publish-mirror.mjs` rejects reserved original operator names, the canonical origin and original signer IDs.
- See `docs/provenance.md` for release manifest verification with `tools/verify-release.mjs`.

## Storage and transfer budgeting

- **Storage**: estimate `(single mirror generation size) x (retained generations + 1 staging copy) + build inputs + quarantine headroom`.
- **Transfer**: estimate `(average page/bundle download bytes) x (monthly visitors) + upstream refresh traffic`.
- Set hard provider limits and alert at **75% of quota**. If approaching a limit, reduce refresh frequency or pause optional jobs and continue serving the last verified static edition in `<out>/latest`.
