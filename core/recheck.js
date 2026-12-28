// @ts-check
// "Check this address again" on a saved place: whether the record that was found is this place's, and what saving the answer would change.
// The lookup is the one a new scan makes (estimate/quick-scan.js), and which part of the lot is the host's stays core/lot-scope.js's
// decision; nothing here works either out again. Pure: no I/O.

import { distanceM } from './geometry.js';
import { sameWords } from './loose-address.js';
import { stripUnit, unitsMatch } from './parcel.js';

/** How far the record found may be from where the place was saved. Further away it is another property's. */
export const NEAR_M = 30;

/** @param {any} p @returns {{lat:number, lng:number}|null} */
const point = (p) => (Number.isFinite(p?.lat) && Number.isFinite(p?.lng) ? { lat: p.lat, lng: p.lng } : null);

/**
 * Is the record that was found this place's? Only when the address is matched to exactly one parcel and that parcel is where the place was
 * saved. Two places have no position of their own to compare with, and the match alone answers: one whose address the host has changed
 * since (`addressChanged`: the saved position is the old address's), and one saved while its part was unsaid (kept without a position).
 * @param {any} saved what is kept with the place @param {{identity?:any, profile?:any}|null} scan
 * @returns {{ok:boolean, moved:boolean, reason:string|null}} `moved`: the address was changed to another property, so what was saved is not this one's
 */
export function recordIsPlace(saved, scan) {
  const no = (/** @type {string|null} */ reason) => ({ ok: false, moved: false, reason });
  if (scan?.identity?.status !== 'matched') return no(scan?.identity?.reason ?? null);
  const was = point(saved), is = point(scan?.profile?.attributes?.location?.value);
  const near = was !== null && is !== null && distanceM(was, is) <= NEAR_M;
  if (saved?.addressChanged === true) return { ok: true, moved: !near, reason: null };
  if (!was) return saved?.scope === 'whole_unsaid' ? { ok: true, moved: false, reason: null } : no('This place was saved without a map position, so the record found cannot be compared with it.');
  if (!is) return no('The record found has no map position to compare with this place.');
  return near ? { ok: true, moved: false, reason: null } : no('The record found is not where this place was saved.');
}

/**
 * The same address written another way: a ZIP or ZIP+4 added or left out, "Way" for "Wy", "North" for "N", "#4" for "Unit 4". Two different
 * ZIPs, or a unit only one of them has, are two addresses. @param {string} a @param {string} b
 */
export function sameAddress(a, b) {
  const x = stripUnit(a), y = stripUnit(b);
  return (x.unit === null && y.unit === null || unitsMatch(x.unit, y.unit)) && (sameWords(x.address, y.address) || sameWords(y.address, x.address));
}

/**
 * What is kept with a place once its address was edited. Only a place that carries a marker (`scope`) is touched: for another address the marker
 * is taken off and kept, with the address it was for, in `was`; back at that address everything is as it was before the edit.
 * @param {any} about @param {string} before @param {string} after whole addresses @returns {any}
 */
export function aboutAfterEdit(about, before, after) {
  if (about?.addressChanged === true) return about.was && sameAddress(about.was.address, after) ? about.was.about : about;
  if (!about?.scope || !before || sameAddress(before, after)) return about ?? null;
  const { scope, homes, ...kept } = about;
  return { ...kept, addressChanged: true, was: { address: before, about } };
}

/** @param {any} x */
const hasRange = (x) => Number.isFinite(x?.lowCents) && Number.isFinite(x?.highCents);
const KIND = /** @type {Record<string,string>} */ ({ house: 'House', condo: 'Condo' }), PART = /** @type {Record<string,string>} */ ({ unit: 'One home', whole: 'The whole lot' });
/** @param {any} x */
const rules = (x) => (x.rulesApplied === true ? 'applied' : x.rulesCoverage === 'no_rule_on_file' ? 'none on file' : 'not applied');

/**
 * What to keep once the answer is in, and every saved value that is removed or replaced by it (`lost`), for the host to confirm. One home on the
 * record, or the whole lot: only the marker is added and everything saved stays as it is (`ideas` is null: not touched). One home of several, a
 * unit the host picked, or another property after a change of address (by its position, or by its kind or bedrooms): what this scan knows of that
 * part replaces it. An idea without a figure now stays by name.
 * @param {{about:any, ideas:any[]}} saved
 * @param {{about:any, ideas:any[], source:string|null}} found `about` and `ideas` as a new scan would save them; `source`: core/lot-scope.js Part
 * @param {boolean} moved
 * @returns {{about:any, ideas:any[]|null, markerOnly:boolean, lost:Array<{label:string, was:string|number|[number,number], now:string|number|[number,number]|null}>}}
 */
export function recheckPlan(saved, found, moved) {
  const { scope, homes = null } = found.about ?? {}, ideas = Array.isArray(saved.ideas) ? saved.ideas.filter(Boolean) : [], old = saved.about ?? {};
  if (!scope) return { about: saved.about, ideas: null, markerOnly: true, lost: [] }; // the scan did not say which part: nothing to add
  /** @type {Array<{label:string, was:any, now:any}>} */
  const lost = [];
  const differs = (/** @type {string} */ label, /** @type {any} */ was, /** @type {any} */ now) => { if ((was ?? null) !== null && was !== (now ?? null)) lost.push({ label, was, now: now ?? null }); };
  // the marker the place had, also when a change of address took it off; an unsaid one said nothing of the host's
  const had = old.was?.about ?? old, marked = had.scope === 'unit' || had.scope === 'whole';
  const marker = (/** @type {any} */ count) => { if (marked) { differs('Your part', PART[had.scope], PART[scope]); differs('Homes on the lot', had.homes, count); } };
  const other = moved || (old.addressChanged === true && ['type', 'bedrooms'].some((k) => (old[k] ?? null) !== null && (found.about[k] ?? null) !== null && old[k] !== found.about[k]));
  if (!other && (scope === 'whole' || (scope === 'unit' && !(homes >= 2) && found.source !== 'host'))) {
    const { addressChanged, was, ...kept } = saved.about ?? { type: null, bedrooms: null, lat: null, lng: null };
    const count = homes ?? (marked ? had.homes : null) ?? null; // a count this record does not give takes nothing away
    marker(count);
    return { about: { ...kept, scope, homes: count }, ideas: null, markerOnly: true, lost };
  }
  differs('Kind of home', KIND[old.type], KIND[found.about.type]);
  differs('Bedrooms', old.bedrooms, found.about.bedrooms);
  const next = new Map(found.ideas.map((x) => [x.key, x]));
  for (const x of ideas) {
    const n = next.get(x.key), label = x.label ?? x.key;
    if (!hasRange(x)) continue;
    if (!hasRange(n) || n.lowCents !== x.lowCents || n.highCents !== x.highCents) lost.push({ label, was: [x.lowCents, x.highCents], now: hasRange(n) ? [n.lowCents, n.highCents] : null });
    if (hasRange(n)) differs(`${label}, local rules`, rules(x), rules(n));
  }
  marker(homes);
  const from = point(old), to = point(found.about);
  if (other && from && (from.lat !== to?.lat || from.lng !== to?.lng)) lost.push({ label: 'Map position', was: 'the previous address', now: to ? 'this address' : null });
  return { about: found.about, ideas: [...found.ideas, ...ideas.filter((x) => !next.has(x.key)).map((x) => ({ key: x.key, label: x.label }))], markerOnly: false, lost };
}
