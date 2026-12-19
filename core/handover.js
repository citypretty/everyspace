// @ts-check
// What the estimator hands to the Host Console besides the address, so the Host Console works out the same figures: the owner's chosen
// place of rules, the numbers the owner typed over the planning defaults, and the "What matters to you" settings. It travels in the
// link's fragment (the part after #, which browsers do not send to a server) as one small JSON text and is checked again on arrival:
// anything that is not exactly one of the known shapes is dropped. Pure: no I/O.
import { GOALS } from './optimizer.js';
import { INPUT_KEYS } from './revenue.js';
import { RULE_PLACES } from './legal-income.js';

/** An option id: a category key, optionally followed by a stay-length suffix ("entire_home--30plus", "adu--lease"). */
export const OPTION_ID = /^[a-z][a-z0-9_]{1,39}(--[a-z0-9]{2,12})?$/;
export const MAX_ASSUMPTIONS_CHARS = 4000;
export const DEFAULT_GOAL = 'max_net_income';

/**
 * What a link may carry for one option, and the strict range of each. A link is untrusted text: anyone can write one. So it carries
 * only the owner's own estimates of their price, how often it is rented (volume and its busy/quiet months) and their own running
 * costs. Those can only describe the owner's own business; none of them is a legal deduction, and the costs only lower a figure.
 * Never carried: the occupancy tax, the registration fee, the listing-site fee and the nights available. Those come from verified
 * rules or the fee table on the page that shows the figure, so a link can never zero or change them. Money is whole cents.
 */
export const CARRIED_KEYS = Object.freeze(['priceCents', 'unitsPerMonth', 'seasonality', 'bookingsPerMonth', 'cleaningCentsPerBooking', 'utilitiesCentsPerMonth', 'insuranceCentsPerMonth', 'upfrontCents']);
const MAX = Object.freeze({
  priceCents: 10_000_000, // $100,000 a night / month / hour
  unitsPerMonth: 744, // hours in a 31-day month: the largest count of any unit
  bookingsPerMonth: 744,
  cleaningCentsPerBooking: 1_000_000,
  utilitiesCentsPerMonth: 10_000_000,
  insuranceCentsPerMonth: 10_000_000,
  upfrontCents: 100_000_000_000, // $1 billion
});
const CENTS = new Set(['priceCents', 'cleaningCentsPerBooking', 'utilitiesCentsPerMonth', 'insuranceCentsPerMonth', 'upfrontCents']);
/** Plain words for each input key, for "carried over" and "not carried over". */
export const KEY_WORDS = Object.freeze({
  priceCents: 'price', unitsPerMonth: 'how often it is rented', seasonality: 'busy and quiet months', bookingsPerMonth: 'bookings a month',
  cleaningCentsPerBooking: 'cleaning cost', utilitiesCentsPerMonth: 'extra utilities', insuranceCentsPerMonth: 'extra insurance', upfrontCents: 'start-up cost',
  taxRate: 'occupancy tax', permitCentsPerYear: 'registration fee', platformFeeRate: 'listing-site fee', capacityUnitsPerMonth: 'time available',
});

/**
 * @typedef {Object} Assumptions
 * @property {string} rulePlace            '' (not chosen), 'other', or the id of a place whose rules are on file
 * @property {Record<string, Record<string, any>>} overrides  option id -> input key -> value typed by the owner (CARRIED_KEYS only, in range)
 * @property {Array<{id:string, key:string}>} ignored   fields the link held that a link may not carry (tax, fees, time available)
 * @property {Array<{id:string, key:string}>} rejected  carried fields whose value was not a valid number in range
 * @property {string} goal
 * @property {boolean} noStrangers
 * @property {boolean} onlyKnownRules
 * @property {boolean} includeInvestments
 * @property {number|null} maxUpfrontCents
 * @property {boolean} hoaNo               the owner said their HOA does not allow rentals (only this restrictive answer travels)
 */

/** @returns {Assumptions} */
export const noAssumptions = () => ({ rulePlace: '', overrides: {}, ignored: [], rejected: [], goal: DEFAULT_GOAL, noStrangers: false, onlyKnownRules: false, includeInvestments: false, maxUpfrontCents: null, hoaNo: false });

const validPlace = (/** @type {any} */ v) => v === 'other' || RULE_PLACES.some((p) => p.id === v);
const isNum = (/** @type {any} */ v) => typeof v === 'number' && Number.isFinite(v);

/** Is `v` a valid value for carried key `k`? Strict: finite, not negative, at most the key's maximum, whole cents for money. */
export function validCarried(/** @type {string} */ k, /** @type {any} */ v) {
  if (!CARRIED_KEYS.includes(k)) return false;
  if (k === 'seasonality') {
    if (!Array.isArray(v) || v.length !== 12 || !v.every((x) => isNum(x) && x >= 0 && x <= 12)) return false;
    return Math.abs(v.reduce((t, x) => t + x, 0) - 12) <= 1e-6;
  }
  if (!isNum(v) || v < 0 || v > MAX[/** @type {keyof typeof MAX} */ (k)]) return false;
  return !CENTS.has(k) || Number.isInteger(v);
}

/**
 * Sort one option's fields into carried, ignored (a field a link may not carry) and rejected (a carried field out of range).
 * @param {Record<string, any>} fields
 */
function sortFields(fields) {
  const f = /** @type {Record<string, any>} */ ({}); const ignored = []; const rejected = [];
  for (const [k, raw] of Object.entries(fields)) {
    const v = raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw ? raw.value : raw;
    if (!INPUT_KEYS.includes(/** @type {any} */ (k))) continue; // not an input at all: dropped silently, it never meant anything
    if (!CARRIED_KEYS.includes(k)) ignored.push(k);
    else if (validCarried(k, v)) f[k] = Array.isArray(v) ? [...v] : v;
    else rejected.push(k);
  }
  return { f, ignored, rejected };
}

