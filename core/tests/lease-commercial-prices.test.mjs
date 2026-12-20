// 12-month lease from HUD FMR (area-level) and the garage-storage commercial comparison. Fictional profiles only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leasePrice, leaseBedrooms } from '../lease-prices.js';
import { HUD_FMR_LA } from '../data/hud-fmr-la.js';
import { commercialPrice, PUBLIC_STORAGE_LA_2025, PRICE_SOURCE_STATUS } from '../commercial-prices.js';
import { identityAttributes } from '../identity-profile.js';

const A = (v, tag = 'measured') => ({ value: v, tag, source: 'test', confidence: 0.9 });
const prof = (attrs) => ({ attributes: attrs, history: {} });
const lease = (categoryKey) => ({ categoryKey, stay: 'lease', unit: 'month' });
const NOW = '2026-12-19T00:00:00Z';

test('lease: the house record bedrooms pick the HUD row; labelled area-level; no range invented', () => {
  const p = leasePrice(lease('entire_home'), prof({ bedrooms: A(3), units: A(1) }), NOW);
  assert.equal(p.priceCents.value, HUD_FMR_LA.monthlyDollars[3] * 100);
  assert.equal(p.kind, 'area-rent');
  assert.equal(p.range, null);
  assert.match(p.caveats.join(' '), /not a prediction for this home/);
  assert.match(p.priceCents.source, /public domain/);
});

test('lease: no figure for a room, for 5+ bedrooms, for a building total, or with no bedrooms', () => {
  assert.equal(leasePrice(lease('private_room'), prof({ bedrooms: A(3), units: A(1) }), NOW), null);
  assert.equal(leasePrice(lease('entire_home'), prof({ bedrooms: A(5), units: A(1) }), NOW), null);
  assert.equal(leasePrice(lease('entire_home'), prof({ bedrooms: A(40), units: A(34) }), NOW), null);
  assert.equal(leasePrice(lease('entire_home'), prof({ units: A(1) }), NOW), null);
  assert.equal(leasePrice({ categoryKey: 'entire_home', stay: 'mid', unit: 'month' }, prof({ bedrooms: A(2) }), NOW), null);
});

test('lease: one unit uses only the owner\'s own bedrooms; an ADU uses its own record', () => {
  assert.equal(leasePrice(lease('apartment_unit'), prof({ bedrooms: A(40), units: A(34) }), NOW, { view: 'condo' }), null);
  const u = leasePrice(lease('apartment_unit'), prof({ bedrooms: A(1, 'owner-confirmed'), units: A(34) }), NOW, { view: 'condo' });
  assert.equal(u.priceCents.value, HUD_FMR_LA.monthlyDollars[1] * 100);
  assert.deepEqual(leaseBedrooms(lease('adu'), prof({ adu_bedrooms: A(0, 'estimated') })), { beds: 0, from: 'the county record of the second home' });
  assert.equal(leasePrice(lease('adu'), prof({ adu_bedrooms: A(0, 'estimated') }), NOW).priceCents.value, HUD_FMR_LA.monthlyDollars[0] * 100);
});

test('garage storage: priced by the square foot from the SEC-filed Los Angeles figures, with the published range; no area, no price', () => {
  const o = { categoryKey: 'garage_storage', unit: 'month' };
  const p = commercialPrice(o, prof({ garage_area_sqft: A(200, 'owner-confirmed') }), NOW);
  assert.equal(p.kind, 'commercial');
  assert.equal(p.priceCents.value, Math.round(PUBLIC_STORAGE_LA_2025.realizedRentPerOccupiedSqftYear / 12 * 200 * 100));
  assert.equal(p.range.loCents, Math.round(PUBLIC_STORAGE_LA_2025.realizedRentPerAvailableSqftYear / 12 * 200 * 100));
  assert.match(p.priceCents.note, /not residential earnings/);
  assert.equal(commercialPrice(o, prof({}), NOW), null);
  assert.equal(commercialPrice(o, prof({ garage_area_sqft: A(200) }), NOW, { view: 'condo' }), null);
  assert.equal(commercialPrice({ categoryKey: 'parking_spot', unit: 'month' }, prof({ garage_area_sqft: A(200) }), NOW), null);
  assert.match(PRICE_SOURCE_STATUS.ev_charging, /no reusable local price source found/);
});

test('identity attributes: rules city, hidden key, possible ADU only from a second record', () => {
  const property = { key: 'lac-ain:9990001002', parcelId: '9990001002', jurisdiction: { city: 'Los Angeles', unincorporated: false, postalCity: 'Seaside' },
    characteristics: { secondDwelling: { value: { record: 2, livingAreaSqft: 450, bedrooms: 1, yearBuilt: 2021, mainSqft: 1600 } } } };
  const a = identityAttributes(property, NOW);
  assert.equal(a.jurisdiction.value.city, 'Los Angeles');
  assert.equal(a.jurisdiction.value.postalCity, 'Seaside');
  assert.equal(a.property_key.hidden, true);
  assert.equal(a.adu_present.tag, 'estimated');
  assert.ok(a.adu_present.confidence < 0.5);
  assert.equal(a.adu_bedrooms.value, 1);
  const b = identityAttributes({ ...property, jurisdiction: { city: null, unincorporated: true }, characteristics: { secondDwelling: { value: null } } }, NOW);
  assert.equal(b.jurisdiction.value.unincorporated, true);
  assert.equal(b.adu_present, undefined);
});

test('garage storage by the week: the monthly figure spread over 52/12 weeks', () => {
  const p = commercialPrice({ categoryKey: 'garage_storage', unit: 'week' }, prof({ garage_area_sqft: A(100, 'owner-confirmed') }), NOW);
  assert.equal(p.priceCents.value, Math.round(PUBLIC_STORAGE_LA_2025.realizedRentPerOccupiedSqftYear / 12 * 100 * 12 / 52 * 100));
  assert.equal(p.range.unit, 'week');
});
