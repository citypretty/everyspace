// @ts-check
// What ADUs were declared to cost on City of Los Angeles building permits, as one sentence for an ADU suggestion. The table is
// core/data/adu-declared-costs.json (scripts/build-adu-declared-costs.py): totals by ZIP code and kind, never a permit. The sentence stands beside
// the suggestion's cost; nothing is worked out from it.

/** Which kind of permit is like which suggestion. "conversion" and "addition" are in the table but no suggestion is like them. */
export const DECLARED_KIND = Object.freeze({
  adu: { kind: 'detached', name: 'New detached ADUs' },
  garage_home: { kind: 'garage', name: 'Garages turned into ADUs' },
  jadu: { kind: 'junior', name: 'Junior ADUs made from part of a house' },
});
const usd = (/** @type {number} */ n) => `$${(Math.round(n / 1000) * 1000).toLocaleString('en-US')}`;

/**
 * Only for an address in the City of Los Angeles; the caller checks that.
 * @param {any} table the JSON, or null while it is not there @param {string} id the suggestion @param {string|null|undefined} zip
 * @returns {string|null}
 */
export function declaredCost(table, id, zip) {
  const like = /** @type {any} */ (DECLARED_KIND)[id];
  if (!like || !table?.city) return null;
  const at = /^\d{5}$/.test(String(zip ?? '')) ? String(zip) : null, own = at ? table.zips?.[at]?.[like.kind] : null, row = own ?? table.city[like.kind];
  if (!row) return null;
  const v = Object.fromEntries(table.columns.map((/** @type {string} */ c, /** @type {number} */ i) => [c, row[i]]));
  if (![v.permits, v.p25, v.median, v.p75, v.firstYear, v.lastYear].every((n) => Number.isFinite(n) && n > 0)) return null;
  const where = own ? `in ${at}` : 'across the whole City of Los Angeles', years = v.firstYear === v.lastYear ? `in ${v.firstYear}` : `from ${v.firstYear} to ${v.lastYear}`;
  const size = like.kind === 'detached' && v.medianSqft > 0 ? `; median size ${v.medianSqft.toLocaleString('en-US')} sq ft` : ''; // the other kinds' permits often give the size of the whole house, or none
  return `${like.name} permitted ${where} ${years} declared a median ${usd(v.median)} (middle half ${usd(v.p25)} to ${usd(v.p75)}; ${v.permits.toLocaleString('en-US')} permits${size}).${own || !at ? '' : ` ${at} has too few for a figure of its own.`} Declared on the permit, which is usually below the final cost. Source: ${table.source}.`;
}
