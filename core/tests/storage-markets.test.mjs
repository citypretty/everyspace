// Garage, shed and attic storage outside Los Angeles County: Public Storage's own market rows, only where a parcel is verified to be in a
// county the market's named city is in. Made-up parcels only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as prices from '../commercial-prices.js';
import { buildSpaces, storageRate, notIncluded } from '../spaces.js';
import { inLaCountyParcel, verifiedCountyFips } from '../price-coverage.js';
import { countyProfile } from '../../estimate/county-path.js';

const { commercialPrice, PUBLIC_STORAGE_LA_2025, PUBLIC_STORAGE_MARKETS_2025: MARKETS = {}, STORAGE_MARKET_COUNTIES: COUNTIES = {} } = prices;
const { _credit, ...R } = JSON.parse(readFileSync(new URL('./fixtures/spaces-recorded.json', import.meta.url), 'utf8'));
const NOW = '2026-12-29T00:00:00Z', O = { categoryKey: 'garage_storage', unit: 'month' };
const A = (value, tag = 'measured') => ({ value, tag, source: 'test', confidence: 0.8 });
const place = (countyFips, county, state, tag) => ({ jurisdiction: A({ country: 'US', state, countyFips, county, city: 'Example City' }, tag), parcel_id: A('R123456') });
const SD = place('06073', 'San Diego County', 'CA'), ORANGE = place('06059', 'Orange County', 'CA'), TRAVIS = place('48453', 'Travis County', 'TX');
const SD_LINE = "Public Storage's San Diego market, 2025 (commercial comparison); this address is in San Diego County, which contains all or part of San Diego; the filing does not define the market's boundary";
const garage = (at, sqft = 200) => commercialPrice(O, { attributes: { ...at, garage_area_sqft: A(sqft) }, history: {} }, NOW);
const spacesAt = (at, answers = {}) => buildSpaces({ profile: { attributes: { ...R.house.attributes, ...at } }, geometry: R.house.geometry, rents: R.house.rents, city: null, answers: { isHome: true, attic: true, basement: true, ...answers } });
const storage = (r) => Object.fromEntries(r.spaces.flatMap((s) => s.uses.filter((u) => u.id === 'storage').map((u) => [s.id, u])));

// facilities; $ a year per occupied sq ft; average occupancy; $ a year per available sq ft, copied from the filing's table
const FILED = `San Francisco 130; 33.66; 94.0%; 31.63 | New York 90; 32.97; 93.2%; 30.72 | Washington DC 109; 27.48; 93.2%; 25.62 | Miami 85; 30.07; 92.6%; 27.84 | Seattle-Tacoma 95; 26.66; 92.2%; 24.59 | Dallas-Ft. Worth 136; 17.41; 89.5%; 15.59 | Houston 128; 16.97; 90.2%; 15.32 | Chicago 132; 21.13; 92.7%; 19.60 | Atlanta 107; 16.10; 88.5%; 14.25 | West Palm Beach 42; 25.80; 91.5%; 23.61 | Orlando-Daytona 72; 18.66; 89.9%; 16.78 | Philadelphia 60; 20.52; 92.7%; 19.02 | Baltimore 40; 23.40; 93.0%; 21.77 | San Diego 22; 30.51; 93.9%; 28.64 | Charlotte 57; 15.79; 89.8%; 14.18 | Denver 60; 19.27; 91.6%; 17.66 | Tampa 56; 19.32; 91.2%; 17.62 | Phoenix 45; 19.34; 91.8%; 17.75 | Detroit 43; 18.21; 92.7%; 16.88 | Boston 27; 28.94; 93.7%; 27.12 | Honolulu 11; 55.26; 95.6%; 52.82 | Portland 44; 21.74; 92.3%; 20.06 | Minneapolis/St. Paul 50; 16.84; 93.1%; 15.68 | Sacramento 34; 21.70; 92.8%; 20.13`;

