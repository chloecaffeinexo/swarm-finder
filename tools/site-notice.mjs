import {readFileSync} from 'node:fs';

const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

// Embed the selected public notice in the script so the banner occupies its
// space before the browser paints the header. Local and production use this.
export function noticeScript() {
  const dir = new URL('../public/', import.meta.url);
  const config = JSON.parse(readFileSync(new URL('notices.json', dir), 'utf8'));
  const source = readFileSync(new URL('site-notice.js', dir), 'utf8');
  const active = config?.active;
  if (config.expiresAt != null) {
    if (typeof config.expiresAt !== 'string' || !UTC.test(config.expiresAt) ||
        !Number.isFinite(Date.parse(config.expiresAt))) {
      throw new Error('notices.json expiresAt must be an ISO-8601 UTC timestamp ending in Z');
    }
  } else if (active === 'dump-fixed') {
    throw new Error('notices.json dump-fixed notice requires expiresAt');
  }
  return source.replace('/* notices.json */ null', () => JSON.stringify(config));
}
