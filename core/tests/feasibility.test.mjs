// Feasibility before price (core/feasibility.js) and its use in core/legal-income.js behind the `feasibility` option.
// Profiles below copy the facts the Los Angeles County services returned for the baseline addresses on 2026-12-19 (units, bedrooms,
// yard estimates): synthetic test profiles, no raw response is stored.
import test from 'node:test';
import assert from 'node:assert/strict';
import { physicalFit, legalStatus, costsOf, figureAssumptions, assessOptions, assumptionsWith, isMultiUnit, unitCount, FEASIBILITY_ASSUMPTIONS, feasibleIds } from '../feasibility.js';
import { legalIncomeView } from '../legal-income.js';
import { summarize } from '../revenue.js';

const NOW = '2026-12-19T00:00:00Z';
const SV = (value, tag = 'measured') => ({ value, tag, source: 'test', retrievedAt: null, confidence: 0.9 });
const OWN = (value) => ({ value, tag: 'owner-confirmed', source: 'Owner', retrievedAt: NOW, confidence: 0.9 });
const LA = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' };
const PASADENA = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Pasadena' };
const P = (attrs, j = LA) => ({ attributes: { jurisdiction: SV(j), ...attrs }, history: {} });
const A = assumptionsWith();
const opp = (categoryKey, extra = {}) => ({ id: categoryKey, categoryKey, label: categoryKey, evidence: [], ...extra });

// the baseline addresses, as the county services described them on 2026-12-19
const HOUSE3 = P({ property_type: SV('single_family', 'estimated'), units: SV(1), bedrooms: SV(3), living_area_sqft: SV(1577), lot_area_sqft: SV(7332), yard_area_sqft: SV(4403, 'estimated'), back_yard_sqft: SV(2111, 'estimated'), driveway_area_sqft: SV(187, 'estimated'), building_footprint_sqft: SV(1899) });
const TRIPLEX = P({ property_type: SV('multi_family', 'estimated'), units: SV(3), bedrooms: SV(4), living_area_sqft: SV(2090), lot_area_sqft: SV(6791), yard_area_sqft: SV(4077, 'estimated'), back_yard_sqft: SV(1978, 'estimated'), building_footprint_sqft: SV(1429) });
const FOURPLEX = P({ property_type: SV('multi_family', 'estimated'), units: SV(4), bedrooms: SV(12), living_area_sqft: SV(5460), lot_area_sqft: SV(6036), yard_area_sqft: SV(2869, 'estimated'), back_yard_sqft: SV(1632, 'estimated'), building_footprint_sqft: SV(1621) });
const BLDG34 = P({ property_type: SV('multi_family', 'estimated'), units: SV(34), bedrooms: SV(40), living_area_sqft: SV(31850), lot_area_sqft: SV(26412), yard_area_sqft: SV(8958, 'estimated'), back_yard_sqft: SV(2840, 'estimated'), driveway_area_sqft: SV(2312, 'estimated'), building_footprint_sqft: SV(14882) }, PASADENA);

test('unit count and multi-unit come from the records, never assumed', () => {
  assert.equal(unitCount(HOUSE3), 1);
  assert.equal(unitCount(TRIPLEX), 3);
  assert.equal(unitCount(P({})), null);
  assert.equal(unitCount(P({ property_type: SV('single_family') })), 1);
  assert.equal(isMultiUnit(BLDG34), true);
  assert.equal(isMultiUnit(HOUSE3), false);
  assert.equal(isMultiUnit(P({ property_type: SV('multi_family') })), true, 'a multi-family use with no unit count is still multi-unit');
  assert.equal(isMultiUnit(P({})), false);
});

test('entire home: fits one home, never a building with several units, not known without a count', () => {
  assert.equal(physicalFit(opp('entire_home'), HOUSE3, A).status, 'fits');
  const m = physicalFit(opp('entire_home'), BLDG34, A);
  assert.equal(m.status, 'does_not_fit');
  assert.match(m.text, /34 homes/);
  assert.match(m.text, /units with tenants are not yours to rent out/);
  assert.equal(physicalFit(opp('entire_home'), P({}), A).status, 'not_known');
});

test('apartment unit: not known until the owner says how many units are free; then fits', () => {
  const r = physicalFit(opp('apartment_unit'), FOURPLEX, A);
  assert.equal(r.status, 'not_known');
  assert.match(r.text, /Units with tenants are not yours to rent out/);
  assert.match(r.text, /4 units/);
  const withFree = P({ ...FOURPLEX.attributes, units_available_to_rent: OWN(1) });
  assert.equal(physicalFit(opp('apartment_unit'), withFree, A).status, 'fits');
  // a looked-up (not owner) count does not count: only the owner knows which units are empty
  assert.equal(physicalFit(opp('apartment_unit'), P({ ...FOURPLEX.attributes, units_available_to_rent: SV(2) }), A).status, 'not_known');
});

