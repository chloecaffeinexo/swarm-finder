// Per-view head content, shared by the Vercel build and the local dev server.
// All three routes serve the same page body; the head and h1 differ per route so
// crawlers and social scrapers see the right title, description and URL for
// /popular and /at-risk without running JavaScript. listing.js sets the same
// values client-side, so the page never flickers between the two.
const SITE = 'https://swarm.qcai.uk';

export const views = {
  popular: {
    path: '/popular',
    title: 'Popular models | Swarm Finder',
    description: 'Open-weight AI model torrents ranked by live swarm activity: real seeder and leecher counts from every torrent site in one search.',
    h1: 'Popular models',
    imageAlt: 'Swarm Finder: a ranked leaderboard of gold dithered bars beside the heading Popular models'
  },
  'at-risk': {
    path: '/at-risk',
    title: 'At risk | Swarm Finder',
    description: 'Open-weight AI model torrents with no seeders or only one or two left, found across every torrent site, so they can be seeded before they disappear.',
    h1: 'At risk',
    imageAlt: 'Swarm Finder: a sparse, fading gold dithered swarm beside the heading At risk',
    intro: 'A pack is At risk when every seeder report in the last six hours shows zero seeders, or only one or two under the low filter. The trend line is the seven-day direction. Open any model for the full explanation of every number on its page.'
  },
  'worth-saving': {
    path: '/worth-saving',
    title: 'Worth saving | Swarm Finder',
    description: 'No idea what to seed? A mirror of Pirate Face\'s Worth rescuing picks and the Artificial Analysis capability ranking, with live magnets, in Swarm Finder\'s own layout.',
    h1: 'Worth saving',
    imageAlt: 'Swarm Finder: a bright gold beacon node ringed by two circles beside the heading Worth saving',
    intro: 'Looking for a torrent to seed? Browse Pirate Face’s historic picks, the Artificial Analysis capability ranking and models being downloaded without seeders. Counts and magnets are checked by Swarm Finder.'
  },
  sources: {
    path: '/sources',
    title: 'Sources | Swarm Finder',
    description: 'Every torrent site Swarm Finder reads, with live coverage, listing counts and last-check times for open-weight AI model torrents, in one place.',
    h1: 'Sources',
    imageAlt: 'Swarm Finder: gold dithered streams from many torrent sites converging into one bright swarm beside the heading Sources',
    intro: ''
  }
};

for (const v of Object.values(views)) {
  v.url = SITE + v.path;
  // Each route carries its own social card, so a shared link previews the page it opens.
  v.image = `${SITE}/og-${v.path.slice(1)}-1200x630.png`;
}

// Keep the shared banner decorative while each route retains its own H1.
function sharedHero(html) {
  return html.replace(/(<section class="hero" id="hero">[\s\S]*?)<h1([^>]*)>([\s\S]*?)<\/h1>([\s\S]*?<\/section>)/,
    (_m, before, _attrs, content, after) => `${before}<p class="hero-title">${content}</p>${after}`);
}

