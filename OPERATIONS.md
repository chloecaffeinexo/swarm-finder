# Operations runbook

What to do when something on Swarm Finder is broken. Every command here is a
real one: each was run or read against the live repository and production site
on 22 December 2026, and the outputs quoted are what they actually returned.

This file is the manual fallback the site depends on. It lives in the runbook
rather than in a page on the site for one reason: a page explaining how to get
the catalogue when the site is down is useless on the site that is down.

## Site notice

[Edit public/notices.json](https://github.com/chloecaffeinexo/swarm-finder/edit/main/public/notices.json) and commit to main. Vercel deploys the change automatically. No version bump or release is needed.

Set `"active": null` to hide the banner or use a message name such as `"active": "dump"`. Each message contains a bold heading and a short explanation in plain text. Keep all entries public and free of operational details. Check the result on a fresh page load after deployment. Dismissal lasts for the tab session, and a different message appears even after dismissal.

## The three things that are actually independent

The site is the convenience layer. Three things sit behind it and none of them
depends on the 15-minute Vercel schedule that does the refreshing:

| Thing | Where | What it survives |
|---|---|---|
| Daily dump torrent | `https://data.qcai.uk/latest-magnet.txt`, built by the seedbox at ~04:11 UTC | The whole site being down, including Vercel itself |
| Rolling snapshot | GitHub release `openface-snapshot`, `swarm-catalog.json.gz`, rebuilt hourly at :23 | The Vercel cache being missing, evicted or overdue |
| DHT estimates | `dht` branch, `dht-latest.json`, written by the daily Action | Anything on Vercel; the file is on GitHub |

The site already reads the rolling snapshot by itself when its own cache is
missing or older than 30 minutes (`lib/store.mjs`), and marks the response
`mirror: true` when it does. So "the catalogue has stopped updating" and "the
site is showing nothing" are different failures with different answers.

## Check first, before changing anything

```bash
cd ~/AI-Work/swarm-finder && node tools/cli.mjs check
```

Exit 0 and no output means everything is healthy; a healthy run is silent. Exit
1 prints one line per problem: catalogue age, a source serving retained rows or
returning nothing, a source that did not answer its ping, a stopped DHT
estimator, or a response served from retained data. `node tools/cli.mjs health`
prints the same information without failing, for when you want to read it rather
than be woken by it.

The same check runs hourly as the `health-check.yml` workflow and files or
updates a single GitHub issue when it fails.

`node tools/cli.mjs status` prints the machine-readable `GET /api/status`
(live/stale/cached, catalogue age, source health, DHT state) as one screen,
and `node tools/cli.mjs visits --days 30` prints the aggregate visit counts.
Both read only what is already published; neither triggers a crawl.

## Visit counters (v0.9.1)

Visit metrics live in `lib/visits.mjs` and are published as daily aggregates at
`GET /api/visits`. There are two ways a visit is counted, and both land in the
same row:

- **A ping from a browser that runs the page script** (`POST /api/visit`, a
  throttled, same-origin beacon the page sends once per tab per five minutes).
  Each accepted ping rewrites only that UTC day's cache item, which holds the
  counters plus that day's visitor digests (48-bit one-way hashes, rotated
  monthly), so the write cost per visit is roughly one unit plus one per ~500
  uniques that day, inside the refresh cycle's own 4,800-unit budget at current
  traffic.
- **A page request from a crawler, counted on the server** by the `/model/<repo>`
  page function, because a crawler never runs the script and would otherwise be
  invisible. Only the `llm` and `bot` classes are counted this way, so a human
  page view cannot be counted twice; the one overlap is a script-running crawler,
  whose ping and page request both count. One small write per counted read to
  `swarm-crawls-v1-<date>`, holding per-family counters and one tally per hashed
  address, with no digests and no times.

A store failure is swallowed: a visit that cannot be recorded is simply not
counted, and nothing about the site depends on the metrics working. The
aggregates are public and the privacy page describes the mechanism; if the
mechanism ever changes, that page changes with it.

**The seven static pages are still counted by the ping alone.** Home, Popular,
At risk, Worth saving, Sources, docs and privacy are served straight from the
CDN, so no function runs on them and a crawler reading only those pages is not
counted. The model pages are where crawlers actually read (measured 23 December
2026: 1,247 of 1,359 AI-agent requests in one hour landed on `/model/*`), which
is why the server-side count lives there. `vercel logs requests --since 1h
--limit 5000 --json` is the one-hour window that shows what the static pages
serve, and it is the check to run before claiming a crawler is or is not
reading them.

## A source is serving retained rows with its full listing count

Symptom: `check` prints `<site> failed its last fetch and is serving retained rows
(<reason>)` and the Sources page shows Partial, but the listing count is the
site's normal full count.

That combination is a local fault, not an outage. A dark site serves no rows; a
feed that kept every row it had simply failed to refresh. Read the reason in the
brackets first:

- **`upstream body too large`** means the source outgrew a body cap in
  `lib/sources.mjs`. No re-dispatch fixes it. Raise the cap that read names, or
  point the read at a smaller endpoint, and check every other reader of the same
  document while you are there. This is issue #1, 23 December 2026: the OpenFace
  slim snapshot passed the 8 MiB page default, so every 15-minute refresh threw
  while the feed held all 2,081 rows and OpenFace itself was healthy the whole
  time.
