<h1 align="center">Swarm Finder</h1>

<p align="center"><strong>One model, one swarm. Find where open-weight AI models are actually seeded.</strong></p>

<p align="center">
  <a href="https://swarm.qcai.uk">
    <img src="public/promo-header.png" alt="Swarm Finder: one model, one swarm. Open the live app at swarm.qcai.uk" width="960">
  </a>
</p>

<h2 align="center"><a href="https://swarm.qcai.uk">&#9654; OPEN THE LIVE APP: swarm.qcai.uk</a></h2>

<p align="center">Runs in the browser, nothing to install.
Also live at <a href="https://swarm-finder.vercel.app">swarm-finder.vercel.app</a>.</p>

---

Check every open-weight torrent site for a model at once, and see where it is actually being
seeded.

## Why it exists

Two listings of the same model are only the same swarm when the packing matches byte for byte:
same files, same order, same piece length, same padding. The Canonical Packing Standard (published
14 December 2026) made that achievable, and sites that pack to it genuinely join one swarm:
NostrFace carries Pirate Face's own infohash on conformant packs, and OpenFace and NostrFace agree
on the large majority of the repos they share. But a single file still splits the seeders (Pirate
Face packs 9 files, OpenFace 10; the extra file is `.gitattributes`), and Pirate Face's API still
serves its legacy v1.0 pack by default while holding the v1.1 pack. Each site's own search is good
at finding its own listings, and no help at all with anyone else's. Swarm Finder does that
comparison in one place, so it takes a browser rather than a filesystem to inspect and a tracker to
scrape by hand.

## What it does

- One search box. Type a model name or a repository id.
- Each model is a compact row that expands in place, so a long list stays scannable. The collapsed
  line carries the name, licence, size, seeders and status; the detail holds the per-site table and
  the links.
- Shows every site that has the model, what each site reports, and what it actually holds.
- Reports seeders, leechers and a health band per site, filled wherever a number is actually
  published: by the site, or by a live scrape of the public tracker in its magnet, labelled with
  the tracker it asked.
- Marks a row **same swarm** only when its infohash is proven identical to another listing's,
  on any two sites. Anything else is **separate swarm**, because that is the honest answer.
- Gives a **Copy magnet** button on each row for the model's best swarm, built from every listing
  on that swarm: same infohash, all the trackers and webseeds the sites on the swarm publish, and
  no single site's branding. A second button gives a paste-ready block for a torrent client.
  When the only listing holds its magnet behind a licence, the row instead links to the site and
  names the licence.
- Links out to Hugging Face and to every site that carries the model.
- Offers a request when the model is missing. If Pirate Face does not hold it, the row carries a
  prewritten post that names the model, links this tool, and asks `@thepirateface` at the end to
  list it. It opens in X's composer, so it is one click for a signed-in visitor, and it sits on the
  collapsed line as well so it is reachable without expanding a row. It is a button rather than a
  link because ad and content blockers hide `x.com/intent` anchors, which removed the option for
  those visitors entirely. The old `/submit` deep link is gone, since that path now belongs to a
  user account; the real page is `/publish`.
- A **Light / Dark** toggle, the same mechanism as dev.qcai.uk: `data-theme` on `<html>`, the
  choice saved to `localStorage.theme`, the palette swapped, and the artwork re-toned to match.
- The explanatory blocks and the source note fold away, so the page stays short until someone wants
  the detail.
- Works on a phone: the per-site table stacks into readable lines rather than scrolling sideways,
  row actions go full width, and the gutters narrow to 16px.
- The footer asks for bug reports, with an issue link and a DM link.

Every site packed to the Canonical Packing Standard is treated equally here. That is a
deliberate editorial choice, updated 17 December 2026: the standard now has several adopters with
public catalogues and a publisher dropping official magnets packed to it, so the tool promotes
the standard rather than any one site. What a row is judged on is whether its infohash matches
another listing's, never which site it sits on.

## Which sites it queries, and how

