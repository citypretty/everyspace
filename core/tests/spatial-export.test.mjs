import test from 'node:test';
import assert from 'node:assert/strict';
import { toGeoJSON, toGltf, toProjectJSON } from '../spatial/export.js';
import { STATUS, validateObject } from '../spatial/contract.js';
import { sampleBookings, sampleLot } from '../../lab/spaces3d/sample-lot.js';

const lot = sampleLot();
const word = (o) => STATUS[o.geometry_status].label;
const again = (x) => JSON.parse(JSON.stringify(x));

test('GeoJSON keeps the contract fields and every label', () => {
  const g = again(toGeoJSON(lot));
  assert.equal(g.features.length, lot.length);
  g.features.forEach((f, i) => {
    assert.equal(f.properties.label, word(lot[i]));
    assert.equal(f.properties.geometry_status, lot[i].geometry_status);
    const { label, name, ...rest } = f.properties;
    assert.deepEqual({ ...rest, geometry: f.geometry }, again(lot[i]));
  });
  const ideas = g.features.filter((f) => f.properties.geometry_status === 'hypothetical');
  assert.deepEqual(ideas.map((f) => f.properties.name), ['Event area (imagined)', 'EV charger (imagined)']);
});

test('project JSON comes back as valid contract objects, with labels', () => {
  const p = again(toProjectJSON({ objects: lot, selection: ['pool'], bookings: sampleBookings(), conflicts: [], made_up: true }, 'T'));
  for (const o of p.objects) assert.deepEqual(validateObject(o), []);
  assert.equal(p.labels.event_area, 'imagined');
  assert.equal(p.labels.house, 'seen');
  assert.equal(p.made_up, true);
  assert.deepEqual(p.selection, ['pool']);
});

test('glTF: labels in names, sound buffers, closed blocks', () => {
  const g = again(toGltf(lot)), bin = Buffer.from(g.buffers[0].uri.split(',')[1], 'base64');
  assert.equal(bin.length, g.buffers[0].byteLength);
  g.nodes.forEach((n, i) => {
    assert.ok(n.name.endsWith(`(${word(lot[i])})`), n.name);
    assert.equal(n.extras.label, word(lot[i]));
    const prim = g.meshes[n.mesh].primitives[0], pos = g.accessors[prim.attributes.POSITION], ind = g.accessors[prim.indices];
    assert.equal(g.materials[prim.material].name, word(lot[i]));
    const v = g.bufferViews[ind.bufferView], edges = new Map();
    assert.equal(v.byteOffset % 4, 0);
    const at = (k) => bin.readUInt16LE(v.byteOffset + k * 2);
    for (let k = 0; k < ind.count; k += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
      const x = at(k + a), y = at(k + b);
      assert.ok(x < pos.count && y < pos.count);
      edges.set(`${x},${y}`, (edges.get(`${x},${y}`) ?? 0) + 1);
    }
    for (const [e, count] of edges) { assert.equal(count, 1); assert.ok(edges.has(e.split(',').reverse().join(',')), `${n.name} has a hole at ${e}`); }
  });
  const house = g.accessors[g.meshes[g.nodes.findIndex((n) => n.extras.id === 'house')].primitives[0].attributes.POSITION];
  assert.ok(Math.abs(house.max[1] - house.min[1] - 6) < 1e-6, 'y is up');
});
