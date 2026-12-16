# Changelog

Keep only the ten most recent entries. Move older entries to Backups/CHANGELOG-archive.md.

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

