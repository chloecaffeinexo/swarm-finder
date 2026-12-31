import { netlifyRuntime, createNetlifyHandlers } from '../../lib/hosting/netlify.mjs';

let handlersPromise;
export function loadHandlers() {
  handlersPromise ||= (async () => {
    const { getStore } = await import('@netlify/blobs');
    const runtime = netlifyRuntime({ getStore });
    return createNetlifyHandlers({ runtime: () => runtime });
  })();
  return handlersPromise;
}

export function previewFallback() {
  return new Response('Preview catalogue is unavailable.', {
    status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
