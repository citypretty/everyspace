// Reproductions of an outside code review of the estimator -> Host Console handover and the legal net-income figures. Each test
// below failed on the code before the fix it names and passes after it. Expected figures are worked out from the repo's own data
// (core/data/assumptions.js planning defaults, core/data/jurisdictions.js verified rules), as in legal-income.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as H from '../handover.js';
import * as LI from '../legal-income.js';
const { parseAssumptions, encodeAssumptions, describeAssumptions, noAssumptions } = H;
const { legalIncomeView, legalCase, rankOptions } = LI;
const CARRIED_KEYS = H.CARRIED_KEYS ?? [];
const figureRulesApplied = (o) => (LI.figureRulesApplied ? LI.figureRulesApplied(o) : undefined);
import { identifyOpportunities } from '../opportunities.js';
import { defaultInputs, withOverrides, estimateOpportunity } from '../revenue.js';
import { summarizeScanProfile } from '../../estimate/quick-scan.js';

const NOW = '2026-12-19T00:00:00Z';
const SV = (value, tag = 'measured') => ({ value, tag, source: 'test', retrievedAt: null, confidence: 0.9 });
const LA_CITY = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' };
const LA_UNINC = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', unincorporated: true };
const AUSTIN = { country: 'US', state: 'TX', city: 'Austin' };
const house = (jurisdiction, extra = {}) => ({ attributes: { property_type: SV('single_family'), bedrooms: SV(3), lot_area_sqft: SV(6000), ...(jurisdiction ? { jurisdiction: SV(jurisdiction) } : {}), ...extra }, history: {}, geometry: null });
const scan = (profile, opts) => summarizeScanProfile(profile, { type: 'house', now: NOW, ...opts });
const idea = (s, key) => s.ideas.find((i) => i.key === key);
const A = (o) => parseAssumptions(JSON.stringify(o));

/** Every number anywhere in `x` is finite. */
function allFinite(x, path = '$') {
  if (typeof x === 'number') { assert.ok(Number.isFinite(x), `${path} is ${x}`); return; }
  if (Array.isArray(x)) x.forEach((v, i) => allFinite(v, `${path}[${i}]`));
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) allFinite(v, `${path}.${k}`);
}

// ---- A. untrusted URL input -------------------------------------------------------------------------------------------

test('A1: assume= cannot zero or change a verified occupancy tax or registration fee (LA City room stays $5,026.44)', () => {
  const plain = scan(house(LA_CITY), { residence: 'yes' });
  const hostile = scan(house(LA_CITY), { residence: 'yes', assumptions: A({ ov: { private_room: { taxRate: 0, permitCentsPerYear: 0 } } }) });
  assert.equal(idea(plain, 'private_room').net.netCents, 502644);
  assert.equal(idea(hostile, 'private_room').net.netCents, 502644, 'URL-carried tax and fee overrides are ignored');
  const kinds = idea(hostile, 'private_room').net.deductions.map((d) => d.kind);
  assert.ok(kinds.includes('occupancy_tax') && kinds.includes('registration'));
  // and the page is told exactly what was not carried
  const a = A({ ov: { private_room: { taxRate: 0, permitCentsPerYear: 0, platformFeeRate: 0, capacityUnitsPerMonth: 31 } } });
  assert.deepEqual(a.overrides, {});
  assert.deepEqual(a.ignored.map((x) => x.key).sort(), ['capacityUnitsPerMonth', 'permitCentsPerYear', 'platformFeeRate', 'taxRate']);
  assert.match(describeAssumptions(a).join(' '), /not carried over/i);
  for (const k of ['taxRate', 'permitCentsPerYear', 'platformFeeRate', 'capacityUnitsPerMonth']) assert.ok(!CARRIED_KEYS.includes(k), k);
});

test('A2: one invalid field does not throw away the valid ones, and the page says exactly which field was not carried', () => {
  // the review: platformFeeRate 15.5 made the whole set be dropped while the page said "numbers carried over"
  const a = A({ ov: { private_room: { priceCents: 20000, platformFeeRate: 15.5 } } });
  assert.deepEqual(a.overrides, { private_room: { priceCents: 20000 } });
  const s = scan(house(LA_CITY), { residence: 'yes', assumptions: a });
  const est = legalIncomeView(house(LA_CITY), { now: NOW, view: 'house', residence: 'yes', overrides: { private_room: { priceCents: 20000 } } });
  assert.equal(idea(s, 'private_room').net.netCents, est.main.ranking.find((r) => r.id === 'private_room').netCentsPerYear);
  assert.equal(idea(s, 'private_room').net.netCents, 1602444);
  const words = describeAssumptions(a).join(' | ');
  assert.match(words, /price/i);
  assert.match(words, /listing-site fee/i);
});

