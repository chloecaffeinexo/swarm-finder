// Worth saving: a mirror of Pirate Face's "Worth rescuing" picks, in this site's
// own layout. The model choices are theirs; nothing here restyles or reorganises
// their page, it only re-presents the same three lists with live magnets:
//   historic  - the shortlist they hard-code in their page bundle. It is read from
//               the bundle on every refresh, so when they change the picks, ours
//               follows on the next cycle.
//   ranking   - the Artificial Analysis open-weight Intelligence Index table their
//               page reads, parsed the same way they parse it.
//   needs     - their unseeded-in-demand list: models people are downloading with
//               no seeders.
import { getText, getJSON } from './sources.mjs';

const PF = 'https://pirateface.co';
const AA_URL = 'https://artificialanalysis.ai/models/open-source';
const LIMIT = 10;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,160}$/;
const HF_URL = /^https:\/\/huggingface\.co\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/?$/;

// Their page bundle holds the shortlist as the first quoted array before any
// async code, and a second array inside new Set([...]) of picks it excludes.
// The arrays are found by walking the string counting brackets and string
// boundaries, never by a regex: the old pattern backtracked exponentially, so a
// changed or truncated bundle could hang the refresher with no error (99 bytes
// of crafted input measured at 1.86 s, 211 bytes never finished; 21 December
// 2026). Same discipline as the balanced-bracket scanner in parseRanking below.
function quotedArrays(head) {
  const out = [];
  let at = head.indexOf('=[');
  while (at >= 0) {
    const start = at + 1;
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = start; i < head.length; i++) {
      const ch = head[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '[') depth++;
      else if (ch === ']') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) break; // unterminated: a truncated bundle, not an error
    let parsed = null;
    try { parsed = JSON.parse(head.slice(start, end + 1)); } catch {}
    if (Array.isArray(parsed) && parsed.length && parsed.every(x => typeof x === 'string')) out.push(parsed);
    at = head.indexOf('=[', end + 1);
  }
  return out;
}

export function parseShortlist(bundle) {
  if (!bundle) return null;
  // Only cut on a marker that is really there: indexOf -1 fed to slice drops
  // the last character, which is how an unterminated array reached the parser.
  const cut = bundle.indexOf('async function');
  const head = cut > 0 ? bundle.slice(0, cut) : bundle;
  if (!head) return null;
  const arrays = quotedArrays(head);
  if (!arrays.length) return null;
  const picks = arrays[0].filter(r => REPO.test(r));
  if (!picks.length) return null;
  const excluded = new Set((arrays[1] || []).filter(r => REPO.test(r)));
  return picks.filter(r => !excluded.has(r));
}

// The Artificial Analysis page embeds its table after "Intelligence Index vN".
// Their page reads it the same way: unescape, find the first balanced array,
// keep rows with a name and an index score, map the weights URL to a repo.
export function parseRanking(html) {
  if (!html) return null;
  const text = String(html).replace(/\\"/g, '"');
  const version = /Intelligence Index v(\d+(?:\.\d+)+)/.exec(text)?.[1] || null;
  const at = text.indexOf('"initialModels":');
  if (at < 0) return null;
  const start = text.indexOf('[', at);
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']') {
      depth--;
      if (depth !== 0) continue;
      let rows;
      try { rows = JSON.parse(text.slice(start, i + 1)); } catch { return null; }
      const models = rows.flatMap(d => {
        if (!d || typeof d !== 'object') return [];
        if (typeof d.name !== 'string' || typeof d.intelligenceIndex !== 'number') return [];
        const repo = HF_URL.exec(d.modelWeightsSourceUrl || '');
        return [{ name: d.name, score: d.intelligenceIndex, repo: repo ? repo[1] : null }];
      }).sort((a, b) => b.score - a.score);
      return models.length ? { version, models } : null;
    }
  }
  return null;
}

// Pirate Face's batch endpoints take comma-joined repos, up to 100 a call.
async function pfTorrents(repos, readJSON = getJSON) {
  const out = {};
  for (let i = 0; i < repos.length; i += 100) {
    const url = `${PF}/api/torrents?repos=${repos.slice(i, i + 100).map(encodeURIComponent).join(',')}`;
    const got = await readJSON(url).catch(() => null);
    Object.assign(out, got?.torrents || {});
  }
  return out;
}

async function pfCards(repos, readJSON = getJSON) {
  const out = [];
  for (let i = 0; i < repos.length; i += 100) {
    const url = `${PF}/api/models/cards?ids=${repos.slice(i, i + 100).map(encodeURIComponent).join(',')}`;
    const got = await readJSON(url).catch(() => null);
    if (Array.isArray(got)) out.push(...got);
  }
  return out;
}

const size = record => Number.isFinite(record?.sizeBytes) && record.sizeBytes >= 1048576
  ? record.sizeBytes
  : null;

const repoOf = entry => typeof entry === 'string' ? entry : (entry?.repo || entry?.repoId);

