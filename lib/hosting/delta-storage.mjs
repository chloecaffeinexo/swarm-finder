// Lossless differences against independent stored packs. Delta packs never
// depend on another delta pack, so restoration always takes at most two steps.
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const MAGIC = Buffer.from('SFDELTA1');
const MAX = 64 * 1024 * 1024;
const sha = data => createHash('sha256').update(data).digest('hex');
const isGzip = b => Buffer.isBuffer(b) && b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;
export const isDelta = b => Buffer.isBuffer(b) && b.length >= MAGIC.length && b.subarray(0, MAGIC.length).equals(MAGIC);

function invalid() { throw new Error('Invalid delta storage object'); }
const uint = n => Number.isSafeInteger(n) && n >= 0;

export function matchPath(path) {
  return path
    .replace(/^data\/search-index\.[a-f0-9]+\.json(\.gz)?$/, 'data/search-index.*$1')
    .replace(/^collection\/ledgers\/[^/]+\.json(\.gz)?$/, 'collection/ledgers/*');
}

export function parseDelta(bytes) {
  if (!isDelta(bytes) || bytes.length < 12) invalid();
  const size = bytes.readUInt32LE(8);
  if (size > 4 * 1024 * 1024 || 12 + size > bytes.length) invalid();
  let h;
  try { h = JSON.parse(bytes.subarray(12, 12 + size).toString('utf8')); }
  catch { invalid(); }
  if (!h || h.version !== 1 || !uint(h.length) || h.length > MAX ||
      typeof h.digest !== 'string' || !Array.isArray(h.bases) || !Array.isArray(h.files)) invalid();
  for (const b of h.bases) if (typeof b !== 'string' || !/^packs\/[a-f0-9]{64}$/.test(b)) invalid();
  let offset = 0;
  for (const f of h.files) {
    if (!Array.isArray(f) || f.length !== 7) invalid();
    const [out, len, bi, bo, bl, gz, encoded] = f;
    if (out !== offset || !uint(len) || !uint(encoded) ||
        ![-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].includes(gz)) invalid();
    if (bi !== -1 && (!uint(bi) || bi >= h.bases.length || !uint(bo) || !uint(bl))) invalid();
    offset += len;
  }
  if (offset !== h.length) invalid();
  return { header: h, payload: bytes.subarray(12 + size) };
}

function compressGzip(data, level) {
  return level === 10 ? gzipSync(data) : gzipSync(data, { level });
}

function unpackGzip(path, data, preferred) {
  if (!path.endsWith('.gz') || !isGzip(data)) return null;
  let raw;
  try { raw = gunzipSync(data, { maxOutputLength: MAX }); }
  catch { return null; }
  if (!raw.length) return null;
  const likely = path.startsWith('data/search-index.') ? 9
    : path === 'exports/snapshot.json.gz' || path === 'exports/catalog.json.gz' ? 6 : 3;
  const levels = [...new Set([preferred, likely, 3, 6, 9, 10].filter(x => Number.isInteger(x) && x >= 0))];
  for (const level of levels) {
    if (compressGzip(raw, level).equals(data)) return { raw, level };
  }
  return null;
}

function hash(b, p) {
  return (Math.imul(b.readUInt32LE(p), 0x9e3779b1) ^ Math.imul(b.readUInt32LE(p + 4), 0x85ebca6b)) >>> 0;
}

