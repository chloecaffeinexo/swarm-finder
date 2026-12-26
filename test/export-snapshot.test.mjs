import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import catalog from '../endpoints/catalog.js';

test('all matching rows are returned in one snapshot response and combined filters keep results and exports aligned',async()=>{
  const now=Date.now(),dir=mkdtempSync(join(tmpdir(),'swarm-export-')),file=join(dir,'snapshot.gz');
  const hashA='a'.repeat(40),hashB='b'.repeat(40);
  const rows=[
    ...Array.from({length:53},(_,i)=>({site:'openface',repo:'org/model'+i,
      infohash:i.toString(16).padStart(40,'0'),seeders:1,leechers:1,fetchedAt:now,observedAt:now})),
    {site:'openface',repo:'Qwen/Test-8B',infohash:hashA,format:'gguf',quant:'Q4_K_M',seeders:1,leechers:0,fetchedAt:now,observedAt:now},
    {site:'openface',repo:'Qwen/Test-8B',infohash:hashB,format:'safetensors',quant:'BF16',seeders:12,leechers:2,fetchedAt:now,observedAt:now},
  ];
  writeFileSync(file,gzipSync(JSON.stringify({openface:{rows,fetchedAt:now}})));
  process.env.SWARM_SNAPSHOT=file;
  try {
    const res={statusCode:200,setHeader(){},end(body){this.body=body;}};
    await catalog({method:'GET',url:'/api/catalog?view=browse&export=1'},res);
    assert.equal(res.statusCode,200);
    const data=JSON.parse(res.body);
    assert.equal(data.rows.length,55);
    assert.equal(new Set(data.rows.map(r=>r.model)).size,54);
    assert.equal(data.lastFetch,now);

    // Combined owner + format + minSeeders filters must match the exact same pack in both browse and export.
    const browseRes={statusCode:200,setHeader(){},end(body){this.body=body;}};
    await catalog({method:'GET',url:'/api/catalog?view=browse&owner=Qwen&format=safetensors&minSeeders=5'},browseRes);
    const browseData=JSON.parse(browseRes.body);
    assert.equal(browseData.items.length,1);
    assert.equal(browseData.items[0].packs.length,1);
    assert.equal(browseData.items[0].packs[0].hash,hashB);

    const exportRes={statusCode:200,setHeader(){},end(body){this.body=body;}};
    await catalog({method:'GET',url:'/api/catalog?view=browse&owner=Qwen&format=safetensors&minSeeders=5&export=1'},exportRes);
    const exportData=JSON.parse(exportRes.body);
    assert.equal(exportData.rows.length,1);
    assert.equal(exportData.rows[0].hash,hashB);
    assert.equal(exportData.rows[0].format,'safetensors');

    // Mismatched combination (gguf pack only has 1 seeder, safetensors pack has 12) returns 0 rows.
    const noneRes={statusCode:200,setHeader(){},end(body){this.body=body;}};
    await catalog({method:'GET',url:'/api/catalog?view=browse&owner=Qwen&format=gguf&minSeeders=5&export=1'},noneRes);
    assert.equal(JSON.parse(noneRes.body).rows.length,0);

    // Snapshot-bound pagination slices rows cleanly without losing snapshotAt.
    const page1Res={statusCode:200,setHeader(){},end(body){this.body=body;}};
    await catalog({method:'GET',url:'/api/catalog?view=browse&export=1&exportPage=1&exportLimit=20'},page1Res);
    const page1=JSON.parse(page1Res.body);
    assert.equal(page1.rows.length,20);
    assert.equal(page1.totalRows,55);
    assert.equal(page1.page,1);
    assert.equal(page1.pages,3);
    assert.equal(page1.truncated,true);
    assert.equal(page1.snapshotAt,now);
  } finally {
    delete process.env.SWARM_SNAPSHOT;
  }
});
