// The area rent beside "Entire home: 12-month lease" outside Los Angeles County: HUD's Small Area Fair Market Rent for the home's ZIP, the
// answer "Your spaces" already holds. A benchmark, as in Los Angeles County: in no figure and no total. Fictional profiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legalIncomeView } from '../legal-income.js';
import { leasePrice } from '../lease-prices.js';
import { priceInputs } from '../price-inputs.js';
import { zipRents } from '../providers/hud-safmr.js';
import { ASSUMED_BEDROOMS, homeRent, roomRent } from '../spaces.js';

const NOW = '2026-12-29T00:00:00Z';
const A = (v, tag = 'measured') => ({ value: v, tag, source: 'test', confidence: 0.9, retrievedAt: NOW });
const place = (countyFips, state = 'CA') => A({ country: 'US', state, countyFips, county: 'Example County', city: 'Example City' });
const ADDRESS = '1 Example St, Example City, CA 92701';
const home = (extra = {}) => ({ attributes: { address: A(ADDRESS), jurisdiction: place('06073'), parcel_id: A('X-1'), property_type: A('single_family'), units: A(1), ...extra }, history: {} });
// HUD's answer for ZIP 92701, as in core/tests/spaces.test.mjs
const HUD = { ID: '92701', SAFMR_0BR: 2350, SAFMR_1BR: 2410, SAFMR_2BR: 2840, SAFMR_3BR: 3860, SAFMR_4BR: 4600 };
const rents = await zipRents('92701', { now: NOW, fetch: async () => new Response(JSON.stringify({ features: [{ attributes: HUD }] }), { headers: { 'content-type': 'application/json' } }) });
const spaces = (more = {}) => ({ rents, bedrooms: null, assumedBedrooms: ASSUMED_BEDROOMS, ...more });
const LEASE = { categoryKey: 'entire_home', stay: 'lease', unit: 'month' };
const price = (profile, s = spaces(), o = LEASE, view = 'house') => leasePrice(o, profile, NOW, { view, spaces: s });
const seen = (profile, s) => legalIncomeView(profile, { now: NOW, view: 'house', residence: 'no', feasibility: { assumptions: {}, demand: {}, ...priceInputs({ profile, now: NOW, view: 'house', spaces: s }) } }).main;
const idea = (m, stay = 'lease') => m.feasibility.assessments.find((a) => a.categoryKey === 'entire_home' && a.stay === stay);

test('a house outside Los Angeles County: the ZIP\'s HUD rent beside the lease, with its source line; the assumed bedroom count is said', () => {
  assert.ok(rents.ok);
  const l = idea(seen(home(), spaces()));
  assert.equal(l.benchmark.monthlyCents, 386000);
  assert.equal(l.benchmark.kind, 'area-rent');
  assert.equal(l.benchmark.source, 'HUD Small Area Fair Market Rents FY2026, ZIP 92701 (area-level; public domain)');
  assert.ok(l.benchmark.label.endsWith('not your net income. HUD Small Area Fair Market Rents FY2026, ZIP 92701, for 3 bedrooms (assumed: no record gives a count; set yours under "Your spaces" and this changes).'), l.benchmark.label);
  assert.equal(l.benchmark.place, 'ZIP 92701');
  assert.match(l.benchmark.caveats.join(' '), /Area-level: .*not a prediction for this home/);
  assert.doesNotMatch(JSON.stringify(l.benchmark), /Los Angeles|metro/);
});

test('it is a benchmark: no figure, no ranking and no total move, and the furnished 30+ day idea has nothing beside it', () => {
  const without = seen(home(), null), withIt = seen(home(), spaces());
  assert.equal(idea(withIt).figure, null);
  assert.equal(idea(withIt).feasible, idea(without).feasible);
  assert.deepEqual([withIt.opt, withIt.ranking, withIt.feasibility.selected], [without.opt, without.ranking, without.feasibility.selected]);
  assert.deepEqual(idea(withIt, 'mid'), idea(without, 'mid'));
  assert.equal(idea(withIt, 'mid').benchmark, undefined);
  const m = seen(home({ bedrooms: A(3) }), spaces()), room = m.feasibility.assessments.find((a) => a.categoryKey === 'private_room' && a.stay === 'lease');
  assert.ok(idea(m).conflicts.some((c) => c.id === room.id), 'the whole home and a room in it are never added up');
});

