import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const js = read('public/listing.js');
const css = read('public/listing.css');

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
  assert.match(index, /<nav aria-label="Model torrents">/);
  assert.match(index, /<footer>/);
  assert.match(index, /<h1 id="results" tabindex="-1">/);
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
  for (const pre of pres) assert.match(pre, /tabindex="0"/);
  assert.match(docs, /:focus-visible \{ outline:3px solid var\(--gold\)/);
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
  assert.match(css, /\.donation \.copy \{ color:var\(--gold\); width:40px; min-height:40px \}/);
  assert.match(css, /\.watchToggle \{[^}]*min-height:40px/);
  assert.match(css, /summary \{ font-weight:600; padding-block:\.55rem; min-height:40px \}/);
  assert.match(css, /nav a \{[^}]*min-height:40px; min-width:40px/);
  assert.match(css, /#sourceNotice \{ display:inline-flex; align-items:center; min-height:40px \}/);
  assert.match(css, /\.empty button \{ margin-left:\.65rem; min-height:40px;/);
  assert.match(css, /\.torrent-head \.help-button \{ width:40px \}/);
  // min-height is ignored on inline boxes, so the model name links are inline-flex.
  assert.match(css, /\.disclose \{ display:inline-flex;/);
  assert.match(css, /\.pick \.identity \.disclose \{ display:inline-flex;/);
  assert.match(read('public/docs.html'), /id="copyAgents"[^>]*min-height:40px/);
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
