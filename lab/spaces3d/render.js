// @ts-check
// A small picture engine for one lot: footprints pushed up into blocks, drawn on a 2D canvas from back to front.
// The flat plan is the same view seen straight from above. Nothing moves by itself, and nothing is redrawn unless it changed.
import { statusLabel } from '../../core/spatial/contract.js';
import { bbox, ccw, pointInRing } from '../../core/spatial/geometry.js';

const INK = '#0f1720', ACCENT = '#0f766e';
const PITCH_3D = (50 * Math.PI) / 180;
/** The first 3D view: a little from the side, so the house does not hide the pool. */
export const START_YAW = Math.PI / 6;
/** Too small for names: fewer pixels per metre than this, or zoomed out past this. Imagined things keep theirs. */
const LABEL_MIN_SCALE = 5, LABEL_MIN_ZOOM = 0.75;
/** Half of a 44 px finger target. */
const FINGER = 22;

/** @type {Record<string, string>} */
const FILL = {
  street: '#c3cad1', lot: '#eceadf', yard: '#b9d9a4', pool: '#8fcbe6', driveway: '#d3d6da', parking_spot: '#e6e8eb', path: '#e4d5b4', entrance: '#8a6d45', event_area: '#d9c9f2',
  house: '#e9c9a8', adu: '#f0d8a0', guesthouse: '#e8bfae', garage: '#cfc4b8', shed: '#c9b59a', ev_charger: '#cdb8f0', tree: '#7fae74',
};
const FLAT_ORDER = ['street', 'lot', 'yard', 'driveway', 'path', 'pool', 'parking_spot', 'event_area'];

/** @param {string} hex @param {number} f */
const shade = (hex, f) => `rgb(${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * f)).join(',')})`;

/** One 12 px tile per label: plain, dots, stripes, crosses. The difference never depends on colour. @param {string} status */
function tile(status) {
  const c = document.createElement('canvas');
  c.width = c.height = 12;
  const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  g.strokeStyle = g.fillStyle = 'rgba(15,23,32,.55)';
  g.lineWidth = 1.5;
  if (status === 'owner_confirmed') { g.beginPath(); g.arc(3, 3, 1.5, 0, 7); g.arc(9, 9, 1.5, 0, 7); g.fill(); }
  if (status === 'estimated' || status === 'hypothetical') { g.beginPath(); for (const d of [-12, 0, 12]) { g.moveTo(d, 12); g.lineTo(d + 12, 0); } g.stroke(); }
  if (status === 'hypothetical') { g.beginPath(); for (const d of [-12, 0, 12]) { g.moveTo(d, 0); g.lineTo(d + 12, 12); } g.stroke(); }
  return c;
}
/** @type {Record<string, number[]>} */
const DASH = { observed: [], owner_confirmed: [], estimated: [7, 4], hypothetical: [2, 3] };

/** Sharp canvas at the screen's own density. @param {HTMLCanvasElement} canvas @param {number} w @param {number} h */
function fit(canvas, w, h) {
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return g;
}

/** The legend uses the very same patterns as the picture. @param {HTMLCanvasElement} canvas @param {string} status */
export function drawSwatch(canvas, status) {
  const g = fit(canvas, 36, 24);
  g.fillStyle = '#ffffff'; g.fillRect(1, 1, 34, 22);
  g.fillStyle = /** @type {CanvasPattern} */ (g.createPattern(tile(status), 'repeat')); g.fillRect(1, 1, 34, 22);
  g.strokeStyle = INK; g.lineWidth = status === 'owner_confirmed' ? 2.5 : 1.5; g.setLineDash(DASH[status]); g.strokeRect(1.5, 1.5, 33, 21);
}

