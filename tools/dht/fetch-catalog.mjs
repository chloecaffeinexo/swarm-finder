// Wait for a shared catalogue budget to reset, without exceeding the workflow budget.
export async function fetchCatalogue(url, { userAgent, fetchImpl=fetch,
  sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)), maxWaitMs=3600000 } = {}) {
  let waited=0;
  for (let attempt=0; attempt<6; attempt++) {
    const response=await fetchImpl(url,{headers:userAgent ? {'user-agent':userAgent} : {},
      signal:AbortSignal.timeout(30000)});
    if (response.ok) return response.text();
    if (response.status!==429) throw Error(`catalogue fetch failed: ${response.status}`);
    const seconds=Number(response.headers.get('retry-after'));
    const delay=Number.isFinite(seconds) && seconds>0 ? Math.ceil(seconds*1000) : 60000;
    if (attempt===5 || waited+delay>maxWaitMs) throw Error('catalogue fetch failed: 429 (retry budget exhausted)');
    console.log(`Catalogue rate limited; retrying in ${Math.ceil(delay/1000)} seconds.`);
    await sleep(delay);
    waited+=delay;
  }
}
