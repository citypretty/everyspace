// FICTIONAL test fixture with the same shape as the (unpublished) Inside Airbnb aggregate table. The numbers are invented by a formula:
// they are not Inside Airbnb data and say nothing about any real listing or price. Every neighbourhood the repo knows gets cells for
// entire homes (0 to 5+ bedrooms), private rooms (1 bedroom) and guesthouses (0 to 2 bedrooms) and the area-wide '*' cell has them too;
// the second table is the 30+ night market, shaped the same way with lower numbers.
import { FEATURE_VALUES_LA } from '../../data/feature-values-la.js';

const names = Object.keys(FEATURE_VALUES_LA.neighbourhoods).sort();
/** @param {number} i @param {number} beds @param {number} base @param {number} step */
const cell = (i, beds, base, step) => { const m = base + step * beds + (i % 7) * 4; return [12 + i, Math.round(m * 0.8), m, Math.round(m * 1.3), 2 + (i % 3), 150 + (i % 5) * 10]; };
/** @param {number} base @param {number} step */
function cells(base, step) {
  /** @type {Record<string, any>} */ const out = {};
  ['*', ...names].forEach((n, i) => {
    out[n] = {
      entire: Object.fromEntries(['0', '1', '2', '3', '4', '5+'].map((b, j) => [b, cell(i, j, base, step)])),
      private: { 1: cell(i, 0, Math.round(base * 0.5), 0) },
      guesthouse: { 0: cell(i, 0, Math.round(base * 0.7), 10), 1: cell(i, 1, Math.round(base * 0.7), 10), 2: cell(i, 2, Math.round(base * 0.7), 10) },
    };
  });
  return out;
}
const head = (stay, priceKind, built) => ({ source: 'Fictional test fixture', url: 'https://insideairbnb.com/get-the-data/', licence: 'CC BY 4.0', area: 'Los Angeles', snapshot: '2026-09-14', stay, priceKind, fictional: true,
  guesthouseTypes: ['Entire guesthouse', 'Entire guest suite'], activityProxy: 'Reviews in the last 12 months and days still open on the calendar: a proxy for how active a listing is. NOT occupancy.',
  cellFields: ['listings', 'p25', 'median', 'p75', 'medianReviewsLast12Months', 'medianDaysOpenOn365'], minCell: 10, cellsPublished: Object.values(built).reduce((n, r) => n + Object.values(r).reduce((m, b) => m + Object.keys(b).length, 0), 0), cells: built });
const shortCells = cells(110, 40), monthlyCells = cells(70, 20);
export const ASKING_PRICES_LA = head('short', 'listed asking price, not earnings', shortCells);
export const ASKING_PRICES_LA_MONTHLY = head('monthly', 'listed nightly asking price of listings with a minimum stay of 30 nights or more, not earnings and not a monthly rent paid', monthlyCells);