export function viewHtml(html, view) {
  const v = views[view];
  if (!v) return html;
  let body = sharedHero(html)
    .replace(/<h[12] id="results"([^>]*)>[^<]*<\/h[12]>/, (_m, attrs) => `<h1 id="results"${attrs}>${v.h1}</h1>`);
  if (view === 'sources') body = body.replace('<body>', '<body class="sources-view">')
    .replace('<div class="controls" id="controls">', '<div class="controls" id="controls" hidden>')
    .replace(/<!-- catalogue-help -->[\s\S]*?<!-- \/catalogue-help -->/, '');
  if (view === 'sources' || view === 'worth-saving') body = body
    .replace('<button type="button" id="toggleFilters"', '<button hidden type="button" id="toggleFilters"');
  // Every replacement below is a function, so `$` in a value is never treated as a
  // pattern reference by String.replace ($& and friends); the values here are
  // trusted literals today, this shape keeps a future edit from reintroducing the
  // model-page bug (fix 1, 21 December 2026).
  return body
    .replace(/<title>[^<]*<\/title>/, () => `<title>${v.title}</title>`)
    .replace(/<meta name="description" content="[^"]*"/, () => `<meta name="description" content="${v.description}"`)
    .replace(/<link rel="canonical" href="[^"]*"/, () => `<link rel="canonical" href="${v.url}"`)
    .replace(/<meta property="og:title" content="[^"]*"/, () => `<meta property="og:title" content="${v.title}"`)
    .replace(/<meta property="og:description" content="[^"]*"/, () => `<meta property="og:description" content="${v.description}"`)
    .replace(/<meta property="og:url" content="[^"]*"/, () => `<meta property="og:url" content="${v.url}"`)
    .replace(/<meta name="twitter:title" content="[^"]*"/, () => `<meta name="twitter:title" content="${v.title}"`)
    .replace(/<meta name="twitter:description" content="[^"]*"/, () => `<meta name="twitter:description" content="${v.description}"`)
    .replace(/<meta property="og:image" content="[^"]*"/, () => `<meta property="og:image" content="${v.image}"`)
    .replace(/<meta property="og:image:alt" content="[^"]*"/, () => `<meta property="og:image:alt" content="${v.imageAlt}"`)
    .replace(/<meta name="twitter:image" content="[^"]*"/, () => `<meta name="twitter:image" content="${v.image}"`)
    .replace(/<meta name="twitter:image:alt" content="[^"]*"/, () => `<meta name="twitter:image:alt" content="${v.imageAlt}"`)
    .replace(new RegExp(`<a href="${v.path}"([ >])`), (m) => `<a href="${v.path}" aria-current="page"${m.at(-1)}`)
    .replace('<p id="intro"></p>',
      () => v.intro ? `<p id="intro">${v.intro}</p>` : '<p id="intro"></p>');
}

// ---- Model pages: /model/<repo> ----
// Thousands of models, one generic card: the head names the model, the social
// image is the shared model card, and the body is the same app shell so
// listing.js can render the model's torrents client-side. modelHtml is shared
// by the /api/page function, the local dev server and the tests.
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const MODEL_CARD = `${SITE}/og-model-1200x630.png`;
const MODEL_CARD_ALT = 'Swarm Finder: a gold dithered swarm seen through a magnifying glass beside the heading Model torrents';

export function modelView(name) {
  const clean = String(name).trim().slice(0, 200);
  return {
    title: `${clean} torrents | Swarm Finder`,
    description: `Torrents for ${clean}: quantisations, revisions and sizes across every torrent site, with live seeder counts, magnets and watch controls.`,
    url: `${SITE}/model/${encodeURIComponent(clean)}`,
    h1: clean,
    image: MODEL_CARD,
    imageAlt: MODEL_CARD_ALT
  };
}

// Machine-readable model data: one schema.org Dataset per model, one
// DataDownload per pack. Seeders, leechers and DHT peers have no standard
// property on DataDownload, so they travel as clearly named custom properties
// beside the standard ones rather than being forced into a wrong slot.
// Returns null when there is nothing honest to publish, never a stub.
export function modelJsonLd(name, item, fetchedAt) {
  if (!item || !Array.isArray(item.packs)) return null;
  const packs = item.packs.filter(p => p && /^[a-f0-9]{40}$/i.test(String(p.hash || '')));
  if (!packs.length) return null;
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
  const v = modelView(String(item.repo || name).trim());
  const data = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: item.repo || v.h1,
    url: v.url,
    description: v.description,
    isAccessibleForFree: true,
    dateModified: Number.isFinite(fetchedAt) ? new Date(fetchedAt).toISOString() : undefined,
    license: item.license || undefined,
    keywords: [...new Set(packs.map(p => p.quant).filter(Boolean))],
    creator: { '@type': 'Organization', name: String(item.repo || name).split('/')[0] },
    distribution: packs.map(p => ({
      '@type': 'DataDownload',
      name: [p.quant, p.spec].filter(Boolean).join(' ') || item.repo || v.h1,
      encodingFormat: 'application/x-bittorrent',
      contentUrl: p.magnet || undefined,
      identifier: String(p.hash).toLowerCase(),
      contentSize: count(p.sizeBytes) != null ? String(p.sizeBytes) : undefined,
      seeders: count(p.seeders),
      leechers: count(p.leechers),
      dhtPeers: p.dht && Number.isFinite(p.dht.peers) ? p.dht.peers : undefined,
      sources: (p.sites || []).map(s => s.site).filter(Boolean),
      dateModified: p.checked ? new Date(p.checked).toISOString() : undefined
    }))
  };
  // '<' is escaped so no repo or field value can close the script element
  // early; JSON readers see the original character back from \u003c.
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

