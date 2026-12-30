// @ts-check
// What the shared property identity (core/property-identity.js) adds to an estimator profile. Pure: no I/O.
//   - jurisdiction: the incorporated city from the assessor record's tax-rate city (not the postal city), or "unincorporated";
//     the place whose rules apply is decided from this.
//   - property_key: the resolver's stable key (lac-ain:<AIN>), carried in the hand-off summary and links.
//   - adu_present: ONLY when the county record has a second, smaller living-area record (a possible ADU or second unit). Tagged
//     'estimated' with a low confidence: the record never says "ADU", so the owner is asked to confirm. An owner's answer always wins.

import { sourced, unavailable } from './provenance.js';
import { setAttribute } from './profile.js';
import { PARCEL_SERVICE, jurisdictionOf } from './property-identity.js';

/** Confidence of "possible ADU" from a second improvement record (a rule, not validated against permits). */
export const SECOND_DWELLING_CONFIDENCE = 0.4;
/** What that estimate is, in the words every page uses. */
export const SECOND_DWELLING_IS = 'Possible ADU or second unit';

/**
 * Attributes from a matched identity, as Sourced values keyed by attribute name.
 * @param {any} property the resolver's `property` (status matched) @param {string} now ISO time
 * @returns {Record<string, any>}
 */
export function identityAttributes(property, now) {
  if (!property || !property.parcelId) return {};
  const meta = (/** @type {number} */ confidence, /** @type {any} */ extra = {}) => ({ tag: /** @type {const} */ ('measured'), source: PARCEL_SERVICE.credit, sourceUrl: PARCEL_SERVICE.url, retrievedAt: now, confidence, ...extra });
  /** @type {Record<string, any>} */
  const out = {};
  out.jurisdiction = jurisdictionAttribute(property.jurisdiction ?? {}, now);
  out.property_key = { ...sourced(property.key, meta(0.95, { method: 'property-identity/1: one assessor parcel at exactly this address' })), hidden: true }; // carried in the summary, not listed as a fact
  // the lot area every app shows for this parcel: the shared resolver's value (the county's stored outline area, Shape.STArea()), not an
  // area re-measured from the outline here; a condominium unit's lot is the shared lot, so it is not set for one
  const lot = property.characteristics?.lotAreaSqft?.value;
  if (!property.unit && typeof lot === 'number' && lot > 0) out.lot_area_sqft = sourced(lot, meta(0.9, { unit: 'sqft', method: "the county's stored parcel outline area (Shape.STArea()), the shared property identity's value",
    note: "The county's stored outline area, not the deeded lot size." }));
  const sd = property.characteristics?.secondDwelling;
  if (sd?.value) {
    out.adu_present = sourced(true, { tag: 'estimated', source: PARCEL_SERVICE.credit, sourceUrl: PARCEL_SERVICE.url, retrievedAt: now, confidence: SECOND_DWELLING_CONFIDENCE,
      method: `second living-area record on the county record (record ${sd.value.record}: ${sd.value.livingAreaSqft} sq ft${sd.value.yearBuilt ? `, built ${sd.value.yearBuilt}` : ''})`,
      note: `${SECOND_DWELLING_IS}: the county record does not say it is a permitted ADU. Confirm it.` });
    out.adu_area_sqft = sourced(sd.value.livingAreaSqft, { tag: 'estimated', source: PARCEL_SERVICE.credit, sourceUrl: PARCEL_SERVICE.url, retrievedAt: now, confidence: SECOND_DWELLING_CONFIDENCE, unit: 'sqft',
      method: `living area of the second improvement record (SQFTmain${sd.value.record})` });
    if (typeof sd.value.bedrooms === 'number' && sd.value.bedrooms >= 0) out.adu_bedrooms = sourced(sd.value.bedrooms, { tag: 'estimated', source: PARCEL_SERVICE.credit, sourceUrl: PARCEL_SERVICE.url, retrievedAt: now, confidence: SECOND_DWELLING_CONFIDENCE,
      method: `bedrooms of the second improvement record (Bedrooms${sd.value.record})` });
  }
  return out;
}

const OF_RECORD = /second (living-area|improvement) record/;
/**
 * The possible second dwelling identityAttributes reads out of the county's figures, or null when there is none, when the owner says there is
 * none, or when it is not this part's to count (a shared fact dropped by unitOfBuildingRecord). It is an estimate (tag 'estimated'), never a
 * record: `confirmed` only once the owner says there is one. An owner's own size or bedroom count replaces the estimate's.
 * @param {any} at a profile's attributes
 * @returns {null|{sqft:number, sqftSaid:boolean, beds:number|null, bedsSaid:boolean, confirmed:boolean, source:string}}
 */
