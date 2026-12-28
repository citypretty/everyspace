// @ts-check
// The ten ways a property can earn, every one listed for every property. Figures are copied from the ranking rows
// (core/legal-income.js): a type with no estimated row carries no number at all. The "depends on" texts are conditions, not data.

/** @typedef {import('./types.js').Opportunity} Opportunity */

export const NO_LOCAL_DATA = 'No local price data yet';

/** @type {ReadonlyArray<{id:string, label:string, match:(o:Opportunity)=>boolean, dependsOn:string}>} */
export const ASSET_TYPES = Object.freeze([
  { id: 'entire_home', label: 'Entire home', match: (o) => o.categoryKey === 'entire_home',
    dependsOn: 'the home being yours to rent as a whole (not a lot split into tenanted units), local rental rules, and your HOA or lease' },
  { id: 'bedrooms', label: 'Individual bedrooms', match: (o) => o.categoryKey === 'private_room',
    dependsOn: 'a spare bedroom (tell us the bedroom count), local rules on renting rooms, and your HOA or lease' },
  { id: 'adu', label: 'ADU / guesthouse', match: (o) => o.categoryKey === 'adu',
    dependsOn: 'a permitted ADU or guesthouse already on the property, and local rules on renting it' },
  { id: 'medium_term', label: 'Medium-term furnished rental (30+ days)', match: (o) => o.stay === 'mid',
    dependsOn: 'a home, room or ADU you can furnish, and local rules for stays over 30 days' },
  { id: 'vacation', label: 'Vacation rental (30 days or less)', match: (o) => o.stay === 'short',
    dependsOn: 'a home, room or ADU, local short-term rental rules (some allow only your primary residence), and your HOA or lease' },
  { id: 'parking', label: 'Parking space', match: (o) => o.categoryKey === 'parking_spot',
    dependsOn: 'a space you control that is not needed by you or a tenant, and local rules on renting it' },
  { id: 'storage', label: 'Garage or storage space', match: (o) => ['garage_storage', 'basement_storage', 'attic_storage'].includes(o.categoryKey),
    dependsOn: 'a dry, secure garage, basement or attic you can spare, and local rules on storage for others' },
  { id: 'backyard', label: 'Backyard', match: (o) => o.categoryKey === 'backyard',
    dependsOn: 'a usable yard you control, local rules on events and hourly rental, neighbours and insurance' },
  { id: 'pool', label: 'Swimming pool', match: (o) => o.categoryKey === 'pool',
    dependsOn: 'a pool on the property, its fencing and safety, insurance and local rules on hourly rental' },
  { id: 'events', label: 'Event or production space', match: (o) => o.categoryKey === 'film_location' || o.categoryKey === 'meeting_room',
    dependsOn: 'your willingness to host film crews or events, any permit the city requires, insurance and your HOA or lease' },
]);

/**
 * One entry per type, from one case of legalIncomeView (its options and its ranking, best first).
 * @param {Opportunity[]} opps @param {any[]} ranking
 */
export function assetTypeReport(opps, ranking) {
  return ASSET_TYPES.map((t) => {
    const ids = opps.filter(t.match).map((o) => o.id);
    const rows = ranking.filter((r) => ids.includes(r.id));
    const best = rows.find((r) => r.status === 'estimated') ?? null;
    const status = best ? 'estimated' : rows.some((r) => r.status === 'needs_input') ? 'needs_input' : rows.length ? 'not_permitted' : 'not_identified';
    const shown = best ?? rows[0] ?? null;
    return {
      id: t.id, label: t.label, status, optionIds: ids, optionId: best?.id ?? null, optionLabel: best?.label ?? null,
      eligibility: shown ? shown.rulesText : `Depends on ${t.dependsOn}.`,
      dependsOn: t.dependsOn,
      grossCentsPerYear: best?.grossCentsPerYear ?? null, netCentsPerYear: best?.netCentsPerYear ?? null,
      netLowCentsPerYear: best?.netLowCentsPerYear ?? null, netHighCentsPerYear: best?.netHighCentsPerYear ?? null,
      occupancy: best?.occupancy ?? null, expenses: best?.expenses ?? null, priceSource: best?.priceSource ?? null,
      confidenceLabel: best?.confidenceLabel ?? null,
    };
  });
}
