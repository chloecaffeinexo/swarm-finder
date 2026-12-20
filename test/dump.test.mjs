import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import dump from '../endpoints/dump.js';

test('daily dump accepts a matching signed release and rejects bad metadata', async t => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const previousKey = process.env.SWARM_DUMP_PUBLIC_KEY;
  process.env.SWARM_DUMP_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' });
  t.after(() => {
    if (previousKey === undefined) delete process.env.SWARM_DUMP_PUBLIC_KEY;
    else process.env.SWARM_DUMP_PUBLIC_KEY = previousKey;
  });

  const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const infohash = 'a'.repeat(40);
  const name = 'swarmfinder-catalog-' + date;
  const magnetText = [
    'Swarm Finder catalogue dump — ' + date + ' (UTC)',
    'infohash: ' + infohash,
    'magnet: magnet:?xt=urn:btih:' + infohash + '&dn=' + name + '&tr=udp%3A%2F%2Fexample.org',
    '',
  ].join('\n');
  const manifest = { version: 1, date, infohash, torrent: { name: name + '.torrent' }, magnetText };
  const envelope = data => {
    const payload = Buffer.from(JSON.stringify(data));
    return { payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') };
  };

  let upstream = envelope(manifest);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://data.qcai.uk/latest.json');
    assert.equal(options.redirect, 'error');
    return upstream ? Response.json(upstream) : new Response('', { status: 503 });
  });

  async function request(method) {
    const res = {
      statusCode: 200, headers: {}, body: undefined,
      setHeader(key, value) { this.headers[key] = value; },
      end(value) { this.body = value; },
    };
    await dump({ method }, res);
    return res;
  }

  const valid = await request('GET');
  assert.equal(valid.statusCode, 200);
  assert.equal(valid.headers['X-Swarm-Dump-Date'], date);
  assert.equal(valid.headers['X-Swarm-Dump-Torrent'], 'https://data.qcai.uk/' + name + '.torrent');
  assert.equal(valid.body, magnetText);
  assert.equal((await request('HEAD')).body, undefined);
  assert.equal((await request('POST')).statusCode, 405);

  upstream.payload = Buffer.from(JSON.stringify({ ...manifest, magnetText: 'tampered' })).toString('base64');
  assert.equal((await request('GET')).statusCode, 502);
  upstream = envelope({ ...manifest, torrent: { name: '../bad.torrent' } });
  assert.equal((await request('GET')).statusCode, 502);
  upstream = envelope({ ...manifest, date: '2099-01-01' });
  assert.equal((await request('GET')).statusCode, 502);
  upstream = null;
  const unavailable = await request('GET');
  assert.equal(unavailable.statusCode, 502);
  assert.equal(unavailable.headers['Cache-Control'], 'no-store');
});
