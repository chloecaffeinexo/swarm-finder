# Security Policy

Swarm Finder is a public, read-only aggregator with no user accounts, no login and no personal data store. Even so, it serves cached data, HTML pages, JSON APIs, feeds and CLI tooling on the public internet, and responsible reports are welcome.

## Reporting a vulnerability or sensitive bug privately

Do not open a public GitHub issue for a security vulnerability or a sensitive bug that could be abused before a fix is live.

Instead, submit a private report through GitHub Security Advisories:

- [Open a private security advisory](https://github.com/chloecaffeinexo/swarm-finder/security/advisories/new)

For ordinary non-sensitive bugs, broken sources, accessibility issues or missing models, use the public [issue tracker](https://github.com/chloecaffeinexo/swarm-finder/issues).

## What to include

A short, concrete report helps the issue get reproduced and fixed quickly:

- the affected URL, endpoint, file path or CLI command,
- the version shown in the site footer (or commit hash if running locally),
- step-by-step reproduction notes or a minimal proof of concept, and
- what you observed versus what you expected.

## Scope

In scope:

- the Swarm Finder web application and public read-only API (`https://swarm.qcai.uk/`),
- static data, feed, sitemap and provenance endpoints served by this repository,
- injection, XSS, header, caching, SSRF or input-validation bugs in `endpoints/`, `lib/`, `public/` or `tools/`,
- supply-chain, verification or provenance-check bypasses in the mirror and release verification tooling.

Out of scope:

- third-party upstream model hosts, torrent sites, trackers or independent mirrors not operated from this repository,
- reports that rely solely on missing accounts or authentication (the site is intentionally public and unauthenticated),
- automated scanner output without a concrete impact or reproduction.

## What to expect

Swarm Finder is maintained by one person. Reports submitted through GitHub Security Advisories are reviewed privately, acknowledged as soon as practical and coordinated for disclosure once a fix is ready. Please avoid public disclosure until a fix is published or disclosure timing has been agreed.
