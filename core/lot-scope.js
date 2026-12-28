// @ts-check
// Which part of a parcel is the host's: the whole property, or one unit. `whichPart` is the ONE place that decides it. The estimator page
// (estimate/app.js), the Host Console's quick scan (estimate/quick-scan.js), the hand-off summary (core/handoff-summary.js) and the identity
// profile (core/identity-profile.js) read their scope from it and never work it out again. Pure: no I/O.

import { cleanUnit, stripUnit, unitsMatch } from './parcel.js';

/**
 * @typedef {{scope:'whole_unsaid'|'unit'|'whole_said'|'unit_not_found', unit:string|null, source:'host'|'typed'|'record'|'one_home'|'homes_unknown'|'none'}} Part
 * `whole_unsaid`: 2+ homes and nothing says which part is the host's, so every figure is the whole lot's, labelled, and none is the host's.
 * `unit_not_found`: the record is one unit's own and the unit given is another one (`unit` is the one given). The record is not opened: none
 * of its figures is the host's.
 * `source`: who said it. 'host' = an explicit answer; 'typed' = the typed address; 'record' = the parcel is itself one unit; 'one_home' and
 * 'homes_unknown' = there is no such question here; 'none' = still open.
 * @typedef {null|{scope:'whole'}|{scope:'unit', unit?:string|null}} Answer what the host answered, when they did
 */

