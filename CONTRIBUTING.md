# Contributing to Swarm Finder

Swarm Finder is one person's project (with AI help), and it welcomes help from
anyone: people, agents acting for people, and anyone in between. No account on
this site is needed, because the site has no accounts. Everything here is free
and stays free.

If you use AI agents, you are exactly who this file was written for. Small,
tested, clearly described contributions made with an agent are welcome, and
[/llms.txt](https://swarm.qcai.uk/llms.txt) gives your agent the same summary in
a copyable form.

## Ways to help (no account required)

- **Report a bug or a vulnerability.** Open an issue, or see Security below for
  the sensitive route. Include the version (in the footer), what you expected,
  what happened, and a URL if you can.
- **Suggest a source.** A torrent site or tracker is worth adding when it lists
  swarms the current sources do not, and when it can be checked politely (see
  the measuring rules in the README and [docs/source-adapters.md](docs/source-adapters.md)
  for the normalised row contract, review checklist and fixture template). Tell
  us what it adds, not just that it exists.
- **Request a model.** Use the model request issue template. Keep requests to
  public repositories.
- **Improve the docs or tests.** Docs live in `public/docs.html` and the API is
  public and unauthenticated, so you can verify every example before proposing
  it. Tests are plain `node --test` with no build step.
- **Seed the daily dump.** The whole catalogue ships as a dated torrent every
  day (magnet in the site footer). Seeding it needs no permission: grab it and
  seed. This is the single most useful thing anyone can do.
- **Run a mirror.** The daily dump and the public API make an independent
  mirror possible without this repository's code. Forks and mirrors are
  explicitly welcome; the data is meant to outlive the site.
- **Open a PR for small fixes.** Small and focused beats large and ambitious.

## PR standards

- One focused change per PR: a fix, a feature, or a docs pass, not a mixture.
- Describe what changed and why in a sentence or two each.
- Run the tests before you propose: `npm install && npm test` (Node 22+, no
  other setup). A PR that changes behaviour should add or adjust a test.
- No new dependencies unless the PR makes the case for them. The site is
  deliberately near-zero-dependency; the isolated DHT estimator is the model
  for an exception.
- Match the existing style, including the comments: this codebase documents
  *why*, with measurements and dates, and a reviewer will ask for the same.
- Link the issue you are fixing, if there is one.

## Packing, verification and submissions

Before submitting a new source or reporting a pack discrepancy, see the
[packing, verification and seeding guide](https://swarm.qcai.uk/docs#packing)
for how Swarm Finder separates infohashes, handles filename-only verification
limits, keeps tracker counts and DHT estimates distinct, and links upstream
publisher licences.

## Issue standards

Bug, vulnerability, source suggestion and model request all start at
[the issue tracker](https://github.com/chloecaffeinexo/swarm-finder/issues).
Where templates exist, use them. In a bug report include:

- the version from the site footer,
- what you expected and what actually happened,
- the URL or search you were on, and
- any error text, verbatim.

## Security

For vulnerabilities or sensitive bugs, prefer a
[private security advisory](https://github.com/chloecaffeinexo/swarm-finder/security/advisories/new)
over a public issue (full scope and reporting notes in [SECURITY.md](SECURITY.md)). The site is an aggregator: it runs no accounts, stores no
personal data, and serves cached catalogue data, but it is still software on
the internet and reports are wanted. One external audit has already been run
and published in the repository; reporting paths that get used are how the
next one happens.

## Forks and mirrors

You do not need permission to fork this repository or mirror the catalogue.
The daily dump torrent, the JSON feeds and the public API (see
[the docs](https://swarm.qcai.uk/docs)) are designed so a mirror can stand on
its own if this site ever disappears. If you run a public mirror, a link back
is appreciated but not required.

## Public mirror operator checklist

If you run or plan to run an independent mirror or continuation:

- Read [docs/mirroring.md](docs/mirroring.md) for cold-start and incremental publishing with `tools/publish-mirror.mjs`, hourly timers with jitter, mass-drop quarantine and instant rollback.
- Read [docs/provenance.md](docs/provenance.md) for verifying releases with `tools/verify-release.mjs` against a separately obtained trust root.
- Read [docs/continuity.md](docs/continuity.md) for restoring from public inputs without production keys, running isolation drills, enforcing 75% quota hard limits and respecting identity and succession boundaries.
- Serve static files from your own origin (never redirect to `https://swarm.qcai.uk`), retain at least two verified generations, and publish any independent changes under your own operator name and signing key.

## Labels

Issues suitable for outside help are labelled `help wanted`; the site footer
links to that list directly. Good first issues are marked `good first issue`.
If nothing is labelled yet, look at the open issues anyway: this list is
maintained by one person, slowly.
