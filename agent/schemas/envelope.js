// @ts-check
// The evidence envelope `cp-contract/1.0`: every answer of agent/api has exactly this shape.

export const CONTRACT = 'cp-contract/1.0';
export const CALCULATION_VERSION = 'agent-api/0.1.0';
export const STATUSES = Object.freeze(['verified', 'estimated', 'assumed', 'owner_provided', 'unavailable', 'unsupported',
  'requires_authorization']);

const strings = { type: 'array', items: { type: 'string' } };
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });

export const ENVELOPE_SCHEMA = obj({
  contract: { type: 'string', const: CONTRACT },
  result: obj({
    value: { type: ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'] },
    unit: { type: ['string', 'null'] },
    currency: { type: ['string', 'null'] },
  }),
  status: { type: 'string', enum: [...STATUSES] },
  scope: obj({ description: { type: 'string' }, bbox: { type: ['array', 'null'], minItems: 4, maxItems: 4, items: { type: 'number' } } }),
  generated_at: { type: 'string' },
  data_as_of: { type: ['string', 'null'] },
  sources: { type: 'array', items: obj({ id: { type: 'string' }, title: { type: 'string' }, url: { type: 'string' }, license: { type: 'string' },
    fetched_at: { type: ['string', 'null'] } }) },
  assumptions: strings,
  confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  uncertainty: obj({ low: { type: ['number', 'null'] }, high: { type: ['number', 'null'] }, method: { type: ['string', 'null'] } }),
  missing_inputs: strings,
  warnings: strings,
  calculation_version: { type: 'string' },
  error: { type: ['object', 'null'], additionalProperties: false, required: ['code', 'message', 'retryable'],
    properties: { code: { type: 'string' }, message: { type: 'string' }, retryable: { type: 'boolean' } } },
  next_actions: strings,
});

/**
 * @param {{value?:any, unit?:string|null, currency?:string|null, status:string, scope:string, now:string, data_as_of?:string|null,
 *   sources?:Array<{id:string,title:string,url:string,license:string,fetched_at:string|null}>, assumptions?:string[],
 *   confidence?:'high'|'medium'|'low', missing_inputs?:string[], warnings?:string[],
 *   error?:{code:string,message:string,retryable:boolean}|null, next_actions?:string[]}} f
 */
export function envelope(f) {
  // These statuses carry no value in the contract.
  const value = ['unavailable', 'unsupported', 'requires_authorization'].includes(f.status) ? null : f.value ?? null;
  return {
    contract: CONTRACT,
    result: { value, unit: f.unit ?? null, currency: f.currency ?? null },
    status: f.status,
    scope: { description: f.scope, bbox: null },
    generated_at: f.now,
    data_as_of: f.data_as_of ?? null,
    sources: f.sources ?? [],
    assumptions: f.assumptions ?? [],
    confidence: value === null ? 'low' : f.confidence ?? 'low',
    uncertainty: { low: null, high: null, method: null },
    missing_inputs: f.missing_inputs ?? [],
    warnings: f.warnings ?? [],
    calculation_version: CALCULATION_VERSION,
    error: f.error ?? null,
    next_actions: f.next_actions ?? [],
  };
}