/** "Unit 1 and 2", "Apt 1 & Apt 2", "#1, 2": more than one unit typed, so no single one is the owner's answer. @param {string} text an address */
export const namesSeveralUnits = (text) => /(?:\b(?:units?|apts?|apartments?|suites?|ste|no|rooms?|rm|spc|space|penthouses?|ph)\b\.?\s*#?|#)\s*[a-z0-9-]*\s*(?:\band\b|\bor\b|&|\+|\/|,(?=\s*(?:unit|apt|#|\d{1,4}[a-z]?\s*(?:,|$))))\s*\S/i.test(String(text ?? ''));

/** One unit's text ("Unit 2", "#2", "2"), or null when it is empty or names several ("1, 2", "Unit 1 and 2"). @param {unknown} text */
export function oneUnit(text) {
  const t = String(text ?? '').trim();
  return !t || namesSeveralUnits(t) || /[,&+/;]|\s(?:and|or)\s/i.test(t) ? null : cleanUnit(t);
}

/** The one unit named in a typed address, or null when there is none or several. @param {unknown} address */
export const typedUnitOf = (address) => (namesSeveralUnits(String(address ?? '')) ? null : stripUnit(String(address ?? '')).unit ?? null);

/**
 * The one decision. An explicit answer wins. Without one, on a parcel with 2+ homes, only a typed unit that the record itself lists says
 * which part is the host's: the record's own unit label alone never does (it is the parcel's, and the parcel holds every home), nor does a
 * typed unit the record does not list. "One unit" without naming it takes the single unit typed, never the record's label.
 * A record that is one unit's own answers for that unit only: another unit typed or answered is `unit_not_found`, as core/property-identity.js says.
 * @param {{homes:unknown, recordUnit?:string|null, recordIsUnit?:boolean, listedUnits?:string[], typedUnit?:string|null, answer?:Answer}} p
 * @returns {Part}
 */
export function whichPart({ homes, recordUnit = null, recordIsUnit = false, listedUnits = [], typedUnit = null, answer = null }) {
  const several = Number(homes) >= 2, typed = oneUnit(typedUnit), own = cleanUnit(recordUnit);
  if (answer?.scope === 'whole') return { scope: 'whole_said', unit: null, source: 'host' };
  const other = (/** @type {string|null} */ u) => !several && own !== null && u !== null && ![own, ...listedUnits.map(cleanUnit)].some((x) => unitsMatch(x, u));
  if (answer?.scope === 'unit') {
    const given = oneUnit(answer.unit) ?? typed;
    return { scope: other(given) ? 'unit_not_found' : 'unit', unit: given ?? (several ? null : own), source: 'host' };
  }
  if (several) {
    const hit = typed ? [own, ...listedUnits.map(cleanUnit)].find((u) => unitsMatch(u, typed)) ?? null : null;
    return hit ? { scope: 'unit', unit: hit, source: 'typed' } : { scope: 'whole_unsaid', unit: null, source: 'none' };
  }
  if (other(typed)) return { scope: 'unit_not_found', unit: typed, source: 'typed' };
  if (own || recordIsUnit) return { scope: 'unit', unit: own ?? typed, source: 'record' };
  if (typed) return { scope: 'unit', unit: typed, source: 'typed' };
  return { scope: 'whole_said', unit: null, source: Number(homes) === 1 ? 'one_home' : 'homes_unknown' };
}

/** What is said when the only record at an address is another unit's. @param {string} unit the unit given @param {string|null} onRecord the record's own */
export const unitNotFoundText = (unit, onRecord) => `Unit ${unit} was not found at this address.${onRecord ? ` The only record here is Unit ${onRecord}, so nothing from it is shown as yours.` : ''}`;

/** @param {any} a */
const val = (a) => (a && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined ? a.value : null);

/**
 * What a profile and the typed address say, as the inputs of `whichPart`. The profile keeps both units under `unit_label`: tagged
 * owner-confirmed it is only the typed text (core/property-profile.js), otherwise it is the county record's own.
 * @param {any} profile @param {string} [address] what the host typed
 * @returns {{homes:number|null, recordUnit:string|null, recordIsUnit:boolean, listedUnits:string[], typedUnit:string|null, several:boolean}} `several`: more than one unit was typed
 */
export function partInputs(profile, address = '') {
  const at = profile?.attributes ?? {}, a = at.unit_label, label = val(a) === null ? null : cleanUnit(val(a));
  const typedOnly = a?.tag === 'owner-confirmed', homes = Number(val(at.units)), several = namesSeveralUnits(address);
  return { homes: homes >= 1 ? homes : null, recordUnit: typedOnly ? null : label, recordIsUnit: val(at.property_type) === 'condo' && at.property_type.tag !== 'owner-confirmed',
    listedUnits: label && !typedOnly ? [label] : [], typedUnit: several ? null : (typedOnly ? label : null) ?? typedUnitOf(address), several };
}

/** `whichPart` for a profile. @param {any} profile @param {{address?:string, answer?:Answer}} [o] @returns {Part} */
export const partOf = (profile, { address = '', answer = null } = {}) => whichPart({ ...partInputs(profile, address), answer });

/** The host's answer in the words of the pages' "what do you own" choice (house, condo, building, land). @param {string|null|undefined} own @param {string|null} [unit] @returns {Answer} */
export const answerFrom = (own, unit = null) => (own === 'condo' ? { scope: 'unit', unit } : own ? { scope: 'whole' } : unit ? { scope: 'unit', unit } : null);

/**
 * The view (house, condo, building, land) that goes with a part: one unit is always the condo view, and nothing else is.
 * @param {Part} part @param {{said?:string|null, record?:string|null}} views `said`: the view of what the host said they own; `record`: the view of the record's kind
 * @returns {string|null}
 */
export function viewOfPart(part, { said = null, record = null }) {
  if (part.scope === 'unit' || part.scope === 'unit_not_found') return 'condo';
  const v = part.scope === 'whole_said' ? said ?? record : record;
  return v === 'condo' || (v === null && part.scope === 'whole_unsaid') ? 'building' : v;
}

/**
 * The parcel's address as it may be shown for a part: on a parcel with 2+ homes the record's own unit is dropped unless it is the host's.
 * @param {Part} part @param {unknown} homes @param {string} address
 */
export function addressForPart(part, homes, address) {
  if (!(Number(homes) >= 2)) return address;
  const s = stripUnit(String(address ?? ''));
  return !s.unit || unitsMatch(s.unit, part.unit) ? address : s.address;
}
