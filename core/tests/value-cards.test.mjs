import test from 'node:test';
import assert from 'node:assert/strict';
import { valueCards, cardText, notClearText, nearestNeighbourhoodRate, covers, subjectFor, CAVEAT, HEADING, MAX_NEIGHBOURHOOD_KM, MIN_NEIGHBOURHOOD_LISTINGS } from '../value-cards.js';
import { FEATURE_VALUES_LA } from './fixtures/feature-values-fictional.js'; // invented numbers; the real table is not in the repository
// the real table exists only in a private local checkout: the tests that pin its published figures run there and are skipped everywhere else
const REAL = await import('../data/feature-values-la.js').then((m) => m.FEATURE_VALUES_LA, () => null);
import { NO_FIGURE_FOR_UNITS, PLACEBO_KEYS } from '../airbnb-amenities.js';
import { PHOTO_FEATURE_IDS } from '../photo-tags.js';

const f = (estimate, low, high, w = 500, wo = 3000) => ({ share: { estimate, low, high }, clear: low > 0, withCount: w, withoutCount: wo });
const DATA = {
  source: 'Inside Airbnb', area: 'Los Angeles', snapshot: '2026-09-14', licence: 'CC BY 4.0', priceKind: 'asking',
  bands: [{ key: '0-2', min: 0, max: 2 }, { key: '3', min: 3, max: 3 }, { key: '4-8', min: 4, max: 8 }],
  labels: { hot_tub: 'Hot tub', private_pool: 'Private pool', fire_pit: 'Fire pit', sauna: 'Sauna' },
  phrases: { hot_tub: 'a hot tub', private_pool: 'a private pool', fire_pit: 'a fire pit', sauna: 'a sauna' },
  neighbourhoods: { Venice: { lat: 33.99, lng: -118.46 }, 'Mar Vista': { lat: 34.0, lng: -118.43 }, Malibu: { lat: 34.03, lng: -118.75 } },
  kinds: {
    house: {
      listings: 5000,
      bands: {
        '3': { listings: 2000, noise: 0.03, features: { hot_tub: f(0.065, -0.007, 0.141), private_pool: f(0.243, 0.158, 0.333), fire_pit: f(0.071, 0.005, 0.142), sauna: f(0.004, 0.001, 0.02) } },
        '0-2': { listings: 3000, noise: 0.05, features: { hot_tub: f(0.157, 0.039, 0.288) } },
        '4-8': { listings: 0, noise: null, features: {} },
      },
      baselines: { Venice: { 3: { n: 40, price: 600 } }, 'Mar Vista': { 3: { n: 9, price: 450 }, 2: { n: 30, price: 300 } }, Malibu: { 3: { n: 50, price: 900 } } },
    },
    unit: { listings: 800, bands: { '0-2': { listings: 800, noise: 0.06, features: { fire_pit: f(0.08, -0.05, 0.23) } }, '3': { listings: 0, noise: null, features: {} }, '4-8': { listings: 0, noise: null, features: {} } }, baselines: {} },
  },
};
const VENICE = { lat: 33.991, lng: -118.461 };

test('a card uses the subject\'s own size band, and only amenities whose whole range is above zero get one', () => {
  const r = valueCards({ kind: 'house', bedrooms: 3 }, DATA);
  assert.equal(r.ok, true); assert.equal(r.band, '3');
  assert.deepEqual(r.cards.map((c) => c.key), ['private_pool', 'fire_pit', 'sauna'], 'largest first');
  assert.deepEqual(r.notClear, [{ key: 'hot_tub', label: 'Hot tub', name: 'hot tub' }]);
  const small = valueCards({ kind: 'house', bedrooms: 2 }, DATA);
  assert.deepEqual(small.cards.map((c) => c.key), ['hot_tub'], 'a hot tub is clear among small houses even though it is not among 3-bedroom ones');
  assert.deepEqual(small.cards[0].percent, { low: 4, estimate: 16, high: 29 });
});

