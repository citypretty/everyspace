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
 * @typedef {Object} Assumptions
 * @property {string} rulePlace            '' (not chosen), 'other', or the id of a place whose rules are on file
 * @property {Record<string, Record<string, any>>} overrides  option id -> input key -> value typed by the owner
 * @property {string} goal
 * @property {boolean} noStrangers
 * @property {boolean} onlyKnownRules
 * @property {boolean} includeInvestments
 * @property {number|null} maxUpfrontCents
 */

/** @returns {Assumptions} */
export const noAssumptions = () => ({ rulePlace: '', overrides: {}, goal: DEFAULT_GOAL, noStrangers: false, onlyKnownRules: false, includeInvestments: false, maxUpfrontCents: null });

const validPlace = (/** @type {any} */ v) => v === 'other' || RULE_PLACES.some((p) => p.id === v);
const isNum = (/** @type {any} */ v) => typeof v === 'number' && Number.isFinite(v);
const validValue = (/** @type {any} */ v) => isNum(v) || (Array.isArray(v) && v.length <= 12 && v.every(isNum));

/**
 * The text for the link: only what differs from the defaults, or '' when nothing does.
 * @param {Partial<Assumptions>} a
 */
export function encodeAssumptions(a) {
  const out = /** @type {Record<string, any>} */ ({});
  if (a.rulePlace && validPlace(a.rulePlace)) out.place = a.rulePlace;
  const ov = /** @type {Record<string, any>} */ ({});
  for (const [id, fields] of Object.entries(a.overrides ?? {})) {
    if (!OPTION_ID.test(id) || !fields || typeof fields !== 'object') continue;
    const f = /** @type {Record<string, any>} */ ({});
    for (const [k, raw] of Object.entries(fields)) {
      const v = raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw ? raw.value : raw;
      if (INPUT_KEYS.includes(/** @type {any} */ (k)) && validValue(v)) f[k] = v;
    }
    if (Object.keys(f).length) ov[id] = f;
  }
  if (Object.keys(ov).length) out.ov = ov;
  if (a.goal && a.goal !== DEFAULT_GOAL && GOALS.includes(a.goal)) out.goal = a.goal;
  if (a.noStrangers) out.nostr = 1;
  if (a.onlyKnownRules) out.known = 1;
  if (a.includeInvestments) out.inv = 1;
  if (isNum(a.maxUpfrontCents) && /** @type {number} */ (a.maxUpfrontCents) >= 0) out.maxup = Math.round(/** @type {number} */ (a.maxUpfrontCents));
  return Object.keys(out).length ? JSON.stringify(out) : '';
}

/**
 * Read the text back, strictly. Never throws; unknown or malformed parts are dropped.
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
      const f = /** @type {Record<string, any>} */ ({});
      for (const [k, v] of Object.entries(fields)) if (INPUT_KEYS.includes(/** @type {any} */ (k)) && validValue(v)) f[k] = v;
      if (Object.keys(f).length) a.overrides[id] = f;
    }
  }
  if (typeof o.goal === 'string' && GOALS.includes(o.goal)) a.goal = o.goal;
  a.noStrangers = o.nostr === 1;
  a.onlyKnownRules = o.known === 1;
  a.includeInvestments = o.inv === 1;
  if (isNum(o.maxup) && o.maxup >= 0 && o.maxup <= 1e12) a.maxUpfrontCents = Math.round(o.maxup);
  return a;
}

/** Plain words for what was carried over, for the Host Console to show: [] when nothing beyond the defaults came. @param {Assumptions} a */
export function describeAssumptions(a) {
  const out = [];
  const typed = Object.keys(a.overrides).length;
  if (typed) out.push(`${typed} ${typed === 1 ? 'option has' : 'options have'} numbers you typed in the estimate`);
  if (a.goal !== DEFAULT_GOAL) out.push(`goal: ${a.goal.replace(/_/g, ' ')}`);
  if (a.noStrangers) out.push('no strangers in your home');
  if (a.onlyKnownRules) out.push('only uses with known rules');
  if (a.maxUpfrontCents !== null) out.push(`up-front spend limit of $${Math.round(a.maxUpfrontCents / 100).toLocaleString('en-US')}`);
  return out;
}
