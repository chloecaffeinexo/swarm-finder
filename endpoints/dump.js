// Daily catalogue dump: proxy the seedbox distribution point so the HTTPS site
// can serve the magnet without a mixed-content block. The seedbox file is
// written by its daily build; see HANDOFF-swarmfinder-daily-torrent-20261219.md.
const SOURCE = 'http://82.39.86.100:8137/latest-magnet.txt';
const FALLBACK = 'Daily dump is unavailable right now. The magnet also lives at ' + SOURCE;

export default async function handler(req,res) {
  res.setHeader('Content-Type','text/plain; charset=utf-8');
  if (!['GET','HEAD'].includes(req.method)) {
    res.setHeader('Allow','GET, HEAD');
    res.statusCode=405;
    return res.end('Only GET and HEAD are supported.');
  }
  // The magnet changes once a day; a short shared cache keeps the footer snappy.
  res.setHeader('Cache-Control','public, max-age=0, s-maxage=900, stale-while-revalidate=600');
  try {
    const upstream = await fetch(SOURCE,{signal:AbortSignal.timeout(8000)});
    if (!upstream.ok) throw Error('Bad upstream status');
    const text = await upstream.text();
    // The file labels the line "magnet: <uri>", so match the URI itself, not the line start.
    if (!/magnet:\?xt=urn:btih:[0-9a-f]{40}/.test(text)) throw Error('Unreadable magnet file');
    return res.end(text);
  } catch {
    res.setHeader('Cache-Control','no-store');
    res.statusCode=502;
    return res.end(FALLBACK);
  }
}
