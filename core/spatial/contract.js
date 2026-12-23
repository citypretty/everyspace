// @ts-check
// The shared spatial object format, cp-contract/1.0: one plain object per part of a lot. Pure data helpers, no DOM.
// App-only facts (name, kind, rentable...) live in `keys`, so an object never needs a field the contract does not have.

export const CONTRACT = 'cp-contract/1.0';
export const CRS = 'EPSG:4326';
export const TYPES = ['parcel', 'building', 'space', 'street_segment', 'lane', 'sidewalk', 'tree', 'other'];

/** The four labels. `label` is the word people see; it travels with every export. */
export const STATUS = {
  observed: { label: 'seen', text: 'Seen in a picture or a public record.' },
  owner_confirmed: { label: 'confirmed by the owner', text: 'The owner said this is right.' },
  estimated: { label: 'estimated', text: 'Our best guess. It can be wrong.' },
  hypothetical: { label: 'imagined', text: 'An idea. It is not there today.' },
};

/** Limits for what an owner can type, metres. */
export const DIMENSION_LIMITS = { width_m: [0.2, 500], length_m: [0.2, 500], height_m: [0, 100] };
export const NOTE_MAX = 500;

/** @param {any} o */
export const statusLabel = (o) => STATUS[o.geometry_status]?.label ?? 'unknown';
/** Name for any sentence or file. An imagined thing always says so. @param {any} o */
export const displayName = (o) => `${o.keys?.name ?? o.id}${o.geometry_status === 'hypothetical' ? ' (imagined)' : ''}`;
/** @param {any} o @param {string} type @returns {string[]} */
export const targets = (o, type) => o.relations.filter((r) => r.type === type).map((r) => r.target);
/** Same ground on purpose, such as a parking spot on the driveway. @param {any} a @param {any} b */
export const isPartOf = (a, b) => targets(a, 'part_of').includes(b.id) || targets(b, 'part_of').includes(a.id);

/** Only a plan the owner gave counts. Nothing here ever draws or guesses an interior. @param {any} o */
export const hasFloorPlan = (o) => o.sources.some((s) => s.kind === 'floor_plan' && s.provided_by === 'owner');

/** Fills the contract's defaults. @param {any} part */
export function makeObject(part) {
  return {
    contract: CONTRACT, id: part.id, type: part.type ?? 'other', geometry: part.geometry, crs: CRS,
    elevation_m: part.elevation_m ?? 0, dimensions: part.dimensions, geometry_status: part.geometry_status ?? 'estimated',
    relations: part.relations ?? [], keys: part.keys ?? {}, sources: part.sources ?? [], measured_at: part.measured_at ?? null,
    confidence: part.confidence ?? null, uncertainty_m: part.uncertainty_m ?? null, scenario_id: part.scenario_id ?? null,
    version: part.version ?? 1, edits: part.edits ?? [],
  };
}

/** Returns a list of problems; an empty list means the object is valid. @param {any} o @returns {string[]} */
export function validateObject(o) {
  const bad = [];
  if (!o || typeof o !== 'object') return ['not an object'];
  if (o.contract !== CONTRACT) bad.push('contract');
  if (typeof o.id !== 'string' || !o.id) bad.push('id');
  if (!TYPES.includes(o.type)) bad.push('type');
  if (o.crs !== CRS) bad.push('crs');
  if (!Object.hasOwn(STATUS, o.geometry_status)) bad.push('geometry_status');
  const rings = o.geometry?.type === 'Polygon' ? o.geometry.coordinates : null;
  if (!Array.isArray(rings) || rings.length !== 1) bad.push('geometry: one Polygon ring, no holes');
  else {
    const r = rings[0];
    if (r.length < 4 || r.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) bad.push('geometry: ring');
    else if (r[0][0] !== r.at(-1)[0] || r[0][1] !== r.at(-1)[1]) bad.push('geometry: ring is not closed');
  }
  if (!Number.isFinite(o.elevation_m)) bad.push('elevation_m');
  for (const k of ['width_m', 'length_m', 'height_m']) if (!(Number.isFinite(o.dimensions?.[k]) && o.dimensions[k] >= 0)) bad.push(`dimensions.${k}`);
  if (!Array.isArray(o.relations) || o.relations.some((r) => !r?.type || !r?.target)) bad.push('relations');
  if (!Array.isArray(o.sources)) bad.push('sources');
  if (!Array.isArray(o.edits)) bad.push('edits');
  if (!Number.isInteger(o.version) || o.version < 1) bad.push('version');
  if (o.geometry_status === 'hypothetical' && !o.scenario_id) bad.push('scenario_id: an imagined object must name its scenario');
  return bad;
}
