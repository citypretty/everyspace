// @ts-check
// Nearest bus or train stop from Caltrans' "California Transit Stops" layer (stops compiled from the GTFS timetables that
// California agencies publish: LA Metro, Big Blue Bus, Culver CityBus and the others). Keyless ArcGIS service, CORS verified
// 2026-12-27. Terms read 2026-12-27: the layer's item page says "Public."; <https://dot.ca.gov/conditions-of-use> says
// information on the site is in general "considered in the public domain" and "may be distributed or copied as permitted by law".
// California only: an empty answer elsewhere would mean nothing, so callers ask it only for a California property.

import { fetchJson, isoNow } from '../parcel.js';
import { distanceM } from '../geometry.js';

export const URL_ = 'https://caltrans-gis.dot.ca.gov/arcgis/rest/services/CHrailroad/CA_Transit_Stops/FeatureServer/0/query';
export const SOURCE_NAME = 'Caltrans California Transit Stops';
export const RADIUS_M = 1500;
export const TIMEOUT_MS = 4000;
/** The layer's page size: a list this long may have more behind it. */
const PAGE_LIMIT = 2000;

/**
 * Stops within RADIUS_M straight-line, nearest first. Never throws.
 * @param {{lat:number,lng:number}} point @param {any} deps {fetch, now, timeoutMs?}
 * @returns {Promise<{ok:true, nearest:{name:string|null, agency:string|null, distanceM:number}|null, radiusM:number, retrievedAt:string}|{ok:false, reason:string}>}
 */
export async function nearestStateStop(point, deps) {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return { ok: false, reason: 'no valid map location' };
  const params = new URLSearchParams({ geometry: `${point.lng},${point.lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
    distance: String(RADIUS_M), units: 'esriSRUnit_Meter', outFields: 'agency,stop_name', returnGeometry: 'true', outSR: '4326', f: 'json' });
  const r = await fetchJson(`${URL_}?${params}`, { ...deps, timeoutMs: deps?.timeoutMs ?? TIMEOUT_MS });
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.json?.error || !Array.isArray(r.json?.features)) return { ok: false, reason: 'the service answered with an error' };
  // a cut-off list, an unplaced stop, or stops with none in range: not an answer, so the caller's fallback runs
  const feats = r.json.features;
  if (r.json.exceededTransferLimit || feats.length >= PAGE_LIMIT) return { ok: false, reason: 'the list was cut off' };
  let nearest = null;
  for (const f of feats) {
    const lat = f?.geometry?.y, lng = f?.geometry?.x;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { ok: false, reason: 'a stop had no position' };
    const d = distanceM(point, { lat, lng });
    if (d <= RADIUS_M && (!nearest || d < nearest.distanceM)) nearest = { name: f.attributes?.stop_name ?? null, agency: f.attributes?.agency ?? null, distanceM: d };
  }
  if (!nearest && feats.length) return { ok: false, reason: 'no listed stop is within range' };
  return { ok: true, nearest, radiusM: RADIUS_M, retrievedAt: isoNow(deps?.now) };
}
