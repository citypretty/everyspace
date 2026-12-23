// Test copy of validateEnvelope from the datakit module (core/datakit/envelope.js, cp-contract/1.0), which is not
// on this branch yet. After both merge, import that one instead.
const STATUSES = ['verified', 'estimated', 'assumed', 'owner_provided', 'unavailable', 'unsupported', 'requires_authorization'];
const NO_VALUE = ['unavailable', 'unsupported', 'requires_authorization'];
const KEYS = ['contract', 'result', 'status', 'scope', 'generated_at', 'data_as_of', 'sources', 'assumptions', 'confidence', 'uncertainty',
  'missing_inputs', 'warnings', 'calculation_version', 'error', 'next_actions'];
const SOURCE_KEYS = ['id', 'title', 'url', 'license', 'fetched_at'];

const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(v) && !Number.isNaN(Date.parse(v));
const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** @returns {string[]} problems; empty means valid */
export function contractErrors(e) {
  const errors = [];
  const bad = (cond, msg) => { if (cond) errors.push(msg); };
  if (!obj(e)) return ['not an object'];
  for (const k of KEYS) bad(!(k in e), `missing key ${k}`);
  for (const k of Object.keys(e)) bad(!KEYS.includes(k), `unknown key ${k}`);
  if (errors.length) return errors;
  const only = (v, keys, name) => { if (obj(v)) for (const k of Object.keys(v)) bad(!keys.includes(k), `unknown key ${name}.${k}`); };
  only(e.result, ['value', 'unit', 'currency'], 'result');
  only(e.scope, ['description', 'bbox'], 'scope');
  only(e.uncertainty, ['low', 'high', 'method'], 'uncertainty');
  only(e.error, ['code', 'message', 'retryable'], 'error');
  bad(e.contract !== 'cp-contract/1.0', 'wrong contract');
  bad(!STATUSES.includes(e.status), 'unknown status');
  bad(!['high', 'medium', 'low'].includes(e.confidence), `unknown confidence ${e.confidence}`);
  const { value, unit, currency } = e.result;
  bad(value === undefined, 'value must be JSON');
  bad(value === null && !NO_VALUE.includes(e.status), `value is null but status is ${e.status}`);
  bad(value !== null && NO_VALUE.includes(e.status), `status ${e.status} must have a null value`);
  bad(unit !== null && typeof unit !== 'string', 'unit');
  bad(currency !== null && !/^[A-Z]{3}$/.test(currency), 'currency');
  bad(!obj(e.scope) || typeof e.scope.description !== 'string', 'scope needs a description');
  const b = e.scope?.bbox;
  bad(b !== null && !(Array.isArray(b) && b.length === 4 && b.every(Number.isFinite)), 'scope.bbox');
  bad(!isDate(e.generated_at) || !e.generated_at.includes('T'), 'generated_at');
  bad(e.data_as_of !== null && !isDate(e.data_as_of), 'data_as_of');
  for (const k of ['sources', 'assumptions', 'missing_inputs', 'warnings', 'next_actions']) bad(!Array.isArray(e[k]), `${k} must be a list`);
  for (const [i, s] of (Array.isArray(e.sources) ? e.sources : []).entries()) {
    for (const k of SOURCE_KEYS) {
      bad(!obj(s) || !(k in s), `sources[${i}] missing ${k}`);
      if (obj(s) && k in s) bad(typeof s[k] !== 'string' && !(k === 'fetched_at' && s[k] === null), `sources[${i}].${k}`);
    }
  }
  if (e.status === 'verified') {
    bad(!e.sources.length || e.sources.some((s) => !s?.fetched_at), 'verified needs a fetched source');
    bad(e.assumptions.length > 0, 'a value resting on assumptions cannot be verified');
  }
  const u = e.uncertainty;
  if (!obj(u) || !('low' in u) || !('high' in u) || !('method' in u)) errors.push('uncertainty needs low, high, method');
  bad(typeof e.calculation_version !== 'string' || !e.calculation_version, 'calculation_version');
  const x = e.error;
  bad(x !== null && !(obj(x) && typeof x.code === 'string' && typeof x.message === 'string' && typeof x.retryable === 'boolean'), 'error');
  return errors;
}
