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
