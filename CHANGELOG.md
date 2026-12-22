# Changelog

Keep only the ten most recent entries. Move older entries to Backups/CHANGELOG-archive.md.

## 22 December 2026 · Trends, DHT estimates, full quant packs, feeds and alerts (v0.8.8)

The refresh cycle now keeps one seeder observation per model per UTC day for
thirty days. Every model page shows a sparkline of the last seven days with a
rising, falling or steady direction, and At risk rows carry the direction so a
rescue can aim at a model that is actually falling. History accrues from the
day this deploys; it is not backfilled. New `GET /api/history?repo=` endpoint.

Three Atom feeds, `/feeds/popular.atom`, `/feeds/at-risk.atom` and
`/feeds/worth-saving.atom`, published by the 15-minute refresh from the same
snapshot the pages read. Each entry keeps its publish time while it stays
listed. The feeds are linked from the page head and the footer.

All public read endpoints (`catalog`, `search`, `dump`, `history` and the
feeds) now share one per-address limit: 600 requests an hour with a 20-request
burst window of 10 seconds, returning 429 with `Retry-After` and
`X-RateLimit` headers. The limit keys on the platform-set address, never a
forged `x-forwarded-for` entry. This is the hard cap the 21 December audit's
fix 10 left as its optional second half.

A zero-dependency command line, `tools/cli.mjs`, reads the public API: search,
per-model packs, magnet export, the seven-day history, the daily dump magnet
and a health check of freshness, sources and pings.

Search tolerates missing separators: `q4km` and `mistral7b` now match `Q4_K_M`
and `Mistral_7B`, and zero-result suggestions also draw on model titles, the
names people actually type. OpenFace's safety fields surface on the model
page: a pack containing Python files is flagged, and attestation and witness
counts show in the source details, appearing as the mirror refreshes with the
widened trim. The enrichment also reads a repository's config.json
torch_dtype, filling about 2 in 7 of the models left unknown after the
filename and safetensors passes.

Junk stub packs, listings whose every reported size is under 1 MiB, are
excluded from Browse, Popular and At risk entirely (measured on the live
mirror: 18 rows, 11 repositories, including one Popular row). They stay
findable through search and complete in the export, and Worth saving is
untouched.

The Hugging Face enrichment batch rises from 40 to 200 repositories per
cycle and the queue now leads with the best-seeded models instead of feed
order. Measured 22 December 2026: at 40 per cycle the ~3000-model cold start
took over a day and left the most-seeded models, including
Qwen/Qwen4-35B-A3B, showing "Quantisation unknown" while the queue ground
through the alphabet; one fetch takes about 1.2 seconds, so 200 fits a
15-minute cycle in about 80 seconds, and the flagship models label
themselves (BF16 for Qwen4-35B-A3B, verified live against the HF API) in
the first cycle after this deploys.

A second Hugging Face pass reads the repository tree at the exact commit each
torrent was cut from (rows already carry the revision). Where the model-level
pass refuses, this pins the pack itself: a single quantisation tag in the
tree, a dtype at that revision, a weight file matched to the pack by its exact
byte size, or the whole repository, shown as "All N quantisations (repo
bundle)" in place of "Quantisation unknown" (measured live on a 60-pair sample
of unlabelled packs: 6 bundles, 2 single-tag revisions, 36 revision-pinned
dtypes; verified exactly on unsloth/DeepSeek-V4.1-Flash-1017-GGUF, 78 files
matching the tree byte for byte, 16 quants). Entries ride the hfmeta feed
under repo@sha, budgeted at 200 pairs per cycle, best-seeded first. A regex
fix also stops quant names truncating inside directory paths (Q6_K_XL read
as Q6_K). No source site changes anything; every fact comes from the public
Hugging Face API.

Facts measured from Hugging Face are now kept rather than re-derived: a failed
re-fetch retains the last good quant, size, licence, revision and tree facts,
so a repository deleted from Hugging Face keeps its labels instead of
reverting to unknown. Failures retry daily for a week, then weekly, so dead
repositories stop consuming the cycle budget. Both passes apply retained facts
to rows on every cycle.

Every model page now carries a Family section: the repositories quantised,
finetuned or modified from it, pulled from Pirate Face's lineage API and
grouped the way their page groups them, with each group's count, its seeded
count and its most-seeded variants linked to their own pages (measured live on
Qwen/Qwen4-35B-A3B: 335 quants, 124 finetunes, 170 modified, matching their
page exactly). The pass is budgeted at 100 models per cycle, best-seeded
first, cached a week, and a model deleted from Pirate Face keeps its family.

A daily GitHub Action walks the DHT for every v1 infohash in the catalogue (4,685
measured on the live export) and publishes per-hash peer estimates to a `dht`
data branch. The refresh cycle ingests them into their own cache entry, and
each pack shows a labelled DHT estimate beside the tracker counts: never summed
with them, and expiring two days after it was measured. Exports carry `dhtPeers`.
The `bittorrent-dht` dependency lives only in the Action; the site and CLI stay
zero-dependency.

Pirate Face packs are enumerated per quantisation: each quant ID resolves to
its own torrent with its own infohash and seeders (measured: 14 quants on
unsloth/Qwen4-35B-A3B-GGUF), labelled from the pack's own file manifest.
Enumeration is budgeted per refresh cycle, so the full catalogue completes
over cycles. Packs whose torrent file list is in hand also carry a Files vs
Hugging Face summary: exact match, a healthy subset (one quantisation's own
files), or files that are not in the repository at all. Where either side is
missing the helper stays silent.

