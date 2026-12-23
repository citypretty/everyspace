// @ts-check
// Units, addresses, de-duplication, coordinate sanity and impossible-value checks. Browser-safe.
// Address parsing reuses core/parcel.js (parseAddress, unit rules) so the kit and the providers agree.
import { parseAddress, unitsMatch } from '../parcel.js';

export const SQFT_PER_M2 = 1 / 0.09290304; // exact: 1 ft = 0.3048 m
const finite = (/** @type {any} */ v) => { const n = typeof v === 'string' && v.trim() ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };
export const sqftToM2 = (/** @type {any} */ v) => { const n = finite(v); return n === null ? null : n * 0.09290304; };
export const m2ToSqft = (/** @type {any} */ v) => { const n = finite(v); return n === null ? null : n * SQFT_PER_M2; };

/** Upper-case parts of a US address: {houseNo, street, direction, unit, zip, city, state}; null when absent. */
export function normalizeAddress(/** @type {string} */ address) {
  const p = parseAddress(String(address ?? ''));
  return { houseNo: p.houseNumber, direction: p.direction, street: p.street, unit: p.unit, zip: p.zip, city: p.city ? p.city.toUpperCase() : null, state: p.state };
}

/**
 * Same place? House number and street must be present and equal. Direction, unit and ZIP conflict when both sides have one and
 * they differ; a unit on one side only is `building` level (same building, not proven same unit).
 * @param {string} a @param {string} b
 * @returns {{match:boolean, level:'exact'|'building'|'none', reasons:string[]}}
 */
export function matchAddress(a, b) {
  const x = normalizeAddress(a), y = normalizeAddress(b);
  const reasons = [];
  if (!x.houseNo || !y.houseNo || x.houseNo !== y.houseNo) reasons.push('house number');
  if (!x.street || !y.street || x.street !== y.street) reasons.push('street');
  if (x.direction && y.direction && x.direction !== y.direction) reasons.push('direction');
  if (x.zip && y.zip && x.zip !== y.zip) reasons.push('zip');
  if (x.unit && y.unit && !unitsMatch(x.unit, y.unit)) reasons.push('unit');
  if (reasons.length) return { match: false, level: 'none', reasons };
  if (Boolean(x.unit) !== Boolean(y.unit)) return { match: true, level: 'building', reasons: ['unit on one side only'] };
  return { match: true, level: 'exact', reasons: [] };
}

/** Keep the first row per key; rows with no key (null) are all kept. @template T @param {T[]} rows @param {(r:T)=>(string|null|undefined)} keyOf */
export function dedupe(rows, keyOf) {
  const seen = new Set();
  const out = [];
  let removed = 0;
  for (const r of rows) {
    const k = keyOf(r);
    if (k !== null && k !== undefined) {
      if (seen.has(k)) { removed++; continue; }
      seen.add(k);
    }
    out.push(r);
  }
  return { rows: out, removed };
}

/** [minLon, minLat, maxLon, maxLat] */
export const LA_COUNTY_BBOX = [-118.95, 32.75, -117.64, 34.83];

/** @param {{lat:any, lon?:any, lng?:any}} p @param {number[]|null} [bbox] */
export function checkCoordinate(p, bbox = null) {
  const lat = finite(p?.lat), lon = finite(p?.lon ?? p?.lng);
  if (lat === null || lon === null) return { ok: false, problem: 'missing' };
  if (lat === 0 && lon === 0) return { ok: false, problem: 'null_island' };
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return { ok: false, problem: Math.abs(lon) <= 90 && Math.abs(lat) <= 180 ? 'swapped' : 'out_of_range' };
  if (bbox) {
    const inside = (/** @type {number} */ x, /** @type {number} */ y) => x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3];
    if (!inside(lon, lat)) return { ok: false, problem: inside(lat, lon) ? 'swapped' : 'outside_bbox' };
  }
  return { ok: true, problem: null };
}

/**
 * Null out impossible values and say which. Missing values stay null, without an issue unless `required`.
 * @param {Record<string,any>[]} rows @param {Record<string,{min?:number,max?:number,integer?:boolean,required?:boolean}>} rules
 */
export function validateValues(rows, rules) {
  /** @type {{row:number, field:string, value:any, problem:string}[]} */ const issues = [];
  const out = rows.map((row, i) => {
    const r = { ...row };
    for (const [field, rule] of Object.entries(rules)) {
      const raw = r[field];
      if (raw === undefined || raw === null || raw === '') {
        r[field] = null;
        if (rule.required) issues.push({ row: i, field, value: null, problem: 'missing' });
        continue;
      }
      const n = finite(raw);
      const problem = n === null ? 'not a number' : rule.min !== undefined && n < rule.min ? `below ${rule.min}`
        : rule.max !== undefined && n > rule.max ? `above ${rule.max}` : rule.integer && !Number.isInteger(n) ? 'not a whole number' : null;
      r[field] = problem ? null : n;
      if (problem) issues.push({ row: i, field, value: raw, problem });
    }
    return r;
  });
  return { rows: out, issues };
}
