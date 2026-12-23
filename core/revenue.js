// @ts-check
// Deterministic revenue model (docs/revenue-method.md §2-§6). Pure functions: no I/O, no clock, no randomness.
// Money is integer cents. Rounding: `roundCents` = half away from zero, with a tiny tolerance so that binary
// floating-point noise (e.g. 15299.999999999998) does not move a value across a half-cent boundary.

import { defaultPrice, defaultVolume, DEFAULT_SOURCE, LEASE_VOLUME } from './data/assumptions.js';
import { defaultChannelFor, FEE_CONFIDENCE, FEE_SOURCE } from './data/platform-fees.js';
import { SPREAD_SETS, SPREAD_SOURCE, SCENARIO_NAMES } from './data/scenarios.js';

/** @typedef {import('./types.js').Opportunity} Opportunity */
/** @typedef {import('./types.js').PropertyProfile} PropertyProfile */
/** @typedef {import('./types.js').EstimateInputs} EstimateInputs */
/** @typedef {import('./types.js').ScenarioResult} ScenarioResult */
/** @typedef {import('./types.js').ScenarioName} ScenarioName */
/** @typedef {import('./types.js').OpportunityEstimate} OpportunityEstimate */
/** @typedef {import('./types.js').ConfidenceLabel} ConfidenceLabel */
/** @template T @typedef {import('./types.js').Sourced<T>} Sourced */

/** @type {ReadonlyArray<keyof EstimateInputs>} */
export const INPUT_KEYS = Object.freeze([
  'priceCents', 'unitsPerMonth', 'capacityUnitsPerMonth', 'bookingsPerMonth', 'platformFeeRate',
  'cleaningCentsPerBooking', 'utilitiesCentsPerMonth', 'insuranceCentsPerMonth', 'taxRate', 'permitCentsPerYear',
  'upfrontCents', 'seasonality',
]);
/** Without these no number is shown (price/volume per §5; capacity and seasonality are structural). */
const REQUIRED_KEYS = Object.freeze(['priceCents', 'unitsPerMonth', 'capacityUnitsPerMonth', 'seasonality']);
/** Cost inputs: when unavailable they are excluded from the math and cap confidence at 0.3 (§5). */
const COST_KEYS = Object.freeze([
  'bookingsPerMonth', 'platformFeeRate', 'cleaningCentsPerBooking', 'utilitiesCentsPerMonth',
  'insuranceCentsPerMonth', 'taxRate', 'permitCentsPerYear', 'upfrontCents',
]);
const RATE_KEYS = Object.freeze(['platformFeeRate', 'taxRate']);
const TAGS = Object.freeze(['measured', 'estimated', 'owner-confirmed', 'unavailable']);

export const DAYS_PER_MONTH = 30.4; // docs/revenue-method.md §2 (calendar arithmetic)
export const MISSING_COST_CAP = 0.3; // §5
export const REGULATORY_CAP = 0.3; // §5
export const DEFAULT_INPUT_CAP = 0.6; // §6: "medium" at most while a revenue-driving input is a planning default
export const OWNER_CONFIDENCE = 0.9; // §2
export const SEASONALITY_CONFIDENCE = 0.1; // §2
export const UPFRONT_EXISTING_CONFIDENCE = 0.2;

/** Capacity in billable units per month for each DurationUnit (pure calendar arithmetic). */
const CAPACITY = Object.freeze({
  night: { value: DAYS_PER_MONTH, tag: 'measured', method: '30.4 nights a month' },
  day: { value: DAYS_PER_MONTH, tag: 'measured', method: '30.4 days a month' },
  week: { value: DAYS_PER_MONTH / 7, tag: 'measured', method: '30.4 days / 7 weeks a month' },
  month: { value: 1, tag: 'measured', method: '1 month a month' },
  hour: { value: 24 * DAYS_PER_MONTH, tag: 'estimated', method: '24 hours x 30.4 days (physical maximum; set your real opening hours)' },
});

// ---------- small private helpers ----------

/**
 * Round to an integer, half away from zero, tolerant of float noise.
 * @param {number} x
 */
export function roundCents(x) {
  const a = Math.abs(x);
  const r = Math.floor(a + 0.5 + 1e-9 + a * 1e-12);
  return r === 0 ? 0 : Math.sign(x) * r;
}

/** @param {number} x */
const round1 = (x) => roundCents(x * 10) / 10;

/** @param {number} cents */
const fmtMoney = (cents) => (cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2));

/**
 * @template T
 * @param {T} value @param {string|undefined} unit @param {Partial<Sourced<T>>} meta
 * @returns {Sourced<T>}
 */
function mk(value, unit, meta) {
  /** @type {Sourced<T>} */
  const s = { value, tag: meta.tag ?? 'estimated', source: meta.source ?? DEFAULT_SOURCE, retrievedAt: meta.retrievedAt ?? null, confidence: meta.confidence ?? 0 };
  if (unit) s.unit = unit;
  if (meta.sourceUrl) s.sourceUrl = meta.sourceUrl;
  if (meta.method) s.method = meta.method;
  if (meta.note) s.note = meta.note;
  return s;
}

/** @param {string} reason @param {string} [unit] @returns {Sourced<any>} */
function unavailableInput(reason, unit) {
  return mk(null, unit, { tag: 'unavailable', source: 'none', confidence: 0, note: reason });
}

/** @template T @param {Sourced<T>} s @returns {Sourced<T>} */
function cloneSourced(s) {
  const c = { ...s };
  if (Array.isArray(s.value)) c.value = /** @type {any} */ ([...s.value]);
  return c;
}

/** @param {number} n @returns {ConfidenceLabel} */
export function labelFor(n) { return n >= 0.75 ? 'high' : n >= 0.4 ? 'medium' : 'low'; }

/** @param {object} o @param {string} k */
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Extract verified numeric limits, flat regulatory fees, and verified prohibitions from an opportunity's feasibility.
 * Unverified rules never change any number. Rules arrive sorted highest-specificity first.
 * @param {Opportunity} opportunity
 */
