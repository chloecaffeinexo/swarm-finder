// A vote or a view is a state change, so it must not be reachable from another
// site's form. A browser form can only send text/plain, urlencoded or
// multipart bodies, and a cross-origin fetch of JSON needs a CORS preflight
// these endpoints never grant; so requiring a JSON content type plus a
// same-site Origin and Sec-Fetch-Site closes the form route without breaking
// the app's own fetch calls (22 December 2026 audit, fix 3).
const ALLOWED = new Set(['https://swarm.qcai.uk', 'https://swarm-finder.vercel.app']);
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function sameOrigin(req) {
  const origin = req.headers?.origin;
  if (origin) {
    const o = String(origin);
    if (!ALLOWED.has(o) && !(process.env.VERCEL ? false : LOCAL.test(o))) return false;
  }
  const site = req.headers?.['sec-fetch-site'];
  if (site && !['same-origin', 'same-site', 'none'].includes(String(site))) return false;
  const type = String(req.headers?.['content-type'] || '');
  return /^application\/json\b/i.test(type);
}
