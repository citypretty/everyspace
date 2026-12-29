// @ts-check
// An address outside Los Angeles County that the page's own address search does not hold: asked once of the US Census Bureau geocoder.
// Its answers carry no Access-Control-Allow-Origin header, so a browser cannot fetch them; it documents a JSONP output instead (a script that
// calls one function with the answer), checked live 2026-12-29 on public buildings in three states: application/javascript, about 0.4 s, and an
// empty list when there is no match. The host serves no robots.txt (404). The point is interpolated along a street's range of house numbers:
// it is NOT on the roof, so it never picks a building. The nearest outlines are shown and the owner chooses.
// Nothing is guessed: any doubt gives null, and the page then does what it did before.
import { normalizeWords } from './parcel.js';
import { STATE_ABBR } from './providers/photon-address.js';
import { countyAt } from './providers/county-lookup.js';
import { overtureBuildings } from './providers/overture-buildings.js';
import { centroid, distanceM, pointInPolygon } from './geometry.js';

export const CENSUS_URL = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
export const CENSUS_LABEL = 'Address matched by the US Census Bureau geocoder — the map point is placed along the street, so check the building outlined is yours.';
export const TIMEOUT_MS = 6000;
/** Outlines are offered this far from the point; at most MAX_BUILDINGS, none smaller than MIN_SQFT (sheds). */
export const RADIUS_M = 60;
export const MAX_BUILDINGS = 8;
export const MIN_SQFT = 300;

const STATES = new Set(Object.values(STATE_ABBR));
/** Street words the Census Bureau shortens and core/parcel.js does not: both sides are written the short way before they are compared. */
const SHORT = /** @type {Record<string,string>} */ ({ NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW', BEND: 'BND', CANYON: 'CYN', COVE: 'CV', CREEK: 'CRK', CROSSING: 'XING', GLEN: 'GLN', GROVE: 'GRV',
  HEIGHTS: 'HTS', HILL: 'HL', HILLS: 'HLS', HOLLOW: 'HOLW', KNOLL: 'KNL', LAKE: 'LK', MANOR: 'MNR', MEADOWS: 'MDWS', POINT: 'PT', RIDGE: 'RDG', TRACE: 'TRCE', VALLEY: 'VLY', VIEW: 'VW', VILLAGE: 'VLG', VISTA: 'VIS' });
const streetWords = (/** @type {string} */ line) => normalizeWords(line).map((w) => (Object.hasOwn(SHORT, w) ? SHORT[w] : w)).join(' ');
const cityWords = (/** @type {string} */ c) => c.toUpperCase().replace(/[^A-Z]+/g, ' ').trim().replace(/^SAINT /, 'ST ').replace(/^FORT /, 'FT ').replace(/^MOUNT /, 'MT ');

/**
 * What was typed, or null when it cannot be checked against an answer: a street line with a house number, then a city or a ZIP.
 * @param {string} typed the address without its unit
 * @returns {{street:string, city:string|null, state:string|null, zip:string|null}|null}
 */
