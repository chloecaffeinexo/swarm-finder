import {USER_AGENT,getJSON,getText,mapLimit,parseScrape} from './sources.mjs';

const origin='https://huggingface.co/';
const tracker='tracker.opentrackr.org';
const postedHash='66f8046518b7b7963b242c99211962727538ffaf';
const repo='AtomicChat/NemoChonk-Nano-95B-A7B-Preview-Uncensored-GGUF';

// This publisher announcement and the current repository file are different swarms.
const posted={
  site:'atomicchat',repo,title:'AtomicChat NemoChonk Nano Uncensored IQ2_S',quant:'IQ2_S',
  infohash:postedHash,url:'https://x.com/atomic_chat_hq',origin:'Publisher post',
  magnet:'magnet:?xt=urn:btih:'+postedHash+
    '&dn=AtomicChat.NemoChonk-Nano-95B-A7B-Preview.Uncensored-IQ2_S.GGUF'+
    '&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce',listed:true
};

export async function atomicRows() {
  const models=await getJSON(origin+'api/models?author=AtomicChat&limit=500&expand=siblings',12000);
  const files=models.flatMap(m=>/^AtomicChat\/[\w.-]+$/.test(m.id) ?
    (m.siblings || []).filter(f=>/^[\w.-]+\.magnet$/.test(f.rfilename))
      .map(f=>({id:m.id,file:f.rfilename})) : []);
  if (!files.length) throw Error('No publisher magnets');
  const trees=new Map();
  const rows=await mapLimit(files.slice(0,60),4,async ({id,file})=>{
    if (!trees.has(id)) trees.set(id,getJSON(origin+'api/models/'+id+'/tree/main?recursive=true').catch(()=>null));
    const [tree,raw]=await Promise.all([trees.get(id),getText(origin+id+'/raw/main/'+file)]);
    const magnet=raw?.trim();
    const hash=/^magnet:\?xt=urn:btih:([a-f0-9]{40})(?:&|$)/i.exec(magnet)?.[1]?.toLowerCase();
    if (!hash || magnet.length>8192 || /[\r\n]/.test(magnet)) throw Error('Invalid publisher magnet');
    const title=file.slice(0,-7);
    const parts=tree?.filter(f=>f.type==='file' && f.path.startsWith(title+'/') && f.path.endsWith('.gguf')) || [];
    return {site:'atomicchat',repo:id,title,quant:title.split('-').pop(),magnet,infohash:hash,
      url:origin+id,origin:'Publisher repository',torrentUrl:origin+id+'/resolve/main/'+title+'.torrent',
      sizeBytes:parts.reduce((n,f)=>n+f.size,0) || null,listed:true};
  });
  return [posted,...rows.filter(r=>r.infohash!==postedHash)];
}

// Fixed destination. Query only public hashes already independently catalogued.
// The tracker returns no model titles. Missing hashes are unknown, never zero.
export function candidates(feeds) {
  const hashes=new Set();
  for (const feed of Object.values(feeds)) for (const row of feed.rows) {
    if (!row.magnet || row.gated || row.site==='libreagi' || row.site==='opentrackr') continue;
    if (/^[a-f0-9]{40}$/i.test(row.infohash)) hashes.add(row.infohash.toLowerCase());
  }
  return [...hashes].sort();
}

async function scrape(hashes) {
  const query=hashes.map(h=>'info_hash='+h.match(/../g).map(x=>'%'+x).join('')).join('&');
  const res=await fetch('http://'+tracker+':1337/scrape?'+query,{
    redirect:'error',signal:AbortSignal.timeout(4500),headers:{'User-Agent':USER_AGENT}
  });
  if (!res.ok) throw Error('Tracker unavailable');
  const files=parseScrape(new Uint8Array(await res.arrayBuffer()));
  if (!files) throw Error('Unreadable tracker response');
  return files;
}

function savedReport(row) {
  const {seeders,leechers,completed,observedAt,fetchedAt,...listing}=row;
  return {...listing,savedCounts:row.savedCounts || {seeders,leechers,observedAt,fetchedAt}};
}

export async function trackerFeed(feeds,old,read=scrape) {
  const attemptedAt=Date.now();
  const all=candidates(feeds);
  const cursor=(old?.cursor || 0)%Math.max(1,all.length);
  const queue=all.slice(cursor).concat(all.slice(0,cursor));
  const rows=new Map();
  const known=new Set(all);
  for (const r of old?.rows || []) {
    if (!known.has(r.infohash)) continue;
    if (attemptedAt-r.observedAt < 86400000) rows.set(r.infohash,r);
    else if (r.savedCounts || Number.isSafeInteger(r.seeders)) rows.set(r.infohash, savedReport(r));
  }
  let checked=0, failures=0, attempted=0, fetchedAt=old?.fetchedAt || null;
  for (let i=0;i<queue.length && i<4500 && Date.now()-attemptedAt<70000;i+=90) {
    if (i) await new Promise(resolve=>setTimeout(resolve,300));
    const batches=[0,30,60].map(offset=>queue.slice(i+offset,i+offset+30)).filter(b=>b.length);
    await Promise.all(batches.map(async batch=>{
      attempted+=batch.length;
      try {
        const answers=await read(batch);
        fetchedAt=Date.now();
        checked+=batch.length;
        for (const infohash of batch) {
          const hit=answers.get(infohash);
          if (!Number.isSafeInteger(hit?.seeders) || hit.seeders<0) {
            const previous=rows.get(infohash);
            if (previous) rows.set(infohash,savedReport(previous));
            continue;
          }
          rows.set(infohash,{site:'opentrackr',infohash,seeders:hit.seeders,
            leechers:hit.leechers,completed:hit.downloaded,observedAt:fetchedAt,fetchedAt,
            url:'https://opentrackr.org/',seedersSource:'opentrackr'});
        }
      } catch {
        failures++;
      }
    }));
    if (failures>=6) break;
  }
  return {attemptedAt,fetchedAt,checked,eligible:all.length,cursor:cursor+attempted,
    failed:failures>0,partial:checked<all.length,rows:[...rows.values()]};
}

export function atomicPublisherPost() { return { ...posted }; }
