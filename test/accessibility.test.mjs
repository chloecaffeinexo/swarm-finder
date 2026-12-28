import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const js = read('public/listing.js');
const css = read('public/listing.css');

test('keyboard opening Filters moves to its fields and Escape returns to the button', () => {
  const start = js.indexOf("for (const id of ['toggleFilters','toggleTools'])");
  const end = js.indexOf("narrow.addEventListener('change',sizeControls)", start);
  assert.ok(start >= 0 && end > start);
  let focused = '';
  const field = { focus() { focused = 'field'; } };
  const panels = {
    filters: { hidden: true, querySelector() { return field; }, addEventListener(type, fn) { this[type] = fn; } },
    tools: { hidden: true, querySelector() { return null; }, addEventListener() {} },
  };
  const buttons = Object.fromEntries(['toggleFilters', 'toggleTools'].map(id => [id, {
    getAttribute() { return id === 'toggleFilters' ? 'filters' : 'tools'; },
    setAttribute(name, value) { this[name] = value; },
    focus() { focused = id; },
  }]));
  const document = { addEventListener(type, fn) { this[type] = fn; } };
  vm.runInNewContext(js.slice(start, end), { el: id => buttons[id] || panels[id], document });
  buttons.toggleFilters.onclick({ detail: 0 });
  assert.equal(focused, 'field');
  assert.equal(buttons.toggleFilters['aria-expanded'], 'true');
  document.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(panels.filters.hidden, true);
  assert.equal(buttons.toggleFilters['aria-expanded'], 'false');
  assert.equal(focused, 'toggleFilters');
  focused = '';
  buttons.toggleFilters.onclick({ detail: 1 });
  assert.equal(focused, '', 'mouse opening does not move focus');
  document.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(panels.filters.hidden, true, 'Escape also closes after mouse opening');
});

test('every public page has a language, one H1, a skip link and a main landmark', () => {
  for (const name of ['public/index.html', 'public/docs.html', 'public/privacy.html']) {
    const html = read(name);
    assert.match(html, /<html lang="en-AU"/, name + ' declares its language');
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, name + ' has one H1');
    assert.match(html, /<a (?:href="#(?:results|content)" class="skip"|class="skip" href="#content")>Skip to /, name + ' has a skip link');
    assert.match(html, /<main[\s>]/, name + ' has a main landmark');
  }
  const index = read('public/index.html');
  assert.match(index, /<header[\s>]/);
  assert.match(index, /<nav id="mainNav" aria-label="Model torrents">/);
  assert.match(index, /<footer>/);
  assert.match(index, /<h1>Find a model/);
  assert.match(index, /<h2 id="results" tabindex="-1">/);
});

