// A magnet is parsed for its infohashes, trackers and webseeds so a swarm's listings can be
// merged into one neutral magnet: same infohash, every tracker and webseed every site
// publishes, no site's branding. Values stay percent-encoded as each site published them.
function magnetParams(magnet) {
  const out = { btih: null, btmh: [], tr: [], ws: [] };
  const s = String(magnet || '');
  const query = s.slice(s.indexOf('?') + 1);
  if (query === s && !s) return out;
  for (const kv of query.split('&')) {
    const eq = kv.indexOf('=');
    if (eq < 0) continue;
    const k = kv.slice(0, eq);
    const v = kv.slice(eq + 1);
    if (k === 'xt' && v.startsWith('urn:btih:')) out.btih = v.slice('urn:btih:'.length);
    else if (k === 'xt' && v.startsWith('urn:btmh:')) out.btmh.push(v.slice('urn:btmh:'.length));
    else if (k === 'tr') out.tr.push(v);
    else if (k === 'ws') out.ws.push(v);
  }
  return out;
}

export function composeMagnet(rows, repo) {
  const withMagnet = rows.filter((r) => {
    if (!r.magnet || !/^magnet:\?/i.test(r.magnet)) return false;
    const {btih, btmh} = magnetParams(r.magnet);
    return r.infohash ? btih?.toLowerCase() === String(r.infohash).toLowerCase()
      : !btih && r.infohashV2 && btmh.includes('1220' + r.infohashV2);
  });
  if (!withMagnet.length) return null;
  const parts = withMagnet.map((r) => magnetParams(r.magnet));
  const btih = (parts.find((p) => p.btih) || {}).btih || null;
  const btmh = parts.flatMap((p) => p.btmh)[0] || null;
  const tr = [...new Set(parts.flatMap((p) => p.tr))];
  const ws = [...new Set(parts.flatMap((p) => p.ws))];
  if (!btih && !btmh) return null;
  const segs = btih ? [`xt=urn:btih:${btih}`] : [];
  if (btmh) segs.push(`xt=urn:btmh:${btmh}`);
  segs.push(`dn=${encodeURIComponent(repo)}`);
  for (const t of tr) segs.push(`tr=${t}`);
  for (const w of ws) segs.push(`ws=${w}`);
  // Every listed pack also announces to this site's own dedicated tracker. It is
  // appended after the source trackers, never replacing them, and a magnet's infohash
  // does not change with tracker parameters, so this stays inside the same swarm.
  // The tracker only accepts packs the catalogue lists; see README, Public API.
  for (const t of OWN_TRACKERS) {
    const enc = encodeURIComponent(t);
    if (!tr.includes(enc)) segs.push(`tr=${enc}`);
  }
  return `magnet:?${segs.join('&')}`;
}

// Announce endpoint of the Swarm Finder tracker on BETA-1. UDP only: the plain-HTTP
// announce was dropped (22 December 2026 audit, fix 8) because it advertised a
// cleartext port in every magnet. If an HTTP announce is ever wanted again it
// goes behind TLS on 443 via a reverse proxy, not this list.
export const OWN_TRACKERS = [
  'udp://swarmfinder.qcai.uk:6969/announce',
];
