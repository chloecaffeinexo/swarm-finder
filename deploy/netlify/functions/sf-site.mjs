import { loadHandlers } from '../runtime.mjs';

export default async (request, context) => (await loadHandlers()).site(request, context);
export const config = { path: '/*' };
