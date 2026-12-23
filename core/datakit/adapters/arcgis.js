// @ts-check
// ArcGIS REST FeatureServer/MapServer layer query, paged with resultOffset while exceededTransferLimit is set.
import { provenanceOf, note, result, pageSizeOf } from './common.js';

/** ArcGIS reports most errors as HTTP 200 with an `error` object. */
export function arcgisError(/** @type {any} */ j) {
  if (!j?.error) return null;
  const c = Number(j.error.code);
  return { code: c === 498 || c === 499 || c === 403 ? 'auth' : c === 429 ? 'rate_limited' : 'service_error',
    message: `ArcGIS error ${j.error.code}: ${j.error.message ?? 'unknown'}`, retryable: c === 429 || c === 503 || c === 504 };
}

/**
 * @param {ReturnType<import('../http.js').createClient>} client
 * @param {{source?:any, layerUrl?:string, where?:string, outFields?:string[]|'*', format?:'json'|'geojson', returnGeometry?:boolean,
 *   point?:{lat:number,lon:number}, radiusM?:number, bbox?:number[], pageSize?:number, maxRows?:number, orderBy?:string,
 *   params?:Record<string,string>, ttlMs?:number}} q `layerUrl` is the layer (".../FeatureServer/0"), with or without "/query".
 */
export async function queryArcgis(client, q) {
  const { source, format = 'json', returnGeometry = false, maxRows = 5000 } = q;
  const pageSize = pageSizeOf(q.pageSize, 1000);
  const base = String(q.layerUrl ?? source?.endpoint ?? '').replace(/\/query\/?$/, '').replace(/\/$/, '');
  const provenance = provenanceOf(source, base);
  const outFields = Array.isArray(q.outFields) ? q.outFields : null;
  /** @type {Record<string,any>} */
  const params = { where: q.where ?? '1=1', outFields: outFields ? outFields.join(',') : '*', returnGeometry, outSR: 4326, f: format, orderByFields: q.orderBy, ...q.params };
  if (q.bbox) Object.assign(params, { geometry: q.bbox.join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, spatialRel: 'esriSpatialRelIntersects' });
  else if (q.point) {
    Object.assign(params, { geometry: `${q.point.lon},${q.point.lat}`, geometryType: 'esriGeometryPoint', inSR: 4326, spatialRel: 'esriSpatialRelIntersects' },
      q.radiusM ? { distance: q.radiusM, units: 'esriSRUnit_Meter' } : {});
  }
  /** @type {any[]} */ const rows = [];
  /** @type {any[]|null} */ let fields = null;
  let more = true;
  let offset = 0;
  while (more && rows.length < maxRows) {
    const size = Math.min(pageSize, maxRows - rows.length);
    const res = await client.fetchJson(`${base}/query`, { params: { ...params, resultOffset: offset, resultRecordCount: size }, sourceId: provenance.id, check: arcgisError, ttlMs: q.ttlMs });
    note(provenance, res);
    if (!res.ok) return result({ rows, fields, provenance, error: res.error, source, truncated: rows.length > 0 });
    const j = res.data;
    if (!Array.isArray(j?.features)) return result({ rows, fields, provenance, source, error: { code: 'malformed_response', message: 'no features list', retryable: false } });
    fields ??= Array.isArray(j.fields) ? j.fields.map((/** @type {any} */ f) => ({ name: f.name, type: f.type })) : null;
    for (const f of j.features) {
      rows.push({ ...(format === 'geojson' ? f.properties : f.attributes), ...(returnGeometry ? { _geometry: f.geometry ?? null } : {}) });
    }
    offset += j.features.length;
    more = Boolean(j.exceededTransferLimit ?? j.properties?.exceededTransferLimit) && j.features.length > 0;
  }
  return result({ rows: rows.slice(0, maxRows), fields, provenance, source, requested: outFields, truncated: more || rows.length > maxRows });
}