export function encodeDiff(A, B) {
  const out = [];
  const put = n => {
    while (n >= 128) { out.push((n & 127) | 128); n = Math.floor(n / 128); }
    out.push(n);
  };
  // Keep literal bytes outside the numeric array.
  const parts = [];
  const flushMeta = () => {
    if (out.length) { parts.push(Buffer.from(out)); out.length = 0; }
  };
  const ops = [];
  let literals = 0;

  function copy(p, j, n) {
    if (j > literals) { ops.push([0, literals, j - literals]); }
    const last = ops[ops.length - 1];
    if (last && last[0] === 1 && last[1] + last[2] === p) last[2] += n;
    else ops.push([1, p, n]);
    literals = j + n;
  }

  let prefix = 0;
  while (prefix + 8 <= A.length && prefix + 8 <= B.length &&
         A.readBigUInt64LE(prefix) === B.readBigUInt64LE(prefix)) prefix += 8;
  while (prefix < A.length && prefix < B.length && A[prefix] === B[prefix]) prefix++;
  if (prefix) copy(0, 0, prefix);

  let suffix = 0;
  while (suffix < A.length - prefix && suffix < B.length - prefix &&
         A[A.length - 1 - suffix] === B[B.length - 1 - suffix]) suffix++;

  const end = B.length - suffix;
  let j = prefix;
  let expected = prefix;
  let table = null;

  function match(p, q, limit = end) {
    let n = 0;
    while (p + n + 8 <= A.length && q + n + 8 <= limit &&
           A.readBigUInt64LE(p + n) === B.readBigUInt64LE(q + n)) n += 8;
    while (p + n < A.length && q + n < limit && A[p + n] === B[q + n]) n++;
    return n;
  }

  function build() {
    const count = Math.ceil(A.length / 4);
    let cap = 1024;
    while (cap < count * 2 && cap < (1 << 22)) cap *= 2;
    const head = new Int32Array(cap).fill(-1);
    const next = new Int32Array(count).fill(-1);
    // Fill backwards so the first occurrence is preferred.
    for (let k = count - 1; k >= 0; k--) {
      const p = k * 4;
      if (p + 16 > A.length) continue;
      const h = hash(A, p) & (cap - 1);
      next[k] = head[h];
      head[h] = k;
    }
    return { head, next, mask: cap - 1 };
  }

  while (j < end) {
    let best = 0, bp = -1;
    if (expected < A.length && A[expected] === B[j]) {
      const n = match(expected, j);
      if (n >= 12) { best = n; bp = expected; }
    }
    if (!best && j + 16 <= end && A.length >= 16) {
      table ||= build();
      // Try several target positions to meet an anchor sampled every four
      // bytes in the base. Stop at the first useful match and extend backwards.
      let found = false;
      for (let ahead = 0; ahead < 4 && !found && j + ahead + 16 <= end; ahead++) {
        const q = j + ahead;
        let k = table.head[hash(B, q) & table.mask];
        let tries = 0;
        while (k !== -1 && tries++ < 8) {
          const p = k * 4;
          if (A.compare(B, q, q + 16, p, p + 16) === 0) {
            let pp = p, qq = q;
            while (pp > 0 && qq > j && A[pp - 1] === B[qq - 1]) { pp--; qq--; }
            const n = match(pp, qq);
            if (n >= 16) {
              copy(pp, qq, n);
              j = qq + n;
              expected = pp + n;
              found = true;
              break;
            }
          }
          k = table.next[k];
        }
      }
      if (found) continue;
      j = Math.min(end, j + 4);
      continue;
    }
    if (best) {
      copy(bp, j, best);
      j += best;
      expected = bp + best;
    } else {
      j++;
    }
  }
  if (suffix) copy(A.length - suffix, end, suffix);
  if (literals < B.length) ops.push([0, literals, B.length - literals]);

  for (const [kind, p, n] of ops) {
    put(kind);
    if (kind === 1) { put(p); put(n); }
    else {
      put(n);
      flushMeta();
      parts.push(B.subarray(p, p + n));
    }
  }
  flushMeta();
  return Buffer.concat(parts);
}

function decodeDiff(A, input, expectedLength) {
  const out = Buffer.allocUnsafe(expectedLength);
  let p = 0, o = 0;
  const read = () => {
    let n = 0, scale = 1;
    for (let i = 0; i < 6; i++) {
      if (p >= input.length) invalid();
      const b = input[p++];
      n += (b & 127) * scale;
      if (!(b & 128)) return n;
      scale *= 128;
    }
    return invalid();
  };
  while (p < input.length) {
    const kind = read();
    if (kind === 1) {
      const start = read(), n = read();
      if (start + n > A.length || o + n > out.length) invalid();
      A.copy(out, o, start, start + n);
      o += n;
    } else if (kind === 0) {
      const n = read();
      if (p + n > input.length || o + n > out.length) invalid();
      input.copy(out, o, p, p + n);
      p += n; o += n;
    } else invalid();
  }
  if (o !== expectedLength) invalid();
  return out;
}

