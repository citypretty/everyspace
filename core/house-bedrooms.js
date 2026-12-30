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
