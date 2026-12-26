# Changelog

Keep only the ten most recent entries. Move older entries to Backups/CHANGELOG-archive.md.

## 26 December 2026 · Resilience, mirrors, richer discovery and accessibility (v0.10.0)

The catalogue reuses complete responses for five minutes and limits uncached
work to four requests a minute and twelve an hour across visitors. Browsers
wait when the catalogue is busy. The scheduled refresh now runs hourly.

The homepage, API documentation and privacy policy have new share images.
Every page type includes large Twitter cards and Open Graph metadata.
The sitemap now includes the documentation and privacy policy.

Model links no longer change whenever the seeder count changes. Opening a
model in the same tab keeps the count for comparison. Existing links still
work. Snapshot pages include a torrent summary for readers without JavaScript.

The outage notice appears earlier, and while daily dumps are unavailable the
site skips the failed request and marks downloads unavailable. The homepage
reserves space for the seeder explanation and long API URLs wrap on phones.

The banner now says the daily data dumps have been fixed and are working as
normal. It uses a separate notice, so the footer dump links stay available,
and it disappears automatically 48 hours after the time set in notices.json.

Browser version 2 watchlist exports (models and torrent hashes) now load cleanly
in the CLI without sending the full export off-device. Unknown or malformed JSON
is rejected locally before any request, only exact model matches are resolved,
and pack-only hashes are preserved and reported explicitly.

Model pages now include a 7-day and 30-day history selector showing change delta,
observed days and missing-day gaps, while sparse histories stay unknown. Local
browser alert controls show permission state, last check time, active triggers,
recovery steps when blocked, and an explicit off switch.

Catalogue discovery adds exact owner, format, shared hash and minimum recent
seeder filters. Combined pack filters apply to the same torrent pack across both
search results and exports, keeping unknown counts distinct from zero.

Model torrent rows display exact shared infohashes and known packing or revision
notes beside magnet actions, verification badges state that filename checks do
not prove file contents or safety, and the documentation adds a packing,
verification and seeding guide.

`llms.txt`, the API docs and the privacy policy now match the new filters,
30-day history, browser watchlist export format and local alert storage. Rate
limit (429) responses include `Retry-After` and offline fallback links, and
`/api/catalog?export=1` supports snapshot-bound `exportPage` and `exportLimit`
pagination.

`/api/status`, `tools/cli.mjs` and the hourly health-check workflow now report
explicit daily dump states (current, delayed past 36 hours, unavailable or
unknown) alongside retained rows from failed sources, without affecting
unrelated catalogue reads.

Model refresh preserves keyboard focus on open disclosures, history controls
and watch buttons, history switches announce their new trend to screen readers,
reduced-motion rules disable animations and smooth scrolling, narrow screens
wrap filter inputs and long metadata cleanly, and Atom feed entries keep stable
IDs and timestamps across updates.

An offline coverage and metadata gap audit (`lib/coverage.mjs` and
`tools/coverage-report.mjs`) measures per-feed unique and exclusive hashes,
revision completeness, unknown quantisation share, sampling age, enrichment
yield and DHT expiry or qualification counts from local snapshots. Outgoing
requests share a consistent `swarm-finder/0.10` User-Agent, and Hugging Face
metadata enrichment stops early on consecutive upstream failures while keeping
previously cached facts.

Read-only hot routes (`/api/catalog`, `/api/status`, `/api/history`, feeds and
`/sitemap-models.xml`) now memoise flattened rows, grouped packs and generated
sitemaps per snapshot in memory, support conditional `ETag` and `If-None-Match`
`304 Not Modified` responses with `stale-while-revalidate` cache headers, and
coalesce daily dump probes in memory for 60 seconds.

Worth saving now records explicit `live`, `retained` and `unavailable` states
with `observedAt` and `retainedAt` timestamps, retains all three sections when
an upstream fetch fails, and states clearly when Pirate Face's picks are
unavailable instead of showing silent empty tables. Partial-feed failures in
`collect` record `retainedAt` while preserving prior rows and leaving healthy
sources unaffected.

