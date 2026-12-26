// Watched-model alert triggers, shared by the page (listing.js) and the test
// suite. Pure: no DOM, no fetch. The two triggers chosen on 22 December 2026:
// a seeder trend falling across two or more consecutive days, and no fresh
// seeder observation for over a day.
const DAY = 86400000;

// The longest run of strictly falling observations across consecutive observed
// days, ending at the latest observation. Every step must be a fall between
// adjacent UTC days, and the latest observation must itself be within two
// days, so an old decline never fires as news.
export function fallingRun(history, now = Date.now()) {
  const days = history?.days || [];
  const values = history?.seeders || [];
  const observed = [];
  for (let i = 0; i < days.length; i++) {
    if (values[i] == null) continue;
    const at = new Date(days[i]).getTime();
    if (Number.isFinite(at)) observed.push([at, values[i]]);
  }
  if (observed.length < 3) return 0;
  if (now - observed[observed.length - 1][0] > 2 * DAY) return 0;
  let run = 0;
  for (let i = observed.length - 1; i > 0; i--) {
    const [day1, value1] = observed[i];
    const [day0, value0] = observed[i - 1];
    if (day1 - day0 !== DAY || value1 >= value0) break;
    run++;
  }
  return run;
}

// True when the freshest seeder observation is older than a day.
export function staleChecked(item, now = Date.now()) {
  const checked = item?.checked;
  return Number.isFinite(checked) && checked > 0 && now - checked > DAY;
}

export function evaluateAlerts(history, item, now = Date.now()) {
  const alerts = [];
  const run = fallingRun(history, now);
  if (run >= 2) {
    const values = (history?.seeders || []).filter(v => v != null);
    alerts.push({ type: 'falling', days: run + 1,
      from: values[values.length - 1 - run], to: values[values.length - 1] });
  }
  if (staleChecked(item, now)) alerts.push({ type: 'stale', checked: item.checked });
  return alerts;
}

export function describeAlertState({
  alertsOn = false,
  permission = 'default',
  supported = true,
  lastChecked = null,
  watchedCount = 0,
} = {}) {
  const active = Boolean(alertsOn && supported && permission === 'granted');
  let permissionLabel = 'Not requested yet';
  let statusText = 'Alerts off';
  let recoveryText = '';
  if (!supported) {
    permissionLabel = 'Not supported';
    statusText = 'Notifications unavailable';
    recoveryText = 'This browser does not support desktop notifications. Local alerts stay off.';
  } else if (permission === 'denied') {
    permissionLabel = 'Blocked in browser';
    statusText = 'Notifications blocked';
    recoveryText = 'Notifications are blocked for this site. Open your browser site settings for swarm.qcai.uk, allow notifications, then turn alerts back on here.';
  } else if (permission === 'granted') {
    permissionLabel = 'Allowed';
    statusText = active ? 'Alerts on' : 'Alerts off';
  }
  const triggersText = 'Triggers: seeders falling 2+ consecutive days, or no fresh observation for over 24 hours. Local to this browser only.';
  const lastCheckedText = Number.isFinite(lastChecked) && lastChecked > 0
    ? 'Last checked: ' + new Date(lastChecked).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
    : 'Last checked: not yet';
  const watchNote = active && !watchedCount ? ' Watch at least one model to run checks.' : '';
  return { active, permissionLabel, statusText, recoveryText, triggersText, lastCheckedText, watchNote };
}
