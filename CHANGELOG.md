# Changelog

Keep only the ten most recent entries. Move older entries to Backups/CHANGELOG-archive.md.

## 2026-12-12 — The README says what the tool now does

The README had grown by accretion across the day's fixes, with the server explanation written twice
and the licensing, mirroring and blocker behaviour described in fragments. It is rewritten as one
pass: why the tool exists, what it does, which sites it queries and how, running and deploying it,
the layout, accessibility, the look, the known limitations and the licence. No behaviour changed.

## 2026-12-12 — A mirror keeps the OpenFace snapshot quick

Even with the response no longer waiting on it, OpenFace's 7 MB snapshot at around 70 KB/s meant its
rows rarely arrived. A scheduled GitHub workflow (`.github/workflows/openface-snapshot.yml`) now
downloads the snapshot hourly, trims it to the fields the site reads with `tools/trim-openface.mjs`
(the per-file lists, which nothing uses, are dropped), and publishes the small file as a release
asset. A search fetches that mirror first and falls back to OpenFace itself, so a missing or stale
mirror never leaves the site without the rows. Added `tools/trim-openface.mjs` and the workflow;
changed `lib/sources.mjs` and `README.md`.

## 2026-12-12 — A search no longer waits on the OpenFace download

OpenFace's snapshot is about 7 MB and it was serving it at roughly 46 KB/s, which pushed a single
search past two minutes and left the page spinning on "Checking every site". Rows are now held for
an hour and served immediately even when stale, with the refresh running behind the response and
allowed three minutes, because OpenFace has been serving the file at around 70 KB/s. Only
the first search on a cold instance waits at all, and only five seconds; if the snapshot has not
arrived by then that search runs without OpenFace, says so in the status line, and the next search
on the same instance has it. Measured three searches in a row at 5.9s then 2.2s and 3.3s, against
over 120s before. Also surfaced any source failure in the status line, which the page had been
discarding. Changed `lib/sources.mjs` and `public/index.html`.

## 2026-12-12 — The request post reads as a post, not a reply

