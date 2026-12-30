// What an addition costs to build comes from a published building cost, never from a value declared on a permit (example homes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSpaces } from '../spaces.js';
import { ADD_COSTS } from '../data/space-prices.js';

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const { _credit, ...R } = JSON.parse(read('./fixtures/spaces-recorded.json'));
const run = (k, change = {}, geometry = R[k].geometry) => buildSpaces({ profile: { attributes: { ...R[k].attributes, ...change } }, geometry, rents: R[k].rents, city: R[k].city, answers: { isHome: true } });
const add = (r, id) => r.additions.find((a) => a.id === id);
const place = (city, countyFips, state = 'CA') => ({ jurisdiction: { value: { country: 'US', state, countyFips, city }, tag: 'measured' } });
const DECLARED = /declared|permit value|valuation|LADBS|data\.lacity\.org|pi9x-tg5x/i;
/** The only pages a building cost may come from. A new one is added here on purpose, after reading what it measures. */
const COST_PAGES = ['https://buildadvisorca.com/california-remodel-cost-index/', 'https://creativecommons.org/licenses/by/4.0/', 'https://ternercenter.berkeley.edu/blog/cci-adu-survey', 'https://afdc.energy.gov/fuels/electricity_infrastructure_development.html'];

test('no row of ADD_COSTS cites declared permit values, and each names a known cost page', () => {
  for (const [id, row] of Object.entries(ADD_COSTS)) {
    assert.doesNotMatch(JSON.stringify(row), DECLARED, id);
    const sources = [...row.sources, ...(row.state?.sources ?? [])];
    assert.ok(row.sources.length && sources.every((s) => COST_PAGES.includes(s.url)), id);
  }
});

test('no cost or payback that is worked out rests on a declared value, in any place', () => {
  const places = [{}, place('Los Angeles', '06037'), place('Example City', '06037'), place('Ventura', '06111'), place('Irvine', '06059'), place('Austin', '48453', 'TX')];
  for (const k of Object.keys(R)) for (const change of places) for (const a of run(k, change).additions) {
    if (!a.cost) { assert.equal(a.payback, null, `${k} ${a.id}: no cost, no payback`); continue; }
    assert.doesNotMatch(JSON.stringify(a.cost), DECLARED, `${k} ${a.id}`);
    assert.ok(a.cost.sources.every((s) => COST_PAGES.includes(s.url)), `${k} ${a.id}`);
    if (a.payback) assert.deepEqual(a.payback, { low: a.cost.low / a.addedMonthly / 12, high: a.cost.high / a.addedMonthly / 12 });
  }
  for (const f of ['../spaces.js', '../../estimate/your-spaces.js']) assert.doesNotMatch(read(f), /adu-declared-costs|declaredCost|data-declared/, f);
});

test('an 800 sq ft ADU: $269,000 to $403,500, not $100,800 to $200,000', () => {
  const a = add(run('house'), 'adu');
  assert.deepEqual([a.sqft, a.cost.low, a.cost.high, a.payback.low.toFixed(1), a.payback.high.toFixed(1)], [800, 269000, 403500, '8.8', '13.2']);
  assert.match(a.cost.note, /^Build Advisor CA estimate, November 2026, not a quote: \$269,000 to \$403,500 for 800 sq ft, lowest to highest of three finish levels$/);
  assert.equal(a.cost.short, 'before design, permits, city fees and contingency');
});

test('a 400 sq ft garage conversion: $140,000 to $197,500, not $40,000 to $100,000', () => {
  // the example garage outline, shrunk about its first corner until it is 400 sq ft
  const now = add(run('house'), 'garage_home'), g = structuredClone(R.house.geometry);
  const full = JSON.stringify(now.where.coordinates), b = g.buildings.find((x) => JSON.stringify(x.polygon.coordinates) === full);
  let a = null;
  for (let s = 1; s > 0.3 && a?.sqft !== 400; s -= 0.002) {
    const [x0, y0] = now.where.coordinates[0][0];
    b.polygon = { type: 'Polygon', coordinates: now.where.coordinates.map((ring) => ring.map(([x, y]) => [x0 + (x - x0) * s, y0 + (y - y0) * s])) };
    a = add(run('house', {}, g), 'garage_home') ?? null;
  }
  assert.deepEqual([a.sqft, a.cost.low, a.cost.high], [400, 140000, 197500]);
  assert.ok(a.payback.low > 5, 'was 1.7 years or so at the declared low end');
  assert.doesNotMatch(a.cost.note, /Scaled/);
});

test('another size is scaled from the published one and says so; the junior unit is shown at its published size', () => {
  const small = add(run('duplex'), 'garage_home');
  assert.deepEqual([small.sqft, small.cost.low, small.cost.high], [320, 112000, 158000]);
  assert.match(small.cost.note, /for 400 sq ft, .*\. Scaled here to 320 sq ft; a smaller one can cost more per sq ft$/);
  assert.match(add(run('house'), 'garage_home').cost.note, /\. Scaled here to 800 sq ft$/);
  const j = add(run('house'), 'jadu');
  assert.deepEqual([j.cost.low, j.cost.high], [84500, 106500]);
  assert.match(j.cost.note, /for 400 sq ft, mid-range finishes$/);
});

test('a bedroom, a shed and an RV pad have no cost on file: no payback, never in the total, and the earning stays', () => {
  const r = run('house'), rv = add(run('triplex'), 'rv_pad');
  assert.deepEqual(['bedroom', 'shed'].map((id) => [add(r, id).cost, add(r, id).payback, add(r, id).addedMonthly]), [[null, null, 688], [null, null, 339]]);
  assert.deepEqual([rv.cost, rv.payback], [null, null]);
  for (const k of Object.keys(R)) for (const id of run(k).withAdditions.ids) assert.ok(!['bedroom', 'shed', 'rv_pad'].includes(id), `${k} ${id}`);
  assert.match(read('../../estimate/your-spaces.js'), /'Cost not on file'/);
});

test('what each addition earns is what 194c722 gave', () => {
  const earns = Object.fromEntries(Object.keys(R).map((k) => { const r = run(k); return [k, [r.best.total, Object.fromEntries(r.additions.map((a) => [a.id, a.addedMonthly]).sort())]]; }));
  assert.deepEqual(earns, JSON.parse('{"triplex":[5100,{"adu":2550,"rv_pad":null,"shed":339}],"house":[3231,{"adu":2550,"bedroom":688,"garage_home":1985,"jadu":957,"shed":339}],"duplex":[3715,{"garage_home":1725,"rv_pad":null,"shed":339}],"fourplex":[12000,{"shed":339}],"duplexGarage":[3770,{"ev":null,"garage_home":1930}],"noRecord":[2266,{"ev":null,"jadu":867}],"smallHouse":[2666,{"adu":2550,"bedroom":688,"jadu":957,"parking":310,"rv_pad":null,"shed":339}],"apartments":[0,{}]}'));
  const { withAdditions: w } = run('house');
  assert.deepEqual([w.added, w.total, w.costLow, w.costHigh, w.costShort], [5492, 8723, 633500, 905000, 'before design, permits, city fees and contingency']);
});
