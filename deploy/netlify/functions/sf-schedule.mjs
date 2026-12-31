import { loadHandlers } from '../runtime.mjs';

export default async (request, context) => (await loadHandlers()).scheduled(request, context);
// Initial run and two retry opportunities each UTC day.
export const config = { schedule: '15 1,5,9 * * *' };