export function verifiedRuleEffects(opportunity) {
  const rules = (opportunity?.feasibility?.rules ?? []).filter((r) => r && r.verified === true);
  const placeOf = (/** @type {any} */ r) => r.place ?? 'Local rules';
  const sourceOf = (/** @type {any} */ r) => r.source ?? r.sourceRef ?? r.ruleId;

  const prohibitedRule = opportunity?.feasibility?.status === 'prohibited'
    ? rules.find((r) => r.effect === 'prohibit') ?? null
    : null;
  const prohibited = prohibitedRule
    ? { ruleId: prohibitedRule.ruleId, summary: prohibitedRule.summary, source: sourceOf(prohibitedRule), sourceUrl: prohibitedRule.sourceUrl, place: placeOf(prohibitedRule) }
    : null;

  /** @type {any} */ let taxRate = null;
  /** @type {any} */ let permitCentsPerYear = null;
  /** @type {any} */ let perNightFeeCents = null;
  /** @type {any} */ let annualCap = null;

  // Short-term rental rules (stays of 30 days or less) never change a 30+ day stay or a lease: no occupancy tax, no
  // home-sharing registration, no per-night fee and no night cap on those (fix (a) on ai/gemini-apply-limits).
  const short = isShortStay(opportunity);
  for (const r of rules) {
    const p = r.params;
    if (!p || typeof p !== 'object') continue;
    if (!short && isShortStayRule(r)) continue;
    const base = { ruleId: r.ruleId, source: sourceOf(r), sourceUrl: r.sourceUrl, place: placeOf(r), verifiedAt: r.verifiedAt ?? null };
    if (!taxRate && typeof p.taxRate === 'number') {
      // Who bears the tax is decided only by rule text the repo records (params.taxPaidByGuest + its quote); otherwise it is "to verify".
      taxRate = { ...base, value: p.taxRate, paidBy: p.taxPaidByGuest === true ? 'guest' : 'to_verify', ...(p.taxIncidenceQuote ? { incidenceQuote: p.taxIncidenceQuote, incidenceSourceUrl: p.taxIncidenceSourceUrl } : {}) };
    }
    if (!permitCentsPerYear && typeof p.permitCentsPerYear === 'number') {
      const surcharge = typeof p.permitSurchargeRate === 'number' && p.permitSurchargeRate > 0 ? p.permitSurchargeRate : 0;
      permitCentsPerYear = { ...base, value: roundCents(p.permitCentsPerYear * (1 + surcharge)), baseCents: p.permitCentsPerYear, surchargeRate: surcharge,
        // one registration per host per residence (the rule's own params name the categories that share it); null = not settled by the rule text
        sharedGroup: Array.isArray(p.registrationSharedByCategories) && p.registrationSharedByCategories.includes(opportunity.categoryKey) ? r.ruleId : null };
    }
    if (short && opportunity.unit === 'night') {
      if (!perNightFeeCents && typeof p.perNightFeeCents === 'number' && p.perNightFeeCents > 0) {
        perNightFeeCents = { ...base, value: p.perNightFeeCents };
      }
      if (!annualCap) {
        if (typeof p.maxDaysPerYear === 'number') {
          annualCap = { ...base, value: p.maxDaysPerYear, unhostedOnly: false };
        } else if (typeof p.maxUnhostedNightsPerYear === 'number' && (!Array.isArray(p.unhostedCategoryKeys) || p.unhostedCategoryKeys.includes(opportunity.categoryKey))) {
          annualCap = { ...base, value: p.maxUnhostedNightsPerYear, unhostedOnly: true };
        }
      }
    }
  }
  return { prohibited, taxRate, permitCentsPerYear, perNightFeeCents, annualCap };
}

/** @param {{value:number, source:string, sourceUrl?:string, place:string, verifiedAt:string|null, paidBy?:string}} r */
const sourcedTax = (r) => mk(r.value, 'fraction', {
  tag: 'measured', source: r.source, sourceUrl: r.sourceUrl, retrievedAt: r.verifiedAt, confidence: 0.9,
  method: `${round1(r.value * 100)}% statutory occupancy tax (${r.place})`,
  note: r.paidBy === 'guest'
    ? 'Charged to the guest on top of your price (rule text quoted with the rule), so it is not taken from your income'
    : 'To verify: whether this tax is added on top of your price (paid by the guest) or comes out of it. Taken from your income here, the lower case',
});

/** @param {{value:number, baseCents?:number, surchargeRate?:number, source:string, sourceUrl?:string, place:string, verifiedAt:string|null}} r */
const sourcedPermit = (r) => mk(r.value, 'cents', {
  tag: 'measured', source: r.source, sourceUrl: r.sourceUrl, retrievedAt: r.verifiedAt, confidence: 0.9,
  method: r.surchargeRate
    ? `$${fmtMoney(r.value)}/year verified registration fee: $${fmtMoney(r.baseCents ?? r.value)} base + ${round1(r.surchargeRate * 100)}% surcharge (${r.place})`
    : `$${fmtMoney(r.value)}/year verified registration fee (${r.place})`,
});

/** Short-stay categories whose nightly price has no licensed local source. */
const STAY_CATEGORIES = new Set(['entire_home', 'private_room', 'adu', 'apartment_unit']);
export const NO_NIGHTLY_DATA_NOTE = 'No licensed local nightly-rate data is on file: this is a built-in starting number, not data. Enter your own rate or a comparable\'s.';
export const NO_RENT_NOTE = 'No figure yet: no sourced monthly rent for this area is on file. Enter what you would charge to rank it';

/** Units that are stays of 30 days or less. A month or longer is a 30+ day stay. */
const SHORT_STAY_UNITS = new Set(['night', 'day', 'week']);
/**
 * Is this opportunity a short stay (30 days or less), the only kind short-term rental rules govern? An explicit `stay`
 * ('short' | 'mid' = 30+ day furnished | 'lease' = 12-month lease) wins; otherwise nightly, daily and weekly units are short stays.
 * @param {any} opportunity
 */
