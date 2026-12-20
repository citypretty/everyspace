import test from 'node:test';
import assert from 'node:assert/strict';
import { askingFromCsv, MIN_CELL } from '../asking-prices.js';
import { ASKING_PRICES_LA } from './fixtures/asking-prices-fictional.js';

const HEAD = 'id,listing_url,host_id,host_name,name,latitude,longitude,room_type,property_type,bedrooms,price,neighbourhood_cleansed,availability_365,number_of_reviews_ltm,minimum_nights';
const row = (o) => [o.id ?? 1, 'https://x/y', 99, 'Hosty', 'Cozy "place", nice', 34.1, -118.2, o.room ?? 'Entire home/apt', o.ptype ?? 'Entire home', o.beds ?? '1', o.price ?? '$100.00', o.hood ?? 'Hollywood', o.avail ?? 200, o.rev ?? 3, o.min ?? 2]
  .map((v) => (typeof v === 'string' && /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',');
const csv = (rows) => [HEAD, ...rows.map(row)].join('\n');

test('median, quartiles and counts of a cell; suppressed when under 10', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ price: `$${100 + i * 10}.00`, id: i }));
  const out = askingFromCsv(csv(rows), '2026-01-01');
  assert.deepEqual(out.cells.Hollywood.entire['1'].slice(0, 4), [10, 123, 145, 168]);
  assert.equal(out.cells['*'].entire['1'][0], 10);
  const few = askingFromCsv(csv(rows.slice(0, 9)), '2026-01-01');
  assert.deepEqual(few.cells, {});
  assert.equal(few.cellsSuppressed, 2);
});

test('each exclusion rule drops its rows and counts them', () => {
  const base = Array.from({ length: 10 }, (_, i) => ({ id: i }));
  const bad = [{ room: 'Hotel room' }, { price: '' }, { price: '$0.00' }, { price: '$9000.00' }, { beds: '' }, { hood: '' }, { min: 30 }, { rev: 0 }, { rev: '' }];
  const out = askingFromCsv(csv([...base, ...bad]), '2026-01-01');
  assert.equal(out.rowsKept, 10);
  assert.deepEqual(out.excluded, { room_type: 1, price_missing: 2, price_out_of_range: 1, bedrooms: 1, neighbourhood: 1, long_stay: 1, inactive: 2 });
});

test('output of a hostile file holds only counts and numbers, no text fields', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: i, hood: 'Eve"il,<script>' }));
  const text = JSON.stringify(askingFromCsv(csv(rows), '2026-01-01'));
  for (const bad of ['https://x', 'Hosty', 'Cozy', '34.1', '-118.2']) assert.ok(!text.includes(bad), bad);
});

const FORBIDDEN = /^(id|listing_?id|listing_url|url_listing|host_?.*|name|description|picture.*|latitude|longitude|lat|lng|amenities|license)$/i;
function walk(v, path, fn) {
  if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, fn));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { fn(k, path); walk(x, `${path}.${k}`, fn); }
}

test('the table shape (fictional fixture; the real file is not published): no listing-level fields and no cell under 10 listings', () => {
  walk(ASKING_PRICES_LA, 'root', (k) => assert.ok(!FORBIDDEN.test(k), `forbidden key ${k}`));
  const text = JSON.stringify(ASKING_PRICES_LA);
  assert.ok(!/listing_url|host_id|host_name|"latitude"|"longitude"|https?:\/\/(?!insideairbnb\.com\/get-the-data)/.test(text));
  let cells = 0;
  for (const rooms of Object.values(ASKING_PRICES_LA.cells)) for (const beds of Object.values(rooms)) for (const c of Object.values(beds)) {
    cells++;
    assert.ok(c[0] >= MIN_CELL, `cell with ${c[0]} listings`);
    assert.equal(c.length, ASKING_PRICES_LA.cellFields.length);
    for (const x of c) assert.ok(x === null || typeof x === 'number');
  }
  assert.equal(cells, ASKING_PRICES_LA.cellsPublished);
  assert.equal(ASKING_PRICES_LA.licence, 'CC BY 4.0');
  assert.match(ASKING_PRICES_LA.priceKind, /not earnings/);
});

