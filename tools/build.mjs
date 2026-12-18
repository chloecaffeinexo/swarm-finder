// Emit the trigger on the function itself. The generic Node builder dropped it
// from the build output even with experimentalTriggers set in vercel.json.
import {cpSync, mkdirSync, writeFileSync, readFileSync} from 'node:fs';

const out='.vercel/output';
const json=(path,data)=>writeFileSync(path,JSON.stringify(data,null,2));
mkdirSync(out,{recursive:true});
cpSync('public',out+'/static',{recursive:true});
const headers=JSON.parse(readFileSync('tools/headers.json','utf8'));
json(out+'/config.json',{
  version:3,
  routes:[
    {src:'/(.*)',headers,continue:true},
    {src:'/(popular|at-risk)?/?$',dest:'/index.html'},
    {handle:'filesystem'}
  ],
  schedules:{'swarm-refresh':{schedule:'*/15 * * * *',function:'api/refresh'}}
});
for (const name of ['catalog','refresh','search']) {
  const dir=out+'/functions/api/'+name+'.func';
  mkdirSync(dir+'/api',{recursive:true});
  cpSync('endpoints/'+name+'.js',dir+'/api/'+name+'.js');
  cpSync('lib',dir+'/lib',{recursive:true});
  cpSync('package.json',dir+'/package.json');
  if (name!=='search') cpSync('node_modules',dir+'/node_modules',{recursive:true,
    filter:path=>!path.includes('/.bin') && !path.includes('/.cache')});
  json(dir+'/.vc-config.json',{
    runtime:'nodejs22.x',handler:'api/'+name+'.js',launcherType:'Nodejs',
    maxDuration:name==='refresh'?180:30,
    ...(name==='refresh'?{experimentalTriggers:[{type:'schedule/v1beta'}]}:{})
  });
}
