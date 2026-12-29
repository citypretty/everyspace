// @ts-check
// Never accept an address match in a different city from the one the owner typed (a typed "100 W Example Ave, Santa Ana" once came
// back as a street named Santa Ana in South Gate). Pure: no I/O.
//
// One alias is accepted, and only one: an owner who types "Los Angeles" for an address the county records under a Los Angeles County
// community name (Venice, Van Nuys, ...) is not refused when the match is in Los Angeles County (FIPS 06037) and its house number and
// street are the ones typed; the county's own name for the place is what is shown. No other city is treated as the same as another; "Saint Louis"
// and "St Louis" are one name written two ways (cityKey).

import { STATE_ABBR } from './providers/photon-address.js';

const STATE_RE = /^(?:[A-Za-z]{2}|California)(?:\s+\d{5}(?:-\d{4})?)?$/;
const ZIP_RE = /^\d{5}(?:-\d{4})?$/;
const CODES = new Set(Object.values(STATE_ABBR));
const NAMES = Object.keys(STATE_ABBR).sort((a, b) => b.length - a.length); // "west virginia" before "virginia"
/** "Mount Washington", "Port Washington", "Lake Arkansas": one of these words before a state's name makes a town's name, not a town and its state. */
const TOWN_WORD = /^(?:mount|mt\.?|fort|ft\.?|port|lake|new|north|south|east|west|glen)$/i;
/** A part that is a state's name and nothing else, with or without a ZIP: the name, and whether there is a ZIP; else null. @param {string} p */
const stateAlone = (p) => { const m = /^(.*?)(\s+\d{5}(?:-\d{4})?)?$/.exec(p), name = m?.[1].toLowerCase() ?? ''; return NAMES.includes(name) ? { name, zip: Boolean(m?.[2]) } : null; };
/** "Saint Louis MO" -> "Saint Louis", "Portland Oregon" -> "Portland": a state written after the city without a comma. @param {string} c */
function withoutState(c) {
  const two = /^(.*\S)\s+([A-Za-z]{2})$/.exec(c);
  if (two && CODES.has(two[2].toUpperCase())) return two[1];
  for (const n of NAMES) {
    const m = new RegExp(`^(.*\\S)\\s+${n}$`, 'i').exec(c);
    if (m) return TOWN_WORD.test(m[1]) ? c : m[1];
  }
  return c;
}
/** A city's name written one way: letters only, upper case, a leading Saint, Fort or Mount the short way ("Saint Louis" -> "ST LOUIS"). @param {string} c */
export const cityKey = (c) => c.toUpperCase().replace(/[^A-Z]+/g, ' ').trim().replace(/^SAINT /, 'ST ').replace(/^FORT /, 'FT ').replace(/^MOUNT /, 'MT ');

/**
 * The city the owner typed: the comma-separated part after the street and before a state or ZIP ("1 Main St, Santa Ana, CA 92704" ->
 * "Santa Ana"; "1 Main St, Santa Ana" -> "Santa Ana"). A state may follow the city without a comma ("Saint Louis MO",
 * "Portland Oregon 97201"). null when no city was typed (only a street, or a state/ZIP only).
 * @param {string} typed
 */
export function typedCity(typed) {
  const parts = String(typed ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  let i = parts.length - 1, state = false;
  for (; i >= 1; i--) {
    if (ZIP_RE.test(parts[i]) || /^(usa|us|united states)$/i.test(parts[i])) continue;
    if (STATE_RE.test(parts[i])) { state = true; continue; }
    // a state spelled out: after a city part, or with a ZIP ("Washington" and "New York" are cities too, so alone after the street they stay)
    const alone = state ? null : stateAlone(parts[i]);
    if (!alone || !(i >= 2 || (alone.zip && alone.name !== 'washington' && alone.name !== 'new york'))) break;
    state = true;
  }
  if (i < 1) return null;
  let c = parts[i].replace(/\s+\d{5}(?:-\d{4})?$/, '').trim();
  if (!state) c = withoutState(c);
  return /[A-Za-z]/.test(c) && !/^\d/.test(c) ? c : null;
}

/**
 * The city of a matched address in the services' "street, city, ST ZIP" shape. null when it has none.
 * @param {string} matched
 */
export function matchedCity(matched) {
  // "100 Santa Ana St, CA 90280" (no city) has a state/ZIP where the city would be: typedCity skips those, so it gives null
  return typedCity(matched);
}

/**
 * Is the match in a different city from the one typed? Returns null when it is fine (same city, no city typed), else
 * {typed, matched} with the two names (matched is null when the match names no city at all, which also cannot be confirmed).
 * @param {string} typed what the owner typed
 * @param {string} matched the address the lookup found
 * @param {{countyFips?:string|null, sameStreet?:boolean}} [ctx] the match's county, and whether house number and street agree
 * @returns {{typed:string, matched:string|null}|null}
 */
export function cityConflict(typed, matched, { countyFips = null, sameStreet = false } = {}) {
  const t = typedCity(typed);
  if (!t) return null;
  const m = matchedCity(matched);
  if (!m) return sameStreet ? null : { typed: t, matched: null }; // no city in the match: fine only when its house number and street are the typed ones
  if (cityKey(m) === cityKey(t)) return null;
  if (m && cityKey(t) === 'LOS ANGELES' && countyFips === '06037' && sameStreet) return null; // the one alias: see the header
  return { typed: t, matched: m };
}

/** The plain sentence shown instead of the wrong property. @param {{typed:string, matched:string|null}} c @param {string} matched */
export function outsideAreaText(c, matched) {
  return `Outside the area on file: the lookup found ${matched}${c.matched ? `, in ${c.matched}` : ''}, not an address in ${c.typed}. Nothing is shown for a different place. Check the address, pick it from the suggestions, or add your property's details yourself.`;
}