export function isShortStay(opportunity) {
  if (opportunity?.stay) return opportunity.stay === 'short';
  return SHORT_STAY_UNITS.has(opportunity?.unit);
}
/**
 * Does a rule govern only stays of 30 days or less? Read from its own verified parameters: `maxStayDays` <= 30, or a
 * stated minimum for longer rentals (`longTermMinDays`, `minRentalDaysWhenRestricted`).
 * @param {{params?:Record<string, any>}} rule
 */
export function isShortStayRule(rule) {
  const p = rule?.params ?? {};
  return (typeof p.maxStayDays === 'number' && p.maxStayDays <= 30) || typeof p.longTermMinDays === 'number' || typeof p.minRentalDaysWhenRestricted === 'number';
}

// ---------- defaults ----------

/**
 * Default inputs for one opportunity. Every field is a Sourced value; anything without a recorded default is
 * 'unavailable'. `profile` is accepted for the pinned interface; no profile attribute is a revenue input today.
 * @param {Opportunity} opportunity
 * @param {PropertyProfile} [_profile]
 * @param {{jurisdictionDefaults?: {taxRate?: Sourced<number>, permitCentsPerYear?: Sourced<number>}}} [opts]
 * @returns {EstimateInputs}
 */
export function defaultInputs(opportunity, _profile, opts = {}) {
  if (!opportunity || typeof opportunity.categoryKey !== 'string' || typeof opportunity.unit !== 'string') {
    throw new Error('defaultInputs: opportunity with categoryKey and unit is required');
  }
  const { categoryKey: cat, unit } = opportunity;
  const cap = own(CAPACITY, unit) ? CAPACITY[/** @type {keyof typeof CAPACITY} */ (unit)] : null;

  // A 30+ day stay or a lease of a living space has no sourced monthly rent on file (the demo's monthly and lease figures are
  // uncited, and no rent source is recorded as usable in this repo), so no rent is assumed: the owner enters it.
  const stayVariant = opportunity.stay === 'mid' || opportunity.stay === 'lease';
  const p = stayVariant ? null : defaultPrice(cat, unit);
  const priceCents = p
    ? mk(p.valueCents, 'cents', { confidence: p.confidence, method: `${p.method} (${p.sourceRef})`, note: STAY_CATEGORIES.has(cat) && (unit === 'night' || unit === 'day') ? NO_NIGHTLY_DATA_NOTE : 'Replace it with your own number if you know it' })
    : unavailableInput(stayVariant ? NO_RENT_NOTE : `No default price for ${cat} per ${unit}`, 'cents');

  const v = opportunity.stay === 'lease' ? LEASE_VOLUME : defaultVolume(cat, unit);
  let unitsPerMonth;
  if (opportunity.stay === 'lease' && v) {
    unitsPerMonth = mk(v.value, unit, { confidence: 0.15, method: `Leased all year: 1 month rented a month (${v.sourceRef})`, note: 'Default assumption: time between tenants is not included' });
  } else if (v && v.kind === 'occupancy' && cap) {
    unitsPerMonth = mk(v.value * cap.value, unit, {
      confidence: 0.15,
      method: `${v.value * 100}% of the time rented x ${cap.method} (${v.sourceRef})`,
      note: 'Replace it with your own number if you know it',
    });
  } else if (v && v.kind === 'units') {
    unitsPerMonth = mk(v.value, unit, { confidence: 0.15, method: `${v.value} ${unit}s a month (${v.sourceRef})`, note: 'Replace it with your own number if you know it' });
  } else {
    unitsPerMonth = unavailableInput(`No default volume for ${cat} per ${unit}`, unit);
  }

  const capacityUnitsPerMonth = cap
    ? mk(cap.value, unit, {
      tag: /** @type {any} */ (cap.tag),
      source: 'Calendar arithmetic (docs/revenue-method.md §2)',
      confidence: cap.tag === 'measured' ? 0.9 : 0.2,
      method: cap.method,
    })
    : unavailableInput(`Unknown unit ${unit}`, unit);

  const ch = opportunity.stay === 'lease' ? null : defaultChannelFor(cat, unit);
  const platformFeeRate = ch
    ? mk(ch.fee.hostFeeRate, 'fraction', {
      tag: ch.fee.verified ? 'measured' : 'estimated',
      source: FEE_SOURCE,
      confidence: FEE_CONFIDENCE,
      method: `${ch.fee.name} host fee (${ch.fee.sourceRef}); default channel from ${ch.ruleRef}; verified:${ch.fee.verified}`,
      note: ch.fee.perBookingFeeCents
        ? `Per-booking fee of ${ch.fee.perBookingFeeCents} cents is not included`
        : (ch.fee.verified ? 'Fee from the platform table' : 'Fee is an unverified estimate'),
    })
    : unavailableInput(opportunity.stay === 'lease' ? 'No default listing site recorded for a 12-month lease' : `No default listing site recorded for ${cat} per ${unit}`, 'fraction');

  const jd = opts.jurisdictionDefaults ?? {};
  const effects = verifiedRuleEffects(opportunity);
  const taxRate = jd.taxRate
    ? cloneSourced(jd.taxRate)
    : effects.taxRate
      ? sourcedTax(effects.taxRate)
      : unavailableInput('No occupancy/sales tax default for this jurisdiction', 'fraction');
  const permitCentsPerYear = jd.permitCentsPerYear
    ? cloneSourced(jd.permitCentsPerYear)
    : effects.permitCentsPerYear
      ? sourcedPermit(effects.permitCentsPerYear)
      : unavailableInput('No permit cost default for this jurisdiction', 'cents');

  const upfrontCents = opportunity.basis === 'existing'
    ? mk(0, 'cents', { confidence: UPFRONT_EXISTING_CONFIDENCE, method: "basis 'existing': the asset is usable now", note: 'Assumes no purchase is needed; enter any real start-up cost' })
    : unavailableInput('No start-up cost data; enter your own', 'cents');

  /** @type {EstimateInputs} */
  const inputs = {
    priceCents,
    unitsPerMonth,
    capacityUnitsPerMonth,
    bookingsPerMonth: unavailableInput('No typical booking length is recorded', 'bookings'),
    platformFeeRate,
    cleaningCentsPerBooking: unavailableInput('No cleaning cost data', 'cents'),
    utilitiesCentsPerMonth: unavailableInput('No utilities cost data', 'cents'),
    insuranceCentsPerMonth: unavailableInput('No insurance cost data', 'cents'),
    taxRate,
    permitCentsPerYear,
    upfrontCents,
    seasonality: mk(Array(12).fill(1), 'multiplier', { confidence: SEASONALITY_CONFIDENCE, method: 'flat 1.0 x 12 (no seasonal data)' }),
  };
  validateInputs(inputs);
  return inputs;
}

