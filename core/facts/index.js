// @ts-check
// Property facts, one by one, each as { value, unit, status, source, confidence }. An unknown fact has status 'unavailable' and value null:
// nothing is ever filled in with a default. All lookups go through the existing providers; this module only reads what they returned, and
// adds one fact they did not expose: a swimming pool recorded in the LA County Assessor use code (docs/facts-sources.md).
import { buildPropertyProfile, toSourcedProfile } from '../property-profile.js';
import { createBrowserRegistry, browserSplitYard } from '../providers/browser.js';
import { splitYard } from '../yard.js';
import { sourced } from '../provenance.js';

/** @typedef {{value:any, unit:string|null, status:'measured'|'estimated'|'owner-confirmed'|'unavailable', source:string|null, confidence:number}} Fact */

/** Fact name -> profile attribute that holds it (null: no provider gives it). */
const FROM_ATTRIBUTE = Object.freeze({
  lot_sqft: 'lot_area_sqft', building_sqft: 'living_area_sqft', year_built: 'year_built', bedrooms: 'bedrooms', bathrooms: 'bathrooms',
  units: 'units', buildings: 'buildings', pool: 'pool_present', garage_parking: 'garage_present', adu: 'adu_present', zoning: 'zoning',
  property_type: 'property_type', driveway_sqft: 'driveway_area_sqft',
});
export const FACT_NAMES = Object.freeze(Object.keys(FROM_ATTRIBUTE));

/** @returns {Fact} */
const unknown = (/** @type {string|null} */ why = null) => ({ value: null, unit: null, status: 'unavailable', source: why, confidence: 0 });
const known = (/** @type {any} */ a) => Boolean(a) && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined;

/**
 * A pool from the LA County Assessor use code: for single-family codes (01xx) the fourth character '1' is labelled "Pool" on the
 * Assessor's parcel page. Only a YES is ever read: any other code says nothing about a pool. Other counties use other codes, so the
 * code must come from the LA County Assessor.
 * @param {any} useCode the profile's use_code attribute @returns {Fact|null}
 */
export function poolFromUseCode(useCode) {
  if (!known(useCode) || !/^LA County Assessor/.test(String(useCode.source))) return null;
  if (!/^01[0-9A-Z]1$/.test(String(useCode.value))) return null;
  return { value: true, unit: null, status: 'measured', source: 'LA County Assessor use code (4th character 1 = pool)', confidence: 0.7 };
}

/**
 * @param {any} profile a sourced profile (core/profile.js shape: {attributes}) @param {{useCodePool?:boolean}} [opts] useCodePool false = only what the older lookup gave
 * @returns {Record<string, Fact>}
 */
export function factsFromProfile(profile, { useCodePool = true } = {}) {
  const at = profile?.attributes ?? {};
  /** @type {Record<string, Fact>} */
  const out = {};
  for (const [name, key] of Object.entries(FROM_ATTRIBUTE)) {
    const a = at[key];
    if (!known(a)) { out[name] = unknown(a?.source ?? null); continue; }
    const value = name === 'buildings' && Array.isArray(a.value) ? a.value.length : a.value;
    out[name] = { value, unit: name === 'buildings' ? null : a.unit ?? (/_sqft$/.test(key) ? 'sqft' : null), status: a.tag, source: a.source ?? null, confidence: a.confidence ?? 0 };
  }
  if (useCodePool && out.pool.status === 'unavailable') out.pool = poolFromUseCode(at.use_code) ?? out.pool;
  return out;
}

/**
 * The profile with the facts this module added written back, so the existing estimate code can read them. An existing value is never replaced.
 * @param {any} profile @param {string} now
 */
export function withAddedFacts(profile, now) {
  if (known(profile?.attributes?.pool_present)) return profile;
  const pool = poolFromUseCode(profile?.attributes?.use_code);
  if (!pool) return profile;
  return { ...profile, attributes: { ...profile.attributes, pool_present: sourced(true, { tag: 'measured', source: /** @type {string} */ (pool.source), confidence: pool.confidence, retrievedAt: now }) } };
}

/**
 * Look an address up with the keyless browser providers and return its facts.
 * @param {string} address
 * @param {{fetch?:(url:string, init?:any)=>Promise<any>, now?:string, unit?:string, registry?:any}} [deps]
 * @returns {Promise<{ok:boolean, needsUnit:boolean, facts:Record<string, Fact>}>}
 */
export async function getPropertyFacts(address, deps = {}) {
  const now = deps.now ?? new Date().toISOString();
  const pj = await buildPropertyProfile({ address, ...(deps.unit ? { unit: deps.unit } : {}) }, {
    registry: deps.registry ?? createBrowserRegistry(), fetch: deps.fetch ?? ((u, i) => fetch(u, i)), now, keys: {}, splitYard: browserSplitYard(splitYard),
  });
  const needsUnit = Boolean(/** @type {any} */ (pj).needsUnit);
  const facts = factsFromProfile(needsUnit ? { attributes: {} } : toSourcedProfile(pj));
  return { ok: !needsUnit && Object.values(facts).some((f) => f.status !== 'unavailable'), needsUnit, facts };
}