export function modelHtml(html, name, data) {
  const raw = String(name).trim();
  if (!raw || raw.length > 200) return html;
  const v = modelView(raw);
  // Keep the shared hero and the model name as the page heading.
  const body = sharedHero(html)
    .replace('<body>', '<body class="model-view">')
    .replace('<button type="button" id="toggleFilters"', '<button hidden type="button" id="toggleFilters"')
    .replace('<div class="controls" id="controls">', '<div class="controls" id="controls" hidden>')
    .replace('<div class="heading">', '<a class="back" id="backResults" href="/">‹ Back to results</a><div class="heading">')
    .replace(/<!-- catalogue-help -->[\s\S]*?<!-- \/catalogue-help -->/, '')
    .replace(/<h[12] id="results"([^>]*)>[^<]*<\/h[12]>/, (_m, attrs) => `<h1 id="results"${attrs}>${escapeHtml(v.h1)}</h1>`);
  // Every replacement below passes a function, so `$` in a model name is never
  // read as a replacement pattern ($&, $`, $' expand the match and blew the
  // response up to 283 MB before this shape; measured 21 December 2026).
  const head = body
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(v.title)}</title>`)
    .replace(/<meta name="description" content="[^"]*"/, () => `<meta name="description" content="${escapeHtml(v.description)}"`)
    .replace(/<link rel="canonical" href="[^"]*"/, () => `<link rel="canonical" href="${escapeHtml(v.url)}"`)
    .replace(/<meta property="og:title" content="[^"]*"/, () => `<meta property="og:title" content="${escapeHtml(v.title)}"`)
    .replace(/<meta property="og:description" content="[^"]*"/, () => `<meta property="og:description" content="${escapeHtml(v.description)}"`)
    .replace(/<meta property="og:url" content="[^"]*"/, () => `<meta property="og:url" content="${escapeHtml(v.url)}"`)
    .replace(/<meta name="twitter:title" content="[^"]*"/, () => `<meta name="twitter:title" content="${escapeHtml(v.title)}"`)
    .replace(/<meta name="twitter:description" content="[^"]*"/, () => `<meta name="twitter:description" content="${escapeHtml(v.description)}"`)
    .replace(/<meta property="og:image" content="[^"]*"/, () => `<meta property="og:image" content="${v.image}"`)
    .replace(/<meta property="og:image:alt" content="[^"]*"/, () => `<meta property="og:image:alt" content="${escapeHtml(v.imageAlt)}"`)
    .replace(/<meta name="twitter:image" content="[^"]*"/, () => `<meta name="twitter:image" content="${v.image}"`)
    .replace(/<meta name="twitter:image:alt" content="[^"]*"/, () => `<meta name="twitter:image:alt" content="${escapeHtml(v.imageAlt)}"`);
  // Structured data rides at the end of the body: valid placement for
  // application/ld+json, and it never disturbs the head replacements above.
  // No data (model absent, snapshot unavailable) means no script element at all.
  const ld = data ? modelJsonLd(raw, data.item, data.fetchedAt) : null;
  if (!ld) return head;
  // The same snapshot item rides beside the structured data as plain JSON:
  // listing.js paints the model from it without a network round trip, so the
  // page arrives whole instead of popping in (the layout-shift audit, 23
  // December 2026, traced the model page's CLS 0.599 to that fetch). The
  // manual refresh and the five-minute refresh still fetch live data.
  // '<' is escaped so no field value can close the script element early.
  const modelData = '<script type="application/json" id="modelData">' +
    JSON.stringify({ item: data.item, fetchedAt: data.fetchedAt }).replace(/</g, '\\u003c') + '</script>';
  // Give readers without scripts a useful summary of the same snapshot.
  const {packs, reportedSeeds} = data.item;
  const quants = [...new Set(packs.map(p => p?.quant).filter(Boolean))].slice(0, 8);
  const summary = [packs.length + (packs.length === 1 ? ' torrent' : ' torrents'),
    Number.isSafeInteger(reportedSeeds) ? reportedSeeds + ' reported seeds' : '',
    quants.map(escapeHtml).join(', ')].filter(Boolean).join(' · ');
  const rendered = head.replace('<div id="out"></div>', () =>
    `<div id="out"><noscript><p>${summary}</p></noscript></div>`);
  const script = modelData + '<script type="application/ld+json">' + ld + '</script>';
  return rendered.includes('</body>') ? rendered.replace('</body>', () => script + '</body>') : rendered + script;
}
