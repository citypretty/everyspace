import test from 'node:test';
import assert from 'node:assert/strict';
import { adjacent, area, extents, gap, geometryFromRing, localProjection, overlapArea, resizeRing, ringFromGeometry, signedArea, triangulate } from '../spatial/geometry.js';
import { byId, mustPass, reachesStreet } from '../spatial/access.js';
import { makeObject, validateObject } from '../spatial/contract.js';
import { addNote, confirmObject, editDimensions } from '../spatial/edits.js';
import { proj, sampleLot } from '../../lab/spaces3d/sample-lot.js';

const rect = (x, y, w, l) => [[x, y], [x + w, y], [x + w, y + l], [x, y + l]];
const L = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);
const AT = '2026-01-01T00:00:00.000Z';

test('area: rectangles, L shapes, either direction', () => {
  assert.equal(area(rect(1, 1, 3, 5)), 15);
  assert.equal(area(L), 12);
  assert.equal(area([...L].reverse()), 12);
  near(triangulate(L).reduce((s, t) => s + area(t.map((i) => L[i])), 0), 12);
});

test('overlap: partial, inside, touching, apart, and around the corner of an L', () => {
  near(overlapArea(rect(0, 0, 4, 4), rect(2, 2, 4, 4)), 4);
  near(overlapArea(rect(0, 0, 10, 10), rect(2, 2, 1, 1)), 1);
  near(overlapArea(rect(0, 0, 4, 4), rect(4, 0, 4, 4)), 0);
  near(overlapArea(rect(0, 0, 1, 1), rect(9, 9, 1, 1)), 0);
  near(overlapArea(L, rect(2.5, 2.5, 1, 1)), 0); // in the hole of the L: boxes meet, shapes do not
  near(overlapArea(L, rect(1, 1, 2, 2)), 3);
  near(overlapArea([...L].reverse(), rect(1, 1, 2, 2)), 3);
});

test('adjacency and gaps', () => {
  assert.equal(adjacent(rect(0, 0, 2, 2), rect(2, 0, 2, 2)), true);
  assert.equal(adjacent(rect(0, 0, 2, 2), rect(3, 0, 2, 2)), false);
  assert.equal(adjacent(rect(0, 0, 2, 2), rect(1, 0, 2, 2)), false, 'overlapping is not side by side');
  near(gap(rect(0, 0, 2, 2), rect(5, 6, 1, 1)), 5);
  assert.equal(gap(rect(0, 0, 9, 9), rect(2, 2, 1, 1)), 0);
  assert.equal(gap(rect(0, 4, 9, 1), rect(4, 0, 1, 9)), 0, 'a cross with no corner inside');
});

test('resize keeps the middle and the direction, also when turned', () => {
  const c = Math.SQRT1_2, turned = rect(0, 0, 4, 2).map(([x, y]) => [x * c - y * c, x * c + y * c]);
  const r = resizeRing(turned, 8, 1), e = extents(r);
  near(e.width_m, 8); near(e.length_m, 1);
  const mid = (q) => q.reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4], [0, 0]);
  near(mid(r)[0], mid(turned)[0]); near(mid(r)[1], mid(turned)[1]);
});

test('GeoJSON round trip is closed and counter-clockwise', () => {
  const p = localProjection({ lat: 10, lng: 20 }), g = geometryFromRing([...rect(0, 0, 3, 5)].reverse(), p);
  assert.deepEqual(g.coordinates[0][0], g.coordinates[0].at(-1));
  assert.ok(signedArea(ringFromGeometry(g, p)) > 0);
  near(area(ringFromGeometry(g, p)), 15);
});