// Previous entries map each logical filename to a file in an independent pack.
export async function encodeDelta(group, previous, loadBase) {
  const bases = [];
  const baseIds = new Map();
  const files = [];
  const parts = [];
  let outputOffset = 0;
  let used = 0;
  for (const f of group) {
    const prev = previous.get(matchPath(f.path));
    let data = f.data;
    let base = Buffer.alloc(0);
    let bi = -1, bo = 0, bl = 0, gz = -1;
    if (prev) {
      const whole = await loadBase(prev.key);
      if (!uint(prev.offset) || !uint(prev.length) || prev.offset + prev.length > whole.length) invalid();
      base = whole.subarray(prev.offset, prev.offset + prev.length);
      if (f.path.endsWith('.gz')) {
        const currentGzip = unpackGzip(f.path, f.data);
        if (currentGzip && isGzip(base)) {
          try {
            base = gunzipSync(base, { maxOutputLength: MAX });
            data = currentGzip.raw;
            gz = currentGzip.level;
          } catch {
            base = whole.subarray(prev.offset, prev.offset + prev.length);
          }
        }
      }
      if (!baseIds.has(prev.key)) {
        baseIds.set(prev.key, bases.length);
        bases.push(prev.key);
      }
      bi = baseIds.get(prev.key);
      bo = prev.offset;
      bl = prev.length;
      used++;
    }
    const encoded = encodeDiff(base, data);
    files.push([outputOffset, f.data.length, bi, bo, bl, gz, encoded.length]);
    parts.push(encoded);
    outputOffset += f.data.length;
  }
  if (!used) return null;
  const raw = Buffer.concat(group.map(f => f.data));
  const header = Buffer.from(JSON.stringify({ version: 1, length: raw.length, digest: sha(raw), bases, files }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(header.length);
  return Buffer.concat([MAGIC, size, header, gzipSync(Buffer.concat(parts), { level: 3 })]);
}

export async function decodeDelta(bytes, loadBase) {
  const { header: h, payload } = parseDelta(bytes);
  const packed = gunzipSync(payload, { maxOutputLength: 2 * MAX });
  const out = Buffer.allocUnsafe(h.length);
  let p = 0;
  // Frequently a gzip file's base is reused; cache only within this decode.
  const inflated = new Map();
  for (const [offset, len, bi, bo, bl, gz, encoded] of h.files) {
    if (p + encoded > packed.length) invalid();
    let base = Buffer.alloc(0);
    if (bi !== -1) {
      const whole = await loadBase(h.bases[bi]);
      if (bo + bl > whole.length) invalid();
      base = whole.subarray(bo, bo + bl);
    }
    if (gz !== -1) {
      const k = `${bi}:${bo}:${bl}`;
      if (!inflated.has(k)) inflated.set(k, gunzipSync(base, { maxOutputLength: MAX }));
      base = inflated.get(k);
      // Decode gzip segments without an a-priori inflated length.
      const decoded = decodeDiffUnbounded(base, packed.subarray(p, p + encoded));
      const restored = compressGzip(decoded, gz);
      if (restored.length !== len) invalid();
      restored.copy(out, offset);
    } else {
      decodeDiff(base, packed.subarray(p, p + encoded), len).copy(out, offset);
    }
    p += encoded;
  }
  if (p !== packed.length || sha(out) !== h.digest) throw new Error('Delta storage verification failed');
  return out;
}

function decodeDiffUnbounded(A, input) {
  let p = 0, length = 0;
  const read = () => {
    let n = 0, scale = 1;
    for (let i = 0; i < 6; i++) {
      if (p >= input.length) invalid();
      const b = input[p++];
      n += (b & 127) * scale;
      if (!(b & 128)) return n;
      scale *= 128;
    }
    return invalid();
  };
  while (p < input.length) {
    const kind = read();
    if (kind === 1) { read(); length += read(); }
    else if (kind === 0) { const n = read(); p += n; length += n; }
    else invalid();
    if (p > input.length || length > MAX) invalid();
  }
  return decodeDiff(A, input, length);
}
