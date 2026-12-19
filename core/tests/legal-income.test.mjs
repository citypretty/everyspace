// Legal net-income ranking (core/legal-income.js) and the short-stay-only rules in core/revenue.js.
// Every expected figure below is worked out by hand in the comment next to it from the repo's own data:
// planning defaults core/data/assumptions.js (entire home $180 a night, 16 nights a month; room $70, 12 nights), Airbnb 15.5%
// (core/data/platform-fees.js, unverified), and the verified City of Los Angeles rule (core/data/jurisdictions.js): 120 nights a year,
// 14% TOT, $441 registration + 10% surcharge, $3.42 a night.
import test from 'node:test';
import assert from 'node:assert/strict';
import { identifyOpportunities } from '../opportunities.js';
import { defaultInputs, withOverrides, estimateOpportunity, isShortStay, summarize, sharedRegistrationCredit } from '../revenue.js';
import { optimize } from '../optimizer.js';
import { legalCase, withStayLengthOptions, applyResidence, rankOptions, withRulePlace, RULE_PLACES, longStayFeasibility } from '../legal-income.js';

const NOW = '2026-12-18T00:00:00Z';
const SV = (value, tag = 'measured') => ({ value, tag, source: 'test', retrievedAt: null, confidence: 0.9 });
const OWN = (value) => ({ value, tag: 'owner-confirmed', source: 'Owner', retrievedAt: NOW, confidence: 0.9 });
const LA_CITY = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' };
const LA_UNINC = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', unincorporated: true };
const AUSTIN = { country: 'US', state: 'TX', city: 'Austin' };
const house = (jurisdiction, extra = {}) => ({ attributes: { property_type: SV('single_family'), bedrooms: SV(3), lot_area_sqft: SV(6000), jurisdiction: SV(jurisdiction), ...extra }, history: {} });
const ALLOW = { allowUnknownRegulatory: true };
const caseFor = (profile, residence, overrides = {}) => legalCase(profile, identifyOpportunities(profile, { now: NOW }), { now: NOW, residence, overrides, constraints: ALLOW });

