// Contrast audit for the Swarm Finder page.
//
//   npm run contrast
//
// Reads the two theme blocks out of public/index.html, composites translucent colours over
// the surface they sit on, and checks every pair the page actually uses against WCAG 2.1:
// 4.5:1 for normal text, 3:1 for large text and for the borders that identify a component.
// No dependencies, and no browser: the numbers come from the page's own tokens, so this can
// be run by anyone auditing the repository.
//
// Exits 1 if any check fails.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const pagePath = path.join(here, '..', 'public', 'index.html');
const html = readFileSync(pagePath, 'utf8');

const hexToRgb = (hex) => {
  const n = parseInt(hex.trim().slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
};
const rgbaToRgb = (value) => {
  const m = value.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const p = m[1].split(',').map((s) => parseFloat(s));
  return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
};
const over = (fg, bg) => ({
  r: fg.r * fg.a + bg.r * (1 - fg.a),
  g: fg.g * fg.a + bg.g * (1 - fg.a),
  b: fg.b * fg.a + bg.b * (1 - fg.a),
  a: 1,
});
const luminance = (c) => {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
};
const contrast = (a, b) => {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

// Pull `--token: value;` out of one theme block.
function tokens(theme) {
  const block = html.match(new RegExp(`html\\[data-theme="${theme}"\\]\\s*\\{([\\s\\S]*?)\\n\\s*\\}`));
  if (!block) throw new Error(`could not find the ${theme} theme block in public/index.html`);
  const out = {};
  for (const line of block[1].split('\n')) {
    const m = line.match(/--([a-z-]+):\s*([^;]+);/);
    if (!m) continue;
    const value = m[2].trim();
    out[m[1]] = value.startsWith('#') ? hexToRgb(value) : rgbaToRgb(value);
  }
  return out;
}

// Every pair the page renders. `large` follows WCAG: 24px and up, or 18.66px and up when bold.
const TEXT_PAIRS = [
  ...['healthy','partial','offline'].flatMap(state => ['paper','card'].map(bg =>
    ['status-'+state, bg, state+' source status', false])),
  ['fg', 'paper', 'body text', false],
  ['fg', 'card', 'text in cards and inputs', false],
  ['muted', 'paper', 'secondary text', false],
  ['muted', 'card', 'notes and placeholder text', false],
  ['gold', 'paper', 'links and labels', false],
  ['gold', 'card', 'labels on raised surfaces', false],
  ['alert', 'paper', 'not-seeded and endangered status', false],
  ['alert', 'card', 'alert status on raised surfaces', false],
  ['caution', 'paper', 'vulnerable swarm health', false],
  ['caution', 'card', 'vulnerable health on raised surfaces', false],
  ['on-gold', 'gold', 'primary button label', false],
  ['fg', 'paper', 'page heading', true],
];
// Borders that identify a component (a status chip), which need 3:1 as non-text contrast.
const NON_TEXT_PAIRS = [
  ['gold', 'paper', 'status chip border (on)'],
  ['alert', 'paper', 'status chip border (alert)'],
];

let failures = 0;
for (const theme of ['dark', 'light', 'high-visibility']) {
  const t = tokens(theme);
  console.log(`\n${theme.toUpperCase()} THEME  (from public/index.html)`);
  console.log('  text');
  for (const [fgName, bgName, label, large] of TEXT_PAIRS) {
    const fg = t[fgName], bg = t[bgName];
    if (!fg || !bg) continue;
    const ratio = contrast(fg.a < 1 ? over(fg, bg) : fg, bg);
    const need = large ? 3 : 4.5;
    const ok = ratio >= need;
    if (!ok) failures++;
    console.log(`    [${ok ? 'PASS' : 'FAIL'}] ${ratio.toFixed(2).padStart(5)}:1  need ${need}  ${label}`);
  }
  console.log('  non-text (borders that identify a component)');
  for (const [fgName, bgName, label] of NON_TEXT_PAIRS) {
    const fg = t[fgName], bg = t[bgName];
    if (!fg || !bg) continue;
    const ratio = contrast(fg.a < 1 ? over(fg, bg) : fg, bg);
    const ok = ratio >= 3;
    if (!ok) failures++;
    console.log(`    [${ok ? 'PASS' : 'FAIL'}] ${ratio.toFixed(2).padStart(5)}:1  need 3  ${label}`);
  }
}

console.log('\nNote: the page heading is filled with a cream-to-gold gradient (background-clip: text),');
console.log('so it is checked as cream on paper, which is its top half and its worst case.');
console.log('Hairline dividers use --line at low alpha and are decorative, so they are not gated here.');
console.log(failures ? `\n${failures} check(s) FAILED.` : '\nAll checks PASSED.');
process.exit(failures ? 1 : 0);
