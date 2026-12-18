import { handleSchedule } from '@vercel/schedules';
import { refresh } from '../lib/import.mjs';
import { publish, snapshot } from '../lib/store.mjs';

export const POST = handleSchedule(async () => {
  const previous = await snapshot(true).catch(()=>null);
  const feeds = await refresh(previous?.feeds);
  const budget = await publish(feeds);
  console.log('Catalogue updated', budget, Object.entries(feeds).map(([site,f])=>
    [site,f.rows.length,f.failed?'incomplete':'ok']));
});