test('private room: needs two bedrooms on file in a house; a building\'s bedroom total is not the owner\'s unit', () => {
  assert.equal(physicalFit(opp('private_room'), HOUSE3, A).status, 'fits');
  assert.equal(physicalFit(opp('private_room'), P({ units: SV(1), bedrooms: SV(1) }), A).status, 'does_not_fit');
  assert.equal(physicalFit(opp('private_room'), P({ units: SV(1) }), A).status, 'not_known');
  const b = physicalFit(opp('private_room'), FOURPLEX, A);
  assert.equal(b.status, 'not_known');
  assert.match(b.text, /12 bedrooms on file are for the whole building/);
});

test('yard uses: back yard measured against the stated assumption; shared yard of a building is not known; total open ground alone is not enough', () => {
  const ok = physicalFit(opp('backyard'), HOUSE3, A);
  assert.equal(ok.status, 'fits');
  assert.match(ok.text, /2,111 sq ft/);
  assert.equal(physicalFit(opp('backyard'), P({ units: SV(1), back_yard_sqft: SV(150, 'estimated') }), A).status, 'does_not_fit');
  assert.equal(physicalFit(opp('backyard'), P({ units: SV(1), back_yard_sqft: SV(150, 'estimated') }), assumptionsWith({ minYardSqft: 100 })).status, 'fits', 'the owner can change the assumption');
  assert.equal(physicalFit(opp('backyard'), P({ units: SV(1), yard_area_sqft: SV(3000, 'estimated') }), A).status, 'not_known');
  assert.equal(physicalFit(opp('backyard'), P({ units: SV(1) }), A).status, 'not_known');
  const shared = physicalFit(opp('garden_plot'), TRIPLEX, A);
  assert.equal(shared.status, 'not_known');
  assert.match(shared.text, /shared with the tenants/);
  // usable back yard wins over the plain back yard when both are on file
  assert.match(physicalFit(opp('backyard'), P({ units: SV(1), back_yard_sqft: SV(2000, 'estimated'), usable_back_yard_sqft: SV(900, 'estimated') }), A).text, /900 sq ft/);
});

test('parking: driveway against the assumption, garage or counted spaces; a building\'s parking is the tenants\' unless the owner says', () => {
  assert.equal(physicalFit(opp('parking_spot'), HOUSE3, A).status, 'fits'); // 187 >= 153
  assert.equal(physicalFit(opp('parking_spot'), P({ units: SV(1), driveway_area_sqft: SV(100, 'estimated') }), A).status, 'does_not_fit');
  assert.equal(physicalFit(opp('parking_spot'), P({ units: SV(1), garage_present: SV(true) }), A).status, 'fits');
  assert.equal(physicalFit(opp('parking_spot'), P({ units: SV(1), parking_spaces: OWN(0) }), A).status, 'does_not_fit');
  assert.equal(physicalFit(opp('parking_spot'), P({ units: SV(1) }), A).status, 'not_known');
  assert.equal(physicalFit(opp('parking_spot'), BLDG34, A).status, 'not_known');
  assert.equal(physicalFit(opp('parking_spot'), P({ ...BLDG34.attributes, parking_spaces: OWN(3) }), A).status, 'fits');
});

test('garage, pool, roof and owner-said spaces', () => {
  assert.equal(physicalFit(opp('garage_storage'), P({ units: SV(1), garage_present: SV(true) }), A).status, 'fits');
  assert.equal(physicalFit(opp('garage_storage'), P({ units: SV(1) }), A).status, 'not_known', 'a garage is never assumed');
  assert.equal(physicalFit(opp('pool'), P({ units: SV(1), pool_present: SV(true, 'estimated') }), A).status, 'fits');
  assert.equal(physicalFit(opp('pool'), P({ units: SV(4), pool_present: SV(true, 'estimated') }), A).status, 'not_known');
  assert.equal(physicalFit(opp('rooftop_solar'), HOUSE3, A).status, 'fits');
  assert.equal(physicalFit(opp('workspace', { evidence: ['workspace_available'] }), P({ workspace_available: OWN(true) }), A).status, 'fits');
  assert.equal(physicalFit(opp('workspace', { evidence: ['workspace_available'] }), P({}), A).status, 'not_known');
});