test('every market row carries the filing\'s numbers, source and read date, in the shape of the Los Angeles record', () => {
  const want = Object.fromEntries(FILED.split(' | ').map((t) => { const m = /^(.+) (\d+); ([\d.]+); ([\d.]+)%; ([\d.]+)$/.exec(t); return [m[1], [+m[2], +m[3], +m[4], +m[5]]]; }));
  assert.equal(Object.keys(want).length, 24);
  assert.deepEqual(Object.fromEntries(Object.entries(MARKETS).map(([k, r]) => [k, [r.facilities, r.realizedRentPerOccupiedSqftYear, Math.round(r.averageOccupancy * 1000) / 10, r.realizedRentPerAvailableSqftYear]])), want);
  assert.ok(Object.isFrozen(MARKETS));
  for (const [k, r] of Object.entries(MARKETS)) {
    assert.ok(Object.isFrozen(r), k);
    assert.deepEqual(Object.keys(r).sort(), Object.keys(PUBLIC_STORAGE_LA_2025).sort(), k);
    assert.deepEqual([r.sourceUrl, r.licence, r.read], [PUBLIC_STORAGE_LA_2025.sourceUrl, PUBLIC_STORAGE_LA_2025.licence, '2026-12-29'], k);
    assert.ok(r.source.endsWith(`Trends by Market, ${k}`), k);
    // the filing's own arithmetic: available is about occupied times occupancy
    assert.ok(Math.abs(r.realizedRentPerOccupiedSqftYear * r.averageOccupancy - r.realizedRentPerAvailableSqftYear) < 0.05, k);
  }
});

test('the counties are exactly the listed ones, each with a market that has a row; every market is reached', () => {
  assert.deepEqual(Object.keys(COUNTIES).sort(), '04013 06067 06073 06075 08031 11001 12057 12086 12095 12099 12127 13121 15003 17031 24510 25025 26163 27053 27123 36005 36047 36061 36081 36085 37119 41051 42101 48113 48201 48439 53033 53053'.split(' '));
  assert.deepEqual([...new Set(Object.values(COUNTIES).map((c) => c[0]))].sort(), Object.keys(MARKETS).sort());
  for (const [fips, [market]] of Object.entries(COUNTIES)) assert.equal(garage(place(fips, 'x', 'XX')).priceCents.value, Math.round((MARKETS[market].realizedRentPerOccupiedSqftYear / 12) * 200 * 100), fips);
});

test('a San Diego County parcel: garage storage priced from the San Diego row, and the source says whose figures and where', () => {
  const p = garage(SD);
  assert.equal(p.priceCents.value, 50850);
  assert.equal(p.maxGrossCentsPerYear, 610200);
  assert.ok(p.priceCents.source.startsWith(`${SD_LINE}. `)); assert.equal(p.adjustments[0], `${SD_LINE}.`);
  assert.match(p.caveats[0], /across 22 San Diego facilities/);
  assert.doesNotMatch(JSON.stringify(p), /Los Angeles/);
  const r = spacesAt(SD), s = storage(r);
  assert.deepEqual([s.garage.monthly, s.attic.monthly, s.basement.monthly], [477, 239, 239]);
  assert.equal(s.garage.sources[0].text, `${SD_LINE}. $28.64 a year per sq ft, empty units counted, for 200 sq ft. A staffed storage site; a home garage may bring less`);
  assert.equal(s.garage.sources[0].url, PUBLIC_STORAGE_LA_2025.sourceUrl);
  assert.ok(!/garage|attic|basement/.test(notIncluded(r.best.unpriced)));
});

test('a city may cross its county line: every source line says "all or part of", save the two that are exact', () => {
  for (const [fips, [market, , holds]] of Object.entries(COUNTIES)) {
    const want = market === 'New York' ? /^is part of New York City$/ : fips === '24510' ? /^is the city of Baltimore, not Baltimore County$/ : /^contains all or part of [A-Z]/;
    assert.match(holds, want, fips);
  }
});