export function possibleSecondDwelling(at) {
  const get = (/** @type {string} */ k) => { const a = at?.[k]; return a && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined ? a : null; };
  const all = ['adu_present', 'adu_area_sqft', 'adu_bedrooms'].map(get), [present, area, beds] = all;
  if (!all.some((a) => OF_RECORD.test(String(a?.method ?? ''))) || present?.value === false || !(Number(area?.value) > 0)) return null;
  const said = (/** @type {any} */ a) => a?.tag === 'owner-confirmed';
  return { sqft: Math.round(Number(area.value)), sqftSaid: said(area), beds: beds && Number(beds.value) >= 0 ? Number(beds.value) : null, bedsSaid: said(beds),
    confirmed: said(present) && present.value === true, source: PARCEL_SERVICE.credit };
}

/**
 * Is that second dwelling one of the homes the county counts (its building's record has a count of homes)? Then it is a home on record, not a
 * possible one. @param {any} at a profile's attributes @param {Array<{building:number, units:number|null}>} records buildingRecords()
 */
export function secondDwellingOnRecord(at, records) {
  const slot = ['adu_area_sqft', 'adu_present', 'adu_bedrooms'].map((k) => /(?:SQFTmain|Bedrooms|\(record )(\d)/.exec(String(at?.[k]?.method ?? ''))?.[1]).find(Boolean);
  return Boolean(slot && records.some((r) => r.building === Number(slot) && (r.units ?? 0) >= 1));
}

/**
 * The jurisdiction attribute from an assessor jurisdiction (jurisdictionOf): the tax-rate city, or unincorporated.
 * @param {any} j @param {string} now
 */
export function jurisdictionAttribute(j, now) {
  return sourced({ country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County',
    ...(j.unincorporated ? { unincorporated: true } : j.city ? { city: j.city } : {}), ...(j.postalCity ? { postalCity: j.postalCity } : {}) },
  { tag: 'measured', source: PARCEL_SERVICE.credit, sourceUrl: PARCEL_SERVICE.url, retrievedAt: now, confidence: 0.95,
    method: j.unincorporated ? 'assessor record: tax-rate area outside every incorporated city (unincorporated Los Angeles County)'
      : `assessor record: tax-rate city ${j.city ?? 'not given'}${j.postalCity && j.city && j.postalCity !== j.city ? ` (postal city ${j.postalCity})` : ''}`,
    note: 'The city whose rules apply is the incorporated city on the assessor record, not the name in the mailing address.' });
}

/** Is a jurisdiction value inside Los Angeles County (by FIPS or by the county's name)? @param {any} v */
const inLaCounty = (v) => v?.countyFips === '06037' || /^los angeles( county)?$/i.test(String(v?.county ?? '').trim());

/**
 * The rules place of a profile that did NOT come through the shared identity (review #8). In order:
 *   1. rulesFrom: a matched identity property (one unit record of a condominium complex whose unit records agree) -> its jurisdiction;
 *   2. record: the assessor record the lookup read, when it carries a tax-rate city -> that city, or unincorporated;
 *   3. otherwise, inside Los Angeles County, the city from an address or a geocoder is a POSTAL city, not the city whose rules apply:
 *      it is kept as postalCity only, and the local rules are marked not known (the owner may choose the place on the page).
 * Outside Los Angeles County nothing is changed. An owner-confirmed jurisdiction is never changed.
 * @param {any} profile @param {{rulesFrom?:any, record?:any, now:string}} o
 */
export function withRulesJurisdiction(profile, { rulesFrom = null, record = null, now }) {
  if (rulesFrom?.jurisdiction) return setAttribute(profile, 'jurisdiction', jurisdictionAttribute(rulesFrom.jurisdiction, now));
  if (record && typeof record.TaxRateCity === 'string' && record.TaxRateCity.trim()) return setAttribute(profile, 'jurisdiction', jurisdictionAttribute(jurisdictionOf(record), now));
  const a = profile?.attributes?.jurisdiction;
  if (!a || a.tag === 'unavailable' || a.tag === 'owner-confirmed' || !a.value || typeof a.value !== 'object') return profile;
  const v = a.value;
  if (!inLaCounty(v) || (!v.city && !v.unincorporated)) return profile;
  const { city, unincorporated: _u, ...rest } = v;
  return setAttribute(profile, 'jurisdiction', { ...a, value: { ...rest, countyFips: '06037', county: 'Los Angeles County', ...(city ? { postalCity: city } : {}) },
    method: `${a.method ? `${a.method}; ` : ''}the city in the address is a postal city, not necessarily the city whose rules apply`,
    note: 'The city whose rules apply was not read from the county record this time, so local rules are not known: choose the place yourself, or check with the county.' });
}

/**
 * The unit record to read a condominium complex's rules city from: only when every unit record names the same city (review #8); else null.
 * @param {Array<{parcelId?:string|null, city?:string|null}>} cands
 */
export function agreedRulesFrom(cands) {
  const list = (cands ?? []).filter((c) => c && c.parcelId);
  if (!list.length) return null;
  const cities = new Set(list.map((c) => String(c.city ?? '').trim()));
  return cities.size === 1 && !cities.has('') ? /** @type {string} */ (list[0].parcelId) : null;
}

/**
 * The profile with the identity attributes set (owner corrections are applied later by the page, so they still win).
 * @param {any} profile @param {any} property @param {string} now
 */
export function withIdentity(profile, property, now) {
  let p = profile;
  for (const [k, v] of Object.entries(identityAttributes(property, now))) {
    const cur = p?.attributes?.[k];
    if (k === 'adu_present' && cur && cur.tag !== 'unavailable' && cur.value !== null) continue; // a value from another source stays
    p = setAttribute(p, k, v);
  }
  return p;
}

/** Facts of the lot or the building as a whole: on a parcel with 2+ homes they are shared, never one unit's. */
export const SHARED_LOT_KEYS = Object.freeze(['lot_area_sqft', 'front_yard_sqft', 'back_yard_sqft', 'side_yard_sqft', 'yard_area_sqft', 'usable_yard_sqft', 'usable_front_yard_sqft', 'usable_back_yard_sqft', 'green_area_sqft', 'paved_area_sqft',
  'pool_area_sqft', 'tree_cover_sqft', 'roof_area_sqft', 'building_footprint_sqft', 'pool_present', 'garage_present', 'garage_area_sqft', 'driveway_area_sqft', 'parking_spaces', 'shed_present', 'shed_area_sqft',
  'adu_present', 'adu_area_sqft', 'adu_bedrooms']);
/** Said wherever a shared fact is left out for one unit. */
export const SHARED_NOTE = 'Shared with the other homes \u2014 not counted';

/**
 * One unit in a building whose record is the whole building (no record of its own): the record's home size, bedrooms and bathrooms are
 * the building's totals, never the unit's, so they become "not known" until the owner gives theirs (defect D6), and the yards, parking and
 * other shared parts of the lot are not counted as the unit's. A record with 2+ homes on it is the whole building even when it carries a unit
 * label. Used by the estimator page, the Host Console's quick scan and the hand-off summary alike. Owner-confirmed values stay.
 * Pure: returns a new profile, or the same one when nothing applies.
 * @param {any} profile the merged profile (owner answers on top)
 * @param {any} baseAttrs the looked-up attributes (before owner answers)
 * @param {{scope:string}} [part] the scope (core/lot-scope.js whichPart): anything but one unit changes nothing
 */
export function unitOfBuildingRecord(profile, baseAttrs, part = { scope: 'unit' }) {
  if (part.scope !== 'unit') return profile;
  const has = (/** @type {any} */ x) => x && x.tag !== 'unavailable' && x.value !== null && x.value !== undefined;
  const at = profile?.attributes ?? {}, bt = baseAttrs ?? {};
  const onParcel = [at.units, bt.units].some((x) => has(x) && Number(x.value) >= 2);
  // a unit's OWN record (a condominium unit parcel: the record names the unit and holds no other home) has the unit's figures: kept
  if (!onParcel && has(bt.unit_label) && bt.unit_label.tag !== 'owner-confirmed') return profile;
  const n = [at.units, bt.units, at.complex_unit_count].map((x) => (has(x) && x.tag !== 'owner-confirmed' ? Number(x.value) : null)).find((x) => x !== null && x >= 2) ?? null;
  const recType = has(bt.property_type) ? bt.property_type.value : null;
  if (n === null && !onParcel && recType !== 'multi_family') return profile;
  let out = profile;
  const drop = (/** @type {string} */ k, /** @type {(a:any)=>string} */ why) => {
    const a = out.attributes[k];
    if (has(a) && a.tag !== 'owner-confirmed') out = { ...out, attributes: { ...out.attributes, [k]: unavailable(why(a), a.source) } };
  };
  for (const k of ['living_area_sqft', 'bedrooms', 'bathrooms']) drop(k, (a) => `The record is for the whole ${n ? `${n}-unit ` : ''}building (${Number(a.value).toLocaleString('en-US')} in all), not your unit: type your unit's own number.`);
  if (onParcel || recType === 'multi_family') for (const k of SHARED_LOT_KEYS) drop(k, () => `${SHARED_NOTE}.`);
  return out;
}
