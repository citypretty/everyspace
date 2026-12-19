// Three states of "local rules applied" (rulesCoverage): none / partial / full. rulesApplied stays strict per figure;
// rulesCoverage is the separate combined answer, naming the parts no rule is on file for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { legalIncomeView, coverageOf, uncheckedReason } from '../legal-income.js';
import { summarizeScanProfile } from '../../estimate/quick-scan.js';

const NOW = '2026-12-19T00:00:00Z';
const SV = (value) => ({ value, tag: 'measured', source: 'test', retrievedAt: null, confidence: 0.9 });
const LA_CITY = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' };
const AUSTIN = { country: 'US', state: 'TX', city: 'Austin' };
const house = (j) => ({ attributes: { property_type: SV('single_family'), bedrooms: SV(3), yard_area_sqft: SV(800), lot_area_sqft: SV(6000), ...(j ? { jurisdiction: SV(j) } : {}) }, history: {}, geometry: null });
const view = (p, o = {}) => legalIncomeView(p, { now: NOW, view: 'house', residence: null, ...o });

test('coverageOf: full / partial / none, and partial is never reported as full', () => {
  const rows = [
    { id: 'a', label: 'Private room', status: 'estimated', rulesApplied: true, uncheckedReason: null },
    { id: 'b', label: 'Backyard', status: 'estimated', rulesApplied: false, uncheckedReason: 'no_rule_on_file' },
    { id: 'c', label: 'Whole home (lease)', status: 'estimated', rulesApplied: false, uncheckedReason: 'long_stay' },
    { id: 'd', label: 'Held', status: 'needs_input', rulesApplied: false, uncheckedReason: 'not_checked' }];
  assert.deepEqual(coverageOf(rows, ['a'], ['City of Los Angeles']), { rulesCoverage: 'full', uncovered: [], places: ['City of Los Angeles'] });
  const p = coverageOf(rows, ['a', 'b', 'd'], ['City of Los Angeles']);
  assert.equal(p.rulesCoverage, 'partial');
  assert.deepEqual(p.uncovered, [{ id: 'b', label: 'Backyard', reason: 'no_rule_on_file' }], 'rows without an estimate are not part of the figure');
  assert.equal(coverageOf(rows, ['b', 'c'], ['x']).rulesCoverage, 'none');
  assert.equal(coverageOf(rows, ['a', 'c'], ['x']).rulesCoverage, 'partial', 'a lease in a checked combination is partial');
  assert.equal(coverageOf(rows, ['c'], ['x']).rulesCoverage, 'none', 'a lease-only figure is not checked');
  assert.equal(coverageOf(rows, [], []).rulesCoverage, 'none');
});

test('uncheckedReason: not checked without a place, long stays apart, otherwise no rule on file', () => {
  assert.equal(uncheckedReason({ stay: null }, false, []), 'not_checked');
  assert.equal(uncheckedReason({ stay: null }, true, []), 'not_checked');
  assert.equal(uncheckedReason({ stay: 'lease' }, true, ['LA']), 'long_stay');
  assert.equal(uncheckedReason({ stay: 'mid' }, true, ['LA']), 'long_stay');
  assert.equal(uncheckedReason({ stay: null }, true, ['LA']), 'no_rule_on_file');
});

test('state 1 NOT CHECKED: no place, place "other", unsupported jurisdiction', () => {
  for (const [p, o] of [[house(null), {}], [house(null), { rulePlace: 'other' }], [house(AUSTIN), {}]]) {
    const L = view(p, o);
    assert.equal(L.main.coverage.rulesCoverage, 'none');
    assert.ok(L.main.ranking.filter((r) => r.status === 'estimated').every((r) => r.rulesApplied === false && r.rulesCoverage === 'none' && r.uncheckedReason === 'not_checked'));
  }
});

test('state 2 PARTLY CHECKED: LA City with a use no rule covers; rulesApplied stays strict per row', () => {
  const L = view(house(LA_CITY));
  const c = L.main.coverage;
  const sel = new Set(L.main.opt.selected);
  const rows = L.main.ranking.filter((r) => sel.has(r.id) && r.status === 'estimated');
  assert.ok(rows.some((r) => r.rulesApplied) && rows.some((r) => !r.rulesApplied), 'fixture: the LA best combination mixes checked and unchecked parts');
  assert.equal(c.rulesCoverage, 'partial');
  assert.deepEqual(c.uncovered.map((u) => u.id).sort(), rows.filter((r) => !r.rulesApplied).map((r) => r.id).sort());
  assert.ok(c.places.length > 0);
  for (const r of L.main.ranking) assert.equal(r.rulesCoverage, r.rulesApplied ? 'full' : 'none');
  const room = L.main.ranking.find((r) => r.id === 'private_room');
  assert.equal(room.rulesApplied, true);
  const lease = L.main.ranking.find((r) => /--lease$/.test(r.id));
  if (lease) assert.equal(lease.uncheckedReason, 'long_stay', 'a lease row keeps its own "lease rules not on file" statement');
  for (const r of L.main.ranking.filter((x) => x.status === 'estimated' && !x.rulesApplied && !/--(30plus|lease)$/.test(x.id))) assert.equal(r.uncheckedReason, 'no_rule_on_file');
});

test('state 3 FULLY CHECKED: every option in the combination had a verified rule applied', () => {
  const noYard = { attributes: { property_type: SV('single_family'), bedrooms: SV(3), lot_area_sqft: SV(6000), jurisdiction: SV(LA_CITY) }, history: {}, geometry: null };
  const L = view(noYard, { residence: 'yes' });
  assert.deepEqual(L.main.opt.selected, ['private_room']);
  assert.deepEqual(L.main.coverage, { rulesCoverage: 'full', uncovered: [], places: ['City of Los Angeles'] });
});

test('"do not live here" case in LA: only a use with no rule on file is selected, so nothing in it was checked (state 1)', () => {
  const L = view(house(LA_CITY));
  assert.equal(L.main.coverage.rulesCoverage, 'partial');
  assert.deepEqual(L.other.opt.selected, ['backyard']);
  assert.equal(L.other.coverage.rulesCoverage, 'none');
  assert.deepEqual(L.other.coverage.uncovered.map((u) => u.reason), ['no_rule_on_file']);
});

test('quick scan: income.rulesCoverage and uncovered, per idea uncheckedReason', () => {
  const la = summarizeScanProfile(house(LA_CITY), { type: 'house', now: NOW, residence: 'yes' });
  assert.equal(la.income.rulesCoverage, 'partial');
  assert.ok(la.income.uncovered.length > 0);
  for (const u of la.income.uncovered) assert.equal(la.ideas.find((i) => i.key === u.key).rulesApplied, false);
  assert.equal(la.ideas.find((i) => i.key === 'private_room').uncheckedReason, null);
  const none = summarizeScanProfile(house(null), { type: 'house', now: NOW, residence: 'yes', rulePlace: 'other' });
  assert.equal(none.income.rulesCoverage, 'none');
  assert.ok(none.ideas.filter((i) => i.net?.status === 'estimated').every((i) => i.uncheckedReason === 'not_checked'));
});

