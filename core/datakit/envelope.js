// @ts-check
// The evidence envelope, contract cp-contract/1.0. Every result of the kit is wrapped in one. Schema: ./envelope.schema.json.

export const CONTRACT = 'cp-contract/1.0';
export const STATUSES = ['verified', 'estimated', 'assumed', 'owner_provided', 'unavailable', 'unsupported', 'requires_authorization'];
/** Statuses that carry no value. */
export const NO_VALUE = ['unavailable', 'unsupported', 'requires_authorization'];
export const CONFIDENCES = ['high', 'medium', 'low'];
export const CALCULATION_VERSION = 'datakit/1';
export const KEYS = ['contract', 'result', 'status', 'scope', 'generated_at', 'data_as_of', 'sources', 'assumptions', 'confidence', 'uncertainty',
  'missing_inputs', 'warnings', 'calculation_version', 'error', 'next_actions'];
export const SOURCE_KEYS = ['id', 'title', 'url', 'license', 'fetched_at'];

const missing = (/** @type {unknown} */ v) => v === undefined || v === null || v === '' || (typeof v === 'number' && !Number.isFinite(v));
const isDate = (/** @type {unknown} */ v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(v) && !Number.isNaN(Date.parse(v));

const hasNonFinite = (/** @type {unknown} */ v) => (typeof v === 'number' ? !Number.isFinite(v)
  : v !== null && typeof v === 'object' && Object.values(v).some(hasNonFinite));

/** The five source fields of the envelope from a provenance or registry object. */
export const toSource = (/** @type {any} */ p) => ({ id: p.id, title: p.title ?? p.name ?? p.id, url: p.url ?? p.endpoint ?? '', license: p.license ?? 'unclear', fetched_at: p.fetched_at ?? null });

/**
 * Build an envelope. Nothing is ever `verified` unless the caller says so; a default (`isDefault`) is always `assumed`;
 * a missing value is null and `unavailable`. `verified` without fetched sources, or with assumptions, becomes `assumed`
 * with a warning.
 * @param {any} [a]
 */
export function envelope(a = {}) {
  let value = missing(a.value) ? null : a.value;
  let status = a.status ?? (value === null ? 'unavailable' : 'assumed');
  if (NO_VALUE.includes(status)) value = null;
  else if (value === null) status = 'unavailable';
  else if (a.isDefault) status = 'assumed';
  const assumptions = a.assumptions ?? [];
  const sources = (a.sources ?? []).map(toSource);
  const warnings = [...(a.warnings ?? [])];
  if (status === 'verified' && (assumptions.length || !sources.length || sources.some((s) => !s.fetched_at))) {
    status = 'assumed';
    warnings.push('not verified: it needs fetched sources and no assumptions');
  }
  return {
    contract: CONTRACT,
    result: { value, unit: a.unit ?? null, currency: a.currency ?? null },
    status,
    scope: { description: a.scope?.description ?? '', bbox: a.scope?.bbox ?? null },
    generated_at: a.generated_at ?? new Date().toISOString(),
    data_as_of: a.data_as_of ?? null,
    sources,
    assumptions,
    confidence: value === null ? 'low' : a.confidence ?? 'low',
    uncertainty: { low: a.uncertainty?.low ?? null, high: a.uncertainty?.high ?? null, method: a.uncertainty?.method ?? null },
    missing_inputs: a.missing_inputs ?? [],
    warnings,
    calculation_version: a.calculation_version ?? CALCULATION_VERSION,
    error: a.error ? { code: a.error.code, message: a.error.message, retryable: Boolean(a.error.retryable) } : null,
    next_actions: a.next_actions ?? [],
  };
}

/** @param {any} e @returns {{ok:boolean, errors:string[]}} */
export function validateEnvelope(e) {
  /** @type {string[]} */ const errors = [];
  const bad = (/** @type {boolean} */ cond, /** @type {string} */ msg) => { if (cond) errors.push(msg); };
  const obj = (/** @type {any} */ v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!obj(e)) return { ok: false, errors: ['not an object'] };
  for (const k of KEYS) bad(!(k in e), `missing key ${k}`);
  for (const k of Object.keys(e)) bad(!KEYS.includes(k), `unknown key ${k}`);
  if (errors.length) return { ok: false, errors };
  const only = (/** @type {any} */ v, /** @type {string[]} */ keys, /** @type {string} */ name) => {
    if (obj(v)) for (const k of Object.keys(v)) bad(!keys.includes(k), `unknown key ${name}.${k}`);
  };
  only(e.result, ['value', 'unit', 'currency'], 'result');
  only(e.scope, ['description', 'bbox'], 'scope');
  only(e.uncertainty, ['low', 'high', 'method'], 'uncertainty');
  only(e.error, ['code', 'message', 'retryable'], 'error');
  bad(e.contract !== CONTRACT, 'wrong contract');
  bad(!STATUSES.includes(e.status), `unknown status ${e.status}`);
  bad(!CONFIDENCES.includes(e.confidence), `unknown confidence ${e.confidence}`);
  if (!obj(e.result) || !('value' in e.result) || !('unit' in e.result) || !('currency' in e.result)) errors.push('result needs value, unit, currency');
  else {
    const { value, unit, currency } = e.result;
    bad(value === undefined || hasNonFinite(value), 'value must be JSON (no NaN/Infinity)');
    bad(value === null && !NO_VALUE.includes(e.status), `value is null but status is ${e.status}`);
    bad(value !== null && NO_VALUE.includes(e.status), `status ${e.status} must have a null value`);
    bad(unit !== null && typeof unit !== 'string', 'unit must be a string or null');
    bad(currency !== null && !/^[A-Z]{3}$/.test(currency), 'currency must be a 3-letter code or null');
  }
  bad(!obj(e.scope) || typeof e.scope.description !== 'string', 'scope needs a description');
  const b = e.scope?.bbox;
  bad(b !== null && !(Array.isArray(b) && b.length === 4 && b.every(Number.isFinite)), 'scope.bbox must be null or 4 numbers');
  bad(!isDate(e.generated_at) || !e.generated_at.includes('T'), 'generated_at must be an ISO date-time');
  bad(e.data_as_of !== null && !isDate(e.data_as_of), 'data_as_of must be an ISO date or null');
  for (const k of ['sources', 'assumptions', 'missing_inputs', 'warnings', 'next_actions']) bad(!Array.isArray(e[k]), `${k} must be a list`);
  if (Array.isArray(e.sources)) {
    e.sources.forEach((/** @type {any} */ s, /** @type {number} */ i) => {
      for (const k of SOURCE_KEYS) {
        bad(!obj(s) || !(k in s), `sources[${i}] missing ${k}`);
        if (obj(s) && k in s) bad(typeof s[k] !== 'string' && !(k === 'fetched_at' && s[k] === null), `sources[${i}].${k} must be a string`);
      }
    });
    if (e.status === 'verified') bad(!e.sources.length || e.sources.some((/** @type {any} */ s) => !s?.fetched_at), 'verified needs a fetched source');
  }
  bad(e.status === 'verified' && Array.isArray(e.assumptions) && e.assumptions.length > 0, 'a value resting on assumptions cannot be verified');
  const u = e.uncertainty;
  if (!obj(u) || !('low' in u) || !('high' in u) || !('method' in u)) errors.push('uncertainty needs low, high, method');
  else {
    for (const k of ['low', 'high']) bad(u[k] !== null && !Number.isFinite(u[k]), `uncertainty.${k} must be a number or null`);
    bad(u.method !== null && typeof u.method !== 'string', 'uncertainty.method must be a string or null');
    bad(typeof u.low === 'number' && typeof u.high === 'number' && u.low > u.high, 'uncertainty.low is above high');
  }
  bad(typeof e.calculation_version !== 'string' || !e.calculation_version, 'calculation_version required');
  const x = e.error;
  bad(x !== null && !(obj(x) && typeof x.code === 'string' && typeof x.message === 'string' && typeof x.retryable === 'boolean'), 'error must be null or {code,message,retryable}');
  return { ok: !errors.length, errors };
}
