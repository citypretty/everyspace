// @ts-check
// Commercial comparisons used as a PRICE input for space kinds where a reusable, sourced figure exists. Pure.
// They are what commercial operators charge, not what a homeowner would earn: each is labelled "commercial comparison, not residential
// earnings", every adjustment is written out, and the range comes only from figures the source publishes (never made up).
//
// Category status (docs/data-sources.md, "Other space kinds"):
//   garage_storage  Public Storage 2025 Form 10-K, Los Angeles same-store market (SEC EDGAR; reuse permitted). USED, by the square foot.
//   everything else no reusable local price source found: the planning default stays and is labelled so.

import { inLaCountyParcel } from './price-coverage.js';

/** Public Storage, 2025 Form 10-K, "Same Store Facilities Operating Trends by Market", Los Angeles row (read on sec.gov 2026-12-19). */
export const PUBLIC_STORAGE_LA_2025 = Object.freeze({
  source: 'Public Storage, Form 10-K for 2025 (SEC EDGAR), Same Store Facilities Operating Trends by Market, Los Angeles',
  sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1393311/000162828026007696/psa-20251231.htm',
  licence: 'SEC: "All Government-created content on sec.gov and EDGAR public filing content are free to access and reuse." (https://www.sec.gov/about/webmaster-frequently-asked-questions, read 2026-12-19)',
  read: '2026-12-19',
  facilities: 217,
  /** dollars a year per square foot */
  realizedRentPerOccupiedSqftYear: 35.76,
  realizedRentPerAvailableSqftYear: 33.91,
  averageOccupancy: 0.948,
});

export const COMMERCIAL_CONFIDENCE = 0.15;

/** @param {any} a */
const num = (a) => (a && a.tag !== 'unavailable' && typeof a.value === 'number' && Number.isFinite(a.value) && a.value > 0 ? a : null);

/**
 * @param {{categoryKey:string, unit:string, stay?:string|null}} o @param {any} profile @param {string} now @param {{view?:string|null}} [ctx]
 * @returns {null|{priceCents:any, range:null, maxGrossCentsPerYear:number, benchmarkLabel:string, adjustments:string[], caveats:string[], level:'area', kind:'commercial', sourceUrl:string}}
 */
export function commercialPrice(o, profile, now, ctx = {}) {
  if (!o || o.categoryKey !== 'garage_storage' || (o.unit !== 'month' && o.unit !== 'week')) return null;
  const per = o.unit === 'week' ? 12 / 52 : 1; // a month of rent spread over 52/12 weeks
  if (ctx.view === 'condo') return null; // one unit in a building: no garage of its own on file
  if (!inLaCountyParcel(profile)) return null; // Los Angeles figures: only for a verified Los Angeles County parcel (review #9)
  const at = profile?.attributes ?? {};
  const area = num(at.garage_area_sqft);
  if (!area) return null; // no area, no price: never a guessed size
  const S = PUBLIC_STORAGE_LA_2025;
  const sqft = Math.round(area.value);
  const hi = (S.realizedRentPerOccupiedSqftYear / 12) * sqft * per;
  // the most a year at this price can bring: the occupied-space rent for the whole area, all year (review #14)
  const benchmarkYear = Math.round(S.realizedRentPerOccupiedSqftYear * sqft * 100);
  const adjustments = [
    `Price: Public Storage's realized rent in its Los Angeles market in 2025, $${S.realizedRentPerOccupiedSqftYear} a year per occupied sq ft ($${(S.realizedRentPerOccupiedSqftYear / 12).toFixed(2)} a month), times the garage area ${sqft.toLocaleString('en-US')} sq ft (${area.tag === 'owner-confirmed' ? 'you said' : 'from the outlines'})${o.unit === 'week' ? ', as a weekly price (a month is 52/12 weeks)' : ''}.`,
    'Assumption: the whole garage floor is offered for storage. Change the price if only part of it is.',
    'No discount for a residential garage (access hours, security, climate control, no on-site staff) is taken off: no sourced figure for it exists here. A home garage would likely rent for less than a managed facility; by how much is not known.',
    `Occupancy is separate: the price is what a rented square foot brought; how often the garage is rented is the estimator's own occupancy assumption. The filing's $${S.realizedRentPerAvailableSqftYear} a year per available sq ft already counts empty space (${Math.round(S.averageOccupancy * 1000) / 10}% average occupancy), so it is not used as a lower price (that would count vacancy twice).`,
    `Ceiling: no estimate here is above $${(benchmarkYear / 100).toLocaleString('en-US', { maximumFractionDigits: 0 })} a year, the occupied-space rent for ${sqft.toLocaleString('en-US')} sq ft rented all year.`,
  ];
  return {
    priceCents: { value: Math.round(hi * 100), unit: 'cents', tag: 'estimated', confidence: COMMERCIAL_CONFIDENCE, source: `${S.source} (commercial comparison)`, sourceUrl: S.sourceUrl, retrievedAt: now,
      method: adjustments.join(' '), note: 'A commercial self-storage comparison, not residential earnings.' },
    range: null,
    maxGrossCentsPerYear: benchmarkYear,
    benchmarkLabel: `occupied-space rent for ${sqft.toLocaleString('en-US')} sq ft all year (Public Storage, Los Angeles, 2025)`,
    adjustments,
    caveats: ['Commercial comparison: what a large self-storage operator collected across 217 Los Angeles facilities, not what a home garage earns.', 'How often it would be rented stays an assumption.', 'Assumes the whole garage floor is offered.'],
    level: 'area', kind: 'commercial', sourceUrl: S.sourceUrl,
  };
}

/** Space kinds checked for a reusable local price source, and the verdict shown on the page and in docs/data-sources.md. */
export const PRICE_SOURCE_STATUS = Object.freeze({
  garage_storage: 'commercial comparison: Public Storage 2025 Form 10-K, Los Angeles (SEC EDGAR)',
  parking_spot: 'no reusable local price source found (checked: LADOT meter inventory, unreachable when checked)',
  rv_parking: 'no reusable local price source found',
  ev_charging: 'no reusable local price source found',
  film_location: 'no reusable local price source found',
  workspace: 'no reusable local price source found',
  pool: 'no reusable local price source found',
  backyard: 'no reusable local price source found',
  kitchen: 'no reusable local price source found',
  garden_plot: 'no reusable local price source found',
});
