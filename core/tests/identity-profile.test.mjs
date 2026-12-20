// core/identity-profile.js: fictional fixtures only.
import test from 'node:test';
import assert from 'node:assert/strict';

test('unitOfBuildingRecord (review #1): a whole-building record\'s totals are not the unit\'s; a unit\'s own record and the owner\'s numbers stay', async () => {
  const { unitOfBuildingRecord } = await import('../identity-profile.js');
  const m = (v, tag = 'measured') => ({ value: v, tag, confidence: 0.9, source: 'Fixture county', retrievedAt: '2026-12-19T00:00:00Z' });
  const bldg = { units: m(8), living_area_sqft: m(7200), bedrooms: m(12), bathrooms: m(8) };
  const out = unitOfBuildingRecord({ attributes: { ...bldg } }, bldg);
  for (const k of ['living_area_sqft', 'bedrooms', 'bathrooms']) { assert.equal(out.attributes[k].tag, 'unavailable', k); assert.match(out.attributes[k].note, /whole 8-unit building/); }
  const own = { complex_unit_count: m(12), unit_label: m('18'), living_area_sqft: m(980), bedrooms: m(1) };
  assert.equal(unitOfBuildingRecord({ attributes: { ...own } }, own).attributes.living_area_sqft.value, 980, 'a unit record is the unit');
  const typed = unitOfBuildingRecord({ attributes: { ...bldg, bedrooms: m(2, 'owner-confirmed') } }, bldg);
  assert.equal(typed.attributes.bedrooms.value, 2, 'the owner\'s own number stays');
  const house = { units: m(1), living_area_sqft: m(1500) };
  assert.equal(unitOfBuildingRecord({ attributes: { ...house } }, house).attributes.living_area_sqft.value, 1500);
});