The prewritten post to Pirate Face opened with the mention, so it arrived as a reply, and it linked
Hugging Face, so its link preview card was Hugging Face's. The wording now reads: "I just checked
Swarm Finder (https://swarm-finder.vercel.app) and <model> is not on Pirate Face. @thepirateface
could you list it?" The mention is at the end, the only link is the tool, and the model is named in
full. Measured at 131 to 172 characters for a range of repository names, well inside the limit.
Changed `public/index.html` and `README.md`.

## 2026-12-12 — Licence-gated magnets are released with a community key

Pirate Face withholds the magnet for some models behind a licence it asks the client to accept,
and agreeing needs a signed-in account: an anonymous `accept_terms=gemma` is answered 401 with
"Sign in to accept the Gemma Terms of Use. Scripts send a Pirate Face community API key as
Authorization: Bearer <key>". The deployed tool now reads `PIRATEFACE_API_KEY` from the
environment, never from the repository or the page, and repeats a gated request with
`accept_terms` and that key so the magnet is shown, noting the licence it was released under. With
no key set the tool behaves as before, naming the gate. The README carries both this and the
discovery limit under a Known limitations heading. Changed `lib/sources.mjs` and `README.md`.

## 2026-12-12 — Licence-gated Pirate Face records read as present

Auditing the previous fix, nine of the seventeen models shown as not on Pirate Face for a
`gemma 2 2b` search were in fact approved on Pirate Face with the magnet withheld behind a licence
gate: the API answers 200 with the file list, a `terms` object and an error asking the client to
send `accept_terms=gemma`. Those records now read as on Pirate Face, carry a licence gate tag, and
link to the site with the gate named, instead of being called missing and offering a request
tweet. A `gemma 2 2b` search now shows 33 of 41 on Pirate Face, and the remaining eight each
answer 404 from Pirate Face's own endpoint, so they are genuinely absent there. Also guarded the
same-swarm infohash comparison against a record that has no infohash. Changed `lib/sources.mjs`,
`public/index.html` and `README.md`.

## 2026-12-12 — Presence on Pirate Face is confirmed, not guessed

Chloe found the tool calling models "not on Pirate Face" when Pirate Face has them:
`Qwen/Qwen4-35B-A3B` is approved there with a magnet, and a search for `qwen 4 35b` showed it as
not listed, offering to tweet a request for a model already there. The cause was the fuzzy
candidate search: neither Pirate Face's catalogue search nor Hugging Face's top 24 named that
repository, so its torrent endpoint was never queried. Every repository in play is now confirmed
against `pirateface.co/api/torrents?repo=`, which is authoritative, with a ten-minute cache so a
warm instance stays quick. Measured on `gemma 2 2b`, repositories shown as on Pirate Face rose
from 9 to 24 of 39, each newly positive row verified to hold an infohash, and a repository Pirate
Face does not hold still reads as not listed. Changed `lib/sources.mjs` and `README.md`.

## 2026-12-12 — Blockers cannot hide the request button, and Pirate Face's case is stated

A visitor running an ad or content blocker saw no request option at all on a not-on-Pirate-Face
model: those blockers' social lists hide any `<a href="...x.com/intent...">`, which stripped the
link and left only the publish page, exactly the fault Chloe's screenshot showed. The request
control is now a `<button>` carrying its URL in a data attribute and opening the composer from
JavaScript, so no matching href sits in the DOM to hide, and the same control appears on the
collapsed row. Checked in a browser that a request button inside a `<summary>` opens the composer
without toggling the row. The phone masthead's Light / Dark toggle collided with the SWARM FINDER
heading and now has a 1rem gap beneath it. The reason Pirate Face is listed first is rewritten to
lead on it being the longest running site with the largest catalogue, on the page and in the
README. Contrast re-run: every pair passes in both themes. Changed `public/index.html` and
`README.md`.

## 2026-12-12 — The request link reaches the collapsed row

Every model not seeded on Pirate Face already offered a prewritten post to `@thepirateface`, but
the link only rendered inside the expanded detail, so a visitor scanning the list saw nothing to
act on: a `gemma 2 2b` search returns 30 not-listed rows and the affordance was hidden behind 30
expansions. The request link now also sits on the collapsed summary line, right of the status
chips, for any row where Pirate Face has no listed torrent, including a repository Pirate Face
mirrors but has not yet published. It opens the X composer in a new tab, and a `stopPropagation`
handler keeps the click from also toggling the row open. The big button inside the detail is
unchanged. Contrast re-run: all pairs pass in both themes, the link taking the existing gold-on-
paper pairing (11.50:1 dark, 5.34:1 light). Changed `public/index.html` only.

## 2026-12-12 — Swarm Finder built, published, and listed on the dev site

Built and shipped a cross-site torrent availability tool, from a question Chloe asked in a chat:
why don't the open-weight torrent sites help each other, and what could she do about it. The answer
turned out to be measurable rather than rhetorical, and the tool exists to make that measurement
visible to anyone with a browser.

**The gap, measured before anything was built.** OpenFace is hybrid BitTorrent v1+v2 (BEP-52), the
same protocol as Pirate Face, not a different one, and for `Qwen/Qwen3-0.6B` and
`deepseek-ai/DeepSeek-V4-Flash` its files are byte-identical to Pirate Face's (9 and 72 shared
files, zero hash mismatches). What differs is packing: OpenFace keeps `.gitattributes`, which `pf`
skips as junk, and its piece sizes are 4 MiB and 16 MiB against pf's 1 MiB. Different infohashes,
separate swarms, seeders that do nothing for each other. AI Seedbank measured worse: 30 repositories
listed on both it and Pirate Face, **zero** matching infohashes. ModelSwarm is the counter-example
and the proof the fix is cheap: it keeps pf's infohashes and reads its seeder counts from the pf
index, so it shares pf's seeders.

