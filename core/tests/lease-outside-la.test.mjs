// The area rent beside "Entire home: 12-month lease" outside Los Angeles County: HUD's Small Area Fair Market Rent for the home's ZIP, the
// answer "Your spaces" already holds. A benchmark, as in Los Angeles County: in no figure and no total. Fictional profiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legalIncomeView } from '../legal-income.js';
import { leasePrice } from '../lease-prices.js';
import { priceInputs } from '../price-inputs.js';
import { zipRents } from '../providers/hud-safmr.js';
import { buildSpaces, homeRent, roomRent } from '../spaces.js';

const NOW = '2026-12-29T00:00:00Z';
const A = (v, tag = 'measured') => ({ value: v, tag, source: 'test', confidence: 0.9, retrievedAt: NOW });
const place = (countyFips, state = 'CA') => A({ country: 'US', state, countyFips, county: 'Example County', city: 'Example City' });
const ADDRESS = '1 Example St, Example City, CA 92701';
const home = (extra = {}) => ({ attributes: { address: A(ADDRESS), jurisdiction: place('06073'), parcel_id: A('X-1'), property_type: A('single_family'), units: A(1), ...extra }, history: {} });
// HUD's answer for ZIP 92701, as in core/tests/spaces.test.mjs
const HUD = { ID: '92701', SAFMR_0BR: 2350, SAFMR_1BR: 2410, SAFMR_2BR: 2840, SAFMR_3BR: 3860, SAFMR_4BR: 4600 };
const rents = await zipRents('92701', { now: NOW, fetch: async () => new Response(JSON.stringify({ features: [{ attributes: HUD }] }), { headers: { 'content-type': 'application/json' } }) });
const spaces = (more = {}) => ({ rents, bedrooms: null, ...more });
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

test('a ZIP that crosses the county line: the Los Angeles metro table\'s rent is not used for a home on the other side', async () => {
  for (const zip of ['90630', '90623', '90631', '91362', '93063', '91709']) {
    const metro = await zipRents(zip, { now: NOW, fetch: async () => { throw new Error('not asked'); } }, home({ jurisdiction: place('06037') }));
    assert.ok(metro.ok, zip);
    const oc = home({ jurisdiction: place('06059'), address: A(`1 Example St, Example City, CA ${zip}`), bedrooms: A(3) }), s = spaces({ rents: metro });
    assert.equal(price(oc, s), null, zip);
    const l = idea(seen(oc, s));
    assert.equal(l.benchmark, undefined, zip); assert.ok(l.excludedBecause.includes('No figure yet: needs your price or rent'), zip);
  }
});

test('the bedroom count is the one "Your spaces" uses, a record of 0 included', () => {
  for (const bedrooms of [undefined, 0, 1, 2, 3, 4]) for (const said of [null, 0, 1, 2, 4]) {
    const p = home(bedrooms === undefined ? {} : { bedrooms: A(bedrooms) }), why = `record ${bedrooms}, said ${said}`;
    const card = buildSpaces({ profile: p, geometry: null, rents, answers: { isHome: true, bedrooms: said } }), whole = card.spaces.find((s) => s.id === 'home').uses.find((u) => u.id === 'lease');
    const b = price(p, spaces({ bedrooms: said }));
    assert.equal(b.priceCents.value, whole.monthly * 100, why);
    assert.equal(/assumed/.test(b.about), said === null && !card.facts.bedroomsOnRecord, why);
  }
  assert.match(price(home({ bedrooms: A(0) })).about, /for 3 bedrooms \(assumed/);
  assert.equal(price(home({ bedrooms: A(0, 'owner-confirmed') })), null, 'the owner typed 0: no count is put in its place');
});

test('commercial property gets no whole-home rent, whatever its record or the owner says of bedrooms', () => {
  for (const extra of [{}, { bedrooms: A(3) }, { bedrooms: A(3, 'owner-confirmed') }]) for (const bedrooms of [null, 2]) assert.equal(price(home({ property_type: A('commercial'), ...extra }), spaces({ bedrooms })), null);
});

test('504 Los Angeles County profiles: the same with and without what "Your spaces" holds', () => {
  let n = 0;
  const maybe = (k, v, tag) => (v === null ? {} : { [k]: A(v, tag) });
  for (const type of ['single_family', 'multi_family', 'condo', 'commercial', 'land', null]) for (const beds of [null, 0, 1, 2, 3, 4, 5]) for (const units of [null, 1, 2]) for (const tag of ['measured', 'owner-confirmed']) for (const view of ['house', 'condo']) {
    const la = home({ jurisdiction: place('06037'), ...maybe('property_type', type), units: undefined, ...maybe('units', units), ...maybe('bedrooms', beds, tag) });
    for (const categoryKey of ['entire_home', 'adu', 'apartment_unit']) assert.deepEqual(price(la, spaces({ bedrooms: 2 }), { ...LEASE, categoryKey }, view), price(la, null, { ...LEASE, categoryKey }, view));
    n++;
  }
  assert.equal(n, 504);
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
