// Local watchlist alerts for generated mirror pages. Shared rules come from alerts.mjs.
(() => {
__SF_ALERT_RULES__
  const body = document.body;
  const panel = document.getElementById('sf-watch-alerts');
  if (body.dataset.recovery === 'true' || location.protocol === 'file:') return;

  const toggle = document.getElementById('sf-watch-alerts-toggle');
  const checkButton = document.getElementById('sf-watch-alerts-check');
  const status = document.getElementById('sf-watch-alerts-status');
  const list = document.getElementById('sf-watch-alerts-list');
  const supported = typeof Notification !== 'undefined';
  let busy = false, pending = false, requesting = false, disabledHere = false;
  let message = '';

  function get(key, fallback = null) {
    try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
  }
  function json(key, fallback) {
    try { return JSON.parse(get(key, 'null')) ?? fallback; } catch { return fallback; }
  }
  function watched() {
    const value = json('sf-watch', []);
    return Array.isArray(value) ? [...new Set(value.filter(x => typeof x === 'string'))] : [];
  }
  function enabled() { return !disabledHere && get('sf-alerts') === '1'; }
  function active() { return enabled() && supported && Notification.permission === 'granted'; }
  function readLog() {
    const value = json('sf-watch-alerts', {});
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }
  function sync() {
    if (!panel) return;
    const last = Number(get('sf-alerts-last-check'));
    const repos = watched();
    const state = describeAlertState({
      alertsOn: enabled(), permission: supported ? Notification.permission : 'denied',
      supported, lastChecked: last > 0 ? last : null, watchedCount: repos.length,
    });
    panel.hidden = false;
    toggle.textContent = state.active ? 'Turn off watchlist alerts' : 'Turn on watchlist alerts';
    toggle.disabled = requesting || (!supported && !state.active) || (supported && Notification.permission === 'denied' && !state.active);
    checkButton.hidden = !state.active;
    checkButton.disabled = busy;
    let recovery = state.recoveryText;
    if (supported && Notification.permission === 'denied') {
      recovery = 'Notifications are blocked for this site. Allow notifications for ' + location.hostname + ' in your browser settings, then turn alerts on here.';
    }
    const limit = repos.length > 25 ? ' Checks the first 25 watched models, in the order saved.' : '';
    status.textContent = [state.statusText + '.', state.lastCheckedText + '.', recovery, state.watchNote.trim(), state.active ? limit.trim() : '', message].filter(Boolean).join(' ');
    if (!state.active) list.replaceChildren();
  }

  async function getJson(url, optional404 = false) {
    const response = await fetch(url, {cache:'no-cache', signal:AbortSignal.timeout(9000)});
    if (optional404 && response.status === 404) return null;
    if (!response.ok) throw new Error('Saved catalogue data is unavailable');
    return response.json();
  }
  async function shardFor(repo, count) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(repo || '').trim().toLowerCase()));
    const bytes = new Uint8Array(digest);
    const index = ((bytes[0] << 8) | bytes[1]) % count;
    return index.toString(16).padStart(2, '0');
  }
  function modelUrl(repo) {
    return '/model/' + String(repo).split('/').map(s => encodeURIComponent(s.replace(/[^a-zA-Z0-9._-]/g, '_'))).join('/') + '/';
  }
  async function notify(title, text, tag, url) {
    const icon = document.querySelector('link[rel="icon"]')?.href;
    const options = {body:text, tag, data:{url}, ...(icon ? {icon} : {})};
    let reg = null;
    if ('serviceWorker' in navigator) {
      try {
        reg = await navigator.serviceWorker.getRegistration('/');
        if (!reg || !reg.active) {
          await navigator.serviceWorker.register('/sw.js');
          reg = await Promise.race([
            navigator.serviceWorker.ready,
            new Promise(resolve => setTimeout(() => resolve(null), 3000)),
          ]);
        }
      } catch { reg = null; }
    }
    if (!active()) return false;
    if (reg?.active) await reg.showNotification(title, options);
    else new Notification(title, options);
    return true;
  }

  async function performCheck() {
    if (!active()) { sync(); return; }
    const all = watched();
    const repos = all.slice(0, 25);
    if (!repos.length) { message = ''; sync(); return; }
    busy = true;
    message = '';
    sync();
    let failures = 0, missing = 0, completed = 0, notificationFailed = false;
    const visible = [];
    try {
      const current = await getJson('/data/status.json');
      if (!current || typeof current.editionId !== 'string') throw new Error('Invalid catalogue status');
      const config = current.watchAlerts;
      if (!config || !Number.isInteger(config.shardCount) || config.shardCount < 1 || config.shardCount > 256) {
        throw new Error('The current saved catalogue does not include watchlist alert data.');
      }
      const shards = new Map();
      const load = sid => {
        if (!shards.has(sid)) {
          const url = '/data/models/' + sid + '.json?edition=' + encodeURIComponent(current.editionId);
          shards.set(sid, getJson(url, true).then(data => {
            if (data && (data.editionId !== current.editionId || data.shard !== sid || !data.models)) {
              throw new Error('The catalogue changed during the alert check. Try again.');
            }
            return data;
          }));
        }
        return shards.get(sid);
      };
      for (const repo of repos) {
        if (!active()) break;
        if (!watched().includes(repo)) continue;
        let model = null;
        try {
          const data = await load(await shardFor(repo, config.shardCount));
          if (data) {
            if (Object.prototype.hasOwnProperty.call(data.models, repo)) model = data.models[repo];
            else model = Object.values(data.models).find(m => String(m.repo || '').toLowerCase() === repo.toLowerCase()) || null;
          }
        } catch {
          failures++;
          continue;
        }
        if (!active()) break;
        if (!watched().includes(repo)) continue;
        if (!model) { missing++; continue; }
        if (!model.watchAlert) { failures++; continue; }
        completed++;
        const now = Date.now();
        const today = new Date(now).toISOString().slice(0, 10);
        for (const alert of evaluateAlerts(model.watchAlert.history, model.watchAlert, now)) {
          const title = repo + (alert.type === 'falling' ? ' is fading' : ' has gone quiet');
          const text = alert.type === 'falling'
            ? `Seeders have fallen ${alert.days} days running: ${alert.from} down to ${alert.to}.`
            : 'No fresh seeder observation for over a day; the sources may have stopped reporting it.';
          const url = modelUrl(model.repo);
          visible.push({title, text, url});
          const log = readLog();
          const previous = Object.prototype.hasOwnProperty.call(log, repo) && log[repo] && typeof log[repo] === 'object' ? log[repo] : {};
          if (previous[alert.type] === today) continue;
          try {
            const sent = await notify(title, text, 'swarm-' + repo + '-' + alert.type, url);
            if (sent) {
              const latest = readLog();
              const entry = Object.prototype.hasOwnProperty.call(latest, repo) && latest[repo] && typeof latest[repo] === 'object' ? latest[repo] : {};
              Object.defineProperty(latest, repo, {
                value:{...entry, [alert.type]:today}, enumerable:true, writable:true, configurable:true,
              });
              localStorage.setItem('sf-watch-alerts', JSON.stringify(latest));
            }
          } catch {
            notificationFailed = true;
          }
        }
      }
      if (completed > 0 && active()) {
        try { localStorage.setItem('sf-alerts-last-check', String(Date.now())); }
        catch { message = 'Your browser could not save the alert check.'; }
      }
    } catch (error) {
      failures++;
    } finally {
      busy = false;
      const notes = [];
      if (failures) notes.push('Some saved data could not be checked. Try checking again or reload the page.');
      if (missing) notes.push(`${missing} watched ${missing === 1 ? 'model is' : 'models are'} not in the current saved catalogue.`);
      if (notificationFailed) notes.push('Some notifications could not be displayed or saved in this browser.');
      message = [message, ...notes].filter(Boolean).join(' ');
      if (list) {
        list.replaceChildren();
        if (active()) {
          for (const item of visible) {
            const li = document.createElement('li');
            const a = document.createElement('a');
            a.href = item.url;
            a.textContent = item.title;
            li.append(a, document.createTextNode('. ' + item.text));
            list.append(li);
          }
        }
      }
      sync();
    }
  }

  function check() {
    if (!active()) { sync(); return Promise.resolve(); }
    if (busy) { pending = true; return Promise.resolve(); }
    const run = () => performCheck();
    let promise;
    if (navigator.locks?.request) {
      // Reserve a running state before waiting for another tab.
      busy = true;
      promise = navigator.locks.request('sf-watch-alerts', async () => {
        busy = false;
        await run();
      }).catch(() => {
        busy = false;
        message = 'Could not complete the watchlist alert check. Try again.';
        sync();
      });
    } else promise = run();
    return promise.finally(() => {
      if (pending) {
        pending = false;
        if (active()) check(); else sync();
      }
    });
  }

  if (panel) {
    toggle.addEventListener('click', async () => {
      if (requesting) return;
      message = '';
      if (enabled() && active()) {
        try { localStorage.setItem('sf-alerts', '0'); disabledHere = false; }
        catch {
          disabledHere = true;
          message = 'Alerts are off on this page, but your browser could not save that setting.';
        }
        sync();
        return;
      }
      if (!supported) { sync(); return; }
      requesting = true;
      try {
        const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
        if (permission === 'granted') {
          localStorage.setItem('sf-alerts', '1');
          disabledHere = false;
        }
      } catch {
        message = 'Could not turn on alerts. Check your browser notification and storage settings.';
      } finally {
        requesting = false;
        sync();
      }
      if (active()) check();
    });
    checkButton.addEventListener('click', check);
    if (new URLSearchParams(location.search).get('watched') === '1') panel.open = true;
  }

  window.addEventListener('storage', event => {
    if (event.key === null || event.key === 'sf-alerts' || event.key === 'sf-watch') {
      if (event.key === null || event.key === 'sf-alerts') disabledHere = false;
      sync();
      if (active()) check();
    }
  });
  document.addEventListener('sf-watch-changed', () => { sync(); if (active()) check(); });
  sync();
  setTimeout(() => { if (active()) check(); }, 15000);
  setInterval(() => { if (active()) check(); else sync(); }, 3600000);
})();