An independent mirror publisher (`tools/publish-mirror.mjs` and
`docs/mirroring.md`) adds cold-start and incremental builds into fresh staging,
enforces the three-healthy-source floor, quarantines unexpected model drops
over 35% while leaving the previous generation live, honours HTTP 429
`Retry-After` backoff, retains at least two verified generations for instant
rollback, and requires independent operators to publish under their own
identity. `docs/continuity.md` and a public mirror operator checklist in
`CONTRIBUTING.md` document restoring from public inputs without production
keys, isolation drills, 75% quota hard-limit budgeting and succession
boundaries. `tools/build-mirror.mjs` now supports `--source-archive` and
`--manifest` to emit a deterministic public `source-archive.json.gz` (excluding
private and untracked notes) alongside `release-manifest.json` formatted for
end-to-end verification with `tools/verify-release.mjs`.

Source-specific catalogue feed loaders are now extracted out of `lib/import.mjs`
into modular adapters under `lib/adapters/` with a documented normalised row
contract, contributor review checklist (`docs/source-adapters.md`) and offline
fixture template (`test/fixtures/source-adapter-example.json`). The CLI
(`tools/cli.mjs`) adds bulk-magnet parity across `at-risk` and `worth-saving`,
discovery filter flags (`--owner`, `--format`, `--hash`, `--min-seeders`),
paginated export support (`--page`, `--limit`, `--all-pages`) and explicit
`stderr` warnings for truncated, partial, retained or unavailable responses.
`public/openapi.json` publishes a tested OpenAPI 3.1 contract linked from
`/docs` and `/llms.txt` and validated directly against live endpoint handlers.

Documentation links across `README.md`, `CONTRIBUTING.md`, `public/docs.html`
and `public/llms.txt` are verified by an automated link and anchor test
(`test/docs-links.test.mjs`), and `SECURITY.md` documents the private GitHub
Security Advisory route for vulnerabilities and sensitive bug reports.

The CLI (`tools/cli.mjs`) and browser catalogue loader (`public/listing.js`)
now use bounded exponential-backoff retries (at most two retries for transient
network or 502/503/504 errors, honouring short `Retry-After` values up to a
cap and fast-failing on 4xx). Bulk exports (`/api/catalog?export=1`) now report
`cap`, `headroom`, `utilisationPct` and `capWarning` (from 75% of the 20,000-row
cap), surfaced in `public/openapi.json` and CLI `stderr` warnings.

`lib/coverage.mjs` now reads both wrapped and bare top-level rolling snapshots
directly, and quantisation parsing across `lib/sources.mjs` and `lib/hf-meta.mjs`
now recognises `NVFP4`, `MXFP4`, `FP4`, `INT4`/`INT8`, `EXL3`, two-decimal and
hyphenated `BPW` tags and `N-bit` tags while extracting quantisation from
LibreAGI and Dr. Forbin listings.

A final WCAG accessibility pass across dark and light themes at 1280px and 320px
corrected model-page heading order (H1 to H2), made documentation code blocks
keyboard-focusable, moved focus to the skip link when dismissing the site notice,
preserved focus across model-page controls on refresh, and raised undersized touch
targets and mobile model links to at least 40px. Atom feeds now include
`<author><name>Swarm Finder</name></author>` for RFC 4287 compliance.

## 23 December 2026 · The other listings read like Worth saving's (also v0.9.7)

Browse, Popular and At risk now use the Worth saving table layout, with
magnet actions and ratings. At risk has a separate days-at-risk column.
Download counts are shown where the Worth saving mirror provides them.
Rankings and downloading counts remain alongside model names, and the
seed counts retain their context and freshness notes. Desktop and mobile
rows now use the same typography, spacing and rating buttons throughout.

## 23 December 2026 · A crawler's read is counted, because a crawler never runs the script (also v0.9.6)

