import test from 'node:test';
import assert from 'node:assert/strict';
import { askingFromCsv, MIN_CELL } from '../asking-prices.js';
import { ASKING_PRICES_LA } from '../data/asking-prices-la.js';

const HEAD = 'id,listing_url,host_id,host_name,name,latitude,longitude,room_type,bedrooms,price,neighbourhood_cleansed,availability_365,number_of_reviews_ltm,minimum_nights';
const row = (o) => [o.id ?? 1, 'https://x/y', 99, 'Hosty', 'Cozy "place", nice', 34.1, -118.2, o.room ?? 'Entire home/apt', o.beds ?? '1', o.price ?? '$100.00', o.hood ?? 'Hollywood', o.avail ?? 200, o.rev ?? 3, o.min ?? 2]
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

test('the shipped Los Angeles file: no listing-level fields and no cell under 10 listings', () => {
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
import { FEATURE_VALUES_LA } from '../data/feature-values-la.js';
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
  assert.equal(askingFor({ categoryKey: 'adu', lat: hw.lat, lng: hw.lng }, ASKING_PRICES_LA, centres, distanceM).group, 'entire places, 1 bedroom');
  const fake = { ...ASKING_PRICES_LA, cells: { '*': ASKING_PRICES_LA.cells['*'] } };
  assert.equal(askingFor({ categoryKey: 'entire_home', bedrooms: 2, lat: hw.lat, lng: hw.lng }, fake, centres, distanceM).level, 'area');
});
