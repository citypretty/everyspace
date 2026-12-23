// The evidence envelope `cp-contract/1.0`: exactly these keys, nothing else. Lists and scores travel beside it, in
// `{ envelope, details }`.

export const CONTRACT = 'cp-contract/1.0';
export const CALCULATION_VERSION = 'comparables/1.1.0';
export const STATUSES = Object.freeze([
  'verified', 'estimated', 'assumed', 'owner_provided', 'unavailable', 'unsupported', 'requires_authorization',
]);
export const CONFIDENCES = Object.freeze(['high', 'medium', 'low']);
/** Statuses that carry no number: value and range must be null. */
const NO_VALUE = Object.freeze(['unavailable', 'unsupported', 'requires_authorization']);

const KEYS = Object.freeze([
  'contract', 'result', 'status', 'scope', 'generated_at', 'data_as_of', 'sources', 'assumptions', 'confidence',
  'uncertainty', 'missing_inputs', 'warnings', 'calculation_version', 'error', 'next_actions',
]);
const SOURCE_KEYS = Object.freeze(['id', 'title', 'url', 'license', 'fetched_at']);

export function envelope({ status, description, generatedAt, ...rest }) {
  return {
    contract: CONTRACT,
    result: rest.result ?? { value: null, unit: null, currency: null },
    status,
    scope: { description, bbox: null },
    generated_at: generatedAt,
    data_as_of: rest.dataAsOf ?? null,
    sources: rest.sources ?? [],
    assumptions: rest.assumptions ?? [],
    confidence: rest.confidence ?? 'low',
    uncertainty: rest.uncertainty ?? { low: null, high: null, method: null },
    missing_inputs: rest.missing ?? [],
    warnings: rest.warnings ?? [],
    calculation_version: CALCULATION_VERSION,
    error: rest.error ?? null,
    next_actions: rest.nextActions ?? [],
  };
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (v, keys) => isObj(v) && Object.keys(v).length === keys.length && keys.every((k) => k in v);
const isNumOrNull = (v) => v === null || Number.isFinite(v);
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(v) && !Number.isNaN(Date.parse(v));

/** @returns {string[]} problems; empty when the envelope is valid. */
export function validateEnvelope(e) {
  if (!isObj(e)) return ['not an object'];
  const out = [];
  const bad = (condition, message) => { if (condition) out.push(message); };
  for (const k of KEYS) bad(!(k in e), `missing ${k}`);
  for (const k of Object.keys(e)) bad(!KEYS.includes(k), `unknown key ${k}`);
  if (out.length) return out;
  bad(e.contract !== CONTRACT, 'wrong contract');
  bad(!STATUSES.includes(e.status), 'unknown status');
  bad(!CONFIDENCES.includes(e.confidence), 'confidence must be high, medium or low');
  if (!sameKeys(e.result, ['value', 'unit', 'currency'])) out.push('result needs exactly value, unit, currency');
  else {
    const { value, unit, currency } = e.result;
    bad(value === undefined || (typeof value === 'number' && !Number.isFinite(value)), 'value must be finite or null');
    bad(NO_VALUE.includes(e.status) !== (value === null), `value does not fit status ${e.status}`);
    bad(unit !== null && typeof unit !== 'string', 'unit must be text or null');
    bad(currency !== null && !/^[A-Z]{3}$/.test(currency), 'currency must be a 3-letter code or null');
  }
  bad(!sameKeys(e.scope, ['description', 'bbox']) || typeof e.scope.description !== 'string', 'scope needs description and bbox');
  const bbox = e.scope?.bbox;
  bad(bbox !== null && !(Array.isArray(bbox) && bbox.length === 4 && bbox.every(Number.isFinite)), 'scope.bbox must be null or 4 numbers');
  if (!sameKeys(e.uncertainty, ['low', 'high', 'method'])) out.push('uncertainty needs exactly low, high, method');
  else {
    const { low, high, method } = e.uncertainty;
    bad(!isNumOrNull(low) || !isNumOrNull(high) || (low !== null && high !== null && low > high), 'uncertainty range is not valid');
    bad(method !== null && typeof method !== 'string', 'uncertainty.method must be text or null');
    bad(NO_VALUE.includes(e.status) && (low !== null || high !== null), `${e.status} must carry no number`);
  }
  bad(!isDate(e.generated_at) || !e.generated_at.includes('T'), 'generated_at must be an ISO date-time');
  bad(e.data_as_of !== null && !isDate(e.data_as_of), 'data_as_of must be an ISO date or null');
  for (const k of ['sources', 'assumptions', 'missing_inputs', 'warnings', 'next_actions']) bad(!Array.isArray(e[k]), `${k} must be an array`);
  for (const s of Array.isArray(e.sources) ? e.sources : []) {
    bad(!sameKeys(s, SOURCE_KEYS) || !SOURCE_KEYS.every((k) => typeof s[k] === 'string' || (k === 'fetched_at' && s[k] === null)),
      'each source needs id, title, url, license, fetched_at');
  }
  bad(typeof e.calculation_version !== 'string' || !e.calculation_version, 'calculation_version required');
  bad(e.error !== null && !(sameKeys(e.error, ['code', 'message', 'retryable']) && typeof e.error.code === 'string'
    && typeof e.error.message === 'string' && typeof e.error.retryable === 'boolean'), 'error must be null or {code,message,retryable}');
  return out;
}
