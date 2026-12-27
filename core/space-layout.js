// @ts-check
// Where things are on the lot, from its outline, its building outlines and its street edge: the driveway strip beside the house and the
// biggest rectangle behind it that a backyard home could use. Works on a 0.5 m grid lined up with the street. Pure geometry.
import { localProjection, centroid, polygonAreaSqft, SQFT_PER_M2 } from './geometry.js';

export const CELL_M = 0.5;
export const SETBACK_M = 1.2192; // 4 ft, side and rear (state ADU law)
export const BUILDING_GAP_M = 1.8288; // 6 ft kept clear of other buildings (planning allowance, not a code finding)
export const CAR_LENGTH_M = 5.4864; // 18 ft stall
export const DRIVE_WIDTH_M = 2; // an 8 ft driveway, less the roof overhang the building outlines include
export const MAX_DRIVE_SPOTS = 3;
export const MAX_ADU_SQFT = 800;
const MIN_SIDE_M = 3.6576; // 12 ft

const outer = (/** @type {any} */ g) => (g?.type === 'MultiPolygon' ? [...g.coordinates].sort((a, b) => polygonAreaSqft({ type: 'Polygon', coordinates: b }) - polygonAreaSqft({ type: 'Polygon', coordinates: a }))[0][0] : g?.coordinates?.[0]) ?? [];
const inside = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number[][]} */ r) => {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
  return c;
};
const edgeDist = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number[][]} */ r) => {
  let d = Infinity;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const dx = r[i][0] - r[j][0], dy = r[i][1] - r[j][1], L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((x - r[j][0]) * dx + (y - r[j][1]) * dy) / L)) : 0;
    d = Math.min(d, Math.hypot(x - r[j][0] - t * dx, y - r[j][1] - t * dy));
  }
  return d;
};

/**
 * @param {{parcel:any, buildings:Array<{polygon:any}>, frontEdge:any}} g
 * @returns {null|{buildings:Array<{areaSqft:number, front:number, back:number}>, mainIndex:number, driveway:null|{lengthM:number, spots:number, polygon:any, reaches:number}, aduSite:null|{sqft:number, polygon:any}}}
 */
