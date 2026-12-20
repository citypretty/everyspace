// @ts-check
// The listed asking prices and the listed-supply evidence for one property, as both the estimator page and the Host Console quick scan
// use them when the owner has opted in (?listed=insideairbnb; OFF by default) and the table is present (one rule, so the two never disagree): Inside Airbnb's aggregated Los Angeles table (CC BY 4.0, core/asking-prices.js),
// matched by the home's bedrooms where the bedrooms are the home's own. A listed asking price is never earnings; occupancy is not known.
// Pure: the tables and helpers are passed in (the page loads them lazily).
import { isHouseWithAdu, mainHomeBedrooms } from './feasibility.js';

const hasValue = (/** @type {any} */ a) => Boolean(a) && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined;
export const ASKING_CATEGORIES = Object.freeze(['entire_home', 'private_room', 'apartment_unit', 'adu']);

/**
 * @param {any} profile
 * @param {{view?:string|null}} opts  view 'condo' = one unit (only the owner's own bedrooms are used)
 * @param {{askingFor:Function, table:any, monthly:any, centres:any, distanceM:Function}|null} lib null = the aggregate table is not in this build
 * @returns {{asking:{short:Record<string, any>, monthly:Record<string, any>}, demand:Record<string, {text:string}>}}
 */
export function askingInputs(profile, { view = null } = {}, lib) {
  if (!lib) return { asking: { short: {}, monthly: {} }, demand: {} }; // no aggregate table in this build: nothing is matched, nothing is invented
  const at = profile?.attributes ?? {};
  const here = hasValue(at.location) ? at.location.value : null;
  // one unit in a building: only the bedrooms the owner gave for their own unit (the record's are the building's)
  const oneUnit = view === 'condo';
  const beds = hasValue(at.bedrooms) && (!oneUnit || at.bedrooms.tag === 'owner-confirmed') ? Number(at.bedrooms.value) : null;
  // a house with its ADU (the owner chose the whole property): the main home and the ADU are each matched by their own bedrooms
  const houseAdu = !oneUnit && isHouseWithAdu(profile);
  const units = hasValue(at.units) ? Number(at.units.value) : null;
  const multi = units !== null && units >= 2 && !oneUnit && !houseAdu;
  const mainBeds = houseAdu ? mainHomeBedrooms(profile)?.beds ?? null : beds;
  const aduBeds = houseAdu && hasValue(at.adu_bedrooms) ? Number(at.adu_bedrooms.value) : null;
  /** @type {Record<string, {text:string}>} */ const demand = {};
  /** @type {{short: Record<string, any>, monthly: Record<string, any>}} */ const asking = { short: {}, monthly: {} };
  for (const cat of ASKING_CATEGORIES) {
    // the bedrooms on file for a lot with two or more homes are the building's total, never one unit's: no unit-size match
    // the ADU is priced by its own bedrooms (review #7): those on the record of the second home, never the main home's
    const b = cat === 'adu' ? aduBeds : houseAdu ? mainBeds : beds;
    const q = { categoryKey: cat, bedrooms: Number.isFinite(b) && !multi ? b : null, lat: here?.lat, lng: here?.lng };
    const a = lib.askingFor(q, lib.table, lib.centres, lib.distanceM);
    const mo = lib.monthly ? lib.askingFor({ ...q, stay: 'monthly' }, lib.monthly, lib.centres, lib.distanceM) : null;
    if (a) asking.short[cat] = a;
    if (mo) asking.monthly[cat] = mo;
    if (a) demand[cat] = { text: `Listed supply, not demand: ${a.listings.toLocaleString('en-US')} similar active listings (${a.place}${a.level === 'area' ? ', area-wide' : ''}), median ${a.reviewsLast12Months ?? 'unknown'} reviews in the last 12 months (an activity proxy, not occupancy). Inside Airbnb, CC BY 4.0.` };
    if (mo) demand[`${cat}:mid`] = { text: `Listed supply, not demand: ${mo.listings.toLocaleString('en-US')} similar active monthly-stay listings, 30+ night minimum (${mo.place}${mo.level === 'area' ? ', area-wide' : ''}), median ${mo.reviewsLast12Months ?? 'unknown'} reviews in the last 12 months (an activity proxy, not occupancy). Inside Airbnb, CC BY 4.0.` };
  }
  return { asking, demand };
}

/**
 * What askingInputs reads from a profile, as one string: when it is unchanged the answer is the same, so a page may keep it (review #11:
 * the ADU on file, its bedrooms and the property type decide which homes are priced, so they are in the key).
 * @param {any} profile @param {string|null} view
 */
export function askingKey(profile, view) {
  const at = profile?.attributes ?? {};
  const v = (/** @type {string} */ k) => (hasValue(at[k]) ? `${JSON.stringify(at[k].value)}:${at[k].tag ?? ''}` : '-');
  return ['location', 'bedrooms', 'units', 'property_type', 'adu_present', 'adu_bedrooms'].map(v).concat(String(view ?? '')).join('|');
}

/**
 * The tables and helpers, loaded on demand (both callers import lazily, and only when the owner opted in with ?listed=insideairbnb).
 * The aggregate file is not part of the published build (docs/listed-prices-private-testing.md): when it is absent, or is not the table
 * this code expects, the answer is null and the caller says "listed prices are not available in this build". Never throws.
 * @param {string} [source] module to read the tables from (default: the private aggregate file)
 * @param {string} [centresSource] module with the neighbourhood middles the tables are matched by (default: the private feature-values file; both files must be present)
 * @returns {Promise<null | {askingFor:Function, table:any, monthly:any, centres:any, distanceM:Function}>}
 */
export async function loadAskingLib(source = './data/asking-prices-la.js', centresSource = './data/feature-values-la.js') { // the sources: tests pass fictional fixtures
  let d, f;
  try { [d, f] = await Promise.all([import(source), import(centresSource)]); } catch { return null; }
  if (!d?.ASKING_PRICES_LA?.cells || !f?.FEATURE_VALUES_LA?.neighbourhoods) return null;
  const [m, g] = await Promise.all([import('./asking-prices.js'), import('./geometry.js')]);
  return { askingFor: m.askingFor, table: d.ASKING_PRICES_LA, monthly: d.ASKING_PRICES_LA_MONTHLY ?? null, centres: f.FEATURE_VALUES_LA.neighbourhoods, distanceM: g.distanceM };
}
