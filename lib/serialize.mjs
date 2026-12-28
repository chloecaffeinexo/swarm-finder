// Serialises read-modify-write cycles on one cache item inside a single
// instance: concurrent calls queue behind each other, so their reads, mutations
// and writes never interleave and no accepted change is silently dropped by a
// same-instance race.
//
// What this guarantees: no interleaving within one instance. What it does NOT
// guarantee: atomicity across instances or processes — the Vercel Runtime
// Cache offers no compare-and-swap, so a collision between two instances must
// be converged by the caller re-reading and re-applying its own change, which
// is why every caller does a merge pass after its write. A failed write must
// not poison the queue for the next caller, so each link swallows its own
// rejection while the caller still sees the error.
const queues = new Map();

export function serialise(key, fn) {
  const prev = queues.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  queues.set(key, run.catch(() => {}));
  return run;
}
