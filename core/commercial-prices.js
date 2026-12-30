// @ts-check
// Commercial comparisons used as a PRICE input for space kinds where a reusable, sourced figure exists. Pure.
// They are what commercial operators charge, not what a homeowner would earn: each is labelled "commercial comparison, not residential
// earnings", every adjustment is written out, and the range comes only from figures the source publishes (never made up).
//
// Category status (docs/data-sources.md, "Other space kinds"):
//   garage_storage  Public Storage 2025 Form 10-K, its Los Angeles same-store market and 24 others (SEC EDGAR; reuse permitted). USED, by the square foot.
//   everything else no reusable local price source found: the planning default stays and is labelled so.

import { verifiedCountyFips, LA_COUNTY_FIPS } from './price-coverage.js';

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

/**
 * The other markets of the same table (read on sec.gov 2026-12-29), as the filing names them: facilities, realized rent per occupied sq ft,
 * average occupancy, realized rent per available sq ft. "All other markets" and "Totals" are left out: they are not a place.
 */
export const PUBLIC_STORAGE_MARKETS_2025 = Object.freeze(Object.fromEntries(/** @type {Array<[string, number, number, number, number]>} */ ([
  ['San Francisco', 130, 33.66, 0.940, 31.63],
  ['New York', 90, 32.97, 0.932, 30.72],
  ['Washington DC', 109, 27.48, 0.932, 25.62],
  ['Miami', 85, 30.07, 0.926, 27.84],
  ['Seattle-Tacoma', 95, 26.66, 0.922, 24.59],
  ['Dallas-Ft. Worth', 136, 17.41, 0.895, 15.59],
  ['Houston', 128, 16.97, 0.902, 15.32],
  ['Chicago', 132, 21.13, 0.927, 19.60],
  ['Atlanta', 107, 16.10, 0.885, 14.25],
  ['West Palm Beach', 42, 25.80, 0.915, 23.61],
  ['Orlando-Daytona', 72, 18.66, 0.899, 16.78],
  ['Philadelphia', 60, 20.52, 0.927, 19.02],
  ['Baltimore', 40, 23.40, 0.930, 21.77],
  ['San Diego', 22, 30.51, 0.939, 28.64],
  ['Charlotte', 57, 15.79, 0.898, 14.18],
  ['Denver', 60, 19.27, 0.916, 17.66],
  ['Tampa', 56, 19.32, 0.912, 17.62],
  ['Phoenix', 45, 19.34, 0.918, 17.75],
  ['Detroit', 43, 18.21, 0.927, 16.88],
  ['Boston', 27, 28.94, 0.937, 27.12],
  ['Honolulu', 11, 55.26, 0.956, 52.82],
  ['Portland', 44, 21.74, 0.923, 20.06],
  ['Minneapolis/St. Paul', 50, 16.84, 0.931, 15.68],
  ['Sacramento', 34, 21.70, 0.928, 20.13],
]).map(([market, facilities, occupied, averageOccupancy, available]) => [market, Object.freeze({
  source: `Public Storage, Form 10-K for 2025 (SEC EDGAR), Same Store Facilities Operating Trends by Market, ${market}`,
  sourceUrl: PUBLIC_STORAGE_LA_2025.sourceUrl, licence: PUBLIC_STORAGE_LA_2025.licence, read: '2026-12-29', facilities,
  realizedRentPerOccupiedSqftYear: occupied, realizedRentPerAvailableSqftYear: available, averageOccupancy,
})])));

/**
 * County FIPS -> [market, county, how the county and the market's named city relate]. The filing does not define its markets' boundaries, so
 * only a county that a named city is in is here (New York City is five whole counties); a neighbouring county is not, whatever is likely:
 * Orange County, California has no row in the table and stays without a price.
 * @type {Readonly<Record<string, readonly [string, string, string]>>}
 */
