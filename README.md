<h1 align="center">Swarm Finder</h1>

<p align="center"><strong>One model, one swarm. Find where open-weight AI models are actually seeded.</strong></p>

<p align="center">
  <a href="https://swarm.qcai.uk">
    <img src="public/promo-header.png" alt="Swarm Finder: one model, one swarm. Open the live app at swarm.qcai.uk" width="960">
  </a>
</p>

<h2 align="center"><a href="https://swarm.qcai.uk">&#9654; OPEN THE LIVE APP: swarm.qcai.uk</a></h2>

<p align="center"><strong>Official Swarm Finder addresses:</strong>
<a href="https://swarm.qcai.uk">swarm.qcai.uk</a> (primary) ·
<a href="https://swarmfinder.xyz">swarmfinder.xyz</a> (redirects to the primary while a separate copy is built) ·
<code>swarmfinder.web3</code> (static Web3 copy on IPFS)</p>

<p align="center">Runs in the browser, nothing to install.
Also served at <a href="https://swarm-finder.vercel.app">swarm-finder.vercel.app</a>.</p>

---

[Browse torrents](https://swarm.qcai.uk/) · [Popular models](https://swarm.qcai.uk/popular) · [At risk](https://swarm.qcai.uk/at-risk) · [Worth saving](https://swarm.qcai.uk/worth-saving) · [Sources](https://swarm.qcai.uk/sources) · [Daily dump torrent](#daily-dump-torrent)

## Free to use

Swarm Finder is free and always will be, with no login, paywall or premium tier.
There are no paid features. Voluntary donations are the only funding option. Monero (XMR)
donations can be sent to `4AEbY2KQJKgb4WftVhDSMi8wzpX5c1vSjfpdGBsqqbzpZEwL8bJW3bnBXrc2SVLBMABjJ5ut3UAs3HnLdFeDLcuoHqoFhXX`.

## Find a torrent

Search by model name, repository (for example `Qwen/Qwen3-0.6B`), quantisation in
the name or infohash. The search box stays beside the catalogue totals, with the
last successful fetch and any source warnings below it. Each page shows up to 50 models.
On wide screens, use **List** or **Grid** to change the results layout without changing
your search, filters or watchlist. On phones, **Menu** opens the navigation.

Browse ranks models by views in the last 24 hours. Opening a model counts once per
person per model per day. Models with no views keep their seeder order. Searches rank
by relevance and also check Pirate Face and resolve repository names through Hugging Face.
On Popular and At risk, search narrows the current view.

**Sort by** changes the order. Open **Filters** to narrow results by source, availability,
licence, quantisation or size. Unknown matches torrents with no label. The button shows
how many filters are active when the panel is closed. Your browser remembers filters
and sorting per view. URL parameters take precedence. **Reset** clears the search,
filters, saved order and Watched only for that view, keeping your stars.

### Compare torrents

Each row shows one model with the leading torrent's size and seeder and leecher counts.
Browse leads with the best-seeded torrent, Popular with the busiest, and At risk with
the qualifying torrent. Stale counts are marked. Every model name links to its own page,
like `swarm.qcai.uk/model/org/model`, which shows its sources and the individual torrents.

### Model pages

A model page compares quantisations, revisions, formats, sizes, short hashes, availability
and check times, and arrives whole with the document: the model's own data rides in the
page, so the listing paints immediately instead of waiting on the catalogue.

Unknown means neither the site's sources nor the model repository supplied a detail. Where
a model's every pack lacks a quantisation, size or licence and the repository states it
unambiguously, the refresh cycle fills it in from the repository itself, and the row keeps
an enrichment marker.

Pirate Face's API can expose a repository's packs per quantisation. Where it does, each
pack is resolved and listed as its own torrent, its quantisation read from that pack's
own file manifest. Where it does not, a repository holding several quantisations claims
none, because which one a given torrent holds cannot be known from here.

### Pack details and verification

Each torrent has its own actions. Expand one for source reports, file counts, licence,
full hashes and tracker details where available. A pack whose torrent file list the site
holds also carries a **Files vs Hugging Face** badge: its files either match the
repository exactly, are a subset of it (one quantisation's own files, which is healthy),
or name files that are not in the repository at all. Different hashes do not necessarily
mean different model files, but peers sharing different torrents do not share pieces.
Listings without a verified hash stay separate. Searches with no results can suggest
nearby model names; hashes are never fuzzy matched.

### Torrent actions

Each torrent row carries three icon buttons with labels for screen readers and tooltips on
hover: a bell that watches the torrent and fills when watched, twin squares that
**copy the magnet** (combining matching listings' trackers and webseeds), and an arrow
leaving a box that hands the **open magnet** straight to the torrent app your browser is
configured to use. **Copy client text** includes the magnet and tracker list. Private and
licence-gated listings link to the source. The app never accepts terms for you. A request
button opens a draft on X when Pirate Face has confirmed that the repository has no listing.

Each source named on a model page links to that listing on the source's own site where
the site has one: Pirate Face and Hugging Face by repository, NostrFace by infohash,
AI Seedbank and Atomic Chat by listing, drforbin.ai through its browse search. OpenFace,
Model Registry and LibreAGI publish no per-listing page, so those names link to the site.

Voting has retired. The former endpoint returns HTTP 410 Gone.

A pack reported smaller than 1 MiB is a stub or junk listing, not a model size, so it shows
as unknown rather than in kilobytes, and Browse, Popular and At risk leave such packs out
entirely. They stay findable through search and complete in the export.

### Watchlist and downloads

Open a model's page and select its star, or select the bell button to watch a particular
hash in this browser on this domain. Open **Watchlist & export** and choose **Watched only**
to show models or torrents saved on the current results page.
**Export list** and **Import list** move your watchlist between browsers or domains.

**Alerts** (in Watchlist &amp; export) turns on browser notifications for watched models in
this browser: one when a model's seeder trend has fallen across two or more consecutive
days, and one when no fresh seeder observation has arrived for over a day. The page checks
while it is open. There are no accounts, no push server and no syncing; the watchlist and
its alerts live in this browser only, and each alert fires at most once a day per model.

**Download** exports catalogue results as JSON or spreadsheet-safe CSV, one row per
torrent. Choose this page or all matching results. All matching results come from one
catalogue snapshot, and both scopes include unwatched models. Incomplete exports are
marked partial. **Copy page magnets** copies one eligible magnet per displayed model,
deduplicates links and reports unavailable or duplicate entries.

**Help & FAQs** at the foot of the page explains counts, torrents, tracker privacy and
daily downloads. It also links to the public GitHub model request form and ways to
report a problem.

## Worth saving

For visitors with no preference of their own, [Worth saving](https://swarm.qcai.uk/worth-saving)
mirrors Pirate Face's Worth rescuing picks in this site's layout: their historic shortlist,
the Artificial Analysis capability ranking their page shows, and their models that people
are downloading with no seeders. The choices are Pirate Face's and re-read from their page
every refresh cycle; only the presentation, live counts and magnets are ours.

## Sources

Every torrent site Swarm Finder reads has its own page: [Sources](https://swarm.qcai.uk/sources)
opens with each site's listing count, how many listings carry live counts, when the site was
last read successfully and when it was last attempted, plus the notes on how each feed is
treated: the same coverage panel every page carries, with its own search
listing and social card. A feed that failed its last refresh also names why, so
"the snapshot outgrew our body cap" reads differently from "the site went away".
Each site also shows whether it answered the refresh cycle's ping
and when it last did: a gold dot with the age of its last answer while it is up, a red one
with that age while it is down. Any HTTP response counts as answering, whatever status it
carries; only a timeout or a network failure is a miss. The UDP tracker has no HTTP ping,
so its state comes from the cycle's own scrape.

## Own tracker

Swarm Finder runs its own dedicated tracker, `swarmfinder.qcai.uk:6969` (UDP), and
every magnet the site composes announces to it alongside the source trackers. The tracker is
restricted to packs the catalogue lists, so a torrent that is not on the site does not belong
on it; that restriction lives in the tracker software, not in this repository, so this repo
does not verify it. Announcing lets the tracker and other peers see the IP address and port
a torrent client uses, which is inherent to BitTorrent. Magnet infohashes are unchanged by
the added trackers, so every listing stays inside its original swarm.

## Daily dump torrent

The whole catalogue is packed as a torrent once a day and seeded around the
clock, so the list survives even if this site is down: a dated
`swarm-catalog.json.gz` (one key per site feed, the same data the site reads)
plus a README, announced on open trackers. The magnet and torrent file for
today's dump are under **Help & FAQs**. The daily magnet is also available at
<https://data.qcai.uk/latest-magnet.txt>. Seeders welcome. The live site
stays the better tool: it refreshes daily, and search, At risk and
Worth saving only exist there.

## What the numbers mean

- **Browse** shows the lead pack of each model: the highest recent seeder report with
  leechers from that same source. If only old data exists, the latest known report is marked
  stale. A dash means unknown.
- **Popular** leads each model with its busiest pack: the highest recent sum of seeders and
  leechers from one complete report per hash. Ties between reports favour the newest. Zero
  activity and partial counts do not qualify. Mirrors may see the same people, so their
  counts are never added together.
- **At risk** reads a six hour window: a pack qualifies when every report in the last six
  hours shows zero seeders, so a pack that was seeded two hours ago is not yet at risk, and
  a positive report anywhere in the window disqualifies the pack. Choose **1–2 seeders**
  for packs whose six hour peak is one or two. The qualifying pack leads the model's row,
  and any seeded packs of the same model sit inside it. A tracker can miss peers on other
  trackers or DHT. Between daily updates the last ranking is shown as historical once
  the six-hour window has passed. Zero is a reason to check a pack, not proof the model has disappeared.
- **Trackers** counts distinct tracker URLs in the magnet or, if absent, the tracker reports
  published by the source. Expand the row to see the available breakdown. Listed endpoints
  can be offline. Webseeds and completed downloads are separate from current peers.
- **DHT estimate** counts the distinct peers that answered holding a swarm in the DHT when
  the site's own estimator last walked it (daily, every v1 hash in the catalogue). It is a
  labelled point-in-time estimate beside the tracker counts, never added to them, and it
  stops being shown two days after it was measured. A missing estimate means the estimator
  has not covered that hash yet, not that the swarm is empty.

## Coverage and freshness

The status line at the top carries all fetch and check information: the last successful fetch
in minutes, any delayed-check or degraded-data warning, and Refresh. **Sources** shows
per-source times, incomplete attempts and coverage. Expand a row for the time a source
measured its swarm when published. These can be much older than the fetch. Times are local to
the browser. Rows older than an hour are excluded from current rankings. When an expected
tracker time is missing the report is also excluded. Where no measurement time is published,
for example on Pirate Face and Model Registry, the original fetch time is used.

| Source | What is checked |
|---|---|
| [opentrackr](https://opentrackr.org/) | Batched HTTP scrapes for independently listed public hashes. No tracker-only or private listings |
| [Atomic Chat](https://huggingface.co/AtomicChat) | Published magnet files and the separate IQ2_S publisher post |
| [OpenFace](https://openface.co/) | Model entries in the compact snapshot, packing details, counts and tracker check times |
| [NostrFace](https://nostrface.co/) | Model archives, including distinct packs, tracker time, quantisation and completions where supplied |
| [AI Seedbank](https://aiseedbank.org/models) | Public listings joined by hash to published counts and per-tracker results |
| [Pirate Face](https://pirateface.co/) | Rotating anonymous sample of up to 8 repositories a run, plus bounded Browse lookups. Both advertised packs appear when their hashes can be resolved |
| [drforbin.ai](https://drforbin.ai/) | Listed magnets and an opentrackr scrape for each hash. Only that tracker's view |
| [Model Registry](https://modelregistry.io/) | Published seeds and peers, plus a bounded batch of torrent files for hash verification. Peers are not assumed to be leechers |
| [LibreAGI](https://libreagi.com/) | Metadata for members-only torrents. No private tracker checks |
| [Mistral](https://x.com/MistralAI/status/2133584867233268201) | Curated publisher magnets linked to matching public reports |

Coverage depends on public catalogues. Pirate Face has no complete bulk feed verified here,
and the sample and live search do not enumerate all quantisations. Hugging Face hosts files
and helps discover names. It supplies no swarm counts. Datasets are excluded from model feeds.
Candidate sources are measured before anything is added: LibreAI, Open Model Index, Meridian,
Tensorseed, modeltorrent.org, DuckWeights and haulr were re-checked live on 18 and 22 December
2026, and the PyroSoft Model Archive on 23 December; none carries swarms the existing sources
do not already cover, and PyroSoft's magnets are differently packed copies of models the
site already lists. Each is recorded with the measured reason it is not a feed.

The **Pirate Face + opentrackr** filter requires an exact Pirate Face hash with a recent
opentrackr report. A report is evidence of tracker coverage only. The tracker cannot tell
which models a hash represents. Its missing entries never count as zero. A bounded sweep
checks up to 4,500 public hashes in batches of 30, resuming from its cursor if delayed.
Publisher file discovery checks up to 60 magnet files from the first 500 Atomic Chat repositories.
The IQ2_S post and the current repository magnet have different hashes and are shown separately.

## Refresh and deployment

The catalogue permits up to four uncached, expensive requests a minute and twelve
an hour across visitors. Complete responses can be reused by Vercel's CDN for
15 minutes, so cached counts can lag. When this budget is exhausted,
the browser fetches a compressed saved snapshot and performs browsing, search,
filtering and pagination locally. It shows the snapshot time; viewing
ranks unavailable in the snapshot are labelled rather than invented. A packaged
snapshot is the last fallback if the snapshot endpoint is unavailable. Search and
model requests use saved catalogue data by default; API clients can request a live
source lookup with `live=1` when capacity permits. The browser can export all matching saved rows when the API is unavailable. These exports are marked partial. Related versions and live history still require the API. Cache eviction and concurrent instances
can weaken the shared budget.

The private Vercel Schedule emitted by `tools/build.mjs` targets daily. Hobby includes a
[15-minute timing window](https://vercel.com/docs/schedules/limits). A 31-day month targets
31 runs before manual invocations, out of 5,000 shared team runs. This uses Schedules beta.

`endpoints/refresh.js` runs the source adapters in `lib/import.mjs`. Each cycle also
enriches unknown quantisation, size and licence details from the model repository, capped
at 200 repositories per cycle with the best-seeded models first, cached per repository for
a week, and pings each
source site once for the Sources page indicators. A second Hugging Face pass pins
pack-level quantisations the model pass cannot: the repository tree at the exact commit
a torrent was cut from gives a single tag, a revision-pinned dtype, a weight file matched
by byte size, or the whole repository (shown as "All N quantisations"). Same feed, same
budget, same weekly cache. Facts measured from Hugging Face persist through a
repository's deletion: a failed re-fetch keeps the last good labels, dead
repositories back off to weekly retries, and nothing reverts to unknown. A
family pass pulls Pirate Face's lineage for every model, the repositories
quantised, finetuned or modified from it, grouped and counted the way their
page groups them and shown on the model page with its seeded head; budgeted
per cycle, cached a week, bookkeeping rows in the `family` feed. A failed, empty or sharply
truncated import retains its last good rows. Compressed torrent details are split into
content-addressed chunks. The changing reports reference those chunks in a manifest written
last. The estimated write budget is capped at 4,800 units per UTC day. [Runtime Cache
allowances](https://vercel.com/docs/pricing) are shared, so traffic and other projects
can affect availability. No database or authenticated tracker key is required.

The hourly GitHub workflow keeps a compressed backup and the legacy OpenFace snapshot on
the rolling [mirror release](https://github.com/chloecaffeinexo/swarm-finder/releases/tag/openface-snapshot).

A daily GitHub workflow (`.github/workflows/dht-estimate.yml`) walks the DHT for every v1
infohash in the catalogue and publishes the peer estimates to the `dht` data branch. The
refresh cycle ingests `dht-latest.json` from there daily, into its own cache entry,
so a stopped or failed estimator changes nothing about the catalogue. The dependency
(`bittorrent-dht`, in `tools/dht/`) runs only inside that workflow; the site and the CLI
stay zero-dependency.

A weekly GitHub workflow (`.github/workflows/archive-snapshot.yml`) saves the site's public
pages to the Wayback Machine every Tuesday at 03:00 UTC, so the site stays viewable through
the Internet Archive if it is ever down. A failed save fails the run.
Scheduled jobs can run late. If the cache is missing or overdue, the server checks the backup.
The site flags delays over 26 hours. A warm instance reuses data briefly and the CDN may
serve a response for up to 90 seconds. The page checks for updates hourly when
visible and idle. Keep the pointer inside the results or select Refresh to control this.
Refresh reads the latest available snapshot. It does not force every tracker to respond.

## Run locally

Use Node.js 22 or newer. No frontend compilation is needed. Deployment runs `node tools/build.mjs` to package the static files, routes, headers and private schedule using the Build Output API.

```sh
npm ci
npm test
npm run contrast
npm start
```

Open [localhost:8787](http://127.0.0.1:8787/). The local server reads the public mirror.
To exercise the importer instead, use a local snapshot outside the repository.

```sh
node tools/catalog.mjs /tmp/swarm-catalog.json.gz
SWARM_SNAPSHOT=/tmp/swarm-catalog.json.gz npm start
```

`GET /api/catalog?view=popular&page=1` serves the paginated interface; the full parameter
list and response fields are documented under **Public API** below.

## Public API

All endpoints are read-only `GET` (or `HEAD`), return JSON unless noted, and never trigger a
fresh crawl per visitor: they read the cached catalogue, which refreshes on its own schedule.

Every read endpoint (`/api/catalog`, `/api/dump`, `/api/history`, `/api/status`,
`/api/visits` and the feeds)
shares one per-address limit: 600 requests an hour and a 20-request burst window of 10 seconds.
Responses carry `X-RateLimit-Limit` and `X-RateLimit-Remaining`; a 429 carries `Retry-After`.
The view endpoint has its own tighter limits. The limits key on the platform-set
forwarded address, never a client-supplied `x-forwarded-for` entry.

### `GET /api/catalog`

The paginated catalogue. Parameters:

| Parameter | Values |
|---|---|
| `view` | `browse` (default), `popular`, `at-risk`, `worth-saving` |
| `page` | 50 models per page, starting at 1 |
| `q` | Optional. Model name, `owner/name`, or a 40/64-character infohash. Capped at 200 characters; longer queries return `400`. On `browse` a text query also consults live sources, with a 16-second budget. |
| `source` | `openface`, `nostrface`, `pirateface`, `aiseedbank`, `drforbin`, `modelregistry`, `libreagi`, `atomicchat`, `mistral`, `both` (Pirate Face listing plus a recent opentrackr check) |
| `availability` | `seeded`, `magnet`, `zero`, `unknown` on `browse`; `low` (1–2 seeders) on `at-risk` |
| `license` | An exact licence id, or `unknown` for packs with no licence label. Matches any pack of the model. |
| `quant` | A case-insensitive substring of the quantisation, or `unknown`. Matches any pack of the model. |
| `minSize` / `maxSize` | Bytes. A model matches when any pack's size falls inside the range. |
| `sort` | `repo`, `sizeBytes`, `seeders`, `leechers`, `trackerCount`, `checked`, `activity`, `views` |
| `dir` | `asc` or `desc` |
| `export` | `1` returns compact rows for all matching results from one snapshot, capped at 20,000 models. The response has `rows`, `partial` and `lastFetch`; it is not cached. |

Each model item carries `repo`, `hash` (v1 infohash), `magnet`, `trackers`, `packs` (one entry
per pack with its own hash and listings, and `dht` with `peers` and `at` when a fresh DHT
estimate exists for that hash), `seeders`, `leechers`, `checked` (last observation
time), `stale`, `sizeBytes`, `license`, `spec`, `quant`, and `views`. A missing or
`null` field means unknown, never zero. `worth-saving` returns `sections` and `meta` instead.
Exports (`export=1`) carry the estimate as `dhtPeers` per row. The URL fields (`sites[].url`,
`sites[].torrentUrl` and `sites[].magnet`) are raw upstream values: a consumer must check the
scheme before using one as a link target.

Every response also carries freshness fields: `lastFetch` (last successful source fetch),
`partial` (a live lookup did not finish), `degraded` (serving saved reports because refresh
is unavailable), `mirror` (the data came from the backup mirror), `sources`, one entry
per site with its own `count`, `measured` (rows with counts), `failedScrapes`, `fetchedAt`,
`attemptedAt`, `latestObservedAt` and any partial-batch fields, `pings`, one entry per
source site with its current answer (`ok`), the time of the cycle's ping (`at`), the most
recent answer (`lastOk`), the most recent miss (`lastFail`) and the consecutive miss count,
and the facet lists `licenses` and `quants` that the filter dropdowns are built from. These
are the numbers the Sources page shows. Two more response fields carry health: `dht`
(published, hashes, ageHours, coverage, stale and expired, recording the state of the daily DHT
estimator, rendered on the Sources page beside the source pings) and `budgets` (the
enrichment and Pirate Face queue depths, read by the CLI's `health` and `check`). A `503`
body carries `offline` pointers to the daily dump and the mirror snapshot, for tools that
catch the site mid-refresh being down.

Cache headers: `s-maxage=60, stale-while-revalidate=30` on healthy responses; `no-store`
whenever `partial` or `degraded` is set. Errors: `400` over-length query, `405` other methods,
`413` when an export exceeds the limit, and `503` when no catalogue is available at all.

### `GET /api/dump`

Plain text: the current daily catalogue torrent's name, infohash and magnet, plus a one-line
pointer to the live site. The site verifies the signed release manifest. The response includes
`X-Swarm-Dump-Date` (UTC) and `X-Swarm-Dump-Torrent` (the matching dated HTTPS file).
Cached for 15 minutes. If a build is delayed, the previous published release keeps its original
date. Returns `502` with a fallback link if the manifest is unavailable or invalid.

### `GET /api/history?repo=<owner/name>`

The model's seeder history from this site's own refresh cycles: one value per UTC day, the
best known seeder count of the model's leading torrent that day, kept for thirty days.
`?days=N` widens the window from the default seven up to thirty (`?window=` is the older name
for the same thing). The response carries `repo`, `window` (the requested window), `days` (UTC
dates), `seeders` (one entry per day, `null` when no count exists), `direction` (`rising`,
`falling`, `steady`, or `unknown` when there is only one observation), `delta` (the change over
the window, `null` when unknown) and `streak` (consecutive days at two seeders or fewer, only
present when one or more). Cached for 15 minutes. `404` when the model has no history yet. The
history starts from the day the feature deployed; it is not backfilled from the daily dumps.
At risk rows on `/api/catalog?view=at-risk` carry the same `streak` per model.

### `GET /api/status`

The machine-readable live/cached state: `live` (the catalogue refreshed recently and is not
degraded), `serving` in words, the last fetch time and age, model and swarm counts, per-source
health and the DHT estimator's publication state. On catalogue failure it answers `503` with
`offline` pointers to the daily dump and the release snapshot. Cached for a minute.

### `GET /api/visits?days=N`

Aggregate visit counts, 1 to 30 days: total visits, distinct visitors, returning visitors, the
share from known AI agents and bots, and the busiest crawler families under `crawlers`. A visit
is a counted page view, and there are two ways one is counted: a browser that runs the page
script sends the cookieless ping, and a crawler that never runs it is counted on the server from
the page request to the model page it read, which is the only place a crawler is visible at all.
Cookieless and aggregate-only: a visitor is a one-way hash of the address and browser family,
rotated monthly, so the visitor column counts the clients that ran the script and no crawler ever
adds a visitor. No addresses, user agents or per-person records are stored. The privacy policy at
`/privacy` states this in plain words. Cached for 5 minutes.

### `GET /feeds/<view>.atom`

Atom feeds for feed readers: `popular`, `at-risk` and `worth-saving`, each listing up to 50
models with the site's own ordering, a link to the model and its magnet where one exists.
Published by the daily refresh cycle and served from the cache; an entry keeps its
publish time while it stays in the list and receives a new one if it returns after leaving.
`Content-Type: application/atom+xml`, cached for 15 minutes. `503` when no fresh publication
exists, `429` when the shared read limit is reached. The page head carries the three feeds as
`link rel="alternate"` entries.

Each feed also publishes as JSON at `GET /feeds/<view>.json`: the same entries with the model
page URL and magnet, plus the feed's own timestamps, for scripts and agents. The Atom feed
advertises its JSON alternate with `link rel="alternate" type="application/json"`.

### Machine readability

Model pages embed one schema.org `Dataset` per model as JSON-LD, with one `DataDownload` per
pack (magnet, infohash, size, quant, licence, seeders, leechers, sources, DHT peer estimate),
read from the same live snapshot the catalogue serves, so the data is extractable without
running JavaScript. The same item is embedded as plain JSON beside it, which is what lets
the page render its own listing with the document instead of after it. `GET /sitemap-models.xml` lists every current model page plus the three
feeds, regenerated from the snapshot; `robots.txt` points at it beside the static sitemap of
site routes. `/docs` documents the whole public surface with copyable examples,
`/openapi.json` publishes the OpenAPI 3.1 contract, `/mirrors.json` and `/origin.json`
publish the mirror directory and origin provenance statement, and `/llms.txt` gives agents
the same orientation in one copyable file.

## Help improve it

Bugs, vulnerabilities, source suggestions and small tested PRs are all welcome, including
agent-assisted ones: [CONTRIBUTING.md](CONTRIBUTING.md) sets out the standards, and the site
footer links the issues labelled `help wanted`. Forks and mirrors are explicitly welcome: the
daily dump and public API are designed so an independent mirror can stand on its own. The
privacy policy at [swarm.qcai.uk/privacy](https://swarm.qcai.uk/privacy) states in plain
words what the site does and does not collect: no accounts, no tracking cookies, aggregate
visit counts only.

### Command line

`tools/cli.mjs` is a single zero-dependency Node 22 script for shell use. It reads only the
public API and reports a 429 rather than working around it. `SWARM_URL` overrides the site.

```text
node tools/cli.mjs search qwen            # first page of matches, with magnets
node tools/cli.mjs show owner/name         # one model's packs
node tools/cli.mjs magnets "qwen 3"        # magnets only, one per line
node tools/cli.mjs magnets --view at-risk --limit 20
node tools/cli.mjs history owner/name      # seeders by day and the 7-day direction
node tools/cli.mjs history owner/name --days 30
node tools/cli.mjs browse|popular|at-risk|worth-saving
node tools/cli.mjs watchlist --file my-watchlist.txt
node tools/cli.mjs dump                    # the daily catalogue magnet
node tools/cli.mjs health                  # catalogue freshness, sources, pings, budgets
node tools/cli.mjs check                   # silent when healthy, one line per problem
```

### Bulk use

For bulk consumption take the hourly compressed snapshot from the rolling
[mirror release](https://github.com/chloecaffeinexo/swarm-finder/releases/tag/openface-snapshot)
instead of walking the paginated API. It is the same normalised catalogue, versioned by
upload time, and it costs this site nothing to serve.

The watchlist stays in the browser. Search terms, sort order and catalogue filters
are sent to the API to fetch results. Opening a model and voting send separate requests.

The interface uses labelled controls, keyboard disclosures, sortable table headers, text
status and visible focus. Every expandable section starts closed, opens only by your
choice, and never remembers an open state: returning to the site shows everything
compacted again. Phone layouts show labelled values in reading order. Light and
dark themes share a contrast audit. The saved theme persists in local storage.

Publish each software update with a new package version, changelog entry and matching GitHub
tag and release. Verify both [swarm.qcai.uk](https://swarm.qcai.uk/) and
[swarm-finder.vercel.app](https://swarm-finder.vercel.app/) against the same production
commit. Data refreshes update only the rolling mirror.

## Independent saved editions

Run `node tools/build-edition.mjs --snapshot data/release-fallback.json.gz --out <new-directory>` for a local preview. The resulting partial edition supports search, filters and pagination in the browser. It includes model pages, exports, three themes and freshness warnings. Serve the directory at the root of a static web server.

The independent Linux collector in `tools/daily-collection.mjs` requires explicit `--live` to fetch sources. Its daily run checks prior listings, validates the new edition and retains the last accepted version on failure. The optional Linux units are in `deploy/linux`. The current Vercel deployment uses its existing daily refresh and packaged browser fallback.

Keep the collector's state private. New ledgers and checkpoints use gzip and older JSON remains readable. Immutable staging files can share storage with the edition store. Use separate backups and plan disk capacity for retained editions. Run `node --test test/offline-suite/*.test.mjs` with the packaged snapshot or set `SF_SNAPSHOT_PATH` to a saved feed archive.

## Something not working?

Please tell me, so I can fix it as soon as I can.

- [Open an issue](https://github.com/chloecaffeinexo/swarm-finder/issues) on GitHub. This is the
  better route, because it stays visible to anyone else hitting the same thing.
- For security vulnerabilities or sensitive bugs, report privately via a
  [GitHub security advisory](https://github.com/chloecaffeinexo/swarm-finder/security/advisories/new)
  (see [SECURITY.md](SECURITY.md)).
- Or [DM me on X](https://x.com/_QCAI) at @_QCAI.

All of it is welcome: a site that has moved or changed its API, a model that should be listed,
something that looks wrong on your phone, a contrast problem, or the tool being wrong about
something. If a source stops working, say which one and what you saw.

## Licence

MIT, in [LICENSE](LICENSE). The source is on
[GitHub](https://github.com/chloecaffeinexo/swarm-finder), and the tool is listed under
"Open source" on [dev.qcai.uk](https://dev.qcai.uk).

---

<h3 align="center"><a href="https://swarm.qcai.uk">Try it now: swarm.qcai.uk</a></h3>
