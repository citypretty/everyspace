// @ts-check
// Files an owner can take away. Every object keeps its label (seen, confirmed, estimated, imagined) in all three formats.
import { CONTRACT, STATUS, displayName, statusLabel } from './contract.js';
import { ccw, localProjection, ringFromGeometry, triangulate } from './geometry.js';

/** RFC 7946 FeatureCollection; everything in the contract except the shape goes in `properties`. @param {any[]} objects */
export function toGeoJSON(objects) {
  return {
    type: 'FeatureCollection',
    features: objects.map(({ geometry, ...rest }) => ({ type: 'Feature', id: rest.id, geometry, properties: { ...rest, name: displayName(rest), label: statusLabel(rest) } })),
  };
}

/** The whole project. `objects` are untouched contract objects; `labels` repeats each one's label in plain words. @param {{objects:any[], selection:string[], bookings:any[], conflicts:any[], made_up:boolean}} project @param {string} at */
export function toProjectJSON({ objects, selection, bookings, conflicts, made_up }, at) {
  return {
    format: 'everyspace-spaces/0.1', contract: CONTRACT, exported_at: at, made_up,
    label_meanings: Object.fromEntries(Object.values(STATUS).map((s) => [s.label, s.text])),
    labels: Object.fromEntries(objects.map((o) => [o.id, statusLabel(o)])),
    selection, bookings, conflicts, objects,
  };
}

/** @param {Uint8Array} bytes */
function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Flat things (yard, driveway) get this thickness so a 3D viewer shows them, metres. */
const MIN_THICKNESS_M = 0.05;
/** @type {Record<string, number[]>} */
const COLORS = { observed: [0.55, 0.6, 0.65, 1], owner_confirmed: [0.06, 0.46, 0.43, 1], estimated: [0.85, 0.6, 0.25, 1], hypothetical: [0.5, 0.3, 0.8, 0.45] };

/** Closed block: roof, floor and walls. glTF is y-up, so north becomes -z. @param {number[][]} ring @param {number} base @param {number} top */
function block(ring, base, top) {
  const r = ccw(ring), n = r.length;
  const positions = [base, top].flatMap((h) => r.flatMap(([x, y]) => [x, h, -y]));
  const indices = [];
  for (const [a, b, c] of triangulate(r)) indices.push(a + n, b + n, c + n, c, b, a);
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; indices.push(i, j, j + n, i, j + n, i + n); }
  return { positions, indices };
}

/** glTF 2.0 with its data inside the file. Solid blocks only: no rooms, doors or windows. @param {any[]} objects */
export function toGltf(objects) {
  const [lng, lat] = objects[0].geometry.coordinates[0][0], proj = localProjection({ lat, lng });
  const statuses = Object.keys(STATUS), bufferViews = [], accessors = [], meshes = [], nodes = [], parts = [];
  let offset = 0;
  /** @param {Float32Array|Uint16Array} data @param {number} target */
  const view = (data, target) => {
    const bytes = new Uint8Array(data.buffer), size = Math.ceil(bytes.length / 4) * 4, padded = new Uint8Array(size);
    padded.set(bytes); parts.push(padded);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    offset += size;
    return bufferViews.length - 1;
  };
  for (const o of objects) {
    const { positions, indices } = block(ringFromGeometry(o.geometry, proj), o.elevation_m, o.elevation_m + Math.max(o.dimensions.height_m, MIN_THICKNESS_M));
    const pos = new Float32Array(positions), axis = [0, 1, 2].map((k) => pos.filter((_, i) => i % 3 === k));
    accessors.push({ bufferView: view(pos, 34962), componentType: 5126, count: pos.length / 3, type: 'VEC3', min: axis.map((a) => Math.min(...a)), max: axis.map((a) => Math.max(...a)) });
    accessors.push({ bufferView: view(new Uint16Array(indices), 34963), componentType: 5123, count: indices.length, type: 'SCALAR' });
    const name = `${o.keys?.name ?? o.id} (${statusLabel(o)})`;
    meshes.push({ name, primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1, material: statuses.indexOf(o.geometry_status) }] });
    nodes.push({ name, mesh: meshes.length - 1, extras: { id: o.id, geometry_status: o.geometry_status, label: statusLabel(o) } });
  }
  const bin = new Uint8Array(offset);
  let at = 0;
  for (const p of parts) { bin.set(p, at); at += p.length; }
  return {
    asset: { version: '2.0', generator: 'EverySpace spaces prototype' },
    scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes,
    materials: statuses.map((s) => ({ name: STATUS[/** @type {keyof typeof STATUS} */ (s)].label, doubleSided: true, alphaMode: COLORS[s][3] < 1 ? 'BLEND' : 'OPAQUE', pbrMetallicRoughness: { baseColorFactor: COLORS[s], metallicFactor: 0, roughnessFactor: 1 } })),
    accessors, bufferViews, buffers: [{ byteLength: offset, uri: `data:application/octet-stream;base64,${base64(bin)}` }],
  };
}