test('assumptions: defaults are labelled assumptions; only finite non-negative owner values replace them', () => {
  assert.equal(A.minYardSqft.value, FEASIBILITY_ASSUMPTIONS.minYardSqft.value);
  assert.match(A.minYardSqft.source, /assumption/i);
  assert.equal(A.minYardSqft.owner, false);
  const own = assumptionsWith({ minYardSqft: 50, minParkingSqft: -1 });
  assert.equal(own.minYardSqft.value, 50);
  assert.equal(own.minYardSqft.owner, true);
  assert.equal(own.minParkingSqft.value, FEASIBILITY_ASSUMPTIONS.minParkingSqft.value, 'a negative value is ignored');
  assert.equal(assumptionsWith({ minYardSqft: Infinity }).minYardSqft.owner, false);
});

test('legal status in three states', () => {
  assert.equal(legalStatus({ rules: 'allowed_with_limits', rulesApplied: true, status: 'estimated' }).status, 'allowed');
  assert.equal(legalStatus({ rules: 'allowed', rulesApplied: false, status: 'estimated', uncheckedReason: 'no_rule_on_file' }).status, 'not_on_file', 'allowed only counts when a verified local rule was applied');
  assert.equal(legalStatus({ rules: 'not_permitted', status: 'not_permitted', notPermitted: { reason: 'x' } }).status, 'not_allowed');
  assert.equal(legalStatus({ rules: 'unknown', status: 'estimated', uncheckedReason: 'long_stay' }).text, 'Rules for stays over 30 days and leases are not on file');
  assert.equal(legalStatus({ rules: 'not_verified', status: 'estimated', uncheckedReason: 'not_checked' }).status, 'not_on_file');
  assert.equal(legalStatus(undefined).status, 'not_on_file');
});

test('costs: on file, assumed and not included are told apart; nothing missing becomes a zero', () => {
  const mk = (value, tag, extra = {}) => ({ value, tag, source: 'Fee table', ...extra });
  const e = { inputs: { platformFeeRate: mk(0.155, 'estimated'), taxRate: mk(0.14, 'measured', { source: 'City rule' }), permitCentsPerYear: mk(null, 'unavailable'),
    cleaningCentsPerBooking: mk(5000, 'owner-confirmed'), utilitiesCentsPerMonth: mk(null, 'unavailable'), insuranceCentsPerMonth: mk(null, 'unavailable'), upfrontCents: mk(0, 'estimated') } };
  const c = costsOf(/** @type {any} */ (e));
  assert.deepEqual(c.onFile, ['Occupancy tax (City rule)', 'Cleaning (your number)']);
  assert.deepEqual(c.assumed, ['Listing-site fee 15.5% (unverified planning default)', 'Start-up cost $0: the space is assumed usable as it is (planning default)']);
  assert.deepEqual(c.notIncluded, ['Extra utilities: not on file, not taken off', 'Extra insurance: not on file, not taken off']);
  assert.deepEqual(costsOf(undefined), { onFile: [], assumed: [], notIncluded: [] });
});

test('figure assumptions list price, occupancy and fee with whether each is assumed', () => {
  const e = { inputs: { priceCents: { value: 7000, tag: 'estimated', unit: 'cents', method: 'planning default' }, unitsPerMonth: { value: 12, tag: 'owner-confirmed', unit: 'night' }, platformFeeRate: { value: null, tag: 'unavailable' } } };
  const r = figureAssumptions(/** @type {any} */ (e));
  assert.deepEqual(r.map((x) => [x.key, x.assumed]), [['priceCents', true], ['unitsPerMonth', false]]);
});

// ---- through the whole pipeline (core/legal-income.js) -----------------------------------------------------------------
const run = (profile, view, extra = {}) => legalIncomeView(profile, { now: NOW, view, feasibility: {}, ...extra });

test('switch off: nothing changes (no feasibility, entire home still offered for a building)', () => {
  const off = legalIncomeView(TRIPLEX, { now: NOW, view: 'building' });
  assert.equal(off.main.feasibility, undefined);
  assert.deepEqual(off.removed, []);
  assert.ok(off.opps.some((o) => o.categoryKey === 'entire_home'));
});