test('with no rate of the host\'s and no position, a card is the percentage alone: no dollars, no year', () => {
  const r = valueCards({ kind: 'house', bedrooms: 3 }, DATA);
  assert.equal(r.rate, null);
  for (const c of r.cards) { assert.equal(c.perNight, null); assert.equal(c.perYear, null); }
  const t = cardText(r, r.cards[0]);
  assert.equal(t.headline, 'Houses like yours with a private pool ask about 24% more a night (roughly 16% to 33%).');
  assert.equal(t.dollars, null); assert.equal(t.yearly, null);
});

test('the host\'s own nightly rate gives dollars per night; a year only with their own booked nights', () => {
  const r = valueCards({ kind: 'house', bedrooms: 3, nightlyRate: 400, ...VENICE }, DATA);
  assert.deepEqual(r.rate, { amount: 400, from: 'yours' }, 'their own rate wins over the neighbourhood\'s');
  const pool = r.cards[0];
  assert.deepEqual(pool.perNight, { low: 63, estimate: 97, high: 133 });
  assert.equal(pool.perYear, null, 'no booked nights given: no yearly figure, and no modelled nights stand in');
  assert.equal(cardText(r, pool).dollars, 'At your own nightly rate ($400) that is about $63 to $133 a night.');
  const y = valueCards({ kind: 'house', bedrooms: 3, nightlyRate: 400, nightsBooked: 90 }, DATA);
  assert.deepEqual(y.cards[0].perYear, { low: 63 * 90, estimate: 97 * 90, high: 133 * 90 }, 'per night times their own nights, nothing else');
  assert.equal(cardText(y, y.cards[0]).yearly, 'Over the 90 nights you booked that is about $5,670 to $11,970 a year.');
  assert.equal(valueCards({ kind: 'house', bedrooms: 3, nightsBooked: 90 }, DATA).cards[0].perYear, null, 'nights without a rate give nothing');
});

test('otherwise the rate is the subject\'s own neighbourhood\'s for that kind and bedroom count, named on the card', () => {
  const r = valueCards({ kind: 'house', bedrooms: 3, ...VENICE }, DATA);
  assert.deepEqual(r.rate, { amount: 600, from: 'neighbourhood', neighbourhood: 'Venice', comparables: 40, distanceKm: 0.1 });
  assert.equal(cardText(r, r.cards[0]).dollars, 'At the typical asking rate near you ($600 for 3 bedrooms in Venice) that is about $95 to $200 a night.');
  assert.equal(r.cards[0].perYear, null);
});

test('only the subject\'s own neighbourhood lends a rate: with too few listings there, no rate, and a pricier one next door is never borrowed', () => {
  assert.equal(MIN_NEIGHBOURHOOD_LISTINGS, 10); assert.equal(MAX_NEIGHBOURHOOD_KM, 5);
  const marVista = { lat: 34.0, lng: -118.43 }; // Mar Vista's own middle: it has only 9 three-bedroom houses, and Venice is 3 km away with 40
  assert.equal(nearestNeighbourhoodRate('house', 3, marVista.lat, marVista.lng, DATA), null, 'Venice is not asked instead');
  assert.equal(valueCards({ kind: 'house', bedrooms: 3, ...marVista }, DATA).rate, null);
  assert.equal(valueCards({ kind: 'house', bedrooms: 3, ...marVista }, DATA).cards[0].perNight, null, 'so the card is the percentage alone');
  assert.equal(nearestNeighbourhoodRate('house', 2, marVista.lat, marVista.lng, DATA).neighbourhood, 'Mar Vista', 'for two bedrooms it has enough');
  const far = { lat: 34.2, lng: -118.2 };
  assert.equal(nearestNeighbourhoodRate('house', 3, far.lat, far.lng, DATA), null, 'nothing within 5 km: no rate, never the whole city\'s');
  assert.equal(valueCards({ kind: 'house', bedrooms: 3, ...far }, DATA).rate, null);
  for (const bad of [[null, -118], [34, undefined], [NaN, NaN], ['34', '-118']]) assert.equal(nearestNeighbourhoodRate('house', 3, bad[0], bad[1], DATA), null);
});

