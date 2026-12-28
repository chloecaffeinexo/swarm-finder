import { listing } from './catalog.mjs';
import { HOUR } from './reported.mjs';

export function catalogueView(rows, opts, now, fetchedAt) {
  const result = listing(rows, opts, now);
  const ageLimit = opts.view === 'popular' ? HOUR : opts.view === 'at-risk' ? 6*HOUR : 0;
  if (!ageLimit || result.total || !fetchedAt || now-fetchedAt < ageLimit) return result;
  // If the whole snapshot is old, show the last ranking at its observation time.
  // Retain the original counts but mark them as historical.
  const saved = listing(rows, opts, fetchedAt);
  if (!saved.total) return result;
  for (const item of saved.items) {
    item.stale = true;
    for (const pack of item.packs) pack.stale = true;
  }
  return { ...saved, savedRanking: true };
}

export function worthSavingView(worth, votes = {}) {
  const sections={historic:[],ranking:[],needs:[]};
  for (const row of worth.rows) {
    const bucket=sections[row.section];
    if (bucket) bucket.push({...row,votes:votes[row.repo] || null});
  }
  sections.historic.sort((a,b)=>a.order-b.order);
  sections.ranking.sort((a,b)=>(a.rank||99)-(b.rank||99));
  sections.needs.sort((a,b)=>(b.downloading||0)-(a.downloading||0));
  const totalPicks = sections.historic.length + sections.ranking.length + sections.needs.length;
  const worthState = worth.state || (!totalPicks ? 'unavailable' : (worth.retained || worth.failed ? 'retained' : 'live'));
  const observedAt = worth.observedAt ?? worth.fetchedAt ?? null;
  const retainedAt = worth.retainedAt ?? (worthState === 'retained' ? (worth.attemptedAt || null) : null);
  return {sections, meta:{
      state: worthState,
      fetchedAt:worth.fetchedAt || null, attemptedAt:worth.attemptedAt || null,
      observedAt, retainedAt,
      retained: worthState === 'retained',
      failed:worth.failed || false, indexVersion:worth.indexVersion || null,
      sections: worth.sectionsMeta || null,
    },
  };
}
