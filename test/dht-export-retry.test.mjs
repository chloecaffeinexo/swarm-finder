import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {fetchCatalogue} from '../tools/dht/fetch-catalog.mjs';

test('DHT catalogue request waits for the 429 retry time and then succeeds', async () => {
  const waits=[];let calls=0;
  const fetchImpl=async()=>++calls===1
    ? new Response('',{status:429,headers:{'Retry-After':'12'}})
    : new Response('{"rows":[{"hash":"ok"}]}',{status:200});
  const text=await fetchCatalogue('https://example.test/catalogue',{fetchImpl,sleep:async ms=>waits.push(ms)});
  assert.equal(JSON.parse(text).rows.length,1);
  assert.deepEqual(waits,[12000]);assert.equal(calls,2);
});

test('DHT catalogue request stops rather than waiting beyond its budget',async()=>{
  let calls=0;const waits=[];
  await assert.rejects(fetchCatalogue('https://example.test/catalogue',{
    fetchImpl:async()=>{calls++;return new Response('',{status:429,headers:{'Retry-After':'3601'}})},
    sleep:async ms=>waits.push(ms),maxWaitMs:3600000,
  }),/429/);
  assert.equal(calls,1);assert.deepEqual(waits,[]);
});

test('DHT catalogue request reports non-rate-limit failures without retrying',async()=>{
  let calls=0;
  await assert.rejects(fetchCatalogue('https://example.test/catalogue',{
    fetchImpl:async()=>{calls++;return new Response('',{status:503})},sleep:async()=>assert.fail('unexpected retry'),
  }),/503/);
  assert.equal(calls,1);
});