test('One house (3 bedrooms, City of LA): realistic net is the private room only; the backyard (no local rule on file) is left out with its reason', () => {
  const v = run(HOUSE3, 'house');
  const f = v.main.feasibility;
  assert.deepEqual(f.selected, ['private_room']);
  const by = Object.fromEntries(f.assessments.map((a) => [a.id, a]));
  assert.equal(by.private_room.feasible, 'yes');
  assert.equal(by.private_room.inNet, true);
  assert.equal(by.backyard.feasible, 'unknown');
  assert.match(by.backyard.excludedBecause.join(' '), /No local rule on file covers this use/);
  assert.equal(by.entire_home.feasible, 'yes');
  assert.equal(by.entire_home.inNet, false, 'needs a registration first: shown, not added');
  assert.match(by.entire_home.notInNet, /permit or registration/);
  // the old headline (every option) is still there and is larger: it is now the gross/upper figure, not the realistic one
  assert.deepEqual(v.main.opt.selected, ['backyard', 'private_room']);
  const net = summarize(f.estimates, f.selected, 'baseline').noiCentsPerYear;
  const upper = summarize(v.main.estimates, v.main.opt.selected, 'baseline').noiCentsPerYear;
  assert.ok(net < upper);
  // "you do not live here": the City allows short stays only in the host's primary residence, so nothing is feasible
  assert.deepEqual(v.other.feasibility.selected, []);
});

test('A 3-unit lot and a 4-unit lot (12 bedrooms): no entire home; units held for the owner\'s answer; nothing feasible yet', () => {
  for (const [p, n] of [[TRIPLEX, 3], [FOURPLEX, 4]]) {
    const v = run(p, 'building');
    assert.equal(v.opps.some((o) => o.categoryKey === 'entire_home'), false);
    assert.equal(v.removed.length, 1);
    assert.match(v.removed[0].reason, new RegExp(`${n} homes`));
    const f = v.main.feasibility;
    assert.deepEqual(f.selected, []);
    const unit = f.assessments.find((a) => a.id === 'apartment_unit');
    assert.equal(unit.feasible, 'unknown');
    assert.match(unit.excludedBecause[0], /not yours to rent out/);
    assert.equal(f.assessments.find((a) => a.id === 'private_room').physical.status, 'not_known');
  }
});

test('The 4-unit lot once the owner says 1 unit is free: the unit option is assessed with a figure; legality decides', () => {
  const p = P({ ...FOURPLEX.attributes, units_available_to_rent: OWN(1) });
  const f = run(p, 'building').main.feasibility;
  const unit = f.assessments.find((a) => a.id === 'apartment_unit');
  assert.equal(unit.physical.status, 'fits');
  assert.ok(unit.figure, 'a figure once the owner answered');
  assert.equal(unit.legal.status, 'allowed');
  assert.equal(unit.feasible, 'yes');
});

test('A building in Pasadena (34 units, no Pasadena rules on file): never priced as one entire home; nothing feasible', () => {
  const v = run(BLDG34, 'building');
  assert.equal(v.opps.some((o) => o.categoryKey === 'entire_home'), false);
  const f = v.main.feasibility;
  assert.deepEqual(f.selected, []);
  assert.ok(f.assessments.every((a) => a.legal.status !== 'allowed'), 'no verified Pasadena rule is on file');
});

test('the four baseline buildings no longer share one realistic figure', () => {
  const net = (p, view) => { const f = run(p, view).main.feasibility; return summarize(f.estimates, f.selected, 'baseline').noiCentsPerYear; };
  const house3 = net(HOUSE3, 'house');
  assert.ok(house3 > 0);
  assert.equal(net(TRIPLEX, 'building'), 0);
  assert.equal(net(FOURPLEX, 'building'), 0);
  // the old figure was the same for all of them
  const old = (p, view) => summarize(legalIncomeView(p, { now: NOW, view }).main.estimates, legalIncomeView(p, { now: NOW, view }).main.opt.selected, 'baseline').noiCentsPerYear;
  assert.equal(old(HOUSE3, 'house'), old(TRIPLEX, 'building'));
});

test('demand evidence is shown when given, never for leases, and never changes feasibility', () => {
  const v = run(HOUSE3, 'house', { feasibility: { demand: { private_room: { text: 'Listed supply, not demand: 10 listings' } } } });
  const by = Object.fromEntries(v.main.feasibility.assessments.map((a) => [a.id, a]));
  assert.equal(by.private_room.demand.status, 'proxy');
  assert.equal(by['private_room--lease'].demand.status, 'none');
  assert.equal(by.backyard.demand.status, 'none');
  assert.deepEqual(v.main.feasibility.selected, ['private_room']);
});

test('no double counting: options that conflict are never both in the realistic net', () => {
  const p = P({ ...HOUSE3.attributes });
  const f = run(p, 'house', { includeInvestments: true }).main.feasibility;
  const ids = new Set(f.selected);
  for (const a of f.assessments) if (ids.has(a.id)) for (const c of a.conflicts) assert.equal(ids.has(c.id), false, `${a.id} with ${c.id}`);
  assert.ok(feasibleIds(f.assessments).length >= f.selected.length);
});

