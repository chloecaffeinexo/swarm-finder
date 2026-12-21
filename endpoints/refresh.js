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
//
// No in-function guard can authenticate a schedule dispatch here, and the one
// tried on 21 December 2026 (parseScheduleEnv, checking VERCEL_SCHEDULE_*
// environment variables) rejected the real 15-minute refresh on every firing,
// because this platform delivers schedules as ce-* headers, not env vars: the
// catalogue stopped publishing the moment that guard deployed. The audit's
// forged-CloudEvent finding stands, and the control for it is the same as it
// was: this function is served privately and nothing routes /api/refresh. Do
// not route it, and do not re-add a guard without first proving, on a live
// firing, that whatever it checks is actually present in one.
export default async function handler(req,res) {
  const request=new Request('https://localhost/api/refresh',{method:req.method,headers:req.headers});
  const response=await POST(request);
  res.statusCode=response.status;
  res.end(await response.text());
}