import { askingFor } from '../asking-prices.js';
import { FEATURE_VALUES_LA } from './fixtures/feature-values-fictional.js';
import { distanceM } from '../geometry.js';
const centres = FEATURE_VALUES_LA.neighbourhoods;
test('askingFor: accommodation only, listed-price label, area fallback, no figure outside LA', () => {
  const hw = centres.Hollywood;
  const r = askingFor({ categoryKey: 'entire_home', bedrooms: 2, lat: hw.lat, lng: hw.lng }, ASKING_PRICES_LA, centres, distanceM);
  assert.equal(r.level, 'neighbourhood'); assert.equal(r.place, 'Hollywood');
  assert.match(r.label, /^Listed asking price from Inside Airbnb, snapshot 2026-09-14$/);
  assert.match(r.attribution, /CC BY 4\.0/); assert.match(r.caveat, /not what guests paid/);
  assert.ok(r.p25 <= r.median && r.median <= r.p75 && r.listings >= 10);
  for (const k of ['pool', 'backyard', 'parking_spot', 'garage_storage']) assert.equal(askingFor({ categoryKey: k, bedrooms: 2, lat: hw.lat, lng: hw.lng }, ASKING_PRICES_LA, centres, distanceM), null);
  assert.equal(askingFor({ categoryKey: 'entire_home', bedrooms: 2, lat: 40.7, lng: -74 }, ASKING_PRICES_LA, centres, distanceM), null);
  assert.equal(askingFor({ categoryKey: 'entire_home', bedrooms: null, lat: hw.lat, lng: hw.lng }, ASKING_PRICES_LA, centres, distanceM), null);
  const adu = askingFor({ categoryKey: 'adu', lat: hw.lat, lng: hw.lng }, ASKING_PRICES_LA, centres, distanceM);
  assert.match(adu.group, /guesthouse.*guest suite.*1 bedroom/); assert.match(adu.aduCaveat, /no ADU field/);
  const fake = { ...ASKING_PRICES_LA, cells: { '*': ASKING_PRICES_LA.cells['*'] } };
  assert.equal(askingFor({ categoryKey: 'entire_home', bedrooms: 2, lat: hw.lat, lng: hw.lng }, fake, centres, distanceM).level, 'area');
});

import { ASKING_PRICES_LA_MONTHLY } from './fixtures/asking-prices-fictional.js';
test('two markets: short stays (under 30 nights) and monthly stays (30+ night minimum) are built and looked up separately', () => {
  const rows = [...Array.from({ length: 10 }, (_, i) => ({ id: i, price: '$100.00', min: 2 })), ...Array.from({ length: 10 }, (_, i) => ({ id: 100 + i, price: '$60.00', min: 30 }))];
  const short = askingFromCsv(csv(rows), '2026-01-01');
  const monthly = askingFromCsv(csv(rows), '2026-01-01', { stay: 'monthly' });
  assert.equal(short.cells.Hollywood.entire['1'][2], 100); assert.equal(short.excluded.long_stay, 10); assert.ok(!('short_stay' in short.excluded));
  assert.equal(monthly.cells.Hollywood.entire['1'][2], 60); assert.equal(monthly.excluded.short_stay, 10); assert.ok(!('long_stay' in monthly.excluded));
  assert.equal(monthly.stay, 'monthly'); assert.match(monthly.priceKind, /30 nights or more/);
  assert.throws(() => askingFromCsv(csv(rows), '2026-01-01', { stay: 'weekly' }));
  const hw = centres.Hollywood;
  // a table never answers for the other market
  assert.equal(askingFor({ categoryKey: 'entire_home', bedrooms: 1, lat: hw.lat, lng: hw.lng, stay: 'monthly' }, ASKING_PRICES_LA, centres, distanceM), null);
  assert.equal(askingFor({ categoryKey: 'entire_home', bedrooms: 1, lat: hw.lat, lng: hw.lng }, ASKING_PRICES_LA_MONTHLY, centres, distanceM), null);
  const m = askingFor({ categoryKey: 'entire_home', bedrooms: 1, lat: hw.lat, lng: hw.lng, stay: 'monthly' }, ASKING_PRICES_LA_MONTHLY, centres, distanceM);
  assert.equal(m.stay, 'monthly'); assert.match(m.monthlyCaveat, /30 nights or more/);
});

