// Unified freshness and resilience classification for Swarm Finder.
// Replaces the conflicting 2-hour (/api/status) vs 26-hour (dump-status) logic
// with one consistent daily-edition policy:
//   - <= 26 hours since last successful edition: 'current'
//   - > 26 hours and <= 48 hours: 'overdue'
//   - > 48 hours: 'critical_stale' (prominent warning)
//   - No edition available: 'unavailable'
// Failed refresh attempts are surfaced immediately without altering the
// accepted edition's original timestamps.

export const OVERDUE_HOURS = 26;
export const WARNING_HOURS = 48;
export const OVERDUE_MS = OVERDUE_HOURS * 3600 * 1000;
export const WARNING_MS = WARNING_HOURS * 3600 * 1000;

export function classifyFreshness({
  lastSuccessfulEditionAt = null,
  lastCollectionAttemptAt = null,
  lastAttemptFailed = false,
  lastFailureReason = null,
  completeness = 'partial', // 'complete' | 'partial'
  editionId = null,
  degraded = false,
} = {}, now = Date.now()) {
  const hasEdition = Number.isFinite(lastSuccessfulEditionAt) && lastSuccessfulEditionAt > 0;
  const ageMs = hasEdition ? Math.max(0, now - lastSuccessfulEditionAt) : null;
  const ageHours = ageMs != null ? Number((ageMs / 3600000).toFixed(2)) : null;
  const ageMinutes = ageMs != null ? Math.round(ageMs / 60000) : null;

  let state = 'unavailable';
  let severity = 'error';
  let banner = null;

  if (hasEdition) {
    if (ageMs > WARNING_MS) {
      state = 'critical_stale';
      severity = 'warning_prominent';
      banner = `Catalogue data is over ${WARNING_HOURS} hours old (last verified edition: ${new Date(lastSuccessfulEditionAt).toISOString()}). Showing the last accepted saved edition.`;
    } else if (ageMs > OVERDUE_MS) {
      state = 'overdue';
      severity = 'warning';
      banner = `Daily catalogue refresh is overdue (over ${OVERDUE_HOURS} hours since last verified edition). Showing the last accepted saved edition.`;
    } else {
      state = 'current';
      severity = 'ok';
    }
  } else {
    banner = 'No verified catalogue edition is currently loaded.';
  }

  const failedRefreshVisible = Boolean(lastAttemptFailed);
  let failedNotice = null;
  if (failedRefreshVisible) {
    const atIso = Number.isFinite(lastCollectionAttemptAt)
      ? new Date(lastCollectionAttemptAt).toISOString()
      : 'unknown time';
    failedNotice = `Latest refresh attempt at ${atIso} failed${lastFailureReason ? `: ${lastFailureReason}` : ''}. Previous accepted edition remains active with its original timestamps.`;
  }

  const serving = !hasEdition
    ? 'no catalogue'
    : state === 'critical_stale'
      ? 'stale catalogue (over 48h)'
      : state === 'overdue'
        ? 'overdue catalogue (over 26h)'
        : degraded
          ? 'saved catalogue (degraded)'
          : completeness === 'partial'
            ? 'saved catalogue (partial legacy baseline)'
            : 'saved catalogue (verified daily edition)';

  return {
    state,
    severity,
    live: hasEdition && !degraded && state === 'current',
    serving,
    editionId,
    completeness,
    measurementCadence: 'daily',
    lastSuccessfulEditionAt: hasEdition ? new Date(lastSuccessfulEditionAt).toISOString() : null,
    lastSuccessfulEditionMs: hasEdition ? lastSuccessfulEditionAt : null,
    lastCollectionAttemptAt: Number.isFinite(lastCollectionAttemptAt) ? new Date(lastCollectionAttemptAt).toISOString() : null,
    lastAttemptFailed: failedRefreshVisible,
    lastFailureReason: lastFailureReason || null,
    failedRefreshVisible,
    failedNotice,
    ageHours,
    ageMinutes,
    overdueAfterHours: OVERDUE_HOURS,
    prominentWarningAfterHours: WARNING_HOURS,
    banner,
    honestRankingNote: 'Popular and At risk rankings reflect daily measured snapshots, not continuous live observations.',
  };
}
