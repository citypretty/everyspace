// @ts-check
// ONE MADE-UP LOT. No real home, address or owner. It sits at latitude 0, longitude 0 (open ocean) so it can never be
// mistaken for a real place. Shapes are typed in metres (x east, y north, street to the south) and turned into GeoJSON.
import { makeObject } from '../../core/spatial/contract.js';
import { extents, geometryFromRing, localProjection } from '../../core/spatial/geometry.js';

export const ORIGIN = { lat: 0, lng: 0 };
export const proj = localProjection(ORIGIN);
const MADE_UP = { kind: 'made_up', name: 'Made-up sample, not a real source' };

/** @param {number} x @param {number} y @param {number} w @param {number} l */
const rect = (x, y, w, l) => [[x, y], [x + w, y], [x + w, y + l], [x, y + l]];
/** @param {number} x @param {number} y @param {number} r */
const round = (x, y, r) => Array.from({ length: 8 }, (_, i) => [x + r * Math.cos((i + 0.5) * Math.PI / 4), y + r * Math.sin((i + 0.5) * Math.PI / 4)]);

const CONFIDENCE = { observed: 0.8, owner_confirmed: 0.95, estimated: 0.5, hypothetical: null };
const UNCERTAINTY = { observed: 0.5, owner_confirmed: 0.1, estimated: 1.5, hypothetical: null };

/**
 * @param {string} id @param {string} name @param {string} type @param {keyof typeof CONFIDENCE} status
 * @param {number[][]} ring @param {number} height @param {any} [keys] @param {Record<string, string[]>} [links]
 */
function part(id, name, type, status, ring, height, keys = {}, links = {}) {
  return makeObject({
    id, type, geometry: geometryFromRing(ring, proj), geometry_status: status,
    dimensions: { ...extents(ring), height_m: height },
    keys: { name, kind: id, rentable: false, parking_needed: 0, ...keys },
    relations: Object.entries(links).flatMap(([t, ids]) => ids.map((target) => ({ type: t, target }))),
    sources: [MADE_UP], confidence: CONFIDENCE[status], uncertainty_m: UNCERTAINTY[status],
    scenario_id: status === 'hypothetical' ? 'sample-ideas' : null,
  });
}
/** @param {number} [parking_needed] */
const rent = (parking_needed = 0) => ({ rentable: true, parking_needed });

export const sampleLot = () => [
  part('street', 'Street', 'street_segment', 'observed', rect(-3, -7, 30, 6), 0),
  part('lot', 'The lot', 'parcel', 'observed', rect(0, 0, 24, 42), 0),
  part('house', 'House', 'building', 'observed', rect(2, 6, 12, 12), 6, rent(2), { access_via: ['front_path'], uses: ['pool'], overlooks: ['pool'] }),
  part('adu', 'ADU', 'building', 'owner_confirmed', rect(17, 28, 6, 8), 4, rent(1), { access_via: ['side_path'], uses: ['pool'] }),
  part('guesthouse', 'Guesthouse', 'building', 'estimated', rect(1, 34, 6, 7), 3.5, rent(1), { access_via: ['yard'], overlooks: ['yard'] }),
  part('garage', 'Garage', 'building', 'observed', rect(17, 20, 6, 6), 3, rent(), { access_via: ['driveway'] }),
  part('driveway', 'Driveway', 'space', 'observed', rect(17, 0, 6, 20), 0, rent(), { access_via: ['street'] }),
  part('spot_1', 'Parking spot 1', 'space', 'estimated', rect(17.3, 13.5, 2.5, 5.5), 0, { ...rent(), kind: 'parking_spot' }, { access_via: ['driveway'], part_of: ['driveway'], blocks: ['garage'] }),
  part('spot_2', 'Parking spot 2', 'space', 'owner_confirmed', rect(17.3, 1, 2.5, 5.5), 0, { ...rent(), kind: 'parking_spot' }, { access_via: ['driveway'], part_of: ['driveway'] }),
  part('pool', 'Pool', 'space', 'owner_confirmed', rect(2, 21, 8, 4), 0, rent(1), { access_via: ['side_path'] }),
  part('yard', 'Yard', 'space', 'estimated', [[1, 28], [16.5, 28], [16.5, 36.5], [19.5, 36.5], [19.5, 41.5], [7.5, 41.5], [7.5, 33.6], [1, 33.6]], 0, rent(1), { access_via: ['side_path'] }),
  part('shed', 'Storage shed', 'building', 'estimated', rect(20, 38, 3, 3), 2.4, rent(), { access_via: ['yard'] }),
  part('event_area', 'Event area', 'space', 'hypothetical', rect(9, 34, 7, 6), 0, rent(3), { access_via: ['yard'], part_of: ['yard'] }),
  part('ev_charger', 'EV charger', 'other', 'hypothetical', rect(16.3, 16.5, 0.5, 0.5), 1.4, rent(), { access_via: ['driveway'], uses: ['spot_1'] }),
  part('gate', 'Entrance gate', 'other', 'owner_confirmed', rect(7.2, 0, 1.6, 0.4), 1.5, { kind: 'entrance' }, { access_via: ['street'] }),
  part('front_path', 'Shared front path', 'sidewalk', 'observed', rect(7.3, 0.4, 1.4, 5.6), 0, { kind: 'path' }, { access_via: ['gate'] }),
  part('side_path', 'Shared side path', 'sidewalk', 'observed', [[8.7, 2], [15.6, 2], [15.6, 26.4], [20, 26.4], [20, 27.8], [14.4, 27.8], [14.4, 3.2], [8.7, 3.2]], 0, { kind: 'path' }, { access_via: ['front_path'] }),
  part('tree', 'Tree', 'tree', 'estimated', round(12, 4.7, 1), 5),
];

/** Two made-up bookings that clash on purpose once the yard and the event area are both ticked. */
export const sampleBookings = () => [
  { id: 'b1', object_id: 'yard', start: '2027-05-01T14:00', end: '2027-05-01T18:00' },
  { id: 'b2', object_id: 'event_area', start: '2027-05-01T16:00', end: '2027-05-01T21:00' },
];

/** `n` plain blocks on a grid, for the speed test only. @param {number} n */
export function syntheticObjects(n) {
  const cols = Math.ceil(Math.sqrt(n)), status = /** @type {const} */ (['observed', 'owner_confirmed', 'estimated', 'hypothetical']);
  return Array.from({ length: n }, (_, i) => part(`block_${i}`, `Block ${i}`, 'building', status[i % 4], rect((i % cols) * 10, Math.floor(i / cols) * 10, 6 + (i % 3), 6), 3 + (i % 5), { ...rent(), kind: 'house' }));
}
