// @ts-check
// Rules that spot clashes between the parts an owner wants to rent. Pure functions: same input, same answer.
// They use only what is recorded (relations, footprints, bookings). They never guess doors, windows or rooms.
import { displayName, isPartOf, targets } from './contract.js';
import { byId, mustPass, reachesStreet } from './access.js';
import { gap, localProjection, overlapArea, ringFromGeometry } from './geometry.js';

/** @typedef {{id:string, object_id:string, start:string, end:string}} Booking  local times, 'YYYY-MM-DDTHH:MM' */
/** @typedef {{rule:string, level:'conflict'|'check', objects:string[], title:string, text:string}} Conflict */
/** @typedef {{map:Map<string, any>, picked:any[], ids:Set<string>, ring:(o:any)=>number[][], bookings:Booking[]}} Site */

const DWELLINGS = new Set(['house', 'adu', 'guesthouse']);
const OUTDOORS = new Set(['yard', 'pool', 'event_area']);
/** A home this close to a rented outdoor area can see and hear it, metres. */
export const PRIVACY_GAP_M = 3;
/** Smaller overlaps are drawing noise, square metres. */
export const OVERLAP_MIN_M2 = 0.5;
const SQFT = 10.7639;

/** @param {any[]} os */
const names = (os) => {
  const n = os.map(displayName);
  return n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`;
};
/** @param {string} rule @param {any[]} os @param {string} title @param {string} text @param {'conflict'|'check'} [level] @returns {Conflict} */
const make = (rule, os, title, text, level = 'conflict') => ({ rule, level, objects: os.map((o) => o.id), title, text });
/** @template T @param {T[]} list @returns {[T, T][]} */
const pairs = (list) => list.flatMap((a, i) => list.slice(i + 1).map((b) => /** @type {[T, T]} */ ([a, b])));

/** @param {any[]} objects @param {Iterable<string>} selected @param {Booking[]} [bookings] @returns {Site} */
export function makeSite(objects, selected, bookings = []) {
  const ids = new Set(selected), cache = new Map();
  const [lng, lat] = objects[0]?.geometry.coordinates[0][0] ?? [0, 0];
  const proj = localProjection({ lat, lng });
  return {
    map: byId(objects), ids, bookings, picked: objects.filter((o) => ids.has(o.id)),
    ring: (o) => { if (!cache.has(o.id)) cache.set(o.id, ringFromGeometry(o.geometry, proj)); return cache.get(o.id); },
  };
}

/** Two rented parts whose guests must use the same entrance. @param {Site} s */
export function sharedEntrance(s) {
  return [...s.map.values()].filter((o) => o.keys.kind === 'entrance').flatMap((door) => {
    const users = s.picked.filter((o) => mustPass(s.map, o.id, door.id));
    return users.length < 2 ? [] : [make('shared_entrance', [...users, door], 'One entrance for several guests',
      `Guests of ${names(users)} all come in by the ${displayName(door)}. Give each one a clear arrival time or their own code.`)];
  });
}

/** An amenity used by two rentals, or rented out while another rental uses it. @param {Site} s */
export function sharedAmenity(s) {
  return [...s.map.values()].flatMap((a) => {
    const users = s.picked.filter((o) => targets(o, 'uses').includes(a.id));
    if (s.ids.has(a.id) && users.length) {
      return [make('shared_amenity', [a, ...users], `${displayName(a)} promised twice`, `You rent out the ${displayName(a)}, but guests of ${names(users)} use it too. Choose who gets it, or set hours.`)];
    }
    return users.length < 2 ? [] : [make('shared_amenity', [a, ...users], `${displayName(a)} is shared`, `Guests of ${names(users)} would all use the ${displayName(a)}. Set hours, or give it to one of them.`)];
  });
}

/** More cars than spots, and cars that block a door. @param {Site} s */
export function parking(s) {
  const out = [];
  const taken = (o) => s.ids.has(o.id) || targets(o, 'part_of').some((t) => s.ids.has(t));
  const spots = [...s.map.values()].filter((o) => o.keys.kind === 'parking_spot');
  const free = spots.filter((o) => !taken(o));
  const users = s.picked.filter((o) => o.keys.parking_needed > 0);
  const need = users.reduce((n, o) => n + o.keys.parking_needed, 0);
  if (need > free.length) {
    out.push(make('parking', users, 'Not enough parking', `${names(users)} would need about ${need} parking ${need === 1 ? 'spot' : 'spots'}. You have ${free.length} free. Rent fewer parts at once, or tell guests to park elsewhere.`));
  }
  const blocks = (o) => targets(o, 'blocks').filter((t) => s.ids.has(t)).map((t) => s.map.get(t));
  const harmless = free.filter((o) => !blocks(o).length).length;
  for (const spot of spots) {
    const hit = blocks(spot);
    if (hit.length && (taken(spot) || need > harmless)) out.push(make('parking', [spot, ...hit], 'Blocked driveway', `A car on ${displayName(spot)} blocks the way to the ${names(hit)}. Keep that spot empty when the ${names(hit)} is rented.`));
  }
  return out;
}

/** A rented home that faces, or sits right beside, another rented part. @param {Site} s */
export function privacy(s) {
  return pairs(s.picked).flatMap(([a, b]) => {
    const looks = targets(a, 'overlooks').includes(b.id) ? [a, b] : targets(b, 'overlooks').includes(a.id) ? [b, a] : null;
    if (looks) return [make('privacy', looks, 'Privacy', `The ${displayName(looks[0])} looks onto the ${displayName(looks[1])}. Those guests can see each other. Think about a screen or plants.`)];
    const [home, out] = DWELLINGS.has(a.keys.kind) ? [a, b] : [b, a];
    if (!DWELLINGS.has(home.keys.kind) || !OUTDOORS.has(out.keys.kind)) return [];
    const m = gap(s.ring(home), s.ring(out));
    return m > PRIVACY_GAP_M ? [] : [make('privacy', [home, out], 'Privacy', `The ${displayName(home)} is about ${Math.max(1, Math.round(m * 3.28084))} ft from the ${displayName(out)}. Those guests may see and hear each other.`)];
  });
}

/** @param {Booking} b */
const when = (b) => `${b.start.replace('T', ' ')} to ${b.end.replace('T', ' ')}`;
/** Two bookings at the same time on the same ground. End time equal to the next start time is fine. @param {Site} s */
export function doubleBooking(s) {
  return pairs(s.bookings.filter((b) => s.ids.has(b.object_id) && s.map.has(b.object_id) && b.start < b.end)).flatMap(([x, y]) => {
    if (!(x.start < y.end && y.start < x.end)) return [];
    const a = s.map.get(x.object_id), b = s.map.get(y.object_id);
    if (a !== b && !isPartOf(a, b) && overlapArea(s.ring(a), s.ring(b)) < OVERLAP_MIN_M2) return [];
    const who = a === b ? `The ${displayName(a)} is booked twice` : `The ${displayName(a)} and the ${displayName(b)} share ground and are both booked`;
    return [make('double_booking', a === b ? [a] : [a, b], 'Two bookings at once', `${who}: ${when(x)}, and ${when(y)}. Move one of them.`)];
  });
}

/** A part people can only reach by walking through another rented part. @param {Site} s */
export function accessLimits(s) {
  return s.picked.flatMap((o) => {
    if (!reachesStreet(s.map, o.id)) return [make('access', [o], 'No way in is recorded', `We do not know how guests reach the ${displayName(o)}. Tell us the way in.`, 'check')];
    const others = s.picked.filter((x) => x !== o && !isPartOf(o, x)); // the same ground is the overlap rule's job
    if (reachesStreet(s.map, o.id, new Set(others.map((x) => x.id)))) return [];
    const always = others.filter((x) => mustPass(s.map, o.id, x.id));
    // several ways in, all rented: name the ones that would open a way if they were free
    const opens = others.filter((x) => reachesStreet(s.map, o.id, new Set(others.filter((y) => y !== x).map((y) => y.id))));
    const via = always.length ? always : opens.length ? opens : others;
    return [make('access', [o, ...via], 'The way in crosses another rental', `Guests can only reach the ${displayName(o)} through the ${names(via)}, which you also rent out. Do not rent both to different people at the same time.`)];
  });
}

/** Rented parts that cover the same ground, and drawings that do not fit together. @param {Site} s */
export function overlaps(s) {
  const out = [];
  for (const [a, b] of pairs([...s.map.values()].filter((o) => o.type !== 'parcel' && o.type !== 'street_segment'))) {
    const both = s.ids.has(a.id) && s.ids.has(b.id);
    if (!both && (isPartOf(a, b) || !(s.ids.has(a.id) || s.ids.has(b.id)))) continue;
    const m2 = overlapArea(s.ring(a), s.ring(b));
    if (m2 < OVERLAP_MIN_M2) continue;
    const size = `about ${Math.round(m2 * SQFT).toLocaleString('en-US')} sq ft`;
    out.push(both
      ? make('overlap', [a, b], 'Same ground, two rentals', `The ${displayName(a)} and the ${displayName(b)} cover the same ground (${size}). Rent one or the other, not both at once.`)
      : make('overlap', [a, b], 'These sizes do not fit', `The ${displayName(a)} and the ${displayName(b)} overlap by ${size}. Check their sizes.`, 'check'));
  }
  return out;
}

export const RULES = { shared_entrance: sharedEntrance, shared_amenity: sharedAmenity, parking, privacy, double_booking: doubleBooking, access: accessLimits, overlap: overlaps };

/** Every clash for the ticked parts: real conflicts first, things to check last. @param {any[]} objects @param {Iterable<string>} selected @param {Booking[]} [bookings] @returns {Conflict[]} */
export function findConflicts(objects, selected, bookings = []) {
  const s = makeSite(objects, selected, bookings);
  const all = Object.values(RULES).flatMap((rule) => rule(s));
  return [...all.filter((c) => c.level === 'conflict'), ...all.filter((c) => c.level === 'check')];
}