export const STORAGE_MARKET_COUNTIES = Object.freeze({
  '06073': ['San Diego', 'San Diego County', 'contains all or part of San Diego'],
  '06075': ['San Francisco', 'San Francisco County', 'contains all or part of San Francisco'],
  '06067': ['Sacramento', 'Sacramento County', 'contains all or part of Sacramento'],
  '53033': ['Seattle-Tacoma', 'King County', 'contains all or part of Seattle'],
  '53053': ['Seattle-Tacoma', 'Pierce County', 'contains all or part of Tacoma'],
  '17031': ['Chicago', 'Cook County', 'contains all or part of Chicago'],
  '11001': ['Washington DC', 'the District of Columbia', 'contains all or part of Washington'],
  '12086': ['Miami', 'Miami-Dade County', 'contains all or part of Miami'],
  '48201': ['Houston', 'Harris County', 'contains all or part of Houston'],
  '48113': ['Dallas-Ft. Worth', 'Dallas County', 'contains all or part of Dallas'],
  '48439': ['Dallas-Ft. Worth', 'Tarrant County', 'contains all or part of Fort Worth'],
  '13121': ['Atlanta', 'Fulton County', 'contains all or part of Atlanta'],
  '12099': ['West Palm Beach', 'Palm Beach County', 'contains all or part of West Palm Beach'],
  '12095': ['Orlando-Daytona', 'Orange County, Florida', 'contains all or part of Orlando'],
  '12127': ['Orlando-Daytona', 'Volusia County', 'contains all or part of Daytona Beach'],
  '42101': ['Philadelphia', 'Philadelphia County', 'contains all or part of Philadelphia'],
  '24510': ['Baltimore', 'Baltimore city', 'is the city of Baltimore, not Baltimore County'],
  '37119': ['Charlotte', 'Mecklenburg County', 'contains all or part of Charlotte'],
  '08031': ['Denver', 'Denver County', 'contains all or part of Denver'],
  '12057': ['Tampa', 'Hillsborough County', 'contains all or part of Tampa'],
  '04013': ['Phoenix', 'Maricopa County', 'contains all or part of Phoenix'],
  '26163': ['Detroit', 'Wayne County', 'contains all or part of Detroit'],
  '25025': ['Boston', 'Suffolk County', 'contains all or part of Boston'],
  '15003': ['Honolulu', 'Honolulu County', 'contains all or part of Honolulu'],
  '41051': ['Portland', 'Multnomah County', 'contains all or part of Portland'],
  '27053': ['Minneapolis/St. Paul', 'Hennepin County', 'contains all or part of Minneapolis'],
  '27123': ['Minneapolis/St. Paul', 'Ramsey County', 'contains all or part of St. Paul'],
  '36005': ['New York', 'Bronx County', 'is part of New York City'],
  '36047': ['New York', 'Kings County', 'is part of New York City'],
  '36061': ['New York', 'New York County', 'is part of New York City'],
  '36081': ['New York', 'Queens County', 'is part of New York City'],
  '36085': ['New York', 'Richmond County', 'is part of New York City'],
});

/**
 * The Public Storage market outside Los Angeles County whose figures may price storage at this parcel, or null: only for a parcel verified to
 * be in a listed county. `about` says whose figures they are and why they are used here.
 * @param {any} profile @returns {null|{market:string, row:typeof PUBLIC_STORAGE_LA_2025, about:string}}
 */
export function storageMarketOf(profile) {
  const fips = verifiedCountyFips(profile);
  if (!fips || !Object.hasOwn(STORAGE_MARKET_COUNTIES, fips)) return null;
  const [market, county, holds] = STORAGE_MARKET_COUNTIES[fips];
  return { market, row: /** @type {any} */ (PUBLIC_STORAGE_MARKETS_2025)[market], about: `Public Storage's ${market} market, 2025 (commercial comparison); this address is in ${county}, which ${holds}; the filing does not define the market's boundary` };
}

