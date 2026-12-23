// The evidence envelope `cp-contract/1.0`: every output of this module is one of these.

export const CONTRACT = 'cp-contract/1.0';
export const CALCULATION_VERSION = 'comparables/1.0.0';
export const STATUSES = Object.freeze([
  'verified', 'estimated', 'assumed', 'owner_provided', 'unavailable', 'unsupported', 'requires_authorization',
]);
/** Statuses that carry no number: value and range must be null. */
const NO_VALUE = Object.freeze(['unavailable', 'unsupported', 'requires_authorization']);

const KEYS = Object.freeze([
  'contract', 'result', 'status', 'scope', 'generated_at', 'data_as_of', 'sources', 'assumptions', 'confidence',
  'uncertainty', 'missing_inputs', 'warnings', 'calculation_version', 'error', 'next_actions',
]);

export function envelope({ status, scope, generatedAt, ...rest }) {
  return {
    contract: CONTRACT,
    result: rest.result ?? { value: null, unit: null, currency: null },
    status,
    scope,
    generated_at: generatedAt,
    data_as_of: rest.dataAsOf ?? null,
    sources: rest.sources ?? [],
    assumptions: rest.assumptions ?? [],
    confidence: rest.confidence ?? 0,
    uncertainty: rest.uncertainty ?? { low: null, high: null, method: 'none' },
    missing_inputs: rest.missing ?? [],
    warnings: rest.warnings ?? [],
    calculation_version: CALCULATION_VERSION,
    error: rest.error ?? null,
    next_actions: rest.nextActions ?? [],
    ...(rest.details === undefined ? {} : { details: rest.details }),
  };
}

/** @returns {string[]} problems; empty when the envelope is valid. `details` is the only extra key allowed. */
export function validateEnvelope(e) {
  if (!e || typeof e !== 'object') return ['not an object'];
  const out = [];
  for (const k of KEYS) if (!(k in e)) out.push(`missing ${k}`);
  for (const k of Object.keys(e)) if (!KEYS.includes(k) && k !== 'details') out.push(`unknown key ${k}`);
  if (out.length) return out;
  if (e.contract !== CONTRACT) out.push('wrong contract');
  if (!STATUSES.includes(e.status)) out.push('unknown status');
  if (!e.result || !['value', 'unit', 'currency'].every((k) => k in e.result)) out.push('result needs value, unit, currency');
  if (!e.uncertainty || !['low', 'high', 'method'].every((k) => k in e.uncertainty)) out.push('uncertainty needs low, high, method');
  if (!(typeof e.confidence === 'number' && e.confidence >= 0 && e.confidence <= 1)) out.push('confidence must be 0..1');
  for (const k of ['sources', 'assumptions', 'missing_inputs', 'warnings', 'next_actions']) {
    if (!Array.isArray(e[k])) out.push(`${k} must be an array`);
  }
  if (typeof e.generated_at !== 'string' || Number.isNaN(Date.parse(e.generated_at))) out.push('generated_at must be a date');
  if (NO_VALUE.includes(e.status) && e.result && (e.result.value !== null || e.uncertainty?.low !== null || e.uncertainty?.high !== null)) {
    out.push(`${e.status} must carry no number`);
  }
  return out;
}
