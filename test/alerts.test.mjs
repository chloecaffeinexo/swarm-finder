import test from 'node:test';
import assert from 'node:assert/strict';
import { fallingRun, staleChecked, evaluateAlerts, describeAlertState } from '../public/alerts.mjs';

const day = 86400000;
const date = (offset) => new Date(Date.now() - offset * day).toISOString().slice(0, 10);
// A seven-day window ending today, helper for building series.
const window7 = (values) => ({ days: [6, 5, 4, 3, 2, 1, 0].map(date), seeders: values });

test('fallingRun counts consecutive day-on-day falls ending at the latest observation', () => {
  // 9 -> 7 -> 3 across three consecutive days: two falling steps.
  const h = { days: [date(2), date(1), date(0)], seeders: [9, 7, 3] };
  assert.equal(fallingRun(h), 2);
  assert.equal(fallingRun({ days: [date(2), date(1), date(0)], seeders: [9, 9, 3] }), 1);
  assert.equal(fallingRun({ days: [date(2), date(1), date(0)], seeders: [3, 7, 9] }), 0);
  assert.equal(fallingRun({ days: [date(2), date(1), date(0)], seeders: [9, 7, 7] }), 0);
});

test('fallingRun ignores gaps, non-consecutive days and old data', () => {
  // A gap in observations breaks the run: 9 to 7 over a missing day, then only
  // one consecutive fall at the end, so the run is one, not two.
  assert.equal(fallingRun(window7([null, 10, 9, null, 7, 6, null])), 1);
  // The latest observation isolated by nulls: no consecutive fall at all.
  assert.equal(fallingRun(window7([10, null, 8, 6, null, null, 4])), 0);
  // The latest observation is four days old: never news.
  const old = { days: [date(6), date(5), date(4)], seeders: [9, 7, 3] };
  assert.equal(fallingRun(old), 0);
  assert.equal(fallingRun(null), 0);
  assert.equal(fallingRun({}), 0);
  assert.equal(fallingRun({ days: [date(0)], seeders: [5] }), 0);
});

test('fallingRun reads real /api/history output', () => {
  const h = { days: ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22'], seeders: [12, 12, 8, 4] };
  assert.equal(fallingRun(h, new Date('2026-12-22T12:00:00Z').getTime()), 2);
});

test('staleChecked fires only past a day, never for missing or zero timestamps', () => {
  const checked = Date.now();
  assert.equal(staleChecked({ checked: checked - 25 * 3600000 }), true);
  assert.equal(staleChecked({ checked: checked - 23 * 3600000 }), false);
  assert.equal(staleChecked({}), false);
  assert.equal(staleChecked({ checked: 0 }), false);
  assert.equal(staleChecked(null), false);
});

test('evaluateAlerts produces the two chosen triggers with their details', () => {
  const history = { days: [date(2), date(1), date(0)], seeders: [9, 7, 3] };
  const alerts = evaluateAlerts(history, { checked: Date.now() - 2 * 3600000 });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, 'falling');
  assert.equal(alerts[0].days, 3);
  assert.equal(alerts[0].from, 9);
  assert.equal(alerts[0].to, 3);
  // Both triggers together: a fading swarm nobody has reported on for a day.
  const both = evaluateAlerts(history, { checked: Date.now() - 25 * 3600000 });
  assert.deepEqual(both.map(a => a.type), ['falling', 'stale']);
  // Healthy: no alert.
  assert.deepEqual(evaluateAlerts(
    { days: [date(1), date(0)], seeders: [4, 5] }, { checked: Date.now() }), []);
});

test('describeAlertState explains denied permission recovery, opt-out and triggers', () => {
  const denied = describeAlertState({ alertsOn: false, permission: 'denied', supported: true, lastChecked: null, watchedCount: 2 });
  assert.equal(denied.active, false);
  assert.equal(denied.permissionLabel, 'Blocked in browser');
  assert.match(denied.recoveryText, /browser site settings/);
  assert.match(denied.triggersText, /2\+ consecutive days/);
  assert.match(denied.triggersText, /24 hours/);

  const active = describeAlertState({ alertsOn: true, permission: 'granted', supported: true, lastChecked: Date.parse('2026-12-26T06:00:00Z'), watchedCount: 3 });
  assert.equal(active.active, true);
  assert.equal(active.statusText, 'Alerts on');
  assert.equal(active.recoveryText, '');
  assert.match(active.lastCheckedText, /2026-12-26 06:00 UTC/);

  const optedOut = describeAlertState({ alertsOn: false, permission: 'granted', supported: true, lastChecked: Date.parse('2026-12-26T06:00:00Z'), watchedCount: 3 });
  assert.equal(optedOut.active, false);
  assert.equal(optedOut.statusText, 'Alerts off');
});
