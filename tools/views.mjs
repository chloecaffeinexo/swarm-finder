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
    h1: 'Popular models'
  },
  'at-risk': {
    path: '/at-risk',
    title: 'At risk | Swarm Finder',
    description: 'Open-weight AI model torrents with no seeders or only one or two left, found across every torrent site, so they can be seeded before they disappear.',
    h1: 'At risk'
  }
};

for (const v of Object.values(views)) v.url = SITE + v.path;

export function viewHtml(html, view) {
  const v = views[view];
  if (!v) return html;
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${v.title}</title>`)
    .replace(/<meta name="description" content="[^"]*"/, `<meta name="description" content="${v.description}"`)
    .replace(/<link rel="canonical" href="[^"]*"/, `<link rel="canonical" href="${v.url}"`)
    .replace(/<meta property="og:title" content="[^"]*"/, `<meta property="og:title" content="${v.title}"`)
    .replace(/<meta property="og:description" content="[^"]*"/, `<meta property="og:description" content="${v.description}"`)
    .replace(/<meta property="og:url" content="[^"]*"/, `<meta property="og:url" content="${v.url}"`)
    .replace(/<meta name="twitter:title" content="[^"]*"/, `<meta name="twitter:title" content="${v.title}"`)
    .replace(/<meta name="twitter:description" content="[^"]*"/, `<meta name="twitter:description" content="${v.description}"`)
    .replace(/<h1 id="results"[^>]*>[^<]*<\/h1>/, m => m.replace(/>[^<]*</, `>${v.h1}<`))
    .replace(new RegExp(`<a href="${v.path}">`), `<a href="${v.path}" aria-current="page">`);
}
