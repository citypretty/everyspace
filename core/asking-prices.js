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
export const ASKING_COLUMNS = Object.freeze(['room_type', 'bedrooms', 'price', 'neighbourhood_cleansed', 'availability_365', 'number_of_reviews_ltm', 'minimum_nights']);
export const MAX_MIN_NIGHTS = 29;

/** The rule for each row dropped, in the order they are applied. */
export const EXCLUSION_RULES = Object.freeze([
  ['room_type', 'Room type is not entire home, private room or shared room (hotel rooms and blanks).'],
  ['price_missing', 'Price blank, zero or unreadable.'],
  ['price_out_of_range', `Price outside $${PRICE_MIN} to $${PRICE_MAX} a night (mostly test or placeholder prices).`],
  ['bedrooms', 'Bedroom count blank, negative or above 8: the listing cannot be placed in a bedroom group.'],
  ['neighbourhood', 'Neighbourhood blank.'],
  ['long_stay', `Minimum stay above ${MAX_MIN_NIGHTS} nights: the price is a long-stay or monthly price, not a nightly asking price.`],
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
export function askingFromCsv(csvText, snapshot) {
  const rows = parseCsv(csvText, [...ASKING_COLUMNS]);
  /** @type {Record<string, number>} */ const dropped = Object.fromEntries(EXCLUSION_RULES.map(([k]) => [k, 0]));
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
    if (minN != null && minN > MAX_MIN_NIGHTS) { dropped.long_stay++; continue; }
    const rev = num(r.number_of_reviews_ltm);
    if (rev == null || rev <= 0) { dropped.inactive++; continue; }
    const avail = num(r.availability_365);
    const beds = b >= 5 ? '5+' : String(b);
    const rec = { price, reviews: rev, avail: avail != null && avail >= 0 && avail <= 365 ? avail : null };
    add(hood, room, beds, rec); add('*', room, beds, rec);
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
    priceKind: 'listed asking price, not earnings',
    activityProxy: 'Reviews in the last 12 months and days still open on the calendar: a proxy for how active a listing is. NOT occupancy.',
    cellFields: ['listings', 'p25', 'median', 'p75', 'medianReviewsLast12Months', 'medianDaysOpenOn365'],
    minCell: MIN_CELL,
    rowsRead: rows.length,
    rowsKept: kept,
    excluded: dropped,
    exclusionRules: Object.fromEntries(EXCLUSION_RULES),
    cellsPublished: published,
    cellsSuppressed: suppressed,
    cells,
  };
}
