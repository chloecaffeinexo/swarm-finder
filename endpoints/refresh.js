import { handleSchedule, parseScheduleEnv, NotAScheduleInvocationError } from '@vercel/schedules';
import { refresh } from '../lib/import.mjs';
import { publish, snapshot } from '../lib/store.mjs';

export const POST = handleSchedule(async () => {
  const previous = await snapshot(true).catch(()=>null);
  const feeds = await refresh(previous?.feeds);
  const budget = await publish(feeds);
  console.log('Catalogue updated', budget, Object.entries(feeds).map(([site,f])=>
    [site,f.rows.length,f.failed?'incomplete':'ok']));
});

// Node launcher adapter for the private Build Output API function. The ten
// ce-* headers handleSchedule validates are all attacker-controlled strings
// and none is signed, so before this guard a forged CloudEvent could run the
// full refresh (measured 21 December 2026). parseScheduleEnv reads
// VERCEL_SCHEDULE_EXECUTION_ID from the environment: a value the platform sets
// and a request header cannot override, so only a real schedule invocation
// passes. The route is not wired today; the guard covers the moment it ever is.
export default async function handler(req,res) {
  try {
    parseScheduleEnv(process.env);
  } catch (error) {
    res.statusCode = error instanceof NotAScheduleInvocationError ? 403 : 500;
    return res.end(JSON.stringify({ error: 'Not a schedule invocation.' }));
  }
  const request=new Request('https://localhost/api/refresh',{method:req.method,headers:req.headers});
  const response=await POST(request);
  res.statusCode=response.status;
  res.end(await response.text());
}