/**
 * Only the fields of `overrides` a link may carry, in range. For a page that is handed assumptions from anywhere: a second check.
 * @param {Record<string, Record<string, any>>|null|undefined} overrides
 */
export function carriedOverrides(overrides) {
  const out = /** @type {Record<string, Record<string, any>>} */ ({});
  for (const [id, fields] of Object.entries(overrides ?? {})) {
    if (!OPTION_ID.test(id) || !fields || typeof fields !== 'object' || Array.isArray(fields)) continue;
    const { f } = sortFields(fields);
    if (Object.keys(f).length) out[id] = f;
  }
  return out;
}

/**
 * The text for the link: only what differs from the defaults, or '' when nothing does. Only what the parser accepts is written.
 * @param {Partial<Assumptions>} a
 */
export function encodeAssumptions(a) {
  const out = /** @type {Record<string, any>} */ ({});
  if (a.rulePlace && validPlace(a.rulePlace)) out.place = a.rulePlace;
  const ov = carriedOverrides(a.overrides);
  if (Object.keys(ov).length) out.ov = ov;
  if (a.goal && a.goal !== DEFAULT_GOAL && GOALS.includes(a.goal)) out.goal = a.goal;
  if (a.noStrangers) out.nostr = 1;
  if (a.onlyKnownRules) out.known = 1;
  if (a.includeInvestments) out.inv = 1;
  if (isNum(a.maxUpfrontCents) && /** @type {number} */ (a.maxUpfrontCents) >= 0 && /** @type {number} */ (a.maxUpfrontCents) <= 1e12) out.maxup = Math.round(/** @type {number} */ (a.maxUpfrontCents));
  if (a.hoaNo) out.hoa = 'no';
  return Object.keys(out).length ? JSON.stringify(out) : '';
}

/**
 * Read the text back, strictly. Never throws; unknown or malformed parts are dropped, and every dropped field of a typed number is
 * listed (ignored / rejected) so the page can say exactly what did and did not carry over.
 * @param {unknown} text @returns {Assumptions}
 */
export function parseAssumptions(text) {
  const a = noAssumptions();
  if (typeof text !== 'string' || !text || text.length > MAX_ASSUMPTIONS_CHARS) return a;
  let o; try { o = JSON.parse(text); } catch { return a; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return a;
  if (validPlace(o.place)) a.rulePlace = o.place;
  if (o.ov && typeof o.ov === 'object' && !Array.isArray(o.ov)) {
    for (const [id, fields] of Object.entries(o.ov).slice(0, 60)) {
      if (!OPTION_ID.test(id) || !fields || typeof fields !== 'object' || Array.isArray(fields)) continue;
      const { f, ignored, rejected } = sortFields(fields);
      if (Object.keys(f).length) a.overrides[id] = f;
      for (const key of ignored) a.ignored.push({ id, key });
      for (const key of rejected) a.rejected.push({ id, key });
    }
  }
  if (typeof o.goal === 'string' && GOALS.includes(o.goal)) a.goal = o.goal;
  a.noStrangers = o.nostr === 1;
  a.onlyKnownRules = o.known === 1;
  a.includeInvestments = o.inv === 1;
  if (isNum(o.maxup) && o.maxup >= 0 && o.maxup <= 1e12) a.maxUpfrontCents = Math.round(o.maxup);
  a.hoaNo = o.hoa === 'no';
  return a;
}

const optionWords = (/** @type {string} */ id) => id.replace(/--30plus$/, ' (30+ day stays)').replace(/--lease$/, ' (12-month lease)').replace(/_/g, ' ');
const listWords = (/** @type {string[]} */ xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * Plain words for what was carried over, for the Host Console to show: [] when nothing beyond the defaults came. Typed numbers are
 * named field by field ("please confirm"), and so is every field that was not carried, with the reason.
 * @param {Assumptions} a
 */
export function describeAssumptions(a) {
  const out = [];
  for (const [id, f] of Object.entries(a.overrides)) {
    out.push(`your ${listWords(Object.keys(f).map((k) => KEY_WORDS[/** @type {keyof typeof KEY_WORDS} */ (k)] ?? k))} for ${optionWords(id)} (please confirm)`);
  }
  const grouped = (/** @type {Array<{id:string, key:string}>} */ xs) => {
    const by = new Map();
    for (const { id, key } of xs) by.set(id, [...(by.get(id) ?? []), KEY_WORDS[/** @type {keyof typeof KEY_WORDS} */ (key)] ?? key]);
    return [...by].map(([id, words]) => `${listWords(words)} for ${optionWords(id)}`).join(', ');
  };
  if ((a.ignored ?? []).length) out.push(`not carried over, because taxes, fees and time available are worked out here and never taken from a link: ${grouped(a.ignored)}`);
  if ((a.rejected ?? []).length) out.push(`not carried over, because it was not a valid number: ${grouped(a.rejected)}`);
  if (a.goal !== DEFAULT_GOAL) out.push(`goal: ${a.goal.replace(/_/g, ' ')}`);
  if (a.noStrangers) out.push('no strangers in your home');
  if (a.onlyKnownRules) out.push('only uses with known rules');
  if (a.maxUpfrontCents !== null) out.push(`up-front spend limit of $${Math.round(a.maxUpfrontCents / 100).toLocaleString('en-US')}`);
  if (a.hoaNo) out.push('your HOA does not allow rentals');
  return out;
}
