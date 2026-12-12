# Swarm Finder

**[Open the live app](https://swarm-finder.vercel.app)** - runs in the browser, nothing to install.

Check every open-weight torrent site for a model at once, and see where it is actually
being seeded.

The point of the project is the gap that was measured on 12 December 2026: the open-weight
torrent sites do not share swarms with each other, because each one packs its own torrent.
The same files, the same sha256 hashes, a different infohash, so seeders on one site do
nothing for the other. Swarm Finder is the tool that makes that visible to a normal person
with no filesystem to inspect and no tracker to scrape by hand.

## What it does

- One search box. Type a model name or a repository id.
- Each model is one compact row that expands in place, so a long list stays scannable. The
  collapsed line carries the name, licence, size, seeders and status; the detail holds the
  per-site table and the links.
- Shows every site that has it, what each site reports, and what it actually has.
- Reports seeders, leechers and a health band per site, where the site publishes them.
- Marks a row **same swarm** only when its infohash is proven identical to the Pirate Face one.
  Everything else is labelled **separate swarm**, because that is the honest answer.
- Gives a **Copy magnet via Pirate Face** button on each row, plus a second button for a
  paste-ready block for a torrent client, including the Pirate Face tracker URLs.
- Links out to Hugging Face and to every site that carries the model.
- When a model is not on Pirate Face, the row offers a prewritten post that names the model,
  links the tool (so the link preview is Swarm Finder rather than Hugging Face), and asks
  `@thepirateface` at the end to list it, opened in X's composer so it is one click for a
  signed-in visitor.
  That option sits on the collapsed line as well, so it is reachable without expanding a row,
  and it is rendered as a button rather than a link: ad and content blockers' social lists hide
  `x.com/intent` anchors, which removed the option for those visitors entirely.
  The old `/submit` deep link is gone: that path now belongs to a user account, and the real
  page is `/publish`.
- When Pirate Face holds a model but withholds its magnet behind a licence gate (the Gemma
  models do this, the API asking the client to send `accept_terms=gemma`), the row is marked
  **on Pirate Face** with a **licence gate** tag and a link to the site, rather than being called
  missing.
- A **Light / Dark** toggle, the same mechanism as dev.qcai.uk: `data-theme` on `<html>`, the
  choice saved to `localStorage.theme`, the palette swapped, and the artwork re-toned to match.
- The explanatory blocks and the source note fold away, so the page stays short until someone
  wants the detail.
- Works on a phone: the per-site table stacks into readable lines rather than scrolling
  sideways, row actions go full width at 48px, and gutters drop to 16px.
- The footer asks for bug reports, with an issue link and a DM link.

Pirate Face is listed first, always, and the copy buttons default to its magnet. That is a
deliberate editorial choice: it has run the longest and holds the largest catalogue of the
open-weight torrent sites, it verifies every file against Hugging Face, and, uniquely, other
sites are built on top of its swarms rather than alongside them.

The page uses Chloe's signature style, defined in `qcai-dev-site/brand/STYLE-GUIDE.md`: black
and gold, Big Shoulders Display with a cream-over-gold heading, JetBrains Mono labels, square
corners, CRT scanlines, film grain, and a dithered gold rule. The light theme takes the guide's
values verbatim, so it matches dev.qcai.uk exactly: parchment `#f4ecd8`, ink text and bronze
accents.

The masthead ornament is the swarm drawn literally: one well-seeded peer in the middle with
forty-eight peers around it, and a spoke from every one of them back to the centre. Peer-to-peer
links sit on top of the spokes, so it reads as a swarm rather than as a plain star. It is built
with the same 8x8 ordered Bayer engine, from a fixed seed so it is identical on every load, and
in a grid column of its own so it cannot sit under text at any width.

The canvas is transparent everywhere the art is not: the paper is left to the page rather than
painted into the image. That is what stops the artwork reading as a rectangle pasted onto the
page, and it means the art sits correctly on the parchment in light mode and on the near-black
in dark mode without being redrawn to a different background colour. The page also declares
`color-scheme: dark light`, which is the signal that stops a browser forcing dark mode onto
light pages from inverting the page around the art.

The footer links back to this repository and to dev.qcai.uk.

## Sites queried, and how

| Site | Method | Seeder counts |
|---|---|---|
| Pirate Face | `/api/catalog/search` to name candidates, then `/api/torrents?repo=` per repository in play for authoritative presence | yes |
| OpenFace | its JSONL snapshot, mirrored hourly as a trimmed copy by a scheduled workflow (`tools/trim-openface.mjs`) and fetched from there, with the live snapshot as fallback; cached an hour and refreshed behind the response | yes, per model |
| AI Seedbank | server-rendered catalogue table at `/models` | no, filled in client side by that site |
| drforbin.ai | index page, magnets in `data-copy` attributes | no |

Hugging Face is also queried, but only as a name resolver, and its rows are dropped when a
torrent site already carries the repository. That is not decoration: Pirate Face's catalogue
search does not find repositories its own torrent endpoint holds. Measured 12 December 2026,
`lmms-lab/llava-next-qwen-32b` is listed and approved on Pirate Face, and its catalogue search
does not return it. Nor does any site's search cope with a query containing a space, so a
multi-word query is retried on its widest word and every word is then required to appear in the
repository name. So presence on Pirate Face is never taken from a search result: every repository
the page is about to show is confirmed against `pirateface.co/api/torrents?repo=`, which answers
404 when Pirate Face does not hold it. That is what stops a listed model being shown as "not on
Pirate Face" with a request to list it.

Not queried, and the reason is printed in the page's own footnote so nobody wonders:
- **modelregistry.io**: the listing is rendered in the browser and the page source carries no
  magnet or infohash.
- **ModelSwarm**: publishes Pirate Face magnets unchanged, so it shares the Pirate Face swarm
  rather than being a separate place to look.
- **LibreAGI**: private tracker, members only, so its torrents cannot be joined from outside.

Nothing here invents a number. Where a site does not publish seeder counts, the UI says
"not published" rather than showing a zero.

## Accessibility

The page is usable with a keyboard and a screen reader, and both themes are measured rather than
eyeballed. Run the audit yourself, no browser needed:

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

Also: `lang="en-AU"`, a 3px gold focus outline with 3px offset on `:focus-visible`, 44px minimum
touch targets at every width, rows built on `<details>` so the keyboard and screen reader
behaviour is native, the status of a model written as text as well as coloured, and
`prefers-reduced-motion` honoured. The dithered masthead ornament is `aria-hidden`, has its own
grid column so it never sits under text, and is transparent everywhere it is not drawing ink.
Scanlines are a 1px line every 3px at 14% in dark and 7% in light, with film grain at 18% and
12% respectively.

Both themes are deliberate rather than one being a fallback, and the page declares
`color-scheme: dark light` so a browser that forces dark mode onto light pages leaves it alone.

## Running it

Two steps, no install and no build:

```bash
git clone https://github.com/chloecaffeinexo/swarm-finder
cd swarm-finder && npm start
```

Then open <http://127.0.0.1:8787>. Node 20 or newer. There are no dependencies, so `npm install`
does nothing and there is no build step; `npm start` is just `node server.js`.

`server.js` serves `public/` and runs the same handler Vercel runs as a function, so what you see
locally is what runs in production. That is deliberate, not incidental: Pirate Face sends no
`Access-Control-Allow-Origin` header, so a browser page on another domain cannot call it directly
and the fan-out has to happen server side. A server also means every visitor shares one cached copy
of the OpenFace snapshot and the AI Seedbank table.

## Deploying

The layout is already Vercel-shaped with no build step: `api/search.js` becomes the function at
`/api/search`, and `public/` is served as the static front end, which Vercel picks up from the
directory name alone. There is no `vercel.json`; the zero-config defaults do the right thing.

```bash
npx vercel deploy
```

## Layout

```
api/search.js       the serverless endpoint, also used by the local server
lib/sources.mjs     one function per site, plus the assembly and ranking
public/index.html   the page, no build step and no framework
public/favicon.svg  the pirate flag
server.js           local dev server
tools/contrast-check.mjs  the accessibility audit
tools/trim-openface.mjs   trims the OpenFace snapshot for the hourly mirror
.github/workflows/openface-snapshot.yml  the scheduled OpenFace mirror
```

## Something not working?

Please tell me, so I can fix it as soon as I can.

- [Open an issue](https://github.com/chloecaffeinexo/swarm-finder/issues) on GitHub. This is the
  better route, because it stays visible to anyone else hitting the same thing.
- Or [DM me on X](https://x.com/_QCAI) at @_QCAI.

All of it is welcome: a site that has moved or changed its API, a model that should be listed,
something that looks wrong on your phone, a contrast problem, or the tool being wrong about
something. If a source stops working, say which one and what you saw.

## Why the server and not just the browser

Pirate Face does not send an `Access-Control-Allow-Origin` header, so a browser page on
another domain cannot call it directly. The serverless function does the fan-out instead,
which also means every visitor shares one cached copy of the OpenFace snapshot and the
AI Seedbank table.

## Known limitations

- **Licence-gated magnets need a Pirate Face community key.** Pirate Face withholds the magnet
  for some models behind a licence the client is asked to accept, the Gemma models being the ones
  measured on 12 December 2026. Accepting needs a signed-in account, so the deployed site holds a
  Pirate Face community API key in a Vercel environment variable, `PIRATEFACE_API_KEY`, never in
  this repository and never in the page, and sends it only for a gated record. Without that
  variable the tool still runs, and names the gate instead of showing the magnet.
- **Discovery is bounded by what the searched sites publish.** A model Pirate Face holds that none
  of the queried sources name for a given search will not appear at all. Every repository that does
  appear is confirmed directly against Pirate Face, so nothing shown is wrongly labelled missing.
