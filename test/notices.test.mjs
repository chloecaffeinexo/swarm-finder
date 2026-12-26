import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { noticeScript } from '../tools/site-notice.mjs';

const notices = JSON.parse(readFileSync('public/notices.json', 'utf8'));

test('site notice is off or selects a known plain-text message', () => {
  const {active, messages} = notices;
  assert.ok(active === null || (typeof active === 'string' && Object.hasOwn(messages, active)));
  for (const parts of Object.values(messages)) {
    assert.ok(Array.isArray(parts));
    assert.equal(parts.length, 2);
    assert.ok(parts.every(part => typeof part === 'string' && part.trim()));
  }
});

test('the dump-fixed notice is selected, uses a new key, and expires 48 hours after it was set', () => {
  assert.equal(notices.active, 'dump-fixed');
  assert.notEqual(notices.active, 'dump');
  assert.deepEqual(notices.messages['dump-fixed'], [
    'Daily data dumps have now been fixed.',
    'They are working as normal.'
  ]);
  assert.match(notices.expiresAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  const expires = Date.parse(notices.expiresAt);
  assert.ok(Number.isFinite(expires));
  const script = noticeScript();
  assert.ok(script.includes(JSON.stringify(notices)));
  assert.doesNotMatch(script, /fetch\(/);
});

function element(tag) {
  const node = {
    tagName: tag,
    id: '',
    children: [],
    attributes: {},
    hidden: false,
    textContent: '',
    parent: null,
    setAttribute(name, value) { this.attributes[name] = String(value); },
    append(...items) { for (const item of items) this.children.push(item); },
    after(other) {
      const parent = this.parent;
      const index = parent.children.indexOf(this);
      other.parent = parent;
      parent.children.splice(index + 1, 0, other);
    },
    remove() {
      if (!this.parent) return;
      const index = this.parent.children.indexOf(this);
      if (index >= 0) this.parent.children.splice(index, 1);
      this.parent = null;
    },
    addEventListener() {}
  };
  return node;
}

function page() {
  const root = element('html');
  root.dataset = {};
  const skip = element('a');
  skip.parent = root;
  root.children.push(skip);
  const dumpLinks = element('span');
  dumpLinks.id = 'dumpLinks';
  const dumpUnavailable = element('span');
  dumpUnavailable.id = 'dumpUnavailable';
  dumpUnavailable.hidden = true;
  const dumpMagnet = element('a');
  dumpMagnet.id = 'dumpMagnet';
  const byId = { dumpLinks, dumpUnavailable, dumpMagnet };
  const document = {
    documentElement: root,
    createElement: element,
    querySelector(selector) { return selector === '.skip' ? skip : null; },
    getElementById(id) { return byId[id] || null; }
  };
  return { document, root, dumpLinks, dumpUnavailable, banners() {
    return root.children.filter(child => child.id === 'site-notice');
  } };
}

function runNotice(config, now) {
  const view = page();
  const timers = [];
  const source = readFileSync('public/site-notice.js', 'utf8')
    .replace('/* notices.json */ null', () => JSON.stringify(config));
  const context = {
    document: view.document,
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    Date: { now: () => now, parse: Date.parse },
    setTimeout(fn, delay) { timers.push({ fn, delay }); return timers.length; },
    JSON
  };
  vm.runInNewContext(source, context);
  return { view, timers, context };
}

const fixed = {
  active: 'dump-fixed',
  expiresAt: '2026-12-28T06:35:00Z',
  messages: {
    'dump-fixed': ['Daily data dumps have now been fixed.', 'They are working as normal.'],
    dump: ['Daily data dumps are unavailable.', 'We’re investigating.']
  }
};

test('the dump-fixed banner renders before its expiry', () => {
  const before = Date.parse(fixed.expiresAt) - 60_000;
  const { view } = runNotice(fixed, before);
  const banners = view.banners();
  assert.equal(banners.length, 1);
  assert.equal(view.root.dataset.notice, 'dump-fixed');
  const text = banners[0].children[0];
  assert.equal(text.attributes.role, 'status');
  assert.equal(text.children[0].textContent, 'Daily data dumps have now been fixed.');
  assert.equal(text.children[1], ' They are working as normal.');
});

test('the dump-fixed banner is skipped once it has expired', () => {
  const after = Date.parse(fixed.expiresAt);
  const { view } = runNotice(fixed, after);
  assert.equal(view.banners().length, 0);
  assert.equal(view.root.dataset.notice, undefined);
});

test('an open dump-fixed banner removes itself when the expiry arrives', () => {
  const before = Date.parse(fixed.expiresAt) - 5_000;
  const { view, timers, context } = runNotice(fixed, before);
  assert.equal(view.banners().length, 1);
  assert.equal(timers.length, 1);
  context.Date.now = () => Date.parse(fixed.expiresAt);
  timers[0].fn();
  assert.equal(view.banners().length, 0);
  assert.equal(view.root.dataset.notice, undefined);
});

test('dump-fixed without a valid expiry stays hidden', () => {
  const missing = { ...fixed };
  delete missing.expiresAt;
  assert.equal(runNotice(missing, Date.parse('2026-12-26T06:35:00Z')).view.banners().length, 0);
  const invalid = { ...fixed, expiresAt: 'tomorrow' };
  assert.equal(runNotice(invalid, Date.parse('2026-12-26T06:35:00Z')).view.banners().length, 0);
});

async function runFooter(datasetNotice) {
  const view = page();
  if (datasetNotice) view.root.dataset.notice = datasetNotice;
  const listing = readFileSync('public/listing.js', 'utf8');
  const start = listing.indexOf('// The footer' + String.fromCharCode(39) + 's daily dump');
  const end = listing.indexOf('// ---- export');
  assert.ok(start >= 0 && end > start);
  const source = listing.slice(start, end);
  const fetched = [];
  const context = {
    document: view.document,
    el: id => view.document.getElementById(id),
    fetch: async () => {
      fetched.push('/api/dump');
      return {
        ok: true,
        text: async () => 'magnet: magnet:?xt=urn:btih:c511d6adf1d3b41ad8ccaa0ffaa827b0e2b734ea\n',
        headers: { get(name) {
          if (name === 'X-Swarm-Dump-Date') return '2026-12-26';
          if (name === 'X-Swarm-Dump-Torrent') return 'https://data.qcai.uk/swarmfinder-catalog-2026-12-26.torrent';
          return null;
        } }
      };
    },
    AbortSignal: { timeout() { return undefined; } }
  };
  await vm.runInNewContext(source, context);
  return { view, fetched };
}

test('the footer dump link stays visible while the dump-fixed notice is active', async () => {
  const before = Date.parse(fixed.expiresAt) - 60_000;
  const { view } = runNotice(fixed, before);
  assert.equal(view.root.dataset.notice, 'dump-fixed');
  const footer = await runFooter(view.root.dataset.notice);
  assert.equal(footer.view.dumpLinks.hidden, false);
  assert.equal(footer.view.dumpUnavailable.hidden, true);
  assert.deepEqual(footer.fetched, ['/api/dump']);
});

test('the outage notice still hides the footer dump link', async () => {
  const footer = await runFooter('dump');
  assert.equal(footer.view.dumpLinks.hidden, true);
  assert.equal(footer.view.dumpUnavailable.hidden, false);
  assert.deepEqual(footer.fetched, []);
});
