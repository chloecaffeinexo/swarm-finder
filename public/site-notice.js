// Compile from the same public file on each deployment.
(() => {
  const key = 'sf-dismissed-notice';
  const config = /* notices.json */ null;
  const active = config?.active;
  if (active === null) {
    try { sessionStorage.removeItem(key); } catch {}
    return;
  }
  const message = config?.messages?.[active];
  if (typeof active !== 'string' || !Array.isArray(message) || message.length !== 2 ||
      !message.every(part => typeof part === 'string' && part.trim())) return;

  // An explicit UTC expiry hides the banner on load and removes it if the page
  // stays open past that time. A missing or invalid expiry hides dump-fixed,
  // so that notice cannot remain after its 48 hours.
  const expiresAt = config?.expiresAt;
  let expiresMs = null;
  if (expiresAt != null) {
    if (typeof expiresAt !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(expiresAt)) return;
    expiresMs = Date.parse(expiresAt);
    if (!Number.isFinite(expiresMs)) return;
  } else if (active === 'dump-fixed') return;
  if (expiresMs != null && Date.now() >= expiresMs) return;

  document.documentElement.dataset.notice = active;
  const id = JSON.stringify([active, ...message]);
  try { if (sessionStorage.getItem(key) === id) return; } catch {}

  const notice = document.createElement('div');
  notice.id = 'site-notice';
  const text = document.createElement('span');
  text.setAttribute('role', 'status');
  const title = document.createElement('strong');
  title.textContent = message[0];
  text.append(title, ' ' + message[1]);
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label', 'Dismiss site notice');
  // Removing the banner while its dismiss button has focus would drop keyboard
  // focus to the page body, so focus moves to the skip link instead.
  const removeNotice = () => {
    const hadFocus = Boolean(notice.contains?.(document.activeElement));
    notice.remove();
    if (hadFocus) document.querySelector('.skip')?.focus();
  };
  close.addEventListener('click', () => {
    removeNotice();
    try { sessionStorage.setItem(key, id); } catch {}
  });
  notice.append(text, close);
  document.querySelector('.skip').after(notice);

  if (expiresMs != null) {
    const hide = () => {
      removeNotice();
      if (document.documentElement.dataset.notice === active) {
        delete document.documentElement.dataset.notice;
      }
    };
    const schedule = () => {
      const delay = expiresMs - Date.now();
      if (delay <= 0) { hide(); return; }
      setTimeout(schedule, Math.min(delay, 2147483647));
    };
    schedule();
  }
})();