test("the auditor's LA City example: entire home nightly, baseline, before and after the verified rules", () => {
  // Before (no rules applied, as on main): 16 x 12 = 192 nights x $180 = $34,560 gross; less 15.5% Airbnb = $29,203.20 net.
  const austin = caseFor(house(AUSTIN), 'yes').estimates.entire_home.scenarios.baseline;
  assert.equal(austin.grossCentsPerYear, 3456000);
  assert.equal(austin.noiCentsPerYear, 2920320);
  // After, City of Los Angeles, owner lives there: 120 nights (cap) x $180 = $21,600 gross. Per month (10 nights): fee 27,900;
  // TOT 25,200; per-night fee 3,420; registration round(48,510 / 12) = 4,043. Net 119,437 a month = $14,332.44 a year.
  const c = caseFor(house(LA_CITY), 'yes');
  const b = c.estimates.entire_home.scenarios.baseline;
  assert.equal(b.unitsPerYear, 120);
  assert.equal(b.uncappedUnitsPerYear, 192);
  assert.equal(b.grossCentsPerYear, 2160000);
  assert.equal(b.platformFeeCentsPerYear, 334800);
  assert.equal(b.occupancyTaxCentsPerYear, 302400);
  assert.equal(b.perNightFeeCentsPerYear, 41040);
  assert.equal(b.permitCentsPerYearCharged, 48516); // 4,043 a month x 12: the model's monthly rounding adds 6 cents a year
  assert.equal(b.noiCentsPerYear, 1433244);
  // Who pays the City's 14% TOT is not settled by the rule text on file: the lower figure is used, and the higher one is shown too.
  assert.equal(b.taxBorneBy, 'to_verify');
  assert.equal(b.noiIfTaxOnTopCentsPerYear, 1433244 + 302400);
  const row = c.ranking.find((r) => r.id === 'entire_home');
  assert.equal(row.netCentsPerYear, 1433244);
  assert.equal(row.netIfTaxOnTopCentsPerYear, 1735644);
  assert.equal(row.cap.nights, 120);
  assert.equal(row.cap.uncapped, 192);
  assert.match(row.cap.sourceUrl, /planning\.lacity\.gov/);
  assert.deepEqual(row.deductions.map((d) => [d.kind, d.cents, d.subtracted]), [['listing_fee', 334800, true], ['occupancy_tax', 302400, true], ['registration', 48516, true], ['per_night_fee', 41040, true]]);
  assert.ok(row.deductions.find((d) => d.kind === 'occupancy_tax').toVerify);
  assert.ok(row.deductions.filter((d) => d.kind !== 'listing_fee').every((d) => /^https:\/\//.test(d.sourceUrl ?? '')), 'every rule deduction links its source');
  assert.equal(row.confidenceLabel, 'low', 'price and nights are planning defaults: the label stays low');
  assert.deepEqual(row.defaults, ['price', 'how often it is rented', 'listing-site fee', 'busy and quiet months']);
});

test('no short-stay tax, fee or cap on a 30+ day stay or a lease (fix a)', () => {
  const p = house(LA_CITY);
  const base = identifyOpportunities(p, { now: NOW }).find((o) => o.id === 'entire_home');
  // a bare monthly unit (no explicit stay) is not a short stay either
  const monthly = { ...base, id: 'eh_month', unit: 'month' };
  assert.equal(isShortStay(monthly), false);
  const e = estimateOpportunity(monthly, withOverrides(defaultInputs(monthly, p), { priceCents: 300000 }, NOW));
  assert.equal(e.inputs.taxRate.tag, 'unavailable');
  assert.equal(e.inputs.permitCentsPerYear.tag, 'unavailable');
  assert.deepEqual(e.appliedLimits, []);
  assert.equal(e.scenarios.baseline.occupancyTaxCentsPerYear, 0);
  assert.equal(e.scenarios.baseline.perNightFeeCentsPerYear, 0);
  // the generated options: same, and no rent is assumed for them
  const opts = withStayLengthOptions([base]);
  assert.deepEqual(opts.map((o) => o.id), ['entire_home', 'entire_home--30plus', 'entire_home--lease']);
  for (const o of opts.filter((x) => x.stay !== 'short')) {
    const inp = defaultInputs(o, p);
    assert.equal(inp.priceCents.tag, 'unavailable');
    assert.match(inp.priceCents.note, /no sourced monthly rent/);
    assert.equal(inp.taxRate.tag, 'unavailable');
    assert.equal(inp.permitCentsPerYear.tag, 'unavailable');
    assert.equal(o.feasibility.status, 'unknown');
    assert.match(o.feasibility.note, /cover stays of 30 days or less/);
    assert.match(o.feasibility.note, /not on file/);
    assert.ok(!o.feasibility.requirements.some((q) => /120-day|Transient Occupancy/i.test(q)), 'short-stay requirements are not listed for a lease');
    assert.ok(o.conflictsWith.includes('entire_home'));
  }
  // the lease is priced by the month and rented 12 months (planning default, labelled), with no listing-site fee assumed
  const lease = opts.find((o) => o.stay === 'lease');
  const le = estimateOpportunity(lease, withOverrides(defaultInputs(lease, p), { priceCents: 300000 }, NOW));
  assert.equal(le.scenarios.baseline.grossCentsPerYear, 3600000);
  assert.equal(le.scenarios.baseline.noiCentsPerYear, 3600000);
  assert.equal(le.inputs.unitsPerMonth.tag, 'estimated');
  assert.equal(le.inputs.platformFeeRate.tag, 'unavailable');
  assert.equal(le.confidenceLabel, 'low');
});

test('the night cap is per residence: short-stay listings at one LA City home share 120 nights (fix b)', () => {
  const p = house(LA_CITY, { adu_present: OWN(true) });
  // the ADU and the entire home need a registration first (basis 'permit'), so they are included here on purpose
  const run = (overrides = {}) => legalCase(p, identifyOpportunities(p, { now: NOW }), { now: NOW, residence: 'yes', overrides, constraints: { ...ALLOW, includeInvestments: true } });
  const c = run();
  const key = 'short-term nights a year (City of Los Angeles)';
  for (const id of ['adu', 'private_room', 'entire_home']) assert.equal(c.opps.find((o) => o.id === id).resourceUse[key], 120, id);
  const used = (r) => r.opt.selected.reduce((t, id) => t + (r.opps.find((o) => o.id === id).resourceUse[key] ?? 0), 0);
  assert.equal(used(c), 120, 'the best combination sells 120 short-term nights in all, not 120 per listing');
  const capped = ['adu', 'private_room', 'entire_home'];
  const left = capped.filter((id) => !c.opt.selected.includes(id));
  assert.equal(left.length, 2);
  assert.ok(left.some((id) => /Not enough short-term nights a year \(City of Los Angeles\): 120 available/.test(c.opt.rejected.find((r) => r.id === id).reason)));
  // when two together stay under the cap (owner says 4 nights a month each: 48 + 48), both are selected
  const low = run({ adu: { unitsPerMonth: 4 }, private_room: { unitsPerMonth: 4 }, entire_home: { unitsPerMonth: 1 } });
  assert.ok(low.opt.selected.includes('adu') && low.opt.selected.includes('private_room'));
  assert.ok(used(low) <= 120);
  // a nightly option sold alone is still capped at 120 even if the owner types more
  assert.equal(run({ private_room: { unitsPerMonth: 25 } }).estimates.private_room.scenarios.baseline.unitsPerYear, 120);
});

test('"Do you live here?" no: short stays limited to a primary residence are not permitted, with the cited rule', () => {
  const c = caseFor(house(LA_CITY), 'no');
  for (const id of ['entire_home', 'private_room']) {
    const e = c.estimates[id];
    assert.equal(e.available, false);
    assert.equal(e.scenarios, null);
    assert.match(e.prohibited.reason, /do not live here: City of Los Angeles allows short-term rental .* only in the host's own primary residence/);
    assert.match(e.prohibited.sourceUrl, /planning\.lacity\.gov/);
    assert.ok(!c.opt.selected.includes(id));
    const row = c.ranking.find((r) => r.id === id);
    assert.equal(row.status, 'not_permitted');
    assert.equal(row.netCentsPerYear, null, 'no number for an option that is not permitted');
  }
  const prohibitRule = c.opps.find((o) => o.id === 'entire_home').feasibility.rules[0];
  assert.match(prohibitRule.quote, /Primary Residence for a maximum of 120 days/);
  // 30+ day stays and leases stay open
  for (const id of ['entire_home--30plus', 'entire_home--lease', 'private_room--lease']) assert.notEqual(c.opps.find((o) => o.id === id).feasibility.status, 'prohibited');
  // unincorporated County: the same (its rule also requires a primary residence)
  const county = caseFor(house(LA_UNINC), 'no');
  assert.match(county.estimates.entire_home.prohibited.sourceUrl, /ttc\.lacounty\.gov/);
  // a place with no verified rules: nothing is prohibited on an unverified basis; the row says the rules are not on file
  const austin = caseFor(house(AUSTIN), 'no');
  assert.equal(austin.estimates.entire_home.available, true);
  assert.equal(austin.ranking.find((r) => r.id === 'entire_home').rules, 'unknown');
  // yes and skipped change nothing in the rules
  const yes = caseFor(house(LA_CITY), 'yes');
  assert.equal(yes.opps.find((o) => o.id === 'entire_home').feasibility.status, 'restricted');
  assert.deepEqual(applyResidence(yes.opps, null), yes.opps);
});

test('ranking: highest net first, then options waiting for an owner number, then options not permitted', () => {
  // A non-resident LA City owner who enters a lease rent of $3,000 a month: the lease ranks first.
  // 12 months x $3,000 = $36,000 gross; no listing fee assumed for a lease; no short-stay tax: net $36,000.
  const c = caseFor(house(LA_CITY, { garage_present: SV(true) }), 'no', { 'entire_home--lease': { priceCents: 300000 } });
  const rows = c.ranking;
  assert.equal(rows[0].id, 'entire_home--lease');
  assert.equal(rows[0].grossCentsPerYear, 3600000);
  assert.equal(rows[0].netCentsPerYear, 3600000);
  assert.deepEqual(rows[0].deductions, []);
  assert.equal(rows[0].confidenceLabel, 'low');
  assert.ok(rows[0].defaults.includes('how often it is rented'), 'the 12 months rented is a planning default and says so');
  assert.ok(!rows[0].defaults.includes('price'), 'the owner gave the price');
  const order = { estimated: 0, needs_input: 1, not_permitted: 2 };
  for (let i = 1; i < rows.length; i++) {
    assert.ok(order[rows[i - 1].status] <= order[rows[i].status], 'groups in order');
    if (rows[i].status === 'estimated' && rows[i - 1].status === 'estimated') assert.ok(rows[i - 1].netCentsPerYear >= rows[i].netCentsPerYear, 'net descending');
  }
  assert.ok(rows.some((r) => r.status === 'needs_input' && r.needs.includes('priceCents')), 'a 30+ day stay without a rent waits for one');
  assert.equal(rows.at(-1).status, 'not_permitted');
  assert.ok(c.opt.selected.includes('entire_home--lease'), 'and the best combination uses it');
  // ties are broken by id, so the order is stable
  assert.deepEqual(rankOptions(c.opps, c.estimates).map((r) => r.id), rows.map((r) => r.id));
});

test('unincorporated LA County: the TOT is the guest\'s per the County\'s own quoted text, shown but not subtracted', () => {
  const c = caseFor(house(LA_UNINC), 'yes');
  const row = c.ranking.find((r) => r.id === 'entire_home');
  const tot = row.deductions.find((d) => d.kind === 'occupancy_tax');
  assert.equal(tot.subtracted, false);
  assert.match(tot.label, /paid by the guest on top of your price/);
  assert.equal(row.netIfTaxOnTopCentsPerYear, null);
  const lim = c.estimates.entire_home.appliedLimits.find((l) => l.kind === 'tax_rate');
  assert.equal(lim.paidBy, 'guest');
  assert.match(lim.quote, /12% on Rent paid by Transient Guests/);
  assert.equal(row.cap.value, 90);
});

test('an owner with no address chooses the place of rules; a looked-up place is never replaced', () => {
  const blank = { attributes: { property_type: SV('single_family') }, history: {} };
  const p = withRulePlace(blank, 'us-ca-los-angeles', NOW);
  assert.equal(p.attributes.jurisdiction.value.city, 'Los Angeles');
  assert.equal(p.attributes.jurisdiction.tag, 'owner-confirmed');
  assert.equal(blank.attributes.jurisdiction, undefined, 'input not mutated');
  assert.equal(withRulePlace(blank, 'other', NOW), blank);
  const looked = house(AUSTIN);
  assert.equal(withRulePlace(looked, 'us-ca-los-angeles', NOW), looked);
  assert.deepEqual(RULE_PLACES.map((r) => r.id), ['us-ca-los-angeles', 'us-ca-los-county-uninc']);
  // the long-stay rule status keeps an owner's own HOA "no"
  const hoa = longStayFeasibility({ status: 'prohibited', confidence: 0.9, requirements: [], rules: [{ ruleId: 'owner/hoa-no-rentals', summary: 'no', effect: 'prohibit', verified: true, source: 'owner' }] });
  assert.equal(hoa.status, 'prohibited');
});

// ---------------------------------------------------------------------------------------------------------------------
// Registration fee: once per residence where the verified rule says so (City of Los Angeles), per listing and "to verify" otherwise
// ---------------------------------------------------------------------------------------------------------------------

test('City of Los Angeles: two short-stay listings at one home pay the registration once ("1 registration per person/unit")', () => {
  const c = caseFor(house(LA_CITY), 'yes');
  const fee = (id) => c.estimates[id].scenarios.baseline.permitCentsPerYearCharged;
  assert.equal(fee('entire_home'), 48516); assert.equal(fee('private_room'), 48516);
  // each listing alone still carries its fee, and says one registration covers the home
  assert.match(c.estimates.private_room.appliedLimits.find((l) => l.kind === 'permit_fee').label, /one registration per home/);
  const both = summarize(c.estimates, ['entire_home', 'private_room'], 'baseline');
  const sum = c.estimates.entire_home.scenarios.baseline.noiCentsPerYear + c.estimates.private_room.scenarios.baseline.noiCentsPerYear;
  assert.equal(both.noiCentsPerYear, sum + 48516, 'the second fee is given back');
  assert.equal(both.sharedRegistrationCreditCentsPerYear, 48516);
  assert.ok(Math.abs(both.noiCentsByMonth.reduce((a, b) => a + b, 0) - both.noiCentsPerYear) <= 12, 'the monthly figures carry the credit too');
  // one listing: nothing changes
  assert.equal(summarize(c.estimates, ['entire_home'], 'baseline').noiCentsPerYear, c.estimates.entire_home.scenarios.baseline.noiCentsPerYear);
  assert.equal(sharedRegistrationCredit(c.estimates, ['private_room'], 'baseline'), 0);
});

test('the optimizer counts the shared registration once in the best combination it picks', () => {
  const c = caseFor(house(LA_CITY), 'yes');
  const both = c.opps.filter((o) => ['entire_home', 'private_room'].includes(o.id)).map((o) => ({ ...o, conflictsWith: [], resourceUse: {}, basis: 'existing' }));
  const opt = optimize(both, c.estimates, { goal: 'max_net_income', scenario: 'baseline', constraints: { allowUnknownRegulatory: true } });
  assert.deepEqual(opt.selected, ['entire_home', 'private_room']);
  const sum = both.reduce((t, o) => t + c.estimates[o.id].scenarios.baseline.noiCentsPerYear, 0);
  assert.equal(opt.totals.noiCentsPerYear, sum + 48516);
  assert.equal(opt.totals.noiCentsPerYear, summarize(c.estimates, opt.selected, 'baseline').noiCentsPerYear, 'optimizer and summarize agree');
});

test('an ADU is a separate unit: its registration is not shared with the main home', () => {
  const c = caseFor(house(LA_CITY), 'yes');
  const adu = c.estimates.adu;
  if (adu?.available) {
    assert.equal((adu.appliedLimits ?? []).some((l) => l.sharedGroup), false);
    assert.equal(sharedRegistrationCredit(c.estimates, ['entire_home', 'adu'], 'baseline'), 0);
  }
});

test('unincorporated County: the rule text does not say whether one registration covers several listings: charged per listing, marked to verify', () => {
  const c = caseFor(house(LA_UNINC), 'yes');
  const room = c.estimates.private_room, home = c.estimates.entire_home;
  const lim = room.appliedLimits.find((l) => l.kind === 'permit_fee');
  assert.ok(lim && lim.toVerify && !lim.sharedGroup);
  assert.match(lim.label, /to verify whether one fee covers every short-stay listing/);
  const both = summarize(c.estimates, ['entire_home', 'private_room'], 'baseline');
  assert.equal(both.noiCentsPerYear, home.scenarios.baseline.noiCentsPerYear + room.scenarios.baseline.noiCentsPerYear, 'maths unchanged');
  assert.equal(both.sharedRegistrationCreditCentsPerYear, 0);
  const row = c.ranking.find((r) => r.id === 'private_room');
  assert.ok(row.deductions.find((d) => d.kind === 'registration').toVerify);
  assert.match(row.deductions.find((d) => d.kind === 'registration').label, /to verify/);
});