// ---------- validation ----------

/**
 * Throws a clear Error when inputs are malformed. Unavailable inputs must have value null.
 * @param {EstimateInputs} inputs
 */
export function validateInputs(inputs) {
  if (!inputs || typeof inputs !== 'object') throw new Error('EstimateInputs: object required');
  for (const key of INPUT_KEYS) {
    const s = /** @type {Sourced<any>} */ (inputs[key]);
    if (!s || typeof s !== 'object') throw new Error(`EstimateInputs.${key}: missing Sourced value`);
    if (!TAGS.includes(s.tag)) throw new Error(`EstimateInputs.${key}: invalid tag ${String(s.tag)}`);
    if (typeof s.confidence !== 'number' || !(s.confidence >= 0 && s.confidence <= 1)) {
      throw new Error(`EstimateInputs.${key}: confidence must be a number in 0..1`);
    }
    if (s.tag === 'unavailable') {
      if (s.value !== null && s.value !== undefined) throw new Error(`EstimateInputs.${key}: unavailable input must have value null`);
      continue;
    }
    if (key === 'seasonality') {
      const a = s.value;
      if (!Array.isArray(a) || a.length !== 12) throw new Error('EstimateInputs.seasonality: must be an array of 12 monthly multipliers');
      for (const x of a) {
        if (typeof x !== 'number' || !Number.isFinite(x) || x < 0) throw new Error('EstimateInputs.seasonality: each multiplier must be a finite number >= 0');
      }
      const sum = a.reduce((t, x) => t + x, 0);
      if (Math.abs(sum - 12) > 1e-6) throw new Error(`EstimateInputs.seasonality: multipliers must average 1.0 (sum is ${sum}, expected 12)`);
      continue;
    }
    const x = s.value;
    if (typeof x !== 'number' || Number.isNaN(x)) throw new Error(`EstimateInputs.${key}: value must be a number (got ${String(x)})`);
    if (!Number.isFinite(x)) throw new Error(`EstimateInputs.${key}: value must be finite`);
    if (x < 0) throw new Error(`EstimateInputs.${key}: value must not be negative (got ${x})`);
    if (RATE_KEYS.includes(key) && x > 1) throw new Error(`EstimateInputs.${key}: rate is a fraction 0..1 (got ${x})`);
  }
}

// ---------- overrides ----------

/**
 * Owner overrides. Each overridden field becomes owner-confirmed / 'Owner' / 0.9 / retrievedAt = now.
 * `overrides` maps input keys to raw values (number, or 12 numbers for seasonality) or to {value}.
 * @param {EstimateInputs} inputs
 * @param {Partial<Record<keyof EstimateInputs, any>>} overrides
 * @param {string} now ISO time
 * @returns {EstimateInputs}
 */
export function withOverrides(inputs, overrides, now) {
  if (typeof now !== 'string' || !now) throw new Error('withOverrides: `now` (ISO time string) is required');
  if (!overrides || typeof overrides !== 'object') throw new Error('withOverrides: overrides object required');
  validateInputs(inputs);
  /** @type {any} */
  const out = {};
  for (const key of INPUT_KEYS) out[key] = cloneSourced(inputs[key]);
  for (const key of Object.keys(overrides)) {
    if (!INPUT_KEYS.includes(/** @type {any} */ (key))) throw new Error(`withOverrides: unknown input ${key}`);
    let raw = /** @type {any} */ (overrides)[key];
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) raw = raw.value;
    if (raw === null || raw === undefined) throw new Error(`withOverrides: ${key} needs a value`);
    const value = Array.isArray(raw) ? [...raw] : raw;
    out[key] = mk(value, inputs[/** @type {keyof EstimateInputs} */ (key)].unit, {
      tag: 'owner-confirmed', source: 'Owner', retrievedAt: now, confidence: OWNER_CONFIDENCE,
    });
  }
  validateInputs(out);
  return out;
}

// ---------- several identical units ----------

/**
 * An opportunity's quantity: how many identical units it is offered as (docs/revenue-method.md "Several identical units"). Absent = 1.
 * @param {any} q @param {string} [who]
 */
export function quantityOf(q, who = 'quantity') {
  if (q === undefined || q === null) return 1;
  if (typeof q !== 'number' || !Number.isInteger(q) || q < 1) throw new Error(`${who} must be an integer >= 1 (got ${String(q)})`);
  return q;
}

const MONEY_KEYS = /** @type {const} */ (['grossCentsPerMonth', 'platformFeeCentsPerMonth', 'cleaningCentsPerMonth', 'utilitiesCentsPerMonth', 'insuranceCentsPerMonth',
  'taxAndPermitCentsPerMonth', 'noiCentsPerMonth', 'grossCentsPerYear', 'noiCentsPerYear', 'upfrontCents',
  'platformFeeCentsPerYear', 'occupancyTaxCentsPerYear', 'permitCentsPerYearCharged', 'perNightFeeCentsPerYear', 'guestPaysCentsPerYear', 'noiIfTaxOnTopCentsPerYear',
  'cleaningCentsPerYear', 'utilitiesCentsPerYear', 'insuranceCentsPerYear']);
/** Counts (not money) that also scale with the number of identical units. */
const COUNT_KEYS = /** @type {const} */ (['unitsPerYear', 'uncappedUnitsPerYear']);

/**
 * The scenario for `quantity` identical units: every money figure is exactly `quantity` times the one-unit figure (integer cents x integer, so no
 * rounding enters). Occupancy, ROI and payback are ratios and stay the one-unit values. Quantity 1 returns the same numbers.
 * @param {ScenarioResult} r @param {number} quantity @returns {ScenarioResult}
 */
