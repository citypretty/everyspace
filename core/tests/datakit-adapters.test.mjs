import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, queryArcgis, querySocrata, queryCkan, geocodeCensus, queryAcs } from '../datakit/index.js';
import { mockFetch } from './datakit-helpers.mjs';

const client = (handler) => { const m = mockFetch(handler); return { ...m, client: createClient({ fetch: m.fetch, retries: 0, limits: { default: { ratePerSec: 1e6, burst: 1e6 } } }) }; };
const source = { id: 'lots', name: 'Lots', license: 'CC BY', endpoint: 'https://x.test/FeatureServer/0', fields: [{ name: 'ID', type: 'id' }, { name: 'SPACES', type: 'number' }] };
const fields = [{ name: 'ID', type: 'esriFieldTypeOID' }, { name: 'SPACES', type: 'esriFieldTypeInteger' }];
const page = (ids, more) => ({ body: { fields, features: ids.map((i) => ({ attributes: { ID: i, SPACES: i * 10 } })), exceededTransferLimit: more } });

test('ArcGIS pages with resultOffset until exceededTransferLimit is gone', async () => {
  const t = client((u) => (u.searchParams.get('resultOffset') === '0' ? page([1, 2], true) : page([3], false)));
  const r = await queryArcgis(t.client, { source, pageSize: 2, point: { lat: 34, lon: -118 }, radiusM: 100 });
  assert.deepEqual(r.rows.map((x) => x.ID), [1, 2, 3]);
  assert.deepEqual([r.ok, r.truncated, r.warnings.length], [true, false, 0]);
  assert.equal(t.calls[1].u.searchParams.get('resultOffset'), '2');
  assert.equal(t.calls[0].u.searchParams.get('geometry'), '-118,34');
  assert.equal(t.calls[0].u.searchParams.get('distance'), '100');
  assert.equal(r.provenance.license, 'CC BY');
  assert.ok(r.provenance.fetched_at);
});

test('ArcGIS says when it stopped early, and reports a 200 error body', async () => {
  const t = client(() => page([1, 2], true));
  const r = await queryArcgis(t.client, { source, pageSize: 2, maxRows: 2 });
  assert.equal(r.truncated, true);
  assert.equal(t.calls.length, 1);
  const e = client(() => ({ body: { error: { code: 400, message: 'Invalid query' } } }));
  const bad = await queryArcgis(e.client, { source });
  assert.deepEqual([bad.ok, bad.error.code, bad.rows.length], [false, 'service_error', 0]);
  assert.equal(e.client.failedSources()[0].sourceId, 'lots');
});

test('schema drift warns about a missing field and a changed type', async () => {
  const t = client(() => ({ body: { fields: [{ name: 'SPACES', type: 'esriFieldTypeString' }], features: [] } }));
  const r = await queryArcgis(t.client, { source });
  assert.deepEqual(r.warnings, ['schema drift in lots: field ID is missing', 'schema drift in lots: field SPACES is string, expected number']);
  const s = client(() => ({ body: [{ ID: '1', SPACES: 'many' }] }));
  assert.match((await querySocrata(s.client, { source })).warnings[0], /SPACES no longer reads as number/);
});

test('Socrata pages with $limit/$offset and builds within_circle', async () => {
  const t = client((u) => ({ body: u.searchParams.get('$offset') === '0' ? [{ ID: '1' }, { ID: '2' }] : [{ ID: '3' }] }));
  const r = await querySocrata(t.client, { url: 'https://x.test/resource/a.json', pageSize: 2, where: "solar='Y'", circle: { column: 'geo', lat: 34, lon: -118, radiusM: 50 } });
  assert.equal(r.rows.length, 3);
  assert.equal(t.calls[0].u.searchParams.get('$where'), "(solar='Y') AND (within_circle(geo, 34, -118, 50))");
  assert.equal(t.calls[1].u.searchParams.get('$offset'), '2');
});

test('CKAN reads until total; success:false is an error', async () => {
  const t = client((u) => ({ body: { success: true, result: { total: 3, fields: [{ id: 'ID', type: 'int' }], records: u.searchParams.get('offset') === '0' ? [{ ID: 1 }, { ID: 2 }] : [{ ID: 3 }] } } }));
  const r = await queryCkan(t.client, { baseUrl: 'https://ckan.test', resourceId: 'abc', pageSize: 2 });
  assert.deepEqual([r.rows.length, t.calls.length, r.truncated], [3, 2, false]);
  const f = client(() => ({ body: { success: false, error: { message: 'Not found' } } }));
  assert.equal((await queryCkan(f.client, { baseUrl: 'https://ckan.test', resourceId: 'zzz' })).error.code, 'service_error');
});

test('Census geocoder and ACS: rows, sentinel codes, key required and never exposed', async () => {
  const g = client(() => ({ body: { result: { addressMatches: [{ matchedAddress: '200 N SPRING ST', coordinates: { x: -118.2, y: 34.05 } }] } } }));
  assert.equal((await geocodeCensus(g.client, { address: '200 N Spring St' })).rows[0].lat, 34.05);
  const a = client(() => ({ body: [['NAME', 'B25064_001E'], ['LA', '-666666666']] }));
  const none = await queryAcs(a.client, { year: 2023, get: ['NAME'], for: 'county:037' });
  assert.deepEqual([none.error.code, a.calls.length], ['requires_authorization', 0]);
  const r = await queryAcs(a.client, { year: 2023, get: ['NAME', 'B25064_001E'], for: 'county:037', key: 'TESTKEY999' });
  assert.equal(r.rows[0].B25064_001E, null);
  assert.ok(!JSON.stringify(r).includes('TESTKEY999'));
});
