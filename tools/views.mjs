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
    imageAlt: 'Swarm Finder: a sparse, fading gold dithered swarm beside the heading At risk'
  },
  'worth-saving': {
    path: '/worth-saving',
    title: 'Worth saving | Swarm Finder',
    description: 'No idea what to seed? A mirror of Pirate Face\'s Worth rescuing picks and the Artificial Analysis capability ranking, with live magnets, in Swarm Finder\'s own layout.',
    h1: 'Worth saving',
    imageAlt: 'Swarm Finder: a bright gold beacon node ringed by two circles beside the heading Worth saving',
    intro: 'No idea what to seed? Start here. These picks come from Pirate Face\'s Worth rescuing page: the historic models they shortlist, Artificial Analysis\'s capability ranking, and the models people are downloading right now with no seeders. Without a preference of your own, a pack from this page is the most useful place to put bandwidth: each one is worth keeping, near the top of its class, or wanted by real downloaders with nobody serving it. The choices are theirs and follow their page; the layout, counts and magnets are ours.'
  },
  sources: {
    path: '/sources',
    title: 'Sources | Swarm Finder',
    description: 'Every torrent site Swarm Finder reads, with live coverage, listing counts and last-check times for open-weight AI model torrents, in one place.',
    h1: 'Sources',
    imageAlt: 'Swarm Finder: gold dithered streams from many torrent sites converging into one bright swarm beside the heading Sources',
    intro: 'Every torrent site this catalogue reads, with live coverage and last-check times. The catalogue below is what they produce together.'
  }
};

for (const v of Object.values(views)) {
  v.url = SITE + v.path;
  // Each route carries its own social card, so a shared link previews the page it opens.
  v.image = `${SITE}/og-${v.path.slice(1)}-1200x630.png`;
}

export function viewHtml(html, view) {
  const v = views[view];
  if (!v) return html;
  // The root route is the home page and keeps the hero. The other three routes drop it so
  // the page carries a single top-level heading; the results heading, a <h2> under the hero
  // at home, becomes the <h1> here. Both swaps happen before the head replacements below.
  let body = html
    .replace(/\s*<section class="hero" id="hero">[\s\S]*?<\/section>/, '')
    .replace(/<h2 id="results"([^>]*)>[^<]*<\/h2>/, (_m, attrs) => `<h1 id="results"${attrs}>${v.h1}</h1>`);
  // The Sources route lands with the coverage list already open.
  if (view === 'sources') body = body.replace('<details id="sources">', '<details id="sources" open>');
  return body
    .replace(/<title>[^<]*<\/title>/, `<title>${v.title}</title>`)
    .replace(/<meta name="description" content="[^"]*"/, `<meta name="description" content="${v.description}"`)
    .replace(/<link rel="canonical" href="[^"]*"/, `<link rel="canonical" href="${v.url}"`)
    .replace(/<meta property="og:title" content="[^"]*"/, `<meta property="og:title" content="${v.title}"`)
    .replace(/<meta property="og:description" content="[^"]*"/, `<meta property="og:description" content="${v.description}"`)
    .replace(/<meta property="og:url" content="[^"]*"/, `<meta property="og:url" content="${v.url}"`)
    .replace(/<meta name="twitter:title" content="[^"]*"/, `<meta name="twitter:title" content="${v.title}"`)
    .replace(/<meta name="twitter:description" content="[^"]*"/, `<meta name="twitter:description" content="${v.description}"`)
    .replace(/<meta property="og:image" content="[^"]*"/, `<meta property="og:image" content="${v.image}"`)
    .replace(/<meta property="og:image:alt" content="[^"]*"/, `<meta property="og:image:alt" content="${v.imageAlt}"`)
    .replace(/<meta name="twitter:image" content="[^"]*"/, `<meta name="twitter:image" content="${v.image}"`)
    .replace(/<meta name="twitter:image:alt" content="[^"]*"/, `<meta name="twitter:image:alt" content="${v.imageAlt}"`)
    .replace(new RegExp(`<a href="${v.path}"([ >])`), `<a href="${v.path}" aria-current="page"$1`)
    .replace('<p id="intro"></p>',
      v.intro ? `<p id="intro">${v.intro}</p>` : '<p id="intro"></p>');
}
