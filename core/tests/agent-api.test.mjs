import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { callTool, createStore, TOOLS, MAX_OUTPUT_CHARS } from '../../agent/api/index.js';
import { validate } from '../../agent/schemas/validate.js';
import { ENVELOPE_SCHEMA, STATUSES } from '../../agent/schemas/envelope.js';
import { buildOpenApi } from '../../agent/schemas/openapi.js';

const now = '2026-12-23T12:00:00.000Z';
const ask = (name, args, store = createStore()) => {
  const a = callTool(name, args, { now, store });
  assert.deepEqual(validate(ENVELOPE_SCHEMA, a), []);
  return a;
};

test('unconfirmed facts are null and unavailable, never guessed', () => {
  const a = ask('compare_platforms', { platforms: ['craigslist'] });
  assert.equal(a.status, 'unavailable');
  assert.equal(a.result.value, null);
  assert.ok(a.missing_inputs.includes('craigslist.calendar_export'));
  assert.equal(a.sources.length, 0);
  const d = ask('compare_platforms', { platforms: ['direct'] });
  assert.equal(d.status, 'assumed', 'a definition without a source is not verified');
});

test('a facts-free property gives questions, not invented spaces, and largest answers stay small', () => {
  const a = ask('rentable_ideas', { property_type: 'land' });
  assert.equal(a.status, 'unavailable');
  assert.equal(a.result.value, null);
  assert.ok(a.missing_inputs.length > 0);
  const everything = Object.fromEntries(Object.entries(TOOLS[1].inputSchema.properties).map(([k, s]) =>
    [k, s.type === 'boolean' ? true : s.enum ? s.enum[0] : s.type === 'string' ? 'CA' : 3]));
  const big = ask('rentable_ideas', everything);
  assert.equal(big.error, null);
  assert.ok(JSON.stringify(big).length < MAX_OUTPUT_CHARS);
  assert.ok(big.result.value.ideas.every((i) => !('price' in i)));
});

test('unknown link is unavailable; dry run keeps an audit line per request', () => {
  assert.equal(ask('recognise_listing_link', { link: 'https://example.org/x' }).result.value, null);
  const store = createStore();
  const args = { space_label: 'Pool', start_date: '2027-02-01', end_date: '2027-02-02', idempotency_key: 'abcdefgh' };
  ask('block_dates_dry_run', args, store);
  ask('block_dates_dry_run', args, store);
  assert.deepEqual(store.audit.map((l) => [l.outcome, l.written]), [['previewed', false], ['replayed', false]]);
});

test('openapi.yaml is OpenAPI 3.1, matches the tools and has no dangling reference', () => {
  const doc = JSON.parse(readFileSync(new URL('../../docs/ai/openapi.yaml', import.meta.url), 'utf8'));
  assert.deepEqual(doc, JSON.parse(JSON.stringify(buildOpenApi())), 'run: node agent/schemas/openapi.js > docs/ai/openapi.yaml');
  assert.match(doc.openapi, /^3\.1\./);
  assert.ok(doc.info.title && doc.info.version);
  assert.deepEqual(Object.keys(doc.paths), TOOLS.map((t) => `/tools/${t.name}`));
  for (const p of Object.values(doc.paths)) {
    assert.ok(p.post.operationId && p.post.requestBody.content['application/json'].schema);
    assert.equal(p.post.responses['200'].content['application/json'].schema.$ref, '#/components/schemas/Envelope');
  }
  assert.deepEqual(doc.components.schemas.Envelope.properties.status.enum, [...STATUSES]);
});

test('agent code has no network, file, shell or database access', () => {
  for (const dir of ['api', 'mcp']) {
    const at = new URL(`../../agent/${dir}/`, import.meta.url);
    for (const f of readdirSync(at)) {
      const src = readFileSync(new URL(f, at), 'utf8');
      assert.doesNotMatch(src, /node:(fs|net|http|https|child_process|dgram|tls|worker_threads)|\bfetch\(|\beval\(|supabase/i, f);
    }
  }
});
