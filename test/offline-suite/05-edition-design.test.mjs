import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { buildEdition, buildRecoveryPackage } from '../../lib/edition.mjs';
import { LocalEditionStore } from '../../lib/storage/local-edition-store.mjs';
import { seedLedgerFromSnapshot } from '../../lib/collection-ledger.mjs';
import { validateCandidateEdition } from '../../lib/publication-gate.mjs';
import { createLocalServer } from '../../tools/serve-local.mjs';

const snapshot = [process.env.SF_SNAPSHOT_PATH, 'data/cloudflare-trial.json.gz'].find(p => p && existsSync(p));
const original = JSON.parse(gunzipSync(readFileSync(snapshot)).toString());
const feeds = {};
let remaining = 8;
for (const [key, value] of Object.entries(original)) {
  if (Array.isArray(value?.rows)) {
    const rows = value.rows.slice(0, remaining);
    remaining -= rows.length;
    feeds[key] = { ...value, rows };
  } else feeds[key] = value;
}
const now = Math.max(...Object.values(original).map(f => f?.fetchedAt || 0)) + 60000;
const root = mkdtempSync(join(tmpdir(), 'sf-edition-design-'));
const dir = join(root, 'edition');
const { manifest } = buildEdition({ feeds, outDir: dir, editionId: 'design-test', now });
const read = (base, rel) => readFileSync(join(base, rel), 'utf8');
const hash = buf => createHash('sha256').update(buf).digest('hex');

test('Every generated page shares approved theme assets and restores all mobile columns', () => {
  const source = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');
  const css = read(dir, manifest.pageAssets.stylePath);
  for (const theme of ['dark', 'light', 'high-visibility']) {
    const block = source.match(new RegExp(`html\\[data-theme="${theme}"\\]\\s*\\{([\\s\\S]*?)\\n  \\}`))[1];
    const actual = css.match(new RegExp(`html\\[data-theme="${theme}"\\]\\s*\\{([\\s\\S]*?)\\n\\}`))[1];
    for (const name of ['paper','card','fg','muted','gold','gold-deep','line','on-gold']) {
      const re = new RegExp(`--${name}:\\s*([^;]+);`);
      assert.equal(actual.match(re)[1].trim(), block.match(re)[1].trim(), `${theme} ${name}`);
    }
  }
  assert.ok(!/th:nth-child\([34]\).*display:\s*none/.test(css));
  const pages = ['index.html','popular/index.html','at-risk/index.html','worth-saving/index.html','sources/index.html','docs/index.html','privacy/index.html'];
  const sitemap = read(dir,'sitemap.xml');
  for (const m of sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const path = new URL(m[1], 'https://mirror.example').pathname;
    if (path.startsWith('/model/')) pages.push(decodeURIComponent(path.slice(1)) + 'index.html');
  }
  for (const page of pages) {
    const html = read(dir,page);
    assert.ok(html.includes('<html lang="en-AU" data-theme="dark">'),page);
    assert.ok(html.includes('/'+manifest.pageAssets.stylePath),page);
    assert.ok(html.includes('/'+manifest.pageAssets.scriptPath),page);
    assert.ok(html.includes('id="sf-theme-picker"'),page);
    assert.ok(/data-theme-choice=\\?"high-visibility/.test(read(dir,manifest.pageAssets.scriptPath)),page);
    assert.ok(!html.includes('<style>'),page);
    assert.ok(!/<(?:script|img|link)\b[^>]*(?:src|href)="https?:\/\//.test(html.replace(/<link rel="canonical"[^>]*>/g,'')),page);
  }
  assert.ok(read(dir,'sources/index.html').includes('class="sf-table-sources"'));
  assert.ok(css.includes('.sf-table-sources td:nth-child(4)::before { content:"Last checked"; }'));
  assert.ok(css.includes('.sf-table-sources td:nth-child(3)::before { content:"Listings"; }'));
  assert.ok(read(dir,'index.html').includes('class="sf-table-catalogue"'));
  assert.ok(!read(dir,'sources/index.html').includes('id="sf-search-form"'));
  assert.ok(read(dir,'index.html').includes(source.match(/<div class="donation">\s*<code>(.*?)<\/code>/s)[1]));
});

test('Recovery package includes verified shared design assets', () => {
  const dest=join(root,'recovery');
  buildRecoveryPackage(dir,dest);
  const recovery=JSON.parse(read(dest,'manifest.json'));
  for(const rel of Object.values(manifest.pageAssets)) {
    assert.equal(hash(readFileSync(join(dest,rel))),manifest.digests[rel]);
    assert.equal(recovery.digests[rel],manifest.digests[rel]);
    assert.ok(read(dest,'index.html').includes(`"./${rel}"`));
  }
  assert.equal(recovery.digests['index.html'],hash(readFileSync(join(dest,'index.html'))));
});

test('Publication gate rejects an edition missing its shared stylesheet', () => {
  const dest=join(root,'missing-style');
  buildEdition({feeds,outDir:dest,editionId:'missing-style',now,generateModelHtmlPages:false});
  const ledger=seedLedgerFromSnapshot(feeds,{now});
  const before=validateCandidateEdition({candidateLedger:ledger,editionDir:dest,now,allowPartialLegacy:true});
  assert.equal(before.ok,true,JSON.stringify(before.failures));
  const rel=JSON.parse(read(dest,'manifest.json')).pageAssets.stylePath;
  renameSync(join(dest,rel),join(dest,rel+'.missing'));
  const after=validateCandidateEdition({candidateLedger:ledger,editionDir:dest,now,allowPartialLegacy:true});
  assert.equal(after.ok,false);
  assert.ok(after.failures.some(f=>f.detail.includes(rel)));
});

test('Failed refresh is visible on served pages without changing the saved edition', async () => {
  const storeRoot=join(root,'store');
  const store=new LocalEditionStore(storeRoot);
  store.stageEdition('design-test',dir);
  const ledger=seedLedgerFromSnapshot(feeds,{now});
  assert.equal(store.publishEdition({editionId:'design-test',candidateLedger:ledger,now,allowPartialLegacy:true}).published,true);
  const app=createLocalServer({storeRoot});
  const {port}=await app.start();
  const base=`http://127.0.0.1:${port}`;
  try {
    const saved=readFileSync(join(store.getCurrentEditionDir(),'index.html'));
    assert.deepEqual(await (await fetch(base+'/refresh-status.json')).json(),{editionId:'design-test',failed:false,at:null});
    store.recordFailedAttempt({reason:'private error /private/path',reportPath:'/private/report',now:now+1000});
    const response=await fetch(base+'/refresh-status.json');
    assert.equal(response.headers.get('cache-control'),'no-store');
    const status=await response.json();
    assert.equal(status.failed,true);
    assert.ok(!JSON.stringify(status).includes('/private/'));
    for(const path of ['/','/sources/']) {
      const page=await fetch(base+path);
      const html=await page.text();
      assert.equal(page.headers.get('cache-control'),'no-store');
      assert.ok(html.includes('data-sf-failed="runtime"'));
      assert.ok(html.includes('data-refresh-status="true"'));
      assert.ok(!html.includes('/private/'));
    }
    assert.deepEqual(readFileSync(join(store.getCurrentEditionDir(),'index.html')),saved);
    const icon=await fetch(base+'/'+manifest.pageAssets.iconPath);
    assert.equal(icon.headers.get('content-type'),'image/svg+xml');
  } finally { await app.close(); }
});
