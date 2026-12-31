// Optional daily refresh of the three Worth saving lists.
// Uses only the injected, paced daily transport and never the legacy network client.
import { parseShortlist, parseRanking } from './worthsaving.mjs';

const PF = 'https://pirateface.co';
const AA = 'https://artificialanalysis.ai/models/open-source';
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,160}$/;
const SECTIONS = ['historic', 'ranking', 'needs'];
const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const lower = v => String(v ?? '').toLowerCase();
const num = v => Number.isFinite(v) && v >= 0 ? v : null;
const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
const size = v => Number.isFinite(v) && v >= 1048576 ? v : null;
const validRepo = v => typeof v === 'string' && REPO.test(v) &&
  !v.split('/').some(p => p === '.' || p === '..');
const sourceUrl = repo => `${PF}/${String(repo || '').split('/').map(encodeURIComponent).join('/')}`;

export function restrictWorthSavingRow(row, termsName = null) {
  const out = {
    ...row, gated: true, magnet: null, infohash: null,
    termsName: termsName || row.termsName || null,
    url: sourceUrl(row.repo),
  };
  for (const k of ['infohashV2', 'torrentUrl', 'savedCounts', 'packs', 'sites', 'magnetV2']) delete out[k];
  return out;
}

function catalogueGates(feeds) {
  const gates = new Map();
  for (const [id, feed] of Object.entries(feeds || {})) {
    if (id === 'worthsaving' || !Array.isArray(feed?.rows)) continue;
    for (const r of feed.rows) {
      if (r?.gated && r.repo && (id === 'pirateface' || !gates.has(lower(r.repo)))) {
        gates.set(lower(r.repo), r);
      }
    }
  }
  return gates;
}

// A current restriction in the main catalogue also applies to retained picks.
export function enforceWorthSavingGates(feed, feeds) {
  if (!feed || !Array.isArray(feed.rows)) return feed;
  const gates = catalogueGates(feeds);
  return {
    ...feed,
    rows: feed.rows.map(row => {
      const gate = row?.repo ? gates.get(lower(row.repo)) : null;
      return row && (row.gated || gate) ? restrictWorthSavingRow(row, gate?.termsName || null) : row;
    }),
  };
}

function truncated(doc) {
  return obj(doc) && Boolean(doc.truncated === true || doc.has_more === true ||
    doc.hasMore === true || doc.hasNextPage === true || doc.next || doc.next_cursor || doc.nextCursor);
}

function download(t) {
  if (!obj(t) || typeof t.infohash !== 'string' || !/^[a-f0-9]{40}$/i.test(t.infohash)) return null;
  const infohash = t.infohash;
  let magnet = t.magnet;
  if (magnet == null || magnet === '') magnet = `magnet:?xt=urn:btih:${infohash}`;
  if (typeof magnet !== 'string' || !/^magnet:\?/i.test(magnet) || /[\u0000-\u0020]/.test(magnet)) return null;
  const ids = new URLSearchParams(magnet.slice(8)).getAll('xt');
  const v1 = ids.filter(x => /^urn:btih:/i.test(x)).map(x => lower(x.slice(9)));
  if (v1.length !== 1 || v1[0] !== lower(infohash)) return null;
  return { magnet, infohash };
}

