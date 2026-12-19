// What the estimator hands the Host Console besides the address (core/handover.js), and that the Host Console's quick scan, given it,
// shows the same figures as the estimator's own pipeline (core/legal-income.js legalIncomeView): stay-length options, typed numbers,
// chosen place of rules and settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAssumptions, parseAssumptions, describeAssumptions, noAssumptions, OPTION_ID } from '../handover.js';
import { legalIncomeView } from '../legal-income.js';
import { summarizeScanProfile } from '../../estimate/quick-scan.js';
import { advise } from '../advisor.js';

const NOW = '2026-12-19T00:00:00Z';
const SV = (value, tag = 'measured') => ({ value, tag, source: 'test', retrievedAt: null, confidence: 0.9 });
// a looked-up house with no place of rules (as for an address the lookup could not place)
const profile = () => ({ attributes: { property_type: SV('single_family'), bedrooms: SV(3), lot_area_sqft: SV(6000), usable_yard_sqft: SV(900), address: SV('1 Test St, Los Angeles, CA 90001') }, history: {} });

test('option ids: stay-length suffixes are accepted, anything else is not', () => {
  for (const ok of ['entire_home', 'entire_home--30plus', 'adu--lease', 'rv_parking']) assert.ok(OPTION_ID.test(ok), ok);
  for (const bad of ['', 'a', 'Entire_home', 'entire home', '../x', 'entire_home--', 'entire_home--30plus--x', 'x'.repeat(50), 'pool;drop']) assert.equal(OPTION_ID.test(bad), false, bad);
});

test('encode/parse: round trip of what differs from the defaults; defaults encode to nothing', () => {
  assert.equal(encodeAssumptions(noAssumptions()), '');
  const a = { rulePlace: 'us-ca-los-angeles', overrides: { 'entire_home--30plus': { priceCents: 450000 }, pool: { seasonality: Array(12).fill(1) } }, goal: 'privacy', noStrangers: true, onlyKnownRules: true, includeInvestments: true, maxUpfrontCents: 250000, ignored: [], rejected: [], hoaNo: true };
  const text = encodeAssumptions(a);
  assert.deepEqual(parseAssumptions(text), a);
  assert.deepEqual(describeAssumptions(parseAssumptions(text)), ['your price for entire home (30+ day stays) (please confirm)', 'your busy and quiet months for pool (please confirm)', 'goal: privacy', 'no strangers in your home', 'only uses with known rules', 'up-front spend limit of $2,500', 'your HOA does not allow rentals']);
  assert.deepEqual(describeAssumptions(noAssumptions()), []);
});

test('parse: hostile or malformed text yields the defaults, and unknown parts are dropped', () => {
  for (const bad of [null, undefined, 5, '', 'not json', '[]', 'null', '"x"', 'x'.repeat(5000)]) assert.deepEqual(parseAssumptions(bad), noAssumptions(), String(bad).slice(0, 20));
  const t = JSON.stringify({ place: '../../etc', ov: { 'bad id': { priceCents: 1 }, pool: { priceCents: 'free', nonsense: 3, taxRate: 0.1 }, '__proto__': { priceCents: 1 } }, goal: 'make_me_rich', nostr: 'yes', maxup: -5, extra: 1 });
  const a = parseAssumptions(t);
  assert.equal(a.rulePlace, '');
  // a tax rate is never taken from a link (it would replace a verified rate); a price that is not a number is refused; both are named
  assert.deepEqual(a.overrides, {});
  assert.deepEqual(a.ignored, [{ id: 'pool', key: 'taxRate' }]);
  assert.deepEqual(a.rejected, [{ id: 'pool', key: 'priceCents' }]);
  assert.equal(a.goal, 'max_net_income');
  assert.equal(a.noStrangers, false);
  assert.equal(a.maxUpfrontCents, null);
  assert.equal(Object.getPrototypeOf(a.overrides), Object.prototype);
});

