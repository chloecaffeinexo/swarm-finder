# Changelog

Keep only the ten most recent entries. Move older entries to Backups/CHANGELOG-archive.md.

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
