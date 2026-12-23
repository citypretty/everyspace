// @ts-check
// CKAN datastore_search (only resources with an active DataStore answer it).
import { provenanceOf, note, result, pageSizeOf } from './common.js';

/**
 * @param {ReturnType<import('../http.js').createClient>} client
 * @param {{source?:any, baseUrl:string, resourceId:string, filters?:Record<string,any>, q?:string, fields?:string[], pageSize?:number, maxRows?:number, ttlMs?:number}} query
 *   `baseUrl` is the portal, e.g. "https://data.ca.gov".
 */
export async function queryCkan(client, query) {
  const { source, maxRows = 5000 } = query;
  const pageSize = pageSizeOf(query.pageSize, 100);
  const url = `${query.baseUrl.replace(/\/$/, '')}/api/3/action/datastore_search`;
  const provenance = provenanceOf(source, url);
  const check = (/** @type {any} */ j) => (j?.success === true ? null : { code: 'service_error', message: `CKAN error: ${j?.error?.message ?? 'no success flag'}`, retryable: false });
  /** @type {any[]} */ const rows = [];
  /** @type {any[]|null} */ let fields = null;
  let total = Infinity;
  while (rows.length < Math.min(total, maxRows)) {
    const res = await client.fetchJson(url, {
      params: { resource_id: query.resourceId, limit: Math.min(pageSize, maxRows - rows.length), offset: rows.length, q: query.q,
        filters: query.filters ? JSON.stringify(query.filters) : undefined, fields: query.fields?.join(',') },
      sourceId: provenance.id, check, ttlMs: query.ttlMs,
    });
    note(provenance, res);
    if (!res.ok) return result({ rows, fields, provenance, error: res.error, source, truncated: rows.length > 0 });
    const r = res.data.result;
    if (!Array.isArray(r?.records)) return result({ rows, fields, provenance, source, error: { code: 'malformed_response', message: 'no records list', retryable: false } });
    fields ??= Array.isArray(r.fields) ? r.fields.map((/** @type {any} */ f) => ({ name: f.id, type: f.type })) : null;
    rows.push(...r.records);
    // an estimated total can be too low: ignore it and read until an empty page
    if (Number.isFinite(r.total) && !r.total_was_estimated) total = r.total;
    if (!r.records.length) break;
  }
  return result({ rows, fields, provenance, source, requested: query.fields ?? null, truncated: Number.isFinite(total) ? rows.length < total : rows.length >= maxRows });
}
