// Direct, anonymous upstream adapters for the daily reconciliation pipeline.
// Fetch is injected so the complete pipeline can be exercised without a network.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { storedJsonPath, readStoredJsonFile, readStoredJson, writeCompressedJson } from './storage/compressed-json.mjs';
import { join } from 'node:path';
import * as S from './sources.mjs';
import { atomicPublisherPost, candidates } from './tracker.mjs';
import { extractListingIdentity, parseRetryAfterMs, runBoundedQueue, sanitiseListingRow, writeJsonAtomic } from './collection-ledger.mjs';

export const DAILY_SOURCE_IDS = Object.freeze([
  'atomicchat', 'openface', 'nostrface', 'aiseedbank', 'drforbin',
  'modelregistry', 'libreagi', 'mistral', 'pirateface',
]);

const MiB = 1024 * 1024;
const hashKey = s => createHash('sha256').update(s).digest('hex');
const lower = s => String(s ?? '').toLowerCase();
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function fail(message, extra = {}) {
  return Object.assign(new Error(message), { retryable: false }, extra);
}

function checkDocument(doc, source) {
  if (!isObject(doc)) return;
  if (doc.truncated === true || doc.has_more === true || doc.hasMore === true || doc.hasNextPage === true) {
    throw fail(`${source}: upstream reported more pages or truncated data`);
  }
  for (const k of ['next', 'next_cursor', 'nextCursor']) {
    if (doc[k]) throw fail(`${source}: upstream reported another page (${k})`);
  }
}

function linkNext(headers) {
  const link = new Headers(headers || {}).get('link');
  if (!link) return null;
  for (const part of link.split(',')) {
    const m = /<([^>]+)>\s*;.*\brel\s*=\s*"?next"?/i.exec(part);
    if (m) return m[1];
  }
  return null;
}