test('guesthouse group: only host-chosen "Entire guesthouse" / "Entire guest suite" entire listings, also kept in the entire group', () => {
  const rows = [...Array.from({ length: 10 }, (_, i) => ({ id: i, ptype: 'Entire guesthouse', price: '$150.00' })), ...Array.from({ length: 10 }, (_, i) => ({ id: 50 + i, ptype: 'Entire home', price: '$250.00' })),
    ...Array.from({ length: 10 }, (_, i) => ({ id: 80 + i, room: 'Private room', ptype: 'Private room in guesthouse', price: '$90.00' }))];
  const out = askingFromCsv(csv(rows), '2026-01-01');
  assert.equal(out.cells.Hollywood.guesthouse['1'][0], 10); assert.equal(out.cells.Hollywood.guesthouse['1'][2], 150);
  assert.equal(out.cells.Hollywood.entire['1'][0], 20);
  assert.equal(JSON.stringify(out).includes('Private room in guesthouse'), false);
});

test('the published monthly table has the same privacy shape as the short-stay table', () => {
  const t = ASKING_PRICES_LA_MONTHLY;
  assert.equal(t.licence, 'CC BY 4.0'); assert.equal(t.stay, 'monthly'); assert.match(t.priceKind, /not earnings/);
  for (const rooms of Object.values(t.cells)) for (const beds of Object.values(rooms)) for (const c of Object.values(beds)) { assert.ok(c[0] >= MIN_CELL); assert.equal(c.length, t.cellFields.length); }
  assert.doesNotMatch(JSON.stringify(t), /https?:\/\/(?!insideairbnb\.com)|host_|listing_url|latitude/);
});

test('askingFor: the finest cell published: a cell missing in the nearest neighbourhood falls to the next one within reach, not straight to the whole area', () => {
  const names = Object.keys(centres);
  const a = centres[names[0]];
  // two fictional neighbourhoods 1 km and 3 km away; only the farther one has a 3-bedroom cell
  const C = { Near: { lat: a.lat + 0.009, lng: a.lng }, Far: { lat: a.lat + 0.027, lng: a.lng } };
  const cell = [12, 200, 250, 300, 2, 200];
  const T = { ...ASKING_PRICES_LA, stay: 'short', cells: { Near: { entire: { 2: cell } }, Far: { entire: { 3: [14, 210, 260, 320, 2, 210] } }, '*': { entire: { 3: [500, 150, 240, 400, 2, 250] } } } };
  const r = askingFor({ categoryKey: 'entire_home', bedrooms: 3, lat: a.lat, lng: a.lng }, T, C, distanceM);
  assert.equal(r.level, 'neighbourhood'); assert.equal(r.place, 'Far'); assert.equal(r.median, 260);
  // a neighbourhood beyond reach (over 5 km) is not used: the area-wide cell is, and says so
  const C2 = { Near: C.Near, Far: { lat: a.lat + 0.09, lng: a.lng } };
  const r2 = askingFor({ categoryKey: 'entire_home', bedrooms: 3, lat: a.lat, lng: a.lng }, T, C2, distanceM);
  assert.equal(r2.level, 'area'); assert.equal(r2.median, 240);
  // a cell with fewer than 10 listings is never used
  const T3 = { ...T, cells: { ...T.cells, Far: { entire: { 3: [9, 210, 260, 320, 2, 210] } } } };
  assert.equal(askingFor({ categoryKey: 'entire_home', bedrooms: 3, lat: a.lat, lng: a.lng }, T3, C, distanceM).level, 'area');
});

test('review #7: an ADU is compared with guesthouse listings of its own bedroom count; unknown bedrooms say they were taken as one', () => {
  const hw = centres.Hollywood;
  const two = askingFor({ categoryKey: 'adu', bedrooms: 2, lat: hw.lat, lng: hw.lng }, ASKING_PRICES_LA, centres, distanceM);
  assert.match(two.group, /2 bedrooms/);
  const area2 = ASKING_PRICES_LA.cells['*'].guesthouse['2'];
  if (two.level === 'area') assert.equal(two.median, area2[2]);
  const zero = askingFor({ categoryKey: 'adu', bedrooms: 0, lat: hw.lat, lng: hw.lng }, ASKING_PRICES_LA, centres, distanceM);
  assert.match(zero.group, /studio/);
  const unknown = askingFor({ categoryKey: 'adu', bedrooms: null, lat: hw.lat, lng: hw.lng }, ASKING_PRICES_LA, centres, distanceM);
  assert.match(unknown.group, /1 bedroom/);
  assert.match(unknown.aduCaveat, /bedrooms are not on file/);
  assert.doesNotMatch(two.aduCaveat, /bedrooms are not on file/);
});
