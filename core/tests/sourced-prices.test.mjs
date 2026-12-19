import test from 'node:test';
import assert from 'node:assert/strict';
import { sourcedPrice, NIGHTS_PER_MONTH, SOURCED_CONFIDENCE } from '../sourced-prices.js';

const NOW = '2026-12-19T00:00:00.000Z';
const A = { level: 'neighbourhood', place: 'Mar Vista', group: 'private rooms, 1 bedroom', listings: 14, p25: 100, median: 120, p75: 150, snapshot: '2026-09-14', caveat: 'not earnings', stay: 'short' };

test('nightly option: median listed price becomes the price input, middle half is the range, every adjustment is written out', () => {
  const s = sourcedPrice({ unit: 'night', categoryKey: 'private_room', stay: 'short' }, A, NOW);
  assert.equal(s.priceCents.value, 12000); assert.equal(s.priceCents.tag, 'estimated'); assert.equal(s.priceCents.confidence, SOURCED_CONFIDENCE.neighbourhood);
  assert.match(s.priceCents.source, /Inside Airbnb.*listed asking price/); assert.match(s.priceCents.note, /not earnings/);
  assert.deepEqual(s.range, { loCents: 10000, hiCents: 15000, unit: 'night' });
  assert.ok(s.adjustments.some((x) => /actually paid is not known/.test(x)));
  assert.ok(s.adjustments.some((x) => /Cleaning and service fees/.test(x)));
  assert.ok(!('unitsPerMonth' in s), 'occupancy is never set from this data');
});

test('area-wide figure gets the lower confidence and says it is area-wide', () => {
  const s = sourcedPrice({ unit: 'night', categoryKey: 'private_room', stay: 'short' }, { ...A, level: 'area', place: 'Los Angeles' }, NOW);
  assert.equal(s.priceCents.confidence, SOURCED_CONFIDENCE.area); assert.match(s.adjustments[0], /area-wide/);
});

test('30+ day stay: only from the monthly table, times 30 nights, labelled', () => {
  const m = { ...A, stay: 'monthly', monthlyCaveat: 'monthly' };
  assert.equal(sourcedPrice({ unit: 'month', categoryKey: 'entire_home', stay: 'mid' }, A, NOW), null, 'short-stay prices never price a 30+ day stay');
  assert.equal(sourcedPrice({ unit: 'night', categoryKey: 'entire_home', stay: 'short' }, m, NOW), null, 'monthly prices never price a nightly stay');
  const s = sourcedPrice({ unit: 'month', categoryKey: 'entire_home', stay: 'mid' }, m, NOW);
  assert.equal(s.priceCents.value, 120 * NIGHTS_PER_MONTH * 100); assert.equal(s.range.unit, 'month');
  assert.ok(s.adjustments.some((x) => /Times 30 nights/.test(x)));
  assert.equal(s.priceCents.confidence, SOURCED_CONFIDENCE.monthlyNeighbourhood);
});

test('a 12-month lease and missing data get no figure', () => {
  assert.equal(sourcedPrice({ unit: 'month', categoryKey: 'entire_home', stay: 'lease' }, { ...A, stay: 'monthly' }, NOW), null);
  assert.equal(sourcedPrice({ unit: 'night', categoryKey: 'entire_home', stay: 'short' }, null, NOW), null);
});
