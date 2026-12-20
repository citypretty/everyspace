// Outside review findings #14 (garage storage: no double-counted occupancy, upper gross never above the source's occupied benchmark) and
// #15 (HUD gross rent is a labelled benchmark, never host net; headline, ranking and texts follow the real price source). Fictional profiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legalIncomeView } from '../legal-income.js';
import { commercialPrice, PUBLIC_STORAGE_LA_2025 } from '../commercial-prices.js';
import { HUD_FMR_LA } from '../data/hud-fmr-la.js';
import { priceInputs } from '../price-inputs.js';
import { buildSummary } from '../handoff-summary.js';

const NOW = '2026-12-19T00:00:00Z';
const A = (v, tag = 'measured') => ({ value: v, tag, source: 'test', confidence: 0.9, retrievedAt: NOW });
const LA = { jurisdiction: A({ country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' }), parcel_id: A('9990-001-001'), property_key: { ...A('lac-ain:9990001001'), hidden: true } };
const house = (extra = {}) => ({ attributes: { ...LA, property_type: A('single_family'), units: A(1), bedrooms: A(2), bathrooms: A(1), living_area_sqft: A(1100), lot_area_sqft: A(5000),
  garage_present: A(true, 'owner-confirmed'), garage_area_sqft: A(200, 'owner-confirmed'), ...extra }, history: {} });

const view = (profile, fns) => legalIncomeView(profile, { now: NOW, view: 'house', residence: 'yes', feasibility: { assumptions: {}, demand: {}, ...fns } });
const row = (v, pred) => v.main.feasibility.assessments.find(pred);

test('#14 garage storage: the upper gross never exceeds the occupied-space benchmark, and the vacancy in the per-available figure is not taken off twice', () => {
  const p = house();
  const v = view(p, { priceFor: (o) => commercialPrice(o, p, NOW, { view: 'house' }) });
  const g = row(v, (a) => a.categoryKey === 'garage_storage' && a.figure);
  assert.ok(g, 'garage storage has a figure');
  const benchmark = Math.round(PUBLIC_STORAGE_LA_2025.realizedRentPerOccupiedSqftYear * 200 * 100); // $7,152 a year for 200 sq ft
  assert.ok(g.figure.grossHi <= benchmark, `upper gross ${g.figure.grossHi} <= ${benchmark}`);
  assert.equal(g.figure.priceRange.kind, 'commercial');
  // no gross at a price endpoint is ever above the benchmark either
  for (const k of ['grossAtLowPrice', 'grossAtHighPrice', 'grossAtPrice']) if (typeof g.figure.priceRange[k] === 'number') assert.ok(g.figure.priceRange[k] <= benchmark, k);
  // the per-available-sq-ft figure already includes empty space: it is not used as a lower PRICE that occupancy is then applied to again
  assert.equal(g.figure.priceRange.loCents, null);
  assert.equal(g.figure.priceRange.benchmarkGrossCentsPerYear, benchmark);
});

test('#14 a listed-price range is a price sensitivity at the baseline volume, without the scenario price multipliers', () => {
  const p = house();
  const sp = { priceCents: { value: 10000, unit: 'cents', tag: 'estimated', confidence: 0.3, source: 'fixture listed prices', retrievedAt: NOW }, range: { loCents: 8000, hiCents: 12000, unit: 'night' }, adjustments: [], caveats: [], kind: 'listed' };
  const v = view(p, { priceFor: (o) => (o.categoryKey === 'entire_home' && o.stay === 'short' ? sp : null) });
  const e = row(v, (a) => a.categoryKey === 'entire_home' && a.stay === 'short' && a.figure?.priceRange);
  assert.ok(e);
  const base = v.main.feasibility.estimates?.[e.id]?.scenarios?.baseline?.grossCentsPerYear ?? null;
  const baseline = e.figure.priceRange.grossAtPrice;
  assert.equal(typeof baseline, 'number');
  assert.equal(e.figure.priceRange.grossAtLowPrice, Math.round(baseline * 0.8));
  assert.equal(e.figure.priceRange.grossAtHighPrice, Math.round(baseline * 1.2));
  if (base !== null) assert.equal(baseline, base);
});

test('#15 HUD gross rent is a labelled benchmark, never the lease price: no figure, not chosen, the benchmark is carried with its label', () => {
  const p = house();
  const fns = priceInputs({ profile: p, now: NOW, view: 'house', asking: null });
  const lease = { categoryKey: 'entire_home', stay: 'lease', unit: 'month' };
  assert.equal(fns.priceFor(lease), null);
  assert.equal(fns.benchmarkFor(lease).priceCents.value, HUD_FMR_LA.monthlyDollars[2] * 100);
  const v = view(p, fns);
  const l = row(v, (a) => a.categoryKey === 'entire_home' && a.stay === 'lease');
  assert.equal(l.figure, null);
  assert.equal(l.benchmark.kind, 'area-rent');
  assert.equal(l.benchmark.monthlyCents, HUD_FMR_LA.monthlyDollars[2] * 100);
  assert.match(l.benchmark.label, /gross/i);
  assert.match(l.benchmark.label, /not .*net/i);
  assert.ok(!v.main.feasibility.selected.includes(l.id), 'the lease is not in the realistic net on a benchmark');
  assert.ok(!v.main.ranking.some((r) => r.id === l.id && r.status === 'estimated'), 'no ranked figure from the benchmark');
  // the hand-off says the same: no price basis "area rent", a benchmark instead
  const s = buildSummary({ profile: p, address: '100 Sample Ave, Los Angeles, CA 90001', residence: 'yes', feasibility: v.main.feasibility, ranking: v.main.ranking, opps: v.main.opps, now: NOW, ownership: 'house' });
  const so = s.options.find((o) => o.id === l.id);
  assert.notEqual(so.priceBasis, 'area rent');
  assert.equal(so.benchmark.kind, 'area-rent');
  assert.equal(so.benchmark.monthlyCents, HUD_FMR_LA.monthlyDollars[2] * 100);
  assert.ok(s.sources.includes(HUD_FMR_LA.sourceUrl));
});
