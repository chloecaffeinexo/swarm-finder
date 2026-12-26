import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function githubSlug(heading) {
  return heading
    .toLowerCase()
    .replace(/\`/g, '')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

function markdownHeadings(text) {
  const slugs = new Set();
  for (const line of text.split(/\r?\n/)) {
    const m = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (m) slugs.add(githubSlug(m[1]));
  }
  return slugs;
}

function htmlIds(html) {
  const ids = new Set();
  const re = /\bid="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) ids.add(m[1]);
  return ids;
}

function extractMarkdownLinks(text) {
  const out = [];
  const re = /\[([^\]]*)\]\(([^)]+)\)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    out.push(m[2].split(/\s+/)[0]);
  }
  return out;
}

function extractHtmlLinks(html) {
  const out = [];
  const re = /\b(?:href|src)="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    out.push(m[1].replace(/&amp;/g, '&'));
  }
  return out;
}

const KNOWN_SITE_ROUTES = new Set([
  '/',
  '/popular',
  '/at-risk',
  '/worth-saving',
  '/sources',
  '/docs',
  '/privacy',
  '/llms.txt',
  '/openapi.json',
  '/mirrors.json',
  '/origin.json',
  '/sitemap.xml',
  '/sitemap-models.xml',
  '/api/catalog',
  '/api/dump',
  '/api/history',
  '/api/status',
  '/api/visits',
  '/_vercel/insights/script.js',
]);

test('README.md, CONTRIBUTING.md and SECURITY.md internal links and anchors resolve', () => {
  for (const file of ['README.md', 'CONTRIBUTING.md', 'SECURITY.md']) {
    const text = readText(file);
    const headings = markdownHeadings(text);
    const links = extractMarkdownLinks(text);
    assert.ok(links.length > 0, file + ' should have links');
    for (const target of links) {
      if (/^https?:\/\//.test(target)) continue;
      if (target.startsWith('#')) {
        assert.ok(headings.has(target.slice(1)), file + ' missing heading anchor ' + target);
        continue;
      }
      const [relPath, hash] = target.split('#');
      const resolved = path.resolve(ROOT, path.dirname(file), relPath);
      assert.ok(fs.existsSync(resolved), file + ' broken relative link ' + target);
      if (hash && resolved.endsWith('.md')) {
        const targetHeadings = markdownHeadings(fs.readFileSync(resolved, 'utf8'));
        assert.ok(targetHeadings.has(hash), file + ' broken target anchor ' + target);
      }
    }
  }
});

test('public/docs.html internal links, anchors and static assets resolve', () => {
  const html = readText('public/docs.html');
  const ids = htmlIds(html);
  const links = extractHtmlLinks(html);
  assert.ok(links.length > 0);
  for (const target of links) {
    if (/^https?:\/\//.test(target)) continue;
    if (target.startsWith('#')) {
      assert.ok(ids.has(target.slice(1)), 'public/docs.html missing anchor ' + target);
      continue;
    }
    const [urlPath, hash] = target.split('#');
    const cleanPath = urlPath.split('?')[0];
    if (KNOWN_SITE_ROUTES.has(cleanPath)) continue;
    const publicFile = path.join(ROOT, 'public', cleanPath.replace(/^\//, ''));
    assert.ok(fs.existsSync(publicFile), 'public/docs.html broken static asset ' + target);
    if (hash && publicFile.endsWith('.html')) {
      assert.ok(htmlIds(fs.readFileSync(publicFile, 'utf8')).has(hash), 'broken html anchor ' + target);
    }
  }
});

test('public/llms.txt links point to valid site anchors and repo docs', () => {
  const text = readText('public/llms.txt');
  const docsIds = htmlIds(readText('public/docs.html'));
  const links = extractMarkdownLinks(text);
  assert.ok(links.length >= 8);
  for (const target of links) {
    const u = new URL(target);
    if (u.hostname === 'swarm.qcai.uk') {
      if (u.pathname === '/docs' && u.hash) {
        assert.ok(docsIds.has(u.hash.slice(1)), 'llms.txt broken docs anchor ' + target);
      } else {
        assert.ok(KNOWN_SITE_ROUTES.has(u.pathname), 'llms.txt unknown site route ' + target);
      }
    } else if (u.hostname === 'github.com' && u.pathname.startsWith('/chloecaffeinexo/swarm-finder/blob/main/')) {
      const rel = u.pathname.replace('/chloecaffeinexo/swarm-finder/blob/main/', '');
      assert.ok(fs.existsSync(path.join(ROOT, rel)), 'llms.txt broken repo blob link ' + target);
    }
  }
});

test('private security reporting route is documented and linked', () => {
  const advisoryUrl = 'https://github.com/chloecaffeinexo/swarm-finder/security/advisories/new';
  const security = readText('SECURITY.md');
  assert.match(security, /security\/advisories\/new/);
  assert.ok(readText('README.md').includes('SECURITY.md'), 'README.md should link SECURITY.md');
  assert.ok(readText('README.md').includes(advisoryUrl), 'README.md should link private security advisory');
  assert.ok(readText('CONTRIBUTING.md').includes('SECURITY.md'), 'CONTRIBUTING.md should link SECURITY.md');
  assert.ok(readText('CONTRIBUTING.md').includes(advisoryUrl), 'CONTRIBUTING.md should link private security advisory');
  assert.ok(readText('public/docs.html').includes('SECURITY.md'), 'public/docs.html should link SECURITY.md');
  assert.ok(readText('public/docs.html').includes(advisoryUrl), 'public/docs.html should link private security advisory');
  assert.ok(readText('public/llms.txt').includes('SECURITY.md'), 'public/llms.txt should link SECURITY.md');
});