test('access graph: must pass, alternatives, loops, dead ends', () => {
  const o = (id, via, type = 'space') => makeObject({ id, type, relations: via.map((target) => ({ type: 'access_via', target })) });
  const map = byId([o('street', [], 'street_segment'), o('gate', ['street']), o('yard', ['gate']), o('alley', ['street']), o('shed', ['yard', 'alley']), o('hut', ['yard']), o('a', ['b']), o('b', ['a'])]);
  assert.equal(mustPass(map, 'hut', 'yard'), true);
  assert.equal(mustPass(map, 'hut', 'gate'), true);
  assert.equal(mustPass(map, 'shed', 'yard'), false);
  assert.equal(reachesStreet(map, 'shed', new Set(['yard', 'alley'])), false);
  assert.equal(reachesStreet(map, 'a'), false);
});

test('the sample lot is valid, has every asked part, and nothing is stacked by mistake', () => {
  const lot = sampleLot();
  for (const o of lot) assert.deepEqual(validateObject(o), [], o.id);
  const ids = lot.map((o) => o.id);
  for (const id of ['house', 'adu', 'guesthouse', 'garage', 'driveway', 'spot_1', 'spot_2', 'pool', 'yard', 'shed', 'event_area', 'ev_charger', 'front_path', 'side_path', 'gate']) assert.ok(ids.includes(id), id);
  for (const o of lot) for (const r of o.relations) assert.ok(ids.includes(r.target), `${o.id} -> ${r.target}`);
  assert.deepEqual(new Set(lot.map((o) => o.geometry_status)).size, 4);
  const ground = lot.filter((o) => o.id !== 'lot');
  ground.forEach((a, i) => ground.slice(i + 1).forEach((b) => {
    if (a.relations.concat(b.relations).some((r) => r.type === 'part_of' && [a.id, b.id].includes(r.target))) return;
    near(overlapArea(ringFromGeometry(a.geometry, proj), ringFromGeometry(b.geometry, proj)), 0, 1e-3);
  }));
});

test('validateObject refuses what is not the contract', () => {
  const ok = sampleLot().find((o) => o.id === 'pool');
  assert.ok(validateObject({ ...ok, geometry_status: 'real' }).includes('geometry_status'));
  assert.ok(validateObject({ ...ok, geometry_status: 'toString' }).includes('geometry_status'));
  assert.ok(validateObject({ ...ok, type: 'pool' }).includes('type'));
  assert.ok(validateObject({ ...ok, dimensions: {} }).length === 3);
  assert.match(validateObject({ ...ok, geometry_status: 'hypothetical' }).join(), /scenario_id/);
  assert.deepEqual(validateObject(null), ['not an object']);
});

test('owner edits are recorded, and never turn an idea into a fact', () => {
  const lot = sampleLot(), house = lot.find((o) => o.id === 'house'), idea = lot.find((o) => o.id === 'event_area');
  const big = editDimensions(house, { width_m: 14, height_m: 7 }, AT, proj);
  assert.equal(house.version, 1); assert.equal(house.edits.length, 0); // the original is untouched
  assert.equal(big.version, 2);
  assert.equal(big.geometry_status, 'estimated');
  assert.deepEqual(big.edits.map((e) => e.field), ['dimensions.width_m', 'dimensions.height_m', 'geometry_status']);
  near(area(ringFromGeometry(big.geometry, proj)), 14 * 12, 1e-3);
  assert.deepEqual(validateObject(big), []);
  const sure = addNote(confirmObject(big, AT), '  Roof redone  ', AT);
  assert.equal(sure.geometry_status, 'owner_confirmed');
  assert.equal(sure.edits.at(-1).to, 'Roof redone');
  assert.equal(confirmObject(sure, AT), sure);
  assert.equal(addNote(sure, '   ', AT), sure);
  assert.throws(() => confirmObject(idea, AT), /imagined/);
  assert.equal(editDimensions(idea, { width_m: 3 }, AT, proj).geometry_status, 'hypothetical');
  for (const width_m of [0, -4, NaN, 9999]) assert.throws(() => editDimensions(house, { width_m }, AT, proj), RangeError);
});
