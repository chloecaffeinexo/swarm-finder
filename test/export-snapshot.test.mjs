import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import catalog from '../endpoints/catalog.js';

test('all matching rows are returned in one snapshot response',async()=>{
  const now=Date.now(),dir=mkdtempSync(join(tmpdir(),'swarm-export-')),file=join(dir,'snapshot.gz');
  const rows=Array.from({length:55},(_,i)=>({site:'openface',repo:'org/model'+i,
    infohash:i.toString(16).padStart(40,'0'),seeders:1,leechers:1,fetchedAt:now,observedAt:now}));
  writeFileSync(file,gzipSync(JSON.stringify({openface:{rows,fetchedAt:now}})));
  process.env.SWARM_SNAPSHOT=file;
  const res={statusCode:200,setHeader(){},end(body){this.body=body;}};
  await catalog({method:'GET',url:'/api/catalog?view=browse&export=1'},res);
  assert.equal(res.statusCode,200);
  const data=JSON.parse(res.body);
  assert.equal(data.rows.length,55);
  assert.equal(new Set(data.rows.map(r=>r.model)).size,55);
  assert.equal(data.lastFetch,now);
  delete process.env.SWARM_SNAPSHOT;
});