test('related version groups on the model page sit directly under the H1 as H2', () => {
  assert.match(js, /<section><h2>'\+headings\[key\]/);
  assert.doesNotMatch(js, /<section><h3>'\+headings\[key\]/);
  assert.match(css, /\.related h2 \{/);
});

test('docs code blocks that scroll sideways can be reached by keyboard', () => {
  const docs = read('public/docs.html');
  const pres = docs.match(/<pre[^>]*>/g) || [];
  assert.ok(pres.length >= 6);
  for (const pre of pres) { assert.match(pre, /tabindex="0"/); assert.match(pre, /aria-label="[^"]+"/); }
  assert.match(docs, /<caption>Daily dump locations<\/caption>/);
  assert.match(docs, /<th scope="col">What<\/th>/);
  assert.match(docs, /:focus-visible \{ outline:3px solid var\(--gold\)/);
});

test('the decorative swarm remains available in high visibility and forced colours', () => {
  assert.doesNotMatch(css, /html\[data-theme="high-visibility"\]\.home #ornament\s*\{\s*display:\s*none/);
  assert.match(css, /@media\(forced-colors:active\)\s*\{\s*html\.home #ornament\s*\{\s*color:CanvasText/);
  assert.match(read('public/index.html'), /forced \? getComputedStyle\(canvas\)\.color/);
});

test('dismissing the site notice moves keyboard focus to the skip link', () => {
  const source = read('public/site-notice.js');
  assert.match(source, /notice\.contains\?\.\(document\.activeElement\)/);
  assert.match(source, /if \(hadFocus\) document\.querySelector\('\.skip'\)\?\.focus\(\)/);

  // Run the notice with a tiny DOM that records focus calls.
  let focused = null;
  const make = tag => ({
    tagName: tag, id: '', children: [], attributes: {}, textContent: '', parent: null, listeners: {},
    setAttribute(n, v) { this.attributes[n] = String(v); },
    append(...items) { this.children.push(...items); },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    contains(node) { return node === this || this.children.some(c => c.contains?.(node)); },
    focus() { focused = this; },
    after(other) { const i = this.parent.children.indexOf(this); other.parent = this.parent; this.parent.children.splice(i + 1, 0, other); },
    remove() { if (this.parent) { const i = this.parent.children.indexOf(this); if (i >= 0) this.parent.children.splice(i, 1); this.parent = null; } },
  });
  const root = make('html'); root.dataset = {};
  const skip = make('a'); skip.parent = root; root.children.push(skip);
  const document = {
    documentElement: root,
    activeElement: null,
    createElement: make,
    querySelector: sel => (sel === '.skip' ? skip : null),
    getElementById: () => null,
  };
  const config = { active: 'maintenance', messages: { maintenance: ['Maintenance is underway.', 'Some features may be unavailable.'] } };
  vm.runInNewContext(source.replace('/* notices.json */ null', () => JSON.stringify(config)), {
    document, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, Date, setTimeout, JSON,
  });
  const notice = root.children.find(c => c.id === 'site-notice');
  assert.ok(notice, 'notice rendered');
  const close = notice.children.find(c => c.tagName === 'button');
  assert.equal(close.attributes['aria-label'], 'Dismiss site notice');
  document.activeElement = close;
  close.listeners.click();
  assert.equal(root.children.includes(notice), false);
  assert.equal(focused, skip);
});

test('model page repaint restores focus to the control that held it', () => {
  const start = js.indexOf('const MODEL_FOCUSABLE=');
  const code = js.slice(start, js.indexOf('let modelItem;', start));
  // Minimal element model: a list of focusable controls inside #out.
  const make = (tag, dataset = {}, extra = {}) => {
    const node = { tagName: tag, dataset, textContent: extra.text || '', id: '', attrs: extra.attrs || {}, parentElement: extra.parent || null,
      getAttribute(n) { return this.attrs[n] ?? null; },
      closest() { return out; },
      focused: false,
      focus() { this.focused = true; document.activeElement = this; },
    };
    return node;
  };
  let controls = [];
  const out = { querySelectorAll: () => controls };
  const document = { body: {}, activeElement: null };
  const ctx = vm.createContext({ document, CSS: { escape: s => s } });
  vm.runInContext(code, ctx);

  const watch = make('BUTTON', { watch: 'org/model' });
  const helpA = make('BUTTON', { help: 'seeds' });
  const helpB = make('BUTTON', { help: 'seeds' });
  const copy = make('BUTTON', { copy: 'magnet:?xt=urn:btih:abc' });
  controls = [watch, helpA, helpB, copy];
  const key = vm.runInContext('modelFocusKey', ctx)(helpB);
  assert.equal(key.key, 'help:seeds');
  assert.equal(key.nth, 1);

  // Repaint: new nodes, same identities.
  const watch2 = make('BUTTON', { watch: 'org/model' });
  const helpA2 = make('BUTTON', { help: 'seeds' });
  const helpB2 = make('BUTTON', { help: 'seeds' });
  const copy2 = make('BUTTON', { copy: 'magnet:?xt=urn:btih:abc' });
  controls = [watch2, helpA2, helpB2, copy2];
  vm.runInContext('restoreModelFocus', ctx)(out, key);
  assert.equal(helpB2.focused, true, 'second seeds help button regains focus');
  assert.equal(helpA2.focused, false);

  const copyKey = vm.runInContext('modelFocusKey', ctx)(copy2);
  copy2.focused = false;
  vm.runInContext('restoreModelFocus', ctx)(out, copyKey);
  assert.equal(copy2.focused, true);

  // A disclosure summary is named by its disclosure key.
  const details = make('DETAILS', { disclosure: 'history' });
  const summary = make('SUMMARY', {}, { parent: details, text: 'History' });
  controls = [summary];
  assert.equal(vm.runInContext('modelFocusKey', ctx)(summary).key, 'summary:history');
  assert.equal(vm.runInContext('modelFocusKey', ctx)(null), null);
});

test('standalone controls keep a 40px touch target, and model links honour their minimum height', () => {
  assert.match(css, /\.source-table summary \{ padding:\.45rem 0; min-height:40px \}/);
  const donationCopy = css.match(/\.donation \.copy \{[^}]*min-height:\s*([0-9.]+)px[^}]*\}/);
  assert.ok(donationCopy, 'donation copy button declares a min-height');
  assert.ok(Number(donationCopy[1]) >= 44, 'donation copy button min-height is at least 44px, got ' + donationCopy[1]);
  const donationWidth = css.match(/\.donation \.copy \{[^}]*width:\s*([0-9.]+)px/);
  assert.ok(donationWidth && Number(donationWidth[1]) >= 44, 'donation copy button width is at least 44px');
  assert.match(css, /\.watchToggle \{[^}]*min-height:40px/);
  assert.match(css, /summary \{ font-weight:600; padding-block:\.55rem; min-height:40px \}/);
  assert.match(css, /nav a \{[^}]*min-height:40px; min-width:40px/);
  assert.match(css, /#sourceNotice \{ display:inline-flex; align-items:center; min-height:40px \}/);
  assert.match(css, /\.empty button \{ margin-left:\.65rem; min-height:40px;/);
  assert.match(css, /\.torrent-head \.help-button \{ width:40px \}/);
  // min-height is ignored on inline boxes, so the model name links are inline-flex.
  assert.match(css, /\.disclose \{ display:inline-flex;/);
  assert.match(css, /\.pick \.identity \.disclose \{ display:inline-flex;/);
  // The API copy button was raised to a 44px touch target. Parse the declared
  // minimum rather than requiring one literal, and reject anything below 44px.
  const copyAgents = read('public/docs.html').match(/id="copyAgents"[^>]*min-height:\s*([0-9.]+)(px|rem|em)/);
  assert.ok(copyAgents, 'API copy button declares a min-height');
  const copyAgentsPx = Number(copyAgents[1]) * (copyAgents[2] === 'px' ? 1 : 16);
  assert.ok(copyAgentsPx >= 44, 'API copy button min-height is at least 44px, got ' + copyAgents[1] + copyAgents[2]);
  assert.match(read('public/docs.html'), /nav a \{[^}]*min-width:40px/);
});

test('history sparkline is an image with a text alternative, and the gap legend is visible text', () => {
  assert.match(js, /<svg class="spark" viewBox="0 0 .*role="img" aria-label="Best known seeders per day over the last /);
  assert.match(js, /gaps mark missing days/);
  assert.match(js, /Gaps mark days with no observation \(unknown, not zero\)\./);
  assert.match(js, /role="group" aria-label="History window"/);
});

test('reduced motion is honoured on every page stylesheet', () => {
  for (const name of ['public/listing.css', 'public/docs.html', 'public/privacy.html']) {
    assert.match(read(name), /prefers-reduced-motion:\s*reduce/, name);
  }
});

test('every public page defaults to dark and offers dark, light and high-visibility theme choices', () => {
  for (const name of ['public/index.html', 'public/docs.html', 'public/privacy.html']) {
    const html = read(name);
    assert.match(html, /<html[^>]*data-theme="dark"/, name + ' defaults to dark');
    assert.match(html, /html\[data-theme="dark"\]/, name + ' keeps dark theme tokens');
    assert.match(html, /html\[data-theme="light"\]/, name + ' keeps light theme tokens');
    assert.match(html, /html\[data-theme="high-visibility"\]/, name + ' defines high-visibility theme tokens');
    assert.match(html, /role="group" aria-label="Theme"/, name + ' groups theme choices');
    assert.match(html, /data-theme-choice="dark"[^>]*aria-label="Dark theme"/, name + ' labels dark choice');
    assert.match(html, /data-theme-choice="light"[^>]*aria-label="Light theme"/, name + ' labels light choice');
    assert.match(html, /data-theme-choice="high-visibility"[^>]*aria-label="High visibility theme"/, name + ' labels high-visibility choice');
  }
  assert.match(read('public/listing.css'), /@media \(forced-colors:active\)[\s\S]*\.theme-opt\[aria-pressed="true"\]/);
  assert.match(read('public/static-nav.css'), /@media \(forced-colors:active\)[\s\S]*\.theme-opt\[aria-pressed="true"\]/);
});
