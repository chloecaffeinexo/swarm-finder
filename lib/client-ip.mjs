// The address the rate limits key on. Vercel sets x-vercel-forwarded-for and
// x-real-ip itself and a client cannot forge them, so they win; x-forwarded-for
// is only trusted at its LAST entry, the hop the platform appended, never the
// first, which the client controls (measured 21 December 2026: rotating a
// forged header bought six votes where the cap was thirty an hour). On
// `vercel dev` none of these headers exist, so the socket fallback must stay.
// Every candidate is capped at 80 characters: an over-length header falls
// through to the next candidate rather than arriving as a value the limiter
// would have to skip (22 December 2026 audit, fix 2). Vercel overwrites these
// headers today, so this is hardening, not a live hole.
export function clientIp(req) {
  const h = req.headers || {};
  const pick = value => {
    const s = String(value ?? '').trim();
    return s && s.length <= 80 ? s : null;
  };
  const vercel = pick(h['x-vercel-forwarded-for']?.split(',')[0]);
  if (vercel) return vercel;
  const real = pick(h['x-real-ip']);
  if (real) return real;
  const chain = String(h['x-forwarded-for'] || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  const last = chain.length ? pick(chain[chain.length - 1]) : null;
  if (last) return last;
  return pick(req.socket?.remoteAddress) || 'local';
}