export class DailyTransport {
  constructor({
    fetchImpl, cacheDir, clock = Date.now,
    sleep = ms => new Promise(r => setTimeout(r, ms)),
    paceMs = 100, maxRetries = 2, maxWaitMs = 60000,
    maxDurationMs = 2 * 60 * 60 * 1000,
    compressCache = false,
  }) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch implementation is required');
    Object.assign(this, { fetchImpl, cacheDir, clock, sleep, paceMs, maxRetries, maxWaitMs, compressCache });
    this.startedAt = clock();
    this.deadline = this.startedAt + maxDurationMs;
    this.interrupted = false;
    this.queues = new Map();
    this.inflight = new Map();
    this.requests = 0;
    this.cacheHits = 0;
    mkdirSync(cacheDir, { recursive: true });
    this.cooldownPath = join(cacheDir, 'cooldowns.json');
  }

  cooldowns() {
    return existsSync(this.cooldownPath) ? JSON.parse(readFileSync(this.cooldownPath, 'utf8')) : {};
  }

  async pace(host) {
    const previous = this.queues.get(host) || Promise.resolve();
    let release;
    const turn = new Promise(r => { release = r; });
    this.queues.set(host, previous.then(() => turn));
    await previous;
    try {
      if (this.paceMs > 0) await this.sleep(this.paceMs);
    } finally {
      release();
    }
  }

  async body(res, limit) {
    if (!res.body) return Buffer.alloc(0);
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) throw fail('upstream body too large');
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks);
  }

  async request(source, url, { type = 'text', timeoutMs = 15000, limit = 8 * MiB, allow404 = false, optional = false } = {}) {
    const id = hashKey(`${source}\n${type}\n${url}`);
    if (this.inflight.has(id)) return this.inflight.get(id);
    const p = this.perform(source, url, { id, type, timeoutMs, limit, allow404, optional });
    this.inflight.set(id, p);
    try {
      return await p;
    } finally {
      this.inflight.delete(id);
    }
  }

  async perform(source, url, { id, type, timeoutMs, limit, allow404, optional = false }) {
    const path = join(this.cacheDir, `${id}.json`);
    const decode = entry => {
      const buf = Buffer.from(entry.body, 'base64');
      return { ...entry, buf, text: buf.toString('utf8') };
    };
    if (storedJsonPath(path)) {
      let entry;
      try { entry = readStoredJson(path); } catch { entry = null; }
      if (entry && entry.url === url && typeof entry.body === 'string') {
        this.cacheHits++;
        const result = decode(entry);
        if (type === 'json' && result.status === 200) result.json = JSON.parse(result.text);
        return result;
      }
    }

    const u = new URL(url);
    const host = u.host;
    for (let attempt = 0; ; attempt++) {
      if (this.clock() >= this.deadline) {
        if (!optional) this.interrupted = true;
        throw fail('daily collection time budget reached');
      }
      const until = this.cooldowns()[host];
      if (until && until > this.clock()) {
        throw fail(`${source}: deferred until upstream Retry-After expires`, { status: 429 });
      }
      let error;
      try {
        await this.pace(host);
        const signal = AbortSignal.timeout(timeoutMs);
        let target = url;
        let res;
        for (let redirects = 0; ; redirects++) {
          res = await this.fetchImpl(target, {
            method: 'GET',
            redirect: 'manual',
            headers: { 'user-agent': S.USER_AGENT, accept: type === 'json' ? 'application/json' : '*/*' },
            signal,
          });
          this.requests++;
          if (![301, 302, 303, 307, 308].includes(res.status)) break;
          const location = res.headers.get('location');
          await res.body?.cancel().catch(() => {});
          if (!location || redirects >= 3) throw fail(`${source}: invalid or excessive redirects`);
          const next = new URL(location, target);
          if (next.origin !== u.origin) throw fail(`${source}: refused redirect to another origin`);
          target = next.href;
        }
        if (!res.ok && !(allow404 && res.status === 404)) {
          await res.body?.cancel().catch(() => {});
          throw Object.assign(new Error(`${source}: HTTP ${res.status} from ${host}`), {
            status: res.status,
            retryAfter: res.headers.get('retry-after'),
          });
        }
        const buf = await this.body(res, limit);
        let json;
        if (type === 'json' && res.status === 200) {
          try { json = JSON.parse(buf.toString('utf8')); }
          catch { throw fail(`${source}: malformed JSON from ${host}`); }
        }
        const at = this.clock();
        const entry = {
          source, url, status: res.status, at,
          body: buf.toString('base64'),
          next: linkNext(res.headers),
        };
        if (this.compressCache) {
          writeCompressedJson(path, entry);
        } else {
          const tmp = `${path}.tmp.${randomUUID()}`;
          writeFileSync(tmp, JSON.stringify(entry));
          renameSync(tmp, path);
        }
        return { ...entry, buf, text: buf.toString('utf8'), json };
      } catch (e) {
        error = e;
      }

      const retryable = error.retryable !== false && (
        error.status === 429 || [500, 502, 503, 504].includes(error.status) ||
        error.name === 'TimeoutError' || error.name === 'AbortError' ||
        (error instanceof TypeError && /fetch|network|terminated/i.test(error.message))
      );
      const retryAfter = parseRetryAfterMs(error.retryAfter, this.clock());
      const wait = retryAfter ?? (1000 * 2 ** attempt);
      if (error.status === 429 || (error.status === 503 && retryAfter !== null)) {
        if (wait > this.maxWaitMs || attempt >= (optional ? 0 : this.maxRetries)) {
          const cooling = this.cooldowns();
          cooling[host] = Math.max(cooling[host] || 0, this.clock() + Math.max(wait, 1000));
          writeJsonAtomic(this.cooldownPath, cooling);
        }
      }
      const retries = optional ? 0 : this.maxRetries;
      if (!retryable || attempt >= retries || wait > this.maxWaitMs) {
        error.retryable = false;
        throw error;
      }
      await this.sleep(wait);
    }
  }

  async json(source, url, opts = {}) {
    return this.request(source, url, { ...opts, type: 'json' });
  }

  // Keep successful sources for a same-day retry, but retrieve failed sources again.
  invalidate(sourceIds) {
    const ids = new Set(sourceIds);
    if (!ids.size) return;
    for (const name of readdirSync(this.cacheDir)) {
      if (!/^[a-f0-9]{64}\.json(?:\.gz)?$/.test(name)) continue;
      const path = join(this.cacheDir, name);
      let entry;
      try { entry = readStoredJsonFile(path); } catch { continue; }
      if (ids.has(entry.source)) {
        renameSync(path, `${path}.invalid.${randomUUID()}`);
      }
    }
  }
}

