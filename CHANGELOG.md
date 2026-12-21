# Changelog

Keep only the ten most recent entries. Move older entries to Backups/CHANGELOG-archive.md.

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

## 21 December 2026 · A simpler model list (v0.7.5)

Show one compact row per model with its leading torrent's size and seeder and
leecher counts. Open a model to compare available quantisations and torrents,
see their sources and access magnets and watch controls. Preserve stale markers,
filters and source details while moving secondary information out of the list.

## 21 December 2026 · Clearer sources and torrent details (v0.7.4)

Model rows name sources across all torrents, including Pirate Face when its listing is
on a different torrent. Expanded details show quantisation, revision, format and size
where known instead of numbered packs. Add typo suggestions, torrent-specific watches,
page magnet copying, clearer source observation times and consistent all-results exports.
Fix Worth saving rendering and its model links. Atom feeds remain in development.

## 20 December 2026 · Publish the daily catalogue over HTTPS (v0.7.3)

The daily dump uses an HTTPS data origin. The site verifies a signed release
manifest, displays the actual dump date and links to its matching torrent.
The last published dump keeps its date when a new build is delayed.
`/api/dump` keeps its plain-text response and adds headers for the date and
matching torrent.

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

