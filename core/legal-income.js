// @ts-check
// Legal net-income ranking (docs/revenue-method.md "Legal net income"). Pure: no I/O, `now` injected, inputs never mutated.
//
// What this adds on top of identifyOpportunities -> defaultInputs -> estimateOpportunity -> optimize:
//  1. Stay length. Every nightly living space (entire home, apartment, ADU, room) also gets a 30+ day furnished option and a 12-month
//     lease option. The three are mutually exclusive. Short-term rental rules govern stays of 30 days or less only, so the longer
//     options carry none of their caps, taxes or fees. Landlord-tenant rules for them (rent control, eviction protection, the state
//     rent cap) are NOT on file: their rule status is 'unknown' and says so. No monthly rent is assumed (no sourced figure is on file).
//  2. The one question that changes legality: does the owner live here (primary residence)? 'no' turns every short-stay option that
//     a verified rule limits to a primary residence into 'prohibited', citing that rule. null (skipped) = the caller shows both cases.
//  3. The verified night cap is per residence, not per listing: short-stay options capped by the same place's rule share one pool
//     of nights (an optimizer resource), so a combination can never sell more nights than the cap.
//  4. A ranking of every option by net income, each row with its gross, the deductions applied (with sources), the cap, the
//     confidence label and which inputs are planning defaults.

import { defaultInputs, withOverrides, estimateOpportunity, isShortStay, isShortStayRule } from './revenue.js';
import { DEFAULT_SOURCE } from './data/assumptions.js';
import { optimize } from './optimizer.js';
import { defaultResourceCapacity, identifyOpportunities } from './opportunities.js';
import { NO_RULES_NOTE } from './regulatory.js';
import { JURISDICTION_DEFAULTS, JURISDICTIONS } from './data/jurisdictions.js';
import { applyExclusiveGroups, groupsUsed } from './exclusive-groups.js';
import { assetTypeReport } from './asset-types.js';
import { assessOptions, feasibleIds, isMultiUnit, unitCount, isHouseWithAdu } from './feasibility.js';

/** @typedef {import('./types.js').Opportunity} Opportunity */
/** @typedef {import('./types.js').OpportunityEstimate} OpportunityEstimate */
/** @typedef {import('./types.js').PropertyProfile} PropertyProfile */
/** @typedef {import('./types.js').ScenarioName} ScenarioName */
/** @typedef {'yes'|'no'|null} Residence */

/** Living spaces that can be rented for a night, a month or a year. */
export const LIVING_KEYS = Object.freeze(['entire_home', 'apartment_unit', 'adu', 'private_room']);
export const STAY_SUFFIX = Object.freeze({ mid: '--30plus', lease: '--lease' });
const STAY_LABEL = Object.freeze({ mid: '30+ day stays, furnished', lease: '12-month lease' });

export const LONG_STAY_RULES_NOTE = 'Rules for stays over 30 days and leases (rent control, eviction protection, the state rent cap) are not on file here: check them before renting.';

/** Places whose rules this repo holds as verified data, for an owner who typed no address: id, label and location. */
export const RULE_PLACES = Object.freeze(JURISDICTION_DEFAULTS.map((d) => ({
  id: d.id,
  label: d.id === 'us-ca-los-angeles' ? 'City of Los Angeles' : d.id === 'us-ca-los-county-uninc' ? 'Unincorporated Los Angeles County' : d.id,
  jurisdiction: { ...d.jurisdiction },
})));

/**
 * Does a looked-up jurisdiction say which local government's rules apply? It must name a city, or say the place is outside every
 * city (unincorporated). A state and county alone do not: the city's short-term rental rules may apply or not.
 * @param {any} j
 */
export function jurisdictionComplete(j) {
  return Boolean(j) && typeof j === 'object' && ((typeof j.city === 'string' && j.city.trim() !== '') || j.unincorporated === true);
}

/** The looked-up jurisdiction, when it is complete (jurisdictionComplete); null otherwise. @param {PropertyProfile} profile */
function lookedUpPlace(profile) {
  const a = profile?.attributes?.jurisdiction;
  return a && a.tag !== 'unavailable' && jurisdictionComplete(a.value) ? a.value : null;
}

/**
 * The profile with the owner's chosen place of rules, when the lookup found none or found only part of it (a state and county, no
 * city). Never replaces a complete looked-up jurisdiction, and never one the chosen place contradicts (another state or county).
 * @param {PropertyProfile} profile @param {string|null|undefined} placeId @param {string} now
 * @returns {PropertyProfile}
 */
export function withRulePlace(profile, placeId, now) {
  const place = RULE_PLACES.find((p) => p.id === placeId);
  if (!place || lookedUpPlace(profile)) return profile;
  const a = profile?.attributes?.jurisdiction;
  const part = a && a.tag !== 'unavailable' && a.value && typeof a.value === 'object' ? a.value : null;
  if (part) {
    const pj = /** @type {any} */ (place.jurisdiction);
    for (const k of ['country', 'state', 'countyFips']) if (part[k] && pj[k] && String(part[k]).toUpperCase() !== String(pj[k]).toUpperCase()) return profile;
  }
  return { ...profile, attributes: { ...profile.attributes, jurisdiction: { value: { ...place.jurisdiction }, tag: 'owner-confirmed', source: 'Owner', retrievedAt: now, confidence: 0.9 } } };
}

/** @param {Opportunity['feasibility']} f */
function hasLocationRules(f) {
  return (f?.rules ?? []).some((r) => !String(r.ruleId).startsWith('generic/') && !String(r.ruleId).startsWith('everyspace/'));
}