test('the quick scan, given the same answers, shows the estimator\'s figures: stay lengths, typed rent, place of rules, residence', () => {
  const answers = { residence: 'no', rulePlace: 'us-ca-los-angeles' };
  const A = parseAssumptions(encodeAssumptions({ ...noAssumptions(), rulePlace: 'us-ca-los-angeles', overrides: { 'entire_home--30plus': { priceCents: 450000 } }, noStrangers: false }));
  // the estimator page's own call
  const est = legalIncomeView(profile(), { now: NOW, view: 'house', residence: answers.residence, rulePlace: answers.rulePlace, overrides: A.overrides, goal: A.goal });
  // the Host Console's call, from the same looked-up profile
  const scan = summarizeScanProfile({ ...profile(), geometry: null }, { type: 'house', now: NOW, residence: answers.residence, rulePlace: answers.rulePlace, assumptions: A });
  const row = (id) => est.main.ranking.find((r) => r.id === id);
  const idea = (key) => scan.ideas.find((i) => i.key === key);
  assert.equal(row('entire_home--30plus').status, 'estimated', 'the estimator shows a figure for the 30+ day stay once the rent is typed');
  assert.ok(idea('entire_home--30plus'), 'the 30+ day option exists in the scan under its full key');
  assert.equal(idea('entire_home--30plus').net.netCents, row('entire_home--30plus').netCentsPerYear);
  assert.equal(idea('entire_home--30plus').lowCents, row('entire_home--30plus').netLowCentsPerYear);
  assert.equal(idea('entire_home--30plus').highCents, row('entire_home--30plus').netHighCentsPerYear);
  // every option the estimator ranks is in the scan with the same net figure and the same status
  for (const r of est.main.ranking.filter((x) => est.main.opt.investments.indexOf(x.id) < 0)) {
    const i = idea(r.id);
    assert.ok(i, r.id);
    assert.equal(i.net.status, r.status, `${r.id} status`);
    assert.equal(i.net.netCents, r.netCentsPerYear, `${r.id} net`);
  }
  assert.equal(scan.income.rulesApplied, true);
  // without the handed-over rent the same scan shows no figure for that option: the difference the handover fixes
  const bare = summarizeScanProfile({ ...profile(), geometry: null }, { type: 'house', now: NOW, residence: 'no', rulePlace: 'us-ca-los-angeles' });
  assert.equal(bare.ideas.find((i) => i.key === 'entire_home--30plus').net.status, 'needs_input');
});

test('the quick scan with a handed-over goal and settings equals the estimator with the same settings', () => {
  const A = parseAssumptions(encodeAssumptions({ ...noAssumptions(), noStrangers: true, onlyKnownRules: true, maxUpfrontCents: 100000 }));
  const est = legalIncomeView(profile(), { now: NOW, view: 'house', residence: 'yes', rulePlace: 'us-ca-los-angeles', noStrangers: true, onlyKnownRules: true, maxUpfrontCents: 100000 });
  const scan = summarizeScanProfile({ ...profile(), geometry: null }, { type: 'house', now: NOW, residence: 'yes', rulePlace: 'us-ca-los-angeles', assumptions: A });
  const want = est.main.ranking.filter((r) => est.main.opt.investments.indexOf(r.id) < 0).map((r) => [r.id, r.netCentsPerYear]).sort();
  const got = scan.ideas.map((i) => [i.key, i.net?.netCents ?? null]).sort();
  assert.deepEqual(got, want);
});

test('advisor: a stay-length idea counts as its base kind of space', () => {
  const props = [{ id: 'p1', title: 'Maple House', timezone: 'UTC', address: '1 Maple St', city: 'LA', state: 'CA' }];
  const spaces = [{ id: 's1', property_id: 'p1', parent_space_id: null, category: 'entire_home', title: 'Home', quantity: 1 }];
  const out = advise({ now: '2026-12-19T00:00:00Z', properties: props, spaces, listings: [], imports: [], feeds: [], reservations: [], holds: [], alerts: [], conflicts: [],
    ideas: [{ placeId: 'p1', key: 'entire_home--30plus', label: 'Whole home: 30+ day stays, furnished' }, { placeId: 'p1', key: 'adu--lease', label: 'Guest house: 12-month lease' }] }, { maxItems: 20 });
  assert.deepEqual(out.filter((s) => s.kind === 'idea-not-added').map((s) => s.facts.ideaKey), ['adu--lease']);
});
