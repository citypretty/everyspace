// @ts-check
// A small JSON Schema check: only the keywords these tools use. An unknown keyword throws, so a schema never
// looks stricter than what is enforced.

const KEYWORDS = new Set(['type', 'properties', 'required', 'additionalProperties', 'enum', 'const', 'items',
  'minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum', 'pattern', 'description', 'title']);

/** @param {unknown} v */
function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : Number.isFinite(v) ? 'number' : 'invalid';
  return typeof v;
}

/**
 * @param {any} schema @param {any} value @param {string} [at]
 * @returns {string[]} problems; empty means valid
 */
export function validate(schema, value, at = '$') {
  for (const k of Object.keys(schema)) if (!KEYWORDS.has(k)) throw new Error(`unsupported schema keyword ${k}`);
  const t = typeOf(value);
  if (schema.type !== undefined) {
    const types = [].concat(schema.type);
    if (!types.includes(t) && !(t === 'integer' && types.includes('number'))) return [`${at}: expected ${types.join(' or ')}`];
  }
  if (schema.const !== undefined && value !== schema.const) return [`${at}: must be ${JSON.stringify(schema.const)}`];
  if (schema.enum && !schema.enum.includes(value)) return [`${at}: not an allowed value`];
  const out = [];
  if (t === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) out.push(`${at}: too short`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return [`${at}: longer than ${schema.maxLength} characters`];
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) out.push(`${at}: wrong format`);
  }
  if (t === 'number' || t === 'integer') {
    if (schema.minimum !== undefined && value < schema.minimum) out.push(`${at}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) out.push(`${at}: above ${schema.maximum}`);
  }
  if (t === 'array') {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return [`${at}: more than ${schema.maxItems} items`];
    if (schema.minItems !== undefined && value.length < schema.minItems) out.push(`${at}: needs at least ${schema.minItems} item(s)`);
    if (schema.items) value.forEach((v, i) => out.push(...validate(schema.items, v, `${at}[${i}]`)));
  }
  if (t === 'object') {
    const props = schema.properties ?? {};
    for (const k of schema.required ?? []) if (!Object.hasOwn(value, k)) out.push(`${at}.${k}: required`);
    for (const k of Object.keys(value)) {
      if (Object.hasOwn(props, k)) out.push(...validate(props[k], value[k], `${at}.${k}`));
      else if (schema.additionalProperties === false) out.push(`${at}: unknown field ${JSON.stringify(k.slice(0, 40))}`);
    }
  }
  return out.slice(0, 10);
}
