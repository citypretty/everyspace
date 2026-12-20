import test from 'node:test';
import assert from 'node:assert/strict';
import { findLatestSnapshot, checkTable, summarize, dataUrl, MIN_LISTINGS } from '../../scripts/refresh-feature-values.mjs';
import { FEATURE_VALUES_LA } from './fixtures/feature-values-fictional.js'; // invented numbers; the real table is not in the repository

const copy = (x) => JSON.parse(JSON.stringify(x));

test('findLatestSnapshot: the newest Los Angeles date on the page; other cities, other files and impossible dates are ignored', () => {
  const html = `<a href="https://data.insideairbnb.com/united-states/ca/los-angeles/2026-06-03/data/listings.csv.gz">listings.csv.gz</a>
    <a href="https://data.insideairbnb.com/united-states/ca/los-angeles/2026-09-14/data/listings.csv.gz">listings.csv.gz</a>
    <a href="https://data.insideairbnb.com/united-states/ca/los-angeles/2026-12-01/visualisations/listings.csv">summary</a>
    <a href="https://data.insideairbnb.com/united-states/ca/san-francisco/2026-12-05/data/listings.csv.gz">sf</a>
    <a href="https://data.insideairbnb.com/united-states/ca/los-angeles/2026-13-45/data/listings.csv.gz">bad</a>`;
  assert.equal(findLatestSnapshot(html), '2026-09-14');
  for (const none of ['', '<p>nothing here</p>', null, undefined]) assert.equal(findLatestSnapshot(none), null);
  assert.equal(dataUrl('2026-09-14'), 'https://data.insideairbnb.com/united-states/ca/los-angeles/2026-09-14/data/listings.csv.gz');
});

test('checkTable: the same table again raises nothing', () => {
  assert.deepEqual(checkTable(FEATURE_VALUES_LA, copy(FEATURE_VALUES_LA)), []);
  assert.deepEqual(checkTable(null, copy(FEATURE_VALUES_LA)), [], 'a first build has nothing to be compared with');
});

test('checkTable stops a table with too few listings, a clear figure that jumped or vanished, or noise too high', () => {
  const few = copy(FEATURE_VALUES_LA); few.listingsUsed = MIN_LISTINGS - 1;
  assert.match(checkTable(FEATURE_VALUES_LA, few).join('\n'), /only 19999 usable listings/);

  const jump = copy(FEATURE_VALUES_LA); jump.kinds.house.bands['3'].features.private_pool.share.estimate += 0.11;
  assert.match(checkTable(FEATURE_VALUES_LA, jump).join('\n'), /Private pool, houses, 3 bedrooms moved from 24.6% to 35.6%, more than 10 points/);
  const nudge = copy(FEATURE_VALUES_LA); nudge.kinds.house.bands['3'].features.private_pool.share.estimate += 0.09;
  assert.deepEqual(checkTable(FEATURE_VALUES_LA, nudge), [], 'nine points is within what a new quarter can do');

  const gone = copy(FEATURE_VALUES_LA); delete gone.kinds.house.bands['3'].features.private_pool;
  assert.match(checkTable(FEATURE_VALUES_LA, gone).join('\n'), /Private pool, houses, 3 bedrooms was clear at 24.6% and now has no figure/);

  const unclearMoved = copy(FEATURE_VALUES_LA); unclearMoved.kinds.house.bands['3'].features.hot_tub.share.estimate += 0.2;
  assert.deepEqual(checkTable(FEATURE_VALUES_LA, unclearMoved), [], 'only figures that were clear, and so shown, are guarded');

  const noisy = copy(FEATURE_VALUES_LA); noisy.kinds.house.bands['3'].noise = 0.12;
  assert.match(checkTable(FEATURE_VALUES_LA, noisy).join('\n'), /placebo noise for house 3 is 0\.12 log points/);
});

test('summarize: a before/after row for every figure that is clear in either table, and the problems when there are any', () => {
  const next = copy(FEATURE_VALUES_LA); next.snapshot = '2026-12-10'; next.kinds.house.bands['3'].features.private_pool.share.estimate = 0.25;
  const text = summarize(FEATURE_VALUES_LA, next);
  assert.match(text, /snapshot of 2026-12-10 \(was 2000-01-01\)/);
  assert.match(text, /\| Private pool, houses, 3 bedrooms \| 24.6% \(15.4% to 34.5%\) \| 25\.0% \(15.4% to 34.5%\) \|/);
  assert.doesNotMatch(text, /Hot tub, houses, 3 bedrooms/, 'a figure that is clear in neither table is not listed');
  assert.doesNotMatch(text, /Not applied/);
  assert.match(summarize(FEATURE_VALUES_LA, next, ['something is off']), /\*\*Not applied\. A person must look first:\*\*\n- something is off/);
});
