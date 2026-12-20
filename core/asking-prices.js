// @ts-check
// Aggregates an Inside Airbnb listings.csv into LISTED ASKING-PRICE summaries: per neighbourhood (and area-wide) x room type x
// bedroom count. Pure: no files, no network, no clock. Source: Inside Airbnb (insideairbnb.com), CC BY 4.0.
//
// WHAT THE FIGURES ARE NOT: a listed nightly price is what a host ASKS. It is not what a guest paid, not earnings and not
// occupancy. The "activity proxy" below (reviews in the last 12 months, days still open on the calendar) is a proxy for how
// active a listing is. It is not occupancy and no occupancy rate is derived from it.
//
// WHAT IS PUBLISHED: counts and percentiles only. No listing id, host, URL, coordinate or text field ever reaches the output, and
// any cell with fewer than MIN_CELL listings is dropped (suppressed), never shown.
import { parseCsv, parsePrice, PRICE_MIN, PRICE_MAX } from './airbnb-amenities.js';

export const MIN_CELL = 10;
export const ROOM_KEYS = Object.freeze({ 'Entire home/apt': 'entire', 'Private room': 'private', 'Shared room': 'shared' });
/** Columns read from the file; everything else is never even kept in memory. */
export const ASKING_COLUMNS = Object.freeze(['room_type', 'property_type', 'bedrooms', 'price', 'neighbourhood_cleansed', 'availability_365', 'number_of_reviews_ltm', 'minimum_nights']);
export const MAX_MIN_NIGHTS = 29;
/**
 * Inside Airbnb has NO "ADU" field. The nearest thing is the property type the HOST picked: "Entire guesthouse" and "Entire guest suite".
 * Those listings are also published as their own group ('guesthouse') so an ADU is compared with them, with that caveat; they are not
 * known to be permitted ADUs (checked 2026-12-19 on the LA snapshot: 2,919 "Entire guesthouse" and 1,131 "Entire guest suite" of 43,781).
 */
export const GUESTHOUSE_TYPES = Object.freeze(['Entire guesthouse', 'Entire guest suite']);
/** Two separate markets, never mixed: stays under 30 nights ('short') and listings whose minimum stay is 30 nights or more ('monthly'). */
export const STAYS = Object.freeze(['short', 'monthly']);

/** The rule for each row dropped, in the order they are applied. */
export const EXCLUSION_RULES = Object.freeze([
  ['room_type', 'Room type is not entire home, private room or shared room (hotel rooms and blanks).'],
  ['price_missing', 'Price blank, zero or unreadable.'],
  ['price_out_of_range', `Price outside $${PRICE_MIN} to $${PRICE_MAX} a night (mostly test or placeholder prices).`],
  ['bedrooms', 'Bedroom count blank, negative or above 8: the listing cannot be placed in a bedroom group.'],
  ['neighbourhood', 'Neighbourhood blank.'],
  ['long_stay', `Minimum stay above ${MAX_MIN_NIGHTS} nights: a monthly-stay listing, published in the separate monthly-stay table (short-stay table only).`],
  ['short_stay', `Minimum stay ${MAX_MIN_NIGHTS} nights or less: a short-stay listing (monthly-stay table only).`],
  ['inactive', 'No review in the last 12 months (number_of_reviews_ltm = 0, or blank): not shown to be active.'],
]);

/** @param {number[]} sorted ascending @param {number} q 0..1 (linear interpolation) */
function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const num = (v) => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
/** @param {number[]} xs */
function stats(xs) {
  const a = [...xs].sort((x, y) => x - y);
  return { p25: quantile(a, 0.25), med: quantile(a, 0.5), p75: quantile(a, 0.75) };
}

/**
 * @param {string} csvText the unpacked listings.csv @param {string} snapshot YYYY-MM-DD
 */
