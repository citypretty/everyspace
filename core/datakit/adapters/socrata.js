// @ts-check
// Socrata SODA 2.1: $limit/$offset/$where, within_circle. Note: Socrata leaves empty values out of a row.
import { provenanceOf, note, result, pageSizeOf } from './common.js';

/** `within_circle(column, lat, lon, metres)`; numbers only, column name checked. */
export function withinCircle(/** @type {string} */ column, /** @type {{lat:number,lon:number}} */ p, /** @type {number} */ radiusM) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(column)) throw new RangeError('unsafe column name');
  if (![p.lat, p.lon, radiusM].every(Number.isFinite)) throw new RangeError('lat, lon and radius must be numbers');
  return `within_circle(${column}, ${p.lat}, ${p.lon}, ${radiusM})`;
}

/**
 * @param {ReturnType<import('../http.js').createClient>} client
 * @param {{source?:any, url?:string, where?:string, select?:string[], order?:string, circle?:{column:string,lat:number,lon:number,radiusM:number},
 *   pageSize?:number, maxRows?:number, appToken?:string, ttlMs?:number}} q `url` is ".../resource/xxxx-xxxx.json".
 */
export async function querySocrata(client, q) {
  const { source, maxRows = 5000 } = q;
  const pageSize = pageSizeOf(q.pageSize, 1000);
  const url = String(q.url ?? source?.endpoint ?? '');
  const provenance = provenanceOf(source, url);
  const where = [q.where, q.circle ? withinCircle(q.circle.column, q.circle, q.circle.radiusM) : null].filter(Boolean).map((w) => `(${w})`).join(' AND ') || undefined;
  /** @type {any[]} */ const rows = [];
  let more = true;
  while (more && rows.length < maxRows) {
    const size = Math.min(pageSize, maxRows - rows.length);
    const res = await client.fetchJson(url, {
      // a stable order is what makes $offset paging safe
      params: { $where: where, $select: q.select?.join(','), $order: q.order ?? ':id', $limit: size, $offset: rows.length },
      headers: q.appToken ? { 'X-App-Token': q.appToken } : undefined, sourceId: provenance.id, ttlMs: q.ttlMs,
    });
    note(provenance, res);
    if (!res.ok) return result({ rows, provenance, error: res.error, source, truncated: rows.length > 0 });
    if (!Array.isArray(res.data)) return result({ rows, provenance, source, error: { code: 'malformed_response', message: 'expected a list of rows', retryable: false } });
    rows.push(...res.data);
    provenance.data_as_of = res.lastModified && !Number.isNaN(Date.parse(res.lastModified)) ? new Date(res.lastModified).toISOString() : provenance.data_as_of;
    more = res.data.length === size;
  }
  // a full last page means there may be more
  return result({ rows, provenance, source, requested: q.select ?? null, truncated: more });
}