- **`incomplete`** means the fetch succeeded but returned under 70% of the rows
  the previous cycle had, so `collect()` refused it. Look for a truncated
  response or an upstream shape change.
- **Anything else** is worth checking the site by hand before touching an
  adapter.

Reason is carried on the feed as `failureReason` and cleared when a cycle
succeeds, so a stale reason cannot outlive the fault it describes.

## The Vercel schedule has stopped

Symptom: `check` reports the catalogue has not refreshed for 45 minutes or more,
or `health` reports a fetch time far in the past. The pages themselves usually
still load, because they serve the last good snapshot.

The schedule is the one component with no redundancy of its own, and it has
failed before. There are two ways round it, and they are not equivalent:

1. **Do nothing for an hour and re-check.** Vercel's Hobby schedules run inside
   a 15-minute window and can run late; a single missed firing is not an outage.
2. **Dispatch the mirror, which is the real fallback.**
   ```bash
   cd ~/AI-Work/swarm-finder && gh workflow run openface-snapshot.yml
   ```
   This rebuilds the rolling snapshot from the sources directly, on GitHub's
   runners, pushing the result to the release the site reads. The site picks it
   up on its next request, and the response reports `mirror: true`. It does not
   restore the 15-minute freshness, and it does not write the Vercel cache, so
   the site stays on snapshot data until the schedule recovers. That is the
   intended degraded state, not a broken one.

   Watch it: `gh run list --workflow=openface-snapshot.yml --limit 3`.

There is no route that invokes the refresh function over HTTP. `/api/refresh` is
deliberately unrouted (`tools/build.mjs` has no entry for it and nothing serves
it), because no in-function guard could authenticate a schedule dispatch: the
`ce-*` headers it would check are forgeable. Do not add one to get a run going;
the mirror is the supported path.

## The DHT estimator has stopped

Symptom: `check` reports the estimator stopped, or `health` shows
`DHT estimates: ... STOPPED, estimates withdrawn`. On the site the estimates
simply stop appearing, which is why this needs saying out loud: an absence of
peer counts looks exactly like "this swarm has no peers".

Estimates expire 48 hours after they were measured, and the summary calls a
publication dead at 72 hours. Run the Action by hand:

```bash
cd ~/AI-Work/swarm-finder && gh workflow run dht-estimate.yml
```

A full walk of the current catalogue (4,757 v1 hashes) takes about 25 minutes on
a runner. Its log prints the plan it made, the at-risk count and its progress
every 100 hashes; the last successful run walked 4,733 hashes.

What it will not do: walk v2-only hashes (a v1 DHT cannot), guess a count for a
lookup that timed out, or publish an `--only at-risk` run with no previous file
to merge into. Each of those is deliberate; the comments in
`tools/dht/estimate.mjs` say why.

## The dump has stopped

Symptom: `/api/dump` answers 502 with a fallback line naming
`https://data.qcai.uk/latest-magnet.txt`. That endpoint proxies the seedbox and
verifies the manifest's signature before serving it, so a 502 means either the
seedbox is not publishing or its manifest failed verification. Check the origin
directly:

```bash
curl -sI https://data.qcai.uk/latest.json
curl -s  https://data.qcai.uk/latest-magnet.txt
```

The dump is built on the seedbox, not here; there is nothing on this machine to
restart. If the origin answers but the site says 502, the signing key in
`SWARM_DUMP_PUBLIC_KEY` and the origin disagree, which is a deployment problem
rather than a build problem.

## When the site itself will not load

Nothing needs doing: go to the dump. The catalogue for a given date is a torrent
whose magnet is in `latest-magnet.txt`, and the same file is served by
`/api/dump` when the site is up. The weekly seedbox copies under
`~/swarmfinder/data/` hold the per-day builds.

`/api/catalog` names both the dump and the snapshot in the `offline` field of
its 503 body, so a tool that gets an error still gets somewhere to go without
being taught the URLs separately.

## Budgets: what a slow-down looks like before it is an outage

These are reported in `health` and in the `budgets` field of `/api/catalog`:

- **Enrichment queue.** About 200 repositories are checked per cycle with the
  best-seeded first, out of a backlog that is genuinely thousands deep, so a
  `pending` that never falls is normal at first and worrying only if it grows
  across days while `checked` stays at its cap.
- **Pirate Face sweep.** Bounded per cycle by design; `partial: true` is the
  normal state, not an error.
- **Verification.** Compares a pack's file list with the Hugging Face repo,
  sixteen repos per cycle. Silent where either side has no file list.
- **Cache writes.** The refresh warns past 4,800 units a day and refuses at
  12,000 (`lib/store.mjs`). A warning in the refresh log is worth reading; a
  refusal means a cycle published nothing.

## What is deliberately not monitored

- Whether a source is *correct*, only that it answers and returns rows.
- Estimates' accuracy. A DHT peer count is a point-in-time sample by
  construction; there is no truth to compare it against.
- Individual model pages. They are rendered from the same snapshot as
  everything else, so a page failure is a snapshot failure.
