// 12-month lease from HUD FMR (area-level) and the garage-storage commercial comparison. Fictional profiles only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leasePrice, leaseBedrooms } from '../lease-prices.js';
import { HUD_FMR_LA } from '../data/hud-fmr-la.js';
import { commercialPrice, PUBLIC_STORAGE_LA_2025, PRICE_SOURCE_STATUS } from '../commercial-prices.js';
import { identityAttributes } from '../identity-profile.js';

const A = (v, tag = 'measured') => ({ value: v, tag, source: 'test', confidence: 0.9 });
// every profile here is a parcel in Los Angeles County unless a test says otherwise (review #9: the LA figures apply only there)
const LA_PARCEL = { jurisdiction: A({ country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' }), parcel_id: A('9990-001-001') };
const prof = (attrs) => ({ attributes: { ...LA_PARCEL, ...attrs }, history: {} });
const bare = (attrs) => ({ attributes: attrs, history: {} });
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

test('garage storage: priced by the square foot from the SEC-filed Los Angeles figures, with a yearly ceiling; no area, no price', () => {
  const o = { categoryKey: 'garage_storage', unit: 'month' };
  const p = commercialPrice(o, prof({ garage_area_sqft: A(200, 'owner-confirmed') }), NOW);
  assert.equal(p.kind, 'commercial');
  assert.equal(p.priceCents.value, Math.round(PUBLIC_STORAGE_LA_2025.realizedRentPerOccupiedSqftYear / 12 * 200 * 100));
  // one price (when rented); the per-available figure already counts vacancy, so it is no lower price (review #14); a yearly ceiling instead
  assert.equal(p.range, null);
  assert.equal(p.maxGrossCentsPerYear, Math.round(PUBLIC_STORAGE_LA_2025.realizedRentPerOccupiedSqftYear * 200 * 100));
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
  assert.equal(p.maxGrossCentsPerYear, Math.round(PUBLIC_STORAGE_LA_2025.realizedRentPerOccupiedSqftYear * 100 * 100));
});

test('a house with a possible ADU on the record: one main home, the ADU waits for the owner, no second "apartment"', async () => {
  const { physicalFit, assumptionsWith, unitCount, isMultiUnit } = await import('../feasibility.js');
  const { legalIncomeView } = await import('../legal-income.js');
  const LA = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' };
  const base = { jurisdiction: A(LA), property_type: A('single_family', 'estimated'), units: A(2), bedrooms: A(3), adu_area_sqft: A(442, 'estimated') };
  const possible = prof({ ...base, adu_present: A(true, 'estimated') });
  assert.equal(unitCount(possible), 1);
  assert.equal(isMultiUnit(possible), false);
  const fit = physicalFit({ categoryKey: 'adu' }, possible, assumptionsWith());
  assert.equal(fit.status, 'not_known');
  assert.match(fit.text, /possible second home of 442 sq ft/);
  assert.equal(physicalFit({ categoryKey: 'adu' }, prof({ ...base, adu_present: A(true, 'owner-confirmed') }), assumptionsWith()).status, 'fits');
  const v = legalIncomeView(possible, { now: NOW, view: 'house', feasibility: {} });
  const ids = v.main.feasibility.assessments.map((a) => a.id);
  assert.ok(!ids.includes('apartment_unit'));
  assert.ok(ids.includes('entire_home'));
  assert.ok(ids.includes('adu'));
  // a duplex (no ADU flag) stays a two-home building
  const duplex = prof({ ...base, property_type: A('multi_family') });
  assert.equal(isMultiUnit(duplex), true);
});

test('a house with its ADU: the main home\'s bedrooms are the record total less the ADU\'s, for rooms and the lease', async () => {
  const { physicalFit, assumptionsWith, mainHomeBedrooms } = await import('../feasibility.js');
  const p = prof({ property_type: A('single_family', 'estimated'), units: A(2), bedrooms: A(3), adu_present: A(true, 'estimated'), adu_bedrooms: A(1, 'estimated') });
  assert.equal(mainHomeBedrooms(p).beds, 2);
  assert.match(physicalFit({ categoryKey: 'private_room' }, p, assumptionsWith()).facts.join(' '), /main home: 2/);
  assert.equal(leasePrice(lease('entire_home'), p, NOW).priceCents.value, HUD_FMR_LA.monthlyDollars[2] * 100);
  assert.equal(leasePrice(lease('adu'), p, NOW).priceCents.value, HUD_FMR_LA.monthlyDollars[1] * 100);
});

test('identity: the lot area is the resolver\'s stored outline area; not set for a condominium unit', () => {
  const base = { key: 'lac-ain:9990001003', parcelId: '9990001003', jurisdiction: { city: 'Los Angeles' }, characteristics: { lotAreaSqft: { value: 7330 }, secondDwelling: { value: null } } };
  assert.equal(identityAttributes(base, NOW).lot_area_sqft.value, 7330);
  assert.equal(identityAttributes({ ...base, unit: '4' }, NOW).lot_area_sqft, undefined);
});

// ---- outside review findings #9 and #10: written to fail before the fix -----------------------------------------------------------------

test('#9 the Los Angeles HUD rent and storage comparison are never used outside a Los Angeles County parcel', () => {
  const portland = { jurisdiction: A({ country: 'US', state: 'OR', countyFips: '41051', county: 'Multnomah County', city: 'Portland' }), parcel_id: A('R123456') };
  const attrs = { bedrooms: A(2), units: A(1), garage_area_sqft: A(200, 'owner-confirmed') };
  assert.equal(leasePrice(lease('entire_home'), bare({ ...portland, ...attrs }), NOW), null);
  // storage in Portland's county: that market's own row, never Los Angeles's; in a county no market's named city is in: unavailable
  const there = commercialPrice({ categoryKey: 'garage_storage', unit: 'week' }, bare({ ...portland, ...attrs }), NOW);
  assert.equal(there.priceCents.value, Math.round(21.74 / 12 * 200 * 12 / 52 * 100));
  assert.doesNotMatch(JSON.stringify(there), /Los Angeles|35\.76|33\.91/);
  const travis = { jurisdiction: A({ country: 'US', state: 'TX', countyFips: '48453', county: 'Travis County', city: 'Austin' }), parcel_id: A('R123456') };
  assert.equal(commercialPrice({ categoryKey: 'garage_storage', unit: 'week' }, bare({ ...travis, ...attrs }), NOW), null);
  // no jurisdiction at all: unavailable
  assert.equal(leasePrice(lease('entire_home'), bare(attrs), NOW), null);
  assert.equal(commercialPrice({ categoryKey: 'garage_storage', unit: 'month' }, bare(attrs), NOW), null);
  // in the county but no parcel on file (an address typed by hand): unavailable
  assert.equal(leasePrice(lease('entire_home'), bare({ jurisdiction: LA_PARCEL.jurisdiction, ...attrs }), NOW), null);
  // a verified LA County parcel: available
  assert.ok(leasePrice(lease('entire_home'), prof(attrs), NOW));
  assert.ok(commercialPrice({ categoryKey: 'garage_storage', unit: 'month' }, prof(attrs), NOW));
});

test('#10 bedrooms of a whole building are never priced as one apartment\'s', () => {
  // a duplex, the owner confirmed 4 bedrooms IN THE BUILDING; they own the whole building (no unit view)
  const duplex = prof({ units: A(2), property_type: A('multi_family'), bedrooms: A(4, 'owner-confirmed') });
  assert.equal(leasePrice(lease('apartment_unit'), duplex, NOW), null);
  assert.equal(leasePrice(lease('apartment_unit'), duplex, NOW, { view: 'building' }), null);
  assert.equal(leaseBedrooms(lease('apartment_unit'), duplex, { view: 'building' }), null);
  // one unit the owner holds (view condo): their own bedrooms are that unit's
  assert.equal(leasePrice(lease('apartment_unit'), duplex, NOW, { view: 'condo' }).priceCents.value, HUD_FMR_LA.monthlyDollars[4] * 100);
});

test('review #7: the short-stay ADU price uses the ADU\'s own bedrooms; a house with no second home never lends its own', async () => {
  const { askingInputs, loadAskingLib } = await import('../asking-inputs.js');
  const FICTIONAL = './tests/fixtures/asking-prices-fictional.js', FICTIONAL_CENTRES = './tests/fixtures/feature-values-fictional.js'; // the real aggregates are not in the repository
  const lib = await loadAskingLib(FICTIONAL, FICTIONAL_CENTRES);
  const at = { location: A({ lat: lib.centres.Hollywood.lat, lng: lib.centres.Hollywood.lng }) };
  const withAdu = prof({ ...at, property_type: A('single_family', 'estimated'), units: A(2), bedrooms: A(5), adu_present: A(true, 'estimated'), adu_bedrooms: A(2, 'estimated') });
  const a = askingInputs(withAdu, { view: 'house' }, lib).asking.short.adu;
  assert.match(a.group, /2 bedrooms/, a.group);
  const house = prof({ ...at, property_type: A('single_family', 'estimated'), units: A(1), bedrooms: A(3) });
  const h = askingInputs(house, { view: 'house' }, lib).asking.short.adu;
  assert.doesNotMatch(h.group, /3 bedrooms/, 'the house\'s bedrooms are not the ADU\'s');
  assert.match(h.aduCaveat, /bedrooms are not on file/);
});

test('review #11: the asking-price inputs key changes with everything askingInputs reads, the ADU on file included', async () => {
  const { askingKey } = await import('../asking-inputs.js');
  const base = { location: A({ lat: 34.1, lng: -118.3 }), property_type: A('single_family', 'estimated'), units: A(2), bedrooms: A(4), adu_bedrooms: A(1, 'estimated') };
  const off = askingKey(prof({ ...base, adu_present: A(false, 'owner-confirmed') }), 'house');
  const on = askingKey(prof({ ...base, adu_present: A(true, 'estimated') }), 'house');
  assert.notEqual(off, on);
  assert.notEqual(askingKey(prof({ ...base, property_type: A('multi_family', 'estimated') }), 'house'), askingKey(prof(base), 'house'));
  assert.equal(askingKey(prof(base), 'house'), askingKey(prof(base), 'house'));
});
