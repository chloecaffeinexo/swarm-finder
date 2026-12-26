import { getCache } from '@vercel/functions';
import { readHistory, windowSeries, atRiskStreak } from '../lib/history.mjs';
import { allowRead, READ_LIMITS } from '../lib/ratelimit.mjs';
import { clientIp } from '../lib/client-ip.mjs';
import { sendCached } from '../lib/hot-cache.mjs';

// One model's seeder history: the best known seeder count per UTC day, kept
// for thirty days. Read-only; the refresh cycle does the writing.
//
// ?days=N widens the window from the default seven up to the thirty the store
// holds, so the model page and other tools can chart a month. ?window= is the
// older name for the same thing and still works. `streak` counts the
// consecutive days the model has sat in the at-risk band (two seeders or
// fewer), which is what tells a long decline from a fresh drop; the seven-day
// fields are unchanged so every existing reader keeps working.
const MAX_DAYS = 30;

export default async function handler(req,res) {
  res.setHeader('Content-Type','application/json; charset=utf-8');
  const fail=(code,error)=>{res.statusCode=code;res.end(JSON.stringify({error}));};
  if (!['GET','HEAD'].includes(req.method)) {
    res.setHeader('Allow','GET, HEAD');
    return fail(405,'Only GET and HEAD are supported.');
  }
  const params=new URL(req.url,'http://localhost').searchParams;
  const repo=params.get('repo')?.trim() || '';
  if (!repo) return fail(400,'repo is required.');
  if (repo.length>200) return fail(400,'Use 200 characters or fewer.');
  const asked=Number(params.get('days') ?? params.get('window') ?? 7);
  // A bad day count falls back to the default rather than failing: the window
  // is a display choice, not the query.
  const days=Number.isFinite(asked) && asked>=1 ? Math.min(Math.floor(asked),MAX_DAYS) : 7;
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
    const result=history && windowSeries(history,repo,Date.now(),days);
    if (!result || !result.seeders.some(v=>v!=null)) return fail(404,'No history for that model yet.');
    return sendCached(req, res, {
      body: JSON.stringify({repo,window:days,days:result.days,seeders:result.seeders,
        observed:result.observed,direction:result.direction,delta:result.delta,
        streak:atRiskStreak(history,repo)}),
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=0, s-maxage=900, stale-while-revalidate=300',
    });
  } catch {return fail(503,'History temporarily unavailable. Try again shortly.');}
}
