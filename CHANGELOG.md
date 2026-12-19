# Changelog

Keep only the ten most recent entries. Move older entries to Backups/CHANGELOG-archive.md.

## 19 December 2026 · One row per model, and a Sources page (v0.7.1)

The catalogue no longer shows the same model twice: every pack of a repository
folds into a single row led by its best-seeded pack, whose magnet, counts and
check time stand for the model, with a pack count in the row's meta line.
Opening the row lists every pack with its own health line, magnet and full
source comparison, so different hashes of the same model stay visible without
doubling up the page. On At risk the dying pack leads its model's row; on
Popular the busiest pack does; availability filters now read at the model
level, and the hero line counts models and swarms. Sources is also a page of
its own now (`/sources`): the coverage panel opens there with its own title,
description, canonical, social card and sitemap entry, and the nav's Sources
link points at it and carries the same weight as the other links. This
release also carries the daily catalogue torrent already recorded above. At risk now
reads a six hour window: a pack qualifies when every report in the last six hours shows
zero seeders (or a peak of one or two under the 1–2 seeders filter), so a pack seeded two
hours ago is not yet at risk and a positive report in the window disqualifies the pack;
Worth saving, the Pirate Face mirror, is untouched. Changed `lib/catalog.mjs`, `public/listing.js`, `public/listing.css`,
`public/index.html`, `public/sitemap.xml`, `tools/views.mjs`, `tools/build.mjs`,
`public/og-sources-1200x630.png`, `README.md`, `test/catalog.test.mjs`.

## 19 December 2026 · The catalogue as a daily torrent

The full catalogue is now torrented once a day and offered from the footer:
a dated `swarm-catalog.json.gz` plus a README, built on the project's seedbox
from the public snapshot mirror, seeded by the seedbox and a second always-on
box, announced on five open trackers, with 14 days of dumps kept. The footer
carries the magnet and the torrent file; a new `/api/dump` endpoint proxies
the seedbox's magnet file so the HTTPS site can serve it without a
mixed-content block, and `listing.js` upgrades the fallback link to a
clickable magnet when it answers. The README gains a Daily dump torrent
section. Changed `endpoints/dump.js`, `tools/build.mjs`, `public/index.html`,
`public/listing.js`, `README.md`.

## 18 December 2026 · A home page that leads with the search (v0.7.0)

The browse route now opens on a home page instead of a bare table: an eyebrow, a display
headline ("Every AI model torrent. One search."), a single line on what the search does,
and a larger search bar, with the live catalogue straight below so no result sits behind a
click. One factual line carries the numbers behind the box (swarms indexed, torrent sites,
the 15-minute refresh), read from the same catalogue response and written once, from the
first unfiltered load, so a later search never rewrites it. The home page holds the only
`<h1>`; the results heading is an `<h2>` there and is promoted back to an `<h1>` on
Popular, At risk and Worth saving, which drop the hero in `viewHtml`, so every route keeps
exactly one top-level heading. Styling uses the existing qcai tokens in both themes and the
contrast audit passes. Each route now carries its own 1200x630 social card as well, drawn in
the home card's style with a motif for that page (a ranked leaderboard, a thinning swarm, a
ringed beacon) and referenced per view, so a shared link previews the page it opens. Changed
`public/index.html`, `public/listing.css`, `public/listing.js`, `tools/views.mjs`,
`public/og-popular-1200x630.png`, `public/og-at-risk-1200x630.png`,
`public/og-worth-saving-1200x630.png`.

## 18 December 2026 · The front page follows what people open (v0.6.0)

Browse now ranks by model views: opening a model's details counts as a view of it, once
per person per model per day, held in a 24-hour sliding window. The most-opened models
lead the front page; models nobody has opened keep their seeder order, and searches still
rank by relevance. View tracking carries the same spam discipline as the ratings: strict
payload shapes, the model must exist in the catalogue, one view per IP per two seconds
and 120 per hour.

## 18 December 2026 · Worth saving page, model feedback, honest sizes (v0.5.0)

Worth saving is a fourth page mirroring Pirate Face's Worth rescuing picks in this site's
layout: their historic shortlist, re-read from their page bundle every cycle, the
Artificial Analysis capability ranking their page shows, and their unseeded-in-demand
list, each with live magnets, counts, and Pirate Face and Artificial Analysis credited.
An explainer at the top says why the page is the starting point for someone with no idea
what to seed.

Every model row gains anonymous thumbs up and thumbs down buttons. One rating per model
per person, a ten-second wait between rating different models, and server-side shape,
burst and hourly checks; the model must exist in the catalogue to be rateable.

A pack reported under 1 MiB is a stub or junk listing, so its size shows as unknown instead
of kilobytes (measured on a 23 KiB listing for a 35B model). drforbin.ai rows now link to
that listing's own browse search on its site. The status line and its warnings share one
line, and the vote count starts at zero rather than a dash.

Five candidate sources from a third-party review (LibreAI, Open Model Index, Meridian,
Tensorseed, haulr) were measured live rather than taken on trust: none carries swarms the
existing sources do not already cover, so each is recorded under Other sources with its
measured reason instead of becoming a feed.

## 18 December 2026 · Single status line, magnet buttons, per-page metadata (v0.4.1)

