// @ts-check
// What a building on the lot is, ONLY as far as a data source says so. Pure. The kind is never inferred from size or position.
// Sources read: Overture's building `class` (core/providers/overture-buildings.js `buildingClass`; OpenStreetMap's `building=*` tag for
// OSM-derived outlines), or an OSM `building` tag passed as `osmBuilding`. LARIAC outlines carry no kind (every record is 'Building').
// The builder labels the main (largest) building 'house' (product rule); every other building keeps what its source says, else null.

/** Everyspace building kinds. */
export const BUILDING_KINDS = Object.freeze(['house', 'garage', 'adu', 'shed', 'carport', 'pool_house', 'other']);

/** Source class / OSM building value -> kind. Values not listed give null (unknown), never a guess. */
export const CLASS_TO_KIND = Object.freeze({
  garage: 'garage', garages: 'garage', carport: 'carport', shed: 'shed',
  house: 'house', detached: 'house', semidetached_house: 'house', bungalow: 'house',
});

/**
 * @param {{buildingClass?:string|null, osmBuilding?:string|null, kind?:string|null}} b a footprint provider's building record
 * @returns {{kind:string|null, source:string|null, value:string|null}}
 */
export function kindFromSource(b) {
  const raw = typeof b?.buildingClass === 'string' && b.buildingClass ? { v: b.buildingClass, src: 'Overture Maps building class' }
    : typeof b?.osmBuilding === 'string' && b.osmBuilding ? { v: b.osmBuilding, src: 'OpenStreetMap building tag' } : null;
  if (!raw) return { kind: null, source: null, value: null };
  const k = /** @type {Record<string,string>} */ (CLASS_TO_KIND)[raw.v.trim().toLowerCase()] ?? null;
  return { kind: k, source: k ? raw.src : null, value: raw.v };
}

/** A kind an owner or a page may set: one of BUILDING_KINDS or null. @param {any} k */
export const validKind = (k) => (typeof k === 'string' && BUILDING_KINDS.includes(k) ? k : null);

/** Another building at least this share of the main one's size counts as a main building too (as core/spaces.js reads a second building of homes). */
const MAIN_SHARE = 0.6;
/** One the map gives a class that is no kind listed above (apartments, retail, commercial, office, industrial...) counts from half of it. */
const OTHER_USE_SHARE = 0.5;
/**
 * What the map says the lot's main building is, only when that is a house, every other building of about its size is one too,
 * and none of half its size or more is mapped as something else; else null
 * (no class, a class not listed above, not a home, or buildings that disagree). Never a "no".
 * @param {any[]} buildings a footprint provider's records on the lot @param {number} mainIndex
 * @returns {{kind:'house', value:string, source:string}|null}
 */
export function houseOnMap(buildings, mainIndex) {
  const main = buildings?.[mainIndex];
  if (!main) return null;
  const clear = buildings.every((b) => {
    const { kind, value } = kindFromSource(b), share = value && !kind ? OTHER_USE_SHARE : MAIN_SHARE;
    return b === main || kind === 'house' || b.areaSqft < main.areaSqft * share;
  });
  if (!clear) return null;
  const k = kindFromSource(main);
  if (k.kind !== 'house' || !k.value) return null;
  return { kind: 'house', value: k.value, source: !main.buildingClass ? 'OpenStreetMap building tag' : main.dataset === 'OpenStreetMap' ? 'OpenStreetMap building tag via Overture Maps' : 'Overture Maps building class' };
}
