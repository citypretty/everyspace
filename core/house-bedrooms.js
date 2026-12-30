// @ts-check
// How many bedrooms a house is priced for: one answer for "Your spaces" (core/spaces.js) and for the area rent beside its 12-month lease
// (core/lease-prices.js), so the two never name different counts for one house. Pure.

export const ASSUMED_BEDROOMS = 3; // a house, only when no record gives a count; the page asks for the real one with a stepper

/**
 * The owner's count set under "Your spaces", else the count on file, else the assumed one. A count of 0 on file is no count.
 * @param {any} at the profile's attributes @param {number|null} [said] the owner's count @param {number} [less] bedrooms of the total on file that are the second home's
 * @returns {{beds:number, onFile:number|null, assumed:boolean}} onFile: the count on file, whatever the owner said
 */
export function houseBedrooms(at, said = null, less = 0) {
  const a = at?.bedrooms, n = a && a.tag !== 'unavailable' && typeof a.value === 'number' && Number.isFinite(a.value) ? a.value : 0;
  const onFile = n > 0 && n > less ? n - less : null;
  return { beds: said ?? onFile ?? ASSUMED_BEDROOMS, onFile, assumed: said === null && onFile === null };
}

/**
 * The assessor's record of each building on a lot with more than one home, or [] when there is none or it does not add up to the homes on file
 * (another source or the owner gave that count). @param {any} at the profile's attributes
 * @returns {Array<{building:number, units:number|null, beds:number|null, sqft:number|null, year:number|null}>}
 */
export function buildingRecords(at) {
  const a = at?.building_records, u = at?.units, rows = a && a.tag !== 'unavailable' && Array.isArray(a.value) ? a.value : [];
  if (!u || u.tag === 'unavailable' || !rows.every((/** @type {any} */ r) => r.units === null || Number.isInteger(r.units))) return [];
  return rows.reduce((/** @type {number} */ t, /** @type {any} */ r) => t + (r.units ?? 0), 0) === u.value ? rows : [];
}
/** What is said of a building whose homes cannot be priced one by one. */
export const BEDS_NOT_PER_HOME = 'bedrooms per home not on record for this building';
/**
 * Every home on the lot from those records. A building with one home and a bedroom count gives that home's own count; in any other the count of a
 * home is not on record (`beds` null) and is never split or guessed. [] when the records do not add up to the bedrooms on file.
 * @param {any} at the profile's attributes @returns {Array<{building:number, beds:number|null, record:any}>}
 */
export function recordedHomes(at) {
  const rows = buildingRecords(at), b = at?.bedrooms;
  if (!rows.length || !b || b.tag === 'unavailable' || rows.reduce((t, r) => t + (r.beds ?? 0), 0) !== b.value) return [];
  return rows.flatMap((r) => Array.from({ length: r.units ?? 0 }, () => ({ building: r.building, beds: r.units === 1 && r.beds ? r.beds : null, record: r })));
}
