// @ts-check
// What an owner can change. Every function returns a NEW object with the change recorded in `edits`; the time is passed in.
import { DIMENSION_LIMITS, NOTE_MAX } from './contract.js';
import { geometryFromRing, resizeRing, ringFromGeometry } from './geometry.js';

/** @param {any} o @param {any} change @param {any[]} entries @param {string} at */
const record = (o, change, entries, at) => ({ ...o, ...change, version: o.version + 1, edits: [...o.edits, ...entries.map((e) => ({ at, by: 'owner', ...e }))] });

/**
 * New width, length or height in metres. A size that was seen or confirmed becomes "estimated" until the owner confirms
 * it; an imagined thing stays imagined. Throws RangeError on a size that cannot be right.
 * @param {any} o @param {{width_m?:number, length_m?:number, height_m?:number}} dims @param {string} at @param {any} proj
 */
export function editDimensions(o, dims, at, proj) {
  const entries = [], next = { ...o.dimensions };
  for (const [k, [lo, hi]] of Object.entries(DIMENSION_LIMITS)) {
    const v = dims[k];
    if (v === undefined || v === next[k]) continue;
    if (!Number.isFinite(v) || v < lo || v > hi) throw new RangeError(`${k} must be between ${lo} and ${hi} metres`);
    entries.push({ field: `dimensions.${k}`, from: next[k], to: v });
    next[k] = v;
  }
  if (!entries.length) return o;
  const flat = next.width_m === o.dimensions.width_m && next.length_m === o.dimensions.length_m;
  const geometry = flat ? o.geometry : geometryFromRing(resizeRing(ringFromGeometry(o.geometry, proj), next.width_m, next.length_m), proj);
  const geometry_status = o.geometry_status === 'hypothetical' ? 'hypothetical' : 'estimated';
  if (geometry_status !== o.geometry_status) entries.push({ field: 'geometry_status', from: o.geometry_status, to: geometry_status });
  return record(o, { dimensions: next, geometry, geometry_status, measured_at: at, confidence: null, uncertainty_m: null }, entries, at);
}

/** An imagined thing cannot be confirmed: nobody can confirm what is not there. @param {any} o */
export const canConfirm = (o) => o.geometry_status !== 'hypothetical' && o.geometry_status !== 'owner_confirmed';

/** "I confirm this". @param {any} o @param {string} at */
export function confirmObject(o, at) {
  if (o.geometry_status === 'hypothetical') throw new Error('An imagined thing cannot be confirmed.');
  if (!canConfirm(o)) return o;
  return record(o, { geometry_status: 'owner_confirmed', measured_at: at, sources: [...o.sources, { kind: 'owner', name: 'Confirmed by the owner', at }] },
    [{ field: 'geometry_status', from: o.geometry_status, to: 'owner_confirmed' }], at);
}

/** @param {any} o @param {string} text @param {string} at */
export function addNote(o, text, at) {
  const note = String(text).trim().slice(0, NOTE_MAX);
  return note ? record(o, {}, [{ field: 'note', from: null, to: note }], at) : o;
}
