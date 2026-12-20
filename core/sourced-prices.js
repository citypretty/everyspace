// @ts-check
// Turns a sourced listed asking-price summary (core/asking-prices.js askingFor, Inside Airbnb, CC BY 4.0) into the PRICE input of an
// estimate, with every adjustment written out and the middle half of listed prices kept as the uncertainty range. Pure.
//
// What this does NOT do: it never sets occupancy (how often a place is booked is not in the data and stays a labelled assumption), never
// calls a listed price earnings, and never mixes the two markets: a nightly option is priced only from short-stay listings, a 30+ day
// stay only from listings whose minimum stay is 30 nights or more. A 12-month lease gets no figure from this data.

/** Confidence Everyspace gives a price taken from listed asking prices (a planning judgement, stated as such). */
export const SOURCED_CONFIDENCE = Object.freeze({ neighbourhood: 0.35, area: 0.2, monthlyNeighbourhood: 0.25, monthlyArea: 0.15 });
/** Nights in a month used to turn a nightly asking price of a 30+ night listing into a monthly figure (calendar arithmetic, an assumption). */
export const NIGHTS_PER_MONTH = 30;

const usd = (/** @type {number} */ d) => `$${Math.round(d).toLocaleString('en-US')}`;

/**
 * @param {{stay?: string|null, unit: string, categoryKey: string}} option
 * @param {any} a the askingFor() answer for this option (short-stay table for nightly options, monthly table for 30+ day stays)
 * @param {string} now ISO time
 * @returns {null | {priceCents: any, range: {loCents: number, hiCents: number, unit: string}, adjustments: string[], caveats: string[], level: string}}
 */
export function sourcedPrice(option, a, now) {
  if (!a || !option) return null;
  const monthly = option.stay === 'mid';
  if (option.stay === 'lease') return null; // a 12-month lease is a different market again: no listing data speaks for it
  if (monthly ? a.stay !== 'monthly' : a.stay !== 'short') return null;
  if (!monthly && option.unit !== 'night') return null;
  if (monthly && option.unit !== 'month') return null;
  const k = monthly ? NIGHTS_PER_MONTH : 1;
  const where = a.level === 'neighbourhood' ? a.place : `${a.place}, area-wide (no nearby neighbourhood has 10 or more listings like this)`;
  const adjustments = [
    `Price: the median listed asking price of ${a.listings.toLocaleString('en-US')} ${a.group} (${where}), ${usd(a.median)} a night.`,
    ...(monthly ? [`Times ${NIGHTS_PER_MONTH} nights for a month (assumption); monthly discounts hosts give are not in the data and are not taken off.`] : []),
    'What guests actually paid is not known: the asking price is used as it is (assumption).',
    'Cleaning and service fees are not in the listed price and are not added.',
    `Uncertainty: the middle half of listed prices, ${usd(a.p25)} to ${usd(a.p75)} a night.`,
  ];
  // Only the area-wide cell (no nearby neighbourhood has enough listings like this home): the price spread of the scenarios is widened to
  // at least that cell's own middle half (its 25th and 75th percentiles over its median), so an area-wide price never looks as certain as
  // a local one (baseline rerun item 4). From the published cell; nothing is made up.
  const area = a.level !== 'neighbourhood' && a.median > 0;
  const spread = area ? { conservative: Math.min(0.85, a.p25 / a.median), optimistic: Math.max(1.10, a.p75 / a.median),
    why: `area-wide price: the low and high cases use at least the middle half of these listed prices (${usd(a.p25)} to ${usd(a.p75)} against a median of ${usd(a.median)})` } : null;
  if (spread) adjustments.push(`Area-wide, not this neighbourhood: the low and high cases are widened to the middle half of these prices (x${spread.conservative.toFixed(2)} to x${spread.optimistic.toFixed(2)} of the median) and confidence is lower.`);
  const caveats = [a.caveat, a.aduCaveat, a.monthlyCaveat].filter(Boolean);
  const confidence = monthly
    ? (a.level === 'neighbourhood' ? SOURCED_CONFIDENCE.monthlyNeighbourhood : SOURCED_CONFIDENCE.monthlyArea)
    : (a.level === 'neighbourhood' ? SOURCED_CONFIDENCE.neighbourhood : SOURCED_CONFIDENCE.area);
  return {
    priceCents: {
      value: Math.round(a.median * k * 100), unit: 'cents', tag: 'estimated', confidence,
      source: `Inside Airbnb, Los Angeles, snapshot ${a.snapshot} (listed asking price, CC BY 4.0)`, sourceUrl: 'https://insideairbnb.com/get-the-data/', retrievedAt: now,
      method: adjustments.join(' '),
      note: 'A listed asking price, not earnings. How often it would be booked is still your assumption.',
      ...(spread ? { spread } : {}),
    },
    range: { loCents: Math.round(a.p25 * k * 100), hiCents: Math.round(a.p75 * k * 100), unit: monthly ? 'month' : 'night' },
    adjustments, caveats, level: a.level,
  };
}