/**
 * Feasibility of a 30+ day stay or a lease: the base option's rules minus those that govern only stays of 30 days or less.
 * No verified rule on file covers the longer stays, so the status is 'unknown' with a note that says which rules were set aside and why.
 * @param {Opportunity['feasibility']} f
 * @returns {Opportunity['feasibility']}
 */
export function longStayFeasibility(f) {
  const rules = f?.rules ?? [];
  const setAside = rules.filter((r) => r.verified && isShortStayRule(r));
  const kept = rules.filter((r) => !(r.verified && isShortStayRule(r)) && r.source !== 'owner');
  const owner = rules.filter((r) => r.source === 'owner');
  // an owner's own "no" (an HOA that bans rentals) still applies to every stay length
  if (owner.some((r) => r.effect === 'prohibit')) return { ...f, rules: [...owner, ...kept] };
  // the requirements that come only from the set-aside rules (read from the rule data by id) do not apply to the longer stays
  const shortReqs = new Set(setAside.flatMap((r) => JURISDICTIONS.find((j) => j.id === r.ruleId)?.requirements ?? []));
  const notes = [];
  if (setAside.length) notes.push(`The short-term rental rules on file (${[...new Set(setAside.map((r) => r.place ?? r.ruleId))].join(', ')}) cover stays of 30 days or less, so their night cap, occupancy tax and fees do not apply here.`);
  notes.push(hasLocationRules(f) ? LONG_STAY_RULES_NOTE : NO_RULES_NOTE);
  return {
    status: 'unknown',
    rules: [...owner, ...kept],
    confidence: 0,
    requirements: (f?.requirements ?? []).filter((q) => !shortReqs.has(q)),
    note: notes.join(' '),
    ...(setAside.length ? { setAside: setAside.map((r) => ({ ruleId: r.ruleId, place: r.place ?? null, source: r.source ?? null, sourceUrl: r.sourceUrl ?? null })) } : {}),
  };
}

/**
 * Adds the 30+ day and 12-month lease options next to every nightly living space. The base option keeps its id and gains stay
 * 'short'. The three are mutually exclusive (conflictsWith) and inherit the base's other conflicts and shared resources.
 * @param {Opportunity[]} opps
 * @returns {Opportunity[]} sorted by id
 */
