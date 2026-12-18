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

// Node launcher adapter for the private Build Output API function.
export default async function handler(req,res) {
  const request=new Request('https://localhost/api/refresh',{method:req.method,headers:req.headers});
  const response=await POST(request);
  res.statusCode=response.status;
  res.end(await response.text());
}
