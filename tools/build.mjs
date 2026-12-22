// Emit the trigger on the function itself. The generic Node builder dropped it
// from the build output even with experimentalTriggers set in vercel.json.
import {cpSync, mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {views, viewHtml} from '../lib/views.mjs';

const out='.vercel/output';
const json=(path,data)=>writeFileSync(path,JSON.stringify(data,null,2));
mkdirSync(out,{recursive:true});
cpSync('public',out+'/static',{recursive:true});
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
const headers=JSON.parse(readFileSync('tools/headers.json','utf8'));
json(out+'/config.json',{
  version:3,
  routes:[
    {src:'/(.*)',headers,continue:true},
    {src:'/?$',dest:'/index.html'},
    {src:'/docs/?$',dest:'/docs/index.html'},
    {src:'/popular/?$',dest:'/popular/index.html'},
    {src:'/at-risk/?$',dest:'/at-risk/index.html'},
    {src:'/worth-saving/?$',dest:'/worth-saving/index.html'},
    {src:'/sources/?$',dest:'/sources/index.html'},
    {src:'/model/(.+)',dest:'/api/page?name=$1'},
    {src:'/feeds/(popular|at-risk|worth-saving)\\.atom',dest:'/api/feed?view=$1'},
    {src:'/sitemap-models\\.xml',dest:'/api/sitemap'},
    {src:'/feeds/(popular|at-risk|worth-saving)\\.json',dest:'/api/feed?view=$1&format=json'},
    {handle:'filesystem'}
  ],
  schedules:{'swarm-refresh':{schedule:'*/15 * * * *',function:'api/refresh'}}
});
for (const name of ['catalog','refresh','search','vote','view','dump','page','feed','history','sitemap']) {
  const dir=out+'/functions/api/'+name+'.func';
  mkdirSync(dir+'/api',{recursive:true});
  cpSync('endpoints/'+name+'.js',dir+'/api/'+name+'.js');
  // Every function bundles lib too: the read limits made dump import
  // lib/ratelimit.mjs, and a dump bundle without lib crashes at module load.
  cpSync('lib',dir+'/lib',{recursive:true});
  // The page function serves the same shell as the home page, with the model's head injected.
  if (name==='page') cpSync('public/index.html',dir+'/page.html');
  cpSync('package.json',dir+'/package.json');
  // Every function bundles node_modules: the read limits made search and dump
  // import @vercel/functions, and a function without the package crashes at
  // module load (the v0.8.8 deploy served 500s from search and dump for this
  // exact reason). page keeps no runtime deps of its own but bundles them for
  // uniformity; the cost is a few MB per function.
  cpSync('node_modules',dir+'/node_modules',{recursive:true,
    filter:path=>!path.includes('/.bin') && !path.includes('/.cache')});
  json(dir+'/.vc-config.json',{
    runtime:'nodejs22.x',handler:'api/'+name+'.js',launcherType:'Nodejs',
    maxDuration:name==='refresh'?300:30,
    ...(name==='refresh'?{experimentalTriggers:[{type:'schedule/v1beta'}]}:{})
  });
}