export function withStayLengthOptions(opps) {
  /** @type {Opportunity[]} */
  const out = [];
  const ids = new Set(opps.map((o) => o.id));
  /** every stay-length variant of an option id (itself included), so a conflict with an option is a conflict with each of its variants */
  const family = (/** @type {string} */ id) => {
    const o = opps.find((x) => x.id === id);
    const nightly = o && LIVING_KEYS.includes(o.categoryKey) && o.unit === 'night' && !o.stay;
    return nightly ? [id, ...['mid', 'lease'].map((st) => `${id}${STAY_SUFFIX[/** @type {'mid'|'lease'} */ (st)]}`).filter((v) => !ids.has(v))] : [id];
  };
  const widen = (/** @type {string[]} */ list) => list.flatMap(family);
  for (const o of opps) {
    if (!LIVING_KEYS.includes(o.categoryKey) || o.unit !== 'night' || o.stay) {
      const wide = widen(o.conflictsWith ?? []);
      out.push(wide.length === (o.conflictsWith ?? []).length ? o : { ...o, conflictsWith: [...new Set(wide)].sort() });
      continue;
    }
    const variants = /** @type {Array<'mid'|'lease'>} */ (['mid', 'lease']).map((stay) => `${o.id}${STAY_SUFFIX[stay]}`).filter((id) => !ids.has(id));
    out.push({ ...o, stay: 'short', conflictsWith: [...new Set([...widen(o.conflictsWith ?? []), ...variants])].sort() });
    for (const stay of /** @type {Array<'mid'|'lease'>} */ (['mid', 'lease'])) {
      const id = `${o.id}${STAY_SUFFIX[stay]}`;
      if (ids.has(id)) continue;
      const siblings = [o.id, ...variants.filter((v) => v !== id)];
      out.push({
        ...o,
        id,
        baseId: o.id,
        stay,
        unit: 'month',
        label: `${o.label}: ${STAY_LABEL[stay]}`,
        // furnishing is a small setup; a lease of a space that is already there is ready now. Neither needs a short-term rental permit.
        basis: o.basis === 'construction' ? 'construction' : stay === 'lease' ? 'existing' : 'setup',
        feasibility: longStayFeasibility(o.feasibility),
        conflictsWith: [...new Set([...widen(o.conflictsWith ?? []), ...siblings])].sort(),
        resourceUse: { ...(o.resourceUse ?? {}) },
        notes: [...(o.notes ?? []).filter((n) => !/permit or registration/i.test(n)),
          ...(o.categoryKey === 'entire_home' ? ['Renting the whole home for a month or more means you live elsewhere for that time.'] : [])],
      });
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The verified rule that limits this short-stay option to a primary residence, if any. @param {Opportunity} o */
export function primaryResidenceRule(o) {
  if (!isShortStay(o)) return null;
  return (o.feasibility?.rules ?? []).find((r) => r.verified && r.params && (r.params.primaryResidenceOnly === true || r.params.post2017RequiresOwnPrimaryResidence === true)) ?? null;
}

/**
 * Apply the owner's answer to "Do you live here?". 'no': every short-stay option a verified rule limits to a primary residence becomes
 * prohibited, with that rule as the reason. 'yes' and null change nothing here (the caps, taxes and fees still apply).
 * @param {Opportunity[]} opps @param {Residence} residence
 * @returns {Opportunity[]}
 */
export function applyResidence(opps, residence) {
  if (residence !== 'no') return opps;
  return opps.map((o) => {
    const r = primaryResidenceRule(o);
    if (!r || o.feasibility.status === 'prohibited') return o;
    const place = r.place ?? 'Local rules';
    const summary = `Not permitted because you do not live here: ${place} allows short-term rental (stays of 30 days or less) only in the host's own primary residence.`;
    return {
      ...o,
      feasibility: {
        ...o.feasibility,
        status: /** @type {const} */ ('prohibited'),
        rules: [{ ...r, effect: /** @type {const} */ ('prohibit'), summary }, ...o.feasibility.rules.filter((x) => x.ruleId !== r.ruleId)],
      },
    };
  });
}

/**
 * The shared pool of short-stay nights per residence: one resource per place whose verified cap applies, used by each capped option
 * by the nights one unit of it sells in `scenario` (the scenario being optimised: in the hopeful case more nights are sold, and the
 * pool must hold there too). Returns new opportunities (resourceUse added) and the capacities.
 * @param {Opportunity[]} opps @param {Record<string, OpportunityEstimate>} estimates @param {ScenarioName} [scenario]
 * @returns {{opps: Opportunity[], capacity: Record<string, number>}}
 */
export function poolNightCaps(opps, estimates, scenario = 'baseline') {
  /** @type {Record<string, number>} */
  const capacity = {};
  const out = opps.map((o) => {
    const e = estimates[o.id];
    const cap = e?.available ? (e.appliedLimits ?? []).find((l) => l.kind === 'annual_cap') : null;
    const nights = e?.perUnit?.[scenario]?.unitsPerYear;
    if (!cap || typeof nights !== 'number' || typeof cap.value !== 'number') return o;
    const place = (o.feasibility?.rules ?? []).find((r) => r.ruleId === cap.ruleId)?.place ?? cap.ruleId;
    const key = `short-term nights a year (${place})`;
    capacity[key] = Math.min(capacity[key] ?? Infinity, cap.value);
    return { ...o, resourceUse: { ...(o.resourceUse ?? {}), [key]: nights } };
  });
  return { opps: out, capacity };
}

/**
 * One full case (one answer to "Do you live here?"): options with stay lengths, residence gating, estimates, the night pool, the best
 * combination and the ranking. `baseOpps` are identifyOpportunities' output after the page's own filters.
 * @param {PropertyProfile} profile
 * @param {Opportunity[]} baseOpps
 * @param {{now:string, residence:Residence, overrides?:Record<string, any>, goal?:import('./types.js').OwnerGoal, constraints?:import('./types.js').OwnerConstraints, scenario?:ScenarioName}} opts
 */
export function legalCase(profile, baseOpps, { now, residence, overrides = {}, goal = 'max_net_income', constraints = {}, scenario = 'baseline', estimate = estimateOpportunity, only = null, priceFor = null }) {
  // `only` (a set of option ids, stay variants included) keeps just those options: the realistic net is worked out over the feasible ones
  const all = applyExclusiveGroups(applyResidence(withStayLengthOptions(baseOpps), residence), profile);
  const staged = only ? all.filter((o) => only.has(o.id)).map((o) => ((o.conflictsWith ?? []).every((x) => only.has(x)) ? o : { ...o, conflictsWith: (o.conflictsWith ?? []).filter((x) => only.has(x)) })) : all;
  /** @type {Record<string, OpportunityEstimate>} */
  const estimates = {};
  /** @type {string[]} */
  const badOverrides = [];
  /** @type {Array<{id:string, key:string}>} */
  const badFields = [];
  for (const o of staged) {
    let inputs = defaultInputs(o, profile);
    // a sourced price for this option (core/sourced-prices.js, behind the feasibility switch): it replaces the planning default, and the
    // owner's own number still wins over it
    const sp = priceFor ? priceFor(o) : null;
    if (sp && sp.priceCents) inputs = { ...inputs, priceCents: sp.priceCents };
    const ov = overrides[o.id];
    if (ov && typeof ov === 'object' && Object.keys(ov).length) {
      try { inputs = withOverrides(inputs, ov, now); } catch {
        // one bad field never throws away the good ones: each is tried on its own and only the bad ones are left out (and named)
        badOverrides.push(o.id);
        for (const [k, v] of Object.entries(ov)) {
          try { inputs = withOverrides(inputs, { [k]: v }, now); } catch { badFields.push({ id: o.id, key: k }); }
        }
      }
    }
    let e = estimate(o, inputs);
    // a sourced price with a ceiling (a commercial benchmark): no scenario's gross goes above it (review #14); the owner's own price is not capped
    if (e.available && sp && typeof sp.maxGrossCentsPerYear === 'number' && inputs.priceCents === sp.priceCents) e = capGross(e, sp.maxGrossCentsPerYear);
    // a figure that could not be computed (an input so large the sum overflows) is not available: never NaN, Infinity or $0
    if (e.available && !estimateFinite(e)) {
      badFields.push({ id: o.id, key: 'result' });
      if (!badOverrides.includes(o.id)) badOverrides.push(o.id);
      e = { ...e, available: false, scenarios: null, perUnit: null, confidence: 0, confidenceLabel: 'low', notAvailable: 'The numbers entered are too large to work out a figure' };
    }
    estimates[o.id] = e;
  }
  const { opps, capacity } = poolNightCaps(staged, estimates, scenario);
  const resourceCapacity = { ...defaultResourceCapacity(profile), ...(constraints.resourceCapacity ?? {}), ...capacity };
  const opt = optimize(opps, estimates, { goal, scenario, constraints: { ...constraints, resourceCapacity } });
  return { residence, opps, estimates, opt, ranking: rankOptions(opps, estimates, { scenario }), badOverrides, badFields };
}

/**
 * An estimate whose yearly gross is held at or below `max` in every scenario. What is cut from the gross is cut from the net in full
 * (never overstating the net: a fee that scales with gross would in fact shrink a little too). Marked `cappedAt`.
 * @param {any} e @param {number} max
 */
export function capGross(e, max) {
  /** @param {any} r */
  const cap = (r) => {
    if (!r || typeof r.grossCentsPerYear !== 'number' || r.grossCentsPerYear <= max) return r;
    const d = r.grossCentsPerYear - max;
    const noi = r.noiCentsPerYear - d;
    return { ...r, grossCentsPerYear: max, grossCentsPerMonth: Math.round(max / 12), noiCentsPerYear: noi, noiCentsPerMonth: Math.round(noi / 12),
      noiCentsByMonth: Array.isArray(r.noiCentsByMonth) ? r.noiCentsByMonth.map((/** @type {number} */ m) => Math.round(m - d / 12)) : r.noiCentsByMonth,
      guestPaysCentsPerYear: typeof r.guestPaysCentsPerYear === 'number' ? r.guestPaysCentsPerYear - d : r.guestPaysCentsPerYear,
      noiIfTaxOnTopCentsPerYear: typeof r.noiIfTaxOnTopCentsPerYear === 'number' ? r.noiIfTaxOnTopCentsPerYear - d : r.noiIfTaxOnTopCentsPerYear,
      roi: r.upfrontCents > 0 ? noi / r.upfrontCents : r.roi, paybackMonths: r.upfrontCents > 0 ? (noi > 0 ? Math.round((r.upfrontCents / (noi / 12)) * 10) / 10 : null) : r.paybackMonths, cappedAt: max };
  };
  const q = e.quantity ?? 1;
  const scenarios = Object.fromEntries(Object.entries(e.scenarios ?? {}).map(([k, r]) => [k, cap(r)]));
  const perUnit = e.perUnit ? Object.fromEntries(Object.entries(e.perUnit).map(([k, r]) => [k, q === 1 ? cap(r) : r])) : e.perUnit;
  return { ...e, scenarios, perUnit };
}

/**
 * Why no local rule was applied to one option's figure. 'not_checked': no place of rules is known, or the place has no verified rules
 * on file at all (the figure is an upper bound that may not be legal). 'long_stay': a 30+ day stay or a lease, whose rules (rent
 * control, eviction protection) are not on file. 'no_rule_on_file': the place's verified rules are on file and were applied where they
 * reach, but none covers this use (a pool, a backyard): to check, not a failed check.
 * @param {Opportunity|undefined} o @param {boolean} placeResolved @param {string[]} places
 * @returns {'not_checked'|'long_stay'|'no_rule_on_file'}
 */
export function uncheckedReason(o, placeResolved, places) {
  if (!placeResolved || !places.length) return 'not_checked';
  if (o?.stay === 'mid' || o?.stay === 'lease') return 'long_stay';
  return 'no_rule_on_file';
}

/**
 * How far local rules reach into a figure made of several options (a best combination): 'full' when a verified local rule was applied
 * to every option in it, 'none' when to none of them (or no place is known), 'partial' otherwise. `rulesApplied` on each row stays
 * strict; this is the separate, combined answer, with the parts not covered named, so partial is never read as full.
 * @param {Array<{id:string, label:string, status:string, rulesApplied?:boolean, uncheckedReason?:string|null}>} ranking
 * @param {string[]} ids @param {string[]} places
 * @returns {{rulesCoverage:'none'|'partial'|'full', uncovered:Array<{id:string, label:string, reason:string}>, places:string[]}}
 */
export function coverageOf(ranking, ids, places) {
  const set = new Set(ids);
  const rows = ranking.filter((r) => set.has(r.id) && r.status === 'estimated');
  const uncovered = rows.filter((r) => !r.rulesApplied).map((r) => ({ id: r.id, label: r.label, reason: r.uncheckedReason ?? 'not_checked' }));
  const rulesCoverage = !rows.length || uncovered.length === rows.length ? 'none' : uncovered.length ? 'partial' : 'full';
  return { rulesCoverage, uncovered: rulesCoverage === 'full' ? [] : uncovered, places: [...places] };
}

/** Every number in an estimate's scenarios is finite. @param {OpportunityEstimate} e */
function estimateFinite(e) {
  const ok = (/** @type {any} */ x) => (typeof x === 'number' ? Number.isFinite(x) : Array.isArray(x) ? x.every(ok) : x && typeof x === 'object' ? Object.values(x).every(ok) : true);
  return ok(e.scenarios) && ok(e.perUnit);
}

/**
 * Was a verified local rule applied to this option's figure? True when its rules are known (status not 'unknown') and at least one
 * verified rule of a real place (not a generic or Everyspace planning rule) is among them. False for a place with no rules on file,
 * for 30+ day stays and leases (no rules on file for them) and for an unverified rule. A figure for which this is false is shown with
 * the "Local rules were NOT applied" warning.
 * @param {Opportunity} o
 */
export function figureRulesApplied(o) {
  const f = o?.feasibility;
  if (!f || f.status === 'unknown') return false;
  const loc = (f.rules ?? []).filter((r) => !String(r.ruleId).startsWith('generic/') && !String(r.ruleId).startsWith('everyspace/') && r.source !== 'owner');
  return loc.length > 0 && loc.every((r) => r.verified === true);
}

/** The option that rents out the units of a building: it needs the owner's "how many units could you offer". @param {Opportunity} o */
export function isUnitOption(o) { return Boolean(o.quantityNeeded) || o.id === 'apartment_unit' || o.quantityKind === 'units'; }

const hasAttr = (/** @type {any} */ a) => Boolean(a) && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined;

/**
 * The one pipeline behind every legal net-income figure shown to an owner (the estimator page and the Host Console quick scan both
 * call this, so they cannot disagree): the chosen place of rules, the options for this kind of property, the HOA and
 * building-unit holds, stay lengths, "Do you live here?", caps, taxes, fees and the ranking. Pure; `now` injected.
 * @param {PropertyProfile} profile the looked-up (or typed) profile, before the owner's chosen place of rules
 * @param {{now:string, view?:string|null, residence?:Residence, rulePlace?:string|null, overrides?:Record<string, any>,
 *   goal?:import('./types.js').OwnerGoal, includeInvestments?:boolean, onlyKnownRules?:boolean, noStrangers?:boolean, maxUpfrontCents?:number|null,
 *   scenario?:ScenarioName}} opts
 */
export function legalIncomeView(profile, { now, view = null, residence = null, rulePlace = '', overrides = {}, goal = 'max_net_income', includeInvestments = false,
  onlyKnownRules = false, noStrangers = false, maxUpfrontCents = null, scenario = 'baseline', feasibility = null }) {
  const withPlace = withRulePlace(profile, rulePlace, now);
  let opps = identifyOpportunities(withPlace, { now, includeInvestmentIdeas: includeInvestments });
  const allOpps = opps;
  // Behind the feasibility switch: a lot with two or more homes is never offered as one "entire home" (said, not silently dropped)
  /** @type {Array<{id:string, label:string, reason:string}>} */
  const removed = [];
  // one unit in a building (the owner said so: view 'condo'): their own unit is "the home", so the whole-unit option stays
  const oneUnit = view === 'condo';
  if (feasibility && isMultiUnit(withPlace) && !oneUnit) {
    for (const o of opps.filter((x) => x.categoryKey === 'entire_home')) removed.push({ id: o.id, label: o.label, reason: `This lot has ${unitCount(withPlace) ?? 'several'} homes on it, so "entire home" does not apply: each unit is rented on its own, and units with tenants are not yours to rent out.` });
    opps = opps.filter((x) => x.categoryKey !== 'entire_home');
  }
  // a house with its ADU: the second home is the ADU option; "apartment / unit" would count the same home twice (said, not silently dropped)
  if (feasibility && isHouseWithAdu(withPlace) && !oneUnit) {
    for (const o of opps.filter((x) => x.categoryKey === 'apartment_unit')) removed.push({ id: o.id, label: o.label, reason: 'The second home on this lot is its ADU, shown as the ADU option; it is not also counted as an apartment.' });
    opps = opps.filter((x) => x.categoryKey !== 'apartment_unit');
  }
  const hoa = hasAttr(withPlace.attributes.hoa_allows_rentals) ? withPlace.attributes.hoa_allows_rentals.value : null;
  // a condo whose HOA does not allow rentals: those options are ruled out; a building owner who has not said how many units they could
  // offer: the unit option waits for that one answer instead of showing a number
  const hoaBlocked = view === 'condo' && hoa === 'no';
  if (hoaBlocked) opps = [];
  const unitsSaid = hasAttr(withPlace.attributes.units_available_to_rent);
  const hold = view === 'building' && !unitsSaid ? opps.filter(isUnitOption) : [];
  if (hold.length) opps = opps.filter((o) => !isUnitOption(o));
  if (view === 'building' && unitsSaid && withPlace.attributes.units_available_to_rent.value === 0) opps = opps.filter((o) => !isUnitOption(o));
  /** @type {import('./types.js').OwnerConstraints} */
  const constraints = { allowUnknownRegulatory: !onlyKnownRules, resourceCapacity: defaultResourceCapacity(withPlace) };
  if (noStrangers) constraints.noStrangersInHome = true;
  if (typeof maxUpfrontCents === 'number' && Number.isFinite(maxUpfrontCents) && maxUpfrontCents >= 0) constraints.maxUpfrontCents = maxUpfrontCents;
  // Not answered: the "you live here" case in full and the "you do not live here" case beside it.
  const priceFor = feasibility?.priceFor ?? null;
  const caseOf = (/** @type {Residence} */ r) => legalCase(withPlace, opps, { now, residence: r, overrides, goal, scenario, constraints, priceFor });
  const main = caseOf(residence === 'no' ? 'no' : 'yes');
  const residenceMatters = main.opps.some((o) => primaryResidenceRule(o));
  const other = residence === null && residenceMatters ? caseOf('no') : null;
  const placeKnown = Boolean(lookedUpPlace(profile));
  // the place the rules were read for: looked up in full, or chosen by the owner (not "other"). Without one no figure has local rules.
  const placeResolved = placeKnown || RULE_PLACES.some((p) => p.id === rulePlace) && withPlace !== profile;
  const places = placeResolved ? [...new Set(main.opps.flatMap((o) => (o.feasibility.rules ?? []).filter((r) => r.verified && r.place).map((r) => r.place)))] : [];
  const mark = (/** @type {ReturnType<typeof legalCase>|null} */ c) => {
    if (!c) return c;
    const byId = new Map(c.opps.map((o) => [o.id, o]));
    const ranking = c.ranking.map((r) => {
      const o = /** @type {Opportunity} */ (byId.get(r.id));
      const applied = placeResolved && figureRulesApplied(o);
      return { ...r, rulesApplied: applied, rulesCoverage: /** @type {'full'|'none'} */ (applied ? 'full' : 'none'),
        uncheckedReason: applied ? null : uncheckedReason(o, placeResolved, places) };
    });
    return { ...c, ranking, coverage: coverageOf(ranking, c.opt.selected, places), groups: groupsUsed(c.opps, withPlace, c.opt.selected),
      assetTypes: assetTypeReport(c.opps, ranking) };
  };
  const m = /** @type {ReturnType<typeof legalCase>} */ (mark(main));
  const o2 = mark(other);
  // true when any figure on show (an estimated row) carries no local rules: the page shows the warning next to it
  const anyUnchecked = [m, o2].some((c) => c && c.ranking.some((r) => r.status === 'estimated' && !r.rulesApplied));
  // Feasibility (switch on): assess every option, then work out the best combination over the feasible ones only (no double counting:
  // the same conflicts and the shared night pool apply). The figure above it, over every option, is kept as the gross potential.
  const feas = (/** @type {any} */ c, /** @type {Residence} */ r) => {
    if (!c || !feasibility) return null;
    const assessments = assessOptions(c, withPlace, { assumptions: feasibility.assumptions ?? {}, demand: feasibility.demand ?? {}, held: hold, priceFor, benchmarkFor: feasibility.benchmarkFor ?? null, oneUnit });
    const ids = new Set(feasibleIds(assessments));
    const f = legalCase(withPlace, opps, { now, residence: r, overrides, goal, scenario, constraints, only: ids, priceFor });
    const why = new Map(f.opt.rejected.map((x) => [x.id, x.reason]));
    const marked = assessments.map((a) => (a.feasible !== 'yes' ? { ...a, inNet: false, notInNet: null }
      : f.opt.selected.includes(a.id) ? { ...a, inNet: true, notInNet: null }
        : { ...a, inNet: false, notInNet: f.opt.investments.includes(a.id) ? 'Needs a permit or registration first: shown separately, not added to this total' : String(why.get(a.id) ?? 'Not part of the best combination') }));
    return { assessments: marked, opt: f.opt, estimates: f.estimates, selected: f.opt.selected, groups: groupsUsed(c.opps, withPlace, f.opt.selected), removed };
  };
  const feasMain = feas(m, residence === 'no' ? 'no' : 'yes');
  const feasOther = feas(o2, 'no');
  return { profile: withPlace, allOpps, opps: m.opps, hoa, hoaBlocked, hold, main: feasMain ? { ...m, feasibility: feasMain } : m, other: o2 && feasOther ? { ...o2, feasibility: feasOther } : o2, residenceMatters, places, placeKnown, placeResolved, anyUnchecked, removed };
}

// ---------------------------------------------------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------------------------------------------------

const DEFAULT_INPUT_WORDS = Object.freeze({
  priceCents: 'price', unitsPerMonth: 'how often it is rented', platformFeeRate: 'listing-site fee', seasonality: 'busy and quiet months',
  capacityUnitsPerMonth: 'hours available', upfrontCents: 'start-up cost',
});

/**
 * @typedef {Object} RankDeduction
 * @property {'listing_fee'|'occupancy_tax'|'registration'|'per_night_fee'|'cleaning'|'utilities'|'insurance'} kind
 * @property {string} label
 * @property {number} cents             yearly amount; for a tax paid by the guest this is what the guest pays, not subtracted
 * @property {boolean} subtracted
 * @property {string} source
 * @property {string} [sourceUrl]
 * @property {boolean} [toVerify]
 * @property {boolean} [planningDefault]
 */

/**
 * @typedef {Object} RankRow
 * @property {string} id
 * @property {string} label
 * @property {'estimated'|'needs_input'|'not_permitted'} status
 * @property {'allowed_with_limits'|'allowed'|'not_verified'|'unknown'|'not_permitted'} rules
 * @property {string} rulesText
 * @property {string|null} basis
 * @property {number|null} grossCentsPerYear
 * @property {number|null} netCentsPerYear
 * @property {number|null} netLowCentsPerYear
 * @property {number|null} netHighCentsPerYear
 * @property {number|null} netIfTaxOnTopCentsPerYear  only when who pays the occupancy tax is to verify
 * @property {RankDeduction[]} deductions
 * @property {{nights:number, uncapped:number, value:number, label:string, source:string, sourceUrl?:string}|null} cap
 * @property {string} confidenceLabel
 * @property {string[]} defaults        plain words for each revenue input that is a planning default
 * @property {{reason:string, source:string, sourceUrl?:string}|null} notPermitted
 * @property {string[]} needs           input keys the owner must give before a number is shown
 * @property {string[]} notIncluded     plain words for each cost that is not in the net, and why ("Cleaning: not included (bookings unknown)")
 * @property {string|null} notAvailable  why no figure could be worked out from the numbers given (too large), else null
 * @property {boolean} rulesApplied     a verified local rule was applied to this figure (figureRulesApplied); false = show the warning
 */

/** A rate as a percentage with up to two decimals: 0.155 -> "15.5%", 0.0004 -> "0.04%". @param {number} x */
const pct = (x) => `${Number((x * 100).toFixed(2))}%`;
const COST_WORDS = Object.freeze({ cleaningCentsPerBooking: 'Cleaning', utilitiesCentsPerMonth: 'Extra utilities', insuranceCentsPerMonth: 'Extra insurance' });

/**
 * Every option ranked by net income a year in `scenario`: options with a number first (highest net first, ties by id), then options
 * waiting for an owner number, then options that are not permitted.
 * @param {Opportunity[]} opps @param {Record<string, OpportunityEstimate>} estimates @param {{scenario?:ScenarioName}} [opts]
 * @returns {RankRow[]}
 */
export function rankOptions(opps, estimates, { scenario = 'baseline' } = {}) {
  const rows = opps.map((o) => rankRow(o, estimates[o.id], scenario));
  const order = { estimated: 0, needs_input: 1, not_permitted: 2 };
  return rows.sort((a, b) => order[a.status] - order[b.status]
    || (b.netCentsPerYear ?? -Infinity) - (a.netCentsPerYear ?? -Infinity)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** @param {Opportunity} o @param {OpportunityEstimate|undefined} e @param {ScenarioName} scenario @returns {RankRow} */
function rankRow(o, e, scenario) {
  const f = o.feasibility;
  const rulesKind = f.status === 'prohibited' ? 'not_permitted'
    : f.status === 'unknown' ? 'unknown'
      : (f.rules ?? []).some((r) => !r.verified && (r.effect !== 'require' || !/^(generic|everyspace)\//.test(String(r.ruleId)))) ? 'not_verified'
        : f.status === 'restricted' ? 'allowed_with_limits' : 'allowed';
  const rulesText = {
    not_permitted: 'Not permitted here',
    unknown: o.stay === 'mid' || o.stay === 'lease'
      ? ((f.setAside ?? []).length ? 'Short-term rental rules do not apply (over 30 days). Rules for longer stays and leases are not on file.' : 'Local rules not on file for this place')
      : f.note ?? 'Local rules not on file for this place',
    not_verified: 'Local rule text not verified yet: check with your city',
    allowed_with_limits: 'Allowed with the verified limits shown',
    allowed: 'Allowed under the verified rules on file',
  }[rulesKind];
  /** @type {RankRow} */
  const row = {
    id: o.id, label: o.label, status: 'needs_input', rules: /** @type {any} */ (rulesKind), rulesText, basis: o.basis ?? null,
    grossCentsPerYear: null, netCentsPerYear: null, netLowCentsPerYear: null, netHighCentsPerYear: null, netIfTaxOnTopCentsPerYear: null,
    deductions: [], cap: null, confidenceLabel: e?.confidenceLabel ?? 'low', defaults: [], sourced: [], notPermitted: null, needs: [],
    notIncluded: [], notAvailable: null, rulesApplied: figureRulesApplied(o), occupancy: null, expenses: null, priceSource: null,
  };
  if (!e) return row;
  // an estimated input with a published source of its own (a listed asking price, a commercial comparison: it carries the source's page) is
  // "sourced" and named with its source and caveat, never called a default (review #10); every other estimated input (the built-in
  // starting numbers, an unverified listing-site fee) stays a default assumption
  const input = (/** @type {string} */ k) => /** @type {any} */ (e.inputs)[k];
  const own = (/** @type {string} */ k) => input(k)?.tag === 'estimated' && input(k)?.source !== DEFAULT_SOURCE && /^https:\/\//.test(String(input(k)?.sourceUrl ?? ''));
  row.defaults = Object.entries(DEFAULT_INPUT_WORDS).filter(([k]) => input(k)?.tag === 'estimated' && !own(k)).map(([, w]) => w);
  row.sourced = Object.entries(DEFAULT_INPUT_WORDS).filter(([k]) => own(k))
    .map(([k, w]) => ({ what: w, source: String(input(k).source), sourceUrl: input(k).sourceUrl, note: input(k).note ?? '' }));
  if (e.prohibited) {
    row.status = 'not_permitted';
    row.notPermitted = { reason: e.prohibited.reason, source: e.prohibited.source, ...(e.prohibited.sourceUrl ? { sourceUrl: e.prohibited.sourceUrl } : {}) };
    return row;
  }
  const notAvailable = /** @type {any} */ (e).notAvailable;
  const fin = (/** @type {any} */ x) => typeof x === 'number' && Number.isFinite(x);
  const sc = e.scenarios;
  if (e.available && sc && !['conservative', 'baseline', 'optimistic'].every((n) => fin(sc[/** @type {ScenarioName} */ (n)]?.noiCentsPerYear) && fin(sc[/** @type {ScenarioName} */ (n)]?.grossCentsPerYear))) {
    row.notAvailable = 'The numbers entered are too large to work out a figure';
    return row;
  }
  if (!e.available || !sc) {
    if (typeof notAvailable === 'string') { row.notAvailable = notAvailable; return row; }
    row.needs = e.missing.filter((k) => ['priceCents', 'unitsPerMonth', 'capacityUnitsPerMonth'].includes(k));
    return row;
  }
  const r = sc[scenario];
  row.status = 'estimated';
  row.grossCentsPerYear = r.grossCentsPerYear;
  row.netCentsPerYear = r.noiCentsPerYear;
  row.netLowCentsPerYear = e.scenarios.conservative.noiCentsPerYear;
  row.netHighCentsPerYear = e.scenarios.optimistic.noiCentsPerYear;
  const lim = (/** @type {string} */ kind) => (e.appliedLimits ?? []).find((l) => l.kind === kind);
  const inp = e.inputs;
  const src = (/** @type {any} */ s) => ({ source: s.source, ...(s.sourceUrl ? { sourceUrl: s.sourceUrl } : {}) });
  if (inp.platformFeeRate.tag !== 'unavailable' && (r.platformFeeCentsPerYear ?? 0) > 0) {
    row.deductions.push({ kind: 'listing_fee', label: `Listing-site fee (${pct(inp.platformFeeRate.value)})`, cents: r.platformFeeCentsPerYear ?? 0, subtracted: true, ...src(inp.platformFeeRate), planningDefault: inp.platformFeeRate.tag === 'estimated' });
  }
  if (inp.taxRate.tag !== 'unavailable' && (r.occupancyTaxCentsPerYear ?? 0) > 0) {
    const t = lim('tax_rate');
    const borne = r.taxBorneBy;
    row.deductions.push({
      kind: 'occupancy_tax',
      label: borne === 'guest' ? `Occupancy tax (${pct(inp.taxRate.value)}): paid by the guest on top of your price, not taken from your income`
        : borne === 'to_verify' ? `Occupancy tax (${pct(inp.taxRate.value)}): taken from your income here; to verify whether it is added on top of your price instead`
          : `Occupancy tax (${pct(inp.taxRate.value)})`,
      cents: r.occupancyTaxCentsPerYear ?? 0, subtracted: borne !== 'guest', ...(t ? { source: t.source, ...(t.sourceUrl ? { sourceUrl: t.sourceUrl } : {}) } : src(inp.taxRate)),
      ...(borne === 'to_verify' ? { toVerify: true } : {}),
    });
    if (borne === 'to_verify') row.netIfTaxOnTopCentsPerYear = r.noiIfTaxOnTopCentsPerYear ?? null;
  }
  if (inp.permitCentsPerYear.tag !== 'unavailable' && (r.permitCentsPerYearCharged ?? 0) > 0) {
    const p = lim('permit_fee');
    row.deductions.push({ kind: 'registration', label: p ? p.label.replace(/^\$[\d.,]+\/year registration fee/, 'Registration fee') : 'Permit or registration fee', cents: r.permitCentsPerYearCharged ?? 0, subtracted: true, ...(p ? { source: p.source, ...(p.sourceUrl ? { sourceUrl: p.sourceUrl } : {}) } : src(inp.permitCentsPerYear)), ...(p?.toVerify ? { toVerify: true } : {}) });
  }
  if ((r.perNightFeeCentsPerYear ?? 0) > 0) {
    const pn = lim('per_night_fee');
    row.deductions.push({ kind: 'per_night_fee', label: pn?.label ?? 'Per-night fee', cents: r.perNightFeeCentsPerYear ?? 0, subtracted: true, source: pn?.source ?? 'rule', ...(pn?.sourceUrl ? { sourceUrl: pn.sourceUrl } : {}) });
  }
  // the yearly amounts actually subtracted (summed month by month), so gross less the deductions listed is the net shown, to the cent
  for (const [kind, field, label, key] of /** @type {const} */ ([['cleaning', 'cleaningCentsPerYear', 'Cleaning', 'cleaningCentsPerBooking'], ['utilities', 'utilitiesCentsPerYear', 'Extra utilities', 'utilitiesCentsPerMonth'], ['insurance', 'insuranceCentsPerYear', 'Extra insurance', 'insuranceCentsPerMonth']])) {
    const y = r[field];
    if (typeof y === 'number' && y > 0) row.deductions.push({ kind, label, cents: y, subtracted: true, ...src(inp[key]) });
  }
  // what is not in the net, said in words instead of a silent zero
  for (const [key, words] of Object.entries(COST_WORDS)) {
    const k = /** @type {keyof typeof inp} */ (key);
    if (key === 'cleaningCentsPerBooking' && (e.notIncluded ?? []).some((n) => n.key === key)) row.notIncluded.push(`${words}: not included (bookings unknown)`);
    else if (inp[k]?.tag === 'unavailable') row.notIncluded.push(`${words}: not included (not entered)`);
  }
  const c = lim('annual_cap');
  if (c && typeof c.value === 'number') {
    const q = typeof e.quantity === 'number' && e.quantity > 1 ? e.quantity : 1;
    const one = e.perUnit?.[scenario];
    row.cap = { nights: r.unitsPerYear ?? 0, uncapped: r.uncappedUnitsPerYear ?? 0, value: c.value, label: q > 1 ? `${c.label} per unit (${q} units)` : c.label, source: c.source, ...(c.sourceUrl ? { sourceUrl: c.sourceUrl } : {}),
      ...(q > 1 ? { quantity: q, perUnitNights: one?.unitsPerYear ?? 0, perUnitUncapped: one?.uncappedUnitsPerYear ?? 0 } : {}) };
  }
  row.occupancy = occupancyText(o, e, scenario);
  row.expenses = expensesText(row);
  row.priceSource = inp.priceCents.tag === 'owner-confirmed' ? 'your number' : String(inp.priceCents.source);
  return row;
}

const BOOKED = Object.freeze({ night: 'nights booked', day: 'days booked', hour: 'hours booked', week: 'weeks rented', month: 'months rented' });
const EXPENSE_WORDS = Object.freeze({ listing_fee: 'listing-site fee', occupancy_tax: 'occupancy tax', registration: 'registration fee', per_night_fee: 'per-night fee', cleaning: 'cleaning', utilities: 'extra utilities', insurance: 'extra insurance' });

/** How often the figure assumes it is rented (per unit, after any night cap), and whose assumption that is. */
function occupancyText(/** @type {any} */ o, /** @type {any} */ e, /** @type {ScenarioName} */ scenario) {
  const n = (/** @type {string} */ s) => Math.round(((e.perUnit ?? e.scenarios)[s]?.unitsPerYear ?? 0) * 10) / 10;
  const u = e.inputs.unitsPerMonth;
  const whose = u.tag === 'owner-confirmed' ? 'your number' : u.source;
  const each = (e.quantity ?? 1) > 1 ? ' for each unit' : '';
  return `Occupancy assumed: ${n(scenario)} ${BOOKED[/** @type {keyof typeof BOOKED} */ (o.unit)] ?? o.unit} a year${each} (${n('conservative')} to ${n('optimistic')} across the range). Source: ${whose}.`;
}

/** Which expenses are taken off the net, and which are not. */
function expensesText(/** @type {RankRow} */ row) {
  const inc = row.deductions.filter((d) => d.subtracted).map((d) => EXPENSE_WORDS[d.kind]);
  const out = row.notIncluded.map((t) => t.split(':')[0].toLowerCase());
  return `${inc.length ? `Expenses taken off: ${inc.join(', ')}.` : 'No expenses are taken off.'}${out.length ? ` Not included: ${out.join(', ')}.` : ''}`;
}
