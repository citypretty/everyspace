// @ts-check
// What the shared property identity (core/property-identity.js) adds to an estimator profile. Pure: no I/O.
//   - jurisdiction: the incorporated city from the assessor record's tax-rate city (not the postal city), or "unincorporated";
//     the place whose rules apply is decided from this.
//   - property_key: the resolver's stable key (lac-ain:<AIN>), carried in the hand-off summary and links.
//   - adu_present: ONLY when the county record has a second, smaller living-area record (a possible ADU or second unit). Tagged
//     'estimated' with a low confidence: the record never says "ADU", so the owner is asked to confirm. An owner's answer always wins.

import { sourced } from './provenance.js';
import { setAttribute } from './profile.js';
import { PARCEL_SERVICE } from './property-identity.js';

/** Confidence of "possible ADU" from a second improvement record (a rule, not validated against permits). */
export const SECOND_DWELLING_CONFIDENCE = 0.4;

/**
 * Attributes from a matched identity, as Sourced values keyed by attribute name.
 * @param {any} property the resolver's `property` (status matched) @param {string} now ISO time
 * @returns {Record<string, any>}
 */
export function identityAttributes(property, now) {
  if (!property || !property.parcelId) return {};
  const j = property.jurisdiction ?? {};
  const meta = (/** @type {number} */ confidence, /** @type {any} */ extra = {}) => ({ tag: /** @type {const} */ ('measured'), source: PARCEL_SERVICE.credit, sourceUrl: PARCEL_SERVICE.url, retrievedAt: now, confidence, ...extra });
  /** @type {Record<string, any>} */
  const out = {};
  out.jurisdiction = sourced({ country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County',
    ...(j.unincorporated ? { unincorporated: true } : j.city ? { city: j.city } : {}), ...(j.postalCity ? { postalCity: j.postalCity } : {}) },
  meta(0.95, { method: j.unincorporated ? 'assessor record: tax-rate area outside every incorporated city (unincorporated Los Angeles County)'
    : `assessor record: tax-rate city ${j.city ?? 'not given'}${j.postalCity && j.city && j.postalCity !== j.city ? ` (postal city ${j.postalCity})` : ''}`,
  note: 'The city whose rules apply is the incorporated city on the assessor record, not the name in the mailing address.' }));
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
      note: 'Possible ADU or second unit: the county record does not say it is a permitted ADU. Confirm it.' });
    out.adu_area_sqft = sourced(sd.value.livingAreaSqft, { tag: 'estimated', source: PARCEL_SERVICE.credit, sourceUrl: PARCEL_SERVICE.url, retrievedAt: now, confidence: SECOND_DWELLING_CONFIDENCE, unit: 'sqft',
      method: `living area of the second improvement record (SQFTmain${sd.value.record})` });
    if (typeof sd.value.bedrooms === 'number' && sd.value.bedrooms >= 0) out.adu_bedrooms = sourced(sd.value.bedrooms, { tag: 'estimated', source: PARCEL_SERVICE.credit, sourceUrl: PARCEL_SERVICE.url, retrievedAt: now, confidence: SECOND_DWELLING_CONFIDENCE,
      method: `bedrooms of the second improvement record (Bedrooms${sd.value.record})` });
  }
  return out;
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
