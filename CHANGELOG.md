# Changelog

Keep only the ten most recent entries. Move older entries to Backups/CHANGELOG-archive.md.

## 22 December 2026 · Sources readability, the audit's eleven fixes, and honest count ages (v0.9.0)

Sources is now dedicated to source status and coverage: model search, results
and pagination moved off it, Browse shows combined reported seeds, and model
pages rank torrents with expandable source breakdowns (Codex-built patch,
re-verified here: 179 tests, contrast clean).

The 22 December audit's fixes, all measured before and after: votes and views
are serialised per store item and merged after the write, so an accepted
counter is never silently dropped by a race; the read limiter counts what it
advertises (per-IP append-only log under a per-key queue, no address-length
bypass, headers capped at 80 characters); vote and view POSTs refuse
cross-origin requests before reading the body; `/model/*` and the sitemap
carry route-level CDN caching (Vercel strips `s-maxage` from function
responses, so the policy lives on the route) and `/model/*` and the vote GET
share the read budget; `openButton` only ever emits a `magnet:` href, anything
else degrades to a copy button; upstream bodies are capped (8 MB JSON and
HTML, 32 MB metainfo, 200 MB the OpenFace snapshot) instead of buffered whole;
`/api/search` is deleted (nothing used it); the plain-HTTP tracker announce is
dropped from every magnet, UDP only; `bittorrent-dht` is pinned to 9.0.3 with
`npm ci` in the workflow; and the build wipes its output tree first, which
stops shipping the dead `audit-reset` function and cuts the deploy from
172 MB to 118 MB. The local dev server now routes `/model` through the
deployed page handler, so local and production headers match.

A source count older than 24 hours now steps back to last known when the same
swarm has a fresher check: shown in the torrent's report table as "Not counted
· last known", but no longer in the total and no longer ageing the pack. The
cause was measured, not guessed: NostrFace.co rescrapes 82% of its archives
within the hour but leaves about 4% unscraped for days, so a three-day-old
NostrFace figure beside a 17-minute-old opentrackr check of the same swarm was
their scrape lag, not a missing check on our side (we poll NostrFace every
cycle). The 24-hour threshold matches the tracker feed's own retention age.

## 22 December 2026 · Machine-readable model pages, JSON feeds, a docs page, an accessibility pass (v0.8.9)

Every model page now embeds its own structured data: one schema.org `Dataset`
per model with one `DataDownload` per pack, carrying the magnet, infohash,
size, quant, licence, seeders, leechers, sources and the DHT peer estimate.
The page function reads the same live snapshot the catalogue reads, so
crawlers, tools and agents get the model without executing JavaScript. An
unknown model or an unavailable snapshot serves the page exactly as before.

A dynamic `GET /sitemap-models.xml` lists every model page plus the three
feeds from the snapshot, staying fresh as models come and go; `robots.txt`
points at it beside the static five-route sitemap.

The three feeds now also publish as JSON at `/feeds/<view>.json`, the same
entries with model-page URLs, and each Atom feed advertises its JSON
alternate.

`/docs` is a new page, readable without JavaScript, documenting the public
API, rate limits, feeds, the daily dump and the CLI with copyable examples.
It is linked from the navigation and the footer, and the footer gains a
`Data & feeds` block promoting the dump magnet and the feeds ahead of the
FAQs.

Model pages carry a collapsed `Reading this page` legend explaining the
sparkline, DHT estimates and their freshness, the file-verification lines and
the At risk rule; the At risk view opens with the same explanation in one
sentence.

The five-minute auto-refresh now announces itself politely through the page's
status region for screen readers, and the accessibility pass verified
keyboard-only navigation, visible focus outlines and accessible names on
every control, in a headless browser.

The same release carries the review's deepening and reliability groups.
`GET /api/history?repo=` accepts `?days=` up to the full thirty-day store and
returns `streak`, the consecutive days a model has sat at two seeders or
fewer; At risk rows carry the streak so a fresh drop stops reading like a
week-long decline. The catalogue response gains `dht` estimator health
(published, hashes, ageHours, coverage, stale, expired), rendered on the
Sources page beside the source pings, and `budgets` for the enrichment and
Pirate Face queues. Two reliability bugs in the DHT Action are fixed: the
workflow was running whatever copy of the estimator the data branch had
frozen, silently ignoring code changes, and a cut-short first run would
have published a near-empty file and blanked every estimate; it now refuses
to publish a partial run with nothing to merge into. `node tools/cli.mjs
check` fails loudly with named problems when the refresh, DHT publication,
feeds or budgets go wrong, and an hourly GitHub workflow runs it and opens a
single issue. `OPERATIONS.md` is the runbook. The CLI also gained
`magnets --view` bulk export and `watchlist --file`.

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