| Site | Method | Seeder counts |
|---|---|---|
| Pirate Face | catalogue search to name candidates, then the per-repo torrent endpoint for every repository in play | yes |
| OpenFace | a small hourly mirror of its snapshot, with the live snapshot as fallback | yes, per model |
| NostrFace | one machine-readable catalog (`/api/stats.json`, about 1.4 MB), held 15 minutes and refreshed behind the response | yes, scraped from the swarm |
| Official publisher drops | a small hand-curated list of magnets publishers post themselves, currently Mistral's NemoChonk drops of 17 December 2026 | from the shared swarm |
| AI Seedbank | server-rendered catalogue table at `/models` | yes, from the swarm-stats JSON its own page renders its counts from |
| drforbin.ai | index page, magnets in `data-copy` attributes | yes, live scrape of opentrackr, the one tracker in its magnets that answers HTTP scrape, labelled as such on the row |
| modelregistry.io | static server-rendered cards, each linking a `.torrent` whose metainfo is decoded for both infohashes and exact size | yes, the seeds and peers the card publishes |
| LibreAGI | its signed public catalog (`/catalog.json`, 33 models) | not published; its tracker is members only, so the rows are metadata only and labelled members only |

**The Packing Standard is what unites swarms.** Pirate Face's Canonical Packing Standard
(`docs/PACKING_SPEC.md` in `pirateface/pirateface_cli`, now v1.1) makes independent tools produce
the same infohash from the same files. NostrFace adopted it and, measured 14 December 2026, its
torrent for `OBLITERATUS/Inkling-2-Mini-OBLITERATED` carries Pirate Face's infohash byte for byte.
OpenFace packs to the standard too, but at its own revision, so its infohash differs until the
revisions line up (measured 17 December 2026, its `deepseek-ai/DeepSeek-V4.1-Flash-1214` does not
match Pirate Face's), and its rows read "same swarm" only where the infohash actually does.
Mistral's official NemoChonk magnets of 17 December 2026 carry the same infohashes Pirate Face,
NostrFace and OpenFace were serving, so the official drop, three catalogues and any seeder all
count towards one swarm. The comparison is dynamic: nothing is marked same swarm except on a
measured infohash match. The standard's other announced adopters, OpenAgents and XBToshi, are
listed below under "not queried": their adoption lives inside their own tooling and they publish
no searchable catalog. NostrFace also indexes 123 datasets, which searches here leave out; they
are model searches (Chloe's call, 14 Dec).

**Hugging Face is a name resolver, not a source.** Its rows are dropped when a torrent site already
carries the repository. That is not decoration: Pirate Face's catalogue search does not find
repositories its own torrent endpoint holds. Measured 12 December 2026, `lmms-lab/llava-next-qwen-32b`
is listed and approved on Pirate Face and its catalogue search does not return it. Nor does any
site's search cope with a query containing a space, so a multi-word query is retried on its widest
word and every word is then required to appear in the repository name.

**Presence on Pirate Face is confirmed, never guessed.** Because the catalogue search misses models
the torrent endpoint holds, every repository the page is about to show is checked against
`pirateface.co/api/torrents?repo=`, which answers 404 when Pirate Face does not hold it. Results
are cached for ten minutes. This is what stops a listed model being shown as "not on Pirate Face"
with a request to list it.

**OpenFace is mirrored.** OpenFace publishes a catalogue snapshot with both infohashes, the magnet
and its own swarm health, and it serves the file slowly at times (measured at around 70 KB/s on
12 December 2026, which pushed a single search past two minutes). A scheduled GitHub workflow
(`.github/workflows/openface-snapshot.yml`) downloads the snapshot hourly, trims it to the fields
this tool reads with `tools/trim-openface.mjs`, and publishes the small file (2,313 rows, about
2.4 MB, measured 17 December 2026) as a release asset. The tool fetches that mirror first and falls back to OpenFace itself,
so a missing or stale mirror never leaves the site without the rows. The snapshot is then held for
an hour and served immediately even when stale, with the refresh running behind the response, so a
search never waits on the download.

**Pirate Face withholds some magnets behind a licence** it asks the client to accept, the Gemma
models being the ones measured. Accepting needs a signed-in account, so a gated record is shown
with the gate named and a link to accept it there. The public search path never accepts terms on a
visitor's behalf and never sends a keyed request: no API key of any kind is used or required.

**AI Seedbank's counts come from its own published swarm stats.** Its catalogue page fills its
seeder column client side from a JSON endpoint it publishes (`votes.aiseedbank.org/swarm-stats`,
about 0.9 MB, measured 18 December 2026: one entry per infohash with the display counts its page
shows and the per-tracker breakdown it scrapes, including its own announce.aitorrent.org). The
tool reads the same document server side and joins by infohash, so the numbers are exactly what
a visitor on that site sees, and a hash missing from the document stays "not published".

**drforbin.ai's counts are scraped live from its magnet's tracker.** It publishes no count
itself, but every magnet it serves carries public trackers, and opentrackr answers a plain HTTP
scrape (`/scrape?info_hash=`, bencoded complete/incomplete). Of the six trackers in its magnets
it is the one that speaks HTTP scrape, so a row's note says the count is per opentrackr scrape: a
scrape sees only the peers announcing to that tracker, never the whole swarm. Its index page also
changed its button markup on 18 December 2026 (the magnet moved ahead of the class attribute),
which had silently emptied its rows until the parser was widened in the same pass.

**modelregistry.io is a full source now, not a gap.** Its listing was believed to be
client-rendered; measured 18 December 2026 the page ships no script at all: fifty static cards,
each with the repository id, a decimal size, the seed and peer counts it publishes, the licence,
and a link to the `.torrent` metainfo. The metainfo is fetched only for cards matching the search
(about half a megabyte each; an infohash never changes) and yields both infohashes and the exact
size. Its metainfo carries no tracker, so the magnet this tool composes is DHT-only, and the row
says so.

**LibreAGI is indexed as metadata.** It is a members-only tracker, but it publishes a signed
public catalog at `/catalog.json` (33 models, measured 18 December 2026: v1 infohash, source
repository, licence, format, size, per-file sha256s). Its torrents are packed private (`mktorrent
-p`), so no magnet is shown and the swarm cannot be joined from outside; the rows are labelled
members only, and the infohash still takes part in the ordinary same-swarm comparison should any
public packing ever match it.

Not queried, and the reason is printed in the page's own footnote so nobody wonders:

- **modeltorrent.org**: re-checked 18 December 2026; its `catalog.json` is machine-readable but
  still holds seven demo-scale entries, so there is nothing worth indexing yet.
- **ModelSwarm**: publishes Pirate Face magnets unchanged, so it shares the Pirate Face swarm
  rather than being a separate place to look.
- **XBToshi**: a Packing Standard v1 adopter, but it publishes no model catalog; it is no-KYC
  payments infrastructure (kyc.rip), so there is nothing to search.
- **OpenAgents**: a Packing Standard v1 adopter, but its conformance lives inside its agent
  platform (openagents.com), which publishes no searchable torrent index.

Nothing here invents a number. Where no site publishes a count and no tracker answers a scrape,
the UI says "not published" rather than showing a zero, and a scraped count names the tracker it
came from.

## Running it

No install and no build:

```bash
git clone https://github.com/chloecaffeinexo/swarm-finder
cd swarm-finder && npm start
```

Then open <http://127.0.0.1:8787>. Node 20 or newer. There are no dependencies, so `npm install`
does nothing and there is no build step; `npm start` is just `node server.js`.

The pure assembly logic has a dependency-free test suite: `npm test` runs the token matching,
ranking and infohash-clustering tests in `test/`, no network needed.

`server.js` serves `public/` and runs the same handler Vercel runs as a function, so what you see
locally is what runs in production. That is deliberate rather than incidental. Pirate Face sends no
`Access-Control-Allow-Origin` header, so a page on another domain cannot call it directly and the
fan-out has to happen server side. A server also lets one warm instance share its cache of the
Pirate Face lookups, the OpenFace snapshot, the NostrFace catalog and the AI Seedbank table.

## Deploying

The layout is already Vercel-shaped with no build step: `api/search.js` becomes the function at
`/api/search`, and `public/` is served as the static front end, which Vercel picks up from the
directory name alone. `vercel.json` adds the security headers below and gives the search function a
30-second duration budget, so a slow upstream degrades to partial results instead of a platform
timeout.

```bash
npx vercel deploy
```

## Security

Every route is served with a strict Content-Security-Policy (scripts and styles from this origin
plus Google Fonts, framing denied, no plugins, no base tags), `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` and a locked-down
`Permissions-Policy`. The API answers GET and HEAD only, rejects queries over 200 characters, and
caps what it echoes in an error. The upstream fetchers never invent a number a site did not
publish, and the one credential the deployment can hold (an optional Pirate Face community key)
lives only in the Vercel project's environment, never in this repository.

## Layout

```
api/search.js                            the serverless endpoint, also used by the local server
lib/sources.mjs                          one function per site, plus the assembly and ranking
public/index.html                        the page, no build step and no framework
public/favicon.svg                       the mark, drawn as a vector traced from the source art
public/favicon.png + favicon-32/64       the same mark at fixed sizes, plus favicon.ico and apple-touch-icon.png
server.js                                local dev server
test/assembly.test.mjs                  the unit tests for matching, ranking and clustering (npm test)
tools/contrast-check.mjs                 the accessibility audit
tools/trim-openface.mjs                  trims the OpenFace snapshot for the hourly mirror
.github/workflows/openface-snapshot.yml  the scheduled OpenFace mirror
vercel.json                              security headers and the search function's duration budget
```

## Accessibility

The page is usable with a keyboard and a screen reader, and both themes are measured rather than
eyeballed. Run the audit yourself, with no browser needed:

```bash
npm run contrast
```

It reads the theme tokens out of `public/index.html` and checks every pair the page actually
renders against WCAG 2.1, printing the ratio for each. Current state, all passing:

| Pair | Dark | Light |
|---|---|---|
| Body text on page | 16.59:1 | 16.00:1 |
| Secondary text | 8.94:1 | 8.14:1 |
| Links and labels | 11.50:1 | 5.34:1 |
| Alert status (not seeded, endangered) | 10.46:1 | 10.10:1 |
| Vulnerable swarm health | 11.36:1 | 7.30:1 |
| Primary button label | 11.50:1 | 6.04:1 |

Also: `lang="en-AU"`, a 3px gold focus outline with a 3px offset on `:focus-visible`, touch targets
of at least 40px with 48px on the main controls, rows built on `<details>` so the keyboard and
screen reader behaviour is native, the status of a model written as text as well as coloured, and
`prefers-reduced-motion` honoured. The masthead ornament is `aria-hidden` and has its own grid
column, so it never sits under text.

Both themes are deliberate rather than one being a fallback, and the page declares
`color-scheme: dark light` so a browser that forces dark mode onto light pages leaves it alone.

## Known limitations

- **Discovery is bounded by what the searched sites publish.** A model Pirate Face holds that none
  of the queried sources name for a given search will not appear at all. Every repository that does
  appear is confirmed directly against Pirate Face, so nothing shown is wrongly labelled missing.
- **A tracker scrape is one tracker's view.** drforbin.ai rows carry counts from opentrackr only,
  the one tracker in their magnets that answers HTTP scrape; peers announcing to its other
  trackers are not in that number, and the row says so.
- **LibreAGI rows carry no magnet.** Its tracker is members only and its torrents are packed
  private, so the row shows what its public catalogue publishes and nothing more.
- **Licence-gated magnets are named, not fetched.** A gated record shows the gate and a link to
  accept it on Pirate Face. No key is read by the search path, so nothing about a visitor's query
  ever reaches Pirate Face authenticated.
- **OpenFace lags by up to an hour** in the mirror, since the snapshot is refreshed hourly. The
  live snapshot is the fallback when the mirror is missing.

## Something not working?

Please tell me, so I can fix it as soon as I can.

- [Open an issue](https://github.com/chloecaffeinexo/swarm-finder/issues) on GitHub. This is the
  better route, because it stays visible to anyone else hitting the same thing.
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
