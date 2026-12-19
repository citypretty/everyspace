// Property-based: hostile `assume=` texts (the estimator -> Host Console link, which anyone can write) and hostile saved ideas fed
// through the same code the Host Console runs. For every generated input: no exception, no NaN or Infinity anywhere in what the page
// is given, no verified tax rate or registration fee changed, and every figure is exactly the one core/legal-income.js produces for
// the numbers that were accepted. Seeded, so a failure is reproducible from the case number in its message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAssumptions, describeAssumptions, carriedOverrides } from '../handover.js';
import { legalIncomeView } from '../legal-income.js';
import { INPUT_KEYS } from '../revenue.js';
import { summarizeScanProfile } from '../../estimate/quick-scan.js';
import { advise } from '../advisor.js';

const NOW = '2026-12-19T00:00:00Z';
const SV = (value) => ({ value, tag: 'measured', source: 'test', retrievedAt: null, confidence: 0.9 });
const PLACES = {
  'LA City': { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' },
  'LA County': { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', unincorporated: true },
  Austin: { country: 'US', state: 'TX', city: 'Austin' },
  none: null,
};
const house = (j) => ({ attributes: { property_type: SV('single_family'), bedrooms: SV(3), lot_area_sqft: SV(6000), usable_yard_sqft: SV(900), pool_present: SV(true), ...(j ? { jurisdiction: SV(j) } : {}) }, history: {}, geometry: null });

let seed = 20261219;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const IDS = ['private_room', 'entire_home', 'adu', 'pool', 'backyard', 'parking_spot', 'garden_plot', 'entire_home--30plus', 'private_room--lease', 'entire_home--lease', '__proto__', 'constructor', 'BAD ID', 'x'];
const KEYS = [...INPUT_KEYS, 'nonsense', '__proto__', 'value'];
const VALUES = [0, 1, -1, 0.5, 7000.25, 20000, 1e308, -1e308, 1e9, 1e21, 2 ** 53 + 1, 'free', '100', null, true, [], {}, { value: 1e308 }, { value: 30000 },
  Array(12).fill(1), Array(12).fill(1e308), [0.5, 1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], Array(12).fill(-1), Array(13).fill(1), 15.5, 0.12, 0.0004, 744, 745];

/** A hostile assume= text: sometimes valid JSON of the right shape with hostile values, sometimes junk. */
function hostileText() {
  const r = rnd();
  if (r < 0.05) return pick(['', 'null', '[]', '{', 'x'.repeat(5000), '{"ov":1e999}', '{"ov":{"private_room":{"priceCents":1e999}}}', '{"ov":{"private_room":{"priceCents":NaN}}}']);
  const ov = {};
  for (let i = 0, n = 1 + Math.floor(rnd() * 4); i < n; i++) {
    const f = {};
    for (let j = 0, m = 1 + Math.floor(rnd() * 5); j < m; j++) f[pick(KEYS)] = pick(VALUES);
    ov[pick(IDS)] = f;
  }
  const o = { ov };
  if (rnd() < 0.3) o.place = pick(['us-ca-los-angeles', 'us-ca-los-county-uninc', 'other', '../etc', 7]);
  if (rnd() < 0.2) o.maxup = pick(VALUES);
  if (rnd() < 0.2) o.goal = pick(['privacy', 'make_me_rich', 1]);
  if (rnd() < 0.2) o.hoa = pick(['no', 'yes', 1]);
  return JSON.stringify(o).replace(/"__N__"/g, 'NaN');
}

/** Every number anywhere in `x` is finite, and no string says NaN or Infinity. */
function clean(x, where) {
  const walk = (v, p) => {
    if (typeof v === 'number') assert.ok(Number.isFinite(v), `${where}: ${p} is ${v}`);
    else if (typeof v === 'string') assert.ok(!/NaN|Infinity/.test(v), `${where}: ${p} says "${v}"`);
    else if (Array.isArray(v)) v.forEach((y, i) => walk(y, `${p}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, y] of Object.entries(v)) walk(y, `${p}.${k}`);
  };
  walk(x, '$');
}

test('property: 400 hostile assume= texts through the Host Console scan: no throw, no NaN, verified deductions unchanged, only core figures', () => {
  seed = Number(process.env.HOSTILE_SEED ?? 20261219);
  const baseline = {};
  for (const [name, j] of Object.entries(PLACES)) {
    for (const residence of ['yes', 'no', null]) baseline[`${name}/${residence}`] = summarizeScanProfile(house(j), { type: 'house', now: NOW, residence });
  }
  for (let i = 0; i < 400; i++) {
    const text = hostileText();
    const [name, j] = pick(Object.entries(PLACES));
    const residence = pick(['yes', 'no', null]);
    const where = `case ${i} (${name}, ${residence}): ${text.slice(0, 160)}`;
    let A, s;
    assert.doesNotThrow(() => { A = parseAssumptions(text); }, where);
    assert.doesNotThrow(() => describeAssumptions(A), where);
    clean(describeAssumptions(A), where);
    // the place of rules is not part of this property (it may legitimately change every figure): the looked-up place is used
    assert.doesNotThrow(() => { s = summarizeScanProfile(house(j), { type: 'house', now: NOW, residence, assumptions: { ...A, rulePlace: '' } }); }, where);
    assert.equal(s.income.error, false, where);
    clean(s.ideas, where);
    // 1. every figure on the page is exactly core's, for the numbers that were accepted
    const L = legalIncomeView(house(j), { now: NOW, view: 'house', residence, overrides: carriedOverrides(A.overrides), goal: A.goal, includeInvestments: A.includeInvestments,
      onlyKnownRules: A.onlyKnownRules, noStrangers: A.noStrangers, maxUpfrontCents: A.maxUpfrontCents });
    const rows = new Map(L.main.ranking.map((r) => [r.id, r]));
    for (const idea of s.ideas.filter((x) => x.net)) {
      const r = rows.get(idea.key);
      assert.ok(r, `${where}: ${idea.key} is not a core option`);
      assert.equal(idea.net.netCents, r.netCentsPerYear, `${where}: ${idea.key} net`);
      assert.equal(idea.net.grossCents, r.grossCentsPerYear, `${where}: ${idea.key} gross`);
      assert.equal(idea.lowCents, r.status === 'estimated' ? r.netLowCentsPerYear : null, `${where}: ${idea.key} low`);
      assert.equal(idea.highCents, r.status === 'estimated' ? r.netHighCentsPerYear : null, `${where}: ${idea.key} high`);
      assert.deepEqual(idea.net.deductions.map((d) => [d.kind, d.cents]), r.deductions.map((d) => [d.kind, d.cents]), `${where}: ${idea.key} deductions`);
      // gross less what is listed as taken off is the net shown, to the cent
      if (idea.net.status === 'estimated') assert.equal(idea.net.grossCents - idea.net.deductions.filter((d) => d.subtracted).reduce((t, d) => t + d.cents, 0), idea.net.netCents, `${where}: ${idea.key} adds up`);
    }
    // 2. no verified deduction changed: the same tax rate (and who pays it), the same registration fee, the same rule status, as with no link at all
    const base = new Map(baseline[`${name}/${residence}`].ideas.map((x) => [x.key, x]));
    for (const idea of s.ideas.filter((x) => x.net)) {
      const b = base.get(idea.key);
      if (!b?.net) continue;
      assert.equal(idea.net.rules, b.net.rules, `${where}: ${idea.key} rule status`);
      assert.equal(idea.rulesApplied, b.rulesApplied, `${where}: ${idea.key} rules applied`);
      if (idea.net.status === 'not_permitted' || b.net.status === 'not_permitted') { assert.equal(idea.net.status, b.net.status, `${where}: ${idea.key} permitted`); continue; }
      if (idea.net.status !== 'estimated' || b.net.status !== 'estimated') continue;
      // (a deduction of $0 is not listed: a typed price of 0 has no tax on it. So: the same when both list it, never one the baseline has not)
      const same = (kind, what) => {
        const x = idea.net.deductions.find((d) => d.kind === kind), y = b.net.deductions.find((d) => d.kind === kind);
        if (!y) assert.equal(x, undefined, `${where}: ${idea.key} no ${kind} invented`);
        else if (x) assert.equal(what(x), what(y), `${where}: ${idea.key} ${kind} unchanged`);
      };
      same('occupancy_tax', (d) => `${d.label} ${d.subtracted}`); // the rate, and who pays it
      same('registration', (d) => d.cents); // a yearly fee: the same whatever the price
      same('listing_fee', (d) => d.label); // the rate
      same('per_night_fee', (d) => d.label);
    }
  }
});

test('property: 300 hostile saved ideas through the assistant: no throw, no NaN, a figure only from both finite ends, and a warning unless rules were applied', () => {
  seed = Number(process.env.HOSTILE_SEED ?? 20261219) + 1;
  const props = [{ id: 'p1', title: 'Maple House', timezone: 'UTC', address: '1 Maple St', city: 'LA', state: 'CA' }];
  for (let i = 0; i < 300; i++) {
    const ideas = Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => ({ placeId: pick(['p1', 'p2', null]), key: pick(IDS), label: pick(['Room', '', 'x'.repeat(200), 7]),
      lowCents: pick(VALUES), highCents: pick(VALUES), rulesApplied: pick([true, false, undefined, 'yes']) }));
    let out;
    assert.doesNotThrow(() => { out = advise({ now: NOW, properties: props, spaces: [], listings: [], imports: [], feeds: [], reservations: [], holds: [], alerts: [], conflicts: [], ideas }, { maxItems: 20 }); }, `case ${i}`);
    for (const s of out.filter((x) => x.kind === 'idea-not-added')) {
      clean(s, `case ${i}`);
      const idea = ideas.find((x) => x.key === s.facts.ideaKey && x.lowCents === s.facts.lowCents && x.highCents === s.facts.highCents);
      if (/\$/.test(s.detail)) {
        assert.ok(Number.isFinite(s.facts.lowCents) && Number.isFinite(s.facts.highCents) && s.facts.lowCents <= s.facts.highCents, `case ${i}: a figure needs both ends, low first: ${s.detail}`);
        assert.doesNotMatch(s.detail, /\$-|-0\b/, `case ${i}: no "$-0": ${s.detail}`);
        if (idea?.rulesApplied !== true) assert.match(s.detail, /local rules were NOT applied/, `case ${i}`);
      }
    }
  }
});
