// Pool and transit from official sources first (county use code, Caltrans stops), Overpass only for what they cannot answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nearestStateStop, URL_ } from '../providers/caltrans-transit-stops.js';
import { poolFromRecord } from '../../estimate/county-path.js';

const NOW = '2026-12-27T00:00:00Z';
const PT = { lat: 34.0, lng: -118.4 };
const json = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
const stop = (name, dLat) => ({ attributes: { agency: 'Example Transit', stop_name: name }, geometry: { x: PT.lng, y: PT.lat + dLat } });

test('nearest stop: nearest first, one request to the Caltrans layer', async () => {
  const calls = [];
  const fetch = async (u) => { calls.push(String(u)); return json({ features: [stop('FAR', 0.008), stop('NEAR', 0.001), stop('BEYOND', 0.05)] })(); };
  const r = await nearestStateStop(PT, { fetch, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.nearest.name, 'NEAR');
  assert.ok(r.nearest.distanceM > 100 && r.nearest.distanceM < 125);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith(URL_ + '?'));
});

test('nearest stop: none in range is an answer; errors, cut-off lists and timeouts are not', async () => {
  assert.deepEqual((await nearestStateStop(PT, { fetch: json({ features: [] }), now: NOW })).nearest, null);
  for (const fetch of [json({}, 504), json({ error: { code: 400 } }), json({ features: [], exceededTransferLimit: true })]) {
    assert.equal((await nearestStateStop(PT, { fetch, now: NOW })).ok, false);
  }
  const hang = (_u, init) => new Promise((_r, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  assert.equal((await nearestStateStop(PT, { fetch: hang, now: NOW, timeoutMs: 20 })).ok, false);
});

const prof = (code, countyFips = '06037') => ({ attributes: { use_code: { value: code }, jurisdiction: { value: { state: 'CA', countyFips } } } });

test('pool from the LA County use code: single-family only, unknown codes say nothing', () => {
  for (const c of ['0101', '0103', '0111']) assert.equal(poolFromRecord(prof(c), NOW).value, true, c);
  const no = poolFromRecord(prof('0100'), NOW);
  assert.equal(no.value, false);
  assert.equal(no.source, 'LA County Assessor use code');
  for (const c of ['0104', '010C', '0200', '', '1100']) assert.equal(poolFromRecord(prof(c), NOW), null, c);
  assert.equal(poolFromRecord(prof('0101', '06059'), NOW), null);
});
