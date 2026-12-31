// Local filesystem entry point for the shared saved-data query API.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPortableQueryApi, RETIRED_VOTE_RESPONSE } from './query-api-core.mjs';

export { RETIRED_VOTE_RESPONSE };

// Keep native path joining for existing local callers.
export function createQueryApi(options = {}) {
  const store = options.editionStore;
  if (!store || store.files) return createPortableQueryApi(options);
  return createPortableQueryApi({
    ...options,
    localFiles: {
      exists: path => existsSync(join(path)),
      read: path => readFileSync(join(path), 'utf8'),
    },
  });
}