function htmlNext(html, source) {
  for (const tag of html.match(/<(?:a|link)\b[^>]*>/gi) || []) {
    if (/\brel\s*=\s*["']?[^"'>]*\bnext\b/i.test(tag)) {
      throw fail(`${source}: HTML lists another page; refusing a partial catalogue`);
    }
  }
  return html;
}

function stableContent(row) {
  const { fetchedAt, ...rest } = row;
  return JSON.stringify(rest);
}

function packKey(site, row) {
  const name = lower(row.repo || row.title);
  const hash = lower(row.infohash || row.infohashV2);
  if (hash && !row.gated) return `${site}|${name}|${hash}`;
  return extractListingIdentity(site, row);
}

export function createDailySources({
  previousLedger, previousFeeds = {}, transport,
  maxConcurrency = 4, discoveryLimit = 16,
}) {
  const previous = new Map();
  for (const id of DAILY_SOURCE_IDS) previous.set(id, []);
  for (const rec of Object.values(previousLedger.records || {})) {
    if (previous.has(rec.site) && rec.row) previous.get(rec.site).push(rec.row);
  }
  const collected = new Map();
  const pool = (items, fn) => runBoundedQueue(items, fn, { maxConcurrency });

  function align(site, rows) {
    const priorRows = previous.get(site) || [];
    const exact = new Map(priorRows.map(r => [extractListingIdentity(site, r), r]));
    const packs = new Map();
    for (const r of priorRows) {
      const k = packKey(site, r);
      if (!packs.has(k)) packs.set(k, []);
      packs.get(k).push(r);
    }
    const out = [];
    const seen = new Map();
    for (let raw of rows) {
      if (!isObject(raw)) throw fail(`${site}: malformed listing row`);
      let row = { ...raw, site };
      if (row.gated) {
        row.magnet = null;
        row.infohash = null;
        delete row.infohashV2;
        delete row.torrentUrl;
        delete row.savedCounts;
      }
      const exactId = extractListingIdentity(site, row);
      let old = exact.get(exactId);
      if (!old) {
        const matches = packs.get(packKey(site, row)) || [];
        const distinct = new Map(matches.map(r => [extractListingIdentity(site, r), r]));
        if (distinct.size === 1) old = [...distinct.values()][0];
      }
      if (old && !row.gated && !old.gated) {
        // Preserve metadata and supplementary fields for the same torrent.
        // In particular, quantisation labels added by enrichment are part of
        // the existing ledger identity and must not create a different listing.
        if (old.hfMeta) {
          let filled = false;
          for (const f of ['quant', 'sizeBytes', 'license']) {
            if ((row[f] == null || row[f] === '') && old[f] != null && old[f] !== '') {
              row[f] = old[f];
              filled = true;
            }
          }
          for (const f of ['quantBundle', 'hfMeta']) {
            if (old[f] !== undefined && row[f] === undefined) row[f] = old[f];
          }
          if (filled) row.hfMeta = true;
        } else if (!row.quant && old.quant) {
          row.quant = old.quant;
        }
        if (old.verification && !row.verification) row.verification = old.verification;
      }
      if (old && site !== 'pirateface' && !exact.has(exactId) && !row.gated && !old.gated) {
        // For the same saved torrent, descriptive quantisation labels should not
        // turn the listing into a different identity.
        if (old.quant) row.quant = old.quant;
        else if (site === 'libreagi') row.quant = old.quant ?? null;
      }
      row = sanitiseListingRow(site, row);
      if (row.gated) {
        delete row.infohashV2;
        delete row.torrentUrl;
      }
      if (!row.repo && !row.title) throw fail(`${site}: listing has no repository or title`);
      const id = extractListingIdentity(site, row);
      if (seen.has(id) && seen.get(id) === stableContent(row)) continue;
      if (!seen.has(id)) seen.set(id, stableContent(row));
      out.push(row);
    }
    return out;
  }

  function stamp(rows, at) {
    return rows.map(r => ({ ...r, fetchedAt: Number.isFinite(r.fetchedAt) ? r.fetchedAt : at }));
  }

  async function atomicchat() {
    const id = 'atomicchat';
    let url = 'https://huggingface.co/api/models?author=AtomicChat&limit=500&expand=siblings';
    const models = [];
    const visited = new Set();
    while (url) {
      const parsed = new URL(url);
      if (parsed.origin !== 'https://huggingface.co' || parsed.pathname !== '/api/models') {
        throw fail('atomicchat: unexpected pagination destination');
      }
      if (visited.has(parsed.href) || visited.size >= 100) throw fail('atomicchat: pagination did not terminate');
      visited.add(parsed.href);
      const res = await transport.json(id, parsed.href);
      if (!Array.isArray(res.json)) throw fail('atomicchat: expected a publisher model list');
      models.push(...res.json);
      url = res.next ? new URL(res.next, parsed).href : null;
    }
    const files = [];
    for (const m of models) {
      if (!isObject(m) || typeof m.id !== 'string') throw fail('atomicchat: malformed publisher model');
      if (!/^AtomicChat\/[\w.-]+$/.test(m.id)) continue;
      if (!Array.isArray(m.siblings)) throw fail(`atomicchat: missing file list for ${m.id}`);
      for (const f of m.siblings) {
        if (/^[\w.-]+\.magnet$/.test(f?.rfilename || '')) files.push({ id: m.id, file: f.rfilename });
      }
    }
    if (!files.length) throw fail('atomicchat: no publisher magnets');
    const rows = await pool(files, async ({ id: repo, file }) => {
      const base = 'https://huggingface.co/';
      const [tree, raw] = await Promise.all([
        transport.json(id, `${base}api/models/${repo}/tree/main?recursive=true`),
        transport.request(id, `${base}${repo}/raw/main/${file}`),
      ]);
      if (!Array.isArray(tree.json)) throw fail(`atomicchat: malformed file tree for ${repo}`);
      let treeFiles = [...tree.json];
      let next = tree.next;
      const treeSeen = new Set();
      while (next) {
        const n = new URL(next, base);
        if (n.origin !== 'https://huggingface.co' || treeSeen.has(n.href) || treeSeen.size >= 100) {
          throw fail('atomicchat: invalid file tree pagination');
        }
        treeSeen.add(n.href);
        const page = await transport.json(id, n.href);
        if (!Array.isArray(page.json)) throw fail('atomicchat: malformed file tree page');
        treeFiles.push(...page.json);
        next = page.next;
      }
      const magnet = raw.text.trim();
      const hash = /^magnet:\?xt=urn:btih:([a-f0-9]{40})(?:&|$)/i.exec(magnet)?.[1]?.toLowerCase();
      if (!hash || magnet.length > 8192 || /[\r\n]/.test(magnet)) throw fail('atomicchat: invalid publisher magnet');
      const title = file.slice(0, -7);
      const parts = treeFiles.filter(f => f.type === 'file' && f.path?.startsWith(title + '/') && f.path.endsWith('.gguf'));
      return {
        site: id, repo, title, quant: title.split('-').pop(), magnet, infohash: hash,
        url: base + repo, origin: 'Publisher repository',
        torrentUrl: `${base}${repo}/resolve/main/${title}.torrent`,
        sizeBytes: parts.reduce((n, f) => n + (Number.isFinite(f.size) ? f.size : 0), 0) || null,
        listed: true, fetchedAt: raw.at,
      };
    });
    const posted = atomicPublisherPost();
    // This is a curated announcement, not a newly measured upstream listing.
    const oldPost = previous.get(id).find(r => extractListingIdentity(id, r) === extractListingIdentity(id, posted));
    return [oldPost ? { ...posted, fetchedAt: oldPost.fetchedAt ?? null, curated: true } : { ...posted, curated: true },
      ...rows.filter(r => r.infohash !== posted.infohash)];
  }

  async function openface() {
    const id = 'openface';
    const res = await transport.request(id, S.OF_SNAPSHOT + '?slim=1', {
      timeoutMs: S.OF_DEADLINE_MS, limit: S.TEXT_LIMIT_SNAPSHOT,
    });
    if (res.next) throw fail('openface: unexpected additional snapshot page');
    const rows = [];
    let lineNo = 0;
    for (const line of res.text.split('\n')) {
      lineNo++;
      if (!line.trim()) continue;
      let entry;
      try { entry = JSON.parse(line); }
      catch { throw fail(`openface: malformed JSON on line ${lineNo}`); }
      if (!isObject(entry) || !isObject(entry.manifest)) throw fail(`openface: malformed record on line ${lineNo}`);
      if (entry.manifest.repo_type === 'model') {
        if (!entry.manifest.repo_id) throw fail(`openface: model without repository on line ${lineNo}`);
        const row = S.openFaceRow(entry);
        if (!Number.isFinite(row.fetchedAt)) row.fetchedAt = res.at;
        rows.push(row);
      }
    }
    return rows;
  }

  async function nostrface() {
    const id = 'nostrface';
    const res = await transport.json(id, S.NF_URL, { timeoutMs: 60000, limit: 64 * MiB });
    checkDocument(res.json, id);
    if (!Array.isArray(res.json?.archives)) throw fail('nostrface: missing archives list');
    return stamp(S.parseNostrface(res.json), res.at);
  }

  async function libreagi() {
    const id = 'libreagi';
    const res = await transport.json(id, S.LA_URL, { timeoutMs: 30000, limit: 32 * MiB });
    checkDocument(res.json, id);
    if (!Array.isArray(res.json?.models)) throw fail('libreagi: missing models list');
    return stamp(S.parseLibreagi(res.json), res.at);
  }

  async function aiseedbank() {
    const id = 'aiseedbank';
    const [page, stats] = await Promise.all([
      transport.request(id, S.ASB_URL),
      transport.json(id, S.ASB_STATS_URL, { timeoutMs: 30000 }),
    ]);
    const rows = S.parseSeedbank(htmlNext(page.text, id));
    for (const tr of page.text.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || []) {
      if (/\bdata-name\s*=/i.test(tr) && /\bdata-provider\s*=/i.test(tr) && S.parseSeedbank(tr).length !== 1) {
        throw fail('aiseedbank: a listing row could not be parsed');
      }
    }
    if (!isObject(stats.json?.hashes) || !Object.keys(stats.json.hashes).length) {
      throw fail('aiseedbank: missing swarm statistics');
    }
    checkDocument(stats.json, id);
    return stamp(S.joinSeedbankStats(rows, stats.json), page.at);
  }

  async function drforbin() {
    const id = 'drforbin';
    const res = await transport.request(id, S.DRF_URL);
    const rows = S.parseDrforbin(htmlNext(res.text, id));
    return stamp(rows.map(r => ({ ...r, seedersSource: 'opentrackr' })), res.at);
  }

  async function modelregistry() {
    const id = 'modelregistry';
    const res = await transport.request(id, S.MR_URL);
    const rows = S.parseModelregistry(htmlNext(res.text, id));
    await pool(rows, async row => {
      const meta = await transport.request(id, row.torrentUrl, { type: 'buffer', limit: 32 * MiB });
      let facts;
      try { facts = S.torrentFacts(meta.buf); }
      catch { throw fail(`modelregistry: unreadable torrent for ${row.repo}`); }
      if (!facts?.infohash) throw fail(`modelregistry: missing torrent identity for ${row.repo}`);
      row.infohash = facts.infohash;
      row.infohashV2 = facts.infohashV2;
      if (facts.sizeBytes) row.sizeBytes = facts.sizeBytes;
      row.fileCount = facts.fileCount;
      row.resolvedAt = meta.at;
      row.fetchedAt = res.at;
      row.magnet = `magnet:?xt=urn:btih:${facts.infohash}` +
        (facts.infohashV2 ? `&xt=urn:btmh:${facts.infohashV2}` : '') +
        `&dn=${encodeURIComponent(row.repo.split('/').pop())}`;
      row.note = 'Counts are the seeds and peers modelregistry.io publishes on its card; its metainfo carries no tracker, so the magnet is DHT-only';
    });
    return rows;
  }

  async function mistral() {
    return S.OFFICIAL_DROPS.map(r => ({
      ...r, site: 'mistral', listed: true,
      observedAt: S.timestamp(r.date), fetchedAt: S.timestamp(r.date), curated: true,
    }));
  }

  const loaders = { atomicchat, openface, nostrface, aiseedbank, drforbin, modelregistry, libreagi, mistral };
  const sources = Object.entries(loaders).map(([id, load]) => ({
    id, mandatory: true,
    async fetchBulk() {
      const rows = await load();
      if (!rows.length) throw fail(`${id}: empty catalogue`);
      const aligned = align(id, rows);
      collected.set(id, aligned);
      return { rows: aligned, paginationComplete: true, truncated: false };
    },
    ...(id === 'modelregistry' ? {
      async resolveIdentity(rec) {
        const old = rec.row;
        if (!old.infohash && !old.infohashV2 && !old.magnet && old.torrentUrl) {
          const matches = (collected.get(id) || []).filter(row =>
            lower(row.repo) === lower(rec.repo) && row.torrentUrl === old.torrentUrl && row.infohash);
          if (matches.length === 1) {
            return {
              status: 'removed',
              reason: 'Model Registry resolved the saved catalogue card to its verified torrent',
              evidence: { url: old.torrentUrl, replacementId: extractListingIdentity(id, matches[0]) },
            };
          }
        }
        return { status: 'unresolved', reason: 'Model Registry did not confirm this listing identity' };
      },
    } : {}),
  }));

  // Pirate Face is checked from the durable inventory, independently of discovery.
  const pfResults = new Map();
  const pfKnown = previous.get('pirateface');
  const knownByRepo = new Map();
  for (const row of pfKnown) {
    if (!row.repo) continue;
    const k = lower(row.repo);
    if (!knownByRepo.has(k)) knownByRepo.set(k, []);
    knownByRepo.get(k).push(row);
  }

  function gatedBody(t) {
    return Boolean(t && ((!t.infohash && t.terms && t.error) || t.gated === true));
  }

  async function readPirate(repo) {
    const id = 'pirateface';
    const base = `https://pirateface.co/api/torrents?repo=${encodeURIComponent(repo)}`;
    const res = await transport.json(id, base, { allow404: true });
    if (res.status === 404) {
      const result = { absent: true, rows: [], evidence: { url: base, status: 404, checkedAt: res.at } };
      pfResults.set(lower(repo), result);
      return result;
    }
    const t = res.json;
    if (!isObject(t)) throw fail(`pirateface: malformed response for ${repo}`);
    if (t.accessDisabled) throw fail(`pirateface: access disabled for ${repo}`);
    if (!t.infohash && !gatedBody(t) && t.error) throw fail(`pirateface: error response for ${repo}`);
    checkDocument(t, id);

    const gated = gatedBody(t);
    let twin = null;
    if (!gated && t.infohash && !(Array.isArray(t.packs) && t.packs.some(p => p?.infohash && lower(p.infohash) !== lower(t.infohash))) &&
        t.servedSpec === 'v1.0' && t.seedersBySpec?.['v1.1'] != null) {
      const twinUrl = `https://pirateface.co/api/torrents/${encodeURIComponent(t.infohash)}`;
      twin = (await transport.json(id, twinUrl)).json;
      const confirmedNoTwin = twin?.v11Infohash === null && twin.status === 'approved' &&
        lower(twin.repo) === lower(repo) && lower(twin.infohash) === lower(t.infohash);
      if (!confirmedNoTwin && !/^[a-f0-9]{40}$/i.test(twin?.v11Infohash || '')) {
        throw fail(`pirateface: unresolved twin pack for ${repo}`);
      }
    }
    const parsed = await S.parsePirateFaceRecord(repo, t, twin);
    let rows = stamp(parsed.rows || [], res.at);
    if (gated) {
      rows = rows.slice(0, 1).map(r => ({
        ...r, gated: true, listed: true, magnet: null, infohash: null,
        termsName: t.terms?.name || r.termsName || null,
      }));
    } else {
      const prior = knownByRepo.get(lower(repo)) || [];
      const quants = new Map();
      for (const q of parsed.quantIds || []) quants.set(lower(q.quant), q);
      for (const p of prior) {
        if (p.quantId && lower(p.quantId) !== lower(t.quant) && !quants.has(lower(p.quantId))) {
          quants.set(lower(p.quantId), { quant: p.quantId, label: p.quant || null, previousOnly: true });
        }
      }
      const removedQuants = new Map();
      for (const q of quants.values()) {
        const url = `${base}&quant=${encodeURIComponent(q.quant)}`;
        const qr = await transport.json(id, url, { allow404: true });
        if (qr.status === 404) {
          removedQuants.set(lower(q.quant), { url, status: 404, checkedAt: qr.at });
          continue;
        }
        const qt = qr.json;
        if (!isObject(qt) || qt.accessDisabled) throw fail(`pirateface: unresolved quantisation ${q.quant} for ${repo}`);
        checkDocument(qt, id);
        let row = S.pfQuantRow(repo, q.quant, q.label, qt);
        if (gatedBody(qt)) {
          row = { ...row, gated: true, listed: true, magnet: null, infohash: null, termsName: qt.terms?.name || null,
            url: `https://pirateface.co/${repo}` };
        }
        if (!row.listed) throw fail(`pirateface: unresolved quantisation ${q.quant} for ${repo}`);
        row.fetchedAt = qr.at;
        const samePack = rows.find(r => !r.gated && !row.gated && lower(r.infohash) === lower(row.infohash));
        if (samePack) {
          // One swarm may be both a served pack and a quantisation. Preserve an
          // existing identity when the previous catalogue stored the quantisation.
          const qid = extractListingIdentity(id, row);
          const sid = extractListingIdentity(id, samePack);
          const priorIds = new Set(prior.map(r => extractListingIdentity(id, r)));
          if (priorIds.has(qid)) {
            if (!priorIds.has(sid)) rows = rows.filter(r => r !== samePack);
            if (qid !== sid || !priorIds.has(sid)) rows.push(row);
          }
          continue;
        }
        rows.push(row);
      }
      rows = rows.filter(r => r.listed || prior.some(p => extractListingIdentity(id, p) === extractListingIdentity(id, r)));
      const aligned = align(id, rows);
      const result = { rows: aligned, removedQuants, evidence: { url: base, status: 200, checkedAt: res.at } };
      pfResults.set(lower(repo), result);
      return result;
    }
    const aligned = align(id, rows);
    const result = { rows: aligned, gated: true, evidence: { url: base, status: 200, checkedAt: res.at, gated: true } };
    pfResults.set(lower(repo), result);
    return result;
  }

  // Recorded errors are retained as unresolved identities without erasing rows.
  const pfErrors = new Map();

  sources.push({
    id: 'pirateface', mandatory: true,
    async fetchBulk() {
      const repos = new Map();
      for (const row of pfKnown) if (row.repo) repos.set(lower(row.repo), row.repo);
      const rows = [];
      await pool([...repos.values()], async repo => {
        try {
          const r = await readPirate(repo);
          rows.push(...r.rows);
        } catch (e) {
          pfErrors.set(lower(repo), String(e.message || e));
        }
      });
      rows.sort((a, b) => extractListingIdentity('pirateface', a).localeCompare(extractListingIdentity('pirateface', b)));
      if (pfKnown.some(r => !r.repo)) throw fail('pirateface: known listing without repository');
      if (rows.length > 6000) {
        return { rows, paginationComplete: true, truncated: true };
      }
      collected.set('pirateface', rows);
      return { rows, paginationComplete: true, truncated: false };
    },
    async resolveIdentity(rec) {
      const key = lower(rec.repo);
      const r = pfResults.get(key);
      if (!r) return { status: 'unresolved', reason: pfErrors.get(key) || 'Pirate Face repository was not checked' };
      if (r.absent) return { status: 'removed', reason: 'Pirate Face returned 404 for this repository', evidence: r.evidence };

      const old = rec.row || {};
      const qid = old.quantId ? lower(old.quantId) : null;
      if (qid && r.removedQuants?.has(qid)) {
        return { status: 'removed', reason: 'Pirate Face returned 404 for this quantisation', evidence: r.removedQuants.get(qid) };
      }
      if (r.gated && !old.gated) {
        return { status: 'removed', reason: 'Pirate Face now requires licence acceptance; restricted listing replaces public download', evidence: r.evidence };
      }

      if (!qid && old.infohash && old.spec) {
        const aliases = r.rows.filter(row => row.listed && row.quantId && row.spec === old.spec &&
          lower(row.infohash) === lower(old.infohash));
        if (aliases.length === 1) {
          return {
            status: 'removed',
            reason: 'Pirate Face now identifies the same torrent by its quantisation',
            evidence: { ...r.evidence, replacementId: extractListingIdentity('pirateface', aliases[0]) },
          };
        }
      }

      // A successful current response can replace a specific pack's hash or
      // change its licence gate. Only replace a unique matching logical pack.
      const logical = (row) => {
        if (row.quantId) return `quant:${lower(row.quantId)}`;
        if (row.spec) return `spec:${lower(row.spec)}`;
        return 'base';
      };
      const replacements = r.rows.filter(row => logical(row) === logical(old));
      if (replacements.length === 1) {
        const replacement = replacements[0];
        if (extractListingIdentity('pirateface', replacement) !== rec.id &&
            (replacement.listed !== false)) {
          return {
            status: 'removed',
            reason: 'Pirate Face replaced this pack with another published version',
            evidence: { ...r.evidence, replacementId: extractListingIdentity('pirateface', replacement) },
          };
        }
      }
      return { status: 'unresolved', reason: 'Pirate Face response did not confirm this pack' };
    },
    async discoverNew() {
      const discovery = await transport.json('pirateface', 'https://pirateface.co/api/catalog/search?q=');
      if (!Array.isArray(discovery.json)) throw fail('pirateface: malformed discovery response');
      const recent = discovery.json.filter(h => h && h.type !== 'dataset' && typeof h.repoId === 'string').map(h => h.repoId);
      const others = [...new Set([
        ...[...collected.values()].flat().map(r => r.repo),
        ...Object.entries(previousFeeds).filter(([k]) => DAILY_SOURCE_IDS.includes(k)).flatMap(([, f]) => (f?.rows || []).map(r => r.repo)),
      ].filter(r => typeof r === 'string' && r.includes('/')))].sort();
      const day = Math.floor(transport.startedAt / 86400000);
      const start = others.length ? (day * Math.max(1, discoveryLimit)) % others.length : 0;
      const rotated = others.slice(start).concat(others.slice(0, start));
      const chosen = [];
      const seen = new Set(knownByRepo.keys());
      for (const repo of [...recent.slice(0, Math.min(4, discoveryLimit)), ...rotated, ...recent]) {
        if (chosen.length >= discoveryLimit) break;
        if (!repo.includes('/') || seen.has(lower(repo))) continue;
        seen.add(lower(repo));
        chosen.push(repo);
      }
      const rows = [];
      await pool(chosen, async repo => {
        const r = await readPirate(repo);
        rows.push(...r.rows);
      });
      rows.sort((a, b) => extractListingIdentity('pirateface', a).localeCompare(extractListingIdentity('pirateface', b)));
      return { rows };
    },
  });

  const trackerAdapter = {
    batchSize: 30,
    // Preserve the existing public-tracker policy: private LibreAGI hashes and
    // listings without public magnets are not sent to OpenTrackr.
    selectHashes(feeds) { return new Set(candidates(feeds)); },
    async checkBatch(hashes) {
      const query = hashes.map(h => 'info_hash=' + h.match(/../g).map(x => '%' + x).join('')).join('&');
      const res = await transport.request('opentrackr', 'http://tracker.opentrackr.org:1337/scrape?' + query, {
        type: 'buffer', timeoutMs: 10000,
      });
      let parsed;
      try { parsed = S.parseScrape(new Uint8Array(res.buf)); }
      catch { throw fail('opentrackr: unreadable scrape response'); }
      if (!parsed) throw fail('opentrackr: unreadable scrape response');
      const results = new Map();
      for (const hash of hashes) {
        if (!parsed.has(hash)) continue; // Silence remains unresolved.
        const p = parsed.get(hash);
        results.set(hash, {
          seeders: p.seeders, leechers: p.leechers, completed: p.downloaded,
          observedAt: res.at,
        });
      }
      return { results };
    },
  };

  return { sources, trackerAdapter };
}