// One collector with the same failure discipline as the other feeds: a section
// that fails keeps its previous rows, and the feed only fails when nothing new
// arrived and nothing old exists.
export async function worthSaving(previous = {}, io = { getText, getJSON }, clock = Date.now) {
  const readText = io?.getText || getText;
  const readJSON = io?.getJSON || getJSON;
  const attemptedAt = clock();
  const oldBySection = section => (previous?.rows || []).filter(r => r.section === section);
  const priorSecMeta = section => previous?.sectionsMeta?.[section] || null;
  const next = { attemptedAt, failed: false, indexVersion: previous?.indexVersion || null, rows: [] };

  const page = await readText(`${PF}/worth-rescuing`).catch(() => null);
  const asset = page ? /assets\/WorthRescuingPage-[^"']+\.js/.exec(page)?.[0] : null;
  const picks = asset ? parseShortlist(await readText(`${PF}/${asset}`).catch(() => null)) : null;
  const oldHistoric = oldBySection('historic');
  const historicLive = Boolean(picks?.length);
  const historic = historicLive ? picks : oldHistoric;

  const demand = await readJSON(`${PF}/api/models/unseeded-in-demand?limit=${LIMIT}`).catch(() => null);
  const needs = Array.isArray(demand?.items)
    ? demand.items.filter(x => x && REPO.test(x.repoId))
    : null;
  const oldNeeds = oldBySection('needs');
  const needsLive = Boolean(needs?.length);
  const needsRepos = needsLive ? needs : oldNeeds;

  const ranking = parseRanking(await readText(AA_URL).catch(() => null));
  if (ranking) next.indexVersion = ranking.version;
  const oldRanking = oldBySection('ranking');
  const rankingLive = Boolean(ranking?.models?.length);
  const ranked = rankingLive ? ranking.models.slice(0, LIMIT) : oldRanking;

  const sectionState = (key, live, rows) => {
    const prior = priorSecMeta(key);
    const priorObs = prior?.observedAt ?? previous?.observedAt ?? previous?.fetchedAt ?? null;
    if (live) return { state: 'live', observedAt: attemptedAt, retainedAt: null };
    if (rows.length) return { state: 'retained', observedAt: priorObs, retainedAt: attemptedAt };
    return { state: 'unavailable', observedAt: priorObs, retainedAt: null };
  };

  const sectionsMeta = {
    historic: sectionState('historic', historicLive, historic),
    ranking: sectionState('ranking', rankingLive, ranked),
    needs: sectionState('needs', needsLive, needsRepos),
  };

  if (!historic.length && !needsRepos.length && !ranked.length) {
    return {
      ...previous,
      attemptedAt,
      observedAt: previous?.observedAt ?? previous?.fetchedAt ?? null,
      retainedAt: null,
      retained: false,
      state: 'unavailable',
      sectionsMeta,
      failed: true,
      rows: [],
    };
  }

  // Enrich every named repo with Pirate Face's own record (magnet, seeders) and
  // card metadata (downloads, size), exactly as their page does.
  const wanted = [...new Set([
    ...historic.map(repoOf),
    ...ranked.map(repoOf),
    ...needsRepos.map(repoOf),
  ].filter(r => REPO.test(r)))];
  const [torrents, cardList] = await Promise.all([
    pfTorrents(wanted, readJSON),
    pfCards(wanted, readJSON),
  ]);
  const cardMap = Object.fromEntries(cardList.map(c => [c.id, c]));

  const make = (section, entry, i) => {
    const prior = entry?.site === 'worthsaving' ? entry : null; // a kept row from a failed fetch
    const repo = repoOf(entry);
    const torrent = torrents[repo] || null;
    const card = cardMap[repo] || null;
    const gated = Boolean(torrent && !torrent.infohash && torrent.terms);
    const listed = Boolean(torrent && (torrent.infohash || gated));
    return {
      site: 'worthsaving', section, repo,
      order: entry.order ?? i,
      rank: entry.rank ?? null,
      name: entry.name || null,
      score: Number.isFinite(entry.score) ? entry.score : null,
      downloading: Number.isFinite(entry.downloading) ? entry.downloading
        : Number.isFinite(entry.leechers) ? entry.leechers : null,
      downloads: Number.isFinite(card?.downloads) ? card.downloads : prior?.downloads ?? null,
      seeders: listed && Number.isFinite(torrent.seeders) ? torrent.seeders : prior?.seeders ?? null,
      leechers: listed && Number.isFinite(torrent.leechers) ? torrent.leechers : prior?.leechers ?? null,
      sizeBytes: size(card) || size(torrent) || prior?.sizeBytes || null,
      magnet: torrent?.magnet || prior?.magnet || null,
      infohash: torrent?.infohash || prior?.infohash || null,
      spec: torrent?.servedSpec || prior?.spec || null,
      gated: gated || Boolean(prior?.gated), listed: listed || Boolean(prior?.listed),
      termsName: gated ? torrent.terms.name || null : prior?.termsName || null,
    };
  };

  const rankRows = (rankingLive ? ranking.models.slice(0, LIMIT) : oldRanking)
    .map((entry, i) => make('ranking', entry, i)).map((r, i) => ({ ...r, rank: i + 1 }));
  const historicRows = (historicLive ? picks.map(repo => ({ repo })) : oldHistoric)
    .map((entry, i) => make('historic', entry, i));
  const needsRows = (needsLive ? needs.map(x => ({ repo: x.repoId, downloading: x.leechers })) : oldNeeds)
    .map((entry, i) => make('needs', entry, i));

  next.rows = [...historicRows, ...rankRows, ...needsRows];
  const anyNew = historicLive || needsLive || rankingLive;
  const anyRetained = Object.values(sectionsMeta).some(s => s.state === 'retained');
  const now = clock();
  next.fetchedAt = anyNew ? now : (previous?.fetchedAt || null);
  next.observedAt = anyNew ? now : (previous?.observedAt ?? previous?.fetchedAt ?? null);
  next.retained = anyRetained;
  next.retainedAt = anyRetained ? attemptedAt : null;
  next.failed = !anyNew;
  next.state = anyRetained ? 'retained' : 'live';
  next.sectionsMeta = sectionsMeta;
  next.counts = {
    historic: historicRows.length, ranking: rankRows.length, needs: needsRows.length,
  };
  return next;
}
