// These pages retain their navigation when scripting is disabled.
(() => {
  const menu = document.getElementById('staticMenu');
  const nav = document.getElementById('staticNav');
  const theme = document.getElementById('staticTheme');
  const header = nav.parentElement;
  const watchlist = header.querySelector('.static-watchlist');
  const mobile = matchMedia('(max-width:600px)');
  const tablet = matchMedia('(max-width:1100px)');
  const close = () => { menu.setAttribute('aria-expanded','false'); nav.hidden = mobile.matches; };
  const syncOrder = () => {
    const active = document.activeElement;
    const keepFocus = active && header.contains(active);
    if (mobile.matches) header.append(watchlist, menu, theme, nav);
    else if (tablet.matches) header.append(watchlist, theme, menu, nav);
    else header.append(nav, watchlist, theme, menu);
    if (keepFocus && document.activeElement !== active && active.isConnected && !active.hidden) {
      active.focus({ preventScroll: true });
    }
  };
  const choices = theme ? [...theme.querySelectorAll('[data-theme-choice]')] : [];
  const valid = v => (v === 'light' || v === 'high-visibility' ? v : 'dark');
  const syncTheme = () => {
    const active = valid(document.documentElement.dataset.theme);
    document.documentElement.dataset.theme = active;
    for (const btn of choices) {
      btn.setAttribute('aria-pressed', String(btn.dataset.themeChoice === active));
    }
  };
  const applyTheme = next => {
    const value = valid(next);
    document.documentElement.dataset.theme = value;
    try { localStorage.setItem('theme', value); } catch {}
    syncTheme();
  };
  menu.hidden = !mobile.matches; theme.hidden = false;
  close(); syncOrder(); syncTheme();
  mobile.addEventListener('change', () => { menu.hidden = !mobile.matches; close(); syncOrder(); });
  tablet.addEventListener('change', syncOrder);
  menu.addEventListener('click', () => {
    const open = menu.getAttribute('aria-expanded') !== 'true';
    menu.setAttribute('aria-expanded', String(open)); nav.hidden = !open;
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && mobile.matches && menu.getAttribute('aria-expanded') === 'true') { close(); menu.focus(); }
  });
  for (const btn of choices) {
    btn.addEventListener('click', () => applyTheme(btn.dataset.themeChoice));
  }
  theme.addEventListener('keydown', event => {
    const idx = choices.indexOf(document.activeElement);
    if (idx === -1) return;
    let target = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') target = (idx + 1) % choices.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') target = (idx - 1 + choices.length) % choices.length;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = choices.length - 1;
    if (target >= 0) {
      event.preventDefault();
      choices[target].focus();
    }
  });
})();