function scaleScenario(r, quantity) {
  const out = /** @type {any} */ ({ ...r, noiCentsByMonth: r.noiCentsByMonth.map((v) => v * quantity) });
  for (const k of MONEY_KEYS) if (typeof r[k] === 'number') out[k] = r[k] * quantity;
  for (const k of COUNT_KEYS) if (typeof r[k] === 'number') out[k] = round6(r[k] * quantity);
  return out;
}

// ---------- estimate ----------

/** @param {number} x */
const round6 = (x) => Math.round(x * 1e6) / 1e6;

/**
 * One scenario. Money is summed month by month in integer cents. Besides the monthly figures (unchanged meaning), every
 * result carries a yearly breakdown so a page can show each deduction with its source:
 *  - unitsPerYear / uncappedUnitsPerYear: units sold after / before a verified annual cap;
 *  - platformFeeCentsPerYear, permitCentsPerYearCharged, perNightFeeCentsPerYear;
 *  - occupancyTaxCentsPerYear: the occupancy tax on the gross, whoever pays it. `taxBorneBy` says who: 'host' (an owner-entered rate,
 *    or a rate whose incidence the repo's rule text does not settle: then it is subtracted, the lower case, and
 *    `noiIfTaxOnTopCentsPerYear` is the net if it is in fact added on top of the price); 'guest' (rule text says it is charged on
 *    the guest's rent: not subtracted; `guestPaysCentsPerYear` = gross + tax).
 * @param {EstimateInputs} inputs
 * @param {{price:number, volume:number}} f
 * @param {{annualCap?: number|null, perUnitFeeCents?: number, taxPaidBy?: 'guest'|'to_verify'|null}} [limits]
 * @returns {{result: ScenarioResult, clamped: boolean}}
 */
function computeScenario(inputs, f, { annualCap = null, perUnitFeeCents = 0, taxPaidBy = null } = {}) {
  const has = (/** @type {keyof EstimateInputs} */ k) => inputs[k].tag !== 'unavailable';
  const num = (/** @type {keyof EstimateInputs} */ k) => /** @type {number} */ (inputs[k].value);
  const price = num('priceCents');
  const upm = num('unitsPerMonth');
  const cap = num('capacityUnitsPerMonth');
  const season = /** @type {number[]} */ (inputs.seasonality.value);
  const feeRate = has('platformFeeRate') ? num('platformFeeRate') : null;
  const cleaning = has('cleaningCentsPerBooking') && has('bookingsPerMonth') ? num('cleaningCentsPerBooking') * num('bookingsPerMonth') : null;
  const utilities = has('utilitiesCentsPerMonth') ? roundCents(num('utilitiesCentsPerMonth')) : 0;
  const insurance = has('insuranceCentsPerMonth') ? roundCents(num('insuranceCentsPerMonth')) : 0;
  const taxRate = has('taxRate') ? num('taxRate') : null;
  // an owner-entered tax rate is the owner's own cost; only a rule-derived rate can be the guest's
  const borne = taxRate === null ? null : inputs.taxRate.tag === 'owner-confirmed' || !taxPaidBy ? 'host' : taxPaidBy === 'guest' ? 'guest' : 'to_verify';
  const permitMonthly = has('permitCentsPerYear') ? roundCents(num('permitCentsPerYear') / 12) : 0;
  const upfrontKnown = has('upfrontCents');
  const upfront = upfrontKnown ? roundCents(num('upfrontCents')) : 0;

  const rawUnits = season.map((s) => Math.min(cap, upm * f.volume * s));
  const rawTotal = rawUnits.reduce((a, b) => a + b, 0);
  const clamped = annualCap !== null && annualCap >= 0 && rawTotal > annualCap && rawTotal > 0;
  const scale = clamped ? annualCap / rawTotal : 1;

  let units = 0; let gross = 0; let fee = 0; let clean = 0; let taxPermit = 0; let noi = 0;
  let tot = 0; let permitY = 0; let perNightY = 0;
  /** @type {number[]} */
  const noiByMonth = [];
  for (let m = 0; m < 12; m++) {
    const unitsM = rawUnits[m] * scale;
    const grossM = roundCents(price * f.price * unitsM);
    const feeM = feeRate === null ? 0 : roundCents(grossM * feeRate);
    const cleanM = cleaning === null || upm === 0 ? 0 : roundCents((cleaning * unitsM) / upm);
    const perNightM = perUnitFeeCents > 0 ? roundCents(perUnitFeeCents * unitsM) : 0;
    const totM = taxRate === null ? 0 : roundCents(grossM * taxRate);
    const taxM = (borne === 'guest' ? 0 : totM) + permitMonthly + perNightM;
    const noiM = grossM - feeM - cleanM - utilities - insurance - taxM;
    units += unitsM; gross += grossM; fee += feeM; clean += cleanM; taxPermit += taxM; noi += noiM;
    tot += totM; permitY += permitMonthly; perNightY += perNightM;
    noiByMonth.push(noiM);
  }
  const perMonth = (/** @type {number} */ y) => roundCents(y / 12);
  return {
    clamped,
    result: {
      grossCentsPerMonth: perMonth(gross),
      platformFeeCentsPerMonth: perMonth(fee),
      cleaningCentsPerMonth: perMonth(clean),
      utilitiesCentsPerMonth: utilities,
      insuranceCentsPerMonth: insurance,
      taxAndPermitCentsPerMonth: perMonth(taxPermit),
      noiCentsPerMonth: perMonth(noi),
      grossCentsPerYear: gross,
      noiCentsPerYear: noi,
      noiCentsByMonth: noiByMonth,
      occupancy: cap > 0 ? Math.min(1, units / (12 * cap)) : 0,
      upfrontCents: upfront,
      roi: upfrontKnown && upfront > 0 ? noi / upfront : null,
      paybackMonths: upfrontKnown && upfront > 0 && noi > 0 ? round1(upfront / (noi / 12)) : null,
      unitsPerYear: round6(units),
      uncappedUnitsPerYear: round6(rawTotal),
      platformFeeCentsPerYear: fee,
      cleaningCentsPerYear: clean,
      utilitiesCentsPerYear: utilities * 12,
      insuranceCentsPerYear: insurance * 12,
      occupancyTaxCentsPerYear: tot,
      taxBorneBy: borne,
      permitCentsPerYearCharged: permitY,
      perNightFeeCentsPerYear: perNightY,
      guestPaysCentsPerYear: borne === 'guest' ? gross + tot : gross,
      noiIfTaxOnTopCentsPerYear: borne === 'to_verify' ? noi + tot : noi,
    },
  };
}

