import { loadHandlers } from '../runtime.mjs';

export default async (request, context) => (await loadHandlers()).background(request, context);