/** The estimator's summary sentence on where its garage storage price comes from. @param {any} profile */
export function storageSummary(profile) {
  const other = storageMarketOf(profile);
  return `The garage storage price is a commercial self-storage comparison (Public Storage, ${other?.market ?? 'Los Angeles'}${other ? "; the filing does not define the market's boundary" : ''}), not residential earnings.`;
}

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
  // each market's figures only for a parcel verified to be where they apply: Los Angeles County, or a county of STORAGE_MARKET_COUNTIES (review #9)
  const other = storageMarketOf(profile);
  if (!other && verifiedCountyFips(profile) !== LA_COUNTY_FIPS) return null;
  const at = profile?.attributes ?? {};
  const area = num(at.garage_area_sqft);
  if (!area) return null; // no area, no price: never a guessed size
  const S = other?.row ?? PUBLIC_STORAGE_LA_2025, market = other?.market ?? 'Los Angeles';
  const sqft = Math.round(area.value);
  const hi = (S.realizedRentPerOccupiedSqftYear / 12) * sqft * per;
  // the most a year at this price can bring: the occupied-space rent for the whole area, all year (review #14)
  const benchmarkYear = Math.round(S.realizedRentPerOccupiedSqftYear * sqft * 100);
  const adjustments = [
    ...(other ? [`${other.about}.`] : []),
    `Price: Public Storage's realized rent in its ${market} market in 2025, $${S.realizedRentPerOccupiedSqftYear} a year per occupied sq ft ($${(S.realizedRentPerOccupiedSqftYear / 12).toFixed(2)} a month), times the garage area ${sqft.toLocaleString('en-US')} sq ft (${area.tag === 'owner-confirmed' ? 'you said' : 'from the outlines'})${o.unit === 'week' ? ', as a weekly price (a month is 52/12 weeks)' : ''}.`,
    'Assumption: the whole garage floor is offered for storage. Change the price if only part of it is.',
    'No discount for a residential garage (access hours, security, climate control, no on-site staff) is taken off: no sourced figure for it exists here. A home garage would likely rent for less than a managed facility; by how much is not known.',
    `Occupancy is separate: the price is what a rented square foot brought; how often the garage is rented is the estimator's own occupancy assumption. The filing's $${S.realizedRentPerAvailableSqftYear} a year per available sq ft already counts empty space (${Math.round(S.averageOccupancy * 1000) / 10}% average occupancy), so it is not used as a lower price (that would count vacancy twice).`,
    `Ceiling: no estimate here is above $${(benchmarkYear / 100).toLocaleString('en-US', { maximumFractionDigits: 0 })} a year, the occupied-space rent for ${sqft.toLocaleString('en-US')} sq ft rented all year.`,
  ];
  return {
    priceCents: { value: Math.round(hi * 100), unit: 'cents', tag: 'estimated', confidence: COMMERCIAL_CONFIDENCE, source: other ? `${other.about}. ${S.source}` : `${S.source} (commercial comparison)`, sourceUrl: S.sourceUrl, retrievedAt: now,
      method: adjustments.join(' '), note: 'A commercial self-storage comparison, not residential earnings.' },
    range: null,
    maxGrossCentsPerYear: benchmarkYear,
    benchmarkLabel: `occupied-space rent for ${sqft.toLocaleString('en-US')} sq ft all year (Public Storage, ${market}, 2025)`,
    adjustments,
    caveats: [`Commercial comparison: what a large self-storage operator collected across ${S.facilities} ${market} facilities, not what a home garage earns.`, 'How often it would be rented stays an assumption.', 'Assumes the whole garage floor is offered.'],
    level: 'area', kind: 'commercial', sourceUrl: S.sourceUrl,
  };
}

/** Space kinds checked for a reusable local price source, and the verdict shown on the page and in docs/data-sources.md. */
export const PRICE_SOURCE_STATUS = Object.freeze({
  garage_storage: 'commercial comparison: Public Storage 2025 Form 10-K, Los Angeles and 24 other markets (SEC EDGAR)',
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