/**
 * Feasibility-driven confidence cap (§5): unknown status or any unverified rule caps at 0.3.
 * @param {Opportunity} o
 */
function regulatoryCapApplies(o) {
  const f = o.feasibility;
  if (!f) return true;
  return f.status === 'unknown' || (f.rules ?? []).some((r) => !r.verified);
}

/**
 * §6: "high" needs every revenue-driving input to be owner-confirmed or verified. True when an input that moves the
 * result is still a planning default: the platform fee, tax and permit rates, the capacity ceiling, and (for nightly
 * and hourly categories, where months differ) the flat seasonality.
 * @param {Opportunity} o @param {EstimateInputs} used
 */
function usesPlanningDefaults(o, used) {
  const confirmed = (/** @type {keyof EstimateInputs} */ k) => used[k].tag === 'owner-confirmed' || used[k].tag === 'measured';
  for (const k of /** @type {Array<keyof EstimateInputs>} */ (['platformFeeRate', 'taxRate', 'permitCentsPerYear', 'capacityUnitsPerMonth'])) {
    if (used[k].tag !== 'unavailable' && !confirmed(k)) return true;
  }
  return (o.unit === 'night' || o.unit === 'hour') && !confirmed('seasonality');
}

/**
 * Estimate one opportunity in all three scenarios.
 * @param {Opportunity} opportunity
 * @param {EstimateInputs} inputs
 * @returns {OpportunityEstimate}
 */
