// @ts-check
// Never accept an address match in a different city from the one the owner typed (a typed "100 W Example Ave, Santa Ana" once came
// back as a street named Santa Ana in South Gate). Pure: no I/O.
//
// One alias is accepted, and only one: an owner who types "Los Angeles" for an address the county records under a Los Angeles County
// community name (Venice, Van Nuys, ...) is not refused when the match is in Los Angeles County (FIPS 06037) and its house number and
// street are the ones typed; the county's own name for the place is what is shown. No other city is treated as the same as another; "Saint Louis"
// and "St Louis" are one name written two ways (cityKey).

const STATE_RE = /^(?:[A-Za-z]{2}|California)(?:\s+\d{5}(?:-\d{4})?)?$/;
const ZIP_RE = /^\d{5}(?:-\d{4})?$/;
/** A city's name written one way: letters only, upper case, a leading Saint, Fort or Mount the short way ("Saint Louis" -> "ST LOUIS"). @param {string} c */
export const cityKey = (c) => c.toUpperCase().replace(/[^A-Z]+/g, ' ').trim().replace(/^SAINT /, 'ST ').replace(/^FORT /, 'FT ').replace(/^MOUNT /, 'MT ');

/**
 * The city the owner typed: the comma-separated part after the street and before a state or ZIP ("1 Main St, Santa Ana, CA 92704" ->
 * "Santa Ana"; "1 Main St, Santa Ana" -> "Santa Ana"). null when no city was typed (only a street, or a state/ZIP only).
 * @param {string} typed
 */
export function typedCity(typed) {
  const parts = String(typed ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  let i = parts.length - 1;
  while (i >= 1 && (STATE_RE.test(parts[i]) || ZIP_RE.test(parts[i]) || /^(usa|us|united states)$/i.test(parts[i]))) i--;
  if (i < 1) return null;
  const c = parts[i].replace(/\s+\d{5}(?:-\d{4})?$/, '').trim();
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
