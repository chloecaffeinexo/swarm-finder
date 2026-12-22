// Suggestions are computed only from the already available catalogue, never
// from another upstream request. Limit both query and candidate work.
function distance(a, b, limit) {
  if (Math.abs(a.length-b.length)>limit) return limit+1;
  let previous=Array.from({length:b.length+1},(_,i)=>i);
  for (let i=1;i<=a.length;i++) {
    const current=[i];
    for (let j=1;j<=b.length;j++) current[j]=Math.min(current[j-1]+1,previous[j]+1,previous[j-1]+Number(a[i-1]!==b[j-1]));
    if (Math.min(...current)>limit) return limit+1;
    previous=current;
  }
  return previous[b.length];
}

export function suggestions(rows, query) {
  const q=String(query || '').trim().toLowerCase();
  if (q.length<3 || q.length>80 || /^[a-f0-9]{40,64}$/i.test(q)) return [];
  const limit=q.length<6?1:2;
  const names=new Map();
  for (const row of rows) {
    // Titles often carry the display name a person actually types ("Qwen 3
    // 32B"), so they suggest as well as the repository id.
    for (const name of [row.repo, row.title]) {
      if (typeof name!=='string' || name.length>200) continue;
      const key=name.toLowerCase();
      if (!names.has(key)) names.set(key,name);
    }
  }
  return [...names].map(([key,name])=>{
    const short=key.split('/').at(-1);
    const d=Math.min(distance(q,key,limit),distance(q,short,limit));
    return {name,d};
  }).filter(x=>x.d<=limit).sort((a,b)=>a.d-b.d || a.name.localeCompare(b.name)).slice(0,5).map(x=>x.name);
}
