// Provider-independent storage contracts for Swarm Finder.
// Core modules depend only on these interfaces; concrete implementations
// exist for local Linux filesystems + SQLite (node:sqlite) and can be
// implemented for Cloudflare R2/D1, Netlify Blobs, or PostgreSQL by Codex.

/**
 * @typedef {Object} EditionPointer
 * @property {string} currentEditionId
 * @property {string|null} previousEditionId
 * @property {string} publishedAt
 * @property {string} completeness - 'complete' | 'partial'
 * @property {string[]} history
 * @property {Object|null} lastAttempt
 */

export function assertEditionStore(store) {
  const required = ['getPointer', 'getEditionDir', 'stageEdition', 'publishEdition', 'rollbackEdition', 'recordFailedAttempt', 'listEditions', 'exportBackup', 'restoreBackup'];
  for (const fn of required) {
    if (!store || typeof store[fn] !== 'function') {
      throw new TypeError(`EditionStore implementation missing required method: ${fn}`);
    }
  }
  return store;
}

export function assertMutableStore(store) {
  const required = ['recordView', 'counts24', 'viewingRanks', 'recordVisit', 'visitStats', 'appendHistory', 'readHistory', 'allowRateLimit', 'backupToFile', 'restoreFromFile', 'close'];
  for (const fn of required) {
    if (!store || typeof store[fn] !== 'function') {
      throw new TypeError(`MutableStateStore implementation missing required method: ${fn}`);
    }
  }
  return store;
}
