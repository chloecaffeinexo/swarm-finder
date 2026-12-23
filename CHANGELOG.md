# Changelog

Keep only the ten most recent entries. Move older entries to Backups/CHANGELOG-archive.md.

## 23 December 2026 · The archived copy works, and the weekly job saves the data (also v0.9.4)

The weekly Wayback job captured the pages and not the data the pages read, so
every replay was an empty table stuck on "Checking catalogue…": the views all
paint from `/api/catalog`, and Save Page Now only captures what it is asked
for. It now saves the four view responses, the full export, status, visits,
`recent.json`, the model sitemap and the feeds, each with its query string,
because a capture of `?view=browse` is not a capture of `?view=popular`. Saves
retry on a 429 or 5xx instead of failing the run on the Internet Archive's own
throttling (measured: 6 of 20 saves hit a 429 at least once and all six
succeeded on a later attempt), and a final step reads the newest export
capture back and fails if it carries no rows, so a queued capture of an error
page cannot pass as a backup.

A replay also could not run the page at all, data or no data. `listing.js`
was a module importing `/alerts.mjs` by absolute path, and the Wayback Machine
serves a module wrapped in a block with its `export` statements intact, so the
browser threw `Unexpected token 'export'` and nothing ran. Measured on the 23
December capture, whose replay showed the shell and no rows while the archived
JSON sat beside it unreachable. The page script now ships self-contained
(`tools/bundle-listing.mjs`, emitted by the build and served by the local dev
server), tagged as a classic script, and `alerts.mjs` stays the source of
truth that `test/alerts.test.mjs` still tests directly. Proven by injecting
the emitted file into the 23 December capture: 50 rows painted, where the
module had painted none.

## 23 December 2026 · Mobile listings and a first paint that holds (also v0.9.3)

The mobile listing pass follows Worth saving's own compact anatomy: Browse,
Popular and At risk rows are a name line, an aligned value row and a
full-width freshness note under them at phone widths, instead of a wrapped
column header stacking into tiers that no longer matched the rows. The
retired header keeps its table semantics for screen readers and stays out of
the tab order; every sort option lives on in the Sort by select, and each
figure keeps the same words as its in-row label as the column heading used.
The six nav links hold one row down to 360px with the type giving way first,
the sort row fills its width instead of a fixed select under a dead gap, the
pager takes its own line with Previous and Next a thumb apart, the count and
update time read as one sentence joined by a middot, model names break after
the owner slash, and two torrents a few bytes apart no longer print a range
like "59 GiB–59 GiB".

The home page's residual mobile layout shift is closed. A real browser
inspection with computed styles found the shipped empty-pager reserve had
never rendered (a `:is()` selector adopts its ID argument's specificity and
outranked it), and measured the filled pager genuinely wrapping to its own
controls line, the fresh line settling two rows taller once the catalogue and
the delayed-sources notice land, and the sort select jumping from 40px to
232px as the deferred module populates it. The reserve family now holds all
of that from the first paint: the empty pager keeps the line below 680px,
the fresh line reserves its wrapped height below 430px, the count sits in a
held slot, and the sort select is pinned at its populated width on wide
screens and fills its row on phones. Held-catalog runs at Lighthouse's 412px
width measure the results region pixel-identical before and after the data
arrives, with about 0.004 of residual movement left (one button changing
rows and the webfont swap) against the 0.08 to 0.19 the page measured
before.

The site's public pages are now snapshot to the Wayback Machine every
Tuesday at 03:00 UTC by a scheduled workflow, so the site stays viewable
through the Internet Archive if it is ever down; a failed save fails the run
and emails the repo owner.

## 23 December 2026 · The deferred audit pass: model pages arrive whole, a modern touch-up, badges and closed disclosures (also v0.9.2)

The accessibility and performance audit deferred from deploy day ran against the
live site: Lighthouse mobile on home, model pages and Sources scored 100 for
accessibility, SEO and best practices everywhere, but model pages measured a
layout shift of 0.599 on a simulated phone, the whole listing popping in after a
loading line once the catalogue answered. The server already held each model's
item when it built the page, so the page now carries it as JSON beside the
structured data and paints it immediately; the manual and five-minute refreshes
still fetch live. Model pages measure 0.99 performance with zero shift, and the
same reserves now hold the home page's loading state, intro line and pager
steady from the first paint, so nothing above the results grows under a visitor.

