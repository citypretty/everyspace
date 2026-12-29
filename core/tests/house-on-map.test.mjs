// "Is it a home?" answered by the map's own building class, outside Los Angeles County only. Made-up places; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as K from '../building-kind.js';
import { buildSpaces } from '../spaces.js';
import { buildPropertyProfile } from '../property-profile.js';
import { encodePicks, readPicks, draftsFrom } from '../space-drafts.js';

const R = JSON.parse(readFileSync(new URL('./fixtures/spaces-recorded.json', import.meta.url), 'utf8'));
const OSM = 'OpenStreetMap building tag via Overture Maps';
const b = (areaSqft, buildingClass, dataset = 'OpenStreetMap') => ({ areaSqft, dataset, ...(buildingClass ? { buildingClass } : {}) });

test('only a class that building-kind lists as a house answers; missing, unsure, other and mixed ones do not', () => {
  const says = (...list) => K.houseOnMap(list, 0)?.source ?? null;
  for (const c of ['house', 'detached', 'semidetached_house', 'bungalow']) assert.equal(says(b(1500, c)), OSM, c);
  for (const c of [undefined, 'yes', 'residential', 'apartments', 'commercial', 'industrial', 'church', 'garage', 'shed']) assert.equal(says(b(1500, c)), null, String(c));
  assert.equal(says(b(1500, 'house', 'Microsoft ML Buildings')), 'Overture Maps building class', 'OpenStreetMap is named only for its own outline');
  assert.equal(says(b(1500, 'house'), b(400)), OSM, 'a small back building does not matter');
  assert.equal(says(b(1500, 'house'), b(1200, 'house')), OSM);
  assert.equal(says(b(1500, 'house'), b(1200, 'commercial')), null);
  assert.equal(says(b(1500, 'house'), b(1200)), null);
  assert.equal(K.houseOnMap([], -1), null);
});

test('a mixed lot is asked about: another use of at least half the house\'s footprint', () => {
  for (const c of ['apartments', 'retail', 'commercial', 'office', 'industrial']) {
    assert.equal(K.houseOnMap([b(1500, 'house'), b(750, c)], 0), null, c);
    assert.ok(K.houseOnMap([b(1500, 'house'), b(740, c)], 0), c);
  }
  for (const c of ['garage', 'house', undefined]) assert.ok(K.houseOnMap([b(1500, 'house'), b(800, c)], 0), String(c));
});

const run = (k, { map = { kind: 'house', value: 'house', source: OSM }, answers = {}, change = {}, askHome = false } = {}) => buildSpaces({ profile: { attributes: { ...R[k].attributes, ...change } }, geometry: { ...R[k].geometry, ...(map ? { mapHouse: map } : {}) }, rents: R[k].rents, city: R[k].city, answers, askHome });
test('a mapped house gives exactly what a hand-tapped yes gives, plus where it came from', () => {
  const { takenAs, ...r } = run('noRecord');
  assert.deepEqual(takenAs, { source: OSM });
  assert.deepEqual(r, run('noRecord', { map: null, answers: { isHome: true } }));
  assert.equal(r.notice, null);
});
test('the question comes back on "change", and the owner\'s own answer always wins', () => {
  const live = run('noRecord', { map: null });
  assert.match(live.notice, /does not say this is a home/);
  assert.deepEqual(run('noRecord', { askHome: true }), live);
  assert.match(run('noRecord', { answers: { isHome: false } }).notice, /You said this is not a home/);
  for (const askHome of [true, false]) assert.deepEqual(run('noRecord', { answers: { isHome: true }, askHome }), run('noRecord', { map: null, answers: { isHome: true } }));
});
test('a record of another kind, or no known county, is asked as before', () => {
  for (const value of ['commercial', 'land', 'condo', 'multi_family']) {
    const change = { property_type: { value, tag: 'measured', source: 'Example County' } };
    assert.deepEqual(run('noRecord', { change }), run('noRecord', { change, map: null }), value);
  }
  const change = { jurisdiction: { value: { state: 'CA' }, tag: 'measured' } };
  assert.deepEqual(run('noRecord', { change }), run('noRecord', { change, map: null }));
});
test('Los Angeles County: the map changes nothing, whatever the record says', () => {
  for (const k of Object.keys(R).filter((x) => R[x].attributes?.jurisdiction?.value.countyFips === '06037')) for (const change of [{}, { use_code: { value: '7100', tag: 'measured' }, property_type: { value: null, tag: 'unavailable' } }]) {
    assert.deepEqual(run(k, { change }), run(k, { change, map: null }), k);
  }
});
test('the Host Console drafts the same from a mapped house as from a tapped yes', () => {
  const profile = { attributes: R.noRecord.attributes, geometry: { ...R.noRecord.geometry, mapHouse: { kind: 'house', source: OSM } } };
  const drafts = (answers) => { const picks = readPicks(encodePicks(buildSpaces({ profile, geometry: profile.geometry, rents: R.noRecord.rents, answers }), answers, profile)); return draftsFrom({ profile, rents: R.noRecord.rents, picks }); };
  assert.ok(drafts({}).length); assert.deepEqual(drafts({}), drafts({ isHome: true }));
});
test('the Host Console lookup comes back without outlines: a mapped house still drafts what a tapped yes does', () => {
  const { attributes } = R.noRecord, rents = R.noRecord.rents, here = { attributes, geometry: { ...R.noRecord.geometry, mapHouse: { kind: 'house', source: OSM } } };
  const drafts = (answers) => draftsFrom({ profile: { attributes, geometry: null }, rents, picks: readPicks(encodePicks(buildSpaces({ profile: here, geometry: here.geometry, rents, answers }), answers, here)) });
  assert.ok(drafts({ isHome: true }).length); assert.deepEqual(drafts({}), drafts({ isHome: true }));
});

