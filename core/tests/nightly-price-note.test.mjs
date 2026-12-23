import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultInputs, withOverrides, estimateOpportunity, NO_NIGHTLY_DATA_NOTE, NO_RENT_NOTE } from '../revenue.js';

// A built-in nightly starting price must say it is not based on local data, beside the number. The note follows the price's own
// provenance (the built-in default, unit 'night'); anything else keeps its own wording.
const NOTE = "This nightly rate is a built-in starting estimate. It isn't based on local rate data. Enter your own rate or the rate for a comparable property.";
const OLD = 'Replace it with your own number if you know it';
const NOW = '2026-01-01T00:00:00Z';
const opp = (categoryKey, unit, extra = {}) => ({ id: `${categoryKey}-${unit}`, categoryKey, unit, ...extra });

test('the note text is exactly the agreed words', () => {
  assert.equal(NO_NIGHTLY_DATA_NOTE, NOTE);
});

for (const categoryKey of ['entire_home', 'private_room', 'adu', 'apartment_unit']) {
  test(`${categoryKey}: the built-in nightly default exists, is a default, and carries the note`, () => {
    const p = defaultInputs(opp(categoryKey, 'night'), null).priceCents;
    assert.equal(p.tag, 'estimated', `${categoryKey} has a built-in nightly price`);
    assert.equal(p.source, 'Default assumption — not from local data');
    assert.equal(p.note, NOTE);
  });
}

test('a non-nightly built-in default keeps the old wording exactly (never "nightly" on another unit)', () => {
  for (const [categoryKey, unit] of [['pool', 'hour'], ['parking_spot', 'day']]) {
    const p = defaultInputs(opp(categoryKey, unit), null).priceCents;
    assert.equal(p.tag, 'estimated', `${categoryKey}/${unit} has a default`);
    assert.equal(p.note, OLD, `${categoryKey}/${unit}`);
  }
});

test('a month-long stay and a lease get the rent note, not the nightly one', () => {
  for (const stay of ['mid', 'lease']) {
    const p = defaultInputs(opp('entire_home', 'month', { stay }), null).priceCents;
    assert.equal(p.tag, 'unavailable', stay);
    assert.equal(p.note, NO_RENT_NOTE, stay);
  }
});

test('an owner-entered price carries no note, in the inputs or in the estimate', () => {
  const o = opp('private_room', 'night');
  const inputs = withOverrides(defaultInputs(o, null), { priceCents: 15000 }, NOW);
  assert.equal(inputs.priceCents.tag, 'owner-confirmed');
  assert.notEqual(inputs.priceCents.note, NOTE);
  assert.doesNotMatch(JSON.stringify(inputs.priceCents), /built-in starting estimate/);
  const est = estimateOpportunity(o, inputs);
  assert.doesNotMatch(JSON.stringify(est.inputs.priceCents), /built-in starting estimate/);
});

test('a sourced price that replaces the default replaces the whole object, so no note survives', () => {
  const o = opp('entire_home', 'night');
  const sourced = { value: 20000, unit: 'cents', tag: 'estimated', confidence: 0.3, source: 'A fictional listing source', sourceUrl: 'https://example.test/', retrievedAt: NOW, method: 'median', note: 'A listed asking price, not earnings.' };
  const inputs = { ...defaultInputs(o, null), priceCents: sourced };
  assert.equal(inputs.priceCents.note, 'A listed asking price, not earnings.');
  assert.doesNotMatch(JSON.stringify(estimateOpportunity(o, inputs).inputs.priceCents), /built-in starting estimate/);
});
