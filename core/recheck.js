// @ts-check
// "Check this address again" on a saved place: whether the record that was found is this place's, and what saving the answer would change.
// The lookup is the one a new scan makes (estimate/quick-scan.js), and which part of the lot is the host's stays core/lot-scope.js's
// decision; nothing here works either out again. Pure: no I/O.

import { distanceM } from './geometry.js';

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

/** @param {any} x */
const hasRange = (x) => Number.isFinite(x?.lowCents) && Number.isFinite(x?.highCents);

/**
 * What to keep once the answer is in, and what that takes away. One home on the record, or the whole lot: only the marker is added and
 * everything saved stays as it is (`ideas` is null: not touched). One home of several, a unit the host picked, or another property after a
 * change of address: what this scan knows of that part replaces it. An idea without a figure now stays by name.
 * @param {{about:any, ideas:any[]}} saved
 * @param {{about:any, ideas:any[], source:string|null}} found `about` and `ideas` as a new scan would save them; `source`: core/lot-scope.js Part
 * @param {boolean} moved
 * @returns {{about:any, ideas:any[]|null, markerOnly:boolean, lost:Array<{label:string, was:number|[number,number], now:number|[number,number]|null}>}}
 */
export function recheckPlan(saved, found, moved) {
  const { scope, homes = null } = found.about ?? {}, ideas = Array.isArray(saved.ideas) ? saved.ideas.filter(Boolean) : [];
  if (!scope) return { about: saved.about, ideas: null, markerOnly: true, lost: [] }; // the scan did not say which part: nothing to add
  if (!moved && (scope === 'whole' || (scope === 'unit' && !(homes >= 2) && found.source !== 'host'))) {
    const { addressChanged, ...kept } = saved.about ?? { type: null, bedrooms: null, lat: null, lng: null };
    return { about: { ...kept, scope, homes }, ideas: null, markerOnly: true, lost: [] };
  }
  /** @type {Array<{label:string, was:any, now:any}>} */
  const lost = [], beds = saved.about?.bedrooms, now = found.about?.bedrooms ?? null;
  if (Number.isFinite(beds) && beds !== now) lost.push({ label: 'Bedrooms', was: beds, now });
  const next = new Map(found.ideas.map((x) => [x.key, x]));
  for (const x of ideas) {
    const n = next.get(x.key);
    if (hasRange(x) && !(hasRange(n) && n.lowCents === x.lowCents && n.highCents === x.highCents)) lost.push({ label: x.label ?? x.key, was: [x.lowCents, x.highCents], now: hasRange(n) ? [n.lowCents, n.highCents] : null });
  }
  return { about: found.about, ideas: [...found.ideas, ...ideas.filter((x) => !next.has(x.key)).map((x) => ({ key: x.key, label: x.label }))], markerOnly: false, lost };
}