// ---- through the lookup's own assembler
const PT = { lat: 41.5, lng: -88.5 }, box = (dx, w, h) => { const x = PT.lng + dx; return { type: 'Polygon', coordinates: [[[x - w, PT.lat - h], [x + w, PT.lat - h], [x + w, PT.lat + h], [x - w, PT.lat + h], [x - w, PT.lat - h]]] }; };
const lookup = async (buildings, { fips = '17099', lot = true } = {}) => {
  const place = { state: fips === '06037' ? 'CA' : 'IL', countyFips: fips, county: 'Example County' }, base = { verified: true, needsKey: false, priority: 1, role: 'primary', retentionDays: null, coverage: { national: true } };
  const fp = { ...base, id: 'overture-buildings', label: 'Example outlines', kind: 'footprint', async lookup() { return { ok: true, buildings, source: 'Example outlines', retrievedAt: '2026-12-28T00:00:00Z', confidence: 0.7, counts: {}, warnings: [], attribution: 'x' }; } };
  const rec = { ...base, id: 'example-parcels', label: 'Example parcels', kind: 'records', async lookup() { return lot ? { ok: true, fields: {}, parcel: { boundary: box(0, 0.0003, 0.0003), apn: '0', address: null }, source: 'x', retrievedAt: '2026-12-28T00:00:00Z', confidence: 0.7, warnings: [] } : { ok: false, reason: 'none', code: 'not_found' }; } };
  const { createRegistry } = await import('../providers/registry.js');
  return buildPropertyProfile({ address: '1 Example St, Example, IL', ...PT, jurisdiction: place }, { registry: createRegistry().register(fp).register(rec), fetch: async () => { throw new Error('no network'); }, now: '2026-12-28T00:00:00Z', jurisdiction: place, timeoutMs: 500 });
};
const at = (dx, cls, extra = {}) => ({ polygon: box(dx, 0.00008, 0.00006), areaSqft: 1900, kind: cls ?? 'building', id: `b${dx}`, dataset: 'OpenStreetMap', onParcel: dx === 0, ...(cls ? { buildingClass: cls } : {}), ...extra });
test('the lookup keeps the map\'s word outside Los Angeles County, and only there', async () => {
  assert.deepEqual((await lookup([at(0, 'house')])).geometry.mapHouse, { kind: 'house', value: 'house', source: OSM });
  assert.equal('mapHouse' in (await lookup([at(0, 'commercial')])).geometry, false);
  assert.equal('mapHouse' in (await lookup([at(0)])).geometry, false);
  assert.equal('mapHouse' in (await lookup([at(0, 'house')], { fips: '06037' })).geometry, false);
});
test('with no parcel on record the building must hold the point: a neighbour\'s class is not used', async () => {
  assert.ok((await lookup([at(0, 'house')], { lot: false })).geometry.mapHouse);
  const next = (await lookup([at(0.0002, 'house')], { lot: false })).geometry;
  assert.equal(next.buildings.length, 1); assert.equal('mapHouse' in next, false);
});
