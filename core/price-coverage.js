// @ts-check
// Where a sourced price dataset applies. The HUD Fair Market Rent row (core/data/hud-fmr-la.js) and the Public Storage Los Angeles figures
// (core/commercial-prices.js) describe Los Angeles County: they are used only for a parcel verified to be in it, never for a place
// elsewhere and never when the place is not known (outside review #9). Public Storage's other markets follow the same rule, each for a
// parcel verified to be in a county that market's named city is in (`storageMarketOf` in core/commercial-prices.js). Pure.

/** Los Angeles County's FIPS code. */
export const LA_COUNTY_FIPS = '06037';

/** @param {any} a */
const has = (a) => Boolean(a) && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined && a.value !== '';

/**
 * The county this profile's parcel is verified to be in, as a FIPS code, or null. Its jurisdiction says so (from the county parcel record, the
 * shared identity, or, outside Los Angeles County, the FCC / Census county at the looked-up point, kept only once a parcel is found there:
 * core/property-profile.js) AND a parcel is on file (a parcel number or the identity's property key). A county the owner typed or chose, or
 * an address with no parcel, is not verified.
 * @param {any} profile @returns {string|null}
 */
export function verifiedCountyFips(profile) {
  const at = profile?.attributes ?? {};
  const j = at.jurisdiction;
  if (!has(j) || j.tag === 'owner-confirmed' || typeof j.value !== 'object' || typeof j.value.countyFips !== 'string') return null;
  return has(at.parcel_id) || has(at.property_key) ? j.value.countyFips : null;
}

/** Is this profile a parcel verified to be in Los Angeles County (county FIPS 06037)? @param {any} profile */
export const inLaCountyParcel = (profile) => verifiedCountyFips(profile) === LA_COUNTY_FIPS;

/**
 * Does the lookup say this home is in a county other than Los Angeles? Asks no parcel: a whole condominium building has no single one. A county
 * the owner typed, or none at all, is not known and so is not another county. For the ZIP rent table only (core/providers/hud-safmr.js).
 * @param {any} profile
 */
export function knownOutsideLaCounty(profile) {
  const j = profile?.attributes?.jurisdiction;
  return has(j) && j.tag !== 'owner-confirmed' && Boolean(j.value.countyFips) && j.value.countyFips !== LA_COUNTY_FIPS;
}
