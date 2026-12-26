// Exclusive groups and the ten asset types, through legalIncomeView (the call the estimator page makes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { legalIncomeView } from '../legal-income.js';

const NOW = '2026-12-18T00:00:00Z';
const SV = (value, tag = 'measured') => ({ value, tag, source: 'test', retrievedAt: null, confidence: 0.9 });
const AUSTIN = { country: 'US', state: 'TX', city: 'Austin' };
const profile = (attrs) => ({ attributes: Object.fromEntries(Object.entries({ jurisdiction: AUSTIN, ...attrs }).map(([k, v]) => [k, SV(v)])), history: {} });
const view = (attrs, opts = {}) => legalIncomeView(profile(attrs), { now: NOW, residence: 'yes', ...opts });
const FULL = { property_type: 'single_family', bedrooms: 3, adu_present: true, garage_present: true, parking_spaces: 1, yard_area_sqft: 800, pool_present: true, film_location_available: true };
const RENT = { priceCents: 500000 }; // an owner's rent, so the 30+ day and lease options have figures and compete too
const HOURS = { parking_spot: { unitsPerMonth: 100 } }; // no default parking hours are on file: the owner's number

test('no combined total ever takes two options from one group', () => {
  const overrides = Object.fromEntries(['entire_home', 'private_room', 'adu'].flatMap((k) => [`${k}--30plus`, `${k}--lease`]).map((id) => [id, RENT]));
  Object.assign(overrides, HOURS);
  for (const goal of ['max_net_income', 'min_upfront', 'min_effort', 'privacy', 'fastest_payback']) {
    for (const feasibility of [null, {}]) {
      for (const residence of ['yes', 'no', null]) {
        const L = view(FULL, { goal, overrides, residence, feasibility });
        for (const c of [L.main, L.other].filter(Boolean)) {
          for (const total of [c, c.feasibility].filter(Boolean)) {
            const selected = total.opt.selected;
            assert.ok(total.groups.length >= 5);
            for (const g of total.groups) {
              const taken = g.members.filter((id) => selected.includes(id));
              assert.ok(taken.length <= 1, `${goal}: ${g.id} took ${taken}`);
              assert.equal(g.used, taken[0] ?? null);
            }
          }
        }
      }
    }
  }
});

test('a garage is parking or storage when no separate driveway is on file, and both with one', () => {
  const attrs = { property_type: 'single_family', garage_present: true, parking_spaces: 1 };
  const one = view(attrs, { overrides: HOURS }).main;
  const both = one.opt.selected.filter((id) => id === 'parking_spot' || id === 'garage_storage');
  assert.equal(both.length, 1);
  assert.equal(one.groups.find((g) => g.id === 'garage').used, both[0]);
  const two = view({ ...attrs, driveway_area_sqft: 300 }, { overrides: HOURS }).main;
  assert.deepEqual(two.opt.selected.filter((id) => id === 'parking_spot' || id === 'garage_storage').sort(), ['garage_storage', 'parking_spot']);
  assert.equal(two.groups.some((g) => g.id === 'garage'), false);
});

test('all ten types are listed, and one without a figure never carries a number', () => {
  const L = view({ property_type: 'single_family', bedrooms: 3 });
  const types = L.main.assetTypes;
  assert.deepEqual(types.map((t) => t.id), ['entire_home', 'bedrooms', 'adu', 'medium_term', 'vacation', 'parking', 'storage', 'backyard', 'pool', 'events']);
  const without = types.filter((t) => t.status !== 'estimated');
  assert.deepEqual(without.map((t) => t.id), ['adu', 'medium_term', 'parking', 'storage', 'backyard', 'pool', 'events']);
  for (const t of without) {
    for (const k of ['grossCentsPerYear', 'netCentsPerYear', 'netLowCentsPerYear', 'netHighCentsPerYear', 'occupancy']) assert.equal(t[k], null, `${t.id}.${k}`);
    assert.ok(t.dependsOn && t.eligibility, t.id);
  }
});

test('every estimated row states its occupancy assumption and its expenses', () => {
  for (const r of view(FULL).main.ranking.filter((x) => x.status === 'estimated')) {
    assert.match(r.occupancy, /^Occupancy assumed: [\d.]+ .+ a year.*Source: /, r.id);
    assert.match(r.expenses, /Expenses taken off|No expenses are taken off/, r.id);
  }
});

test('one option per group: the total is what it was before the groups', () => {
  // land with one space: parking only, the owner's 100 hours a month x the $4 default = $4,800 gross a year
  const L = view({ property_type: 'land', parking_spaces: 1 }, { overrides: HOURS }).main;
  assert.deepEqual(L.groups, []);
  assert.deepEqual(L.opt.selected, ['parking_spot']);
  assert.equal(L.opt.totals.grossCentsPerYear, L.estimates.parking_spot.scenarios.baseline.grossCentsPerYear);
  assert.equal(L.opt.totals.noiCentsPerYear, L.estimates.parking_spot.scenarios.baseline.noiCentsPerYear);
  assert.equal(L.opt.totals.grossCentsPerYear, 480000);
});
