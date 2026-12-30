// Shared theme controls, mobile table labels and catalogue freshness.
(() => {
  const root = document.documentElement;
  const body = document.body;
  const main = document.getElementById('main-content');
  if (!main) return;
  const valid = value => value === 'light' || value === 'high-visibility' ? value : 'dark';
  const picker = document.getElementById('sf-theme-picker');
  if (picker) picker.innerHTML = "<button type=\"button\" class=\"sf-theme-opt\" data-theme-choice=\"dark\" aria-label=\"Dark theme\" aria-pressed=\"true\"><svg aria-hidden=\"true\" focusable=\"false\" viewBox=\"0 0 24 24\" width=\"18\" height=\"18\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z\"/></svg></button><button type=\"button\" class=\"sf-theme-opt\" data-theme-choice=\"light\" aria-label=\"Light theme\" aria-pressed=\"false\"><svg aria-hidden=\"true\" focusable=\"false\" viewBox=\"0 0 24 24\" width=\"18\" height=\"18\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"4\"/><path d=\"M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41\"/></svg></button><button type=\"button\" class=\"sf-theme-opt\" data-theme-choice=\"high-visibility\" aria-label=\"High visibility theme\" aria-pressed=\"false\"><svg aria-hidden=\"true\" focusable=\"false\" viewBox=\"0 0 24 24\" width=\"18\" height=\"18\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 3a9 9 0 0 1 0 18z\" fill=\"currentColor\" stroke=\"none\"/></svg></button>";
  const donationRow = document.querySelector('.sf-donation-row');
  if (donationRow && !document.getElementById('sf-copy-donation')) {
    donationRow.insertAdjacentHTML('beforeend', "<button type=\"button\" id=\"sf-copy-donation\" aria-label=\"Copy Monero address\" title=\"Copy Monero address\" hidden><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"9\" y=\"9\" width=\"13\" height=\"13\" rx=\"2\"/><path d=\"M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1\"/></svg></button>");
  }
  const choices = picker ? [...picker.querySelectorAll('[data-theme-choice]')] : [];

  function syncTheme(value) {
    const theme = valid(value);
    root.dataset.theme = theme;
    for (const button of choices) button.setAttribute('aria-pressed', String(button.dataset.themeChoice === theme));
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f4ecd8' : theme === 'high-visibility' ? '#000000' : '#0a0908');
  }
  if (picker) {
    picker.hidden = false;
    syncTheme(root.dataset.theme);
    for (const button of choices) {
      button.addEventListener('click', () => {
        const theme = valid(button.dataset.themeChoice);
        syncTheme(theme);
        try { localStorage.setItem('theme', theme); } catch {}
      });
    }
    picker.addEventListener('keydown', event => {
      const i = choices.indexOf(document.activeElement);
      if (i < 0) return;
      let next = -1;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (i + 1) % choices.length;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (i - 1 + choices.length) % choices.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = choices.length - 1;
      if (next >= 0) { event.preventDefault(); choices[next].focus(); }
    });
    window.addEventListener('storage', event => {
      if (event.key === 'theme' || event.key === null) syncTheme(event.newValue);
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted) {
        try { syncTheme(localStorage.getItem('theme')); } catch {}
      }
    });
  }

  const copy = document.getElementById('sf-copy-donation');
  if (copy) {
    copy.hidden = false;
    copy.addEventListener('click', async () => {
      const message = document.getElementById('sf-copy-donation-status');
      try {
        await navigator.clipboard.writeText(document.getElementById('sf-donation-address').textContent);
        message.textContent = 'Monero address copied.';
      } catch {
        message.textContent = 'Could not copy the address. Select and copy it manually.';
      }
    });
  }

  const measured = Date.parse(body.dataset.editionTime || '');
  function updateAge() {
    if (!Number.isFinite(measured)) return;
    const age = Date.now() - measured;
    let banner = main.querySelector('[data-sf-age]');
    if (age <= 26 * 3600000) return;
    const prominent = age > 48 * 3600000;
    const text = prominent
      ? 'Catalogue data is over 48 hours old. Showing the last accepted saved edition.'
      : 'Daily catalogue refresh is overdue. Showing the last accepted saved edition.';
    const cls = 'sf-banner ' + (prominent ? 'sf-banner-warning_prominent' : 'sf-banner-warning');
    if (!banner) {
      banner = document.createElement('div');
      banner.setAttribute('role', 'status');
      banner.setAttribute('data-sf-age', '');
      main.prepend(banner);
    }
    if (banner.dataset.sfState !== cls) {
      banner.className = cls;
      // Keep the original build-time message if it already describes this state.
      if (!banner.textContent || !banner.textContent.startsWith(prominent ? 'Catalogue data is over 48 hours old' : 'Daily catalogue refresh is overdue')) {
        banner.textContent = text;
      }
      banner.dataset.sfState = cls;
    }
  }
  updateAge();

  let checking = false;
  let lastCheck = 0;
  async function checkRefresh() {
    if (body.dataset.refreshStatus !== 'true' || body.dataset.recovery === 'true' || checking) return;
    checking = true;
    lastCheck = Date.now();
    try {
      const response = await fetch('/refresh-status.json', {cache:'no-store'});
      if (!response.ok) return;
      const data = await response.json();
      if (!data || typeof data.failed !== 'boolean') return;
      let banner = main.querySelector('[data-sf-failed]');
      if (!data.failed) {
        if (banner && banner.dataset.sfFailed === 'runtime') banner.remove();
        return;
      }
      if (banner && banner.dataset.sfFailed === 'built') return;
      if (!banner) {
        banner = document.createElement('div');
        banner.className = 'sf-banner sf-banner-error';
        banner.setAttribute('role', 'alert');
        banner.dataset.sfFailed = 'runtime';
        main.prepend(banner);
      }
      const time = typeof data.at === 'string' && Number.isFinite(Date.parse(data.at)) ? ' at ' + data.at : '';
      const text = `The latest refresh attempt${time} failed. The previous accepted catalogue remains available with its original dates.`;
      if (banner.textContent !== text) banner.textContent = text;
    } catch {
      // Saved pages remain readable offline; retain the last known notice.
    } finally {
      checking = false;
    }
  }
  checkRefresh();
  setInterval(() => {
    updateAge();
    if (!document.hidden) checkRefresh();
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      updateAge();
      if (Date.now() - lastCheck > 5000) checkRefresh();
    }
  });
  window.addEventListener('pageshow', () => { updateAge(); });
  window.addEventListener('online', checkRefresh);
})();
