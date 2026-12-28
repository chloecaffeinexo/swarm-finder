import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { gzipSync } from 'node:zlib';
import { validateFallback } from '../tools/validate-fallback.mjs';

test('release backup retains a real observation and rejects missing or corrupt data',()=>{
  const pack=value=>gzipSync(JSON.stringify(value));
  assert.deepEqual(validateFallback(pack({openface:{fetchedAt:123,rows:[{repo:'org/model'}]}})),{lastFetch:123,rows:1});
  assert.throws(()=>validateFallback(pack({openface:{fetchedAt:123,rows:[]}})));
  assert.throws(()=>validateFallback(pack({openface:{rows:[{}]}})));
  assert.throws(()=>validateFallback(pack({hfmeta:{fetchedAt:123,rows:[{}]}})));
  assert.throws(()=>validateFallback(Buffer.from('not gzip')));
});