/** @param {HTMLCanvasElement} canvas */
export function createView(canvas) {
  const state = { flat: true, yaw: START_YAW, zoom: 1, pan: [0, 0], selected: new Set(), focus: /** @type {string|null} */ (null) };
  /** @type {{o:any, ring:number[][], top:number, base:number, kind:string}[]} */
  let scene = [];
  /** @type {{id:string, polys:number[][][], c:number[], small:boolean}[]} */
  let drawn = [];
  let size = [0, 0], centre = [0, 0], queued = false, frames = 0;
  /** @type {Record<string, CanvasPattern>} */
  let patterns = {};
  let g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));

  /** Projection for the current turn; `s` is pixels per metre. */
  function camera() {
    const pitch = state.flat ? Math.PI / 2 : PITCH_3D, yaw = state.flat ? 0 : state.yaw;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), sp = Math.sin(pitch), cp = state.flat ? 0 : Math.cos(pitch);
    /** @param {number[]} p @param {number} z */
    const raw = ([x, y], z) => { const dx = x - centre[0], dy = y - centre[1]; return [dx * cy - dy * sy, -(dx * sy + dy * cy) * sp - z * cp]; };
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const { ring, top, kind } of scene) {
      if (kind === 'street') continue; // the street may run off the picture
      for (const p of ring) for (const z of [0, top]) { const [x, y] = raw(p, z); a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
    }
    const [w, h] = size, s = Math.min((w - 24) / (c - a), (h - 40) / (d - b)) * state.zoom;
    const ox = w / 2 - ((a + c) / 2) * s + state.pan[0], oy = h / 2 - ((b + d) / 2) * s + state.pan[1];
    return { s, /** @param {number[]} p @param {number} z */ to: (p, z) => { const [x, y] = raw(p, z); return [ox + x * s, oy + y * s]; }, /** @param {number[]} p */ depth: (p) => (p[0] - centre[0]) * sy + (p[1] - centre[1]) * cy };
  }

  /** @param {number[][]} poly */
  const trace = (poly) => { g.beginPath(); poly.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); };

  /** @param {typeof scene[number]} item @param {ReturnType<typeof camera>} cam */
  function drawPart({ o, ring, base, top, kind }, cam) {
    const on = state.selected.has(o.id), status = o.geometry_status, fill = on ? '#5fc4b8' : FILL[kind] ?? '#d8d2c8';
    const roof = ring.map((p) => cam.to(p, top)), polys = [roof];
    g.globalAlpha = status === 'hypothetical' ? 0.72 : 1;
    if (top > base && !state.flat) {
      const walls = [];
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length], a = roof[i], b = roof[(i + 1) % ring.length];
        if (a[0] < b[0]) walls.push({ poly: [a, b, cam.to(q, base), cam.to(p, base)], d: cam.depth(p) + cam.depth(q), f: 0.68 + 0.2 * Math.abs((q[0] - p[0]) / Math.hypot(q[0] - p[0], q[1] - p[1])) });
      }
      walls.sort((m, n) => n.d - m.d);
      g.setLineDash(DASH[status]); g.lineWidth = 1; g.strokeStyle = INK;
      for (const w of walls) { trace(w.poly); g.fillStyle = shade(fill, w.f); g.fill(); g.stroke(); polys.push(w.poly); }
    }
    trace(roof);
    g.fillStyle = fill; g.fill();
    if (kind !== 'street' && kind !== 'lot' && status !== 'observed') { g.fillStyle = patterns[status]; g.fill(); }
    g.globalAlpha = 1;
    g.setLineDash(DASH[status]); g.strokeStyle = on ? ACCENT : INK;
    g.lineWidth = on ? 3.5 : status === 'owner_confirmed' ? 2 : 1;
    g.stroke();
    if (state.focus === o.id) { g.setLineDash([]); g.strokeStyle = '#ffffff'; g.lineWidth = 7; g.stroke(); g.strokeStyle = INK; g.lineWidth = 3; g.stroke(); }
    const [x1, y1, x2, y2] = bbox(polys.flat());
    // an L-shaped yard: write the name on the yard itself, not in the hole of the L
    let c = [(x1 + x2) / 2, (y1 + y2) / 2];
    const [rx1, ry1, rx2, ry2] = bbox(roof);
    if (!pointInRing([(rx1 + rx2) / 2, (ry1 + ry2) / 2], roof)) c = [(roof[0][0] + roof[1][0]) / 2, (roof[0][1] + roof[2][1]) / 2];
    drawn.push({ id: o.id, polys, c, small: Math.min(x2 - x1, y2 - y1) < FINGER * 2 });
  }

  /** Names go on last, most important first, and only where there is room. @param {number} s */
  function drawLabels(s) {
    const rank = (/** @type {any} */ o) => (o.geometry_status === 'hypothetical' ? 0 : o.id === state.focus ? 1 : state.selected.has(o.id) ? 2 : o.keys.rentable ? 3 : 4);
    const placed = /** @type {number[][]} */ ([]), at = new Map(drawn.map((d) => [d.id, d.c]));
    g.font = '600 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.setLineDash([]);
    for (const { o, kind } of [...scene].sort((a, b) => rank(a.o) - rank(b.o))) {
      const must = rank(o) < 2;
      if (((s < LABEL_MIN_SCALE || state.zoom < LABEL_MIN_ZOOM) && !must) || kind === 'lot') continue;
      const lines = [`${state.selected.has(o.id) ? '✓ ' : ''}${o.keys.name}`, statusLabel(o).replace(' by the owner', '')]; // short, so more names fit
      const w = Math.max(...lines.map((t) => g.measureText(t).width)) + 10, h = 31, [x, y] = /** @type {number[]} */ (at.get(o.id));
      const spots = [[0, 0], [0, -h * 0.8], [0, h * 0.8], [w * 0.6, 0], [-w * 0.6, 0]].map(([dx, dy]) => {
        const l = Math.max(2, Math.min(size[0] - w - 2, x + dx - w / 2)), t = Math.max(2, Math.min(size[1] - h - 2, y + dy - h / 2));
        return [l, t, l + w, t + h];
      });
      const free = spots.find((b) => !placed.some((q) => b[0] < q[2] && q[0] < b[2] && b[1] < q[3] && q[1] < b[3])) ?? (must ? spots[0] : null);
      if (!free || x < 0 || y < 0 || x > size[0] || y > size[1]) continue;
      placed.push(free);
      g.fillStyle = 'rgba(255,255,255,.94)'; g.fillRect(free[0], free[1], w, h);
      if (state.selected.has(o.id)) { g.strokeStyle = ACCENT; g.lineWidth = 2; g.strokeRect(free[0], free[1], w, h); }
      g.fillStyle = INK; g.fillText(lines[0], (free[0] + free[2]) / 2, free[1] + 10);
      g.fillStyle = '#3a4652'; g.fillText(lines[1], (free[0] + free[2]) / 2, free[1] + 22);
    }
  }

  function draw() {
    if (!size[0] || !scene.length) return;
    frames++;
    canvas.dataset.frames = String(frames);
    const cam = camera();
    drawn = [];
    g.setLineDash([]); g.globalAlpha = 1; g.lineJoin = 'round';
    g.fillStyle = '#f6f8f9'; g.fillRect(0, 0, size[0], size[1]);
    const flat = scene.filter((i) => i.top <= i.base).sort((a, b) => FLAT_ORDER.indexOf(a.kind) - FLAT_ORDER.indexOf(b.kind));
    const middle = (/** @type {number[][]} */ r) => r.reduce((n, p) => n + cam.depth(p), 0) / r.length;
    const solid = scene.filter((i) => i.top > i.base).map((i) => ({ i, d: middle(i.ring) })).sort((a, b) => b.d - a.d).map(({ i }) => i);
    for (const item of [...flat, ...solid]) drawPart(item, cam);
    drawLabels(cam.s);
  }

  function invalidate() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; draw(); });
  }

  return {
    state,
    draw,
    get frames() { return frames; },
    /** @param {any[]} objects @param {any} proj */
    setScene(objects, proj) {
      scene = objects.map((o) => ({ o, ring: ccw(o.geometry.coordinates[0].slice(0, -1).map(proj.toXY)), base: o.elevation_m, top: o.elevation_m + o.dimensions.height_m, kind: o.keys.kind }));
      const [a, b, c, d] = bbox(scene.flatMap((i) => i.ring));
      centre = [(a + c) / 2, (b + d) / 2];
      invalidate();
    },
    /** Redraws only if something is really different. @param {Partial<typeof state>} change */
    set(change) {
      let changed = false;
      for (const [k, v] of Object.entries(change)) {
        const old = /** @type {any} */ (state)[k];
        const same = v instanceof Set ? v.size === old.size && [...v].every((x) => old.has(x)) : Array.isArray(v) ? v.every((x, i) => x === old[i]) : v === old;
        if (!same) { /** @type {any} */ (state)[k] = v instanceof Set ? new Set(v) : v; changed = true; }
      }
      if (changed) invalidate();
    },
    /** @param {number} w @param {number} h */
    resize(w, h) {
      if (w === size[0] && h === size[1]) return;
      size = [w, h];
      g = fit(canvas, w, h);
      patterns = Object.fromEntries(Object.keys(DASH).map((s) => [s, /** @type {CanvasPattern} */ (g.createPattern(tile(s), 'repeat'))]));
      invalidate();
    },
    /** Moves the picture so a part sits in the middle. @param {string} id */
    centreOn(id) {
      const d = drawn.find((x) => x.id === id);
      if (d) this.set({ pan: [state.pan[0] + size[0] / 2 - d.c[0], state.pan[1] + size[1] / 2 - d.c[1]] });
    },
    /** Which part is under the finger. Small parts can be hit from up to 22 px away. @param {number} x @param {number} y */
    pick(x, y) {
      const hit = [...drawn].reverse().find((d) => d.polys.some((p) => pointInRing([x, y], p)));
      const dist = (/** @type {{c:number[]}} */ d) => Math.hypot(d.c[0] - x, d.c[1] - y);
      const near = drawn.filter((d) => d.small && dist(d) <= FINGER).sort((a, b) => dist(a) - dist(b))[0];
      return (near && (!hit || dist(near) < dist(hit)) ? near : hit)?.id ?? null;
    },
    /** @param {string} id */
    centreOf: (id) => drawn.find((d) => d.id === id)?.c ?? null,
  };
}
