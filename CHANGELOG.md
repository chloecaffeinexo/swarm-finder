# Changelog

Keep only the ten most recent entries. Move older entries to Backups/CHANGELOG-archive.md.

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

## 2026-12-18 — The README stops describing the page's visual style

The README's look section is gone, and the accessibility section keeps its accessibility facts
without the styling internals that sat beside them. Nothing on the page changed, and the release
notes of every previous release were checked and carry none of that material. Changed `README.md`.

## 2026-12-18 — Audit pass: security headers, API guards, a mirror guard and a test suite (v0.2.1)

A full audit against the live site (byte-identical to `public/index.html` when checked) hardened
both without changing any result the page shows. `vercel.json` returns to the repo with a
Content-Security-Policy (self, Google Fonts, no framing, no plugins) plus `X-Content-Type-Options`,
`X-Frame-Options`, `Referrer-Policy` and `Permissions-Policy` on every route, and sets the search
function's `maxDuration` to 30s so a slow upstream degrades to partial results instead of a
platform timeout. `/api/search` now rejects non-GET requests with 405 and queries over 200
characters with 400, caps the error message it echoes at 200 characters, and adds
`stale-while-revalidate=600` to its cache policy; the page applies the same 200-character cap
before calling it. Per-call upstream timeouts drop from 25s to 8s, inside the function budget,
while the two big catalog downloads keep their own longer ones. `tools/trim-openface.mjs` now
refuses to publish an empty mirror, so a garbage OpenFace snapshot can no longer blank the release
asset every search fetches first, and the snapshot workflow gains `timeout-minutes: 20`. A
dependency-free `npm test` suite (`test/assembly.test.mjs`) locks the matching, ranking and
infohash-clustering behaviour: ten tests, all passing. Changed `vercel.json`, `api/search.js`,
`lib/sources.mjs`, `tools/trim-openface.mjs`, `.github/workflows/openface-snapshot.yml`,
`public/index.html`, `package.json`, `README.md`, `test/`.

## 2026-12-18 — The README points hard at the live app, with a hero image

The README opens with a centred hero: the title, the one-line pitch, a 1920x480 banner in the site's
own palette (ink, gold, cream, ordered dither, the swarm skull, an "Open the live app: swarm.qcai.uk"
call to action) where the whole image is the link, then the full-size text link beside it, which stays
for screen readers and search. A closing "Try it now" line points back at the app from the bottom of
the document. The GitHub repo's homepage field carries swarm.qcai.uk beside the description. The
banner is `public/promo-header.png`, rendered from the palette values in the page, and Chloe approved
its look. Changed `README.md`, `public/promo-header.png`.

## 2026-12-18 — swarm.qcai.uk becomes the address, and the page metadata says what it is

The browser title is now "Swarm Finder - One Model, One Swarm" (Chloe's wording), with a search-ready
meta description, Open Graph and Twitter tags, a JSON-LD WebApplication block, a canonical URL,
`robots.txt` and `sitemap.xml`, all pointing at `https://swarm.qcai.uk/`, which is attached to the
Vercel project as its production domain; `swarm-finder.vercel.app` keeps working and the README
links both. The request-post wording and the shared-swarm framing follow the new address. Changed
`public/index.html`, `public/robots.txt`, `public/sitemap.xml`, `README.md`.

## 2026-12-17 — The standard is promoted, not the site; official publisher drops are indexed

The Canonical Packing Standard now has several adopters with public catalogues and a publisher
dropping official magnets packed to it, so the tool promotes the standard instead of Pirate Face
(Chloe's call, 17 December 2026). Same-swarm detection is generalised in `lib/sources.mjs`: rows
are clustered on the infohash between any two sites rather than measured against Pirate Face, every
row in a shared cluster names the other sites on its swarm, each result exposes its swarms with
combined seeders, and the primary magnet is composed from every listing on the best swarm, one
infohash carrying all the trackers and webseeds those sites publish and no site's branding. Results
sort by whether a swarm exists, then relevance and seeders, never by site. The page drops the
"Pirate Face first" eyebrow, lede and fold for a "one model, one swarm" framing, per-site rows
carry a "standard pack" tag, and the status line counts swarms rather than Pirate Face presence.
A curated official-publisher-drops source is added, starting with Mistral's NemoChonk Nano and
Flash magnets of 17 December 2026, which were measured to carry the same infohashes Pirate Face,
NostrFace and OpenFace serve, so the drops land on the shared swarm through the ordinary
comparison. modeltorrent.org is named under "not queried" after evaluation (seven demo entries).
Changed `lib/sources.mjs`, `public/index.html`, `README.md`, `package.json`.

## 2026-12-16 — The icon becomes the swarm skull

Chloe made a new mark with ChatGPT: a Jolly Roger whose two eye sockets and nasal node are wired
together as three connected nodes, gold on the black flag, in the site's own palette (`#0a0908` ink,
`#e6c15a` gold, `#f3ead2` cream). It replaces the pixel-drawn flag. `public/favicon.svg` holds the
mark as a vector, with its geometry measured off the 1024px source rather than redrawn: the octagon
chamfer, the twelve-point skull outline, both eye circles at r 116.75, a bar from each eye centre
down to the node circle at r 74.5, and the two tooth slots. Rendered in Chrome it matches the source
to a mean channel difference of 0.53, with 0.5% of pixels off by more than 16 and every one of those
an antialiased edge. `public/favicon.png` carries the source at native size, and `favicon-32.png`,
`favicon-64.png`, `favicon.ico` and `apple-touch-icon.png` the fixed sizes, the touch icon composited
onto the ink because iOS ignores alpha; the page head links all five. At 16px the tab icon reads
soft, since the node links are thinner than that size can hold, and it is clean from 32px up. Changed
`public/favicon.svg`, the new icon files, `public/index.html`, `README.md`.

## 2026-12-14 — NostrFace added as a checked source; the Packing Standard's adopters named

Pirate Face published its Canonical Packing Standard v1 on 13 December 2026, and three adopters were
announced: NostrFace, OpenAgents and XBToshi. NostrFace is the only one with a public catalog, so it is
now a checked source: `lib/sources.mjs` reads its machine-readable catalog (`nostrface.co/api/stats.json`,
about 1.4 MB, held 15 minutes and refreshed behind the response like the OpenFace snapshot), keeps the
most-seeded revision per repository, leaves its 123 datasets out, and builds each row's magnet from
both infohashes plus the three trackers NostrFace itself uses. Measured 14 December 2026, its torrent
for `OBLITERATUS/Inkling-2-Mini-OBLITERATED` carries Pirate Face's own infohash byte for byte, so its
rows read "same swarm" through the existing infohash comparison with no special case. OpenAgents and
XBToshi publish no searchable catalog (agent platform, payments infrastructure), so they appear in
KNOWN_GAPS and the page's "Sources not queried" footnote instead of as sources. The page now says
NostrFace is checked, links the spec, and names all three adopters; the README's source table and
"not queried" list match. Changed `lib/sources.mjs`, `public/index.html`, `README.md`.