The screen-reader pass folded its findings in: the seven-day delta and the
streak threshold on At risk rows are now read out as text instead of living
only in hover tooltips, and the docs page's copy button announces its result.
The verification summary a pack carries, previously a plain line inside its
source details, wears the page's shared badge treatment — words first, a check
or warning glyph echoing them, the status colours, a hairline edge — so a
checked pack reads at a glance. It renders when the verification helper has
actually checked a pack; none of today's packs carry one yet.

The visual touch-up keeps the layout, the colours and every typeface and
softens the dated edges: the search bar is one rounded card holding the field
and the gold button, the results and Sources tables sit inside rounded bordered
cards, row hover is a warm gold wash instead of the pixel dither, controls and
the active nav tab pick up matching radius and washes, and everything eases in
under a tenth of a second. Every expandable section now starts closed, opens
only by choice and never remembers an open state; the PyroSoft Model Archive
was measured and recorded as a non-feed (its magnets are differently packed
copies of models already listed), and the README was restructured around it.

The local dev server gained the parity it claimed: model names are decoded the
way the deployed rewrite decodes them, and text responses are gzipped like the
edge, so local timings and layout-shift readings match production.

## 23 December 2026 · OpenFace served retained rows for a day: a body cap, not an outage (also v0.9.2)

The hourly health check fired four times on 22 and 23 December with the same line:
`openface failed its last fetch and is serving retained rows` (issue #1). The
count beside it was the tell: 2,081 listings, every one of them present. A source
that has gone dark serves nothing. This one was serving everything, a day old.

The cause was ours. The 22 December audit added capped upstream body reads to
`lib/sources.mjs` to stop a hostile upstream buffering gigabytes into a function,
and left the OpenFace refresh reading the snapshot through the 8 MiB page
default. The slim snapshot measures 11.83 MiB, so every 15-minute cycle threw
`upstream body too large`, `collect()` retained the previous rows as designed,
and the feed reported itself failed while holding the whole catalogue. The
trimmed hourly mirror, which is 3.6 MB and was sitting right there, was never
tried on that path. OpenFace itself was fine throughout.

The refresh now names the snapshot budget explicitly, and `openFaceSnapshot()`
in `lib/sources.mjs` falls back to the hourly trimmed mirror when the live
snapshot fails, so an OpenFace problem costs one cycle of freshness instead of a
failed feed. A failure now records `failureReason`, which the health check prints
in brackets and the Sources page shows in place of "failed or was incomplete":
`upstream body too large` sends you to this repo, not to OpenFace. The reason
clears on recovery rather than lingering. The health check's issue template also
gained a first instruction, because the old one opened with "check the site named
above by hand", which was the wrong place to look for a day.

Measured after the fix: `openFaceSnapshot()` returns 2,812 entries and 2,082
model rows in 3.0 seconds. 212 tests pass (three new: the snapshot budget is
named on every snapshot read, a failure records why and a recovery clears it, and
the problem line carries the reason).

## 23 December 2026 · Sustainability round: contributing, privacy, llms.txt, status, visit numbers (also v0.9.1)

The second Grok conversation of the day (sustainability; kept verbatim in
`feedback-grok-20261223-sustainability.md`) ended with Chloe wanting six
things: a contribution path, an honest privacy policy, visit numbers she can
keep an eye on without collecting anything, an llms.txt so agents (hers and
everyone else's) can orient themselves, light social proof without accounts or
comments, and a visible online/cached indicator. All six are in.

`CONTRIBUTING.md` sets the standards: ways to help without an account, an
explicit welcome for agent-assisted PRs, PR and issue standards, forks and
mirrors invited, and a private-security-advisory route for vulnerabilities.
The README and the site footer link it and the help-wanted issue list.
`/privacy` states the stance in plain words: no accounts, no tracking cookies,
no selling, handover only under compulsion, and exactly what is kept, including
the new visit counting. `/llms.txt` orients agents in one copyable file, and
the docs page gained a Copy agent instructions button beside it.

Visit numbers are counted server-side, cookieless (`lib/visits.mjs`): one
throttled ping per page view, daily aggregates only. A visitor is a one-way
hash of the network address and browser family, rotated monthly, so repeat
visits are visible within a month and unlinkable across months; known AI
agents (GPTBot, ClaudeBot and friends) and other bots get their own columns
and are never counted as people. `GET /api/visits?days=N` publishes the
aggregates, `node tools/cli.mjs visits` reads them, and the privacy policy
describes the mechanism without euphemism. `GET /api/status` answers
live/stale/cached in JSON for monitors and the new `cli status` command, and
the freshness line now says "Serving cached data" when that is the truth.

Social proof stays data-only: the home page carries a live at-risk count
(1,867 models rendered against the stored snapshot), the Sources page lists
the newest changelog entries from a build-generated `recent.json`, and nothing
asks anyone to comment or register. Verified: 204 tests pass (thirteen new,
covering the visit counters, the month rotation, the LLM share, the status
rendering and the static surface), and home, Sources, docs and privacy pages
plus all five new endpoints were exercised against `tools/local.mjs` in
headless Chrome with no console errors. Chloe reviewed the privacy policy's
wording before release.

## 23 December 2026 · Grok's 23 December feedback: polish, states and a status strip (v0.9.1)

The second Grok review of the week (kept verbatim in `feedback-grok-20261223.md`)
said the remaining gap to flawless is mostly polish: visual hierarchy and
spacing, calm empty/loading/error states, a visible operational status, and
discoverability of the open data. Each was resolved within the qcai signature
style, so no hue, font or structure changed.

The visual pass touches only CSS: desktop rows breathe a little more
(`.72rem` block padding, desktop only, so the mobile card layouts keep their
own rhythm), the search and controls get more room, and button hovers shift
colour and edge instead of underlining, while links keep the underline. Seeds
keep their gold `<strong>` emphasis and everything stays tabular-numeric; no
second accent was introduced, because the style guide already reserves gold
for exactly the jobs Grok named.

States are now said in place. A first visit shows "Loading the catalogue…"
instead of a blank hole; a failed first load states itself and points at
Retry; the zero-result browse view ends with a Reset filters button that runs
the controls' own reset. The Sources page opens with a one-line status strip:
catalogue age, refresh target, DHT publication state and (fetched once from
the cached `/api/dump`) the daily dump's date, with degraded states named in
words. The model page's history label now states its direction in words beside
the sparkline, and DHT figures are labelled "DHT peer estimate · separate
from the tracker counts" in both the row and its help text. The footer's Data
& feeds section is open by default and names the CLI.

Verified: 191 tests pass (six new in `test/frontend-polish.test.mjs` covering
the empty state's action, the status strip's healthy and degraded shapes, the
history direction label, the calm-state wording and the open footer);
`tools/contrast-check.mjs` passes unchanged; the home, Sources and model pages
and the zero-result search were rendered in headless Chrome against
`tools/local.mjs` (3,653-model snapshot) with no console errors. A full
Lighthouse mobile pass remains deploy-day work: no lighthouse binary is
installed here and the review itself said to avoid new dependencies.

## 23 December 2026 · Pirate Face packs[] adapted: twin packs in every lookup path, real magnets (issue #467)

Pirate Face closed issue #467 as fixed on 22 December: the per-repo Torrents
response now carries a `packs[]` array (spec, infohash, magnet, .torrent path,
seeders, revision) plus a bulk `v11-map` endpoint, verified live before
adapting. The Pirate Face adapter now reads `packs[]` through a new exported
`pfPackRows` helper: every non-served pack gets its own row with Pirate Face's
own magnet instead of the DHT-only one the old two-endpoint chain had to
compose. Because `packs[]` rides in the same response, the twin rows cost no
extra request and now appear in interactive search too, not only the scheduled
import; the old chain (`v11Infohash` plus `seedersBySpec`) stays as a fallback
the scheduled import alone can take. A licence-gated repo never gets pack rows,
and Pirate Face withholds infohash and magnet in gated `packs[]` entries as
well (measured on the Gemma repos), so the gate holds at both layers. The
symmetric case works too: once a repo serves v1.1, its v1.0 sibling is listed.
185 tests pass, including three new `pfPackRows` tests built from the measured
live response. The `v11-map` endpoint is noted for the seeding fleet but not
used by the site.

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