Watched models gain opt-in browser alerts: a seeder trend falling across two
or more consecutive days, and no fresh seeder observation for over a day. The
page checks while it is open and a service worker displays the notification;
no accounts, no push server, nothing leaves the browser.

The coverage gaps were re-checked live: modeltorrent.org (still seven
demo-scale entries), Tensorseed (still revision 4, nine embedding-scale
entries), haulr (still no public instance) and DuckWeights (every model page
now serves `torrent: null`, so the magnets found there on 18 December are
gone; recorded as a gap rather than integrated as a dead adapter).

## 21 December 2026 · Compact donation footer (v0.8.7)

Move the free-use notice and Monero address below the FAQs and credits.
Use an accessible copy icon for the address.

## 21 December 2026 · Consistent page layouts and optional donations (v0.8.6)

Align page headings and responsive Worth saving tables with the catalogue.
Restore model links and size torrent icons consistently. Add a site-wide notice
that Swarm Finder will always be free, with voluntary Monero donations only.

## 21 December 2026 · README caught up with the releases (v0.8.5)

No behaviour changes. The README now describes the icon buttons and their
labels, the repository enrichment behind filled quantisation, size and licence
details, one rating per address per day, the Sources page ping indicators and
their meaning, the eight-repository Pirate Face sample, the enrichment and
pings in each refresh cycle, and the pings field in the public API. The
Sources page copy and its server-rendered intro match the indicators.

## 21 December 2026 · Online indicators on the Sources page (v0.8.4)

Every source site now shows whether it answered the refresh cycle's ping and
when it last did: a gold dot with the age of its last answer while it is up, a
red one with the age of its last answer when it is not, and an honest note for
a site that has never answered. Any HTTP response counts as answering,
whatever status it carries, so an origin that is up but broken still shows as
up; only a timeout or a network failure is a miss. The tracker is UDP, so no
HTTP ping can ask it anything: its state comes from the cycle's own scrape.
Each ping keeps its site's most recent answer and most recent miss, so an
outage stays visible after the site recovers.

## 21 December 2026 · The refresh schedule restored (v0.8.3)

The schedule guard added in v0.8.0 refused every real firing: it checked
VERCEL_SCHEDULE_* environment variables that this platform never sets, because
the schedule dispatch arrives as CloudEvent headers, so the catalogue stopped
publishing the moment it deployed. The guard is removed; the endpoint stays
unrouted, which was always the control that matters, and nothing else changes.
The metadata enrichment from v0.8.2 runs in the restored cycle.

## 21 December 2026 · Unknown details filled from the model repository (v0.8.2)

Where every pack of a model lacked a quantisation, size or licence, the row said
Unknown, and the measurement was stark: quant unknown on 3278 of 3753 models,
size on 558, licence on 131. The refresh cycle now enriches those rows from the
model repository itself: a single quantisation tag in the weight filenames, or
the dominant safetensors dtype, names the quantisation; a lone weight file gives
the size; the card names the licence. Only unambiguous facts are taken: a repo
holding several quantisations claims none, because which one this torrent holds
cannot be known from here, and a size only comes from a single weight file.
Filled rows carry a marker, every fact is cached per repository for a week, and
the batch is capped at forty repositories per cycle, so a cold catalogue fills
over about a day of cycles and the steady state costs a handful of requests.
Measured on a live sample: 58 percent of unknown quantisations, 45 percent of
unknown sizes and 78 percent of unknown licences resolve; what remains is
genuinely unknowable from the repository, and stays unknown rather than guessed.

## 21 December 2026 · Icon buttons in the torrent row (v0.8.1)

Watch torrent, Copy magnet and Open magnet are now icon buttons instead of worded
buttons, so each torrent row stays compact. A bell watches the torrent and fills
when it is watched, twin squares copy the magnet, and an arrow leaving a box
hands the magnet to your torrent app. Every button keeps its full label for
screen readers and a tooltip on hover, the shapes follow the widely recognised
stroke-icon set, and touch targets return to full size on phones.

## 21 December 2026 · Security hardening (v0.8.0)

A full security audit of the repo and the live site (21 December 2026) found ten
fixable weaknesses; this release ships them all. A crafted model-page URL can no
longer expand `$` patterns into the page head, which one 15-character URL turned
into a 283 MB response. Votes and views are now identified by IP against the UTC
day, so a script sending fresh client ids can no longer manufacture distinct
people: one address is one person for a day, and a forged `x-forwarded-for` no
longer buys extra votes. Oversize request bodies are answered with 413 instead of
a 500, the Worth saving bundle parser cannot be hung by a changed or truncated
bundle, and the refresh endpoint refuses anything that is not a real schedule
invocation. One anonymous search now costs about half the Pirate Face requests it
did (22 measured, was 45-48) and the API reports that cost honestly; the zod
dependency override clears the remaining CVEs, and Dependabot security updates
are on.

## 21 December 2026 · A page for every model (v0.7.6)

Every model name now links to its own page, like /model/org/model, instead of an inline
dropdown: torrents, quantisations, revisions, sources, magnets, watch and rating in one
place. Model pages carry their own title, description, canonical URL and a shared
generic social card, so a shared model link previews the model it opens. The release
gate hook now scans with the project's personal-term config.
