// The dynamic sitemap: every model page and the three feeds, built from the
// live snapshot so it stays fresh as models come and go. The static
// public/sitemap.xml keeps the seven site routes; robots.txt lists both.
const SITE = 'https://swarm.qcai.uk';
const FEEDS = ['popular', 'at-risk', 'worth-saving'];

const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

export function sitemapXml(repos) {
  // One URL per model, keyed on the catalogue's own model key (repo lowercased)
  // so the same repository seen by two sources is listed once.
  const seen = new Map();
  for (const repo of repos) {
    if (typeof repo !== 'string' || !repo.trim()) continue;
    const key = repo.trim().toLowerCase();
    if (!seen.has(key)) seen.set(key, repo.trim());
  }
  const entries = [...seen.values()].map(repo =>
    `<url><loc>${esc(`${SITE}/model/${encodeURIComponent(repo)}`)}</loc><changefreq>hourly</changefreq></url>`);
  for (const feed of FEEDS) {
    entries.push(`<url><loc>${esc(`${SITE}/feeds/${feed}.atom`)}</loc><changefreq>hourly</changefreq></url>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries.join('')}</urlset>\n`;
}
