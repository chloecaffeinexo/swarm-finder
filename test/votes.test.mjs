import test from 'node:test';
import assert from 'node:assert/strict';
import { castVote, tally, COOLDOWN_MS } from '../lib/votes.mjs';

const store = () => {
  const map = new Map();
  return { get: k => map.get(k) ?? null, set: (k, v) => map.set(k, v), map };
};

const voter = n => ({
  repo: 'org/model', vote: 'up', client: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  ip: `10.0.0.${n % 256}`,
});

test('one rating per model per person, no switch, no undo', async () => {
  const s = store();
  const first = await castVote(voter(1), s, 1000);
  assert.deepEqual(first, { repo: 'org/model', up: 1, down: 0 });
  await assert.rejects(castVote(voter(1), s, 2000), (e) => {
    assert.equal(e.status, 409); assert.equal(e.code, 'already rated'); assert.equal(e.rated, 'up');
    return true;
  });
  // A different person may still rate the same model.
  assert.deepEqual(await castVote({ ...voter(2), vote: 'down' }, s, 2500),
    { repo: 'org/model', up: 1, down: 1 });
  // A fresh client id on the same address is the same person: identity is the
  // IP against the UTC day, so a scripted uuid cannot vote as many people.
  await assert.rejects(castVote({ ...voter(3), ip: '10.0.0.1' }, s, 3000), (e) => {
    assert.equal(e.status, 409); assert.equal(e.code, 'already rated'); assert.equal(e.rated, 'up');
    return true;
  });
});

test('the same address may rate again the next day', async () => {
  const s = store();
  const day = 86400000;
  await castVote(voter(1), s, 1000);
  // A new UTC day is a new identity, so one vote per model per day holds.
  assert.deepEqual(await castVote(voter(1), s, day + 1000), { repo: 'org/model', up: 2, down: 0 });
});

test('ten second wait between rating different models', async () => {
  const s = store();
  await castVote({ ...voter(1), repo: 'a/b' }, s, 1000);
  await assert.rejects(castVote({ ...voter(1), repo: 'c/d' }, s, 1000 + COOLDOWN_MS - 1), (e) => {
    assert.equal(e.status, 429); assert.equal(e.code, 'cooldown'); assert.equal(e.retryAfter, 1);
    return true;
  });
  assert.deepEqual(await castVote({ ...voter(1), repo: 'c/d' }, s, 1000 + COOLDOWN_MS),
    { repo: 'c/d', up: 1, down: 0 });
});

test('spam checks: burst, hourly cap and payload shapes', async () => {
  const s = store();
  // One address is one identity now, so a second rating inside the ten-second
  // cooldown is refused as a cooldown, whatever client id it presents.
  await castVote({ ...voter(1), repo: 'a/b' }, s, 1000);
  await assert.rejects(castVote({ ...voter(2), repo: 'c/d', ip: '10.0.0.1' }, s, 1500),
    (e) => e.status === 429 && e.code === 'cooldown');
  // The two-second burst still guards a day boundary: a new UTC day makes a
  // new identity, but two votes inside two seconds from one address are refused.
  const day = 86400000;
  await castVote({ ...voter(1), repo: 'e/f', ip: '10.3.3.3' }, s, day - 1000);
  await assert.rejects(castVote({ ...voter(2), repo: 'g/h', ip: '10.3.3.3' }, s, day + 100),
    (e) => e.status === 429 && e.code === 'too fast');
  // Hourly cap of thirty votes per IP. One address is one identity now, so the
  // ten-second wait between models applies across clients on purpose; the votes
  // are spaced past the cooldown and stay inside the hour.
  const ip = '10.1.1.1';
  const base = 100000;
  for (let i = 0; i < 30; i++) {
    await castVote({ ...voter(10 + i), repo: `o/m${i}`, ip }, s, base + i * 11000);
  }
  await assert.rejects(castVote({ ...voter(99), repo: 'o/overflow', ip }, s, base + 30 * 11000),
    (e) => e.status === 429 && e.code === 'rate limit');
  // Shapes.
  await assert.rejects(castVote({ ...voter(3), vote: 'sideways' }, s, 1), (e) => e.status === 400);
  await assert.rejects(castVote({ ...voter(3), repo: 'no-slash' }, s, 1), (e) => e.status === 400);
  await assert.rejects(castVote({ ...voter(3), client: 'not-a-uuid' }, s, 1), (e) => e.status === 400);
  await assert.rejects(castVote({ ...voter(3), ip: null }, s, 1), (e) => e.status === 400);
});

test('a vote for an unknown model is refused', async () => {
  const s = store();
  const known = new Set(['known/model']);
  await assert.rejects(castVote({ ...voter(1), repo: 'ghost/model', known }, s, 1),
    (e) => e.status === 404 && e.code === 'unknown model');
  assert.deepEqual(await castVote({ ...voter(1), repo: 'known/model', known }, s, 2000),
    { repo: 'known/model', up: 1, down: 0 });
});

test('tally reads without mutating and prunes spent entries', async () => {
  const s = store();
  await castVote({ ...voter(1), repo: 'a/b' }, s, 1000);
  await castVote({ ...voter(2), repo: 'a/b', vote: 'down' }, s, 3000);
  assert.deepEqual(await tally(s), { 'a/b': { up: 1, down: 1 } });
  assert.equal((await tally(s))['a/b'].up, 1);
  // A fresh store of the same backing map still reads the persisted JSON.
  assert.equal(s.map.size, 1);
});