The visit counts had a blind spot the size of the traffic. The only thing that
fed them was a JavaScript ping from the page, and the readers this site has most
of do not run scripts. Measured over one hour on 23 December 2026: 1,945
requests, 1,359 of them from known AI agents, 1,247 of those on model pages, and
the counter read zero for all of it. `meta-externalagent` alone read 1,234
distinct model pages in that hour.

The `/model/<repo>` page function now counts the read it is already serving,
before it answers. Only the `llm` and `bot` classes are counted this way, so a
human page view cannot be counted twice; the one overlap is a crawler that does
run scripts, whose ping and page request both count, a handful of requests an
hour next to thousands. The counts land in their own small item per UTC day,
`swarm-crawls-v1-<date>`, holding per-family counters and one tally per hashed
address and nothing else (no digests, no times), and one address stops
contributing after 300 reads in a day. `GET /api/visits` merges them into the
same row, so a day's visits are page views however they were observed, `llm` and
`bot` carry the real share, and a new `crawlers` array names the busiest families
(`node tools/cli.mjs visits` prints them under each day). `GoogleOther` and the
other agents that arrived this year were added to the agent list: its user agent
carries no `bot` token, so it was being read as a person.

Two things this does not do, said here rather than discovered later. The seven
static pages (home, Popular, At risk, Worth saving, Sources, docs, privacy) are
served from the CDN with no function in the path, so only the ping counts them;
crawlers read the model pages, which is where the count now lives. And a crawler
is a page view, never a visitor: the visitor column is still the monthly-rotated
hash of address and browser family, and a client that sends no ping adds none to
it.

Verified: 220 tests pass, including three new ones (a crawler page request
counted, a human page request not counted, the families merged into the day's row
and the per-address cap stopping a single machine), plus a live check against
`tools/local.mjs` with a Googlebot user agent on a model page (counted, and named
in `crawlers`), a `meta-externalagent` user agent (counted as an agent), a
browser user agent (not counted), a `HEAD` request (not counted) and the home
page (not counted, as the runbook now says).

## 23 December 2026 · Page views in the Vercel dashboard, honestly in the policy (also v0.9.5)

Vercel's own cookieless analytics now counts page views on every page: the
listing shell, the model pages, the docs and the privacy page all carry the
one-line script, and the counts land in the Vercel dashboard next to the
deployment logs. It sets no cookies and sends no identifiers, and it changes
nothing about the site's own public aggregate ping, which remains the record
at /api/visits. The privacy policy says so in the same plain words: the
short version no longer claims no analytics scripts of any kind, and a new
bullet names the host's page-view counting for what it is. Analytics needs
the one-time toggle in the Vercel dashboard; the script is harmless until
then.

The weekly archive run's final honesty check also learned to read what it
verifies: the catalogue API serves its JSON gzipped and the Wayback replay
hands the bytes back without the header, so the check that proves the
archived export carries rows was parsing compressed bytes and failing a
run whose capture was good. `--compressed` turns the capture back into
readable JSON.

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

Added a portable offline/read-only mirror builder (`tools/build-mirror.mjs`)
that turns a feed snapshot into a self-contained local site (`index.html` with
embedded search, script-free `owners/` pages, `status.json` and
`recovery.txt`) with zero network calls, bounded gzip decompression, strict
HTML/URL sanitisation and staged output replacement.

Added signed release provenance tooling (`public/origin.json` unsigned schema
awaiting offline signing, `docs/provenance.md`, `lib/provenance.mjs` and
`tools/verify-release.mjs`) using built-in Ed25519 and SHA-256 verification
to report data, code, freshness and address separately across five distinct
labels with rollback, revocation, rotation and historical-read support.

Added a public mirror directory (`public/mirrors.json`) and bounded fallback
helper (`lib/mirrors.mjs`) that separates verified, stale and unverified
mirrors, rejects arbitrary user-supplied URLs, and exposes verified mirror
alternatives in `/api/status`, `/api/dump`, `tools/cli.mjs` (`status` and
`mirrors`), `/docs` and `/llms.txt`.