test('the estimator\'s summary names the market with the same caveat; the Los Angeles sentence is unchanged', () => {
  assert.equal(prices.storageSummary({ attributes: SD }), "The garage storage price is a commercial self-storage comparison (Public Storage, San Diego; the filing does not define the market's boundary), not residential earnings.");
  assert.equal(prices.storageSummary({ attributes: place('06037', 'Los Angeles County', 'CA') }), 'The garage storage price is a commercial self-storage comparison (Public Storage, Los Angeles), not residential earnings.');
  assert.match(readFileSync(new URL('../../estimate/app.js', import.meta.url), 'utf8'), /kinds\.has\('commercial'\)\) parts\.push\(storageSummary\(S\.profile\)\)/);
});

test('the county read at the looked-up point, as the lookup hands it over, is what prices it', () => {
  const src = (value) => ({ value, tag: 'measured', source: 'Example County GIS', confidence: 0.8, retrieved_at: NOW });
  const pj = { address: '1 Example St, Example City, CA', fields: { address: src('1 Example St, Example City, CA'), apn: src('R123456') }, details: { jurisdiction: { country: 'US', state: 'CA', countyFips: '06073', county: 'San Diego County' } } };
  assert.equal(verifiedCountyFips(countyProfile(pj, NOW)), '06073');
  assert.equal(verifiedCountyFips(countyProfile({ ...pj, details: {} }, NOW)), null, 'no parcel found, no county');
});

test('Orange County, California and a county with no market stay without a price, in the same words as before', () => {
  for (const at of [ORANGE, TRAVIS]) {
    assert.equal(garage(at), null);
    const r = spacesAt({ ...at, location: A({ lat: 30, lng: -97 }) }), s = storage(r); // far from every public garage with a parking rate
    assert.deepEqual([s.garage.monthly, s.attic.monthly, s.garage.sources], [null, null, []]);
    assert.equal(notIncluded(r.best.unpriced), 'Not included: back building (garage or workshop), backyard, basement, attic — price not available yet');
  }
});

test('a county the owner typed or chose, or no parcel on file, gives nothing', () => {
  for (const at of [place('06073', 'San Diego County', 'CA', 'owner-confirmed'), { ...SD, parcel_id: { value: null, tag: 'unavailable' } }, { ...SD, jurisdiction: A({ country: 'US', state: 'CA', county: 'San Diego County' }) }]) {
    assert.equal(garage(at), null);
    assert.equal(storage(spacesAt(at)).garage.monthly, null);
  }
});

test('Los Angeles County is byte for byte what it was before the other markets', () => {
  // building costs and what follows from them are left out: they changed on purpose when permit-declared values went
  const earnings = ({ withAdditions, ...r }) => ({ ...r, additions: r.additions.map(({ cost, costGap, payback, ...a }) => (a.id === 'rv_pad' ? { ...a, detail: '' } : a)).sort((a, b) => (a.id < b.id ? -1 : 1)) });
  const la = place('06037', 'Los Angeles County', 'CA');
  assert.equal(inLaCountyParcel({ attributes: la }), true);
  const out = JSON.stringify([garage(la), garage(la, 437), commercialPrice({ ...O, unit: 'week' }, { attributes: { ...la, garage_area_sqft: A(100, 'owner-confirmed') } }, NOW), storageRate(200, true), storageRate(120, true),
    ...Object.keys(R).filter((k) => k !== 'noRecord').map((k) => earnings(buildSpaces({ profile: { attributes: R[k].attributes }, geometry: R[k].geometry, rents: R[k].rents, city: R[k].city, answers: { attic: true, basement: true } })))]);
  assert.equal(createHash('sha256').update(out).digest('hex'), '9bea2687099b26cde0f50cde9a711cd74c63f2ef112cb4153ae06075bdf28ee7', 'recorded from 194c722');
  assert.equal(storageRate(200, true).monthly, 565);
});
