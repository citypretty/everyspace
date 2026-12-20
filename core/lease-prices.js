// @ts-check
// A 12-month lease priced from HUD's Fair Market Rent for the bedroom count (core/data/hud-fmr-la.js). Area-level, labelled as such: it is
// HUD's 40th-percentile gross rent for the whole metro area, not a prediction for this home. Pure.
//
// Rules: a lease of a whole home (entire home, an ADU, one apartment unit) gets the FMR for that home's bedrooms, only when those bedrooms
// are known for THAT home (the house's own record, the owner's unit, the ADU's own record). A room is not a home: no FMR. More than four
// bedrooms: HUD publishes the 4-bedroom figure and a formula for larger homes that is not applied here, so no figure. No bedrooms known: no figure.

import { HUD_FMR_LA } from './data/hud-fmr-la.js';
import { isHouseWithAdu, mainHomeBedrooms } from './feasibility.js';
import { inLaCountyParcel } from './price-coverage.js';

/** Confidence Everyspace gives an area-level FMR used as one home's rent (a planning judgement, stated as such). */
export const FMR_CONFIDENCE = 0.2;
const WHOLE_HOME = new Set(['entire_home', 'adu', 'apartment_unit']);

/** @param {any} a */
const num = (a) => (a && a.tag !== 'unavailable' && typeof a.value === 'number' && Number.isFinite(a.value) ? a.value : null);

/**
 * Bedrooms of the home the lease is for, with where the number came from; null when not known for that home.
 * @param {{categoryKey:string}} o @param {any} profile @param {{view?:string|null}} ctx
 */
export function leaseBedrooms(o, profile, { view = null } = {}) {
  const at = profile?.attributes ?? {};
  if (o.categoryKey === 'adu') {
    const b = num(at.adu_bedrooms);
    return b === null ? null : { beds: b, from: at.adu_bedrooms.tag === 'owner-confirmed' ? 'you said' : 'the county record of the second home' };
  }
  const units = num(at.units);
  const b = at.bedrooms;
  if (num(b) === null) return null;
  // one apartment: only the owner's own unit's bedrooms, said by the owner for THEIR unit (the condo / one-unit view). A building total,
  // even one the owner confirmed, is never one apartment's (review #10); no per-unit bedroom count is on file for a whole building.
  if (o.categoryKey === 'apartment_unit') return view === 'condo' && b.tag === 'owner-confirmed' ? { beds: /** @type {number} */ (num(b)), from: 'you said (your unit)' } : null;
  if (view === 'condo') return b.tag === 'owner-confirmed' ? { beds: /** @type {number} */ (num(b)), from: 'you said (your unit)' } : null;
  if (units !== null && units >= 2) {
    // a house with its ADU: the main home's bedrooms are the total less the ADU's (both from the record); any other 2+ home lot: none
    const mh = isHouseWithAdu(profile) ? mainHomeBedrooms(profile) : null;
    return mh ? { beds: mh.beds, from: mh.from } : null; // the building's total is not one home's
  }
  return { beds: /** @type {number} */ (num(b)), from: b.tag === 'owner-confirmed' ? 'you said' : 'the county record' };
}

/**
 * @param {{stay?:string|null, unit:string, categoryKey:string}} o @param {any} profile @param {string} now @param {{view?:string|null}} [ctx]
 * @returns {null|{priceCents:any, range:null, adjustments:string[], caveats:string[], level:'area', kind:'area-rent', sourceUrl:string}}
 */
export function leasePrice(o, profile, now, ctx = {}) {
  if (!o || o.stay !== 'lease' || o.unit !== 'month' || !WHOLE_HOME.has(o.categoryKey)) return null;
  if (!inLaCountyParcel(profile)) return null; // the row is Los Angeles County's: nowhere else, and not when the place is unknown (review #9)
  const lb = leaseBedrooms(o, profile, ctx);
  if (!lb || !Number.isInteger(lb.beds) || lb.beds < 0) return null;
  const dollars = /** @type {Record<number, number>} */ (HUD_FMR_LA.monthlyDollars)[lb.beds];
  if (dollars === undefined) return null;
  const words = lb.beds === 0 ? 'a studio' : `${lb.beds} bedroom${lb.beds === 1 ? '' : 's'}`;
  const adjustments = [
    `Rent: HUD Fair Market Rent FY${HUD_FMR_LA.fiscalYear} for ${words} (bedrooms from ${lb.from}), $${dollars.toLocaleString('en-US')} a month, for the whole ${HUD_FMR_LA.area}.`,
    'No adjustment for this home, street, condition or size is made: none is on file.',
    'An FMR is a gross rent (rent plus utilities the tenant pays); if the tenant pays utilities, the rent itself would be lower. Not taken off.',
    'Range: HUD publishes one figure (the 40th percentile), not a spread; about 6 in 10 similar homes in the area rent for more and 4 in 10 for less.',
  ];
  return {
    priceCents: { value: dollars * 100, unit: 'cents', tag: 'estimated', confidence: FMR_CONFIDENCE, source: `${HUD_FMR_LA.dataset}, ${HUD_FMR_LA.area} (area-level; public domain)`,
      sourceUrl: HUD_FMR_LA.sourceUrl, retrievedAt: now, method: adjustments.join(' '), note: 'Area-level rent, not a prediction for this home.' },
    range: null, adjustments,
    caveats: ['Area-level: HUD Fair Market Rent for the metro area, not a prediction for this home.', `HUD uses ZIP-level Small Area FMRs in this metro; the metro-wide figure is used here.`],
    level: 'area', kind: 'area-rent', sourceUrl: HUD_FMR_LA.sourceUrl,
  };
}
