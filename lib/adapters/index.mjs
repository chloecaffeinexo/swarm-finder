import {
  atomicchatAdapter, openfaceAdapter, nostrfaceAdapter, libreagiAdapter,
} from './json-feeds.mjs';
import {
  aiseedbankAdapter, drforbinAdapter, modelregistryAdapter, mistralAdapter,
} from './html-feeds.mjs';

export {
  NORMALIZED_ROW_FIELDS,
  normalizeAdapterRow,
  validateAdapterRow,
  defineAdapter,
} from './contract.mjs';
export {
  atomicchatAdapter,
  openfaceAdapter,
  nostrfaceAdapter,
  libreagiAdapter,
  JSON_FEED_ADAPTERS,
} from './json-feeds.mjs';
export {
  aiseedbankAdapter,
  drforbinAdapter,
  modelregistryAdapter,
  mistralAdapter,
  loadModelRegistry,
  HTML_FEED_ADAPTERS,
} from './html-feeds.mjs';
export { planQuantWork, loadPirateFace } from './pirateface.mjs';

// Ordered registry of catalogue source adapters run during each scheduled refresh.
export const SOURCE_ADAPTERS = Object.freeze([
  atomicchatAdapter,
  openfaceAdapter,
  nostrfaceAdapter,
  aiseedbankAdapter,
  drforbinAdapter,
  modelregistryAdapter,
  libreagiAdapter,
  mistralAdapter,
]);

const BY_ID = new Map(SOURCE_ADAPTERS.map(adapter => [adapter.id, adapter]));

export function listAdapters() {
  return SOURCE_ADAPTERS.map(({ id, name, kind, staticTimestamps }) => ({
    id,
    name,
    kind,
    staticTimestamps,
  }));
}

export function getAdapter(id) {
  return BY_ID.get(String(id || '').toLowerCase()) || null;
}

export function buildFeedLoaders(old = {}, options = {}) {
  const { mirrorText, deadline = 18000 } = options;
  const loaders = {};
  for (const adapter of SOURCE_ADAPTERS) {
    loaders[adapter.id] = () => adapter.load({
      previous: old[adapter.id],
      mirrorText,
      deadline,
    });
  }
  return loaders;
}
