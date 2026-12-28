import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { worthSaving } from '../lib/worthsaving.mjs';
import { collect } from '../lib/import.mjs';

const PF_HTML = '<script src="/assets/WorthRescuingPage-abc.js"></script>';
const PF_BUNDLE = 'const y=["Org/HistoricOne"];const T=new Set([]);async function X(){}';
const AA_HTML = 'Intelligence Index v5.1</h1><script>self.__next_f.push([1,\\"initialModels\\":[{\\"name\\":\\"Top Model\\",\\"intelligenceIndex\\":52.4,\\"modelWeightsSourceUrl\\":\\"https://huggingface.co/Org/RankedOne\\"}]])</script>';

function makeLiveIo() {
  return {
    getText: async (url) => {
      if (url.endsWith('/worth-rescuing')) return PF_HTML;
      if (url.includes('WorthRescuingPage-abc.js')) return PF_BUNDLE;
      if (url.includes('artificialanalysis.ai')) return AA_HTML;
      return null;
    },
    getJSON: async (url) => {
      if (url.includes('unseeded-in-demand')) return { items: [{ repoId: 'Org/NeedsOne', leechers: 4 }] };
      if (url.includes('/api/torrents')) return { torrents: { 'Org/HistoricOne': { infohash: 'a'.repeat(40), magnet: 'magnet:?xt=urn:btih:' + 'a'.repeat(40), seeders: 3, leechers: 1 } } };
      if (url.includes('/api/models/cards')) return [{ id: 'Org/HistoricOne', downloads: 1200, sizeBytes: 5_000_000 }];
      return null;
    },
  };
}

function makeFailingIo() {
  return {
    getText: async () => { throw Error('upstream timeout'); },
    getJSON: async () => { throw Error('upstream timeout'); },
  };
}

test('worthSaving returns live state when Pirate Face and ranking feeds succeed', async () => {
  const t0 = 1_800_000_000_000;
  const live = await worthSaving({}, makeLiveIo(), () => t0);
  assert.equal(live.state, 'live');
  assert.equal(live.failed, false);
  assert.equal(live.retained, false);
  assert.equal(live.retainedAt, null);
  assert.equal(live.observedAt, t0);
  assert.equal(live.counts.historic, 1);
  assert.equal(live.counts.ranking, 1);
  assert.equal(live.counts.needs, 1);
  assert.equal(live.sectionsMeta.historic.state, 'live');
  assert.equal(live.sectionsMeta.ranking.state, 'live');
  assert.equal(live.sectionsMeta.needs.state, 'live');
});

test('worthSaving retains all three sections with explicit retainedAt and observedAt on upstream failure', async () => {
  const t0 = 1_800_000_000_000;
  const t1 = t0 + 3600_000;
  const live = await worthSaving({}, makeLiveIo(), () => t0);
  const retained = await worthSaving(live, makeFailingIo(), () => t1);
  assert.equal(retained.state, 'retained');
  assert.equal(retained.failed, true);
  assert.equal(retained.retained, true);
  assert.equal(retained.observedAt, t0);
  assert.equal(retained.retainedAt, t1);
  assert.equal(retained.fetchedAt, t0);
  assert.equal(retained.counts.historic, 1);
  assert.equal(retained.counts.ranking, 1);
  assert.equal(retained.counts.needs, 1);
  assert.equal(retained.sectionsMeta.ranking.state, 'retained');
  assert.equal(retained.sectionsMeta.ranking.observedAt, t0);
  assert.equal(retained.sectionsMeta.ranking.retainedAt, t1);
});

test('worthSaving reports explicit unavailable state when absent with no prior picks', async () => {
  const t0 = 1_800_000_000_000;
  const empty = await worthSaving({}, makeFailingIo(), () => t0);
  assert.equal(empty.state, 'unavailable');
  assert.equal(empty.failed, true);
  assert.equal(empty.retained, false);
  assert.equal(empty.retainedAt, null);
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.sectionsMeta.historic.state, 'unavailable');
});

test('renderWorth displays explicit unavailable state and timestamped retained banner', () => {
  const js = readFileSync(new URL('../public/listing.js', import.meta.url), 'utf8');
  const start = js.indexOf('function renderWorth()');
  const fn = js.slice(start, js.indexOf('// Licence and quant options', start));
  const run = (data) => {
    const out = { innerHTML: '' };
    const ctx = {
      data,
      el: () => out,
      esc: s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
      count: v => String(v ?? '–'),
      bytes: () => null,
      minutesAgo: ts => ts ? 'at-' + ts : 'unknown',
      copyButton: () => '<button>Copy</button>',
      openButton: () => '<a>Open</a>',
      voteCell: () => '',
      linkOrText: () => '',
      publisherMark: () => '',
      seedSignal: () => '',
    };
    vm.runInNewContext(fn + ';renderWorth();', ctx);
    return out.innerHTML;
  };

  const unavailHtml = run({
    sections: { historic: [], ranking: [], needs: [] },
    meta: { state: 'unavailable', failed: true, fetchedAt: null },
  });
  assert.match(unavailHtml, /Worth saving unavailable/);
  assert.match(unavailHtml, /does not invent replacement picks/);

  const retainedHtml = run({
    sections: { historic: [{ repo: 'Org/One', magnet: 'magnet:?xt=1' }], ranking: [], needs: [] },
    meta: {
      state: 'retained',
      retained: true,
      failed: true,
      observedAt: 1000,
      retainedAt: 2000,
      fetchedAt: 1000,
      sections: {
        historic: { state: 'retained', observedAt: 1000, retainedAt: 2000 },
        ranking: { state: 'unavailable', observedAt: null, retainedAt: null },
        needs: { state: 'unavailable', observedAt: null, retainedAt: null },
      },
    },
  });
  assert.match(retainedHtml, /Showing retained picks from Pirate Face/);
  assert.match(retainedHtml, /last observed at-1000, retained at-2000/);
  assert.match(retainedHtml, /currently unavailable from the upstream source/);
});

test('collect hardens partial-feed fallback with retainedAt while leaving other feeds intact', async () => {
  const t0 = 1_800_000_000_000;
  const t1 = t0 + 900_000;
  const goodPrev = {
    fetchedAt: t0,
    rows: [
      { site: 'openface', repo: 'Org/A', infohash: '1'.repeat(40) },
      { site: 'openface', repo: 'Org/B', infohash: '2'.repeat(40) },
    ],
  };
  const otherPrev = {
    fetchedAt: t0,
    rows: [{ site: 'nostrface', repo: 'Org/C', infohash: '3'.repeat(40) }],
  };

  const [failedFeed, healthyFeed] = await Promise.all([
    collect(goodPrev, async () => [], () => t1),
    collect(otherPrev, async () => [{ site: 'nostrface', repo: 'Org/C', infohash: '3'.repeat(40) }], () => t1),
  ]);

  assert.equal(failedFeed.failed, true);
  assert.equal(failedFeed.retainedAt, t1);
  assert.equal(failedFeed.fetchedAt, t0);
  assert.equal(failedFeed.rows.length, 2);
  assert.equal(failedFeed.failureReason, 'empty feed');

  assert.equal(healthyFeed.failed, undefined);
  assert.equal(healthyFeed.retainedAt, undefined);
  assert.equal(healthyFeed.fetchedAt, t1);
  assert.equal(healthyFeed.rows.length, 1);
});
