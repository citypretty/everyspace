// FICTIONAL test fixture with the same shape as the (unpublished) amenity-comparison table. Every number is invented by a formula or typed by hand:
// none of it is Inside Airbnb data, and it says nothing about any real listing, amenity or price. The neighbourhood middles are rounded
// public places (invented precision), only so that "which neighbourhood is nearest" can be tested.
import { PLACEBO_KEYS, NO_FIGURE_FOR_UNITS } from '../../airbnb-amenities.js';

const LABELS = { hot_tub: 'Hot tub', private_pool: 'Private pool', sauna: 'Sauna', ev_charger: 'EV charger', fire_pit: 'Fire pit', bbq: 'BBQ grill', gym: 'Home gym', game_room: 'Game room',
  workspace: 'Dedicated workspace', air_conditioning: 'Air conditioning', fireplace: 'Indoor fireplace', private_patio: 'Private patio or balcony', private_backyard: 'Private backyard' };
const PHRASES = { hot_tub: 'a hot tub', private_pool: 'a private pool', sauna: 'a sauna', ev_charger: 'an EV charger', fire_pit: 'a fire pit', bbq: 'a BBQ grill', gym: 'a home gym', game_room: 'a game room',
  workspace: 'a dedicated workspace', air_conditioning: 'air conditioning', fireplace: 'an indoor fireplace', private_patio: 'a private patio or balcony', private_backyard: 'a private backyard' };
const PLACEBO_LABELS = { hair_dryer: 'Hair dryer', coffee_maker: 'Coffee maker', iron: 'Iron', hangers: 'Hangers', first_aid_kit: 'First aid kit', extra_pillows: 'Extra pillows and blankets', wine_glasses: 'Wine glasses', books: 'Books and reading material', board_games: 'Board games', baking_sheet: 'Baking sheet' };
const r4 = (x) => Math.round(x * 10000) / 10000;
const NOISE = 0.03;
/** One figure from an invented log coefficient and standard error. */
function figure(est, se, noise = NOISE, withCount = 300, withoutCount = 1500) {
  const wide = r4(Math.sqrt(se ** 2 + noise ** 2)), lo = r4(est - 1.96 * wide), hi = r4(est + 1.96 * wide);
  const share = { estimate: r4(Math.exp(est) - 1), low: r4(Math.exp(lo) - 1), high: r4(Math.exp(hi) - 1) };
  return { logCoefficient: { estimate: est, se, widenedSe: wide, low: lo, high: hi }, share, clear: share.low > 0, withCount, withoutCount };
}
// invented log coefficients per band (clear ones are large enough that the widened range stays above zero)
const BY_BAND = {
  '0-2': { hot_tub: 0.15, private_pool: 0.2, sauna: 0.13, ev_charger: 0.03, fire_pit: 0.06, bbq: 0.05, gym: 0.02, game_room: 0.04, workspace: 0.03, air_conditioning: 0.04, fireplace: 0.02, private_patio: 0.03, private_backyard: 0.05 },
  '3': { hot_tub: 0.06, private_pool: 0.22, sauna: 0.02, ev_charger: 0.04, fire_pit: 0.11, bbq: 0.09, gym: 0.03, game_room: 0.1, workspace: 0.03, air_conditioning: 0.04, fireplace: 0.03, private_patio: 0.03, private_backyard: 0.05 },
  '4-8': { hot_tub: 0.12, private_pool: 0.25, sauna: 0.1, ev_charger: 0.05, fire_pit: 0.1, bbq: 0.08, gym: 0.07, game_room: 0.12, workspace: 0.04, air_conditioning: 0.05, fireplace: 0.04, private_patio: 0.04, private_backyard: 0.06 },
};
function bands(kind) {
  return Object.fromEntries(Object.entries(BY_BAND).map(([key, coefs]) => [key, {
    listings: 1500, noise: NOISE, placebo: Object.fromEntries(PLACEBO_KEYS.map((k, i) => [k, r4(((i % 3) - 1) * 0.02)])),
    features: Object.fromEntries(Object.entries(coefs).filter(([k]) => kind === 'house' || !NO_FIGURE_FOR_UNITS.includes(k)).map(([k, c]) => [k, figure(c, 0.025)])),
  }]));
}
// invented middles of invented-precision places, so that distances can be tested
export const NEIGHBOURHOODS = {
  Hollywood: { lat: 34.1, lng: -118.33 }, Venice: { lat: 33.99, lng: -118.465 }, 'Culver City': { lat: 34.0, lng: -118.4 }, 'Santa Monica': { lat: 34.02, lng: -118.49 },
  Downtown: { lat: 34.05, lng: -118.25 }, 'Silver Lake': { lat: 34.09, lng: -118.27 }, Westwood: { lat: 34.06, lng: -118.445 }, Encino: { lat: 34.16, lng: -118.5 },
  Pasadena: { lat: 34.15, lng: -118.14 }, 'Long Beach': { lat: 33.77, lng: -118.19 }, Lancaster: { lat: 34.69, lng: -118.14 }, Topanga: { lat: 34.09, lng: -118.6 },
};
function baselines(factor) {
  return Object.fromEntries(Object.keys(NEIGHBOURHOODS).map((name, i) => [name, Object.fromEntries([1, 2, 3, 4].map((b) => [String(b), { n: 12 + i * 3 + b, price: Math.round((90 + 45 * b + (i % 5) * 7) * factor) }]))]));
}
export const FEATURE_VALUES_LA = {
  source: 'Fictional test fixture', url: 'https://insideairbnb.com/get-the-data/', licence: 'CC BY 4.0', area: 'Los Angeles', snapshot: '2000-01-01', priceKind: 'asking', fictional: true,
  rowsRead: 30000, listingsUsed: 25000,
  method: { outcome: 'invented', comparedWithin: 'invented', share: 'exp(logCoefficient) - 1', noise: 'invented', range: 'invented', clear: 'the low end of that range is above zero', minCount: 30, minBaseline: 10 },
  bands: [{ key: '0-2', min: 0, max: 2, label: '0 to 2 bedrooms' }, { key: '3', min: 3, max: 3, label: '3 bedrooms' }, { key: '4-8', min: 4, max: 8, label: '4 to 8 bedrooms' }],
  labels: LABELS, phrases: PHRASES, placeboLabels: PLACEBO_LABELS,
  kinds: { house: { listings: 15000, bands: bands('house'), baselines: baselines(1) }, unit: { listings: 10000, bands: bands('unit'), baselines: baselines(0.8) } },
  neighbourhoods: NEIGHBOURHOODS,
};