export function estimateOpportunity(opportunity, inputs) {
  if (!opportunity || typeof opportunity.id !== 'string') throw new Error('estimateOpportunity: opportunity with id is required');
  const quantity = quantityOf(opportunity.quantity, 'estimateOpportunity: opportunity.quantity');
  validateInputs(inputs);
  const effects = verifiedRuleEffects(opportunity);
  /** @type {EstimateInputs} */
  const used = /** @type {any} */ ({});
  for (const key of INPUT_KEYS) /** @type {any} */ (used)[key] = cloneSourced(inputs[key]);
  // Apply verified tax/permit defaults when the caller passed unreplaced planning defaults or unavailable entries.
  const canReplace = (/** @type {Sourced<any>} */ s) => s.tag === 'unavailable' || (s.tag === 'estimated' && s.source === DEFAULT_SOURCE);
  if (effects.taxRate && canReplace(used.taxRate)) used.taxRate = sourcedTax(effects.taxRate);
  if (effects.permitCentsPerYear && canReplace(used.permitCentsPerYear)) used.permitCentsPerYear = sourcedPermit(effects.permitCentsPerYear);
  // An owner who types the very rate or fee the verified rule already sets has confirmed the rule, not replaced it: the rule's own
  // value, source and (for the tax) who pays it stay. Otherwise the same 12% guest-paid County tax would turn into a cost to the host.
  if (effects.taxRate && used.taxRate.tag === 'owner-confirmed' && used.taxRate.value === effects.taxRate.value) used.taxRate = sourcedTax(effects.taxRate);
  if (effects.permitCentsPerYear && used.permitCentsPerYear.tag === 'owner-confirmed' && used.permitCentsPerYear.value === effects.permitCentsPerYear.value) used.permitCentsPerYear = sourcedPermit(effects.permitCentsPerYear);

  const missing = INPUT_KEYS.filter((k) => used[k].tag === 'unavailable');
  const available = !effects.prohibited && !REQUIRED_KEYS.some((k) => missing.includes(/** @type {any} */ (k)));

  const ownerData = used.priceCents.tag === 'owner-confirmed' && used.unitsPerMonth.tag === 'owner-confirmed';
  // a price from an area-wide listing cell carries its own, wider price spread (core/sourced-prices.js); the owner's own price never does
  const ps = /** @type {any} */ (used.priceCents).spread;
  const wide = !ownerData && used.priceCents.tag !== 'owner-confirmed' && ps && Number.isFinite(ps.conservative) && Number.isFinite(ps.optimistic) && ps.conservative > 0 && ps.conservative <= 1 && ps.optimistic >= 1;
  const setName = ownerData ? 'owner-history' : wide ? 'area-wide price' : 'uncalibrated';
  const set = wide ? { conservative: { ...SPREAD_SETS.uncalibrated.conservative, price: ps.conservative }, baseline: SPREAD_SETS.uncalibrated.baseline, optimistic: { ...SPREAD_SETS.uncalibrated.optimistic, price: ps.optimistic } }
    : SPREAD_SETS[setName];

  /** @type {Array<{key:string, text:string, source:string}>} */
  const assumptions = [];
  for (const key of INPUT_KEYS) {
    const s = used[key];
    if (s.tag === 'unavailable' || s.tag === 'owner-confirmed') continue;
    const text = [s.method, s.note].filter(Boolean).join('. ') || `${key} default`;
    assumptions.push({ key, text, source: s.source });
  }
  /** @type {Array<{key:string, reason:string}>} */
  const notIncluded = [];
  // An owner-entered cleaning cost cannot be used without a booking count, and no count is ever guessed: say so.
  if (used.cleaningCentsPerBooking.tag !== 'unavailable' && used.bookingsPerMonth.tag === 'unavailable') {
    const reason = 'cleaning cost entered but number of bookings unknown, so cleaning is not included';
    used.bookingsPerMonth.note = reason;
    notIncluded.push({ key: 'cleaningCentsPerBooking', reason });
    assumptions.push({ key: 'cleaningCentsPerBooking', text: `Not included: ${reason}`, source: 'none' });
  }
  for (const k of missing) {
    if (COST_KEYS.includes(k)) assumptions.push({ key: k, text: `Not included: ${used[k].note ?? 'unavailable'}`, source: 'none' });
  }
  /** @type {import('./types.js').AppliedLimit[]} */
  const appliedLimits = [];
  if (effects.prohibited) {
    const pr = effects.prohibited;
    const prohibited = { ruleId: pr.ruleId, reason: pr.summary, source: pr.source, ...(pr.sourceUrl ? { sourceUrl: pr.sourceUrl } : {}) };
    appliedLimits.push({ ruleId: pr.ruleId, kind: 'prohibition', label: `Prohibited (${pr.place}): ${pr.summary}`, source: pr.source, ...(pr.sourceUrl ? { sourceUrl: pr.sourceUrl } : {}) });
    assumptions.push({ key: 'prohibition', text: `Not estimated (prohibited): ${pr.summary}`, source: pr.source });
    return {
      opportunityId: opportunity.id, available: false, quantity, scenarios: null, perUnit: null,
      confidence: 0, confidenceLabel: 'low', inputs: used, assumptions, missing: [...missing], notIncluded,
      appliedLimits, prohibited,
    };
  }
  if (available) {
    for (const name of SCENARIO_NAMES) {
      const f = set[name];
      assumptions.push({ key: `scenario.${name}`, text: `${setName} spread set: price x${f.price}, volume x${f.volume}`, source: SPREAD_SOURCE });
    }
  }

  if (quantity > 1) {
    assumptions.push({ key: 'quantity', text: `${quantity} identical units: every figure is ${quantity} times the one-unit figure. This assumes each unit performs like the others; no vacancy correlation or market saturation between units is modelled.`, source: 'Everyspace modelling assumption' });
  }
  let confidence = 0;
  /** @type {Record<ScenarioName, ScenarioResult>|null} */
  let scenarios = null;
  /** @type {Record<ScenarioName, ScenarioResult>|null} */
  let perUnit = null;
  /** @type {ScenarioName[]} */
  const clampedScenarios = [];
  if (available) {
    scenarios = /** @type {any} */ ({});
    perUnit = /** @type {any} */ ({});
    const taxFromRule = Boolean(effects.taxRate) && used.taxRate.tag === 'measured' && used.taxRate.source === effects.taxRate.source;
    const limits = { annualCap: effects.annualCap?.value ?? null, perUnitFeeCents: effects.perNightFeeCents?.value ?? 0, taxPaidBy: taxFromRule ? effects.taxRate.paidBy : null };
    for (const name of SCENARIO_NAMES) {
      const { result: one, clamped } = computeScenario(used, set[name], limits);
      if (clamped) clampedScenarios.push(name);
      /** @type {any} */ (perUnit)[name] = { ...one, noiCentsByMonth: [...one.noiCentsByMonth] };
      /** @type {any} */ (scenarios)[name] = quantity === 1 ? one : scaleScenario(one, quantity);
    }
    if (effects.annualCap) {
      const c = effects.annualCap;
      const capLabel = c.unhostedOnly
        ? `Capped at ${c.value} nights a year (${c.place}, un-hosted stays)`
        : `Capped at ${c.value} nights a year (${c.place})`;
      appliedLimits.push({
        ruleId: c.ruleId, kind: 'annual_cap', label: capLabel, value: c.value, unit: 'night',
        enforced: clampedScenarios.length > 0, clampedScenarios: [...clampedScenarios],
        source: c.source, ...(c.sourceUrl ? { sourceUrl: c.sourceUrl } : {}),
      });
      assumptions.push({ key: 'annualCap', text: capLabel, source: c.source });
    }
    if (effects.taxRate && used.taxRate.tag !== 'owner-confirmed') {
      const t = effects.taxRate;
      const who = t.paidBy === 'guest'
        ? 'charged to the guest on top of your price, so not taken from your income'
        : 'to verify: added on top of your price or taken out of it; taken out here (the lower figure)';
      appliedLimits.push({
        ruleId: t.ruleId, kind: 'tax_rate', label: `${round1(t.value * 100)}% Transient Occupancy Tax (${t.place}): ${who}`,
        value: t.value, unit: 'fraction', paidBy: t.paidBy, source: t.source, ...(t.sourceUrl ? { sourceUrl: t.sourceUrl } : {}),
        ...(t.incidenceQuote ? { quote: t.incidenceQuote, quoteUrl: t.incidenceSourceUrl } : {}),
      });
    }
    if (effects.permitCentsPerYear && used.permitCentsPerYear.tag !== 'owner-confirmed') {
      const p = effects.permitCentsPerYear;
      // the rule text on file does not say whether one registration covers every short-stay listing at a home: charged once per listing here, to verify
      const perListingToVerify = !p.sharedGroup && (opportunity.categoryKey === 'entire_home' || opportunity.categoryKey === 'private_room') && isShortStay(opportunity);
      appliedLimits.push({
        ruleId: p.ruleId, kind: 'permit_fee', label: (p.surchargeRate
          ? `$${fmtMoney(p.value)}/year registration fee: $${fmtMoney(p.baseCents)} + ${round1(p.surchargeRate * 100)}% surcharge (${p.place})`
          : `$${fmtMoney(p.value)}/year registration fee (${p.place})`) + (perListingToVerify ? REGISTRATION_PER_LISTING_NOTE : p.sharedGroup ? REGISTRATION_ONCE_NOTE : ''),
        value: p.value, unit: 'cents', source: p.source, ...(p.sourceUrl ? { sourceUrl: p.sourceUrl } : {}),
        ...(p.sharedGroup ? { sharedGroup: p.sharedGroup } : {}), ...(perListingToVerify ? { toVerify: true } : {}),
      });
    }
    if (effects.perNightFeeCents) {
      const pn = effects.perNightFeeCents;
      const pnLabel = `$${(pn.value / 100).toFixed(2)} per night sold (${pn.place})`;
      appliedLimits.push({
        ruleId: pn.ruleId, kind: 'per_night_fee', label: pnLabel, value: pn.value, unit: 'cents',
        source: pn.source, ...(pn.sourceUrl ? { sourceUrl: pn.sourceUrl } : {}),
      });
      assumptions.push({ key: 'perNightFeeCents', text: pnLabel, source: pn.source });
    }
    const ev = typeof opportunity.evidenceConfidence === 'number' ? opportunity.evidenceConfidence : 0;
    confidence = Math.min(used.priceCents.confidence, used.unitsPerMonth.confidence, ev);
    // Unknown local rules are not "zero confidence in the owner's numbers": the regulatory cap below applies instead.
    if (opportunity.feasibility && opportunity.feasibility.status !== 'unknown' && typeof opportunity.feasibility.confidence === 'number') {
      confidence = Math.min(confidence, opportunity.feasibility.confidence);
    }
    if (missing.some((k) => COST_KEYS.includes(k))) confidence = Math.min(confidence, MISSING_COST_CAP);
    if (regulatoryCapApplies(opportunity)) confidence = Math.min(confidence, REGULATORY_CAP);
    if (usesPlanningDefaults(opportunity, used)) confidence = Math.min(confidence, DEFAULT_INPUT_CAP);
  }

  return {
    opportunityId: opportunity.id,
    available,
    quantity,
    scenarios,
    perUnit,
    confidence,
    confidenceLabel: labelFor(confidence),
    inputs: used,
    assumptions,
    missing: [...missing],
    notIncluded,
    appliedLimits,
  };
}

