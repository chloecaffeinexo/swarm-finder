// Emit the trigger on the function itself. The generic Node builder dropped it
// from the build output even with experimentalTriggers set in vercel.json.
import {cpSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {views, viewHtml} from '../lib/views.mjs';
import {noticeScript} from './site-notice.mjs';
import {bundledListing} from './bundle-listing.mjs';
import {validateFallback} from './validate-fallback.mjs';

// A release without this asset strands first-time visitors during an outage.
// Check before the builder touches any previous output.
const backup=process.env.SWARM_FALLBACK || 'data/release-fallback.json.gz';
validateFallback(readFileSync(backup));
const out='.vercel/output';
const json=(path,data)=>writeFileSync(path,JSON.stringify(data,null,2));
// Wipe any previous output first (audit fix 11): a stale function directory
// from an older build was being shipped as-is, so the dead 19 MB audit-reset
// function kept travelling with every deploy and inflating the upload.
rmSync(out,{recursive:true,force:true});
mkdirSync(out,{recursive:true});
cpSync('public',out+'/static',{recursive:true});
// A packaged snapshot lets a cold browser recover without the API.
if (backup) {
  cpSync(backup,out+'/static/catalogue-backup.json.gz');
  for (const name of ['catalog','catalogue-view','reported','search','magnet','suggestions'])
    cpSync('lib/'+name+'.mjs',out+'/static/'+name+'.mjs');
}

// The page script ships self-contained: the module import it used to carry
// broke every archived copy (see tools/bundle-listing.mjs). Writing it over
// the copied file keeps the emitted site's one script path unchanged.
writeFileSync(out+'/static/listing.js',bundledListing());
writeFileSync(out+'/static/site-notice.js',noticeScript());
// Per-route static pages so scrapers see each view's own title, description,
// canonical and social card without running JavaScript.
const page=readFileSync('public/index.html','utf8');
for (const view of Object.keys(views)) {
  mkdirSync(out+'/static/'+view,{recursive:true});
  writeFileSync(out+'/static/'+view+'/index.html',viewHtml(page,view));
}
// The docs page is a standalone self-contained file, served at /docs.
mkdirSync(out+'/static/docs',{recursive:true});
writeFileSync(out+'/static/docs/index.html',readFileSync('public/docs.html','utf8'));
// The privacy policy is its own standalone page, served at /privacy.
mkdirSync(out+'/static/privacy',{recursive:true});
writeFileSync(out+'/static/privacy/index.html',readFileSync('public/privacy.html','utf8'));
// The recent-changes list for the Sources page: the newest changelog headings,
// generated at build time so the site never parses the changelog at runtime.
const changelog=readFileSync('CHANGELOG.md','utf8');
const recent=changelog.split(/^## /m).slice(1,6).map(block=>{
  const [title,...rest]=block.split('\n');
  return { title:title.trim(), text:rest.join('\n').trim().split(/\n\n/)[0].slice(0,320) };
});
writeFileSync(out+'/static/recent.json',JSON.stringify({generatedAt:new Date().toISOString(),entries:recent},null,2));
const headers=JSON.parse(readFileSync('tools/headers.json','utf8'));
// Vercel strips the CDN directives (s-maxage, stale-while-revalidate) from a
// function's own Cache-Control and passes only the browser directives through
// (measured 22 December 2026: the page and sitemap functions have set s-maxage
// since v0.8.5 and v0.8.9, yet live answers `public, max-age=0` with
// x-vercel-cache: MISS). The cache policy must therefore live on the route,
// where Vercel honours it; audit fix 4.
const MODEL_CACHE='public, max-age=0, s-maxage=300, stale-while-revalidate=600';
const SITEMAP_CACHE='public, max-age=0, s-maxage=3600';
json(out+'/config.json',{
  version:3,
  routes:[
    {src:'/(.*)',headers,continue:true},
    {src:'/?$',dest:'/index.html'},
    {src:'/docs/?$',dest:'/docs/index.html'},
    {src:'/privacy/?$',dest:'/privacy/index.html'},
    {src:'/popular/?$',dest:'/popular/index.html'},
    {src:'/at-risk/?$',dest:'/at-risk/index.html'},
    {src:'/worth-saving/?$',dest:'/worth-saving/index.html'},
    {src:'/sources/?$',dest:'/sources/index.html'},
    {src:'/model/(.+)',dest:'/api/page?name=$1',headers:{'Cache-Control':MODEL_CACHE}},
    {src:'/feeds/(popular|at-risk|worth-saving)\\.atom',dest:'/api/feed?view=$1'},
    {src:'/sitemap-models\\.xml',dest:'/api/sitemap',headers:{'Cache-Control':SITEMAP_CACHE}},
    {src:'/feeds/(popular|at-risk|worth-saving)\\.json',dest:'/api/feed?view=$1&format=json'},
    {handle:'filesystem'}
  ],
  schedules:{'swarm-refresh':{schedule:'0 * * * *',function:'api/refresh'}}
});
for (const name of ['catalog','refresh','vote','view','dump','page','feed','history','sitemap','visit','visits','status']) {
  const dir=out+'/functions/api/'+name+'.func';
  mkdirSync(dir+'/api',{recursive:true});
  cpSync('endpoints/'+name+'.js',dir+'/api/'+name+'.js');
  // Every function bundles lib too: the read limits made dump import
  // lib/ratelimit.mjs, and a dump bundle without lib crashes at module load.
  cpSync('lib',dir+'/lib',{recursive:true});
  if (backup && ['catalog','page','status','sitemap'].includes(name)) cpSync(backup,dir+'/swarm-catalog.json.gz');
  // The page function serves the same shell as the home page, with the model's head injected.
  if (name==='page') cpSync('public/index.html',dir+'/page.html');
  cpSync('package.json',dir+'/package.json');
  // Every function bundles node_modules: the read limits made dump import
  // @vercel/functions, and a function without the package crashes at module
  // load (the v0.8.8 deploy served 500s from search and dump for this exact
  // reason). page keeps no runtime deps of its own but bundles them for
  // uniformity; the cost is a few MB per function.
  cpSync('node_modules',dir+'/node_modules',{recursive:true,
    filter:path=>!path.includes('/.bin') && !path.includes('/.cache')});
  json(dir+'/.vc-config.json',{
    runtime:'nodejs22.x',handler:'api/'+name+'.js',launcherType:'Nodejs',
    maxDuration:name==='refresh'?300:30,
    ...(name==='refresh'?{experimentalTriggers:[{type:'schedule/v1beta'}]}:{})
  });
}