test('held options (a building\'s units waiting for an answer) are listed as not known', () => {
  const c = { opps: [], estimates: {}, ranking: [] };
  const r = assessOptions(c, FOURPLEX, { held: [opp('apartment_unit')] });
  assert.equal(r.length, 1);
  assert.equal(r[0].feasible, 'unknown');
});

test('one unit in a building (view condo): the building records are not the unit; only what the owner said counts', () => {
  const one = { oneUnit: true };
  assert.equal(physicalFit(opp('entire_home'), BLDG34, A, one).status, 'fits', 'their own unit, rented as a whole');
  assert.match(physicalFit(opp('private_room'), BLDG34, A, one).text, /bedrooms in your own unit are not on file/);
  const withBeds = P({ ...BLDG34.attributes, bedrooms: OWN(2) }, PASADENA);
  assert.equal(physicalFit(opp('private_room'), withBeds, A, one).status, 'fits');
  assert.equal(physicalFit(opp('private_room'), P({ ...BLDG34.attributes, bedrooms: OWN(1) }, PASADENA), A, one).status, 'does_not_fit');
  assert.equal(physicalFit(opp('backyard'), BLDG34, A, one).status, 'does_not_fit', 'the grounds are shared');
  assert.equal(physicalFit(opp('parking_spot'), BLDG34, A, one).status, 'not_known');
  assert.equal(physicalFit(opp('parking_spot'), P({ ...BLDG34.attributes, assigned_parking_spaces: OWN(1) }, PASADENA), A, one).status, 'fits');
});

test('the four kinds of owner get different analyses from the same building records (feasibility switch)', () => {
  const ids = (v) => (v.main.feasibility.assessments).map((a) => `${a.id}:${a.physical.status}`).sort().join(' ');
  const building = legalIncomeView(BLDG34, { now: NOW, view: 'building', feasibility: {} });
  const unit = legalIncomeView(P({ ...BLDG34.attributes, property_type: OWN('condo'), bedrooms: OWN(2) }, PASADENA), { now: NOW, view: 'condo', feasibility: {} });
  const house = legalIncomeView(HOUSE3, { now: NOW, view: 'house', feasibility: {} });
  assert.ok(building.removed.some((r) => r.id === 'entire_home'), 'a 34-unit building is never one entire home');
  assert.ok(!unit.removed.some((r) => r.id === 'entire_home'), 'one unit is rented as a whole');
  assert.notEqual(ids(building), ids(unit));
  assert.notEqual(ids(unit), ids(house));
});

test('priceFor: a sourced price replaces the planning default; the owner number still wins; gross range follows the price range', () => {
  const sp = { priceCents: { value: 11500, unit: 'cents', tag: 'estimated', confidence: 0.2, source: 'Inside Airbnb, test', retrievedAt: NOW }, range: { loCents: 8300, hiCents: 16400, unit: 'night' }, adjustments: ['x'], caveats: ['y'] };
  const priceFor = (o) => (o.categoryKey === 'private_room' && o.stay === 'short' ? sp : null);
  const v = legalIncomeView(HOUSE3, { now: NOW, view: 'house', residence: 'yes', feasibility: { priceFor } });
  assert.equal(v.main.estimates.private_room.inputs.priceCents.value, 11500);
  const a = v.main.feasibility.assessments.find((x) => x.id === 'private_room');
  assert.equal(a.figure.priceRange.loCents, 8300);
  // at the baseline volume, scaled by price alone (review #14): no scenario multipliers on top
  const at = v.main.estimates.private_room.scenarios.baseline.grossCentsPerYear;
  assert.equal(a.figure.priceRange.grossAtPrice, at);
  assert.equal(a.figure.priceRange.grossAtLowPrice, Math.round(at * 8300 / 11500));
  assert.equal(a.figure.priceRange.grossAtHighPrice, Math.round(at * 16400 / 11500));
  const own = legalIncomeView(HOUSE3, { now: NOW, view: 'house', residence: 'yes', overrides: { private_room: { priceCents: 9000 } }, feasibility: { priceFor } });
  assert.equal(own.main.estimates.private_room.inputs.priceCents.value, 9000);
  assert.equal(own.main.feasibility.assessments.find((x) => x.id === 'private_room').figure.priceRange, undefined, 'no sourced range once the owner set the price');
  // default page (no feasibility switch) never uses a sourced price
  const off = legalIncomeView(HOUSE3, { now: NOW, view: 'house', residence: 'yes' });
  assert.notEqual(off.main.estimates.private_room.inputs.priceCents.value, 11500);
});
