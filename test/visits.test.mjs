import test from 'node:test';
import assert from 'node:assert/strict';
import { recordVisit, visitStats } from '../lib/visits.mjs';

const store = () => {
  const map = new Map();
  return { get: k => map.get(k) ?? null, set: (k, v) => map.set(k, v), map };
};
const DAY = 86400000;
const person = (n, ua = 'Mozilla/5.0 (X11; Linux x86_64) TestAgent/1') => ({ ip: `10.4.0.${n}`, userAgent: ua });

test('visits count per day, visitors dedupe within the day', async () => {
  const s = store();
  const now = 1797000000000;
  await recordVisit(person(1), s, now);
  await recordVisit(person(1), s, now + 60000); // same person, same day
  await recordVisit(person(2), s, now + 120000);
  const stats = await visitStats(s, now + 130000, 1);
  const day = stats.days[0];
  assert.equal(day.visits, 3);
  assert.equal(day.visitors, 2);
  assert.equal(day.human, 3);
  // Only aggregates leave the endpoint: no digests, no addresses, no agents.
  assert.equal(Object.hasOwn(day, 'digests'), false);
  assert.match(stats.method, /no cookies/i);
});

test('a visitor seen on an earlier day counts as returning', async () => {
  const s = store();
  const now = 1797000000000;
  await recordVisit(person(1), s, now);
  await recordVisit(person(1), s, now + 2 * DAY);
  const stats = await visitStats(s, now + 2 * DAY + 1000, 3);
  const today = stats.days[stats.days.length - 1];
  assert.equal(today.visits, 1);
  assert.equal(today.visitors, 1);
  assert.equal(today.returning, 1);
  // The earlier day's own row still exists and shows its own numbers.
  assert.equal(stats.days[0].visitors, 1);
  assert.equal(stats.days[0].returning, 0);
});

test('the monthly salt makes month-over-month visitors unlinkable', async () => {
  const s = store();
  // A fixed date and the same calendar day next month: the same address and
  // browser must hash to a different digest, so the visitor counts as new.
  const now = Date.UTC(2026, 11, 23, 12); // 23 December 2026
  await recordVisit(person(1), s, now);
  const nextMonth = Date.UTC(2027, 0, 23, 12);
  await recordVisit(person(1), s, nextMonth);
  const stats = await visitStats(s, nextMonth + 1000, 1);
  assert.equal(stats.days[0].visitors, 1);
  assert.equal(stats.days[0].returning, 0);
});

test('LLM agents and other bots are counted in their own columns', async () => {
  const s = store();
  const now = 1797000000000;
  await recordVisit(person(1, 'Mozilla/5.0 GPTBot/1.2'), s, now);
  await recordVisit(person(2, 'Mozilla/5.0 ClaudeBot/1.0'), s, now + 1000);
  await recordVisit(person(3, 'some random crawlerbot/2'), s, now + 2000);
  await recordVisit(person(4), s, now + 3000);
  const day = (await visitStats(s, now + 4000, 1)).days[0];
  assert.equal(day.llm, 2);
  assert.equal(day.bot, 1);
  assert.equal(day.human, 1);
  assert.equal(day.visits, 4);
});

test('burst and daily caps: one visit per ten seconds, sixteen a day', async () => {
  const s = store();
  const now = 1797000000000;
  await recordVisit(person(1), s, now);
  // The burst cap is per address: a second ping from the same address within
  // ten seconds is refused no matter who the browser claims to be.
  await assert.rejects(recordVisit(person(1), s, now + 2000),
    (e) => e.status === 429 && e.code === 'too fast');
  // Past the daily cap the visit is simply not counted, never an error.
  for (let i = 0; i < 16; i++) {
    await recordVisit(person(3), s, now + (i + 1) * 20000);
  }
  const capped = await recordVisit(person(3), s, now + 17 * 20000);
  assert.equal(capped.counted, false);
  const day = (await visitStats(s, now + 18 * 20000, 1)).days[0];
  // 1 + 16 = 17: the capped 17th ping never reached the counters.
  assert.equal(day.visits, 17);
});

test('stats clamp the window to 30 days and the human column is the remainder', async () => {
  const s = store();
  const stats = await visitStats(s, 1797000000000, 500);
  assert.equal(stats.days.length, 30);
  for (const day of stats.days) {
    assert.equal(day.human, day.visits - day.llm - day.bot);
  }
});