test('what the place already has is left out, of the cards and of the "no clear difference" line', () => {
  const r = valueCards({ kind: 'house', bedrooms: 3, has: ['private_pool', 'hot_tub', 'not_a_thing'] }, DATA);
  assert.deepEqual(r.cards.map((c) => c.key), ['fire_pit', 'sauna']);
  assert.deepEqual(r.notClear, []);
  assert.equal(notClearText(r), null);
});

test('the words: a range of one value is not written as a range, a tiny low end is "under 1%", and nothing promises earnings', () => {
  const r = valueCards({ kind: 'house', bedrooms: 3, nightlyRate: 100 }, DATA);
  const sauna = r.cards.find((c) => c.key === 'sauna');
  assert.equal(cardText(r, sauna).headline, 'Houses like yours with a sauna ask about 0% more a night (roughly under 1% to 2%).');
  assert.equal(notClearText(r), 'No clear difference in asking rates: hot tub.');
  const u = valueCards({ kind: 'unit', bedrooms: 1 }, DATA);
  assert.deepEqual(u.cards, []); assert.equal(notClearText(u), 'No clear difference in asking rates: fire pit.');
  assert.equal(HEADING, 'What comparable listings ask');
  const all = [CAVEAT, HEADING, ...r.cards.flatMap((c) => Object.values(cardText(r, c)))].filter(Boolean).join(' ');
  assert.doesNotMatch(all, /will earn|worth \$|!|more nights|guarantee/i);
  assert.match(CAVEAT, /not proof that adding one would earn this/); assert.match(CAVEAT, /leaves out what the amenity costs/);
});

test('no figure when the data cannot support one: unknown kind, no bedrooms, an empty band', () => {
  for (const s of [{ kind: 'castle', bedrooms: 3 }, { kind: 'house' }, { kind: 'house', bedrooms: -1 }, { kind: 'house', bedrooms: 5 }, { kind: 'house', bedrooms: 12 }, null]) assert.equal(valueCards(s, DATA).ok, false, JSON.stringify(s));
  assert.equal(valueCards({ kind: 'house', bedrooms: 3 }, null).ok, false);
});

test('inputs are not changed and the answer is the same every time', () => {
  const subject = Object.freeze({ kind: 'house', bedrooms: 3, has: Object.freeze(['hot_tub']), ...VENICE });
  const before = JSON.stringify(DATA);
  assert.deepEqual(valueCards(subject, DATA), valueCards(subject, DATA));
  assert.equal(JSON.stringify(DATA), before);
});

// ---------------------------------------------------------------- the real table (core/data/feature-values-la.js)