**The DM, sent by the agent on her instruction** ("just say you are Chloe's agent so they know its
you sending on my behalf"): `dm_event_id 2131612233067278449`, asking pf for a short public page
stating what a torrent must match for its infohash to line up with a pf one, with nothing for pf to
change. Draft and full timeline in `pirate-face/dm-compat-spec-20261212.md` and
`pirate-face/RELATIONSHIP.md`. **pf replied that they are open to two-way integration** and would
like the traffic to come back to them as well, which concedes the principle.

**The tool.** One search box; it queries Pirate Face, OpenFace, AI Seedbank and drforbin.ai, shows
per-site seeders, leechers and a health band where each site publishes them, and gives a
"Copy magnet via Pirate Face" button plus a paste-ready client block. A cross-site row is only
marked **same swarm** when the infohash is proven identical to pf's; everything else says
**separate swarm** and explains why. Pirate Face is listed first, always, and its magnet is the
default. Models not on pf offer a prewritten post to `@thepirateface` (the old `/submit` deep link
is a user account now; the real page is `/publish`).

Two faults found by measurement rather than assumption. Pirate Face's own catalogue search does not
find repositories its torrent endpoint holds: `lmms-lab/llava-next-qwen-32b` is listed and approved
on pf and its search does not return it. No site's search copes with a query containing a space
either, so a multi-word query is retried on its widest word and every word is then required in the
repository name, with Hugging Face used as a name resolver only.

**Published.** `github.com/chloecaffeinexo/swarm-finder` (public, MIT, no dependencies, `npm start`
serves the page and the same handler Vercel runs), live at `swarm-finder.vercel.app`, and listed as
project 03 under "Open source" on `dev.qcai.uk`.

**Design.** Chloe's signature style, taken from `qcai-dev-site/brand/STYLE-GUIDE.md`, with the light
theme's values verbatim so it matches the dev site exactly. The masthead ornament is the swarm drawn
literally, one hub with forty-eight peers and a spoke from every one back to the centre, in the same
8x8 ordered Bayer dither. It took three passes: the first read as unlinked islands (fixed with a
minimum spanning tree), the second dimmed the spokes exactly where they leave the hub (reversed),
and the third left the canvas painting its own paper colour, which made it read as an image pasted
onto the page in light mode and inside a browser forcing dark mode. Cells at dither level 0 are now
transparent and the page declares `color-scheme: dark light`.

**Accessibility.** `tools/contrast-check.mjs` (`npm run contrast`) reads the tokens out of the page
and checks every pair it renders. A real WCAG pass over the rendered page found three failures, all
fixed: light-mode status colours were dark-mode hexes on parchment (1.62:1 and 1.49:1, now 10.10:1
and 7.30:1), the search placeholder was 4.04:1 dark and 4.21:1 light (now 8.54:1 and 8.58:1), and
the not-on-Pirate-Face chip inherited the same pale colour. All checks pass in both themes.

**Verified:** live page hash matches the repo file; a fresh clone served page, favicon and a working
API with no install step; the contrast audit passes in both themes; a credential and PII scan of
the repo, the served page, the served API response and the favicon found nothing, and the Vercel
project has no environment variables. **Not verified:** modelregistry.io (client-rendered, no magnet
in the page source, so it is not integrated and the page says so), and the light theme on a real
phone, which Chloe checked in another browser and confirmed reads as parchment.

Files: `swarm-finder/{public/index.html,public/favicon.svg,lib/sources.mjs,api/search.js,server.js,
tools/contrast-check.mjs,README.md,CHANGELOG.md}`, `pirate-face/dm-compat-spec-20261212.md`,
`pirate-face/RELATIONSHIP.md`, `qcai-dev-site/index.html`, and the release-gate configs
`skills/release-gate/configs/swarm-finder.json` and its README.
