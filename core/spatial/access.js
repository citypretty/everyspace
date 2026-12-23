// @ts-check
// How people reach each part from the street. `access_via` relations are the steps; several of them are alternatives.
import { targets } from './contract.js';

export const STREET = 'street_segment';

/** @param {any[]} objects @returns {Map<string, any>} */
export const byId = (objects) => new Map(objects.map((o) => [o.id, o]));

/** Can someone walk from `id` to a street without stepping on any part in `avoid`? @param {Map<string, any>} map @param {string} id @param {Set<string>} [avoid] */
export function reachesStreet(map, id, avoid = new Set()) {
  const seen = new Set([id]), queue = [id];
  while (queue.length) {
    const o = map.get(/** @type {string} */ (queue.pop()));
    if (!o) continue;
    if (o.type === STREET) return true;
    for (const t of targets(o, 'access_via')) if (!seen.has(t) && !avoid.has(t)) { seen.add(t); queue.push(t); }
  }
  return false;
}

/** True when every way to `id` goes through `through`. @param {Map<string, any>} map @param {string} id @param {string} through */
export const mustPass = (map, id, through) => id !== through && reachesStreet(map, id) && !reachesStreet(map, id, new Set([through]));
