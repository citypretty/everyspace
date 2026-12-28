// @ts-check
// One answer to "which property is this?" for an address, a parcel number or a point in Los Angeles County.
//
// This repository's own implementation of the shared property-identity contract (`property-identity/1`) agreed between Everyspace,
// City Pretty and StreetForge. The shared copy lives in a private repository and its sync only passes files marked public, so it is NOT
// copied here: the same contract is written again, with its own tests on fictional fixtures (core/tests/property-identity.test.mjs).
//
// resolveProperty({address?, parcel?, lat?, lng?, unit?}, {fetch, now}) -> {
//   schema, status, code, reason, property, candidates, candidateCount, confidence, notes, sources }
//   status 'matched'            exactly one assessor parcel, in the city or ZIP typed, whose site address is the address typed (or the parcel
//                               number given, or the one parcel containing the point given). Only then is `property` filled.
//          'needs_confirmation' anything less certain: `candidates` are what the visitor must choose from; `property` is null.
//          'not_found'          nothing to offer; `property` is null. There is NEVER a default location.
//          'outside_coverage'   outside Los Angeles County, the only county covered; `property` is null.
//
// One service is queried: the Los Angeles County Assessor parcel layer. No geocoder: the assessor's own site-address fields are searched,
// so the answer is the assessor's parcel, never a point on a street. Every value placed in a `where` clause is validated, never escaped.
// Pure apart from the injected fetch; the clock is injected (deps.now). Never throws.

import { parseStreet, streetLeftover, stripUnit, cleanUnit, unitsMatch, normalizeUnit, compareUnits, ringsToGeoJSON, text, pos, directionDiffers, hasDirection } from './parcel.js';
import { pointInPolygon, centroid, polygonAreaSqft } from './geometry.js';
import { callJson, qs, isoNow } from './providers/util.js';
import { summarizeImprovements, classifyRecord } from './providers/la-assessor.js';

export const SCHEMA = 'property-identity/1';

export const COVERAGE = Object.freeze({ county: 'Los Angeles County', countyFips: '06037', state: 'CA',
  // a box containing all of the county (islands included); outside it is certainly outside the county
  bbox: Object.freeze({ w: -118.95, s: 32.75, e: -117.64, n: 34.83 }) });

/** The parcel layer and its licence sentence, read on the county's terms page (2026-12-19, rendered in a browser). */
export const PARCEL_SERVICE = Object.freeze({
  id: 'la-county-assessor-parcels',
  name: 'Los Angeles County Assessor parcels (LA County Enterprise GIS)',
  url: 'https://public.gis.lacounty.gov/public/rest/services/LACounty_Cache/LACounty_Parcel/MapServer/0/query',
  terms: Object.freeze({
    quote: 'you are granted a license to copy, publish, distribute and/or transmit the Data, to adapt the Data and to exploit the Data for commercial and/or personal use',
    url: 'https://egis-lacounty.hub.arcgis.com/pages/terms-of-use',
    read: '2026-12-19',
    also: "The License does not grant you any right to use the Data in any way that suggests County's endorsement of your use.",
  }),
  credit: 'County of Los Angeles, Office of the Assessor, Assessor Parcel Data, via the County of Los Angeles Enterprise GIS',
});

const MAX_CANDIDATES = 12;
const POINT_NEAR_M = 30;
const POINT_AGREE_M = 40;
/** Living area at or under which a second dwelling record on a one- or two-home lot is flagged as a possible ADU (Everyspace planning threshold, not a legal test). */
export const SECOND_DWELLING_MAX_SQFT = 1200;
const OUT_FIELDS = 'AIN,APN,SitusHouseNo,SitusFraction,SitusDirection,SitusUnit,SitusStreet,SitusCity,SitusZIP,SitusFullAddress,TaxRateCity,UseCode,UseType,UseDescription,' +
  [1, 2, 3, 4, 5].map((i) => `YearBuilt${i},Units${i},Bedrooms${i},Bathrooms${i},SQFTmain${i}`).join(',') + ',CENTER_LAT,CENTER_LON,Shape.STArea()';

const STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));
const upper = (/** @type {any} */ s) => String(s ?? '').toUpperCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim();
const cityOfRecord = (/** @type {any} */ s) => upper(s).replace(/\s+CA$/, '').trim();
const title = (/** @type {string} */ s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

/**
 * A parcel number: '1234567890', '1234-567-890' or 'lac-ain:1234567890' -> the 10 digits, else null.
 * @param {any} v
 */
export function parseParcel(v) {
  const m = /^(?:lac-ain:)?(\d{4})-?(\d{3})-?(\d{3})$/i.exec(String(v ?? '').trim());
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}
/** @param {string} ain */
export const propertyKey = (ain) => `lac-ain:${ain}`;

/** Words after a street that name a part of the building or the street itself, never a city. */
const NOT_A_CITY = /^(?:APT|APARTMENT|UNIT|STE|SUITE|NO|NUMBER|NUM|SPC|SPACE|RM|ROOM|FLOOR|FL|BLDG|BUILDING|REAR|FRONT|UPPER|LOWER|HALF|AND|[A-Z])$/;
const PLACE_TAIL = /^(?:(?:[A-Za-z]{2}|California)(?:\s+\d{5}(?:-\d{4})?)?|\d{5}(?:-\d{4})?|USA|US|United States)$/i;

/**
 * An address typed with no comma between the street and the city ("100 Sample Ave Los Angeles", "100 SAMPLE AVE LOS ANGELES CA 90001",
 * "100 Sample Ave 90001"): the same address with its commas, its own words and spelling kept. Only when the street has a recognised street
 * type, so where it ends is known, and every word after it reads as a city, a state or a ZIP; otherwise null, and nothing is guessed. No word is
 * dropped: the parts go on to be checked against the county record like any typed address, so a wrong split can only end in a question.
 * "LA" with no other city word is Los Angeles (a Louisiana address would name its city); with a ZIP outside California it stays the state.
 * @param {string} line
 * @returns {string|null}
 */
export function withCommas(line) {
  const segs = String(line ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!segs.length || !segs.slice(1).every((x) => PLACE_TAIL.test(x))) return null; // a part of its own already names the city
  const words = segs[0].replace(/[.#]/g, ' ').split(/\s+/).filter(Boolean);
  const p = parseStreet(segs[0]);
  if (!p) return null;
  const tail = segs.slice(1);
  if (/^LA(?:\s+9\d{4}(?:-\d{4})?)?$/i.test(tail[0] ?? '') && words.length === 1 + (p.dir ? 1 : 0) + p.core.length + (p.suffix ? 1 : 0)) return [segs[0], tail[0].replace(/^LA/i, 'Los Angeles'), ...tail.slice(1)].join(', ');
  if (!p.suffix) return null;
  const rest = words.slice(1 + (p.dir ? 1 : 0) + p.core.length + 1);
  const street = words.slice(0, words.length - rest.length).join(' ');
  if (!rest.length) return null;
  let zip = null, state = null;
  if (!tail.length) {
    if (/^\d{5}(?:-\d{4})?$/.test(rest[rest.length - 1])) zip = rest.pop();
    const st = upper(rest[rest.length - 1]);
    if (st === 'CALIFORNIA' || STATES.has(st)) state = rest.pop();
  }
  if (!rest.length && upper(state) === 'LA' && (!zip || zip.startsWith('9'))) { rest.push('Los', 'Angeles'); state = null; }
  if (rest.length === 1 && upper(rest[0]) === 'LA') rest.splice(0, 1, 'Los', 'Angeles');
  if (!rest.length && !zip) return null;
  if (rest.length && (!rest.every((w) => /^[A-Za-z']+$/.test(w) && !NOT_A_CITY.test(upper(w))) || parseStreet(`1 X ${rest[0]}`)?.suffix)) return null;
  return [street, rest.join(' '), [state, zip].filter(Boolean).join(' '), ...tail].filter(Boolean).join(', ');
}

/**
 * Split typed text into validated parts. Never builds SQL.
 * @param {string} address
 */
export function parseTyped(address) {
  const bad = (/** @type {string} */ why) => ({ ok: /** @type {const} */ (false), why });
  const t = String(address ?? '').trim();
  if (!t) return bad('empty address');
  if (t.length > 200) return bad('address too long');
  const u = stripUnit(t);
  const parts = (withCommas(u.address) ?? u.address).split(',').map((s) => s.trim()).filter(Boolean);
  // a line with no comma that ends with a state or ZIP but has no street type: where the street ends cannot be told, so it is asked
  if (parts.length === 1 && /\b(?:[A-Z]{2}|CALIFORNIA)(?:\s+\d{5}(?:-\d{4})?)?$|\b\d{5}(?:-\d{4})?$/i.test(parts[0]) && !parseStreet(parts[0])?.suffix) {
    return bad('where the street name ends could not be told; put a comma before the city');
  }
  const p = parseStreet(parts[0]);
  if (!p) return bad('the address has no house number');
  if (!/^\d{1,6}$/.test(p.num)) return bad('house numbers with letters or fractions are not supported');
  if (!p.core.length || !p.core.every((w) => /^[A-Z0-9]+$/.test(w))) return bad('the street name may contain only letters, digits and spaces');
  // words after the street that are not part of it (a city typed without its comma) are refused, never dropped
  const left = streetLeftover(parts[0]);
  if (left.length) return bad(`"${left.join(' ')}" after the street name could not be read; put a comma before the city`);
  let state = null, zip = null, city = null;
  const rest = parts.slice(1);
  for (let i = rest.length - 1; i >= 0; i--) {
    let seg = upper(rest[i]);
    if (/^(USA|US|UNITED STATES)$/.test(seg)) continue;
    const z = /\b(\d{5})(?:-\d{4})?$/.exec(seg);
    if (z) { zip = zip ?? z[1]; seg = seg.slice(0, z.index).trim(); }
    if (!seg) continue;
    const st = /^(.*?)\s*\b(CALIFORNIA|[A-Z]{2})$/.exec(seg);
    // a state on its own is read as the state only when nothing but a ZIP or the country follows it ("…, CA, 90001" as the county writes it)
    if (st && (st[2] === 'CALIFORNIA' || STATES.has(st[2])) && state === null && city === null && (st[1] || rest.slice(i + 1).every((x) => /^(\d{5}(-\d{4})?|USA|US|UNITED STATES)$/i.test(x.trim())))) {
      state = st[2] === 'CALIFORNIA' ? 'CA' : st[2];
      seg = st[1].trim();
      if (!seg) continue;
    }
    if (city === null && /^[A-Z][A-Z ]*$/.test(seg)) { city = seg; break; }
  }
  return { ok: /** @type {const} */ (true), houseNo: p.num, dir: p.dir, core: p.core, suffix: p.suffix, street: p.core.join(' '), city, zip, state, unit: u.unit ? cleanUnit(u.unit) : null };
}

/** @param {{houseNo:string, dir:string|null, core:string[], suffix:string|null}} a @param {any} rec layer attributes */
function streetDiff(a, rec) {
  const r = parseStreet([text(rec.SitusHouseNo), text(rec.SitusDirection), text(rec.SitusStreet)].filter(Boolean).join(' '));
  if (!r || r.num !== a.houseNo) return ['number'];
  const sameCore = r.core.length === a.core.length && r.core.every((w, i) => w === a.core[i]);
  if (!sameCore) return ['street'];
  const d = [];
  if (a.suffix && r.suffix && a.suffix !== r.suffix) d.push('street type');
  if (a.dir && r.dir && a.dir !== r.dir) d.push('direction');
  return d;
}

/**
 * How the typed place differs from the record's. A typed city must be the record's postal city or its tax-rate city: a name the record
 * does not carry (a neighbourhood, a misspelling, a city elsewhere) is a difference to confirm, never read as a neighbourhood inside the ZIP.
 * @param {{city:string|null, zip:string|null}} a @param {any} rec
 */
function placeDiff(a, rec) {
  const d = [];
  const rz = String(rec.SitusZIP ?? '').slice(0, 5);
  if (a.zip && rz !== a.zip) d.push('zip');
  if (a.city) {
    const names = [cityOfRecord(rec.SitusCity), upper(rec.TaxRateCity)];
    if (!names.includes(a.city)) d.push('city');
  }
  return d;
}

/** Does a requested unit conflict with the record's unit? Only when both have one and they differ. @param {string|null} unit @param {any} rec */
const unitDiff = (unit, rec) => (unit && cleanUnit(rec.SitusUnit) && !unitsMatch(rec.SitusUnit, unit) ? ['unit'] : []);

const siteAddressOf = (/** @type {any} */ rec) => (text(rec.SitusFullAddress) ?? [text(rec.SitusHouseNo), text(rec.SitusDirection), text(rec.SitusStreet), text(rec.SitusUnit), text(rec.SitusCity), text(rec.SitusZIP)].filter(Boolean).join(' ')).replace(/\s+/g, ' ');
const ainOf = (/** @type {any} */ rec) => (typeof rec.AIN === 'number' ? String(rec.AIN) : text(rec.AIN));

/** @param {any} rec @param {string[]} differsBy @param {any} [extra] */
function candidate(rec, differsBy, extra = {}) {
  const ain = ainOf(rec);
  return { key: ain ? propertyKey(ain) : null, parcelId: ain, siteAddress: siteAddressOf(rec), unit: cleanUnit(rec.SitusUnit),
    city: upper(rec.TaxRateCity) === 'UNINCORPORATED' ? `${title(cityOfRecord(rec.SitusCity))} (unincorporated)` : title(upper(rec.TaxRateCity) || cityOfRecord(rec.SitusCity)),
    useDescription: text(rec.UseDescription), lat: Number(rec.CENTER_LAT) || null, lng: Number(rec.CENTER_LON) || null, differsBy, ...extra };
}

/** A point inside the outline: the centroid when inside, else the record's centre point when inside, else the inside point nearest the centroid on a grid. */
export function insidePoint(/** @type {any} */ outline, /** @type {any} */ rec = {}) {
  if (!outline) return null;
  try {
    const c = centroid(outline);
    if (c && pointInPolygon(c, outline)) return c;
    const r = { lat: Number(rec.CENTER_LAT), lng: Number(rec.CENTER_LON) };
    if (Number.isFinite(r.lat) && Number.isFinite(r.lng) && pointInPolygon(r, outline)) return r;
    const pts = (outline.type === 'MultiPolygon' ? outline.coordinates.flatMap((p) => p[0]) : outline.coordinates[0]);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const [w, e, s, n] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    let best = null, bestD = Infinity;
    for (let i = 1; i < 40; i++) for (let j = 1; j < 40; j++) {
      const p = { lng: w + ((e - w) * i) / 40, lat: s + ((n - s) * j) / 40 };
      if (!pointInPolygon(p, outline)) continue;
      const d = (p.lng - (c?.lng ?? 0)) ** 2 + (p.lat - (c?.lat ?? 0)) ** 2;
      if (d < bestD) { bestD = d; best = p; }
    }
    return best;
  } catch { return null; }
}

/**
 * The facts of one assessor record, each {value, status, source, field, note?}. Units, bedrooms and living area are the SUM of the five
 * improvement records; year built is the year of the largest. 0, '0000' and blank are "not on file" (null), never 0.
 * @param {any} rec
 */
export function characteristicsOf(rec) {
  const imp = summarizeImprovements(rec);
  const cls = classifyRecord(rec);
  const src = PARCEL_SERVICE.credit;
  const fact = (/** @type {any} */ v, /** @type {string} */ field, /** @type {string|undefined} */ note) => ({ value: v ?? null, status: v === null || v === undefined ? 'not on file' : 'on file', source: src, field, ...(note ? { note } : {}) });
  const sumNote = (/** @type {{records:number}} */ s) => (s.records > 1 ? `Sum of ${s.records} improvement records.` : undefined);
  // a second, smaller living-area record on a one- or two-home lot: a possible ADU or second unit (the record never says "ADU")
  const recs = [1, 2, 3, 4, 5].map((i) => ({ i, sqft: pos(rec[`SQFTmain${i}`]), year: pos(rec[`YearBuilt${i}`]), units: pos(rec[`Units${i}`]), beds: pos(rec[`Bedrooms${i}`]) })).filter((r) => r.sqft !== null);
  const totalUnits = imp.units.value;
  let second = null;
  if (recs.length >= 2 && (totalUnits === null || totalUnits <= 2) && (cls.kind === 'single_family' || cls.kind === 'multi_family')) {
    const sorted = [...recs].sort((x, y) => /** @type {number} */ (y.sqft) - /** @type {number} */ (x.sqft));
    const small = sorted.slice(1).find((r) => /** @type {number} */ (r.sqft) <= SECOND_DWELLING_MAX_SQFT);
    if (small) second = { livingAreaSqft: small.sqft, bedrooms: small.beds, yearBuilt: small.year !== null && small.year >= 1000 && small.year <= 9999 ? small.year : null, record: small.i, mainSqft: sorted[0].sqft };
  }
  return {
    useType: { value: cls.kind === 'unknown' ? null : cls.kind, status: cls.kind === 'unknown' ? 'not on file' : 'on file', description: text(rec.UseDescription), code: text(rec.UseCode), source: src, field: 'UseCode / UseType / UseDescription' },
    units: cls.kind === 'condo' ? fact(1, 'condominium unit record', 'One condominium unit (its own parcel).') : fact(totalUnits, 'Units1..5', sumNote(imp.units)),
    bedrooms: fact(imp.beds.value, 'Bedrooms1..5', sumNote(imp.beds)),
    bathrooms: fact(imp.baths.value, 'Bathrooms1..5', sumNote(imp.baths)),
    livingAreaSqft: fact(imp.sqft.value, 'SQFTmain1..5', sumNote(imp.sqft)),
    lotAreaSqft: fact(pos(rec['Shape.STArea()']) !== null ? Math.round(/** @type {number} */ (pos(rec['Shape.STArea()']))) : null, 'Shape.STArea()', "The county's stored outline area, not the deeded lot size."),
    yearBuilt: fact(imp.year.value, `YearBuilt${imp.year.slot || 1}`),
    improvementRecords: recs.length,
    secondDwelling: second
      ? { value: second, status: 'on file', source: src, field: `SQFTmain${second.record}`, reliability: 'possible',
        note: `The county record lists a second living-area record of ${second.livingAreaSqft.toLocaleString('en-US')} sq ft${second.yearBuilt ? ` (built ${second.yearBuilt})` : ''} beside a main one of ${second.mainSqft?.toLocaleString('en-US')} sq ft. The record does not say whether it is a permitted ADU, a guest house or the second home of a duplex; the owner must confirm.` }
      : { value: null, status: 'not on file', source: src, field: 'SQFTmain1..5', note: recs.length >= 2 ? 'Several living-area records, none small enough to read as a second dwelling.' : 'One living-area record or none: no second dwelling on file (an unrecorded or new ADU would not show).' },
  };
}

/** The jurisdiction from the record: the tax-rate city decides which city's rules apply, not the postal city. @param {any} rec */
export function jurisdictionOf(rec) {
  const trc = upper(rec.TaxRateCity);
  const uninc = trc === 'UNINCORPORATED';
  return { city: !trc || uninc ? null : title(trc), unincorporated: uninc, postalCity: title(cityOfRecord(rec.SitusCity)) || null, zip: String(rec.SitusZIP ?? '').slice(0, 5) || null,
    county: COVERAGE.county, countyFips: COVERAGE.countyFips, state: 'CA', basis: 'TaxRateCity on the assessor record (the incorporated city whose taxes apply), not the postal city' };
}

/**
 * Is a typed place (a complete ZIP, or a complete city name) in the area covered? Asked before any address suggestion is offered, so
 * an address in another county says so instead of offering a same-numbered street inside Los Angeles County (baseline rerun D2).
 * Returns {inside:false, reason} only when the parcel layer has no parcel with that ZIP or city; {inside:true} when it has; null when
 * nothing complete was typed or the service did not answer (nothing is said then).
 * @param {{zip?:string|null, city?:string|null}} place @param {{fetch?:any, now?:string, timeoutMs?:number}} deps
 * @returns {Promise<{inside:boolean, reason?:string}|null>}
 */
export async function placeInCoverage(place, deps = {}) {
  const zip = /^\d{5}$/.test(String(place?.zip ?? '')) ? String(place.zip) : null;
  const city = place?.city && /^[A-Z][A-Z ]{1,40}$/.test(upper(place.city)) ? upper(place.city) : null;
  if (!zip && !city) return null;
  const where = zip ? `SitusZIP LIKE '${zip}%'` : `SitusCity LIKE '${city} %' OR SitusCity='${city}' OR TaxRateCity='${city}'`;
  // outFields is ignored by a count; it is sent so the request has the same shape as every other identity request
  const url = `${PARCEL_SERVICE.url}?${qs({ where, returnCountOnly: 'true', outFields: OUT_FIELDS, f: 'json' })}`;
  try {
    const r = await callJson(url, { ...deps, fetch: deps.fetch });
    if (!r.ok || r.json?.error || !Number.isFinite(Number(r.json?.count))) return null;
    if (Number(r.json.count) > 0) return { inside: true };
    return { inside: false, reason: zip ? `No Los Angeles County parcel has the ZIP ${zip}: it is outside the area covered (Los Angeles County only), so no address is suggested.`
      : `${title(city)} is not a place name on any Los Angeles County parcel: it is outside the area covered (Los Angeles County only), so no address is suggested.` };
  } catch { return null; }
}

/**
 * @param {{address?:string, parcel?:string, lat?:number, lng?:number, unit?:string}|string} input
 * @param {{fetch?:Function, now?:string, timeoutMs?:number}} deps
 */
export async function resolveProperty(input, deps = {}) {
  const at = isoNow(deps?.now);
  /** @type {any[]} */ const sources = [];
  /** @type {string[]} */ const notes = [];
  const q = typeof input === 'string' ? { address: input } : (input ?? {});
  const out = (/** @type {string} */ status, /** @type {string} */ code, /** @type {string} */ reason, /** @type {any} */ extra = {}) => ({
    schema: SCHEMA, status, code, reason, property: null, candidates: [], candidateCount: 0,
    confidence: status === 'matched' ? { level: 'high', why: 'one assessor parcel at exactly this address' } : { level: status === 'needs_confirmation' ? 'low' : 'none', why: reason },
    notes, sources, ...extra });
  try {
    /** One query to the layer; recorded in sources. @param {Record<string,string>} params @param {string} purpose */
    const ask = async (params, purpose) => {
      const url = `${PARCEL_SERVICE.url}?${qs({ ...params, f: 'json' })}`;
      const r = await callJson(url, { ...deps, fetch: deps.fetch });
      const ok = r.ok && !r.json?.error;
      sources.push({ id: PARCEL_SERVICE.id, name: PARCEL_SERVICE.name, purpose, url, retrievedAt: at, ok, terms: { quote: PARCEL_SERVICE.terms.quote, url: PARCEL_SERVICE.terms.url, read: PARCEL_SERVICE.terms.read }, credit: PARCEL_SERVICE.credit });
      if (!ok) return { ok: false, reason: r.ok ? `service error: ${r.json.error?.message ?? 'unknown'}` : r.reason };
      return { ok: true, json: r.json };
    };
    const rows = (/** @type {any} */ j) => (Array.isArray(j?.features) ? j.features.filter((f) => f?.attributes) : []);
    /**
     * Does the point given agree with this parcel? Inside its outline: yes. Inside ANOTHER parcel: no (that parcel is returned as a
     * candidate). On no parcel (a street, a geocoder's street point): yes only within POINT_AGREE_M of the outline.
     * @param {{lat:number,lng:number}} p @param {any} outline @param {string|null} ain
     * @returns {Promise<{ok:boolean, others:any[]}>}
     */
    const pointAgrees = async (p, outline, ain) => {
      if (outline && pointInPolygon(p, outline)) return { ok: true, others: [] };
      const under = await ask({ geometry: `${p.lng},${p.lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: OUT_FIELDS, returnGeometry: 'false' }, 'the parcel under the point given');
      const others = under.ok ? rows(under.json).filter((x) => ainOf(x.attributes) !== ain).map((x) => candidate(x.attributes, ['given as point'])) : [];
      if (others.length) return { ok: false, others };
      return { ok: Boolean(under.ok && outline && nearOutline(p, outline)), others: [] };
    };
    const byAin = async (/** @type {string} */ ain, /** @type {string} */ purpose) => ask({ where: `AIN='${ain}'`, outFields: OUT_FIELDS, returnGeometry: 'true', outSR: '4326' }, purpose);
    /** Build the matched answer from one feature with geometry. @param {any} f @param {string} why */
    const matched = (f, why, extra = {}) => {
      const rec = f.attributes;
      const outline = ringsToGeoJSON(f.geometry?.rings ?? []);
      const pt = insidePoint(outline, rec);
      const ain = /** @type {string} */ (ainOf(rec));
      const c = characteristicsOf(rec);
      if (c.secondDwelling.value) notes.push(c.secondDwelling.note);
      return out('matched', 'matched', why, { property: {
        key: propertyKey(ain), parcelId: ain, parcelIdSystem: 'lac-ain', apn: text(rec.APN) ?? `${ain.slice(0, 4)}-${ain.slice(4, 7)}-${ain.slice(7)}`,
        siteAddress: siteAddressOf(rec), unit: cleanUnit(rec.SitusUnit), lat: pt?.lat ?? null, lng: pt?.lng ?? null,
        jurisdiction: jurisdictionOf(rec), characteristics: c, outline,
        outlineAreaSqft: outline ? Math.round(polygonAreaSqft(outline)) : null,
      }, ...extra });
    };
    const parcel = q.parcel !== undefined && q.parcel !== null && q.parcel !== '' ? parseParcel(q.parcel) : null;
    if (q.parcel && !parcel) return out('not_found', 'bad_query', 'The parcel number is not a Los Angeles County parcel number (10 digits).');
    const hasPoint = Number.isFinite(q.lat) && Number.isFinite(q.lng);
    const pt = hasPoint ? { lat: /** @type {number} */ (q.lat), lng: /** @type {number} */ (q.lng) } : null;
    if (pt) {
      const b = COVERAGE.bbox;
      if (pt.lng < b.w || pt.lng > b.e || pt.lat < b.s || pt.lat > b.n) return out('outside_coverage', 'outside_coverage', 'The point is outside Los Angeles County, the only county covered today.');
    }
    const typed = q.address ? parseTyped(q.address) : null;
    if (typed && !typed.ok && parcel) {
      // a parcel number with an address that cannot be read: the parcel is shown, but it is not opened until the visitor says it is theirs
      const r = await byAin(parcel, 'open the parcel number given');
      if (!r.ok) return out('not_found', 'service_error', `The county parcel service did not answer (${r.reason}). Nothing is assumed.`);
      const f = rows(r.json)[0];
      if (!f) return out('not_found', 'no_such_parcel', `No Los Angeles County parcel has the number ${parcel}.`);
      return out('needs_confirmation', 'inputs_disagree', `The address given could not be read (${typed.why}), so it could not be checked against the parcel number ${parcel}, which is at ${siteAddressOf(f.attributes)}. Is this your property?`,
        { candidates: [candidate(f.attributes, ['given as parcel number', 'address not read'])], candidateCount: 1 });
    }
    if (typed && !typed.ok) return out('not_found', 'bad_query', `The address could not be read: ${typed.why}.`);
    const T = typed && typed.ok ? typed : null;
    if (T && T.state && T.state !== 'CA') return out('outside_coverage', 'outside_coverage', `The address is in ${T.state}; only Los Angeles County is covered today.`);
    const unit = q.unit ? cleanUnit(q.unit) : T?.unit ?? null;

    // --- a parcel number ----------------------------------------------------------------------------------------------
    // Every identifier given must agree: the parcel's own address (street, place, unit) and the point. Any disagreement asks; neither
    // the parcel nor another one is chosen silently.
    if (parcel) {
      const r = await byAin(parcel, 'open the parcel number given');
      if (!r.ok) return out('not_found', 'service_error', `The county parcel service did not answer (${r.reason}). Nothing is assumed.`);
      const f = rows(r.json)[0];
      if (!f) return out('not_found', 'no_such_parcel', `No Los Angeles County parcel has the number ${parcel}.`);
      const outline = ringsToGeoJSON(f.geometry?.rings ?? []);
      const pa = pt ? await pointAgrees(pt, outline, parcel) : { ok: true, others: [] };
      const ptD = pa.ok ? [] : ['point'];
      const uD = unitDiff(unit, f.attributes);
      const sd = T ? streetDiff(T, f.attributes) : [];
      const pd = T ? placeDiff(T, f.attributes) : [];
      const why = T ? 'the parcel number given, at the address given' : 'the parcel number given';
      if (!ptD.length && !uD.length && !sd.length && !pd.length) {
        if (unit && !cleanUnit(f.attributes.SitusUnit)) notes.push(`Unit ${unit} is not a separate parcel: the parcel is the whole building. Say whether you own the whole property or one unit.`);
        return matched(f, why);
      }
      /** @type {any[]} */
      let others = [];
      if (T && (sd.length || pd.length || uD.length)) {
        const alt = await resolveProperty({ address: q.address, ...(q.unit ? { unit: q.unit } : {}) }, deps);
        sources.push(...alt.sources);
        others = alt.property ? [{ key: alt.property.key, parcelId: alt.property.parcelId, siteAddress: alt.property.siteAddress, unit: alt.property.unit, city: alt.property.jurisdiction.city ?? alt.property.jurisdiction.postalCity, useDescription: alt.property.characteristics.useType.description, lat: alt.property.lat, lng: alt.property.lng, differsBy: ['given as address'] }] : alt.candidates;
      }
      others.push(...pa.others);
      const cands = dedupe([candidate(f.attributes, ['given as parcel number', ...sd, ...pd, ...uD, ...ptD]), ...others]);
      const what = [...(sd.length || pd.length ? ['the address given'] : []), ...(uD.length ? [`unit ${unit}`] : []), ...(ptD.length ? ['the point given'] : [])].join(' or ');
      return out('needs_confirmation', 'inputs_disagree', `The parcel number ${parcel} is at ${siteAddressOf(f.attributes)}, which does not agree with ${what}. Which property did you mean?`, { candidates: cands.slice(0, MAX_CANDIDATES), candidateCount: cands.length });
    }

    // --- a point alone ------------------------------------------------------------------------------------------------
    if (pt && !T) {
      const r = await ask({ geometry: `${pt.lng},${pt.lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: OUT_FIELDS, returnGeometry: 'true', outSR: '4326' }, 'the parcel under the point');
      if (!r.ok) return out('not_found', 'service_error', `The county parcel service did not answer (${r.reason}). Nothing is assumed.`);
      const fs = rows(r.json);
      if (fs.length === 1) return matched(fs[0], 'the one parcel containing the point given');
      const near = await ask({ geometry: `${pt.lng},${pt.lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', distance: String(POINT_NEAR_M), units: 'esriSRUnit_Meter', outFields: OUT_FIELDS, returnGeometry: 'false' }, `parcels within ${POINT_NEAR_M} m of the point`);
      const cands = near.ok ? rows(near.json).map((x) => candidate(x.attributes, [fs.length > 1 ? 'under the point' : 'point not inside'])) : [];
      if (!cands.length) return out('not_found', 'no_parcel_near_point', `No parcel is within ${POINT_NEAR_M} m of the point; it may be outside the county.`);
      return out('needs_confirmation', 'point_not_in_parcel', 'The point is not inside one parcel. None of the nearby parcels is assumed.', { candidates: cands.slice(0, MAX_CANDIDATES), candidateCount: cands.length });
    }
    if (!T) return out('not_found', 'bad_query', 'Give an address, a parcel number or a point.');

    // --- an address -----------------------------------------------------------------------------------------------------
    const r = await ask({ where: `SitusHouseNo='${T.houseNo}' AND SitusStreet LIKE '${T.street}%'`, outFields: OUT_FIELDS, returnGeometry: 'false', resultRecordCount: '1000' }, 'parcels with this house number and street');
    if (!r.ok) return out('not_found', 'service_error', `The county parcel service did not answer (${r.reason}). Nothing is assumed.`);
    // a direction added or changed is a near match ("100 Main St" / "100 N Main St"): kept here, and asked about below, never opened as is
    const line = withCommas(String(q.address)) ?? String(q.address), recLine = (/** @type {any} */ a) => [text(a.SitusHouseNo), text(a.SitusDirection), text(a.SitusStreet)].filter(Boolean).join(' ');
    const turned = (/** @type {any} */ a) => directionDiffers(line, recLine(a));
    const near1 = rows(r.json).map((f) => f.attributes).filter((a) => !streetDiff(T, a).filter((d) => d !== 'direction').length);
    const sameStreet = hasDirection(line) && near1.some((a) => !turned(a)) ? near1.filter((a) => !turned(a)) : near1;
    const askDirection = (/** @type {any} */ a) => out('needs_confirmation', 'direction_differs', `The county record has this address as ${siteAddressOf(a)}: the direction (N, S, E or W) is not as typed. It is never assumed: choose it if it is yours, or type the address that way.`, { candidates: [candidate(a, ['direction'])], candidateCount: 1 });
    // is the typed place in the county at all? (only asked when it decides the answer)
    const countWhere = async (/** @type {string} */ where, /** @type {string} */ purpose) => { const c = await ask({ where, returnCountOnly: 'true' }, purpose); return c.ok ? Number(c.json?.count ?? 0) : null; };
    const placeOutside = async () => {
      if (T.zip && (await countWhere(`SitusZIP LIKE '${T.zip}%'`, 'is the ZIP in the county?')) === 0) return `No Los Angeles County parcel has the ZIP ${T.zip}: the address is outside the area covered (Los Angeles County only).`;
      if (!T.zip && T.city && (await countWhere(`SitusCity LIKE '${T.city}%' OR TaxRateCity='${T.city}'`, 'is the city in the county?')) === 0) return `No Los Angeles County parcel has the city name ${title(T.city)} (or it is misspelt): the address is outside the area covered (Los Angeles County only).`;
      return null;
    };
    // a place name the record does not carry (a neighbourhood name, a city elsewhere) is never read as being inside the ZIP: it is asked
    const placeOk = (/** @type {any} */ a) => !placeDiff(T, a).length;
    if (!sameStreet.length) {
      const away = await placeOutside();
      if (away) return out('outside_coverage', 'outside_coverage', away);
      if (!T.zip && !T.city) return out('not_found', 'no_such_address', `No Los Angeles County parcel has the address ${T.houseNo} ${T.street}.`);
      // the nearest numbers on the same street, in the city or ZIP typed; none is chosen
      const where = `SitusStreet LIKE '${T.street}%' AND ${T.zip ? `SitusZIP LIKE '${T.zip}%'` : `(SitusCity LIKE '${T.city}%' OR TaxRateCity='${T.city}')`}`;
      const nr = await ask({ where, outFields: OUT_FIELDS, returnGeometry: 'false', resultRecordCount: '1000' }, 'nearest house numbers on the street');
      const near = nr.ok ? rows(nr.json).map((f) => f.attributes).filter((a) => { const d = streetDiff({ ...T, houseNo: String(a.SitusHouseNo ?? '').trim() }, a); return !d.length; }) : [];
      const seen = new Set();
      const list = near.sort((a, b) => Math.abs(Number(a.SitusHouseNo) - Number(T.houseNo)) - Math.abs(Number(b.SitusHouseNo) - Number(T.houseNo)))
        .filter((a) => { const k = ainOf(a); if (seen.has(k)) return false; seen.add(k); return true; }).map((a) => candidate(a, ['number']));
      if (!list.length) return out('not_found', 'no_such_address', `No Los Angeles County parcel has the address ${T.houseNo} ${T.street}${T.zip ? ` in ${T.zip}` : T.city ? ` in ${title(T.city)}` : ''}.`);
      return out('needs_confirmation', 'number_not_found', `No parcel has the number ${T.houseNo} on ${T.street}; these are the nearest numbers on that street. None is assumed.`, { candidates: list.slice(0, MAX_CANDIDATES), candidateCount: list.length });
    }
    const placed = sameStreet.filter(placeOk);
    if (!T.zip && !T.city) {
      const cands = sameStreet.map((a) => candidate(a, ['city not typed']));
      return out('needs_confirmation', sameStreet.length > 1 ? 'several_parcels' : 'no_city_typed', 'No city or ZIP was typed, so the same address elsewhere cannot be ruled out. Which one is yours?', { candidates: dedupe(cands).slice(0, MAX_CANDIDATES), candidateCount: dedupe(cands).length });
    }
    if (!placed.length) {
      const away = await placeOutside();
      if (away) return out('outside_coverage', 'outside_coverage', away);
      const cands = dedupe(sameStreet.map((a) => candidate(a, placeDiff(T, a))));
      const typedPlace = [T.city ? title(T.city) : null, T.zip].filter(Boolean).join(' ');
      return out('needs_confirmation', 'different_city', `That address was found only with another place on the county record than the one typed (${typedPlace} typed; on record: ${cands.slice(0, 3).map((c) => [c.city, c.siteAddress.match(/\b\d{5}$/)?.[0]].filter(Boolean).join(' ')).join(', ')}). It is never assumed: choose one if it is yours, or check the address.`, { candidates: cands.slice(0, MAX_CANDIDATES), candidateCount: cands.length });
    }
    const ains = [...new Set(placed.map(ainOf))];
    const open = async (/** @type {string} */ ain, /** @type {string} */ why) => {
      const g = await byAin(ain, 'the outline of the matched parcel');
      const f = g.ok ? rows(g.json)[0] : null;
      if (!f) return out('not_found', 'service_error', `The county parcel service did not return the outline of parcel ${ain}. Nothing is assumed.`);
      if (pt) {
        const pa = await pointAgrees(pt, ringsToGeoJSON(f.geometry?.rings ?? []), ain);
        if (!pa.ok) {
          const cands = dedupe([candidate(f.attributes, ['given as address']), ...pa.others]);
          return out('needs_confirmation', 'inputs_disagree', 'The point given is not on the parcel at the address given. Which property did you mean?', { candidates: cands, candidateCount: cands.length });
        }
      }
      return matched(f, why);
    };
    if (ains.length === 1) {
      const rec = placed[0];
      // a condominium unit record for ANOTHER unit is never this unit
      if (unitDiff(unit, rec).length) {
        const c = candidate(rec, ['unit']);
        return out('needs_confirmation', 'unit_not_found', `No unit ${unit} is on file at this address; the only record here is unit ${c.unit}. It is never assumed: choose it if it is yours, or check the unit.`, { candidates: [c], candidateCount: 1 });
      }
      if (turned(rec)) return askDirection(rec);
      if (unit && !cleanUnit(rec.SitusUnit)) notes.push(`Unit ${unit} is not a separate parcel: the parcel is the whole building. Say whether you own the whole property or one unit.`);
      return open(/** @type {string} */ (ains[0]), 'one assessor parcel at exactly this address');
    }
    const unitRecs = placed.filter((a) => cleanUnit(a.SitusUnit));
    if (unitRecs.length >= 2 && unitRecs.length >= placed.length - 1) {
      if (unit) {
        const hit = unitRecs.filter((a) => unitsMatch(a.SitusUnit, unit));
        if (hit.length === 1) return turned(hit[0]) ? askDirection(hit[0]) : open(/** @type {string} */ (ainOf(hit[0])), `the condominium unit record for unit ${unit}`);
      }
      const cands = dedupe(unitRecs.sort((a, b) => compareUnits(a.SitusUnit, b.SitusUnit)).map((a) => candidate(a, ['unit'])));
      return out('needs_confirmation', unit ? 'unit_not_found' : 'several_units',
        unit ? `No single unit ${unit} among the ${cands.length} condominium units at this address; pick yours.` : `${cands.length} condominium units share this address; say which unit is yours, or that you own the whole building.`,
        { candidates: cands, candidateCount: cands.length });
    }
    const cands = dedupe(placed.map((a) => candidate(a, ['several at this address'])));
    return out('needs_confirmation', 'several_parcels', `${cands.length} parcels have this address; none is assumed. Which one is yours?`, { candidates: cands.slice(0, MAX_CANDIDATES), candidateCount: cands.length });
  } catch (e) {
    return out('not_found', 'service_error', `The lookup failed (${e instanceof Error ? e.message : String(e)}). Nothing is assumed.`);
  }
}

/** @param {any[]} cands */
function dedupe(cands) { const s = new Set(); return cands.filter((c) => (s.has(c.parcelId) ? false : (s.add(c.parcelId), true))); }

/** Is the point inside the outline or within POINT_AGREE_M of one of its corners? @param {{lat:number,lng:number}} p @param {any} outline */
function nearOutline(p, outline) {
  if (pointInPolygon(p, outline)) return true;
  const pts = outline.type === 'MultiPolygon' ? outline.coordinates.flatMap((x) => x[0]) : outline.coordinates[0];
  const k = Math.cos((p.lat * Math.PI) / 180);
  return pts.some((/** @type {number[]} */ c) => Math.hypot((c[0] - p.lng) * 111320 * k, (c[1] - p.lat) * 110540) <= POINT_AGREE_M);
}

export { normalizeUnit };

/**
 * The assessor's site address written for people: "100 N SAMPLE AVE UNIT 2 LOS ANGELES CA 90001" -> "100 N Sample Ave Unit 2, Los Angeles, CA 90001".
 * Uses the property's own parts (street line, unit, postal city, ZIP); never invents a part.
 * @param {any} property the resolver's matched property
 */
export function displayAddress(property) {
  if (!property) return '';
  const site = String(property.siteAddress ?? '').replace(/\s+/g, ' ').trim();
  const j = property.jurisdiction ?? {};
  const city = j.postalCity ? j.postalCity.toUpperCase() : null;
  let line = site;
  if (j.zip && line.endsWith(j.zip)) line = line.slice(0, -j.zip.length).trim();
  if (line.endsWith(' CA')) line = line.slice(0, -3).trim();
  if (city && line.endsWith(` ${city}`)) line = line.slice(0, -city.length - 1).trim();
  const t = (/** @type {string} */ s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_m, n, x) => n + x.toLowerCase()).replace(/\b([NSEW])\b/g, (m) => m.toUpperCase());
  return [t(line), j.postalCity ?? null, ['CA', j.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}