export function readTyped(typed) {
  const t = String(typed ?? '').replace(/\s+/g, ' ').trim();
  if (t.length > 200 || !/^\d{1,6}[A-Za-z]? [\w .,'&/-]+$/.test(t)) return null;
  const [line, ...parts] = t.split(',').map((x) => x.trim()).filter(Boolean);
  if (/^[A-Za-z]{2}(?: \d{5}(?:-\d{4})?)?$/.test(parts.at(-1) ?? '') && !STATES.has(/** @type {string} */ (parts.at(-1)).slice(0, 2).toUpperCase())) return null; // no such state
  let rest = parts.join(' ').replace(/\s*\b(?:USA?|United States)$/i, '').trim();
  const zip = /(?:^|\s)(\d{5})(?:-\d{4})?$/.exec(rest)?.[1] ?? null;
  if (zip) rest = rest.replace(/\s*\d{5}(?:-\d{4})?$/, '').trim();
  let state = null;
  const two = /(?:^|\s)([A-Za-z]{2})$/.exec(rest)?.[1].toUpperCase();
  if (two && STATES.has(two)) { state = two; rest = rest.slice(0, -2).trim(); }
  else {
    const name = Object.keys(STATE_ABBR).filter((n) => new RegExp(`(?:^|\\s)${n}$`, 'i').test(rest)).sort((a, b) => b.length - a.length)[0];
    if (name) { state = STATE_ABBR[name]; rest = rest.slice(0, -name.length).trim(); }
  }
  const city = cityWords(rest) || null;
  return streetWords(line).split(' ').length < 2 || /\d/.test(rest) || !(city || zip) ? null : { street: streetWords(line), city, state, zip };
}

const title = (/** @type {string} */ s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/'S\b/g, "'s").replace(/\b(NE|NW|SE|SW)\b/gi, (d) => d.toUpperCase());
const isText = (/** @type {any} */ v, /** @type {number} */ max) => typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Za-z0-9 .,'&/-]+$/.test(v);

/**
 * The one match that is the address typed, from an answer nobody has checked yet; else null (none, several, another number, street, city, state
 * or ZIP, or an answer of another shape). Only checked text and numbers leave this function.
 * @param {string} typed @param {any} answer
 * @returns {{text:string, lat:number, lng:number, state:string}|null}
 */
export function matchFrom(typed, answer) {
  const t = readTyped(typed), list = answer?.result?.addressMatches;
  if (!t || !Array.isArray(list) || list.length !== 1) return null;
  const m = list[0], c = m?.addressComponents, lng = m?.coordinates?.x, lat = m?.coordinates?.y;
  if (!isText(m?.matchedAddress, 200) || !isText(c?.city, 60) || typeof c.state !== 'string' || !STATES.has(c.state) || typeof c.zip !== 'string' || !/^\d{5}$/.test(c.zip)) return null;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !(lat >= 17 && lat <= 72) || !(lng >= -180 && lng <= -64)) return null; // the United States
  const parts = m.matchedAddress.split(',').map((/** @type {string} */ x) => x.trim());
  if (parts.length !== 4 || cityWords(parts[1]) !== cityWords(c.city) || parts[2] !== c.state || parts[3] !== c.zip) return null;
  if (streetWords(parts[0]) !== t.street || (t.city && t.city !== cityWords(c.city)) || (t.state && t.state !== c.state) || (t.zip && t.zip !== c.zip)) return null;
  return { text: `${title(parts[0])}, ${title(parts[1])}, ${c.state} ${c.zip}`, lat, lng, state: c.state };
}

/**
 * One JSONP request. Resolves to whatever the script handed over, or null (error, nothing handed over, no answer in time). Never rejects.
 * The script element goes as soon as there is an outcome, and so does the function it calls; after a timeout that function does nothing until
 * the late script has ended, so a late answer is neither used nor an error on the page.
 * @param {string} url without the callback @param {{doc?:any, win?:any, timeoutMs?:number}} [env]
 * @returns {Promise<any>}
 */
export function jsonp(url, { doc = globalThis.document, win = globalThis, timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let name;
    do name = `esCensus${Math.random().toString(36).slice(2, 12)}`; while (name in win);
    const script = doc.createElement('script');
    const forget = () => { delete win[name]; };
    const finish = (/** @type {any} */ v) => { clearTimeout(timer); script.remove(); resolve(v); };
    const timer = setTimeout(() => { win[name] = () => {}; finish(null); }, timeoutMs);
    win[name] = (/** @type {any} */ v) => { forget(); finish(v ?? null); };
    script.onload = script.onerror = () => { forget(); finish(null); };
    script.async = true; script.referrerPolicy = 'no-referrer';
    script.src = `${url}&callback=${name}`;
    doc.head.append(script);
  });
}

/** A point inside the outline: its centroid, else the middle of the widest stretch across it. @param {any} polygon @returns {{lat:number,lng:number}|null} */
export function pointWithin(polygon) {
  try {
    const rings = polygon.type === 'MultiPolygon' ? polygon.coordinates[0] : polygon.coordinates;
    const c = centroid({ type: 'Polygon', coordinates: rings });
    if (!c) return null;
    if (pointInPolygon(c, polygon)) return { lat: c.lat, lng: c.lng };
    const ys = rings[0].map((/** @type {number[]} */ p) => p[1]), lat = (Math.min(...ys) + Math.max(...ys)) / 2;
    const xs = [];
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > lat) !== (r[j][1] > lat)) xs.push(r[i][0] + ((lat - r[i][1]) / (r[j][1] - r[i][1])) * (r[j][0] - r[i][0]));
    xs.sort((a, b) => a - b);
    let best = null, wide = 0;
    for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > wide) { wide = xs[i + 1] - xs[i]; best = { lat, lng: (xs[i] + xs[i + 1]) / 2 }; }
    return best && pointInPolygon(best, polygon) ? best : null;
  } catch { return null; }
}

/** The outlines to choose from, nearest first. None is marked as the likely one. @param {any[]} buildings @param {{lat:number,lng:number}} pt */
export const nearestBuildings = (buildings, pt) => buildings.filter((b) => b?.areaSqft >= MIN_SQFT)
  .map((b) => ({ polygon: b.polygon, areaSqft: Math.round(b.areaSqft), at: pointWithin(b.polygon) })).filter((b) => b.at)
  .map((b) => ({ ...b, distanceM: Math.round(distanceM(pt, /** @type {any} */ (b.at))) })).sort((a, b) => a.distanceM - b.distanceM).slice(0, MAX_BUILDINGS);

/**
 * The address typed, matched by the Census Bureau, with the buildings near its point for the owner to choose from; or null: the page then goes
 * on exactly as without it. Los Angeles County (which has its own records) and a county that cannot be told give null too. Never throws.
 * @param {string} typed the address without its unit
 * @param {{fetch:any, now:string, doc?:any, win?:any, timeoutMs?:number, county?:any, outlines?:any}} deps
 */
export async function censusPlace(typed, { fetch, now, doc, win, timeoutMs, county = countyAt, outlines = overtureBuildings.lookup }) {
  try {
    if (!readTyped(typed)) return null;
    const q = new URLSearchParams({ address: typed, benchmark: 'Public_AR_Current', format: 'jsonp' });
    const match = matchFrom(typed, await jsonp(`${CENSUS_URL}?${q}`, { ...(doc ? { doc } : {}), ...(win ? { win } : {}), ...(timeoutMs ? { timeoutMs } : {}) }));
    if (!match) return null;
    const at = { lat: match.lat, lng: match.lng };
    const c = await county(at, { fetch, now, timeoutMs: 5000 });
    if (!c.ok || c.countyFips === '06037' || c.state !== match.state) return null;
    const found = await outlines({ ...at, radiusM: RADIUS_M }, { fetch, now, timeoutMs: 8000 });
    const buildings = found.ok ? nearestBuildings(found.buildings, at) : [];
    return buildings.length ? { match, buildings, label: CENSUS_LABEL } : null;
  } catch { return null; }
}
