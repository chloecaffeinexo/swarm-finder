const esc = s => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const ISO = n => new Date(n).toISOString();
const BASE = 'https://swarm.qcai.uk';

// Persist this state across publication runs. An item that leaves and later
// returns receives a new ID; reordering never changes an existing entry.
export function updateFeedState(previous, items, now) {
  if (!Number.isFinite(now)) throw Error('Missing observation time');
  const last = previous?.entries || {};
  const entries = Object.create(null);
  for (const item of items.slice(0,50)) {
    const key=String(item.key || '');
    if (!key || Object.hasOwn(entries,key)) continue;
    const prior=Object.hasOwn(last,key) ? last[key] : null;
    entries[key]=prior || {entered:now};
  }
  return {entries};
}

export function atomFeed({view, title, items, state, updated, snapshotTime=updated}) {
  if (!['popular','at-risk','worth-saving'].includes(view) || !Number.isFinite(updated)) throw Error('Invalid feed');
  const seen=new Set();
  const entries=[];
  for (const item of items.slice(0,50)) {
    const key=String(item.key || '');
    if (!key || seen.has(key) || !Object.hasOwn(state.entries,key)) continue;
    seen.add(key);
    const entered=state.entries[key].entered;
    if (!Number.isFinite(entered)) throw Error('Invalid entry time');
    const id=`${BASE}/feeds/${view}#${encodeURIComponent(key)}-${entered}`;
    const url=`${BASE}/?q=${encodeURIComponent(item.repo || key)}`;
    const magnet=typeof item.magnet==='string' && item.magnet.startsWith('magnet:?') ? `<link rel="related" href="${esc(item.magnet)}"/>` : '';
    entries.push(`<entry><id>${esc(id)}</id><title>${esc(item.title || item.repo || key)}</title><link href="${esc(url)}"/>${magnet}<updated>${ISO(entered)}</updated><published>${ISO(entered)}</published><summary>${esc(item.summary || 'First observed in this list by Swarm Finder.')}</summary></entry>`);
  }
  return `<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom"><id>${BASE}/feeds/${view}</id><title>${esc(title)}</title><subtitle>Newest source fetch ${ISO(snapshotTime)}; individual sources may be older.</subtitle><updated>${ISO(updated)}</updated><author><name>Swarm Finder</name></author><link rel="self" href="${BASE}/feeds/${view}.atom"/><link rel="alternate" type="application/json" href="${BASE}/feeds/${view}.json"/><link href="${BASE}/${view}"/>${entries.join('')}</feed>\n`;
}

// The same entries as the Atom feed, as plain JSON for scripts and agents.
// Entry URLs point at the model page rather than a search, so a JSON consumer
// lands on the model itself.
export function jsonFeed({view, title, items, state, updated, snapshotTime=updated}) {
  if (!['popular','at-risk','worth-saving'].includes(view) || !Number.isFinite(updated)) throw Error('Invalid feed');
  const seen=new Set();
  const entries=[];
  for (const item of items.slice(0,50)) {
    const key=String(item.key || '');
    if (!key || seen.has(key) || !Object.hasOwn(state.entries,key)) continue;
    seen.add(key);
    const entered=state.entries[key].entered;
    if (!Number.isFinite(entered)) throw Error('Invalid entry time');
    const entry={repo:item.repo || key, url:`${BASE}/model/${encodeURIComponent(item.repo || key)}`,
      entered:ISO(entered)};
    if (typeof item.magnet==='string' && item.magnet.startsWith('magnet:?')) entry.magnet=item.magnet;
    entries.push(entry);
  }
  return {view, title, home:`${BASE}/${view}`, self:`${BASE}/feeds/${view}.json`,
    alternate:`${BASE}/feeds/${view}.atom`, updated:ISO(updated), snapshot:ISO(snapshotTime),
    entries};
}
