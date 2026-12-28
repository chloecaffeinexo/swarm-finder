// How well a repository id answers the query. Used to rank candidates before any
// per-repo network call, so a popular name does not spend its budget on loose matches.
export function relevance(repoId, query) {
  const r = String(repoId || '').toLowerCase();
  const n = String(query || '').toLowerCase();
  if (!r || !n) return 0;
  if (r === n) return 100;
  const tail = r.split('/').pop();
  if (tail === n) return 90;
  if (tail.startsWith(n)) return 70;
  if (tail.includes(n)) return 50;
  if (r.includes(n)) return 30;
  const toks = tokens(query);
  if (toks.length && toks.every((t) => tokenIn(r, t))) return 20;
  return 10;
}

// A query like "qwen next" is two tokens, not one string. Sites index names differently
// and Pirate Face's own search returns nothing at all for a query with a space in it, so
// every source matches on all tokens appearing anywhere in the name, in any order.
// Underscores are not separators, so a quantisation name stays one token ("q4_k_m"), and a
// bare number matches only as a complete number: "3" matches qwen3 but never qwen4 or 35b,
// which is what keeps generations apart (measured 18 December 2026, "qwen 3" matched Qwen4
// and "Q4_K_M" matched Q4_K_S under the old substring rule).
export function tokens(query) {
  return String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 1 || /^[0-9]$/.test(t));
}

// A number token matches only as a generation-style number: at the end of a word
// ("qwen3", "t5"), as the whole word ("3.8" splits into "3" and "8"), or opening a MoE
// size ("8x7b"). It never matches inside "35b" or "a3b", which is what keeps
// "qwen 3" off Qwen4-35B-A3B and lets it find Qwen3.
function numericTokenIn(name, t) {
  const words = name.split(/[^a-z0-9_]+/).filter(Boolean);
  return words.some((w) => {
    if (w.startsWith(t + 'x')) return true;
    if (/^v[0-9]+$/.test(w)) return false;      // "v3" is a version tag, not a generation
    if (!w.endsWith(t)) return false;
    const cut = w.length - t.length;
    if (cut === 0) return true;
    return !/[0-9]/.test(w[cut - 1]);
  });
}

function tokenIn(name, t) {
  if (/^[0-9]+$/.test(t)) return numericTokenIn(name, t);
  // The name is also matched with its underscores removed, so a query typed
  // without separators ("q4km", "mistral7b") still finds "Q4_K_M" and
  // "Mistral_7B". Measured 22 December 2026: this is the most common miss in
  // the deferred-suggestions list, because quant tags are the one place the
  // catalogue's names pack separators into a single token.
  return name.includes(t) || name.replace(/_/g, '').includes(t);
}

function tokenMatch(name, query) {
  const toks = tokens(query);
  return toks.length > 0 && toks.every((t) => tokenIn(name, t));
}

export function matches(name, query) {
  const n = String(name || '').toLowerCase();
  if (!n) return false;
  const whole = String(query || '').toLowerCase().trim();
  if (whole && n.includes(whole)) return true;
  return tokenMatch(n, query);
}

// The widest term to try when a whole multi-word query matches nothing upstream.
export function widestToken(query) {
  const toks = tokens(query).slice().sort((a, b) => b.length - a.length);
  return toks.length ? toks[0] : String(query || '').trim();
}
