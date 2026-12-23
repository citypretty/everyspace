// @ts-check
// Flat geometry in metres on a local plane (x east, y north). Rings here are open: the first point is not repeated.
// Simple polygons without holes, convex or not. Built for one lot, not for survey work.
import { localProjection } from '../geometry.js';

/** @typedef {number[]} P */
/** @typedef {P[]} RingXY */

export { localProjection };

/** GeoJSON Polygon -> open ring in metres. @param {any} geometry @param {any} proj @returns {RingXY} */
export const ringFromGeometry = (geometry, proj) => geometry.coordinates[0].slice(0, -1).map(proj.toXY);

/** Open ring in metres -> closed, counter-clockwise GeoJSON Polygon. @param {RingXY} ring @param {any} proj */
export function geometryFromRing(ring, proj) {
  const pts = ccw(ring).map(proj.toLngLat);
  return { type: 'Polygon', coordinates: [[...pts, [...pts[0]]]] };
}

/** @param {RingXY} r */
export function signedArea(r) {
  let a = 0;
  for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}
/** @param {RingXY} r */
export const area = (r) => Math.abs(signedArea(r));
/** @param {RingXY} r @returns {RingXY} */
export const ccw = (r) => (signedArea(r) < 0 ? [...r].reverse() : r);

/** @param {RingXY} r @returns {[number, number, number, number]} minX, minY, maxX, maxY */
export function bbox(r) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [x, y] of r) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
  return [a, b, c, d];
}

/** @param {P} o @param {P} a @param {P} b */
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** @param {P} p @param {RingXY} r */
export function pointInRing(p, r) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Ear clipping. Returns index triples, counter-clockwise, into ccw(ring). @param {RingXY} ring @returns {number[][]} */
export function triangulate(ring) {
  const r = ccw(ring), idx = r.map((_, i) => i), out = [];
  let guard = r.length * r.length;
  while (idx.length > 3 && guard-- > 0) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length];
      const turn = cross(r[a], r[b], r[c]);
      if (turn < -1e-12) continue;
      const blocked = turn > 1e-12 && idx.some((k) => k !== a && k !== b && k !== c
        && cross(r[a], r[b], r[k]) >= -1e-12 && cross(r[b], r[c], r[k]) >= -1e-12 && cross(r[c], r[a], r[k]) >= -1e-12);
      if (blocked) continue;
      if (turn > 1e-12) out.push([a, b, c]); // a straight-line point is dropped without a triangle
      idx.splice(i, 1); cut = true; break;
    }
    if (!cut) break; // a self-crossing ring: stop rather than loop
  }
  if (idx.length === 3) out.push([idx[0], idx[1], idx[2]]);
  return out;
}

/** Part of `subject` inside the convex, counter-clockwise ring `clip` (Sutherland-Hodgman). @param {RingXY} subject @param {RingXY} clip */
function clipConvex(subject, clip) {
  let out = subject;
  for (let i = 0; i < clip.length && out.length; i++) {
    const a = clip[i], b = clip[(i + 1) % clip.length], from = out;
    out = [];
    for (let j = 0; j < from.length; j++) {
      const p = from[j], q = from[(j + 1) % from.length], dp = cross(a, b, p), dq = cross(a, b, q);
      if (dp >= 0) out.push(p);
      if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) { const t = dp / (dp - dq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    }
  }
  return out;
}

/** Area two footprints share, square metres; 0 when they only touch. @param {RingXY} a @param {RingXY} b */
export function overlapArea(a, b) {
  const A = bbox(a), B = bbox(b);
  if (A[2] <= B[0] || B[2] <= A[0] || A[3] <= B[1] || B[3] <= A[1]) return 0;
  const ra = ccw(a), rb = ccw(b), tb = triangulate(b).map((t) => t.map((i) => rb[i]));
  let sum = 0;
  for (const t of triangulate(a)) for (const u of tb) sum += area(clipConvex(t.map((i) => ra[i]), u));
  return sum;
}

/** @param {P} p @param {P} a @param {P} b */
function pointToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Smallest gap between two footprints, metres; 0 when they touch or overlap. @param {RingXY} a @param {RingXY} b */
export function gap(a, b) {
  if (pointInRing(a[0], b) || pointInRing(b[0], a)) return 0;
  let best = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i], a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j], b2 = b[(j + 1) % b.length];
      if (cross(a1, a2, b1) * cross(a1, a2, b2) < 0 && cross(b1, b2, a1) * cross(b1, b2, a2) < 0) return 0;
      best = Math.min(best, pointToSegment(a1, b1, b2), pointToSegment(b1, a1, a2));
    }
  }
  return best;
}

/** Side by side: closer than `tolerance` metres without covering the same ground. @param {RingXY} a @param {RingXY} b */
export const adjacent = (a, b, tolerance = 0.3) => gap(a, b) <= tolerance && overlapArea(a, b) < 0.01;

/** Unit vector of the first side: "width" runs along it, "length" runs across it. @param {RingXY} r @returns {P} */
function axis(r) {
  const dx = r[1][0] - r[0][0], dy = r[1][1] - r[0][1], l = Math.hypot(dx, dy);
  return [dx / l, dy / l];
}
/** @param {RingXY} r */
function along(r) {
  const [ux, uy] = axis(r);
  return r.map(([x, y]) => [x * ux + y * uy, -x * uy + y * ux]);
}

/** Outside width and length of a footprint. @param {RingXY} r */
export function extents(r) {
  const [a, b, c, d] = bbox(along(r));
  return { width_m: c - a, length_m: d - b };
}

/** Stretches a footprint to a new width and length, keeping its middle and direction. @param {RingXY} r @param {number} width @param {number} length @returns {RingXY} */
export function resizeRing(r, width, length) {
  const [ux, uy] = axis(r), q = along(r), [a, b, c, d] = bbox(q);
  const mx = (a + c) / 2, my = (b + d) / 2, sx = width / (c - a), sy = length / (d - b);
  return q.map(([u, v]) => { const x = mx + (u - mx) * sx, y = my + (v - my) * sy; return [x * ux - y * uy, x * uy + y * ux]; });
}
