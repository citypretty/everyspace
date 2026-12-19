// Revenue model tests: hand-computed worked examples (exact cents) per docs/revenue-method.md §3-§6.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultInputs, withOverrides, estimateOpportunity, summarize, roundCents, validateInputs } from '../revenue.js';
import { identifyOpportunities } from '../opportunities.js';
import { optimize } from '../optimizer.js';

const NOW = '2026-11-24T12:00:00Z';
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} !~ ${b}`);

/** @returns {import('../types.js').Opportunity} */
function opp(over = {}) {
  return {
    id: 'pool', categoryKey: 'pool', label: 'Pool', basis: 'existing', unit: 'hour', evidence: ['pool_present'],
    evidenceConfidence: 0.8, feasibility: { status: 'feasible', rules: [], confidence: 0.9, requirements: [] },
    conflictsWith: [], resourceUse: {}, effort: 3, privacyImpact: 2, strangersInHome: false, notes: [], ...over,
  };
}
const home = (over = {}) => opp({ id: 'home', categoryKey: 'entire_home', label: 'Whole home', unit: 'night', ...over });

function deepFreeze(o) {
  if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}

// Fully owner-specified entire_home inputs used by several worked examples.
function fullInputs(extra = {}) {
  return withOverrides(defaultInputs(home(), null), {
    priceCents: 15000, unitsPerMonth: 10, bookingsPerMonth: 4, platformFeeRate: 0.1, cleaningCentsPerBooking: 5000,
    utilitiesCentsPerMonth: 3000, insuranceCentsPerMonth: 2000, taxRate: 0.12, permitCentsPerYear: 30000,
    upfrontCents: 100000, ...extra,
  }, NOW);
}

// ---------- defaults ----------

test('defaultInputs: price and volume copied from TYPICAL / estimateItem, tagged as uncited planning defaults', () => {
  const i = defaultInputs(home(), null);
  assert.equal(i.priceCents.value, 18000); // TYPICAL.entire_home.daily = $180
  assert.equal(i.priceCents.tag, 'estimated');
  assert.equal(i.priceCents.source, 'Default assumption — not from local data');
  assert.equal(i.priceCents.confidence, 0.2);
  assert.match(i.priceCents.method, /index\.html:5299 TYPICAL/);
  assert.equal(i.unitsPerMonth.value, 16); // USE.nightly[1]
  assert.equal(i.unitsPerMonth.confidence, 0.15);
  assert.equal(i.capacityUnitsPerMonth.value, 30.4);
  assert.equal(i.capacityUnitsPerMonth.tag, 'measured');
  assert.equal(i.platformFeeRate.value, 0.155); // airbnb host fee
  assert.equal(i.platformFeeRate.confidence, 0.2);
  assert.deepEqual(i.seasonality.value, Array(12).fill(1));
  assert.equal(i.seasonality.confidence, 0.1);
});

test('defaultInputs: every missing default is unavailable with value null and confidence 0, never 0 cents', () => {
  const i = defaultInputs(opp({ basis: 'setup' }), null);
  for (const k of ['bookingsPerMonth', 'cleaningCentsPerBooking', 'utilitiesCentsPerMonth', 'insuranceCentsPerMonth', 'taxRate', 'permitCentsPerYear', 'upfrontCents']) {
    assert.equal(i[k].tag, 'unavailable', k);
    assert.equal(i[k].value, null, k);
    assert.equal(i[k].confidence, 0, k);
    assert.ok(i[k].note, k);
  }
});

test('defaultInputs: existing basis gets 0 upfront with a note; hourly capacity is estimated arithmetic', () => {
  const i = defaultInputs(opp(), null);
  assert.equal(i.upfrontCents.value, 0);
  assert.equal(i.upfrontCents.tag, 'estimated');
  assert.ok(i.upfrontCents.note);
  assert.equal(i.capacityUnitsPerMonth.tag, 'estimated');
  assert.equal(i.capacityUnitsPerMonth.value, 24 * 30.4);
});

test('defaultInputs: unit without a recorded volume (parking by the hour) => unitsPerMonth unavailable', () => {
  const i = defaultInputs(opp({ id: 'p', categoryKey: 'parking_spot', unit: 'hour' }), null);
  assert.equal(i.priceCents.value, 400);
  assert.equal(i.unitsPerMonth.tag, 'unavailable');
  assert.equal(i.platformFeeRate.value, 0.30); // spothero
});

test('defaultInputs: infrastructure price per year is divided by 12; company lease = 1 month a month', () => {
  const i = defaultInputs(opp({ id: 's', categoryKey: 'rooftop_solar', unit: 'month' }), null);
  assert.equal(i.priceCents.value, 8333); // round(100000 / 12)
  assert.equal(i.unitsPerMonth.value, 1);
  assert.equal(i.platformFeeRate.tag, 'unavailable'); // no channel implied by existing code
});

test('defaultInputs: occupancy converts to units with the unit capacity (garage storage by the week)', () => {
  const i = defaultInputs(opp({ id: 'g', categoryKey: 'garage_storage', unit: 'week' }), null);
  assert.equal(i.priceCents.value, 2500);
  near(i.unitsPerMonth.value, 0.75 * (30.4 / 7));
  assert.equal(i.platformFeeRate.value, 0.049); // neighbor
});

test('defaultInputs: jurisdiction tax/permit defaults are passed through opts (copied, not shared)', () => {
  const taxRate = { value: 0.14, unit: 'fraction', tag: 'estimated', source: 'jurisdictions.js', retrievedAt: null, confidence: 0.2 };
  const i = defaultInputs(home(), null, { jurisdictionDefaults: { taxRate } });
  assert.deepEqual(i.taxRate, taxRate);
  assert.notEqual(i.taxRate, taxRate);
  assert.equal(i.permitCentsPerYear.tag, 'unavailable');
});

// ---------- worked examples ----------

test('worked example, defaults only (pool by the hour): three scenarios in exact cents', () => {
  const e = estimateOpportunity(opp(), defaultInputs(opp(), null));
  assert.equal(e.available, true);
  // baseline: units 16, gross 4000*16 = 64000, fee 15% = 9600, NOI 54400
  const b = e.scenarios.baseline;
  assert.equal(b.grossCentsPerMonth, 64000);
  assert.equal(b.platformFeeCentsPerMonth, 9600);
  assert.equal(b.noiCentsPerMonth, 54400);
  assert.equal(b.grossCentsPerYear, 768000);
  assert.equal(b.noiCentsPerYear, 652800);
  near(b.occupancy, 16 / 729.6);
  // conservative: units 16*0.6 = 9.6, gross 4000*0.85*9.6 = 32640, fee 4896, NOI 27744
  const c = e.scenarios.conservative;
  assert.equal(c.grossCentsPerMonth, 32640);
  assert.equal(c.platformFeeCentsPerMonth, 4896);
  assert.equal(c.noiCentsPerYear, 27744 * 12);
  // optimistic: units 20.8, gross 4000*1.1*20.8 = 91520, fee 13728, NOI 77792
  const o = e.scenarios.optimistic;
  assert.equal(o.grossCentsPerMonth, 91520);
  assert.equal(o.noiCentsPerYear, 77792 * 12);
  // unavailable costs are excluded, not zero-filled into the inputs
  assert.equal(b.cleaningCentsPerMonth, 0);
  assert.equal(b.taxAndPermitCentsPerMonth, 0);
  assert.equal(e.confidence, 0.15); // min(price 0.2, volume 0.15, evidence 0.8, feasibility 0.9)
  assert.equal(e.confidenceLabel, 'low');
});

test('worked example, every formula row (baseline, owner-history spread)', () => {
  const e = estimateOpportunity(home(), fullInputs());
  const b = e.scenarios.baseline;
  assert.equal(b.grossCentsPerMonth, 150000); // 15000 x 10
  assert.equal(b.platformFeeCentsPerMonth, 15000); // 10%
  assert.equal(b.cleaningCentsPerMonth, 20000); // 5000 x 4 x 10/10
  assert.equal(b.utilitiesCentsPerMonth, 3000);
  assert.equal(b.insuranceCentsPerMonth, 2000);
  assert.equal(b.taxAndPermitCentsPerMonth, 20500); // 18000 + round(30000/12)
  assert.equal(b.noiCentsPerMonth, 89500);
  assert.equal(b.noiCentsPerYear, 1074000);
  assert.equal(b.grossCentsPerYear, 1800000);
  assert.equal(b.upfrontCents, 100000);
  assert.equal(b.roi, 10.74);
  assert.equal(b.paybackMonths, 1.1); // 100000 / 89500 = 1.117
  near(b.occupancy, 10 / 30.4);
});

test('worked example, conservative and optimistic owner-history scenarios with half-cent rounding', () => {
  const e = estimateOpportunity(home(), fullInputs());
  const c = e.scenarios.conservative; // price x0.95, volume x0.85 -> units 8.5
  assert.equal(c.grossCentsPerMonth, 121125);
  assert.equal(c.platformFeeCentsPerMonth, 12113); // 12112.5 rounds half away from zero
  assert.equal(c.cleaningCentsPerMonth, 17000);
  assert.equal(c.taxAndPermitCentsPerMonth, 17035); // 14535 + 2500
  assert.equal(c.noiCentsPerMonth, 69977);
  assert.equal(c.noiCentsPerYear, 839724);
  const o = e.scenarios.optimistic; // price x1.05, volume x1.15 -> units 11.5
  assert.equal(o.grossCentsPerMonth, 181125);
  assert.equal(o.platformFeeCentsPerMonth, 18113);
  assert.equal(o.cleaningCentsPerMonth, 23000);
  assert.equal(o.taxAndPermitCentsPerMonth, 24235);
  assert.equal(o.noiCentsPerYear, 110777 * 12);
});

test('roundCents: half away from zero and tolerant of float noise', () => {
  assert.equal(roundCents(2.5), 3);
  assert.equal(roundCents(-2.5), -3);
  assert.equal(roundCents(2.4999), 2);
  assert.equal(roundCents(15299.999999999998), 15300);
  assert.equal(roundCents(18000 * 0.85), 15300);
  assert.ok(Object.is(roundCents(-0.2), 0));
});

test('per-month figures are the yearly sum / 12, rounded', () => {
  // price 1001, 1 unit: gross 1001/month, permit 1000/yr -> round(83.33) = 83 per month
  const i = withOverrides(defaultInputs(opp(), null), { priceCents: 1001, unitsPerMonth: 1, permitCentsPerYear: 1000, platformFeeRate: 0 }, NOW);
  const b = estimateOpportunity(opp(), i).scenarios.baseline;
  assert.equal(b.taxAndPermitCentsPerMonth, 83);
  assert.equal(b.noiCentsPerYear, (1001 - 83) * 12);
  assert.equal(b.noiCentsPerMonth, 918);
});

test('seasonality: monthly NOI follows the multipliers and sums to the year; total units unchanged', () => {
  const season = [0.5, 0.5, 1, 1, 1, 1, 1.5, 1.5, 1, 1, 1, 1];
  const flat = estimateOpportunity(home(), fullInputs()).scenarios.baseline;
  const e = estimateOpportunity(home(), fullInputs({ seasonality: season })).scenarios.baseline;
  assert.equal(e.noiCentsByMonth.reduce((a, b) => a + b, 0), e.noiCentsPerYear);
  assert.equal(e.grossCentsPerYear, flat.grossCentsPerYear); // 120 units either way
  // January: units 5, gross 75000, fee 7500, cleaning 10000, util 3000, ins 2000, tax 9000 + 2500
  assert.equal(e.noiCentsByMonth[0], 75000 - 7500 - 10000 - 3000 - 2000 - 11500);
  // July: units 15, gross 225000, fee 22500, cleaning 30000, tax 27000 + 2500
  assert.equal(e.noiCentsByMonth[6], 225000 - 22500 - 30000 - 3000 - 2000 - 29500);
  assert.equal(flat.noiCentsByMonth.reduce((a, b) => a + b, 0), flat.noiCentsPerYear);
});

test('capacity caps units in the optimistic scenario only', () => {
  const e = estimateOpportunity(home(), fullInputs({ capacityUnitsPerMonth: 11 }));
  assert.equal(e.scenarios.optimistic.grossCentsPerMonth, roundCents(15000 * 1.05 * 11)); // 11.5 capped to 11
  assert.equal(e.scenarios.optimistic.occupancy, 1);
  assert.equal(e.scenarios.baseline.grossCentsPerMonth, 150000);
  near(e.scenarios.baseline.occupancy, 10 / 11);
});

test('ROI and payback are null when upfront is 0 or unknown', () => {
  const zero = estimateOpportunity(home(), fullInputs({ upfrontCents: 0 })).scenarios.baseline;
  assert.equal(zero.roi, null);
  assert.equal(zero.paybackMonths, null);
  const unknown = estimateOpportunity(opp({ basis: 'setup' }), defaultInputs(opp({ basis: 'setup' }), null));
  assert.equal(unknown.scenarios.baseline.roi, null);
  assert.equal(unknown.scenarios.baseline.paybackMonths, null);
  assert.ok(unknown.missing.includes('upfrontCents'));
});

test('negative NOI: reported as negative, ROI negative, payback null', () => {
  const e = estimateOpportunity(home(), fullInputs({ utilitiesCentsPerMonth: 200000 })).scenarios.baseline;
  assert.equal(e.noiCentsPerMonth, 89500 + 3000 - 200000);
  assert.ok(e.noiCentsPerYear < 0);
  assert.ok(e.roi < 0);
  assert.equal(e.paybackMonths, null);
});

test('unavailable price => available:false, no numbers, listed as missing', () => {
  const o = opp({ unit: 'day' }); // TYPICAL.pool has hourly only
  const e = estimateOpportunity(o, defaultInputs(o, null));
  assert.equal(e.available, false);
  assert.equal(e.scenarios, null);
  assert.ok(e.missing.includes('priceCents'));
  assert.equal(e.confidence, 0);
  assert.equal(e.confidenceLabel, 'low');
});

test('unavailable cost => excluded from the math, listed as not included, confidence capped at 0.3', () => {
  const i = withOverrides(defaultInputs(opp(), null), { priceCents: 4000, unitsPerMonth: 16, platformFeeRate: 0.15 }, NOW);
  const e = estimateOpportunity(opp(), i);
  assert.equal(e.available, true);
  assert.equal(e.confidence, 0.3); // min(0.9, 0.9, 0.8, 0.9) = 0.8, capped
  assert.ok(e.missing.includes('cleaningCentsPerBooking'));
  assert.ok(e.assumptions.some((a) => a.key === 'utilitiesCentsPerMonth' && /^Not included/.test(a.text)));
  assert.equal(e.scenarios.baseline.noiCentsPerMonth, 54400);
});

test('unknown regulatory status or unverified rule caps confidence at 0.3', () => {
  const unknown = home({ feasibility: { status: 'unknown', rules: [], confidence: 0.9, requirements: [] } });
  assert.equal(estimateOpportunity(unknown, fullInputs()).confidence, 0.3);
  const unverified = home({ feasibility: { status: 'feasible', rules: [{ ruleId: 'r', summary: 's', effect: 'allow', verified: false }], confidence: 0.9, requirements: [] } });
  assert.equal(estimateOpportunity(unverified, fullInputs()).confidence, 0.3);
});

test('owner overrides: tag/source/confidence/retrievedAt, owner-history spread set, higher confidence', () => {
  const before = estimateOpportunity(home(), defaultInputs(home(), null));
  const i = fullInputs();
  assert.equal(i.priceCents.tag, 'owner-confirmed');
  assert.equal(i.priceCents.source, 'Owner');
  assert.equal(i.priceCents.confidence, 0.9);
  assert.equal(i.priceCents.retrievedAt, NOW);
  assert.equal(i.priceCents.unit, 'cents');
  const after = estimateOpportunity(home(), i);
  assert.ok(before.assumptions.some((a) => a.key === 'scenario.conservative' && /uncalibrated/.test(a.text)));
  assert.ok(after.assumptions.some((a) => a.key === 'scenario.conservative' && /owner-history/.test(a.text) && /x0\.95/.test(a.text)));
  assert.equal(before.confidence, 0.15);
  // min(0.9, 0.9, evidence 0.8, feasibility 0.9) = 0.8, but a nightly category with the flat default seasonality is capped at 0.6
  assert.equal(after.confidence, 0.6);
  assert.equal(after.confidenceLabel, 'medium');
  const seasonal = estimateOpportunity(home(), fullInputs({ seasonality: [0.8, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.3, 1.1, 1, 0.8, 0.7] }));
  assert.equal(seasonal.confidence, 0.8, 'every revenue-driving input is confirmed');
  assert.equal(seasonal.confidenceLabel, 'high');
});

test('only price owner-confirmed => still the uncalibrated spread set', () => {
  const i = withOverrides(defaultInputs(home(), null), { priceCents: 20000 }, NOW);
  const e = estimateOpportunity(home(), i);
  assert.equal(e.scenarios.conservative.grossCentsPerMonth, roundCents(20000 * 0.85 * 16 * 0.6));
});

test('assumptions list every default used and the three scenario factors', () => {
  const e = estimateOpportunity(home(), defaultInputs(home(), null));
  const keys = e.assumptions.map((a) => a.key);
  for (const k of ['priceCents', 'unitsPerMonth', 'capacityUnitsPerMonth', 'platformFeeRate', 'seasonality', 'scenario.conservative', 'scenario.baseline', 'scenario.optimistic']) {
    assert.ok(keys.includes(k), k);
  }
  assert.ok(e.assumptions.every((a) => typeof a.text === 'string' && typeof a.source === 'string'));
});

test('validation: negative price, wrong seasonality length, NaN, rate above 1 throw clear errors', () => {
  const base = defaultInputs(home(), null);
  assert.throws(() => withOverrides(base, { priceCents: -1 }, NOW), /priceCents.*negative/);
  assert.throws(() => withOverrides(base, { seasonality: Array(11).fill(1) }, NOW), /seasonality.*12/);
  assert.throws(() => withOverrides(base, { seasonality: [2, ...Array(11).fill(1)] }, NOW), /average 1\.0/);
  assert.throws(() => withOverrides(base, { unitsPerMonth: NaN }, NOW), /unitsPerMonth.*number/);
  assert.throws(() => withOverrides(base, { taxRate: 1.5 }, NOW), /taxRate.*fraction/);
  assert.throws(() => withOverrides(base, { bogus: 1 }, NOW), /unknown input bogus/);
  assert.throws(() => withOverrides(base, { priceCents: 1 }), /now/);
  assert.throws(() => estimateOpportunity(home(), { ...base, priceCents: { ...base.priceCents, value: NaN } }), /priceCents/);
  assert.throws(() => validateInputs({ ...base, seasonality: undefined }), /seasonality/);
});

test('determinism and immutability: same input twice => deep-equal; inputs are never mutated', () => {
  const o = deepFreeze(home());
  const i = deepFreeze(fullInputs({ seasonality: [0.5, 0.5, 1, 1, 1, 1, 1.5, 1.5, 1, 1, 1, 1] }));
  const snapshot = JSON.parse(JSON.stringify(i));
  const a = estimateOpportunity(o, i);
  const b = estimateOpportunity(o, i);
  assert.deepEqual(a, b);
  assert.deepEqual(JSON.parse(JSON.stringify(i)), snapshot);
  const j = withOverrides(i, { priceCents: 1 }, NOW);
  assert.equal(i.priceCents.value, 15000);
  assert.notEqual(j.seasonality.value, i.seasonality.value); // copied, not shared
  assert.deepEqual(defaultInputs(o, null), defaultInputs(o, null));
});

test('summarize: combined totals for a selection in one scenario', () => {
  const e1 = estimateOpportunity(home(), fullInputs());
  const e2 = estimateOpportunity(opp(), defaultInputs(opp(), null));
  const bad = estimateOpportunity(opp({ id: 'x', unit: 'day' }), defaultInputs(opp({ id: 'x', unit: 'day' }), null));
  const s = summarize([e1, e2, bad], ['pool', 'home', 'x'], 'baseline');
  assert.deepEqual(s.selected, ['home', 'pool']);
  assert.deepEqual(s.unavailableIds, ['x']);
  assert.equal(s.noiCentsPerYear, 1074000 + 652800);
  assert.equal(s.grossCentsPerYear, 1800000 + 768000);
  assert.equal(s.noiCentsPerMonth, 89500 + 54400);
  assert.equal(s.upfrontCents, 100000);
  assert.equal(s.paybackMonths, roundCents(100000 / ((1074000 + 652800) / 12) * 10) / 10);
  assert.equal(s.confidence, 0.15);
  assert.equal(summarize([], [], 'baseline').confidence, 0);
  assert.throws(() => summarize([], [], 'best'), /scenario/);
});

// ---------- review-gate #9: owner cleaning cost without a booking count ----------
test('cleaning cost entered while bookings per month is unknown is reported as not included, never silently dropped', () => {
  const base = defaultInputs(home(), null);
  const i = withOverrides(base, { priceCents: 10000, unitsPerMonth: 20, cleaningCentsPerBooking: 8000 }, NOW);
  const e = estimateOpportunity(home(), i);
  assert.equal(e.scenarios.baseline.cleaningCentsPerMonth, 0);
  assert.ok(e.missing.includes('bookingsPerMonth'));
  assert.deepEqual(e.notIncluded.map((x) => x.key), ['cleaningCentsPerBooking']);
  assert.match(e.notIncluded[0].reason, /cleaning cost entered but number of bookings unknown, so cleaning is not included/);
  assert.match(e.inputs.bookingsPerMonth.note, /cleaning is not included/);
  assert.ok(e.assumptions.some((a) => a.key === 'cleaningCentsPerBooking' && /^Not included: cleaning cost entered/.test(a.text)));
  assert.ok(e.confidence <= 0.3, 'missing-cost cap stays');
  assert.equal(i.bookingsPerMonth.value, null, 'no booking count is guessed');
  // with a booking count the cleaning is included and the flag is empty
  const ok = estimateOpportunity(home(), withOverrides(i, { bookingsPerMonth: 5 }, NOW));
  assert.deepEqual(ok.notIncluded, []);
  assert.ok(ok.scenarios.baseline.cleaningCentsPerMonth > 0);
  // no cleaning entered: nothing to flag
  assert.deepEqual(estimateOpportunity(home(), withOverrides(base, { priceCents: 10000, unitsPerMonth: 20 }, NOW)).notIncluded, []);
});

// ---------- review-gate #10: confidence with default fee / seasonality ----------
test('confidence is capped at medium (0.6) while the platform fee is not confirmed or verified', () => {
  const all = { priceCents: 10000, unitsPerMonth: 20, bookingsPerMonth: 5, cleaningCentsPerBooking: 5000, utilitiesCentsPerMonth: 1000,
    insuranceCentsPerMonth: 1000, taxRate: 0.1, permitCentsPerYear: 0, upfrontCents: 0 };
  const season = [0.8, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.3, 1.1, 1, 0.8, 0.7];
  const withDefaultFee = estimateOpportunity(home(), withOverrides(defaultInputs(home(), null), { ...all, seasonality: season }, NOW));
  assert.equal(withDefaultFee.inputs.platformFeeRate.tag, 'estimated');
  assert.equal(withDefaultFee.confidence, 0.6);
  assert.equal(withDefaultFee.confidenceLabel, 'medium');
  // fee confirmed but seasonality is the flat default, nightly category
  const flat = estimateOpportunity(home(), withOverrides(defaultInputs(home(), null), { ...all, platformFeeRate: 0.155 }, NOW));
  assert.equal(flat.confidence, 0.6);
  assert.equal(flat.confidenceLabel, 'medium');
  // every revenue-driving input confirmed: high is reachable
  const full = estimateOpportunity(home(), withOverrides(defaultInputs(home(), null), { ...all, platformFeeRate: 0.155, seasonality: season }, NOW));
  assert.equal(full.confidence, 0.8);
  assert.equal(full.confidenceLabel, 'high');
  // a daily/monthly category is not capped by the flat seasonality
  const monthly = (over) => ({ id: 'dp', categoryKey: 'driveway_parking', label: 'Driveway', basis: 'existing', unit: 'month', evidence: [], evidenceConfidence: 0.9,
    feasibility: { status: 'feasible', rules: [{ ruleId: 'r', summary: 's', effect: 'allow', verified: true }], confidence: 0.8, requirements: [] },
    conflictsWith: [], resourceUse: {}, effort: 1, privacyImpact: 0, strangersInHome: false, notes: [], ...over });
  const mo = monthly({});
  const mi = defaultInputs(mo, null);
  if (mi.priceCents.tag !== 'unavailable') {
    const e = estimateOpportunity(mo, withOverrides(mi, { ...all, platformFeeRate: 0.1 }, NOW));
    assert.equal(e.confidence, 0.8);
  }
});

// ---------- unknown local rules: cap, not zero ----------
test('unknown feasibility caps confidence at 0.3 instead of forcing 0 when price and volume are the owner\'s', () => {
  const unknown = home({ feasibility: { status: 'unknown', rules: [], confidence: 0, requirements: [] } });
  const e = estimateOpportunity(unknown, fullInputs());
  assert.equal(e.confidence, 0.3);
  assert.equal(e.confidenceLabel, 'low');
  // still no better than the default-input estimate when nothing is the owner's
  assert.ok(estimateOpportunity(unknown, defaultInputs(unknown, null)).confidence <= 0.15);
});

// ---------- verified regulatory limits, fees, taxes, and prohibitions ----------

const LA_CITY_J = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' };
const LA_COUNTY_UNINC_J = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', unincorporated: true };
const UNCAPPED_J = { country: 'US', state: 'TX', city: 'Austin' };
const SV = (value, tag = 'measured', confidence = 0.9) => ({ value, tag, source: 'test', retrievedAt: null, confidence });
const OWNV = (value) => ({ value, tag: 'owner-confirmed', source: 'Owner', retrievedAt: NOW, confidence: 0.9 });
const houseProfile = (jurisdiction, extra = {}) => ({
  attributes: {
    property_type: SV('single_family'),
    bedrooms: SV(3),
    lot_area_sqft: SV(8000),
    yard_area_sqft: SV(5000),
    pool_present: SV(true),
    jurisdiction: SV(jurisdiction),
    ...extra,
  },
  history: {},
});
const estFor = (prof, catKey, now = '2026-11-29T00:00:00Z') => {
  const o = identifyOpportunities(prof, { now }).find((x) => x.categoryKey === catKey);
  assert.ok(o, `missing opportunity ${catKey}`);
  return { opp: o, est: estimateOpportunity(o, defaultInputs(o, prof)) };
};

test('City of Los Angeles house: honours 120-night cap, 14% TOT, $441/yr fee + 10% surcharge, and $3.42/night PNF to the cent', () => {
  const prof = houseProfile(LA_CITY_J);
  const { est: eh } = estFor(prof, 'entire_home');
  assert.equal(eh.available, true);
  assert.equal(eh.inputs.taxRate.value, 0.14);
  assert.equal(eh.inputs.taxRate.tag, 'measured');
  assert.match(eh.inputs.taxRate.source, /Los Angeles/);
  assert.ok(eh.inputs.taxRate.sourceUrl);
  assert.equal(eh.inputs.permitCentsPerYear.value, 48510); // $441 base + 10% surcharge (verified params permitSurchargeRate)
  assert.equal(eh.inputs.permitCentsPerYear.tag, 'measured');
  assert.ok(eh.inputs.permitCentsPerYear.sourceUrl);

  // Conservative: 9.6 nights/mo = 115.2 nights/yr <= 120 (not clamped); tax = 20563 + 4043 (48510/12) + 3283 = 27889
  const c = eh.scenarios.conservative;
  assert.equal(c.grossCentsPerYear, 1762560);
  assert.equal(c.taxAndPermitCentsPerMonth, 27889);
  assert.equal(c.noiCentsPerMonth, 96225);
  assert.equal(c.noiCentsPerYear, 1154700);
  near(c.occupancy, 115.2 / (12 * 30.4));

  // Baseline: 16/mo = 192 -> capped at 120 nights/yr (10/mo); gross = 180000/mo, fee = 27900, tax = 25200 + 4043 + 3420 = 32663
  const b = eh.scenarios.baseline;
  assert.equal(b.grossCentsPerMonth, 180000);
  assert.equal(b.grossCentsPerYear, 2160000);
  assert.equal(b.platformFeeCentsPerMonth, 27900);
  assert.equal(b.taxAndPermitCentsPerMonth, 32663);
  assert.equal(b.noiCentsPerMonth, 119437);
  assert.equal(b.noiCentsPerYear, 1433244);
  near(b.occupancy, 120 / (12 * 30.4));

  // Optimistic: 20.8/mo = 249.6 -> capped at 120 nights/yr (10/mo); gross = 198000/mo, fee = 30690, tax = 27720 + 4043 + 3420 = 35183
  const o = eh.scenarios.optimistic;
  assert.equal(o.grossCentsPerYear, 2376000);
  assert.equal(o.taxAndPermitCentsPerMonth, 35183);
  assert.equal(o.noiCentsPerMonth, 132127);
  assert.equal(o.noiCentsPerYear, 1585524);
  near(o.occupancy, 120 / (12 * 30.4));

  // Applied limits list exact display sentence for the UI.
  const capLimit = eh.appliedLimits.find((l) => l.kind === 'annual_cap');
  assert.equal(capLimit?.label, 'Capped at 120 nights a year (City of Los Angeles)');
  assert.equal(capLimit?.enforced, true);
  assert.deepEqual(capLimit?.clampedScenarios, ['baseline', 'optimistic']);
  assert.ok(eh.appliedLimits.some((l) => l.kind === 'tax_rate' && l.value === 0.14));
  assert.ok(eh.appliedLimits.some((l) => l.kind === 'permit_fee' && l.value === 48510));
  assert.ok(eh.appliedLimits.some((l) => l.kind === 'per_night_fee' && l.value === 342));

  // Owner overriding unitsPerMonth above the legal cap still never exceeds 120 nights/yr.
  const { opp: ehOpp } = estFor(prof, 'entire_home');
  const over = estimateOpportunity(ehOpp, withOverrides(defaultInputs(ehOpp, prof), { unitsPerMonth: 25 }, NOW));
  near(over.scenarios.baseline.occupancy, 120 / (12 * 30.4));
  assert.equal(over.scenarios.baseline.grossCentsPerYear, 2160000);

  // private_room in LA: default 12/mo (144/yr) -> conservative unclamped (86.4), baseline/optimistic capped at 120
  const { est: pr } = estFor(prof, 'private_room');
  assert.equal(pr.scenarios.conservative.grossCentsPerYear, 514080);
  assert.equal(pr.scenarios.conservative.noiCentsPerYear, 284364);
  assert.equal(pr.scenarios.baseline.grossCentsPerYear, 840000);
  assert.equal(pr.scenarios.baseline.noiCentsPerYear, 502644);
  assert.equal(pr.scenarios.optimistic.grossCentsPerYear, 924000);
  assert.equal(pr.scenarios.optimistic.noiCentsPerYear, 561864);
});

test('Unincorporated LA County house: 90-night un-hosted cap, 12% TOT charged to the guest (County rule text), $914/yr fee; hosted private_room uncapped', () => {
  const prof = houseProfile(LA_COUNTY_UNINC_J);
  const { est: eh } = estFor(prof, 'entire_home');
  assert.equal(eh.available, true);
  assert.equal(eh.inputs.taxRate.value, 0.12);
  assert.equal(eh.inputs.permitCentsPerYear.value, 91400);
  // 90 nights/yr = 7.5/mo across all 3 scenarios; permit = round(91400/12) = 7617/mo; PNF = 0.
  // The County's TOT page says the 12% is collected on "Rent paid by Transient Guests": the guest pays it on top, so it is not subtracted.
  assert.equal(eh.scenarios.conservative.grossCentsPerYear, 1377000);
  assert.equal(eh.scenarios.conservative.taxAndPermitCentsPerMonth, 7617);
  assert.equal(eh.scenarios.conservative.noiCentsPerYear, (114750 - 17786 - 7617) * 12);
  assert.equal(eh.scenarios.baseline.grossCentsPerYear, 1620000);
  assert.equal(eh.scenarios.baseline.taxAndPermitCentsPerMonth, 7617);
  assert.equal(eh.scenarios.baseline.noiCentsPerYear, (135000 - 20925 - 7617) * 12);
  assert.equal(eh.scenarios.baseline.occupancyTaxCentsPerYear, 16200 * 12);
  assert.equal(eh.scenarios.baseline.taxBorneBy, 'guest');
  assert.equal(eh.scenarios.baseline.guestPaysCentsPerYear, 1620000 + 16200 * 12);
  assert.equal(eh.scenarios.optimistic.grossCentsPerYear, 1782000);
  assert.equal(eh.scenarios.optimistic.taxAndPermitCentsPerMonth, 7617);
  assert.equal(eh.scenarios.optimistic.noiCentsPerYear, (148500 - 23018 - 7617) * 12);
  near(eh.scenarios.baseline.occupancy, 90 / (12 * 30.4));
  const cap = eh.appliedLimits.find((l) => l.kind === 'annual_cap');
  assert.equal(cap?.label, 'Capped at 90 nights a year (Unincorporated LA County, un-hosted stays)');
  assert.deepEqual(cap?.clampedScenarios, ['conservative', 'baseline', 'optimistic']);

  // Hosted stay (private_room): not subject to the 90-night unhosted cap (runs 144/yr = 12/mo), still pays 12% TOT + $914/yr
  const { est: pr } = estFor(prof, 'private_room');
  assert.equal(pr.appliedLimits.some((l) => l.kind === 'annual_cap'), false);
  near(pr.scenarios.baseline.occupancy, 12 / 30.4);
  assert.equal(pr.scenarios.baseline.grossCentsPerYear, 1008000); // 7000 * 12 * 12
  assert.equal(pr.scenarios.baseline.noiCentsPerYear, 1008000 - (13020 + 7617) * 12);
});

test('Verified prohibition suppresses estimate and reports one-line reason and source (ADU & tent stays)', () => {
  const now = '2026-11-29T00:00:00Z';
  // Unincorporated County ADU is unconditionally prohibited.
  const countyProf = houseProfile(LA_COUNTY_UNINC_J, { adu_present: SV(true) });
  const { opp: countyAduOpp, est: countyAdu } = estFor(countyProf, 'adu', now);
  assert.equal(countyAdu.available, false);
  assert.equal(countyAdu.scenarios, null);
  assert.equal(countyAdu.perUnit, null);
  assert.match(countyAdu.prohibited.reason, /strictly prohibits Short-Term Rentals.*ADUs/);
  assert.match(countyAdu.prohibited.sourceUrl, /ttc\.lacounty\.gov/);
  assert.equal(countyAdu.appliedLimits[0].kind, 'prohibition');

  // City of LA ADU that does not qualify (post-2017 / not host's own primary residence) is prohibited and not estimated.
  const cityAduProf = houseProfile(LA_CITY_J, { adu_present: SV(true), adu_is_primary_residence: OWNV(false) });
  const { opp: cityAduOpp, est: cityAdu } = estFor(cityAduProf, 'adu', now);
  assert.equal(cityAduOpp.feasibility.status, 'prohibited');
  assert.equal(cityAdu.available, false);
  assert.equal(cityAdu.scenarios, null);
  assert.match(cityAdu.prohibited.reason, /Primary Residence/);
  assert.match(cityAdu.prohibited.sourceUrl, /planning\.lacity\.gov/);
  // Optimizer rejects it with the rule's reason and source.
  const opt = optimize([cityAduOpp], { adu: cityAdu }, { goal: 'max_net_income', constraints: { includeInvestments: true } });
  assert.deepEqual(opt.selected, []);
  assert.match(opt.rejected[0].reason, /Prohibited.*Primary Residence/);

  // Non-residential tent/campsite in City of LA is prohibited and not estimated.
  const campProf = houseProfile(LA_CITY_J, { equipment_owned: OWNV([]), yard_campsite_available: OWNV(true) });
  const campOpp = identifyOpportunities(campProf, { now }).find((x) => x.categoryKey === 'yard_campsite');
  if (campOpp) {
    const campEst = estimateOpportunity(campOpp, defaultInputs(campOpp, campProf));
    assert.equal(campEst.available, false);
    assert.equal(campEst.scenarios, null);
    assert.ok(campEst.prohibited?.sourceUrl);
  }
});

test('Uncapped place and unverified rules change no number to the cent', () => {
  const { est: austin } = estFor(houseProfile(UNCAPPED_J), 'entire_home');
  assert.equal(austin.inputs.taxRate.tag, 'unavailable');
  assert.equal(austin.inputs.permitCentsPerYear.tag, 'unavailable');
  assert.deepEqual(austin.appliedLimits, []);
  assert.equal(austin.scenarios.conservative.grossCentsPerYear, 1762560);
  assert.equal(austin.scenarios.conservative.noiCentsPerYear, 1489368);
  assert.equal(austin.scenarios.baseline.grossCentsPerYear, 3456000);
  assert.equal(austin.scenarios.baseline.noiCentsPerYear, 2920320);
  assert.equal(austin.scenarios.optimistic.grossCentsPerYear, 4942080);
  assert.equal(austin.scenarios.optimistic.noiCentsPerYear, 4176060);

  // An unverified rule carrying numeric limits in params must NOT alter a single cent.
  const unvOpp = home({
    feasibility: {
      status: 'restricted',
      confidence: 0.3,
      requirements: [],
      rules: [{ ruleId: 'unv/str', summary: 'unverified cap', effect: 'restrict', verified: false, params: { maxDaysPerYear: 60, taxRate: 0.25, permitCentsPerYear: 50000, perNightFeeCents: 1000 } }],
    },
  });
  const unvEst = estimateOpportunity(unvOpp, defaultInputs(unvOpp, null));
  assert.deepEqual(unvEst.appliedLimits, []);
  assert.deepEqual(unvEst.scenarios, austin.scenarios);

  // Non-STR pool estimate in LA City also has no verified flat cost/cap so matches baseline uncapped math to the cent.
  const { est: laPool } = estFor(houseProfile(LA_CITY_J), 'pool');
  assert.equal(laPool.scenarios.baseline.noiCentsPerYear, 652800);
  assert.deepEqual(laPool.appliedLimits, []);
});

test('Seasonal annual cap scales months proportionally so total nights equal cap and noiCentsByMonth sums to year', () => {
  const prof = houseProfile(LA_CITY_J);
  const { opp: ehOpp } = estFor(prof, 'entire_home');
  const season = [0.5, 0.5, 1, 1, 1, 1, 1.5, 1.5, 1, 1, 1, 1];
  const seasonal = estimateOpportunity(ehOpp, withOverrides(defaultInputs(ehOpp, prof), { seasonality: season }, NOW));
  near(seasonal.scenarios.baseline.occupancy, 120 / (12 * 30.4));
  assert.equal(seasonal.scenarios.baseline.noiCentsByMonth.reduce((a, b) => a + b, 0), seasonal.scenarios.baseline.noiCentsPerYear);
  assert.equal(seasonal.scenarios.baseline.grossCentsPerYear, 2160000);
});
