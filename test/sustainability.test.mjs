// The sustainability round: the files and wiring that let people, agents and
// mirrors find the data, the privacy stance and the operational status.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fmtStatus, parseArgs } from '../tools/cli.mjs';

const read = (path) => readFileSync(new URL('..' + path, import.meta.url), 'utf8');

test('fmtStatus tells live from cached in words, with the offline pointer', () => {
  const lines = fmtStatus({
    live: true, serving: 'live catalogue',
    catalogue: { lastFetch: '2026-12-23T00:00:00Z', ageMinutes: 12, mirror: false, models: 3653, swarms: 4210 },
    sources: { healthy: 7, total: 8, detail: [] },
    dht: { published: true, hashes: 4021, coverage: 0.9, stale: false, expired: false },
    offline: { dump: 'https://data.qcai.uk/latest-magnet.txt' },
  });
  assert.match(lines, /^Live: live catalogue\./);
  assert.match(lines, /Catalogue updated 12 minutes ago, 3653 models/);
  assert.match(lines, /Sources: 7\/8 healthy/);
  assert.match(lines, /data\.qcai\.uk/);
  // Not live is the state a monitor cares about most.
  const cached = fmtStatus({ live: false, serving: 'cached catalogue (refresh unavailable)', catalogue: null,
    sources: null, dht: null, offline: { dump: 'https://data.qcai.uk/latest-magnet.txt' } });
  assert.match(cached, /^Not live: cached catalogue/);
});

test('the CLI parses the new commands', () => {
  assert.equal(parseArgs(['visits', '--days', '30']).flags.days, '30');
  assert.equal(parseArgs(['status']).command, 'status');
});

test('llms.txt exists, is served at the root, and links the round trip', () => {
  const llms = read('/public/llms.txt');
  assert.match(llms, /^# Swarm Finder$/m);
  for (const needle of ['/api/catalog', '/api/history', '/api/visits', '/api/status', 'CONTRIBUTING.md', '/privacy']) {
    assert.ok(llms.includes(needle), `llms.txt names ${needle}`);
  }
  // The docs page carries the copy button and the docs, README and footer point at it.
  const docs = read('/public/docs.html');
  assert.match(docs, /id="copyAgents"/);
  assert.match(docs, /href="#agents"|id="agents"/);
  assert.match(docs, /api\/visits/);
  assert.match(docs, /api\/status/);
});

test('the privacy page states the stance and links from the footer', () => {
  const page = read('/public/privacy.html');
  assert.match(page, /does not collect personal data/i);
  assert.match(page, /no accounts, no logins/i);
  assert.match(page, /one-way hash of your network address/i);
  assert.match(page, /compelled to\s+under applicable law/i);
  const home = read('/public/index.html');
  assert.match(home, /href="\/privacy">Privacy</);
});

test('CONTRIBUTING.md exists and the footer and README link it', () => {
  const contributing = read('/CONTRIBUTING.md');
  assert.match(contributing, /## PR standards/);
  assert.match(contributing, /## Security/);
  assert.match(contributing, /agents|agent/i);
  const home = read('/public/index.html');
  assert.match(home, /CONTRIBUTING\.md" rel="noopener">Contribute</);
  assert.match(home, /label%3A%22help\+wanted%22/);
  const readme = read('/README.md');
  assert.match(readme, /CONTRIBUTING\.md/);
  assert.match(readme, /## Help improve it/);
});

test('the client pings visits once per five minutes and shows the social proof', () => {
  const js = read('/public/listing.js');
  // Cookieless ping, throttled per tab: a keepalive JSON POST, the same
  // shape the vote and view calls use.
  assert.match(js, /sf-visit-ping/);
  assert.match(js, /'\/api\/visit'/);
  assert.match(js, /keepalive:true/);
  // Home at-risk counter, Sources recent-changes list, cached-data wording.
  assert.match(js, /homeRisk/);
  assert.match(js, /view=at-risk/);
  assert.match(js, /recentEntries/);
  assert.match(js, /Serving cached data/);
  assert.match(js, /fillRecentChanges/);
});

test('the build wires the new pages, routes and functions', () => {
  const build = read('/tools/build.mjs');
  assert.match(build, /privacy\/index\.html/);
  assert.match(build, /'visit','visits','status'/);
  assert.match(build, /recent\.json/);
  // The local server exposes the same routes for testing.
  const local = read('/tools/local.mjs');
  for (const route of ['/api/visit', '/api/visits', '/api/status', '/privacy']) {
    assert.ok(local.includes(route), `local server serves ${route}`);
  }
});

test('F5 parity: llms.txt, docs.html and privacy.html match v0.10.0 filters, history, watchlist and local storage', () => {
  const llms = read('/public/llms.txt');
  for (const needle of ['owner', 'format', 'hash', 'minSeeders', 'days=30', 'exportPage', 'watchlist --file', '/docs#packing', 'Retry-After']) {
    assert.ok(llms.includes(needle), `llms.txt names ${needle}`);
  }
  const docs = read('/public/docs.html');
  for (const needle of ['id="filters"', 'id="packing"', 'minSeeders', 'watchlist --file']) {
    assert.ok(docs.includes(needle), `docs.html names ${needle}`);
  }
  const privacy = read('/public/privacy.html');
  assert.match(privacy, /local\s+browser alert settings/i);
  assert.match(privacy, /_vercel\/insights\/script\.js/);
});