export function askingFromCsv(csvText, snapshot, { stay = 'short' } = {}) {
  if (!STAYS.includes(stay)) throw new Error(`askingFromCsv: stay must be one of ${STAYS.join(', ')}`);
  const rows = parseCsv(csvText, [...ASKING_COLUMNS]);
  /** @type {Record<string, number>} */ const dropped = Object.fromEntries(EXCLUSION_RULES.filter(([k]) => k !== (stay === 'short' ? 'short_stay' : 'long_stay')).map(([k]) => [k, 0]));
  /** @type {Map<string, Array<{price:number, reviews:number, avail:number|null}>>} */ const groups = new Map();
  let kept = 0;
  const add = (hood, room, beds, rec) => {
    const k = `${hood}\u0000${room}\u0000${beds}`;
    (groups.get(k) ?? groups.set(k, []).get(k)).push(rec);
  };
  for (const r of rows) {
    const room = ROOM_KEYS[r.room_type];
    if (!room) { dropped.room_type++; continue; }
    const price = parsePrice(r.price);
    if (price == null) { dropped.price_missing++; continue; }
    if (price < PRICE_MIN || price > PRICE_MAX) { dropped.price_out_of_range++; continue; }
    const b = r.bedrooms === '' ? null : num(r.bedrooms);
    if (b == null || b < 0 || b > 8 || !Number.isInteger(b)) { dropped.bedrooms++; continue; }
    const hood = String(r.neighbourhood_cleansed ?? '').trim();
    if (!hood) { dropped.neighbourhood++; continue; }
    const minN = num(r.minimum_nights);
    const longMin = minN != null && minN > MAX_MIN_NIGHTS;
    if (stay === 'short' && longMin) { dropped.long_stay++; continue; }
    if (stay === 'monthly' && !longMin) { dropped.short_stay++; continue; }
    const rev = num(r.number_of_reviews_ltm);
    if (rev == null || rev <= 0) { dropped.inactive++; continue; }
    const avail = num(r.availability_365);
    const beds = b >= 5 ? '5+' : String(b);
    const rec = { price, reviews: rev, avail: avail != null && avail >= 0 && avail <= 365 ? avail : null };
    add(hood, room, beds, rec); add('*', room, beds, rec);
    if (room === 'entire' && GUESTHOUSE_TYPES.includes(String(r.property_type ?? '').trim())) { add(hood, 'guesthouse', beds, rec); add('*', 'guesthouse', beds, rec); }
    kept++;
  }
  /** @type {Record<string, Record<string, Record<string, number[]>>>} */ const cells = {};
  let published = 0, suppressed = 0;
  for (const [k, list] of groups) {
    if (list.length < MIN_CELL) { suppressed++; continue; }
    const [hood, room, beds] = k.split('\u0000');
    const p = stats(list.map((x) => x.price));
    const rv = stats(list.map((x) => x.reviews));
    const av = list.filter((x) => x.avail != null).map((x) => /** @type {number} */ (x.avail));
    // [listings, p25, median, p75 (dollars a night, listed), median reviews in last 12 months (proxy), median days still open on the calendar a year (proxy)]
    ((cells[hood] ??= {})[room] ??= {})[beds] = [list.length, Math.round(p.p25), Math.round(p.med), Math.round(p.p75), Math.round(rv.med * 10) / 10, av.length >= MIN_CELL ? Math.round(stats(av).med) : null];
    published++;
  }
  return {
    source: 'Inside Airbnb',
    url: 'https://insideairbnb.com/get-the-data/',
    licence: 'CC BY 4.0',
    area: 'Los Angeles',
    snapshot,
    stay,
    priceKind: stay === 'monthly' ? 'listed nightly asking price of listings with a minimum stay of 30 nights or more, not earnings and not a monthly rent paid' : 'listed asking price, not earnings',
    guesthouseTypes: [...GUESTHOUSE_TYPES],
    activityProxy: 'Reviews in the last 12 months and days still open on the calendar: a proxy for how active a listing is. NOT occupancy.',
    cellFields: ['listings', 'p25', 'median', 'p75', 'medianReviewsLast12Months', 'medianDaysOpenOn365'],
    minCell: MIN_CELL,
    rowsRead: rows.length,
    rowsKept: kept,
    excluded: dropped,
    exclusionRules: Object.fromEntries(EXCLUSION_RULES.filter(([k]) => k in dropped)),
    cellsPublished: published,
    cellsSuppressed: suppressed,
    cells,
  };
}

// ---------- lookup for the estimator ----------

/** Which options Inside Airbnb can speak about, and which of its groups each one is compared with. Nothing else gets a figure. */
export const ACCOMMODATION = Object.freeze({
  entire_home: { room: 'entire', bedrooms: 'property', what: 'entire homes' },
  apartment_unit: { room: 'entire', bedrooms: 'property', what: 'entire homes and apartments' },
  // no ADU field in the data: compared with listings whose HOST called them a guesthouse or guest suite (GUESTHOUSE_TYPES), with ADU_CAVEAT
  adu: { room: 'guesthouse', bedrooms: 'own', what: 'listings called "Entire guesthouse" or "Entire guest suite" by their hosts' },
  private_room: { room: 'private', bedrooms: 1, what: 'private rooms' },
});
export const NEIGHBOURHOOD_REACH_KM = 5;
export const ATTRIBUTION = 'Source: Inside Airbnb (insideairbnb.com), Los Angeles, snapshot {snapshot}, licensed CC BY 4.0. Summaries made by Everyspace from the downloadable data; Inside Airbnb does not endorse them.';
export const ADU_CAVEAT = 'Inside Airbnb has no ADU field. These are listings whose hosts chose "Entire guesthouse" or "Entire guest suite"; some are not permitted ADUs and some ADUs are listed under other types.';
export const MONTHLY_CAVEAT = 'Monthly-stay listings (minimum stay 30 nights or more): the nightly price hosts ask. Monthly discounts, utilities and what was actually paid are not in this data.';
export const NOT_EARNINGS = 'These are prices hosts ask on Airbnb, not what guests paid and not what you would earn. How often a place is booked is not known from this data: the occupancy figure on this page is your assumption.';