test('the owner\'s bedroom count, then the record\'s, then the assumed one', () => {
  for (const [n, cents] of [[0, 235000], [1, 241000], [2, 284000], [3, 386000], [4, 460000]]) assert.equal(price(home(), spaces({ bedrooms: n })).priceCents.value, cents, String(n));
  assert.match(price(home(), spaces({ bedrooms: 2 })).about, /for 2 bedrooms \(bedrooms: you said\)\.$/);
  const record = home({ bedrooms: A(4) });
  assert.equal(price(record).priceCents.value, 460000);
  assert.doesNotMatch(price(record).about, /assumed/);
  assert.equal(price(record, spaces({ bedrooms: 2 })).priceCents.value, 284000);
  assert.equal(price(home(), spaces({ bedrooms: 5 })), null, 'HUD publishes no 5-bedroom rent');
  for (let n = 2; n <= 4; n++) assert.ok(price(home(), spaces({ bedrooms: n })).priceCents.value >= roomRent(rents, n).monthly * 100 && price(home(), spaces({ bedrooms: n })).priceCents.value === homeRent(rents, n).monthly * 100, `${n}: the same rent as "Your spaces", not below one room`);
});

test('no verified place, no parcel, no HUD answer, or another ZIP: nothing beside the lease, and today\'s words', () => {
  const today = idea(seen(home(), null));
  assert.equal(today.benchmark, undefined);
  assert.ok(today.excludedBecause.includes('No figure yet: needs your price or rent'), today.excludedBecause.join(' | '));
  const cases = { 'county typed by the owner': [home({ jurisdiction: { ...place('06073'), tag: 'owner-confirmed' } })], 'no county': [home({ jurisdiction: undefined })], 'no parcel': [home({ parcel_id: undefined })],
    'address typed as a detail': [home({ address: A(ADDRESS, 'owner-confirmed') })], 'no ZIP in the looked-up address': [home({ address: A('1 Example St, Example City, CA') })], 'rents of another ZIP': [home({ address: A('1 Example St, Example City, CA 92101') })],
    'HUD did not answer': [home(), spaces({ rents: null })], 'HUD has no rent there': [home(), spaces({ rents: { ok: false } })] };
  for (const [why, [p, s = spaces()]] of Object.entries(cases)) {
    assert.equal(price(p, s), null, why);
    const l = idea(seen(p, s));
    assert.equal(l.benchmark, undefined, why); assert.ok(l.excludedBecause.includes('No figure yet: needs your price or rent'), why);
  }
});

test('a whole house only: no count is assumed for several homes, a unit or land, and no other idea gets this rent', () => {
  assert.equal(price(home({ units: A(3), property_type: A('multi_family') }), spaces({ bedrooms: 2 })), null);
  assert.equal(price(home({ property_type: A('condo') }), spaces(), LEASE, 'condo'), null);
  assert.equal(price(home({ property_type: A('land') })), null);
  for (const categoryKey of ['adu', 'apartment_unit', 'private_room']) assert.equal(price(home({ adu_bedrooms: A(1) }), spaces(), { ...LEASE, categoryKey }), null, categoryKey);
  assert.equal(price(home(), spaces(), { ...LEASE, stay: 'mid' }), null);
});

test('Los Angeles County is exactly as it was, whatever "Your spaces" holds', () => {
  for (const extra of [{}, { bedrooms: A(3) }]) {
    const la = home({ jurisdiction: place('06037'), address: A('1 Example St, Los Angeles, CA 92701'), ...extra });
    const asBefore = seen(la, null);
    for (const bedrooms of [null, 1]) assert.equal(JSON.stringify(seen(la, spaces({ bedrooms }))), JSON.stringify(asBefore));
  }
  // the words of the Los Angeles line, in full
  const la = idea(seen(home({ jurisdiction: place('06037'), bedrooms: A(3) }), spaces())).benchmark;
  assert.deepEqual(Object.keys(la), ['kind', 'source', 'sourceUrl', 'monthlyCents', 'per', 'label', 'adjustments', 'caveats']);
  assert.equal(la.label, 'Benchmark only, not used as this option\'s price: an area-level gross rent (rent plus utilities a tenant pays), not a prediction for this home and not your net income.');
  assert.equal(la.monthlyCents, 376000);
});