All fetch and check information now sits in one line up the top: last successful fetch in
minutes only, with no date, the Refresh button, and the delayed-check and degraded-data
warnings, which moved up from below the results. The Pause updates button is gone; Refresh
alone reloads the catalogue, and the five-minute automatic refresh continues whenever the
page is visible and idle.

Every torrent row gains an Open magnet link beside Copy magnet, handing the magnet to the
browser's configured torrent app, and the expanded source panel gains the same link.
Row expand targets are 40px on touch layouts.

/popular and /at-risk now serve their own titles, descriptions, canonical URLs and social
cards, generated at build time, so crawlers and share previews no longer show Browse's
details for every route.

## 18 December 2026 · Torrent listings, Popular and At risk (v0.4.0)

Browse opens directly on searchable, sortable swarms. Each pack has its own magnet, hash,
source reports and tracker details. Popular ranks recent activity. At risk shows explicit
zeroes, with a separate 1–2 seeder filter and links to known seeded alternatives.

Added Atomic Chat publisher magnets and direct opentrackr reports for public catalogue hashes.
Filter by opentrackr or require the same hash on Pirate Face as well.

Added a 15-minute Vercel Schedule, compressed catalogue cache and hourly GitHub backup.
The site shows successful fetches, delayed checks and stale observations. Unknown counts
stay separate from zero. Added phone layouts, keyboard controls, pausable updates and
catalogue regression tests. Updated the README and sitemap.

## 2026-12-18 — Honest numbers, both Pirate Face packs, and hardening (v0.3.1)

Seeder reports are no longer added together. The NemoChonk card had shown 180 + 221 + 223 = 624
for one shared swarm, counting the same peers three times; every report now stays labelled with
its source, and a swarm's figure is the highest single-source report, so a duplicate mirror can
no longer beat a genuinely stronger swarm. Pirate Face's hidden v1.1 packs surface as their own
rows: the API serves the legacy v1.0 torrent by default while holding the v1.1 pack, so a repo now
shows both (Qwen3-0.6B: v1.0 with 13 seeders, v1.1 with 1, separate swarms). NostrFace keeps
every distinct pack instead of one row per model, which restores the cross-site matches the old
collapse discarded (Inkling-2-Mini shows all three packs again), and the 26 rows whose infohash
field held a git revision are dropped instead of rendering as dead zero-seeder swarms. Matching
respects generations and whole quant tokens: "qwen 3" no longer returns Qwen4, and "Q4_K_M" no
longer matches Q4_K_S.

Hardening: bdecode bounds both loops and caps depth at 32, so a malformed or hostile .torrent
cannot hang the function; Pirate Face requests are spaced, counted and capped (19 outbounds for a
full search against 85 before), and the confirmation fan-out stops at 16 repos ranked by
relevance, with the request-to-list button shown only after a definitive Pirate Face answer,
never on a timeout. The public search path no longer accepts licence terms or sends any keyed
request, so the PIRATEFACE_API_KEY variable is simply unused. Metainfo and scrape fan-outs run
with bounded concurrency, and every catalogue-sourced URL passes an http/https scheme check
before it can become a link. The API response now carries meta.piratefaceRequests, the counted
outbound cost of the query.

## 2026-12-18 — Real seeder counts everywhere a number exists, and two new sources (v0.3.0)

Three sources that showed "not published" now show real numbers, and two "not queried" sites turned
out to be queryable after all, each verified by measurement on 18 December 2026. AI Seedbank rows
carry the live counts its own page renders, read from the swarm-stats JSON it publishes
(`votes.aiseedbank.org/swarm-stats`, joined by infohash). drforbin.ai rows are scraped live from
opentrackr, the one tracker in its magnets that answers an HTTP scrape, and each row names the
tracker it asked; its parser was also widened that day, because the site had moved the magnet ahead
of the class attribute and its rows had silently emptied. modelregistry.io is indexed as a full
source: measured, its page is static server-rendered HTML (no script at all), fifty cards each
publishing seed and peer counts, and each card links a `.torrent` whose metainfo is decoded for
both infohashes and exact size; its metainfo carries no tracker, so its composed magnet is
DHT-only and labelled so. LibreAGI is indexed as metadata: it publishes a signed public
`/catalog.json` (33 models), its torrents are packed private and members only, so its rows carry
licence, size and infohash, no magnet, and a members-only label. New bencode/scrape/metainfo
utilities plus the new parsers are covered by eight new unit tests (18 passing, no dependencies).
The page gains a collapsed-by-default "What changed in this update" block at the top, and the
README's source table, gap list and limitations are rewritten to match what is now measured.
Changed `lib/sources.mjs`, `public/index.html`, `test/assembly.test.mjs`, `README.md`,
`package.json`, `CHANGELOG.md`.

## 2026-12-18 — A real social share card

The Open Graph and Twitter card now point at a purpose-made 1200x630 image, `public/og-1200x630.png`,
replacing the 180px apple-touch icon, and `twitter:card` moves to `summary_large_image` so the card
is shown large. The image is generated in the site's own palette: the masthead's swarm drawn from
the same fixed seed and Bayer dither, cream-over-gold heading, JetBrains Mono labels, scanlines and
grain. `og:image` gains width, height, type and alt text. Changed `public/index.html`,
`public/og-1200x630.png`.