export function lotLayout(g) {
  const ring = outer(g?.parcel), fe = g?.frontEdge?.coordinates;
  if (ring.length < 4 || !Array.isArray(fe) || fe.length < 2) return null;
  const pr = localProjection(/** @type {any} */ (centroid(g.parcel)));
  const [A, B] = [pr.toXY(fe[0]), pr.toXY(fe[fe.length - 1])];
  const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
  if (!(len > 1)) return null;
  // u runs along the street edge, v away from the street
  const ux = (B[0] - A[0]) / len, uy = (B[1] - A[1]) / len;
  let vx = -uy, vy = ux;
  if (-A[0] * vx - A[1] * vy < 0) { vx = -vx; vy = -vy; }
  const uv = (/** @type {number[]} */ p) => { const [x, y] = pr.toXY(p); return [(x - A[0]) * ux + (y - A[1]) * uy, (x - A[0]) * vx + (y - A[1]) * vy]; };
  const back = (/** @type {number} */ u, /** @type {number} */ v) => pr.toLngLat([A[0] + u * ux + v * vx, A[1] + u * uy + v * vy]);
  const box = (/** @type {number} */ u0, /** @type {number} */ v0, /** @type {number} */ u1, /** @type {number} */ v1) => ({ type: 'Polygon', coordinates: [[back(u0, v0), back(u1, v0), back(u1, v1), back(u0, v1), back(u0, v0)]] });
  const lot = ring.map(uv), blds = (g.buildings ?? []).map((b) => outer(b.polygon).map(uv)).filter((r) => r.length >= 4);
  const info = blds.map((r, i) => ({ areaSqft: Math.round(polygonAreaSqft(g.buildings[i].polygon)), front: Math.min(...r.map((p) => p[1])), back: Math.max(...r.map((p) => p[1])) }));
  let mainIndex = -1;
  info.forEach((b, i) => { if (mainIndex < 0 || b.areaSqft > info[mainIndex].areaSqft) mainIndex = i; });
  const us = lot.map((p) => p[0]), vs = lot.map((p) => p[1]);
  const u0 = Math.min(...us), v0 = Math.min(...vs), W = Math.ceil((Math.max(...us) - u0) / CELL_M), H = Math.ceil((Math.max(...vs) - v0) / CELL_M);
  if (W < 4 || H < 4 || W * H > 400000) return { buildings: info, mainIndex, driveway: null, aduSite: null };
  const at = (/** @type {number} */ i, /** @type {number} */ j) => [u0 + (i + 0.5) * CELL_M, v0 + (j + 0.5) * CELL_M];
  const open = new Uint8Array(W * H), site = new Uint8Array(W * H);
  const main = mainIndex >= 0 ? info[mainIndex] : null;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const [u, v] = at(i, j);
    if (!inside(u, v, lot) || blds.some((r) => inside(u, v, r))) continue;
    open[j * W + i] = 1;
    if (main && v > (main.front + main.back) / 2 && edgeDist(u, v, lot) >= SETBACK_M && blds.every((r) => edgeDist(u, v, r) >= BUILDING_GAP_M)) site[j * W + i] = 1;
  }
  // driveway: a strip wide enough for a car along either side line, from the street back to the first thing in its way
  const need = Math.ceil(DRIVE_WIDTH_M / CELL_M);
  /** @type {any} */ let driveway = null;
  if (main) for (const side of [0, 1]) {
    let n = 0, lo = Infinity, hi = -Infinity;
    for (let j = 0; j < H; j++) {
      const row = Array.from({ length: W }, (_, k) => (side ? W - 1 - k : k));
      const s = row.findIndex((i) => inside(at(i, j)[0], at(i, j)[1], lot));
      if (s < 0) { if (n) break; continue; }
      let c = 0; while (s + c < W && c < need && open[j * W + row[s + c]]) c++;
      if (c < need) break;
      n++; lo = Math.min(lo, row[s], row[s + need - 1]); hi = Math.max(hi, row[s], row[s + need - 1]);
    }
    const lengthM = n * CELL_M;
    if (!driveway || lengthM > driveway.lengthM) driveway = { lengthM, reaches: v0 + lengthM, spots: Math.min(MAX_DRIVE_SPOTS, Math.floor(lengthM / CAR_LENGTH_M)), polygon: Number.isFinite(lo) ? (side ? box(u0 + (hi + 1 - need) * CELL_M, 0, u0 + (hi + 1) * CELL_M, lengthM) : box(u0 + lo * CELL_M, 0, u0 + (lo + need) * CELL_M, lengthM)) : null };
  }
  // backyard home: the largest all-clear rectangle (largest rectangle in a histogram, row by row)
  const h = new Int32Array(W); let best = 0; /** @type {number[]|null} */ let rect = null;
  const minCells = Math.ceil(MIN_SIDE_M / CELL_M);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) h[i] = site[j * W + i] ? h[i] + 1 : 0;
    for (let i = 0; i < W; i++) {
      let m = Infinity;
      for (let k = i; k < W && h[k] >= minCells; k++) { m = Math.min(m, h[k]); const w = k - i + 1; if (w >= minCells && w * m > best) { best = w * m; rect = [i, j - m + 1, k + 1, j + 1]; } }
    }
  }
  if (rect && best * CELL_M * CELL_M * SQFT_PER_M2 > MAX_ADU_SQFT) { // keep the part farthest from the street, no bigger than the state-law size
    const cells = MAX_ADU_SQFT / SQFT_PER_M2 / CELL_M / CELL_M, w0 = rect[2] - rect[0], d0 = rect[3] - rect[1];
    const w = Math.min(w0, Math.max(minCells, Math.ceil(Math.sqrt(cells)), Math.floor(cells / d0))), d = Math.min(d0, Math.floor(cells / w));
    rect = [rect[0], rect[3] - d, rect[0] + w, rect[3]]; best = w * d;
  }
  const aduSite = rect ? { sqft: Math.round(best * CELL_M * CELL_M * SQFT_PER_M2), polygon: box(u0 + rect[0] * CELL_M, v0 + rect[1] * CELL_M, u0 + rect[2] * CELL_M, v0 + rect[3] * CELL_M) } : null;
  return { buildings: info, mainIndex, driveway, aduSite };
}
