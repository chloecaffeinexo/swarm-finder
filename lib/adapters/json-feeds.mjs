import { atomicRows } from '../tracker.mjs';
import {
  NF_URL, LA_URL, getJSON, parseSnapshot, openFaceRow, openFaceSnapshot,
  parseNostrface, parseLibreagi,
} from '../sources.mjs';
import { defineAdapter } from './contract.mjs';

const DEFAULT_DEADLINE = 18000;

export const atomicchatAdapter = defineAdapter({
  id: 'atomicchat',
  name: 'AtomicChat',
  kind: 'tracker-json',
  load: () => atomicRows(),
});

// OpenFace itself is tried first for freshness; the hourly trimmed mirror text
// is the fallback when supplied by the caller so an OpenFace issue costs one
// cycle of freshness rather than a failed feed.
export const openfaceAdapter = defineAdapter({
  id: 'openface',
  name: 'OpenFace',
  kind: 'snapshot-json',
  load: async ({ mirrorText } = {}) => {
    const entries = mirrorText ? parseSnapshot(mirrorText) : await openFaceSnapshot();
    return entries
      .filter(e => e.manifest?.repo_type === 'model' && e.manifest.repo_id)
      .map(openFaceRow);
  },
});

export const nostrfaceAdapter = defineAdapter({
  id: 'nostrface',
  name: 'NostrFace',
  kind: 'json',
  load: async ({ deadline = DEFAULT_DEADLINE } = {}) => {
    const doc = await getJSON(NF_URL, deadline).catch(() => null);
    return parseNostrface(doc?.archives?.length ? doc : await getJSON(NF_URL, deadline));
  },
});

export const libreagiAdapter = defineAdapter({
  id: 'libreagi',
  name: 'LibreAGI',
  kind: 'json',
  load: async ({ deadline = DEFAULT_DEADLINE } = {}) => parseLibreagi(await getJSON(LA_URL, deadline)),
});

export const JSON_FEED_ADAPTERS = Object.freeze([
  atomicchatAdapter,
  openfaceAdapter,
  nostrfaceAdapter,
  libreagiAdapter,
]);
