// @ts-check
// Schema drift: compare what a service returned with what the source registry says it returns. Warnings only.

/** @param {string} t ArcGIS / CKAN / Socrata type names to the registry's: string|number|date|geometry|boolean|id */
function family(t) {
  const s = String(t).replace(/^esriFieldType/, '').toLowerCase();
  if (s === 'oid') return 'id';
  if (/int|double|single|number|numeric|float/.test(s)) return 'number';
  if (/date|timestamp/.test(s)) return 'date';
  if (/geometry|point|location|polygon/.test(s)) return 'geometry';
  if (/bool|checkbox/.test(s)) return 'boolean';
  return 'string';
}

/** Can this returned value be read as the registry type? Numbers often arrive as strings (Socrata), dates as epoch numbers (ArcGIS). */
function readable(/** @type {any} */ v, /** @type {string} */ type) {
  if (v === null || v === undefined || v === '') return true;
  if (type === 'number' || type === 'id') return Number.isFinite(Number(v));
  if (type === 'date') return typeof v === 'number' || !Number.isNaN(Date.parse(v));
  if (type === 'string') return typeof v === 'string';
  if (type === 'boolean') return typeof v === 'boolean' || v === 'true' || v === 'false';
  return typeof v === 'object';
}

/**
 * @param {{expected?:{name:string,type:string}[], fields?:{name:string,type:string}[]|null, rows?:Record<string,any>[], requested?:string[]|null, sourceId?:string}} a
 *   `fields` = the service's own field list when it sends one; otherwise the rows are inspected. `requested` limits the check to fields asked for.
 * @returns {string[]}
 */
export function detectDrift({ expected = [], fields = null, rows = [], requested = null, sourceId = 'source' }) {
  const want = requested ? expected.filter((f) => requested.includes(f.name)) : expected;
  const warnings = [];
  if (fields?.length) {
    const got = new Map(fields.map((f) => [f.name, family(f.type)]));
    for (const f of want) {
      const t = got.get(f.name);
      if (t === undefined) warnings.push(`schema drift in ${sourceId}: field ${f.name} is missing`);
      else if (t !== f.type && !(f.type === 'number' && t === 'id')) warnings.push(`schema drift in ${sourceId}: field ${f.name} is ${t}, expected ${f.type}`);
    }
  } else if (rows.length) {
    for (const f of want) {
      const seen = rows.filter((r) => f.name in r);
      // services that drop empty values would look like drift on a handful of rows
      if (!seen.length) { if (rows.length >= 20) warnings.push(`schema drift in ${sourceId}: field ${f.name} not seen in ${rows.length} rows`); }
      else if (!seen.every((r) => readable(r[f.name], f.type))) warnings.push(`schema drift in ${sourceId}: field ${f.name} no longer reads as ${f.type}`);
    }
  }
  return warnings;
}
