// @ts-check
// US Census Geocoder (no key, NO CORS header: Node or a server only) and Census Data API / ACS (key required).
import { provenanceOf, note, result } from './common.js';

export const GEOCODER_URL = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
export const DATA_URL = 'https://api.census.gov/data';

/** @param {ReturnType<import('../http.js').createClient>} client @param {{source?:any, address:string, ttlMs?:number}} q */
export async function geocodeCensus(client, q) {
  const provenance = provenanceOf(q.source, GEOCODER_URL);
  const res = await client.fetchJson(GEOCODER_URL, { params: { address: q.address, benchmark: 'Public_AR_Current', format: 'json' }, sourceId: provenance.id, ttlMs: q.ttlMs });
  note(provenance, res);
  if (!res.ok) return result({ provenance, error: res.error });
  const matches = res.data?.result?.addressMatches;
  if (!Array.isArray(matches)) return result({ provenance, error: { code: 'malformed_response', message: 'no addressMatches list', retryable: false } });
  const rows = matches.map((m) => ({ matchedAddress: m.matchedAddress, lat: m.coordinates?.y ?? null, lon: m.coordinates?.x ?? null }));
  return result({ rows, provenance, warnings: rows.length ? ['point is interpolated along the street, not inside the parcel'] : [] });
}

/**
 * ACS table rows, keyed by column name. Census marks "no estimate" with large negative codes: those become null.
 * @param {ReturnType<import('../http.js').createClient>} client
 * @param {{source?:any, year:number, dataset?:string, get:string[], for:string, in?:string, key?:string, ttlMs?:number}} q
 *   `key` is the caller's own Census API key; it is sent, never stored.
 */
export async function queryAcs(client, q) {
  const url = `${DATA_URL}/${Math.trunc(q.year)}/${q.dataset ?? 'acs/acs5'}`;
  const provenance = provenanceOf(q.source, url);
  if (!q.key) return result({ provenance, error: { code: 'requires_authorization', message: 'the Census Data API needs an API key', retryable: false } });
  const res = await client.fetchJson(url, { params: { get: q.get.join(','), for: q.for, in: q.in, key: q.key }, sourceId: provenance.id, ttlMs: q.ttlMs });
  note(provenance, res);
  if (!res.ok) return result({ provenance, error: res.error });
  if (!Array.isArray(res.data) || !Array.isArray(res.data[0])) return result({ provenance, error: { code: 'malformed_response', message: 'expected a table', retryable: false } });
  const [head, ...body] = res.data;
  let sentinels = 0;
  const rows = body.map((r) => Object.fromEntries(head.map((/** @type {string} */ h, /** @type {number} */ i) => {
    const v = r[i];
    if (Number(v) <= -111111111) { sentinels++; return [h, null]; }
    return [h, v];
  })));
  provenance.data_as_of = `${Math.trunc(q.year)}-12-31`;
  return result({ rows, provenance, warnings: sentinels ? [`${sentinels} Census "no estimate" codes set to null`] : [] });
}
