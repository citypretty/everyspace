// @ts-check
// Strict dates: "2027-01-05" or "2027-01-05T15:00[:00](Z|+hh:mm)". Impossible days such as 02-30 are refused.
export const WHEN_PATTERN = '^\\d{4}-\\d{2}-\\d{2}(T([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d)?(Z|[+-](0\\d|1[0-4]):[0-5]\\d))?$';
export const DAY_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';

/** @param {string} s @returns {number|null} epoch ms (a bare date is midnight UTC) */
export function instant(s) {
  const day = Date.parse(`${s.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== s.slice(0, 10)) return null;
  const t = Date.parse(s.length === 10 ? `${s}T00:00:00Z` : s);
  return Number.isFinite(t) ? t : null;
}
