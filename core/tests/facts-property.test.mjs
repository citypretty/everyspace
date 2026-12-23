import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getPropertyFacts, factsFromProfile, poolFromUseCode, withAddedFacts, FACT_NAMES } from '../facts/index.js';
import { createRegistry } from '../providers/registry.js';
import { laAssessor } from '../providers/la-assessor.js';
import { inputOrigin, sameness } from '../../scripts/facts-baseline.mjs';
import { DEFAULT_SOURCE } from '../data/assumptions.js';

const NOW = '2026-12-23T00:00:00.000Z';
const fixture = readFileSync(new URL('./fixtures/facts-assessor-pool.json', import.meta.url), 'utf8');
const assessor = (source, value) => ({ tag: 'measured', value, source });
const LA = 'LA County Assessor parcel layer';

test('an empty profile gives every fact as unavailable with no value', () => {
  const facts = factsFromProfile({ attributes: {} });
  assert.deepEqual(Object.keys(facts), [...FACT_NAMES]);
  for (const f of Object.values(facts)) assert.deepEqual([f.value, f.status, f.confidence], [null, 'unavailable', 0]);
});

test('pool: read only as a yes, only from an LA County Assessor single-family code', () => {
  assert.equal(poolFromUseCode(assessor(LA, '0101'))?.value, true);
  assert.equal(poolFromUseCode(assessor(LA, '0100')), null); // no pool code is not "no pool"
  assert.equal(poolFromUseCode(assessor(LA, '0201')), null); // other classes: not verified
  assert.equal(poolFromUseCode(assessor('Kern County Assessor', '0101')), null); // other counties use other codes
  assert.equal(poolFromUseCode({ tag: 'unavailable', value: null, source: LA }), null);
});

test('an added pool never replaces a value already there', () => {
  const p = { attributes: { use_code: assessor(LA, '0101'), pool_present: assessor('Owner', false) } };
  assert.equal(withAddedFacts(p, NOW), p);
});

test('getPropertyFacts: recorded assessor answer, offline', async () => {
  const fetch = async () => new Response(fixture, { status: 200, headers: { 'content-type': 'application/json' } });
  const r = await getPropertyFacts('8312 Kentland Ave, Los Angeles, CA 91304', { fetch, now: NOW, registry: createRegistry().register(laAssessor) });
  assert.equal(r.ok, true);
  assert.equal(r.facts.building_sqft.value, 1639);
  assert.equal(r.facts.building_sqft.status, 'measured');
  assert.equal(r.facts.bedrooms.value, 3);
  assert.equal(r.facts.pool.value, true);
  assert.match(r.facts.pool.source, /use code/);
  for (const k of ['zoning', 'garage_parking', 'buildings', 'adu']) assert.equal(r.facts[k].status, 'unavailable', k);
});

test('sameness counts addresses within 5% in the same space type', () => {
  const s = sameness([{ id: 1, ideas: { a: 100 } }, { id: 2, ideas: { a: 104 } }, { id: 3, ideas: { a: 200, b: 5 } }]);
  assert.deepEqual(s.byType.a, { n: 3, same: 2, distinct: 3 });
  assert.equal(s.anySame, 2);
  assert.equal(s.allSame, 2);
});

test('estimate inputs are labelled by where they came from', () => {
  assert.equal(inputOrigin({ value: 1, tag: 'estimated', source: DEFAULT_SOURCE }), 'default');
  assert.equal(inputOrigin({ value: null, tag: 'unavailable' }), 'missing');
  assert.equal(inputOrigin({ value: 1, tag: 'measured', source: 'City of Los Angeles' }), 'sourced');
});
