// Pool and transit from official sources first (county use code, Caltrans stops), Overpass only for what they cannot answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nearestStateStop, URL_ } from '../providers/caltrans-transit-stops.js';
import { poolFromRecord, runCountyPath } from '../../estimate/county-path.js';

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

const prof = (code, type = 'single_family', countyFips = '06037') => ({ attributes: { use_code: { value: code }, property_type: { value: type }, jurisdiction: { value: { state: 'CA', countyFips } } } });

test('pool from the LA County use code: a pool digit on a single-family home says yes; anything else says nothing, never no', () => {
  for (const c of ['0101', '0103', '0111']) assert.equal(poolFromRecord(prof(c), NOW).value, true, c);
  assert.equal(poolFromRecord(prof('0101'), NOW).source, 'LA County Assessor use code');
  for (const c of ['0100', '0110', '0104', '010C', '0200', '', '1100']) assert.equal(poolFromRecord(prof(c), NOW), null, c);
  assert.equal(poolFromRecord(prof('0101', 'condo'), NOW), null);
  assert.equal(poolFromRecord(prof('0101', 'single_family', '06059'), NOW), null);
});

test('nearest stop: unplaced or cut-off lists are unusable, so the map fallback runs', async () => {
  const unplaced = { attributes: { stop_name: 'X' }, geometry: null };
  for (const body of [{ features: [unplaced] }, { features: [stop('NEAR', 0.001), unplaced] }, { features: [stop('BEYOND', 0.05)] },
    { features: [stop('FAR', 0.008)], exceededTransferLimit: true }, { features: Array.from({ length: 2000 }, () => stop('FAR', 0.008)) }]) {
    assert.equal((await nearestStateStop(PT, { fetch: json(body), now: NOW })).ok, false, JSON.stringify(body).slice(0, 80));
  }
});

// ---- the page's path: invented places, every request answered here --------------------------------------------------
const fx = (n) => readFileSync(new URL(`./fixtures/providers/${n}`, import.meta.url), 'utf8');
const ok = (body) => new Response(body, { status: 200 });
const hang = (init) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));

test('both extra sources silent: asked together, and given up on at one shared deadline', async () => {
  const at = {};
  const t0 = Date.now();
  const fetch = async (url, init) => {
    const u = decodeURIComponent(String(url));
    if (u.includes('CA_Transit_Stops')) { at.stops = Date.now() - t0; return hang(init); }
    if (u.includes('overpass')) { at.map = Date.now() - t0; return hang(init); }
    if (u.includes('CAMS_Locator')) return ok(fx('synthetic-cams-sfr.json'));
    if (u.includes('LACounty_Parcel')) return ok(fx('synthetic-assessor-sfr.json'));
    if (u.includes('LARIAC')) return ok(fx('synthetic-lariac-sfr.json'));
    return new Response('{}', { status: 404 });
  };
  const c = await runCountyPath('4321 Example Ave, Los Angeles, CA 90099', { fetch, now: NOW, extrasCapMs: 300 });
  const t1 = Date.now();
  const { attrs } = await c.pending.find((p) => p.part === 'extras').promise;
  assert.ok(Date.now() - t1 < 1500, `gave up after ${Date.now() - t1} ms`);
  assert.ok(Math.abs(at.map - at.stops) < 200, 'the map is not held back until the stop request gives up');
  assert.equal(attrs.transit_distance_m.note, 'Could not check');
});

test('a California suggestion outside LA County: stops are asked, and the map does not wait for the parcel', async () => {
  const seen = {};
  const t0 = Date.now();
  const fetch = async (url, init) => {
    const u = decodeURIComponent(String(url));
    if (u.includes('geo.fcc.gov')) return ok(JSON.stringify({ results: [{ county_fips: '06059', county_name: 'Orange County', state_code: 'CA' }] }));
    if (u.includes('CA_Transit_Stops')) return ok(JSON.stringify({ features: [{ attributes: { stop_name: 'EXAMPLE', agency: 'Example Transit' }, geometry: { x: -117.9, y: 33.751 } }] }));
    if (u.includes('overpass')) { seen.map ??= Date.now() - t0; return ok(JSON.stringify({ elements: [] })); }
    return hang(init);
  };
  const c = await runCountyPath('100 Example St, Santa Ana, CA 92701', { fetch, now: NOW, picked: { text: '100 Example St, Santa Ana, CA 92701', lat: 33.75, lng: -117.9 }, timeoutMs: 1500, lotMs: 2000, buildingsMs: 100 });
  assert.equal(c.kind, 'ok');
  const { attrs } = await c.pending.find((p) => p.part === 'extras').promise;
  assert.equal(attrs.transit_distance_m.source, 'Caltrans California Transit Stops');
  assert.ok(seen.map < 1000, `map asked after ${seen.map} ms`);
});

test('every page that sends a location to Caltrans says so', () => {
  const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  for (const p of ['estimate/index.html', 'index.html', 'host/add-property.js']) assert.match(read(p), /Caltrans['\u2019][^.]*transit-stop service/, p);
});
