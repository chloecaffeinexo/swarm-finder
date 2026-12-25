// A failed notice request must never interrupt the catalogue.
(async () => {
  const key = 'sf-dismissed-notice';
  let config;
  try {
    const response = await fetch('/notices.json', { cache: 'no-cache' });
    if (!response.ok) return;
    config = await response.json();
  } catch { return; }

  const active = config?.active;
  if (active === null) {
    try { sessionStorage.removeItem(key); } catch {}
    return;
  }
  const message = config?.messages?.[active];
  if (typeof active !== 'string' || !Array.isArray(message) || message.length !== 2 ||
      !message.every(part => typeof part === 'string' && part.trim())) return;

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
  close.addEventListener('click', () => {
    notice.remove();
    try { sessionStorage.setItem(key, id); } catch {}
  });
  notice.append(text, close);
  document.querySelector('.skip').after(notice);
})();
