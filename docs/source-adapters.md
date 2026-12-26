# Source Adapters

Swarm Finder collects open-weight model torrent listings from multiple independent sources. Source-specific feed loaders live under `lib/adapters/` so each feed can be reviewed, tested and maintained without growing `lib/import.mjs`.

## Directory layout

- `lib/adapters/contract.mjs`: normalised row schema (`NORMALIZED_ROW_FIELDS`), `normalizeAdapterRow()`, `validateAdapterRow()` and `defineAdapter()`.
- `lib/adapters/json-feeds.mjs`: JSON and snapshot feed adapters (`atomicchat`, `openface`, `nostrface`, `libreagi`).
- `lib/adapters/html-feeds.mjs`: HTML, scraped and static drop adapters (`aiseedbank`, `drforbin`, `modelregistry`, `mistral`).
- `lib/adapters/pirateface.mjs`: cursor-based Pirate Face sweep and budgeted quant enumeration (`planQuantWork()`, `loadPirateFace()`).
- `lib/adapters/index.mjs`: ordered `SOURCE_ADAPTERS` registry, `listAdapters()`, `getAdapter()` and `buildFeedLoaders()`.

## Normalised row contract

Every adapter returns an array of plain row objects. `lib/import.mjs` wraps each loader in `collect()`, which protects against empty or truncated responses and retains prior rows with `retainedAt` when an upstream feed fails.

Required fields:

- `site`: lowercase source identifier (for example `openface`, `nostrface`).
- `repo`: upstream repository identifier (usually `owner/model`).
- `listed`: boolean indicating the source currently lists the pack (`true`).

Optional fields (use `null` when absent; never fabricate values):

- `infohash`: lowercase 40-character hex BitTorrent v1 infohash. Different infohashes represent separate swarms.
- `infohashV2`: lowercase 64-character hex BitTorrent v2 infohash when available.
- `magnet`, `torrentUrl`, `url`: magnet URI, direct `.torrent` link, and source listing URL.
- `seeders`, `leechers`: non-negative integer counts, or `null` when unknown. Unknown is not zero. Never add tracker counts from different sources together, and never add DHT peer estimates to tracker counts.
- `sizeBytes`, `fileCount`: non-negative integer size and file count, or `null`.
- `quant`, `license`, `revision`: quantisation label, publisher licence string and commit or revision identifier when reported by the source.
- `observedAt`, `fetchedAt`: positive epoch timestamps in milliseconds, or `null`.

## Review checklist for new sources

Before opening a pull request for a new source adapter, confirm:

1. **Novel usable hashes**: the source adds real BitTorrent infohashes or packs that current sources do not already cover.
2. **Clear attribution**: the adapter sets a distinct `site` id and links back to the source listing or upstream repository without stripping publisher licence notes.
3. **Honest metadata limitations**: missing seeders stay `null`, stale counts carry their original `observedAt` timestamp, and filename-only metadata is never presented as cryptographic content verification.
4. **Polite fetching**: bounded timeouts, no third-party runtime dependencies, and no unreviewed public writes or account automation.
5. **Fixture test**: include a small, static fixture under `test/fixtures/` and unit tests in `test/adapters.test.mjs` so the parser can be verified offline.

## Adding a fixture test

See `test/fixtures/source-adapter-example.json` and `test/adapters.test.mjs` for a working template. Run the adapter test suite with:

```bash
node --test test/adapters.test.mjs
```
