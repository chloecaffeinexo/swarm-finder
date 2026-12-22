import { getCache } from '@vercel/functions';
import { readHistory, trend } from '../lib/history.mjs';
import { allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';
import { clientIp } from '../lib/client-ip.mjs';

// One model's seeder history: the best known seeder count per UTC day, kept
// for thirty days. Read-only; the refresh cycle does the writing.
export default async function handler(req,res) {
  res.setHeader('Content-Type','application/json; charset=utf-8');
  const fail=(code,error)=>{res.statusCode=code;res.end(JSON.stringify({error}));};
  if (!['GET','HEAD'].includes(req.method)) {
    res.setHeader('Allow','GET, HEAD');
    return fail(405,'Only GET and HEAD are supported.');
  }
  const repo=new URL(req.url,'http://localhost').searchParams.get('repo')?.trim() || '';
  if (!repo) return fail(400,'repo is required.');
  if (repo.length>200) return fail(400,'Use 200 characters or fewer.');
  const gate=await allowRead(process.env.VERCEL ? getCache() : null,clientIp(req));
  res.setHeader('X-RateLimit-Limit',String(READ_LIMITS.hourly));
  if (!gate.ok) {
    res.setHeader('Retry-After',String(gate.retryAfter));
    res.setHeader('X-RateLimit-Remaining','0');
    return fail(429,'Rate limit reached. Try again in '+gate.retryAfter+' seconds.');
  }
  res.setHeader('X-RateLimit-Remaining',String(gate.remaining));
  try {
    const stored=await readHistory(process.env.VERCEL ? getCache() : null);
    const history=stored && (stored.state ?? stored);
    const result=history && trend(history,repo);
    if (!result || !result.seeders.some(v=>v!=null)) return fail(404,'No history for that model yet.');
    res.setHeader('Cache-Control','public, max-age=0, s-maxage=900');
    res.end(JSON.stringify({repo,window:7,...result}));
  } catch {return fail(503,'History temporarily unavailable. Try again shortly.');}
}
