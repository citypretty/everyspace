// core/property-identity.js against a fictional assessor layer (every address, parcel number and point here is invented).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveProperty, parseTyped, parseParcel, characteristicsOf, jurisdictionOf, insidePoint } from '../property-identity.js';
import { pointInPolygon } from '../geometry.js';

const sq = (lng, lat, d = 0.0002) => [[[lng, lat], [lng, lat + d], [lng + d, lat + d], [lng + d, lat], [lng, lat]]]; // clockwise (Esri outer)
const rec = (o) => ({ SitusDirection: null, SitusUnit: null, SitusFraction: null, UseCode: '0100', UseType: 'Residential', UseDescription: 'Single',
  'Shape.STArea()': 5000, CENTER_LAT: o.lat ?? 34.01, CENTER_LON: o.lng ?? -118.31, ...o });
const F = [
  { a: rec({ AIN: '9990001001', APN: '9990-001-001', SitusHouseNo: '100', SitusStreet: 'SAMPLE AVE', SitusCity: 'LOS ANGELES CA', SitusZIP: '90001', SitusFullAddress: '100 SAMPLE AVE LOS ANGELES CA 90001', TaxRateCity: 'LOS ANGELES', SQFTmain1: 1500, Bedrooms1: 3, Bathrooms1: 2, Units1: 1, YearBuilt1: '1950', lat: 34.0101, lng: -118.3099 }), g: sq(-118.31, 34.01) },
  // a house with a small second dwelling record
  { a: rec({ AIN: '9990001002', SitusHouseNo: '104', SitusStreet: 'SAMPLE AVE', SitusCity: 'LOS ANGELES CA', SitusZIP: '90001', TaxRateCity: 'LOS ANGELES', UseCode: '0200', UseDescription: 'Two Units',
    SQFTmain1: 1600, Bedrooms1: 3, Units1: 1, YearBuilt1: '1948', SQFTmain2: 450, Bedrooms2: 1, Units2: 1, YearBuilt2: '2021' }), g: sq(-118.3105, 34.01) },
  // a 34-unit building
  { a: rec({ AIN: '9990002001', SitusHouseNo: '8820', SitusStreet: 'FIXTURE WAY', SitusCity: 'EXAMPLETON CA', SitusZIP: '91999', TaxRateCity: 'EXAMPLETON', UseCode: '0500', UseDescription: 'Five or more apartments',
    SQFTmain1: 30000, Bedrooms1: 40, Units1: 34, YearBuilt1: '1965' }), g: sq(-118.2, 34.1, 0.001) },
  // community name inside the city
  { a: rec({ AIN: '9990003001', SitusHouseNo: '7', SitusStreet: 'DUNE ST', SitusCity: 'LOS ANGELES CA', SitusZIP: '90002', TaxRateCity: 'LOS ANGELES', SQFTmain1: 900, Units1: 1 }), g: sq(-118.4, 33.99) },
  // unincorporated
  { a: rec({ AIN: '9990004001', SitusHouseNo: '55', SitusStreet: 'HILL RD', SitusCity: 'CANYON CA', SitusZIP: '91998', TaxRateCity: 'unincorporated', SQFTmain1: 1100, Units1: 1 }), g: sq(-118.6, 34.3) },
  // same street address in two other cities
  { a: rec({ AIN: '9990005001', SitusHouseNo: '200', SitusDirection: 'E', SitusStreet: 'CENTER ST', SitusCity: 'ALPHA CA', SitusZIP: '91801', TaxRateCity: 'ALPHA' }), g: sq(-118.1, 34.05) },
  { a: rec({ AIN: '9990005002', SitusHouseNo: '200', SitusDirection: 'E', SitusStreet: 'CENTER ST', SitusCity: 'BETA CA', SitusZIP: '91776', TaxRateCity: 'BETA' }), g: sq(-118.09, 34.05) },
  // condo units
  // one condominium unit record alone at its address (unit 1); unit 2 has no record here
  { a: rec({ AIN: '9990007001', SitusHouseNo: '300', SitusStreet: 'SAMPLE AVE', SitusUnit: 'UNIT 1', SitusCity: 'LOS ANGELES CA', SitusZIP: '90001', TaxRateCity: 'LOS ANGELES', UseCode: '010C', SQFTmain1: 700, Bedrooms1: 1, Units1: 1 }), g: sq(-118.312, 34.01) },
  ...[1, 2, 3].map((u) => ({ a: rec({ AIN: `999000600${u}`, SitusHouseNo: '7700', SitusStreet: 'SAMPLE CT', SitusUnit: `UNIT   ${u}`, SitusCity: 'LOS ANGELES CA', SitusZIP: '91304', TaxRateCity: 'LOS ANGELES', UseCode: '010C', SQFTmain1: 800, Bedrooms1: 2, Units1: 1 }), g: sq(-118.5, 34.2, 0.0006) })),
];