test('the table shape (invented fixture): true percentages, widened ranges, one figure per band, nothing for units that is the building\'s', () => {
  const D = FEATURE_VALUES_LA;
  assert.equal(D.priceKind, 'asking'); assert.equal(D.licence, 'CC BY 4.0'); assert.match(D.snapshot, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(D.listingsUsed >= 20000);
  assert.ok(D.fictional === true, 'this is the invented fixture');
  for (const kind of ['house', 'unit']) {
    assert.equal(D.kinds[kind].features, undefined, 'no figure pooled over sizes');
    assert.equal(D.kinds[kind].baselines.all, undefined, 'no rate for the whole area');
    for (const [band, B] of Object.entries(D.kinds[kind].bands)) {
      for (const [key, F] of Object.entries(B.features)) {
        const c = F.logCoefficient;
        assert.ok(Math.abs(F.share.estimate - (Math.exp(c.estimate) - 1)) < 0.0002, `${kind} ${band} ${key}: the share is exp(b) - 1`);
        assert.ok(Math.abs(c.widenedSe - Math.sqrt(c.se ** 2 + B.noise ** 2)) < 0.0002, `${kind} ${band} ${key}: widened by the band's placebo noise`);
        assert.equal(F.clear, F.share.low > 0);
        assert.ok(F.withCount >= 30 && F.withoutCount >= 30);
      }
      if (Object.keys(B.features).length) assert.deepEqual(Object.keys(B.placebo).sort(), [...PLACEBO_KEYS].sort());
      if (kind === 'unit') for (const k of NO_FIGURE_FOR_UNITS) assert.equal(B.features[k], undefined, `unit ${band} ${k}`);
    }
    for (const [area, byBeds] of Object.entries(D.kinds[kind].baselines)) {
      assert.ok(D.neighbourhoods[area], `${area} has a position`);
      for (const cell of Object.values(byBeds)) assert.ok(cell.n >= 10 && cell.price > 0);
    }
  }
  assert.doesNotMatch(JSON.stringify(D), /nights|occupancy/i, 'modelled nights are nowhere in the table');
  assert.doesNotMatch(JSON.stringify(D), /"id"|listing_url|host_/, 'nothing that identifies a listing');
});

test('the real table (private, local only), checked against an independent recalculation in Python (2026-09-14 file)', { skip: !REAL }, () => {
  const h3 = REAL.kinds.house.bands['3'];
  if (REAL.snapshot !== '2026-09-14') return; // these are the figures of that snapshot only
  assert.equal(h3.listings, 3993); assert.equal(h3.noise, 0.0285);
  assert.deepEqual([h3.features.private_pool.logCoefficient.estimate, h3.features.private_pool.logCoefficient.se], [0.2173, 0.0218]);
  assert.deepEqual(h3.features.private_pool.share, { estimate: 0.2427, low: 0.1583, high: 0.3332 });
  assert.deepEqual([h3.features.hot_tub.logCoefficient.estimate, h3.features.hot_tub.clear], [0.0625, false]);
  assert.deepEqual([REAL.kinds.unit.bands['0-2'].noise, REAL.kinds.unit.bands['0-2'].features.fire_pit.logCoefficient.estimate], [0.0625, 0.0796]);
});

test('an address in an invented table: a 3-bedroom house in Venice gets a pool card with a Venice rate, and no hot tub card', () => {
  const r = valueCards({ kind: 'house', bedrooms: 3, lat: 33.99, lng: -118.46 }, FEATURE_VALUES_LA);
  assert.equal(r.ok, true);
  assert.equal(r.rate?.from, 'neighbourhood'); assert.ok(r.rate.distanceKm <= 5 && r.rate.comparables >= 10);
  assert.ok(r.cards.some((c) => c.key === 'private_pool' && c.perNight && c.perNight.low > 0));
  assert.ok(!r.cards.some((c) => c.key === 'hot_tub'));
  for (const c of r.cards) assert.equal(c.perYear, null);
});

test('every amenity a photo can show is an amenity the table can leave out', () => {
  for (const id of PHOTO_FEATURE_IDS) assert.ok(id in FEATURE_VALUES_LA.labels, id);
});

test('covers: the table speaks only for places inside its area', () => {
  assert.equal(covers(33.99, -118.46, FEATURE_VALUES_LA), true, 'Venice');
  assert.equal(covers(34.69, -118.14, FEATURE_VALUES_LA), true, 'Lancaster is in the county');
  assert.equal(covers(32.72, -117.16, FEATURE_VALUES_LA), false, 'San Diego');
  assert.equal(covers(30.27, -97.74, FEATURE_VALUES_LA), false, 'Austin');
  for (const bad of [[null, null], [undefined, -118], ['34', '-118'], [NaN, NaN]]) assert.equal(covers(bad[0], bad[1], FEATURE_VALUES_LA), false);
  assert.equal(covers(34, -118, null), false);
});

test('a size band can stand in for an unknown bedroom count: percentages only, never a neighbourhood rate', () => {
  const r = valueCards({ kind: 'house', band: '0-2', who: 'Small homes', ...VENICE }, DATA);
  assert.equal(r.ok, true); assert.equal(r.band, '0-2'); assert.equal(r.bedrooms, null);
  assert.equal(r.rate, null, 'a rate needs the exact bedroom count');
  assert.equal(cardText(r, r.cards[0]).headline, 'Small homes like yours with a hot tub ask about 16% more a night (roughly 4% to 29%).');
  assert.equal(cardText(r, r.cards[0]).dollars, null);
  assert.deepEqual(valueCards({ kind: 'house', band: '0-2', nightlyRate: 200 }, DATA).cards[0].perNight, { low: 8, estimate: 31, high: 58 }, 'the host\'s own rate still gives dollars');
  assert.equal(valueCards({ kind: 'house', band: 'nope' }, DATA).ok, false);
  assert.equal(valueCards({ kind: 'house', bedrooms: 3, band: '0-2' }, DATA).band, '3', 'a known bedroom count always wins over a named band');
  assert.equal(valueCards({ kind: 'house', bedrooms: 3 }, DATA).who, 'Houses');
});

test('subjectFor: the whole home uses the lookup\'s facts; a guest house is a small home; a pool or driveway is compared with nothing', () => {
  const about = { type: 'house', bedrooms: 3, lat: 34.0, lng: -118.4 };
  const spaces = [{ id: 'h', category: 'entire_home' }, { id: 'g', category: 'adu' }, { id: 'p', category: 'pool' }];
  assert.deepEqual(subjectFor(spaces, about, 'h'), { kind: 'house', bedrooms: 3, lat: 34.0, lng: -118.4, note: null });
  const g = subjectFor(spaces, about, 'g');
  assert.deepEqual([g.kind, g.band, g.who, g.bedrooms], ['house', '0-2', 'Small homes', undefined], 'the main house\'s three bedrooms are not the guest house\'s');
  assert.match(g.note, /guest house is compared with small homes of 0 to 2 bedrooms/);
  assert.equal(subjectFor(spaces, about, 'p'), null);
  assert.equal(subjectFor(spaces, about).bedrooms, 3, 'with no space named, the whole home');
  assert.equal(subjectFor([{ id: 'g', category: 'adu' }, { id: 'p', category: 'pool' }], about).band, '0-2', 'else the guest house');
  assert.equal(subjectFor([{ id: 'p', category: 'pool' }], about), null);
  assert.equal(subjectFor(spaces, { ...about, type: 'building' }, 'h'), null);
  assert.equal(subjectFor(spaces, { ...about, bedrooms: null }, 'h'), null);
  assert.equal(subjectFor(spaces, { ...about, bedrooms: null }, 'g').band, '0-2');
  assert.equal(subjectFor(spaces, null, 'h'), null);
  assert.equal(subjectFor(spaces, { ...about, type: 'condo' }, 'h').kind, 'unit');
});

test('a guest house in Culver City (invented table): small homes with a hot tub ask clearly more, and nothing is said in dollars', () => {
  const subject = subjectFor([{ id: 'g', category: 'adu' }], { type: 'house', bedrooms: 3, lat: 34.002, lng: -118.396 });
  const r = valueCards({ ...subject, has: [] }, FEATURE_VALUES_LA);
  assert.equal(r.ok, true); assert.equal(r.band, '0-2'); assert.equal(r.rate, null);
  assert.deepEqual(r.cards.map((c) => c.key), ['private_pool', 'hot_tub', 'sauna']);
  for (const c of r.cards) { assert.equal(c.perNight, null); assert.match(cardText(r, c).headline, /^Small homes like yours with /); }
});