test('A2: ranges are strict: fractional cents, absurd sizes and bad seasonality are refused field by field', () => {
  const a = A({ ov: {
    private_room: { priceCents: 7000.25, unitsPerMonth: 24 },
    entire_home: { priceCents: 1e308 },
    adu: { priceCents: -5, seasonality: [1, 1, 1] },
    pool: { seasonality: [0.5, 1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], priceCents: 2500 },
    parking_spot: { unitsPerMonth: 1e9, cleaningCentsPerBooking: 2000.5, bookingsPerMonth: 4 },
  } });
  assert.deepEqual(a.overrides, {
    private_room: { unitsPerMonth: 24 },
    pool: { seasonality: [0.5, 1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], priceCents: 2500 },
    parking_spot: { bookingsPerMonth: 4 },
  });
  assert.deepEqual(a.rejected.map((x) => `${x.id}.${x.key}`).sort(),
    ['adu.priceCents', 'adu.seasonality', 'entire_home.priceCents', 'parking_spot.cleaningCentsPerBooking', 'parking_spot.unitsPerMonth', 'private_room.priceCents']);
  // the encoder never writes what the parser would refuse
  assert.equal(encodeAssumptions({ ...noAssumptions(), overrides: { private_room: { priceCents: 7000.25, taxRate: 0 } } }), '');
});

test('A4: an overflowing override never becomes "$0" or NaN: the figure is not available', () => {
  // straight into the core (the estimator page's own path), bypassing the URL checks
  const p = house(LA_CITY);
  const L = legalIncomeView(p, { now: NOW, view: 'house', residence: 'yes', overrides: { private_room: { priceCents: 1e308 } } });
  const row = L.main.ranking.find((r) => r.id === 'private_room');
  assert.notEqual(row.status, 'estimated');
  allFinite(L.main.ranking);
  // through the Host Console: the link's value is refused before it reaches the core, the default price is used, and the page is told
  const a = A({ ov: { private_room: { priceCents: 1e308 } } });
  assert.deepEqual(a.rejected, [{ id: 'private_room', key: 'priceCents' }]);
  const s = scan(house(LA_CITY), { residence: 'yes', assumptions: a });
  allFinite(s.ideas);
  assert.equal(idea(s, 'private_room').net.netCents, 502644);
  // and even if a caller hands the scan an unchecked object, the scan checks it again
  const raw = scan(house(LA_CITY), { residence: 'yes', assumptions: { ...noAssumptions(), overrides: { private_room: { priceCents: 1e308, taxRate: 0 } } } });
  allFinite(raw.ideas);
  assert.equal(idea(raw, 'private_room').net.netCents, 502644);
});

// ---- B. local rules not applied ------------------------------------------------------------------------------------------

test('B: a chosen place is honoured when the lookup found only the state and county (LA City, not living there: room not permitted)', () => {
  const partial = house({ country: 'US', state: 'CA', countyFips: '06037' });
  const s = scan(partial, { residence: 'no', rulePlace: 'us-ca-los-angeles' });
  assert.equal(idea(s, 'private_room').net.status, 'not_permitted');
  assert.equal(s.income.askPlace, true, 'the place chooser stays on screen');
  // not chosen: rules not applied, and said so for the figure
  const none = scan(partial, { residence: 'no' });
  assert.equal(none.income.askPlace, true);
  assert.equal(idea(none, 'private_room').rulesApplied, false);
  // a place that contradicts the lookup is never used (Texas is not Los Angeles)
  const tx = scan(house(AUSTIN), { residence: 'no', rulePlace: 'us-ca-los-angeles' });
  assert.equal(idea(tx, 'private_room').net.status, 'estimated');
  assert.equal(idea(tx, 'private_room').rulesApplied, false);
});

