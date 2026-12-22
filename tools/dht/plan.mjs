// Which hashes a DHT estimator run walks, and in what order. Kept separate from
// estimate.mjs so the ordering rules can be tested without importing
// bittorrent-dht or opening a socket.
//
// Rules, in order:
//   1. A hash is at risk when the best seeder count anywhere in the catalogue
//      export sits at or below the band. Those are walked first: a pack with
//      nothing seeding it is the one a fresh estimate can change the fate of,
//      and a run that hits its budget should never have spent itself on
//      well-seeded packs while the dying ones waited.
//   2. At-risk hashes go stale faster (six hours against twenty), so they are
//      re-walked several times a day while everything else stays daily.
//   3. Within a class, the least recently measured goes first, so a run that
//      stops early has advanced the whole list rather than re-measuring the
//      same head of it.
//   4. `only: 'at-risk'` restricts the run to that set, which is what the
//      short second daily run does.
export function planWalk({ hashes = [], seeders = new Map(), results = {}, now = Date.now(),
  freshHours = 20, riskyFreshHours = 6, only = 'all', limit = 0, riskyMax = 2 } = {}) {
  const fresh = (hash, hours) => {
    const prior = results[hash];
    return Boolean(prior && Number.isFinite(prior.at) && now - prior.at < hours * 3600000);
  };
  // A hash with no seeder report at all counts as at risk: nothing known about
  // it is closer to "perhaps dead" than to "busy", and guessing the other way
  // would leave the least understood packs sampled least often.
  const isRisky = (hash) => (seeders.get(hash) ?? 0) <= riskyMax;
  const todo = [];
  let carried = 0;
  for (const hash of hashes) {
    const risky = isRisky(hash);
    if (only === 'at-risk' && !risky) continue;
    if (fresh(hash, risky ? riskyFreshHours : freshHours)) { carried++; continue; }
    todo.push({ hash, risky, at: results[hash]?.at ?? 0 });
  }
  todo.sort((a, b) => Number(b.risky) - Number(a.risky) || a.at - b.at || a.hash.localeCompare(b.hash));
  const ordered = todo.map(t => t.hash);
  return {
    todo: limit > 0 ? ordered.slice(0, limit) : ordered,
    carried,
    risky: todo.filter(t => t.risky).length,
    total: todo.length,
  };
}