export const REGISTRATION_ONCE_NOTE = ' (one registration per home: counted once when listings at one home are combined)';
export const REGISTRATION_PER_LISTING_NOTE = ' (counted once per listing here: to verify whether one fee covers every short-stay listing at the home)';

// ---------- combined totals ----------

/**
 * Registration fees that are one per residence, not one per listing: when two or more selected options at one home carry the same
 * verified registration (the rule's params.registrationSharedByCategories names the categories that share it), the fee is charged once.
 * Returns the cents a year to add back to the combined net (the fee of every such option except the largest), in `scenario`.
 * @param {OpportunityEstimate[]|Record<string, OpportunityEstimate>} estimates @param {string[]} selectedIds @param {ScenarioName} scenario
 */
export function sharedRegistrationCredit(estimates, selectedIds, scenario) {
  const list = Array.isArray(estimates) ? estimates : Object.values(estimates ?? {});
  const byId = new Map(list.map((e) => [e.opportunityId, e]));
  /** @type {Map<string, number[]>} */ const groups = new Map();
  for (const id of new Set(selectedIds)) {
    const e = byId.get(id);
    const g = e?.available ? (e.appliedLimits ?? []).find((l) => l.kind === 'permit_fee' && l.sharedGroup)?.sharedGroup : null;
    const fee = e?.scenarios?.[scenario]?.permitCentsPerYearCharged ?? 0;
    if (g && fee > 0) groups.set(g, [...(groups.get(g) ?? []), fee]);
  }
  let credit = 0;
  for (const fees of groups.values()) if (fees.length > 1) credit += fees.reduce((a, b) => a + b, 0) - Math.max(...fees);
  return credit;
}


/**
 * Combined totals for a selection of estimates in one scenario.
 * @param {OpportunityEstimate[]|Record<string, OpportunityEstimate>} estimates
 * @param {string[]} selectedIds
 * @param {ScenarioName} scenario
 */
export function summarize(estimates, selectedIds, scenario) {
  if (!SCENARIO_NAMES.includes(scenario)) throw new Error(`summarize: unknown scenario ${String(scenario)}`);
  const list = Array.isArray(estimates) ? estimates : Object.values(estimates ?? {});
  /** @type {Map<string, OpportunityEstimate>} */
  const byId = new Map(list.map((e) => [e.opportunityId, e]));
  const ids = [...new Set(selectedIds)].sort();
  let grossYear = 0; let noiYear = 0; let upfront = 0; let confidence = ids.length ? 1 : 0;
  const byMonth = Array(12).fill(0);
  /** @type {string[]} */ const unavailableIds = [];
  /** @type {string[]} */ const upfrontUnknownIds = [];
  /** @type {string[]} */ const included = [];
  /** @type {Array<{id:string, quantity:number, perUnit:{grossCentsPerYear:number, noiCentsPerYear:number, upfrontCents:number}, total:{grossCentsPerYear:number, noiCentsPerYear:number, upfrontCents:number}}>} */
  const lines = [];
  for (const id of ids) {
    const e = byId.get(id);
    if (!e || !e.available || !e.scenarios) { unavailableIds.push(id); continue; }
    const r = e.scenarios[scenario];
    const u = e.perUnit?.[scenario] ?? r;
    lines.push({ id, quantity: e.quantity ?? 1, perUnit: { grossCentsPerYear: u.grossCentsPerYear, noiCentsPerYear: u.noiCentsPerYear, upfrontCents: u.upfrontCents }, total: { grossCentsPerYear: r.grossCentsPerYear, noiCentsPerYear: r.noiCentsPerYear, upfrontCents: r.upfrontCents } });
    included.push(id);
    grossYear += r.grossCentsPerYear; noiYear += r.noiCentsPerYear; upfront += r.upfrontCents;
    r.noiCentsByMonth.forEach((v, i) => { byMonth[i] += v; });
    if (e.inputs.upfrontCents.tag === 'unavailable') upfrontUnknownIds.push(id);
    confidence = Math.min(confidence, e.confidence);
  }
  if (!included.length) confidence = 0;
  // a registration that is one per residence is counted once (the permit is charged evenly by month, so the credit is too)
  const credit = sharedRegistrationCredit(estimates, included, scenario);
  if (credit) { noiYear += credit; byMonth.forEach((_, i) => { byMonth[i] += roundCents(credit / 12); }); }
  return {
    scenario,
    selected: included,
    lines,
    unavailableIds,
    upfrontUnknownIds,
    grossCentsPerYear: grossYear,
    noiCentsPerYear: noiYear,
    noiCentsPerMonth: roundCents(noiYear / 12),
    noiCentsByMonth: byMonth,
    sharedRegistrationCreditCentsPerYear: credit,
    upfrontCents: upfront,
    paybackMonths: !upfrontUnknownIds.length && upfront > 0 && noiYear > 0 ? round1(upfront / (noiYear / 12)) : null,
    confidence,
    confidenceLabel: labelFor(confidence),
  };
}