test('B: every figure says whether local rules were applied to it: other place, unsupported place, a lease under LA City', () => {
  const other = scan(house(null), { residence: 'yes', rulePlace: 'other' });
  assert.ok(other.ideas.filter((i) => i.net?.status === 'estimated').every((i) => i.rulesApplied === false));
  assert.equal(other.income.anyUnchecked, true);
  const austin = scan(house(AUSTIN), { residence: 'yes' });
  assert.equal(idea(austin, 'private_room').rulesApplied, false);
  assert.equal(austin.income.anyUnchecked, true);
  const la = scan(house(LA_CITY), { residence: 'yes', assumptions: A({ ov: { 'entire_home--lease': { priceCents: 300000 } } }) });
  assert.equal(idea(la, 'private_room').rulesApplied, true);
  assert.equal(idea(la, 'entire_home--lease').net.status, 'estimated');
  assert.equal(idea(la, 'entire_home--lease').rulesApplied, false, 'lease rules are not on file');
  assert.equal(la.income.anyUnchecked, true);
});

// ---- C. arithmetic ------------------------------------------------------------------------------------------------------

test('C: a 12-month lease of the whole home and a lease of one of its rooms cannot be picked together', () => {
  const p = house(AUSTIN);
  const c = legalCase(p, identifyOpportunities(p, { now: NOW }), { now: NOW, residence: 'yes', constraints: { allowUnknownRegulatory: true, resourceCapacity: { home_interior: 2 } },
    overrides: { 'entire_home--lease': { priceCents: 400000 }, 'private_room--lease': { priceCents: 100000 } } });
  const leases = c.opt.selected.filter((id) => /--(lease|30plus)$/.test(id) || id === 'entire_home' || id === 'private_room');
  const home = leases.filter((id) => id.startsWith('entire_home')), room = leases.filter((id) => id.startsWith('private_room'));
  assert.ok(!(home.length && room.length), `picked ${leases.join(', ')}`);
  for (const o of c.opps) for (const x of o.conflictsWith ?? []) assert.ok(c.opps.find((y) => y.id === x)?.conflictsWith?.includes(o.id) ?? true, `${o.id} <-> ${x} symmetric`);
});

test('C: the shared night cap holds in the scenario being optimised, not only the baseline', () => {
  const p = house(LA_CITY);
  const ov = { adu: { unitsPerMonth: 5 }, private_room: { unitsPerMonth: 5 }, entire_home: { unitsPerMonth: 1 } };
  for (const scenario of ['conservative', 'baseline', 'optimistic']) {
    const c = legalCase(p, identifyOpportunities(p, { now: NOW, includeInvestmentIdeas: true }), { now: NOW, residence: 'yes', overrides: ov, scenario, constraints: { allowUnknownRegulatory: true, includeInvestments: true } });
    const nights = c.opt.selected.filter((id) => (c.estimates[id]?.appliedLimits ?? []).some((l) => l.kind === 'annual_cap'))
      .reduce((t, id) => t + c.estimates[id].perUnit[scenario].unitsPerYear, 0);
    assert.ok(nights <= 120 + 1e-6, `${scenario}: ${nights} nights sold under a 120-night cap (${c.opt.selected.join(', ')})`);
  }
});

test('C: a per-unit night cap is shown per unit when several units are offered', () => {
  const p = house(LA_CITY);
  const o = { ...identifyOpportunities(p, { now: NOW }).find((x) => x.id === 'entire_home'), id: 'apartment_unit', categoryKey: 'apartment_unit', quantity: 2 };
  const e = estimateOpportunity(o, defaultInputs(o, p));
  const row = rankOptions([o], { apartment_unit: e })[0];
  assert.equal(row.cap.quantity, 2);
  assert.equal(row.cap.perUnitNights, 120);
  assert.equal(row.cap.nights, 240);
  assert.match(row.cap.label, /per unit/i);
});

test('C: typing the same occupancy tax rate the County rule already has does not move it from the guest to the host', () => {
  const p = house(LA_UNINC);
  const base = scan(p, { residence: 'yes' });
  const L = legalIncomeView(p, { now: NOW, view: 'house', residence: 'yes', overrides: { private_room: { taxRate: 0.12 } } });
  assert.equal(L.main.ranking.find((r) => r.id === 'private_room').netCentsPerYear, idea(base, 'private_room').net.netCents);
  assert.equal(idea(base, 'private_room').net.netCents, 760356);
});