export async function refreshDailyWorthSaving({
  previous = {}, feeds = {}, transport, clock = Date.now, budgetMs = 120000,
}) {
  previous = obj(previous) ? previous : {};
  const started = clock();
  const deadline = Math.min(started + budgetMs, transport.deadline ?? Infinity);
  const times = [];
  const gates = catalogueGates(feeds);
  const priorRows = Array.isArray(previous.rows) ? previous.rows.filter(obj) : [];
  const priorByRepo = new Map();
  for (const r of priorRows) {
    if (!r.repo) continue;
    const k = lower(r.repo);
    if (!priorByRepo.has(k)) priorByRepo.set(k, []);
    priorByRepo.get(k).push(r);
  }

  async function read(url, type = 'text') {
    if (clock() >= deadline) return null;
    try {
      const r = await transport.request('worthsaving', url, {
        type, timeoutMs: Math.max(1, Math.min(10000, deadline - clock())), optional: true,
      });
      return r;
    } catch {
      return null;
    }
  }

  const lists = {};
  const page = await read(`${PF}/worth-rescuing`);
  const asset = page ? /assets\/WorthRescuingPage-[A-Za-z0-9_.-]+\.js/.exec(page.text)?.[0] : null;
  if (asset) {
    const bundle = await read(`${PF}/${asset}`);
    const picks = bundle ? parseShortlist(bundle.text) : null;
    if (picks?.length && picks.every(validRepo)) {
      lists.historic = { at: Math.min(page.at, bundle.at), entries: [...new Set(picks)].map(repo => ({ repo })) };
    }
  }

  const demand = await read(`${PF}/api/models/unseeded-in-demand?limit=10`, 'json');
  if (demand && obj(demand.json) && !truncated(demand.json) && Array.isArray(demand.json.items) &&
      demand.json.items.every(x => obj(x) && validRepo(x.repoId))) {
    lists.needs = {
      at: demand.at,
      entries: demand.json.items.slice(0, 10).map(x => ({ repo: x.repoId, downloading: num(x.leechers) })),
    };
  }

  const rankingResponse = await read(AA);
  const ranking = rankingResponse ? parseRanking(rankingResponse.text) : null;
  if (ranking && ranking.models.slice(0, 10).every(m => m.repo === null || validRepo(m.repo))) {
    lists.ranking = {
      at: rankingResponse.at,
      entries: ranking.models.slice(0, 10).map((m, i) => ({
        repo: m.repo, name: m.name, score: m.score, rank: i + 1,
      })),
    };
  }

  const selected = {};
  for (const s of SECTIONS) {
    selected[s] = lists[s] ? lists[s].entries : priorRows.filter(r => r.section === s);
  }
  const wanted = [...new Set(SECTIONS.flatMap(s => selected[s].map(r => r.repo)).filter(validRepo))];
  const torrents = new Map();
  const cards = new Map();
  for (let i = 0; i < wanted.length; i += 100) {
    const group = wanted.slice(i, i + 100);
    const t = await read(`${PF}/api/torrents?repos=${group.map(encodeURIComponent).join(',')}`, 'json');
    if (t && obj(t.json) && !truncated(t.json) && obj(t.json.torrents)) {
      for (const [k, v] of Object.entries(t.json.torrents)) {
        if (obj(v)) torrents.set(lower(k), { value: v, at: t.at });
      }
    }
    const c = await read(`${PF}/api/models/cards?ids=${group.map(encodeURIComponent).join(',')}`, 'json');
    if (c && Array.isArray(c.json)) {
      for (const v of c.json) if (obj(v) && validRepo(v.id)) cards.set(lower(v.id), { value: v, at: c.at });
    }
  }

  const rows = [];
  let missingDetails = false;
  for (const section of SECTIONS) {
    selected[section].forEach((entry, i) => {
      const repo = entry.repo || null;
      const k = lower(repo);
      const priors = priorByRepo.get(k) || [];
      const prior = priors.find(r => r.section === section) || priors[0] || null;
      const priorGate = priors.find(r => r.gated);
      const gate = gates.get(k);
      const th = torrents.get(k);
      const ch = cards.get(k);
      const t = th?.value;
      const card = ch?.value;
      const upstreamGated = Boolean(t && (t.gated === true || (!t.infohash && t.terms)));
      const available = t && !t.accessDisabled && !t.error ? download(t) : null;

      // Previous restrictions remain unless the current anonymous response
      // explicitly provides a public download and the catalogue has no restriction.
      const gated = Boolean(upstreamGated || gate || (priorGate && !available));
      const priorSectionDate = previous.sectionsMeta?.[section]?.observedAt ??
        previous.observedAt ?? previous.fetchedAt ?? null;

      const row = {
        site: 'worthsaving', section, repo,
        order: entry.site === 'worthsaving' && Number.isFinite(entry.order) ? entry.order : i,
        rank: section === 'ranking' ? (entry.rank ?? i + 1) : null,
        name: typeof entry.name === 'string' ? entry.name : null,
        score: Number.isFinite(entry.score) ? entry.score : null,
        downloading: section === 'needs' ? num(entry.downloading) : null,
        downloads: card ? num(card.downloads) : (th ? null : num(prior?.downloads)),
        seeders: null, leechers: null,
        sizeBytes: size(card?.sizeBytes) ?? size(t?.sizeBytes),
        magnet: null, infohash: null, spec: null,
        gated: false, listed: false, termsName: null,
      };

      if (gated) {
        row.listed = true;
        rows.push(restrictWorthSavingRow(row,
          typeof t?.terms?.name === 'string' ? t.terms.name : gate?.termsName || priorGate?.termsName || null));
        return;
      }

      if (available) {
        Object.assign(row, available, {
          listed: true,
          seeders: count(t.seeders),
          leechers: count(t.leechers),
          spec: typeof t.servedSpec === 'string' ? t.servedSpec : null,
          downloadCheckedAt: th.at,
        });
      } else if (!t && prior) {
        // Keep an earlier download only with its original measurement date.
        const old = download(prior);
        if (old) {
          Object.assign(row, old, {
            listed: Boolean(prior.listed),
            spec: prior.spec ?? null,
            seeders: count(prior.seeders),
            leechers: count(prior.leechers),
            downloadCheckedAt: prior.downloadCheckedAt ??
              previous.sectionsMeta?.[prior.section]?.observedAt ?? priorSectionDate,
            downloadRetained: true,
          });
        }
        if (row.sizeBytes == null) row.sizeBytes = size(prior.sizeBytes);
      }
      if (validRepo(repo) && (!card || (!t && !gate))) missingDetails = true;
      rows.push(row);
    });
  }

  const sectionsMeta = {};
  for (const s of SECTIONS) {
    const old = previous.sectionsMeta?.[s];
    const priorObs = old ? (old.observedAt ?? null) : (previous.observedAt ?? previous.fetchedAt ?? null);
    if (lists[s]) {
      sectionsMeta[s] = { state: 'live', observedAt: lists[s].at, retainedAt: null };
      times.push(lists[s].at);
    } else if (selected[s].length) {
      sectionsMeta[s] = { state: 'retained', observedAt: priorObs, retainedAt: started };
    } else {
      sectionsMeta[s] = { state: 'unavailable', observedAt: null, retainedAt: null };
    }
  }
  const anyNew = times.length > 0;
  const retained = Object.values(sectionsMeta).some(s => s.state !== 'live');
  const completedAt = anyNew ? Math.max(...times) : (previous.fetchedAt ?? previous.observedAt ?? null);
  return {
    dailyRefresh: true,
    attemptedAt: started,
    failed: !anyNew,
    partial: retained || missingDetails,
    indexVersion: lists.ranking ? ranking.version : (previous.indexVersion || null),
    fetchedAt: completedAt,
    observedAt: completedAt,
    retained,
    retainedAt: Object.values(sectionsMeta).some(s => s.state === 'retained') ? started : null,
    state: retained ? (rows.length ? 'retained' : 'unavailable') : 'live',
    rows,
    sectionsMeta,
    counts: Object.fromEntries(SECTIONS.map(s => [s, rows.filter(r => r.section === s).length])),
  };
}
