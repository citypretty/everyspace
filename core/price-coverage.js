// @ts-check
// Where a sourced price dataset applies. The HUD Fair Market Rent row (core/data/hud-fmr-la.js) and the Public Storage Los Angeles figures
// (core/commercial-prices.js) describe Los Angeles County: they are used only for a parcel verified to be in it, never for a place
// elsewhere and never when the place is not known (outside review #9). Pure.

/** Los Angeles County's FIPS code, the coverage of every price dataset used today. */
export const LA_COUNTY_FIPS = '06037';

/** @param {any} a */
const has = (a) => Boolean(a) && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined && a.value !== '';

/**
 * Is this profile a parcel verified to be in Los Angeles County? Its jurisdiction says county FIPS 06037 (from the county parcel record or
 * the shared identity) AND a county parcel is on file (a parcel number or the identity's property key). An address typed by hand, a place
 * the owner only chose, or a place elsewhere is not.
 * @param {any} profile
 */
export function inLaCountyParcel(profile) {
  const at = profile?.attributes ?? {};
  const j = at.jurisdiction;
  if (!has(j) || j.tag === 'owner-confirmed' || typeof j.value !== 'object' || j.value.countyFips !== LA_COUNTY_FIPS) return false;
  return has(at.parcel_id) || has(at.property_key);
}