test('C: every ranked net equals its gross less the deductions it lists (cleaning summed month by month, not from a rounded average)', () => {
  const p = house(LA_CITY);
  const ov = { private_room: { unitsPerMonth: 22, bookingsPerMonth: 5, cleaningCentsPerBooking: 2000, seasonality: [0.5, 1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] } };
  const L = legalIncomeView(p, { now: NOW, view: 'house', residence: 'yes', overrides: ov });
  const row = L.main.ranking.find((r) => r.id === 'private_room');
  assert.equal(row.deductions.find((d) => d.kind === 'cleaning').cents, 54548);
  for (const r of L.main.ranking.filter((x) => x.status === 'estimated')) {
    assert.equal(r.grossCentsPerYear - r.deductions.filter((d) => d.subtracted).reduce((t, d) => t + d.cents, 0), r.netCentsPerYear, r.id);
  }
});

test('C: a cleaning cost with no booking count is listed as not included, not silently dropped; missing costs are named', () => {
  const p = house(null);
  const L = legalIncomeView(p, { now: NOW, view: 'house', residence: 'yes', overrides: { private_room: { cleaningCentsPerBooking: 10000 } } });
  const row = L.main.ranking.find((r) => r.id === 'private_room');
  assert.equal(row.netCentsPerYear, 851760);
  assert.ok(row.notIncluded.some((t) => /cleaning/i.test(t) && /bookings/i.test(t)), row.notIncluded.join(' | '));
  assert.ok(row.notIncluded.some((t) => /utilities/i.test(t)));
  assert.ok(row.notIncluded.some((t) => /insurance/i.test(t)));
  const s = scan(p, { residence: 'yes', assumptions: A({ ov: { private_room: { cleaningCentsPerBooking: 10000 } } }) });
  assert.deepEqual(idea(s, 'private_room').net.notIncluded, row.notIncluded);
});

test('C: a small listing-site fee is labelled with its real rate (0.04%, not 0%)', () => {
  const p = house(null);
  const o = identifyOpportunities(p, { now: NOW }).find((x) => x.id === 'private_room');
  const e = estimateOpportunity(o, withOverrides(defaultInputs(o, p), { platformFeeRate: 0.0004 }, NOW));
  const d = rankOptions([o], { private_room: e })[0].deductions.find((x) => x.kind === 'listing_fee');
  assert.equal(d.cents, 408);
  assert.match(d.label, /0\.04%/);
});

test('figureRulesApplied: true only for a figure a verified local rule was applied to', () => {
  const la = legalIncomeView(house(LA_CITY), { now: NOW, view: 'house', residence: 'yes' });
  assert.equal(figureRulesApplied(la.main.opps.find((o) => o.id === 'private_room')), true);
  assert.equal(figureRulesApplied(la.main.opps.find((o) => o.id === 'private_room--lease')), false);
  const au = legalIncomeView(house(AUSTIN), { now: NOW, view: 'house', residence: 'yes' });
  assert.equal(figureRulesApplied(au.main.opps.find((o) => o.id === 'private_room')), false);
});

test('HOA: "my HOA does not allow rentals" travels with the link, and the Host Console scan of that condo then shows no rental figure', () => {
  const condo = { attributes: { property_type: SV('condo'), bedrooms: SV(3), jurisdiction: SV(LA_CITY) }, history: {}, geometry: null };
  const a = parseAssumptions(encodeAssumptions({ ...noAssumptions(), hoaNo: true }));
  assert.equal(a.hoaNo, true);
  assert.match(describeAssumptions(a).join(' '), /HOA does not allow rentals/);
  const open = summarizeScanProfile(condo, { type: 'condo', now: NOW, residence: 'yes' });
  assert.ok(open.ideas.some((i) => i.net?.status === 'estimated'), 'without the answer the condo shows figures');
  const held = summarizeScanProfile(condo, { type: 'condo', now: NOW, residence: 'yes', assumptions: a });
  assert.equal(held.ideas.filter((i) => i.net?.status === 'estimated').length, 0, 'with it, no rental figure');
  // only the restrictive answer travels: a link saying "yes" changes nothing
  assert.equal(parseAssumptions(JSON.stringify({ hoa: 'yes' })).hoaNo, false);
});
