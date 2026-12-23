// @ts-check
// What every adapter returns: {ok, rows, fields, provenance, warnings, truncated, error}.
import { detectDrift } from '../drift.js';

/** SQL/SoQL string literal (quotes doubled). Validate the input too: this only stops it from closing the literal. */
export const sqlString = (/** @type {string} */ v) => `'${String(v).replace(/'/g, "''")}'`;

/** Rows per request: anything but a whole number of 1 or more (0, -1, NaN, text) means the default, so paging always moves. */
export const pageSizeOf = (/** @type {unknown} */ v, /** @type {number} */ fallback) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;

/** A registry row (or just {endpoint}) as the source of a call. @param {any} source @param {string} fallbackUrl */
export function provenanceOf(source, fallbackUrl) {
  let host = 'unknown';
  try { host = new URL(fallbackUrl).host; } catch { /* reported by the request */ }
  return {
    id: source?.id ?? host, title: source?.name ?? host, url: source?.endpoint ?? fallbackUrl, license: source?.license ?? 'unclear',
    attribution: source?.attribution_text ?? null, fetched_at: /** @type {string|null} */ (null), data_as_of: /** @type {string|null} */ (source?.latest_data_date ?? null),
    query_urls: /** @type {string[]} */ ([]), from_cache: false,
  };
}

/** Note one response in the provenance; `fetched_at` stays the oldest of the pages. */
export function note(/** @type {ReturnType<typeof provenanceOf>} */ p, /** @type {any} */ res) {
  p.query_urls.push(res.url);
  if (res.ok) {
    if (!p.fetched_at || res.fetchedAt < p.fetched_at) p.fetched_at = res.fetchedAt;
    if (res.fromCache) p.from_cache = true;
  }
}

/** @param {{rows?:any[], fields?:any[]|null, provenance:any, warnings?:string[], truncated?:boolean, error?:any, source?:any, requested?:string[]|null}} a */
export function result({ rows = [], fields = null, provenance, warnings = [], truncated = false, error = null, source, requested = null }) {
  const drift = error ? [] : detectDrift({ expected: source?.fields, fields, rows, requested, sourceId: provenance.id });
  return { ok: !error, rows, fields, provenance, truncated, error,
    warnings: [...warnings, ...drift, ...(truncated ? ['more rows exist than were read'] : [])] };
}
