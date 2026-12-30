// The headline note that most of a figure comes from all-of-Los-Angeles LISTINGS may name only ideas priced that way; the footer's storage
// line must be true for every market. Made-up parcels only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { priceInputs } from '../price-inputs.js';
import { legalIncomeView } from '../legal-income.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
// the page's own function, taken from its source (app.js needs a browser to import)
const areaWideNote = new Function('esc', `${/^function areaWideNote\([\s\S]*?^}/m.exec(read('../../estimate/app.js'))[0]}; return areaWideNote;`)((s) => String(s));

const NOW = '2026-12-29T00:00:00Z';
const A = (value, tag = 'measured') => ({ value, tag, source: 'test', confidence: 0.9 });
const house = (countyFips, county, city) => ({ history: {}, attributes: { jurisdiction: A({ country: 'US', state: 'CA', countyFips, county, city }), parcel_id: A('R123456'),
  property_type: A('single_family'), units: A(1), bedrooms: A(3), garage_present: A(true, 'owner-confirmed'), garage_area_sqft: A(400, 'owner-confirmed') } });
const SD = house('06073', 'San Diego County', 'San Diego'), LA = house('06037', 'Los Angeles County', 'Los Angeles');
const ROOM = { level: 'area', place: 'Los Angeles', group: 'private rooms', listings: 40, p25: 60, median: 80, p75: 100, snapshot: '2026-09-14', caveat: 'not earnings', stay: 'short' };
const viewOf = (profile, asking = null) => legalIncomeView(profile, { now: NOW, view: 'house', feasibility: priceInputs({ profile, now: NOW, view: 'house', asking }) }).main;
const note = (v, ids) => areaWideNote(v.estimates, ids, v.feasibility.assessments, 'x');
const rangeOf = (v, id) => v.feasibility.assessments.find((a) => a.id === id).figure.priceRange;

for (const [name, profile] of [['San Diego County', SD], ['Los Angeles County', LA]]) {
  test(`${name}: garage storage, priced from a self-storage comparison, is never said to be priced from listings`, () => {
    const v = viewOf(profile);
    assert.equal(rangeOf(v, 'garage_storage').kind, 'commercial');
    assert.ok(v.estimates.garage_storage.scenarios.baseline.grossCentsPerYear > 0);
    assert.equal(note(v, ['garage_storage']), '');
  });
}

test('Los Angeles: an idea priced from the area-wide listing cell keeps its note, byte for byte; garage storage beside it is not named', () => {
  const v = viewOf(LA, { short: { private_room: ROOM }, monthly: {} });
  assert.equal(rangeOf(v, 'private_room').level, 'area');
  assert.equal(note(v, ['private_room']), '<p class="small warn-line" id="x" data-area-share="100">Most of this figure (about 100%) comes from Private room, priced from listings across all of Los Angeles, not this neighbourhood: no nearby neighbourhood has 10 or more listings like this home. Its range is wider and its confidence lower.</p>');
  // a small garage beside it: counted in the total, not in the share and not named
  const small = viewOf({ history: {}, attributes: { ...LA.attributes, garage_area_sqft: A(40, 'owner-confirmed') } }, { short: { private_room: ROOM }, monthly: {} });
  const both = note(small, ['private_room', 'garage_storage']);
  assert.match(both, /comes from Private room, priced from listings/);
  assert.doesNotMatch(both, /Garage storage|data-area-share="100"/);
});

test('the footer names no market for the garage storage comparison', () => {
  const foot = /<p id="attribution">[^\n]*<\/p>/.exec(read('../../estimate/index.html'))[0];
  assert.ok(foot.includes('Garage storage comparison: Public Storage Form 10-K for 2025, same-store figures for the market named beside the price, from SEC EDGAR; a commercial comparison, not residential earnings.'));
  assert.doesNotMatch(foot, /Los Angeles same-store/);
});