/**
 * The listed asking-price summary for one option at one place, or null (no figure: never a guess).
 * @param {{categoryKey: string, bedrooms?: number | null, lat?: number | null, lng?: number | null, stay?: 'short'|'monthly'}} q
 * @param {any} table ASKING_PRICES_LA @param {Record<string, {lat: number, lng: number}>} centres neighbourhood middles (no listing coordinates)
 * @param {(a: {lat:number,lng:number}, b: {lat:number,lng:number}) => number} distanceM
 */
export function askingFor(q, table, centres, distanceM) {
  // a 30+ night table answers only 30+ night questions and the other way round: the two markets are never mixed
  if ((table?.stay ?? 'short') !== (q.stay === 'monthly' ? 'monthly' : 'short')) return null;
  const rule = Object.hasOwn(ACCOMMODATION, q.categoryKey) ? ACCOMMODATION[/** @type {keyof typeof ACCOMMODATION} */ (q.categoryKey)] : null;
  if (!rule || !table?.cells) return null;
  const { lat, lng } = q;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  // an ADU is matched by its own bedrooms (review #7); when they are not on file it is compared with 1-bedroom listings, and says so
  const aduGuess = rule.bedrooms === 'own' && !(typeof q.bedrooms === 'number' && Number.isInteger(q.bedrooms));
  const b = rule.bedrooms === 'property' ? q.bedrooms : rule.bedrooms === 'own' ? (aduGuess ? 1 : q.bedrooms) : rule.bedrooms;
  if (typeof b !== 'number' || !Number.isInteger(b) || b < 0 || b > 8) return null;
  const beds = b >= 5 ? '5+' : String(b);
  /** @type {Array<{name: string, km: number}>} */ const near = [];
  for (const [name, at] of Object.entries(centres ?? {})) {
    const km = distanceM({ lat, lng }, { lat: at.lat, lng: at.lng }) / 1000;
    if (Number.isFinite(km)) near.push({ name, km });
  }
  near.sort((x, y) => x.km - y.km || (x.name < y.name ? -1 : 1));
  const nearest = near[0] ?? null;
  if (!nearest || nearest.km > 8) return null; // outside the area this table speaks for
  const get = (/** @type {string} */ hood) => table.cells?.[hood]?.[rule.room]?.[beds] ?? null;
  // the finest cell the table publishes for this room type and bedroom count: the nearest neighbourhood within reach that HAS such a cell
  // (10 or more listings), else the area-wide cell (baseline rerun item 4: a cell missing in the very nearest neighbourhood no longer
  // jumps straight to the whole area)
  const hood = near.find((x) => x.km <= NEIGHBOURHOOD_REACH_KM && (get(x.name)?.[0] ?? 0) >= MIN_CELL) ?? null;
  const local = hood ? get(hood.name) : null;
  const cell = local ?? get('*');
  if (!cell || !(cell[0] >= MIN_CELL)) return null;
  const [n, p25, median, p75, reviews, open] = cell;
  return {
    level: local ? 'neighbourhood' : 'area',
    place: local && hood ? hood.name : table.area,
    group: `${rule.what}, ${beds === '5+' ? '5 or more bedrooms' : beds === '0' ? 'studio' : `${beds} bedroom${beds === '1' ? '' : 's'}`}`,
    listings: n, p25, median, p75, reviewsLast12Months: reviews, daysOpenPerYear: open,
    snapshot: table.snapshot,
    label: `Listed asking price from Inside Airbnb, snapshot ${table.snapshot}`,
    attribution: ATTRIBUTION.replace('{snapshot}', table.snapshot),
    caveat: NOT_EARNINGS,
    stay: table.stay ?? 'short',
    ...(q.categoryKey === 'adu' ? { aduCaveat: aduGuess ? `${ADU_CAVEAT} Its bedrooms are not on file: compared with 1-bedroom listings.` : ADU_CAVEAT } : {}),
    ...(table.stay === 'monthly' ? { monthlyCaveat: MONTHLY_CAVEAT } : {}),
  };
}
