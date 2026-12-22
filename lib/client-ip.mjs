// The address the rate limits key on. Vercel sets x-vercel-forwarded-for and
// x-real-ip itself and a client cannot forge them, so they win; x-forwarded-for
// is only trusted at its LAST entry, the hop the platform appended, never the
// first, which the client controls (measured 21 December 2026: rotating a
// forged header bought six votes where the cap was thirty an hour). On
// `vercel dev` none of these headers exist, so the socket fallback must stay.
export function clientIp(req) {
  const h = req.headers || {};
  const vercel = h['x-vercel-forwarded-for'];
  if (vercel) return String(vercel).split(',')[0].trim();
  const real = h['x-real-ip'];
  if (real) return String(real).trim();
  const chain = String(h['x-forwarded-for'] || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  return chain.length ? chain[chain.length - 1] : (req.socket?.remoteAddress || 'local');
}