/** A fake layer that understands the few `where` shapes the resolver writes. */
function fakeFetch(log = []) {
  return async (url) => {
    const u = new URL(url); const p = u.searchParams; log.push(p.get('where') ?? p.get('geometry'));
    const w = p.get('where') ?? '';
    let hits = F;
    let m;
    if ((m = /AIN='(\d+)'/.exec(w))) hits = F.filter((f) => f.a.AIN === m[1]);
    else if ((m = /^SitusHouseNo='(\d+)' AND SitusStreet LIKE '([A-Z0-9 ]+)%'$/.exec(w))) hits = F.filter((f) => f.a.SitusHouseNo === m[1] && f.a.SitusStreet.startsWith(m[2]));
    else if ((m = /^SitusZIP LIKE '(\d+)%'$/.exec(w))) hits = F.filter((f) => f.a.SitusZIP.startsWith(m[1]));
    else if ((m = /^TaxRateCity='([A-Z ]+)'$/.exec(w))) hits = F.filter((f) => f.a.TaxRateCity === m[1]);
    else if ((m = /^SitusCity LIKE '([A-Z ]+)%' OR TaxRateCity='([A-Z ]+)'$/.exec(w))) hits = F.filter((f) => f.a.SitusCity.startsWith(m[1]) || f.a.TaxRateCity === m[2]);
    else if ((m = /^SitusStreet LIKE '([A-Z0-9 ]+)%' AND SitusZIP LIKE '(\d+)%'$/.exec(w))) hits = F.filter((f) => f.a.SitusStreet.startsWith(m[1]) && f.a.SitusZIP.startsWith(m[2]));
    else if (p.get('geometry')) {
      const [lng, lat] = p.get('geometry').split(',').map(Number);
      hits = F.filter((f) => pointInPolygon({ lat, lng }, { type: 'Polygon', coordinates: [[...f.g[0]].reverse()] }));
      if (p.get('distance')) hits = F.filter((f) => Math.abs(f.a.CENTER_LAT - lat) < 0.0005 && Math.abs(f.a.CENTER_LON - lng) < 0.0005);
    } else hits = [];
    const body = p.get('returnCountOnly') ? { count: hits.length } : { features: hits.map((f) => ({ attributes: f.a, ...(p.get('returnGeometry') === 'true' ? { geometry: { rings: f.g } } : {}) })) };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}
const deps = (log) => ({ fetch: fakeFetch(log), now: '2026-12-19T00:00:00.000Z' });

test('parse: parcel numbers and typed parts', () => {
  assert.equal(parseParcel('9990-001-001'), '9990001001');
  assert.equal(parseParcel('lac-ain:9990001001'), '9990001001');
  assert.equal(parseParcel('12345'), null);
  const t = parseTyped('100 N Sample Ave Apt 4, Los Angeles, CA 90001');
  assert.equal(t.ok, true);
  assert.deepEqual([t.houseNo, t.dir, t.street, t.suffix, t.city, t.zip, t.state, t.unit], ['100', 'N', 'SAMPLE', 'AVE', 'LOS ANGELES', '90001', 'CA', '4']);
  assert.equal(parseTyped("100 Sample Ave; DROP").ok, false);
});

test('matched: one parcel, its facts are the summed improvement records, the point is inside the outline', async () => {
  const r = await resolveProperty('100 Sample Ave, Los Angeles, CA 90001', deps());
  assert.equal(r.status, 'matched');
  assert.equal(r.property.key, 'lac-ain:9990001001');
  assert.equal(r.property.characteristics.bedrooms.value, 3);
  assert.equal(r.property.jurisdiction.city, 'Los Angeles');
  assert.ok(pointInPolygon({ lat: r.property.lat, lng: r.property.lng }, r.property.outline));
  assert.ok(r.sources.every((s) => s.terms.quote.includes('commercial and/or personal use')));
});

test('a second small living-area record is flagged as a possible ADU, never as a certain one', async () => {
  const r = await resolveProperty('104 Sample Ave, Los Angeles, CA 90001', deps());
  const sd = r.property.characteristics.secondDwelling;
  assert.equal(sd.value.livingAreaSqft, 450);
  assert.equal(sd.reliability, 'possible');
  assert.match(sd.note, /does not say whether it is a permitted ADU/);
  assert.equal(r.property.characteristics.units.value, 2);
  assert.equal(r.property.characteristics.livingAreaSqft.value, 2050);
});

test('34-unit building: units and bedrooms are the building totals; a typed unit is noted as not a parcel', async () => {
  const r = await resolveProperty('8820 Fixture Way Apt 12, Exampleton, CA 91999', deps());
  assert.equal(r.status, 'matched');
  assert.equal(r.property.characteristics.units.value, 34);
  assert.ok(r.notes.some((n) => /not a separate parcel/.test(n)));
  assert.equal(r.property.characteristics.secondDwelling.value, null);
});

test('community name: a place name the record lacks is asked (review #7); the chosen parcel gives the tax-rate city', async () => {
  const r = await resolveProperty('7 Dune St, Seaside, CA 90002', deps());
  assert.equal(r.status, 'needs_confirmation');
  assert.equal(r.code, 'different_city');
  assert.deepEqual(r.candidates.map((c) => c.parcelId), ['9990003001']);
  const chosen = await resolveProperty({ parcel: r.candidates[0].parcelId }, deps());
  assert.equal(chosen.status, 'matched');
  assert.equal(chosen.property.jurisdiction.city, 'Los Angeles');
});

test('unincorporated: no city, unincorporated true', async () => {
  const r = await resolveProperty('55 Hill Rd, Canyon, CA 91998', deps());
  assert.equal(r.status, 'matched');
  assert.equal(r.property.jurisdiction.city, null);
  assert.equal(r.property.jurisdiction.unincorporated, true);
  assert.equal(jurisdictionOf({ TaxRateCity: 'unincorporated', SitusCity: 'CANYON CA' }).postalCity, 'Canyon');
});

test('different city is never matched; another incorporated city typed', async () => {
  const r = await resolveProperty('200 E Center St, Alpha Hills, CA 91801', deps());
  // Alpha Hills is on no record: asked, even though the ZIP is Alpha's (review #7)
  assert.equal(r.status, 'needs_confirmation');
  assert.deepEqual(r.candidates.map((c) => c.parcelId), ['9990005001', '9990005002']);
  const r2 = await resolveProperty('200 E Center St, Gamma, CA 91777', deps());
  assert.equal(r2.status, 'outside_coverage'); // no parcel has 91777
  const r3 = await resolveProperty('200 E Center St, Beta, CA', deps());
  assert.equal(r3.status, 'matched');
  assert.equal(r3.property.parcelId, '9990005002');
  const r4 = await resolveProperty('200 E Center St, Exampleton, CA', deps());
  assert.equal(r4.status, 'needs_confirmation');
  assert.equal(r4.code, 'different_city');
  assert.equal(r4.property, null);
  assert.ok(r4.candidates.every((c) => c.differsBy.includes('city')));
});

test('no city or ZIP typed: never matched', async () => {
  const r = await resolveProperty('100 Sample Ave', deps());
  assert.equal(r.status, 'needs_confirmation');
  assert.equal(r.property, null);
});

test('house number that does not exist: nearest numbers offered, none chosen', async () => {
  const r = await resolveProperty('102 Sample Ave, Los Angeles, CA 90001', deps());
  assert.equal(r.status, 'needs_confirmation');
  assert.equal(r.code, 'number_not_found');
  assert.deepEqual(r.candidates.map((c) => c.parcelId).sort(), ['9990001001', '9990001002', '9990007001']);
});

test('outside coverage: another state needs no request; a ZIP no county parcel has', async () => {
  const log = [];
  const r = await resolveProperty('1 Example St, Springfield, IL 62701', deps(log));
  assert.equal(r.status, 'outside_coverage');
  assert.equal(log.length, 0);
  const r2 = await resolveProperty('100 Sample Ave, Faraway, CA 92704', deps());
  assert.equal(r2.status, 'outside_coverage');
  const r3 = await resolveProperty({ lat: 40, lng: -100 }, deps());
  assert.equal(r3.status, 'outside_coverage');
});

test('condominium units: several -> choose; typed unit -> that unit; unknown unit -> choose', async () => {
  const r = await resolveProperty('7700 Sample Ct, Los Angeles, CA 91304', deps());
  assert.equal(r.code, 'several_units');
  assert.equal(r.candidates.length, 3);
  const r2 = await resolveProperty('7700 Sample Ct Unit 2, Los Angeles, CA 91304', deps());
  assert.equal(r2.status, 'matched');
  assert.equal(r2.property.parcelId, '9990006002');
  assert.equal(r2.property.unit, '2');
  const r3 = await resolveProperty('7700 Sample Ct Unit 9, Los Angeles, CA 91304', deps());
  assert.equal(r3.code, 'unit_not_found');
});

test('parcel number: opens exactly that parcel; with a different address it asks; unknown number is not found', async () => {
  const r = await resolveProperty({ parcel: '9990-002-001' }, deps());
  assert.equal(r.status, 'matched');
  assert.equal(r.property.characteristics.units.value, 34);
  const r2 = await resolveProperty({ parcel: '9990002001', address: '100 Sample Ave, Los Angeles, CA 90001' }, deps());
  assert.equal(r2.status, 'needs_confirmation');
  assert.equal(r2.code, 'inputs_disagree');
  assert.deepEqual(r2.candidates.map((c) => c.parcelId), ['9990002001', '9990001001']);
  const r3 = await resolveProperty({ parcel: '9990002001', address: '8820 Fixture Way, Exampleton, CA 91999' }, deps());
  assert.equal(r3.status, 'matched');
  const r4 = await resolveProperty({ parcel: '0000000000' }, deps());
  assert.equal(r4.code, 'no_such_parcel');
  assert.equal(r4.property, null);
});

test('a service failure never becomes a property', async () => {
  const r = await resolveProperty('100 Sample Ave, Los Angeles, CA 90001', { fetch: async () => new Response('nope', { status: 500 }), now: '2026-12-19T00:00:00Z' });
  assert.equal(r.status, 'not_found');
  assert.equal(r.code, 'service_error');
  assert.equal(r.property, null);
});

test('point: inside one parcel matches; insidePoint is inside an L-shaped outline', async () => {
  const r = await resolveProperty({ lat: 34.0101, lng: -118.3099 }, deps());
  assert.equal(r.status, 'matched');
  assert.equal(r.property.parcelId, '9990001001');
  const L = { type: 'Polygon', coordinates: [[[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3], [0, 0]]] };
  const p = insidePoint(L);
  assert.ok(pointInPolygon(p, L));
});

test('characteristics: zero and blank are not on file, never 0', () => {
  const c = characteristicsOf({ UseCode: '0100', UseType: 'Residential', UseDescription: 'Single', SQFTmain1: 0, Bedrooms1: 0, Units1: 0, YearBuilt1: '0000' });
  assert.equal(c.bedrooms.value, null);
  assert.equal(c.bedrooms.status, 'not on file');
  assert.equal(c.livingAreaSqft.value, null);
  assert.equal(c.yearBuilt.value, null);
});

// ---- outside review findings (#5, #6, #7): each written to fail before the fix ----------------------------------------------------------

test('#5 a parcel number with a point inside ANOTHER parcel is never matched to either: it asks', async () => {
  // point inside 9990001002 (104 Sample Ave), parcel number 9990001001
  const r = await resolveProperty({ parcel: '9990001001', lat: 34.0101, lng: -118.3104 }, deps());
  assert.equal(r.status, 'needs_confirmation');
  assert.equal(r.code, 'inputs_disagree');
  assert.equal(r.property, null);
  assert.ok(r.candidates.some((c) => c.parcelId === '9990001001'));
});

test('#5 parcel number and its own address agree, but the point is elsewhere: asks instead of ignoring the point', async () => {
  const r = await resolveProperty({ parcel: '9990001001', address: '100 Sample Ave, Los Angeles, CA 90001', lat: 34.0101, lng: -118.3104 }, deps());
  assert.equal(r.status, 'needs_confirmation');
  assert.equal(r.code, 'inputs_disagree');
  const ok = await resolveProperty({ parcel: '9990001001', address: '100 Sample Ave, Los Angeles, CA 90001', lat: 34.0101, lng: -118.3099 }, deps());
  assert.equal(ok.status, 'matched');
  assert.equal(ok.property.parcelId, '9990001001');
});

test('#6 a different condominium unit is never matched: alone at the address, and through its parcel number', async () => {
  const r = await resolveProperty('300 Sample Ave Unit 2, Los Angeles, CA 90001', deps());
  assert.notEqual(r.status, 'matched');
  assert.equal(r.status, 'needs_confirmation');
  assert.equal(r.code, 'unit_not_found');
  assert.equal(r.candidates[0].unit, '1');
  const r2 = await resolveProperty({ parcel: '9990007001', unit: '2' }, deps());
  assert.equal(r2.status, 'needs_confirmation');
  assert.equal(r2.code, 'inputs_disagree');
  const r3 = await resolveProperty({ parcel: '9990007001', address: '300 Sample Ave Unit 2, Los Angeles, CA 90001' }, deps());
  assert.equal(r3.status, 'needs_confirmation');
  // the same unit is matched; a parcel that is the whole building is not a conflict with a unit (it is noted)
  assert.equal((await resolveProperty({ parcel: '9990007001', unit: 'Unit 1' }, deps())).status, 'matched');
  const whole = await resolveProperty({ parcel: '9990002001', unit: '12' }, deps());
  assert.equal(whole.status, 'matched');
  assert.ok(whole.notes.some((n) => /not a separate parcel/.test(n)));
});

test('#7 a city name the record does not have is never read as a neighbourhood: it asks', async () => {
  const r = await resolveProperty('100 Sample Ave, Santa Ana, CA 90001', deps());
  assert.equal(r.status, 'needs_confirmation');
  assert.equal(r.code, 'different_city');
  assert.equal(r.property, null);
  assert.ok(r.candidates.every((c) => c.differsBy.includes('city')));
});

test('#7 words after the street are read as the city or refused, never dropped', async () => {
  // a comma missing before the city: the words are the city, and a city the record does not have is asked about, never opened
  const t = parseTyped('100 Sample Ave Pasadena, CA 90001');
  assert.deepEqual([t.ok, t.street, t.city, t.zip], [true, 'SAMPLE', 'PASADENA', '90001']);
  const r = await resolveProperty('100 Sample Ave Pasadena, CA 90001', deps());
  assert.deepEqual([r.status, r.code, r.property], ['needs_confirmation', 'different_city', null], 'read, and found only with another city: not "could not be read"');
  // words that are no city are refused
  const n = parseTyped('100 Sample Ave Rear, Los Angeles, CA 90001');
  assert.equal(n.ok, false);
  assert.match(n.why, /REAR/);
  const b = await resolveProperty('100 Sample Ave Rear, Los Angeles, CA 90001', deps());
  assert.deepEqual([b.status, b.code], ['not_found', 'bad_query']);
  // a direction or a second street word after the street name is part of it
  assert.equal(parseTyped('100 Sample Ave N, Los Angeles, CA 90001').ok, true);
  assert.equal(parseTyped('100 Park View Ave, Los Angeles, CA 90001').ok, true);
});

test('hand-off: an assessor-style address with no commas is read; with the parcel number it opens exactly that parcel', async () => {
  const t = parseTyped('100 SAMPLE AVE LOS ANGELES CA 90001');
  assert.equal(t.ok, true);
  assert.deepEqual([t.houseNo, t.street, t.suffix, t.city, t.state, t.zip], ['100', 'SAMPLE', 'AVE', 'LOS ANGELES', 'CA', '90001']);
  const r = await resolveProperty({ parcel: 'lac-ain:9990001001', address: '100 SAMPLE AVE LOS ANGELES CA 90001' }, deps());
  assert.equal(r.status, 'matched');
  assert.equal(r.property.parcelId, '9990001001');
  const alone = await resolveProperty('100 SAMPLE AVE LOS ANGELES CA 90001', deps());
  assert.equal(alone.status, 'matched');
  assert.equal(alone.property.parcelId, '9990001001');
  // the parcel's own address disagrees with the one given: asked, never opened
  const dis = await resolveProperty({ parcel: '9990001001', address: '102 SAMPLE AVE LOS ANGELES CA 90001' }, deps());
  assert.equal(dis.status, 'needs_confirmation');
  // no street type: where the street ends cannot be told, so it is refused rather than guessed
  assert.equal(parseTyped('100 SAMPLEWAY LOS ANGELES CA 90001').ok, false);
  // an address that cannot be read next to a valid parcel number: the parcel is offered, not opened
  const un = await resolveProperty({ parcel: '9990001001', address: '100 SAMPLEWAY LOS ANGELES CA 90001' }, deps());
  assert.equal(un.status, 'needs_confirmation');
  assert.equal(un.candidates.length, 1);
  assert.equal(un.candidates[0].parcelId, '9990001001');
});

test('review #4: the comma-free form never drops a part it cannot read (a bare unit number before the city): it asks', async () => {
  const t = parseTyped('100 SAMPLE AVE 2 LOS ANGELES CA 90001');
  assert.equal(t.ok, false, 'not read as "100 SAMPLE AVE" with the "2" and the city thrown away');
  const r = await resolveProperty({ parcel: '9990001001', address: '100 SAMPLE AVE 2 LOS ANGELES CA 90001' }, deps());
  assert.notEqual(r.status, 'matched', 'asked, not opened');
  // the same address with the unit written out still reads
  const u = parseTyped('100 SAMPLE AVE UNIT 2 LOS ANGELES CA 90001');
  if (u.ok) assert.equal(u.city, 'LOS ANGELES');
});

test('a street direction added or changed is a near match: asked, even when it is the only parcel', async () => {
  for (const typed of ['200 Center St, Alpha, CA 91801', '200 Center St Alpha', '200 W Center St, Alpha, CA 91801', '200 E Center St W, Alpha, CA 91801']) {
    const r = await resolveProperty(typed, deps());
    assert.deepEqual([r.status, r.code, r.property], ['needs_confirmation', 'direction_differs', null], typed);
    assert.deepEqual(r.candidates.map((c) => [c.parcelId, c.differsBy[0]]), [['9990005001', 'direction']]); assert.match(r.reason, /200 E/i);
  }
  const added = await resolveProperty('100 N Sample Ave, Los Angeles, CA 90001', deps());
  assert.equal(added.code, 'direction_differs', 'a direction the record does not have');
  assert.equal((await resolveProperty('200 East Center Street, Alpha, CA 91801', deps())).status, 'matched', 'the same direction spelt out');
  assert.equal((await resolveProperty({ parcel: '9990005001' }, deps())).status, 'matched', 'choosing it opens it');
});
