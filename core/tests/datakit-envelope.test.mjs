import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { envelope, validateEnvelope, KEYS, STATUSES, sqftToM2, m2ToSqft, normalizeAddress, matchAddress, dedupe, checkCoordinate, validateValues, LA_COUNTY_BBOX } from '../datakit/index.js';

const src = { id: 's', name: 'S', endpoint: 'https://s.test', license: 'CC0', fetched_at: '2026-01-01T00:00:00Z' };

test('a missing value is null and unavailable; a default is assumed, never verified', () => {
  for (const value of [undefined, null, '', NaN]) {
    const e = envelope({ value, status: 'verified' });
    assert.deepEqual([e.result.value, e.status], [null, 'unavailable']);
    assert.ok(validateEnvelope(e).ok);
  }
  assert.equal(envelope({ value: 5 }).status, 'assumed');
  assert.equal(envelope({ value: 5, status: 'verified', isDefault: true, sources: [src] }).status, 'assumed');
  assert.equal(envelope({ value: 5, status: 'requires_authorization' }).result.value, null);
  assert.equal(envelope({ value: 0 }).result.value, 0);
});

test('a full envelope validates; broken ones say why', () => {
  const good = envelope({ value: 120, unit: 'm2', status: 'verified', sources: [src], confidence: 'high', data_as_of: '2025-12-31' });
  assert.deepEqual(validateEnvelope(good), { ok: true, errors: [] });
  assert.equal(good.sources[0].url, 'https://s.test');
  const bad = (patch) => validateEnvelope({ ...good, ...patch }).ok;
  assert.equal(bad({ sources: [] }), false);
  assert.equal(bad({ assumptions: ['8 ft ceilings'] }), false);
  assert.equal(bad({ status: 'sure' }), false);
  assert.equal(bad({ result: { value: null, unit: null, currency: null } }), false);
  assert.equal(bad({ uncertainty: { low: 2, high: 1, method: null } }), false);
  assert.equal(bad({ error: { code: 'x' } }), false);
  assert.equal(bad({ extra: 1 }), false);
  assert.equal(validateEnvelope(null).ok, false);
});

test('the JSON Schema file lists the same keys and statuses as the code', async () => {
  const s = JSON.parse(await readFile(new URL('../datakit/envelope.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(s.required, KEYS);
  assert.deepEqual(Object.keys(s.properties), KEYS);
  assert.deepEqual(s.properties.status.enum, STATUSES);
});

test('units, addresses, de-duplication, coordinates, impossible values', () => {
  assert.ok(Math.abs(sqftToM2(1000) - 92.90304) < 1e-9);
  assert.ok(Math.abs(m2ToSqft(sqftToM2('250')) - 250) < 1e-9);
  assert.equal(sqftToM2(null), null);
  const a = normalizeAddress('200 North Spring Street Apt 4, Los Angeles, CA 90012');
  assert.deepEqual([a.houseNo, a.direction, a.street, a.unit, a.zip], ['200', 'N', 'SPRING ST', '4', '90012']);
  assert.equal(matchAddress('200 N Spring St #4, Los Angeles, CA 90012', '200 North Spring Street Unit 4, Los Angeles, CA 90012').level, 'exact');
  assert.equal(matchAddress('200 N Spring St', '200 N Spring St #4').level, 'building');
  assert.deepEqual(matchAddress('200 N Spring St', '200 S Spring St').reasons, ['direction']);
  assert.equal(matchAddress('', '').match, false);
  assert.deepEqual(dedupe([{ id: 1 }, { id: 1 }, { id: null }, { id: null }], (r) => r.id), { rows: [{ id: 1 }, { id: null }, { id: null }], removed: 1 });
  assert.equal(checkCoordinate({ lat: 34, lon: -118.2 }, LA_COUNTY_BBOX).ok, true);
  assert.equal(checkCoordinate({ lat: -118.2, lon: 34 }, LA_COUNTY_BBOX).problem, 'swapped');
  assert.equal(checkCoordinate({ lat: 40, lng: -74 }, LA_COUNTY_BBOX).problem, 'outside_bbox');
  assert.equal(checkCoordinate({ lat: 0, lon: 0 }).problem, 'null_island');
  assert.equal(checkCoordinate({ lat: null, lon: 1 }).problem, 'missing');
  const v = validateValues([{ beds: '-1', year: 1990.5, sqft: '' }], { beds: { min: 0 }, year: { integer: true }, sqft: { min: 1 } });
  assert.deepEqual(v.rows[0], { beds: null, year: null, sqft: null });
  assert.deepEqual(v.issues.map((i) => i.field), ['beds', 'year']);
});

test('the source registry is complete and honest', async () => {
  const reg = JSON.parse(await readFile(new URL('../../docs/sources/registry.json', import.meta.url), 'utf8'));
  const keys = 'id name owner endpoint query_example method fields geometry_type coverage update_frequency latest_data_date license commercial_reuse attribution_text cors browser_ok rate_limit reliability status last_checked limits'.split(' ');
  assert.equal(new Set(reg.sources.map((s) => s.id)).size, reg.sources.length);
  for (const s of reg.sources) {
    for (const k of keys) assert.ok(k in s, `${s.id} lacks ${k}`);
    assert.ok(['yes', 'no', 'unclear'].includes(s.commercial_reuse), s.id);
    if (s.commercial_reuse === 'yes') assert.ok(s.license_url && !/^unclear/.test(s.license), `${s.id} says yes without a licence`);
    for (const f of s.fields) assert.ok(['string', 'number', 'date', 'id', 'geometry', 'boolean'].includes(f.type), s.id);
  }
});
