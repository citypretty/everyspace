// "Your spaces" on eight example homes (fixtures/spaces-recorded.json: public shapes, moved and stretched, with made-up facts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildSpaces, propertyKey, isHomeOnRecord, HOME_USE_CODES, pickBest, homeRent, roomRent, parkingRate, storageRate, bestAdditions, notIncluded } from '../spaces.js';
import { fieldsFromParcel } from '../providers/la-assessor.js';
import { variantResults } from './fixtures/spaces-variants.mjs';
import { ownChoiceForScope } from '../handoff-summary.js';
import { ownerConfirmed, NOT_CHECKED } from '../provenance.js';
import { zipRents } from '../providers/hud-safmr.js';
import { BENCHMARKS, HOME_SHARING, LA_CITY_NIGHT, FACILITY_FEES, facilityComparison } from '../data/space-prices.js';
import { laCityFacts, saysAdu, suggestsAduGone } from '../providers/la-city-property.js';
import { unitOfBuildingRecord } from '../identity-profile.js';
import { lotLayout } from '../space-layout.js';
import { pointInPolygon, centroid, localProjection } from '../geometry.js';

const { _credit, ...R } = JSON.parse(readFileSync(new URL('./fixtures/spaces-recorded.json', import.meta.url), 'utf8'));
const run = (k, answers = {}, change = {}) => buildSpaces({ profile: { attributes: { ...R[k].attributes, ...change } }, geometry: R[k].geometry, rents: R[k].rents, city: R[k].city, answers });
const HOME = { isHome: true };
const ids = (r) => r.spaces.map((s) => s.id);
const by = (r, id) => r.spaces.find((s) => s.id === id);

test('each address gives the spaces its records support', () => {
  const got = Object.fromEntries(Object.keys(R).map((k) => [k, ids(run(k, k === 'noRecord' ? HOME : {}))]));
  assert.deepEqual(got, {
    triplex: ['units', 'yard'], house: ['rooms', 'home', 'garage', 'yard'], duplex: ['units', 'garage', 'yard'], fourplex: ['units', 'yard'],
    duplexGarage: ['units', 'garage', 'driveway'], noRecord: ['rooms', 'home', 'driveway'], smallHouse: ['rooms', 'home', 'yard'], apartments: ['one_home'],
  });
});

test('a house: rooms, back building and what to add', () => {
  const r = run('house');
  assert.equal(by(r, 'rooms').uses[0].monthly, 2 * Math.round(4000 / 3));
  assert.equal(by(r, 'home').uses[0].monthly, 4000);
  assert.equal(r.best.picks.garage.id, 'storage');
  assert.equal(r.best.total, r.best.picks.rooms.monthly + r.best.picks.garage.monthly);
  assert.equal(r.additions.find((a) => a.id === 'adu').monthly, 2550);
});

test('every price carries a source and a use without one stays empty', () => {
  for (const k of Object.keys(R)) {
    const r = run(k, { basement: true, pool: true });
    for (const u of [...r.spaces.flatMap((s) => s.uses), ...r.additions]) {
      if (u.monthly === null) continue;
      assert.ok(u.monthly >= 0 && u.sources.length > 0 && u.sources.every((s) => /^https:\/\//.test(s.url)), `${k} ${u.id}`);
    }
    for (const id of ['nightly', 'mid', 'office', 'events', 'garden', 'boat', 'rv', 'hourly']) for (const s of r.spaces) for (const u of s.uses) if (u.id === id) assert.equal(u.monthly, null, `${k} ${id}`);
    for (const a of r.additions) if (a.cost) assert.ok(a.cost.low <= a.cost.high && a.cost.sources.length);
  }
});

test('a published figure that is not a rent is shown as what it is and never enters a total', () => {
  for (const b of Object.values(BENCHMARKS)) assert.ok(b.low > 0 && b.high >= b.low && b.per && b.what && b.sources.length && b.sources.every((s) => /^https:\/\//.test(s.url)));
  assert.equal(LA_CITY_NIGHT, 349, 'the city budget counts 13 of the 14 points of the tax');
  assert.match(BENCHMARKS.nightLaCity.sources[0].text, /13 of the 14 points/);
  const r = run('house', { pool: true }), u = (s, id) => by(r, s).uses.find((x) => x.id === id);
  assert.deepEqual([u('rooms', 'nightly').bench.low, u('rooms', 'office').bench.high, u('yard', 'events').bench.low, u('yard', 'garden').bench.high, u('pool', 'hourly').bench.low], [349, 440, 80, 200, 100]);
  for (const s of r.spaces) for (const x of s.uses) if (x.bench || x.barred) assert.deepEqual([x.monthly, x.low, x.high], [null, null, null]);
  assert.equal(run('house', { pool: true, use: { rooms: 'nightly', yard: 'events' } }).best.total, r.best.picks.garage.monthly, 'choosing one adds nothing');
  assert.equal(by(run('house', {}), 'home').uses.find((x) => x.id === 'mid').bench, null, 'no furnished premium is made up');
});

test('boat storage and EV charging: the public price in Los Angeles County only, and it never becomes income', () => {
  const drive = { driveway_area_sqft: { value: 400, tag: 'estimated' } }, add = (r, id) => r.additions.find((x) => x.id === id);
  const r = run('smallHouse', {}, drive), ev = add(r, 'ev');
  assert.deepEqual([ev.bench.low, ev.bench.high, ev.bench.per], [0.28, 0.45, 'per kWh'], 'the surcharge every driver pays is in the low end');
  assert.match(ev.bench.sources.at(-1).text, /so \$0\.28 to \$0\.40$/);
  assert.match(ev.bench.what, /electricity out of it\. What a home charger earns is not known/);
  assert.match(ev.bench.what, /low end includes Long Beach's 15% surcharge/);
  assert.match(ev.bench.what, /read 28 December 2026; they give no effective date/);
  assert.ok(ev.bench.sources.some((s) => /Library.*4 to 8 p\.m\./.test(s.text)), 'the other published peak hours are shown');
  assert.match(BENCHMARKS.boatStorage.what, /City of Long Beach lot, boat plus trailer up to 25 ft, 2026 rate, a public facility's charge\. What a home space earns is not known/);
  const yard = (id) => by(r, 'yard').uses.find((x) => x.id === id);
  assert.deepEqual([yard('boat').bench.low, yard('boat').monthly], [123, null]);
  assert.deepEqual([yard('rv').bench, yard('rv').monthly], [null, null], 'a boat price is not shown for an RV');
  const cards = Object.keys(R).flatMap((k) => { const x = run(k, k === 'noRecord' ? HOME : {}, drive); return x.additions.filter((a) => a.bench).map((a) => ({ a, x })); });
  assert.ok(cards.some(({ a }) => a.id === 'ev'));
  for (const { a, x } of cards) { assert.deepEqual([a.monthly, a.addedMonthly, a.payback], [null, null, null], a.id); assert.ok(!x.withAdditions.ids.includes(a.id), a.id); }
  const far = run('smallHouse', HOME, { ...drive, jurisdiction: { value: { city: 'Austin', state: 'TX', countyFips: '48453' }, tag: 'measured' } });
  assert.equal(add(far, 'ev').bench, null, 'no figure outside the county');
});

test('nightly stays: the Los Angeles rule stands beside the figure, and each figure stays in its place', () => {
  const night = (r, id) => by(r, id).uses.find((x) => x.id === 'nightly'), at = (city, countyFips, state = 'CA') => ({ jurisdiction: { value: { ...(city ? { city } : {}), state, countyFips }, tag: 'measured' } });
  for (const id of ['rooms', 'home']) assert.match(night(run('house'), id).rule, /home you live in, with a city registration: up to 120 nights a year, or more with an Extended Home-Sharing registration/, id);
  assert.doesNotMatch(night(run('house'), 'home').rule, /\$/, 'no yearly income is suggested');
  const away = night(run('house', { liveHere: false }), 'home');
  assert.deepEqual([away.bench, away.barred], [null, true]);
  assert.equal(night(run('triplex'), 'units').barred, true);
  assert.match(HOME_SHARING.adu, /on or after January 1, 2017/);
  for (const [r, id] of [[withPermit('house'), 'guest_house'], [run('house', { backBuilding: 'guest' }), 'garage']]) assert.deepEqual([night(r, id).bench, night(r, id).barred, night(r, id).rule], [null, true, HOME_SHARING.adu], id);
  const b = (...a) => night(run('house', HOME, at(...a)), 'rooms').bench;
  assert.deepEqual([b('Example City', '06037').low, b('Santa Monica', '06037').low, b('Example City', '06059').low], [199, 283, 199]);
  assert.deepEqual([b(null, '06037'), b('Los Angeles', '06085'), b('Austin', '48453', 'TX')], [null, null, null], 'no figure where none covers the place');
  for (const s of run('house', { ...HOME, pool: true }, at('Austin', '48453', 'TX')).spaces) for (const x of s.uses) assert.equal(x.bench ?? null, null, x.id);
});

test('a pool lookup that did not answer is said, unless something else settles it', () => {
  const un = { pool_present: { value: null, tag: 'unavailable', note: NOT_CHECKED } };
  assert.equal(run('house', {}, un).facts.poolUnchecked, true);
  assert.equal(run('house').facts.poolUnchecked, false);
  assert.equal(run('house', { pool: false }, un).facts.poolUnchecked, false);
  assert.equal(run('house', {}, { ...un, use_code: { value: '0101', tag: 'measured' } }).facts.poolUnchecked, false);
});

test('a storage shed has no building cost on file, so no payback, and keeps what it could earn', () => {
  const shed = (r) => r.additions.find((a) => a.id === 'shed');
  for (const k of ['house', 'smallHouse']) assert.deepEqual([shed(run(k)).cost, shed(run(k)).payback, shed(run(k)).addedMonthly], [null, null, 339], k);
});

test('the total never counts the whole home and its rooms, or a garage twice', () => {
  for (const k of Object.keys(R)) for (const liveHere of [true, false]) {
    const r = run(k, { liveHere });
    assert.ok(!(r.best.picks.home && r.best.picks.rooms), k);
    assert.equal(r.best.total, Object.values(r.best.picks).reduce((t, u) => t + u.monthly, 0));
    if (r.best.picks.garage?.needsDriveway) assert.ok(!r.best.picks.driveway, k);
    const groups = r.withAdditions.ids.map((id) => r.additions.find((a) => a.id === id).group);
    assert.equal(new Set(groups).size, groups.length, `${k}: one per group`);
  }
  assert.equal(run('house', { liveHere: false }).best.picks.home.monthly, 4000);
  assert.ok(!ids(run('house', { liveHere: false })).includes('rooms'));
});

test('a garage behind a rented driveway is not also rented for cars; one on an alley is', () => {
  const garage = (needsDriveway) => ({ id: 'garage', uses: [{ id: 'parking', monthly: 300, needsDriveway }] });
  const drive = { id: 'driveway', uses: [{ id: 'parking', monthly: 200 }] };
  assert.equal(pickBest([garage(true), drive]).total, 300);
  assert.equal(pickBest([drive, garage(true)]).total, 300);
  assert.equal(pickBest([garage(false), drive]).total, 500);
});

test('turning the garage into a home takes off what the garage earns today', () => {
  const r = run('house'), g = r.additions.find((a) => a.id === 'garage_home');
  assert.equal(g.monthly, g.gross - r.best.picks.garage.monthly);
  const j = r.additions.find((a) => a.id === 'jadu');
  assert.equal(j.monthly, 2290 - by(r, 'rooms').uses[0].each);
});

test('one-tap corrections', () => {
  assert.equal(run('house', { bedroomsUsed: 3 }).spaces.some((s) => s.id === 'rooms'), false);
  assert.equal(by(run('noRecord', { ...HOME, bedrooms: 4 }), 'rooms').uses[0].count, 3);
  assert.equal(run('noRecord').facts.bedroomsOnRecord, false);
  assert.equal(ids(run('house', { garage: false })).includes('garage'), false);
  assert.equal(ids(run('smallHouse', { garage: true })).includes('garage'), true);
  assert.equal(by(run('house', { backBuilding: 'guest' }), 'garage').uses[0].monthly, 2550);
  assert.equal(run('house', { backBuilding: 'guest' }).additions.some((a) => a.id === 'adu' || a.id === 'garage_home'), false);
  assert.equal(run('house', { use: { garage: 'parking' } }).best.picks.garage.id, 'parking');
  assert.equal(run('house', { use: { garage: 'none' } }).best.picks.garage, undefined);
  assert.equal(ids(run('house', { driveway: true })).includes('driveway'), true);
});

test('a second building of homes is not a garage; a pool use code shows the pool without a price', () => {
  assert.equal(by(run('fourplex'), 'garage'), undefined);
  assert.equal(by(run('triplex'), 'garage'), undefined);
  const p = by(run('house', {}, { use_code: { value: '0101', tag: 'measured' } }), 'pool');
  assert.equal(p.uses[0].monthly, null);
});

test('rents follow HUD rules', () => {
  const rents = { ok: true, source: 's', url: 'https://x', byBeds: [1000, 1200, 1500, 2000, 2400] };
  assert.equal(homeRent(rents, 5).monthly, 2760);
  assert.equal(homeRent(rents, 0).monthly, 1000);
  assert.equal(roomRent(rents, 2).monthly, 750);
  assert.equal(roomRent(rents, 1), null);
  assert.equal(homeRent(null, 2), null);
});

test('parking comes from the nearest public garages, storage only in Los Angeles County', () => {
  const p = parkingRate({ lat: 34.0112, lng: -118.4278 });
  assert.deepEqual([p.low, p.monthly, p.high], [125, 125, 150]);
  assert.equal(parkingRate({ lat: 41.88, lng: -87.63 }), null);
  assert.equal(storageRate(1000, true).monthly, storageRate(200, true).monthly);
  assert.equal(storageRate(200, false), null);
});

const kind = (value) => ({ property_type: { value, tag: 'estimated', source: 'LA County Assessor' } });
const permit = (more = {}) => ({ permit: 'p1', date: '2024-02-03', built: true, sqft: 700, fromGarage: false, garageStays: false, ...more });
const withPermit = (k, more, change = {}) => buildSpaces({ profile: { attributes: { ...R[k].attributes, ...change } }, geometry: R[k].geometry, rents: R[k].rents, city: { aduPermit: permit(more) } });
const NONE = { value: null, tag: 'unavailable' };

test('a property the record does not call a home gives no homes, rooms or additions, and says so', () => {
  for (const t of ['commercial', 'unknown']) {
    const r = run('house', {}, { ...kind(t), bedrooms: NONE });
    assert.deepEqual([r.spaces, r.additions, r.best.total], [[], [], 0], t);
    assert.match(r.notice, /Everyspace covers homes/);
  }
  assert.match(run('house', {}, kind('commercial')).notice, /commercial/);
  assert.ok(ids(run('house', { isHome: true }, kind('commercial'))).includes('rooms'), 'the owner can say it is a home');
  assert.deepEqual(run('noRecord', { isHome: false }).spaces, []);
  const land = run('house', {}, { ...kind('land'), bedrooms: NONE });
  assert.match(land.notice, /vacant land/);
  assert.equal(land.best.total, 0);
  assert.equal(run('house').notice, null);
});

test('an assumed or inferred space says so and never names the assessor', () => {
  const r = run('triplex', {}, { bedrooms: NONE }), u = by(r, 'units');
  assert.match(u.tag, /assumed/);
  assert.match(u.basis, /assumed/i);
  assert.equal(u.uses[0].each, R.triplex.rents.byBeds[1], 'one bedroom each until the owner says more');
  assert.equal(by(run('triplex', { bedrooms: 2 }, { bedrooms: NONE }), 'units').uses[0].each, R.triplex.rents.byBeds[2], 'the stepper is per home');
  assert.equal(by(run('triplex', { bedrooms: 2 }, { bedrooms: NONE }), 'units').tag, null);
  assert.match(by(run('noRecord', HOME), 'rooms').tag, /assumed/);
  assert.equal(by(run('house'), 'rooms').tag, null);
  assert.equal(by(run('house'), 'garage').tag, 'inferred');
  assert.equal(by(run('house', { garage: true }), 'garage').tag, null);
  assert.equal(by(run('noRecord', HOME), 'driveway').tag, 'inferred');
  assert.equal(run('house').best.unconfirmed, true);
  assert.equal(run('smallHouse').best.unconfirmed, false);
  const noUnits = by(run('triplex', {}, { units: NONE }), 'units');
  assert.match(noUnits.tag, /homes assumed/);
  assert.ok(run('house', {}, { bedrooms: NONE }).additions.filter((a) => a.id === 'jadu' || a.id === 'bedroom').every((a) => /assumed/.test(a.tag)));
});

test('a permit that names a garage confirms it', () => {
  const r = buildSpaces({ profile: { attributes: R.house.attributes }, geometry: R.house.geometry, rents: R.house.rents, city: { aduPermit: null, garagePermit: { date: '2022-01-02' } } });
  assert.equal(by(r, 'garage').tag, null);
  assert.match(by(r, 'garage').basis, /permit/);
});

test('a permitted ADU is a home to rent, not a garage to store in or convert', () => {
  for (const k of ['house', 'duplex']) {
    const r = withPermit(k), g = by(r, 'guest_house');
    assert.equal(g.uses[0].monthly, R[k].rents.byBeds[1], k);
    assert.equal(by(r, 'garage'), undefined, k);
    assert.equal(r.additions.some((a) => a.id === 'garage_home' || a.id === 'adu'), false, k);
    assert.equal(r.best.picks.guest_house.monthly, R[k].rents.byBeds[1]);
  }
  assert.equal(by(withPermit('house', { sqft: 380 }), 'guest_house').uses[0].monthly, R.house.rents.byBeds[0]);
  assert.equal(by(withPermit('smallHouse', { sqft: null }), 'guest_house').where.length, 0, 'no outline for it yet');
  assert.equal(by(withPermit('triplex'), 'guest_house'), undefined, 'already among the homes on record');
});

test('building costs only where their source covers the place', () => {
  const at = (city, state, countyFips) => ({ jurisdiction: { value: { city, state, countyFips }, tag: 'measured' } });
  const add = (r, id) => r.additions.find((a) => a.id === id);
  const austin = run('house', HOME, at('Austin', 'TX', '48453'));
  for (const a of austin.additions) if (a.id !== 'ev') assert.deepEqual([a.cost, a.payback], [null, null], a.id);
  assert.equal(austin.withAdditions.added, 0);
  assert.ok(add(austin, 'adu').monthly > 0);
  for (const r of [run('house'), run('house', HOME, at('Example City', 'CA', '06037')), run('house', HOME, at('Ventura', 'CA', '06111'))]) {
    assert.deepEqual([add(r, 'adu').cost.low, add(r, 'adu').cost.high, add(r, 'jadu').cost.low], [269000, 403500, 84500]);
    assert.equal(add(r, 'bedroom').cost, null);
  }
  const oc = run('house', HOME, at('Irvine', 'CA', '06059')), adu = add(oc, 'adu');
  assert.deepEqual([adu.cost.low, adu.cost.high, adu.cost.year], [200000, 200000, 2021], 'one rate, one figure, in the dollars of its year');
  assert.equal(adu.payback, null, 'a 2021 cost against a current rent gives no payback');
  assert.match(adu.cost.short, /at 2021 survey cost; costs have risen since/);
  assert.ok(adu.cost.sources.every((s) => !/Build Advisor/.test(s.publisher)));
  assert.deepEqual([add(oc, 'jadu').cost, add(oc, 'bedroom').cost], [null, null]);
});

test('a parking space to add: off the alley or beside the house, priced from the nearest public garages, never in a total', () => {
  const pad = (r) => r.additions.find((a) => a.id === 'parking');
  const r = run('smallHouse'), p = pad(r), near = parkingRate(R.smallHouse.attributes.location.value);
  assert.equal(p.label, '2 parking spaces');
  assert.deepEqual([p.low, p.high], [near.low * 2, near.high * 2]);
  assert.deepEqual(p.sources, near.sources);
  assert.ok(p.detail.includes(`off the alley, if none park there today. The nearest public garage${near.used > 1 ? 's charge' : ' charges'} `) && p.detail.includes(` a month per car (${near.from}; nearest ${near.nearestKm.toFixed(1)} km away). What a home space earns is not known`), p.detail);
  assert.deepEqual([p.cost, p.payback, p.allowed, p.tag], [null, null, 'check', 'inferred']);
  for (const k of Object.keys(R)) assert.ok(!run(k).withAdditions.ids.includes('parking'), k);
  // no alley: beside the house, one car, and only while nothing says that strip is in use
  const side = pad(run('noRecord', { ...HOME, driveway: false }));
  assert.match(side.detail, /Room for 1 car beside the house.*curb cut/);
  assert.equal(side.monthly, parkingRate(R.noRecord.attributes.location.value)?.monthly ?? null);
  assert.equal(pad(run('noRecord', { ...HOME, driveway: true })), undefined);
  assert.equal(pad(run('noRecord', { ...HOME, driveway: false, garage: true })), undefined);
  assert.equal(pad(run('triplex')), undefined, 'the strip may lead to the homes behind');
  // away from every listed garage: the space is still named, with no price
  const far = pad(run('smallHouse', HOME, { location: { value: { lat: 30.27, lng: -97.74 }, tag: 'measured' } }));
  assert.deepEqual([far.monthly, far.sources], [null, []]);
  assert.doesNotMatch(far.detail, /\$/);
});

test('a new parking space is priced only from rates in effect for the general public', () => {
  const at = (lat, lng) => ({ location: { value: { lat, lng }, tag: 'measured' } }), pad = (c) => run('smallHouse', HOME, c).additions.find((a) => a.id === 'parking');
  for (const [name, pt] of [['Culver City', [34.0243, -118.3958]], ['Pasadena', [34.1450, -118.1510]]]) {
    const p = pad(at(...pt));
    assert.ok(p.low > 0 && p.sources.length > 0, name);
    assert.ok(p.sources.every((s) => !/Culver City|Pasadena|proposed|businesses/.test(s.text)), name);
  }
  const none = pad(at(34.1450, -118.0300)); // in reach of the proposed Pasadena rates only
  assert.equal(parkingRate({ lat: 34.1450, lng: -118.0300 }), null);
  assert.deepEqual([none.monthly, none.low, none.high, none.sources], [null, null, null, []]);
  assert.doesNotMatch(none.detail, /\$/);
});

test("today's garage and driveway parking use the same rule: only rates in effect for the general public", () => {
  const at = (lat, lng) => ({ location: { value: { lat, lng }, tag: 'measured' } });
  const uses = (pt) => [by(run('house', { use: { garage: 'parking' } }, at(...pt)), 'garage').uses.find((u) => u.id === 'parking'), by(run('noRecord', HOME, at(...pt)), 'driveway').uses[0]];
  // in reach of the proposed Pasadena rates only: no price
  for (const u of uses([34.1450, -118.0300])) assert.deepEqual([u.monthly, u.low, u.high, u.sources], [null, null, null, []]);
  assert.equal(parkingRate({ lat: 34.1450, lng: -118.0300 }), null);
  // a mix: proposed Pasadena garages are nearest, and only the city lots farther off are used
  const mix = parkingRate({ lat: 34.1450, lng: -118.1510 });
  assert.deepEqual([mix.low, mix.monthly, mix.high, mix.used], [65, 65, 65, 2]);
  for (const u of uses([34.1450, -118.1510])) assert.ok(u.sources.length === 2 && u.sources.every((s) => /City Lot 6(35|39)/.test(s.text)), u.id);
});

test('a rate with an unconfirmed effective date is shown as such, and used only when no other is in reach', () => {
  const alone = parkingRate({ lat: 33.773, lng: -118.1400 }); // east Long Beach: nothing else within 12 km
  assert.deepEqual([alone.monthly, alone.used], [80, 1]);
  assert.equal(alone.unconfirmed, true);
  assert.match(alone.from, /^City of Long Beach, memo of 28 August 2026, effective date not confirmed$/);
  assert.match(alone.sources[0].text, /City Place.*effective date not confirmed/);
  const both = parkingRate({ lat: 33.765, lng: -118.25 }); // between Long Beach and San Pedro
  assert.equal(both.unconfirmed, false);
  assert.deepEqual([both.low, both.monthly, both.high, both.used], [80, 80, 80, 2]);
  assert.ok(both.sources.slice(0, both.used).every((s) => /San Pedro/.test(s.text)));
  assert.match(both.sources[both.used].text, /City Place.*effective date not confirmed\); not used in the figure/);
  assert.ok(Math.abs(both.nearestKm - 3.5) < 1, `nearest used ${both.nearestKm}`);
});

// A made-up 15 x 45 m lot, street edge at y = 0, alley behind it. x across, y back, in metres.
const M = localProjection({ lng: -118, lat: 34 });
const rect = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map((q) => M.toLngLat(q))] });
const line = (a, b) => ({ type: 'LineString', coordinates: [M.toLngLat(a), M.toLngLat(b)] });
const lotWith = (buildings, answers = {}, { city = null, geometry = {}, ...more } = {}) => buildSpaces({
  profile: { attributes: { ...R.house.attributes, living_area_sqft: { value: 1200, tag: 'measured' }, ...more } }, rents: R.house.rents, city, answers,
  geometry: { parcel: rect(0, 0, 15, 45), buildings: buildings.map((polygon) => ({ polygon })), frontEdge: line([0, 0], [15, 0]), streets: [{ name: 'alley', geometry: line([-20, 48], [40, 48]) }], ...geometry } });
const pad = (r) => r.additions.find((a) => a.id === 'parking');
const SMALL = rect(1, 7, 14, 16); // a house its recorded living area fills: no garage is inferred under its roof

test('on an alley lot a new parking space is offered when nothing is behind the house and nothing else is counted', () => {
  const r = lotWith([SMALL]);
  assert.deepEqual(ids(r), ['rooms', 'home', 'yard']);
  assert.match(pad(r).detail, /Room for 2 cars off the alley/);
});

test('no new parking space with a garage of any kind: attached, detached, on a permit or said by the owner', () => {
  const attached = lotWith([rect(1, 7, 14, 37)]); // its only way out may be the alley, whatever the street side shows
  assert.equal(by(attached, 'garage').label, 'Garage');
  assert.equal(by(attached, 'garage').tag, 'inferred');
  assert.equal(pad(attached), undefined);
  for (const garage of [rect(1, 33, 14, 39), rect(1, 33, 7, 39), rect(1, 21, 7, 27)]) {
    const r = lotWith([SMALL, garage]);
    assert.match(by(r, 'garage').label, /^(Detached garage|Back building)/);
    assert.equal(pad(r), undefined);
  }
  assert.equal(pad(lotWith([SMALL], { garage: true })), undefined);
  const named = { city: { aduPermit: null, garagePermit: { date: '2022-01-02' } } };
  assert.equal(pad(lotWith([SMALL], {}, named)), undefined, 'a permit names a garage no outline shows');
  assert.ok(pad(lotWith([SMALL], { garage: false }, named)), 'the owner says there is none');
});

test('no new parking space with any building behind the house, whatever it is counted as', () => {
  const two = lotWith([rect(1, 7, 14, 20), rect(1, 33, 7, 39), rect(8, 33, 14, 38)]); // a garage and a second building counted as storage
  assert.ok(by(two, 'garage') && by(two, 'shed'));
  assert.equal(pad(two), undefined);
  assert.equal(pad(lotWith([SMALL, rect(1, 33, 14, 39)], { garage: false })), undefined, 'the owner says it is no garage; it still stands there');
  const tiny = lotWith([SMALL, rect(6, 30, 7, 31)]);
  assert.deepEqual(ids(tiny), ['rooms', 'home', 'yard'], 'too small to be counted');
  assert.equal(pad(tiny), undefined);
  const parts = { type: 'MultiPolygon', coordinates: [SMALL.coordinates, rect(6, 30, 7, 31).coordinates] };
  assert.equal(pad(lotWith([parts])), undefined, 'a small part of the house outline standing behind it');
});

test('no new parking space with a driveway on file or any other counted space', () => {
  assert.equal(pad(lotWith([SMALL], { driveway: true })), undefined);
  assert.equal(pad(lotWith([SMALL], {}, { driveway_area_sqft: { value: 400, tag: 'estimated' } })), undefined);
  const mapped = { geometry: { driveway: { polygon: rect(0, 0, 3, 20) } } };
  assert.equal(pad(lotWith([SMALL], {}, mapped)), undefined);
  assert.ok(pad(lotWith([SMALL], { driveway: false }, mapped)), 'the owner says there is none');
  const adu = { city: { aduPermit: permit() } };
  assert.equal(pad(lotWith([SMALL], {}, adu)), undefined, 'a permitted guest house no outline shows');
  assert.equal(pad(lotWith([SMALL], { basement: true })), undefined);
  assert.equal(pad(lotWith([SMALL], {}, { units: { value: 2, tag: 'measured' } })), undefined);
  // the same off an alley: the strip beside the house may be the way to the guest house
  const street = { geometry: { streets: [] } }, narrow = rect(4, 7, 14, 18);
  assert.match(pad(lotWith([narrow], {}, street)).detail, /beside the house/);
  assert.equal(pad(lotWith([narrow], {}, { ...street, ...adu })), undefined);
});

const at = (lat, lng) => ({ location: { value: { lat, lng }, tag: 'measured' } });
test('a space with no price is named next to the total', () => {
  // in reach of the proposed Pasadena rates only: the rooms are priced, the driveway is not
  assert.ok(run('noRecord', HOME, at(34.1450, -118.0300)).best.total > 0);
  assert.equal(notIncluded(run('noRecord', HOME, at(34.1450, -118.0300)).best.unpriced), 'Not included: driveway parking — price not available yet');
  assert.equal(notIncluded(run('noRecord', HOME, at(34.03, -118.476)).best.unpriced), '');
  assert.equal(notIncluded(run('house').best.unpriced), 'Not included: backyard — price not available yet', 'a comparison is not a price');
  for (const k of ['smallHouse', 'triplex', 'duplex']) assert.ok(run(k).best.unpriced.includes('backyard'), k);
  assert.deepEqual(run('house', { pool: true }).best.unpriced, ['backyard', 'pool']);
  const away = run('house', { ...HOME, basement: true }, { ...at(30.27, -97.74), jurisdiction: { value: { city: 'Austin', state: 'TX', countyFips: '48453' }, tag: 'measured' } });
  assert.equal(notIncluded(away.best.unpriced), 'Not included: back building (garage or workshop), backyard, basement — price not available yet');
  const noRent = buildSpaces({ profile: { attributes: R.house.attributes }, geometry: R.house.geometry, rents: { ok: false }, city: null });
  assert.equal(notIncluded(noRent.best.unpriced), 'Not included: 2 spare bedrooms, backyard — price not available yet');
});

test('a use priced from a rate whose effective date is not confirmed carries the flag, and a range names every publisher and date behind it', () => {
  const drive = (pt) => by(run('noRecord', HOME, at(...pt)), 'driveway').uses[0];
  assert.deepEqual([drive([33.773, -118.14]).monthly > 0, drive([33.773, -118.14]).unconfirmed], [true, true]);
  assert.equal(drive([33.765, -118.25]).unconfirmed, false);
  assert.equal(pad(run('smallHouse', HOME, at(33.773, -118.14))).unconfirmed, true);
  const LADOT = 'City of Los Angeles, Department of Transportation, adopted 12 June 2025', SM = 'City of Santa Monica, in effect from 12 January 2026';
  const p = parkingRate({ lat: 34.03, lng: -118.476 }); // two Santa Monica structures and a Los Angeles lot
  assert.ok(p.high > p.low);
  assert.deepEqual(p.from.split('; ').sort(), [LADOT, SM]);
  const card = pad(run('smallHouse', HOME, at(34.03, -118.476)));
  assert.ok(card.detail.includes(LADOT) && card.detail.includes(SM), card.detail);
  const total = run('noRecord', HOME, at(34.03, -118.476)).best;
  assert.ok(total.high > total.low && total.rangeFrom === p.from);
  for (const s of p.sources) assert.doesNotMatch(s.text, /(effect|effective|from) [^;]*12 June 2025/);
});

test('a pool whose place on the lot is not known is said on the cards that propose ground', () => {
  const said = /A pool is on this lot; its position isn't checked/, seen = { pool_present: { value: true, tag: 'estimated' } };
  for (const id of ['parking', 'adu']) {
    const card = (r) => r.additions.find((a) => a.id === id);
    assert.match(card(run('smallHouse', { pool: true })).detail, said, id);
    assert.match(card(run('smallHouse', {}, seen)).detail, said, id);
    assert.doesNotMatch(card(run('smallHouse')).detail, said, id);
    assert.doesNotMatch(card(run('smallHouse', { pool: false }, seen)).detail, said, id);
  }
});

test('an addition left out because another one won names the one it is not counted with', () => {
  const a = (id, group, addedMonthly, cost = { low: 1, high: 2 }) => ({ id, group, addedMonthly, cost });
  const w = bestAdditions([a('jadu', 'inside', 900), a('bedroom', 'backyard', 700), a('shed', 'backyard', 300), a('parking', 'backyard', 310, null), a('garage_home', 'garage', 500)], 0);
  assert.deepEqual(w.ids.sort(), ['bedroom', 'garage_home']);
  assert.deepEqual(w.against, { jadu: 'bedroom', shed: 'bedroom', parking: 'bedroom' });
  assert.deepEqual(bestAdditions([a('jadu', 'inside', 900), a('adu', 'backyard', 2000)], 0).against, {});
});

test('a parking space to add lies on the lot, clear of every building', () => {
  let seen = 0;
  for (const k of Object.keys(R)) {
    const g = R[k].geometry, n = lotLayout(g)?.newParking;
    for (const poly of [n?.side?.polygon, n?.rear?.polygon].filter(Boolean)) {
      seen++;
      const q = poly.coordinates[0], c = centroid(poly);
      for (const s of q) { // a hair inside each corner: the grid is half a metre
        const pt = { lng: c.lng + (s[0] - c.lng) * 0.8, lat: c.lat + (s[1] - c.lat) * 0.8 };
        assert.ok(pointInPolygon(pt, g.parcel), k);
        for (const b of g.buildings) assert.equal(pointInPolygon(pt, b.polygon), false, k);
      }
    }
  }
  assert.ok(seen >= 3);
});

test('every new home says to check with the city', () => {
  for (const k of Object.keys(R)) for (const a of run(k).additions) if (['adu', 'jadu', 'garage_home'].includes(a.id)) assert.equal(a.allowed, 'check');
});

test('the backyard home fits on the lot, clear of the buildings, and no bigger than 800 sq ft', () => {
  for (const k of Object.keys(R)) {
    const g = R[k].geometry, l = lotLayout(g);
    if (!l?.aduSite) continue;
    assert.ok(l.aduSite.sqft <= 801, k);
    for (const p of l.aduSite.polygon.coordinates[0]) assert.ok(pointInPolygon({ lng: p[0], lat: p[1] }, g.parcel), k);
    for (const b of g.buildings) assert.equal(pointInPolygon(centroid(l.aduSite.polygon), b.polygon), false, k);
  }
  assert.equal(lotLayout({ parcel: null, buildings: [], frontEdge: null }), null);
});

test('nothing on file: no invented numbers', () => {
  const r = buildSpaces({ profile: { attributes: {} }, geometry: null, rents: { ok: false }, city: null });
  assert.equal(r.best.total, 0);
  assert.deepEqual([r.spaces, r.additions], [[], []]);
  assert.match(r.notice, /does not say this is a home/);
  const home = buildSpaces({ profile: { attributes: {} }, geometry: null, rents: { ok: false }, city: null, answers: HOME });
  assert.ok(home.spaces.length && home.spaces.every((s) => s.uses.every((u) => u.monthly === null)));
  assert.deepEqual(bestAdditions([], 100), { ids: [], against: {}, added: 0, total: 100, costLow: 0, costHigh: 0, costShort: '' });
});

const reply = (json, status = 200) => ({ ok: status < 400, status, json: async () => json, text: async () => JSON.stringify(json) });
test('HUD rent by ZIP: kept table for Los Angeles, HUD layer elsewhere, nothing on failure', async () => {
  let asked = 0;
  const la = await zipRents('90012', { fetch: async () => { asked++; return reply({}); } });
  assert.deepEqual([la.byBeds[1], asked], [2550, 0]);
  const oc = await zipRents('92701', { now: '2026-12-26T00:00:00Z', fetch: async (u) => { assert.match(u, /ID%3D%2792701%27/); return reply({ features: [{ attributes: { ID: '92701', SAFMR_0BR: 2350, SAFMR_1BR: 2410, SAFMR_2BR: 2840, SAFMR_3BR: 3860, SAFMR_4BR: 4600 } }] }); } });
  assert.deepEqual(oc.byBeds, [2350, 2410, 2840, 3860, 4600]);
  assert.equal((await zipRents('00000', { fetch: async () => reply({ features: [] }) })).ok, false);
  assert.equal((await zipRents("9' OR", { fetch: async () => { throw new Error('not asked'); } })).ok, false);
});

test('city permits: the ADU, whether it is finished, and a garage; no other city service is asked', async () => {
  const asked = [], ask = (rows, status) => laCityFacts({ apn: '0000-000-001' }, { fetch: async (u) => { asked.push(new URL(u).hostname); return reply(rows, status); } });
  const f = await ask([{ permit_nbr: 'p1', adu_changed: '1', issue_date: '2024-02-03T00:00:00.000', status_desc: 'CofO Issued', square_footage: '465', work_desc: 'CONVERT DETACHED GARAGE TO ADU' }]);
  assert.deepEqual([f.aduPermit.date, f.aduPermit.built, f.aduPermit.sqft, f.aduPermit.fromGarage, f.garagePermit], ['2024-02-03', true, 465, true, null]);
  assert.equal((await ask([{ permit_nbr: 'p1', adu_changed: '1', status_desc: 'Permit Expired' }])).aduPermit, null);
  assert.equal((await ask([{ permit_nbr: 'p1', adu_changed: '1', status_desc: 'Issued' }])).aduPermit.built, false);
  assert.ok((await ask([{ permit_nbr: 'p2', status_desc: 'Permit Finaled', work_desc: 'RE-ROOF HOUSE AND DETACHED GARAGE' }])).garagePermit);
  assert.equal((await ask([{ permit_nbr: 'p3', status_desc: 'Permit Finaled', work_desc: 'DEMOLISH DETACHED GARAGE' }])).garagePermit, null);
  assert.deepEqual(await ask({}, 403), { aduPermit: null, garagePermit: null, permitsFailed: true });
  assert.equal((await ask([])).permitsFailed, undefined, 'no permits is not a failure');
  assert.deepEqual([...new Set(asked)], ['data.lacity.org']);
});

const place = (city, state, countyFips) => ({ jurisdiction: { value: { city, state, countyFips }, tag: 'measured' } });
test('no kind of property and no bedrooms on record: nothing is priced until the owner says it is a home', () => {
  const rents = R.house.rents, blank = { property_type: NONE, bedrooms: NONE, units: NONE, living_area_sqft: NONE, use_code: NONE };
  const cases = {
    'a church, school or government lot in Los Angeles': { attributes: { ...R.house.attributes, ...blank }, geometry: R.house.geometry },
    Texas: { attributes: { ...R.house.attributes, ...blank, ...place('Austin', 'TX', '48453') }, geometry: R.house.geometry },
    'a condo outside Los Angeles': { attributes: { ...blank, ...place('Example City', 'CA', '06065') }, geometry: { ...R.house.geometry, shared: true } },
    'located without a parcel': { attributes: { location: R.house.attributes.location, ...place('Example City', 'CA', '06059') }, geometry: null },
  };
  for (const [name, c] of Object.entries(cases)) {
    const go = (answers = {}, change = {}) => buildSpaces({ profile: { attributes: { ...c.attributes, ...change } }, geometry: c.geometry, rents, answers });
    const r = go();
    assert.match(r.notice, /does not say this is a home/, name);
    assert.deepEqual([r.spaces, r.additions, r.best.total, r.withAdditions.total], [[], [], 0, 0], name);
    const yes = go(HOME);
    assert.equal(yes.notice, null, name);
    assert.match(by(yes, 'rooms').tag, /bedrooms assumed/, name);
    assert.equal(by(go({ ...HOME, bedrooms: 2 }), 'rooms').tag, null, name);
    for (const n of [3, 24]) assert.ok(go({}, { bedrooms: { value: n, tag: 'measured', source: 'x' } }).notice, `${name}: ${n} bedrooms on record do not make it a home`);
  }
});

test('five homes or more: the rent of one home, never a building total', () => {
  const r = run('apartments');
  assert.deepEqual([r.perHome, r.best.total, r.additions, r.spaces.length], [R.apartments.rents.byBeds[1], 0, [], 1]);
  assert.equal(run('apartments', { bedrooms: 2 }).perHome, R.apartments.rents.byBeds[2]);
  assert.equal(run('fourplex').perHome, null);
});

test('permits that could not be read: the back building says so', () => {
  const r = buildSpaces({ profile: { attributes: R.house.attributes }, geometry: R.house.geometry, rents: R.house.rents, city: { aduPermit: null, garagePermit: null, permitsFailed: true } });
  assert.match(by(r, 'garage').tag, /could not check permits/);
  assert.equal(r.facts.permitsFailed, true);
  assert.equal(run('house').facts.permitsFailed, false);
});

// Every use-code group in the Assessor's published parcel layer (code prefix, UseType, UseDescription), read 2026-12-27.
const USE_TABLE = { Residential: '01 02 03 04 05 07 08 09', Commercial: '10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29', Industrial: '30 31 32 33 34 35 36 37 38 39', 'Irrigated Farm': '40 41 42 44 45 46 47 48 49 50 51 52 53 54 55 58 59', Recreational: '60 61 62 63 64 65 66 67 68 69', Institutional: '70 71 72 73 74 75 76 77 78', Miscellaneous: '80 81 83 84 85 86 87', Government: '88' };
const DESCRIBED = { '01': 'Single', '02': 'Two Units', '03': 'Three Units (Any Combination)', '04': 'Four Units (Any Combination)', '05': 'Five or more apartments', '07': 'Mobile Homes', '08': 'Rooming Houses', '09': 'Mobile Home Parks', 71: 'Churches', 72: 'Schools (Private)', 74: 'Hospitals', 75: 'Homes For Aged & Others' };
const assessor = (code, type, more = {}) => fieldsFromParcel({ AIN: '1', UseCode: code, UseType: type, UseDescription: DESCRIBED[code.slice(0, 2)] ?? type, Units1: 1, Bedrooms1: 3, SQFTmain1: 1500, ...more }, null, { at: '2026-12-27T00:00:00Z', idConf: 1, method: 'test' });
const fromAssessor = (code, type, answers = {}, more = {}) => {
  const f = assessor(code, type, more);
  return buildSpaces({ profile: { attributes: { ...R.house.attributes, property_type: f.property_type, use_code: f.use_code, bedrooms: f.beds, units: f.units, living_area_sqft: f.house_sqft } }, geometry: R.house.geometry, rents: R.house.rents, answers });
};
test('only the listed residential use codes are a home, whatever else the record says', () => {
  const groups = Object.entries(USE_TABLE).flatMap(([type, codes]) => codes.split(' ').map((p) => [p, type]));
  const known = new Set(groups.map(([p]) => p));
  for (let i = 0; i < 100; i++) { const p = String(i).padStart(2, '0'); if (!known.has(p)) groups.push([p, ''], [p, 'Residential']); }
  for (const p of ['LA', 'SF', 'R-', 'D1']) groups.push([p, 'Residential']);
  for (const [p, type] of groups) for (const end of ['00', '01', '0C', '0D', '0X', '10', '0V']) {
    const r = fromAssessor(p + end, type), want = Object.hasOwn(HOME_USE_CODES['06037'], p) && end !== '0V', name = `${p}${end} ${type}`;
    assert.equal(r.notice === null, want, name);
    if (want) continue;
    assert.deepEqual([r.spaces, r.additions, r.best.total, r.withAdditions.total, r.perHome], [[], [], 0, 0, null], name);
    assert.ok(fromAssessor(p + end, type, HOME).spaces.length, `${name}: the owner can say it is`);
  }
  assert.ok(fromAssessor('', 'Residential').notice, 'no use code');
  assert.deepEqual(Object.keys(HOME_USE_CODES), ['06037']);
});

test('the kind on the record is not enough, and neither is saying how much of the property is yours', () => {
  const at = R.house.attributes;
  assert.equal(isHomeOnRecord(at), true);
  assert.equal(isHomeOnRecord({ ...at, use_code: NONE }), false);
  assert.equal(isHomeOnRecord({ ...at, use_code: { value: '7100', tag: 'measured' } }), false);
  assert.equal(isHomeOnRecord({ ...at, ...place('Example City', 'CA', '06073') }), false, 'another county\'s codes are not read as Los Angeles codes');
  const own = (v) => ({ property_type: ownerConfirmed(v, { at: '2026-12-27T00:00:00Z' }) });
  // "the whole property" or "one unit", by link or by button, is written as an owner-confirmed kind of property: it answers how much, not what
  const church = { use_code: { value: '7100', tag: 'measured', source: 'LA County Assessor' }, units: { value: 2, tag: 'measured', source: 'LA County Assessor' } };
  for (const scope of ['whole', 'unit']) {
    const kind = own(ownChoiceForScope(scope, { attributes: { ...at, ...church, property_type: NONE } }));
    for (const code of ['7100', '0900', '8800', null]) {
      const r = run('duplex', {}, { ...church, ...kind, ...(code ? { use_code: { value: code, tag: 'measured' } } : { use_code: NONE }) });
      assert.deepEqual([r.best.total, r.spaces, r.additions, Boolean(r.notice)], [0, [], [], true], `${scope} ${code}`);
    }
    assert.ok(run('duplex', HOME, { ...church, ...kind }).best.total > 0, 'the explicit answer does');
  }
  assert.equal(isHomeOnRecord({ ...at, ...own('multi_family') }), true, 'a listed code stays a home');
  assert.equal(isHomeOnRecord({ ...at, ...own('land') }), false);
  assert.equal(isHomeOnRecord(at, false), false);
});

test('"Five or more apartments" with no unit count is a big building, not two homes', () => {
  const r = fromAssessor('0500', 'Residential', {}, { Units1: 0 });
  assert.deepEqual([r.best.total, r.spaces.map((s) => s.id), r.facts.unitsAtLeast], [0, ['one_home'], true]);
  assert.match(r.spaces[0].detail, /5 or more homes/);
});

test('an ADU permit that is only issued earns nothing today and leaves the garage a garage', () => {
  const now = run('house'), r = withPermit('house', { built: false });
  assert.equal(now.best.total, 3231);
  assert.deepEqual([r.best.total, r.withAdditions.total, ids(r)], [now.best.total, now.withAdditions.total, ids(now)]);
  assert.deepEqual([by(r, 'garage').label, by(r, 'garage').tag], [by(now, 'garage').label, by(now, 'garage').tag]);
  assert.deepEqual([r.facts.aduPending, now.facts.aduPending, withPermit('house').facts.aduPending], ['2024-02-03', null, null]);
});

test('answers belong to one property: never to an empty key, never to the next address', () => {
  const a = propertyKey(null, { address: '1 Example St, Los Angeles' });
  assert.equal(a.kept, false);
  assert.equal(propertyKey(a, { address: ' 1  EXAMPLE st., los angeles ' }).kept, true, 'the same address');
  assert.equal(propertyKey(a, { address: '1 Example St, Los Angeles', parcel: '0000-000-001' }).kept, true, 'its parcel arrives');
  const p = propertyKey(a, { address: '1 Example St, Los Angeles', parcel: '0000-000-001' });
  assert.equal(propertyKey(p, { address: '1 Example St, Los Angeles', parcel: '0000000002' }).kept, false, 'another parcel');
  const again = propertyKey(p, { address: '1 Example St, Los Angeles' });
  assert.deepEqual([again.kept, again.parcel], [true, '0000000001'], 'looked up again, its parcel not back yet');
  assert.equal(propertyKey(again, { address: '1 Example St, Los Angeles', parcel: '0000000001' }).kept, true);
  assert.equal(propertyKey(again, { address: '1 Example St, Los Angeles', parcel: '0000000002' }).kept, false, 'and then another parcel');
  assert.deepEqual(propertyKey(p, { address: '2 Example St, Los Angeles' }), { address: '2 example st los angeles', parcel: '', kept: false }, 'another address takes no parcel along');
  assert.equal(propertyKey(p, { address: '2 Example St, Los Angeles', parcel: '0000000001' }).kept, false, 'another address');
  for (const none of [{}, { address: '' }, { address: '  , ', parcel: '' }]) assert.equal(propertyKey(null, none), null);
  assert.equal(propertyKey(null, { address: '1 Example St' }).kept, false);
});

const BEFORE = {
  backyard: [3231, 3231, 3231, 6738, 'Not included: backyard — price not available yet'],
  pool: [3770, 3670, 3890, 3770, 'Not included: pool — price not available yet'],
  both: [3231, 3231, 3231, 6738, 'Not included: backyard, pool — price not available yet'],
};
test('backyard and pool: public prices in one sentence with their units, and totals are what they were before', () => {
  const lines = (r) => Object.fromEntries(r.spaces.filter((s) => s.id === 'yard' || s.id === 'pool').map((s) => [s.id, s.uses.find((u) => u.id === 'events' || u.id === 'hourly').bench?.what ?? null]));
  assert.deepEqual(lines(run('house', { pool: true })), {
    yard: 'For comparison: to reserve an outdoor area, public parks in Los Angeles County charge $80 to $142 per reservation or day (2 public agencies, 2025-26) — a public-facility price, not what a backyard earns',
    pool: 'For comparison: public pools in Los Angeles County rent for $100 to $210 an hour (2 public agencies, 2025-26), staff or lifeguard costs extra — a public-facility price, not what a pool earns',
  });
  // total, low, high, with additions, left out: recorded from d5892db
  for (const [k, answers, ...was] of [
    ['house', {}, ...BEFORE.backyard], ['duplexGarage', { pool: true }, ...BEFORE.pool], ['house', { pool: true }, ...BEFORE.both],
  ]) {
    const r = run(k, answers);
    assert.deepEqual([r.best.total, r.best.low, r.best.high, r.withAdditions.total, notIncluded(r.best.unpriced)], was, k);
  }
});

test('Orange County never shows Los Angeles figures, and the reverse', () => {
  const orange = run('house', { ...HOME, pool: true }, { jurisdiction: { value: { city: 'Irvine', state: 'CA', countyFips: '06059' }, tag: 'measured' } });
  const bench = (r, id, u) => by(r, id).uses.find((x) => x.id === u).bench;
  assert.equal(bench(orange, 'yard', 'events').what, 'For comparison: to reserve an outdoor area, public parks in Orange County charge $44 to $71 an hour (1 public agency, 2026) — a public-facility price, not what a backyard earns');
  assert.equal(bench(orange, 'pool', 'hourly'), null);
  assert.doesNotMatch(JSON.stringify(orange.spaces), /lacounty|templecity|sangabriel/);
  assert.doesNotMatch(JSON.stringify(run('house', { pool: true }).spaces), /irvine|Orange County/i);
});

test('a public fee with no page, no quoted line or no year cannot be shown; units are not mixed', () => {
  const row = FACILITY_FEES[0];
  for (const bad of [{ url: '' }, { url: 'http://parks.lacounty.gov/fees/' }, { quote: ' ' }, { dated: 'undated page' }, { low: 0 }, { high: 79 }]) assert.equal(facilityComparison('yard', 'LA', [{ ...row, ...bad }]), null, JSON.stringify(bad));
  const mixed = facilityComparison('yard', 'LA', [row, { ...row, low: 500, high: 500, per: 'an hour' }, { ...row, low: 1, dated: 'undated page' }]);
  assert.match(mixed.what, /\$80 per reservation or day \(1 public agency, 2025\) and \$500 an hour \(1 public agency, 2025\)/);
  // an ISO date is one year, not a 2025-to-2008 span
  for (const dated of ['2025-08-01', 'effective 2025-08-01', '2025-08']) assert.match(facilityComparison('yard', 'LA', [{ ...row, dated }]).what, /\(1 public agency, 2025\)/, dated);
});

// ---- a possible second dwelling in the county's figures (an estimate), and ADU permits issued before 2020 (every number and permit below is invented)
const REC = { tag: 'estimated', source: 'LA County Assessor' }, ROLL = { use_code: { value: '0100', tag: 'measured', source: 'LA County Assessor', method: 'assessor roll 2026' } };
/** A house whose record sums a 3-bedroom main home and a second dwelling. */
const withSecond = (k = 'house', { sqft = 600, beds = 1, units = 2 } = {}) => ({ ...ROLL, units: { value: units, tag: 'measured', source: 'LA County Assessor' },
  bedrooms: { value: 3 + (beds ?? 0), tag: 'measured', source: 'LA County Assessor' }, living_area_sqft: { value: R[k].attributes.living_area_sqft.value + sqft, tag: 'measured', source: 'LA County Assessor' },
  adu_present: { ...REC, value: true, method: 'second living-area record on the county record (record 2)' }, adu_area_sqft: { ...REC, value: sqft, method: 'living area of the second improvement record (SQFTmain2)' },
  ...(beds === null ? {} : { adu_bedrooms: { ...REC, value: beds, method: 'bedrooms of the second improvement record (Bedrooms2)' } }) });
const YES = { adu_present: ownerConfirmed(true, { at: '2026-12-28T00:00:00.000Z' }) };
/** The same, and the owner says there is one. */
const confirmed = (...a) => ({ ...withSecond(...a), ...YES });
const lot = (change, { answers = {}, city = null, geometry = R.house.geometry, k = 'house' } = {}) => buildSpaces({ profile: { attributes: { ...R[k].attributes, ...change } }, geometry, rents: R[k].rents, city, answers });
const sum = (r) => Object.values(r.best.picks).reduce((t, u) => t + u.monthly, 0);
/** The house's lot with one more back building, a copy of the one there. */
const twoBack = (() => { const g = structuredClone(R.house.geometry), copy = structuredClone(g.buildings[0]); g.buildings.push(copy); return g; })();

test('homes with no recorded second dwelling and no ADU permit: every space and every earning exactly as before', () => {
  const ANSWERS_TRIED = [{}, HOME, { liveHere: false }, { garage: true }, { garage: false }, { backBuilding: 'guest' }, { bedrooms: 2 }, { driveway: true, pool: true }];
  const CITIES = [null, { aduPermit: null, garagePermit: null }, { aduPermit: null, garagePermit: { date: '2022-01-02' } }, { aduPermit: null, garagePermit: null, permitsFailed: true }];
  const out = Object.keys(R).flatMap((k) => ANSWERS_TRIED.flatMap((answers) => CITIES.map((city) => buildSpaces({ profile: { attributes: R[k].attributes }, geometry: R[k].geometry, rents: R[k].rents, city, answers }))));
  for (const r of out) for (const s of r.spaces) { delete s.sqft; delete s.sizeNote; delete s.pricedAs; } // the size and what the price assumes, added on its own later for draft listings; everything else is as it was
  // building costs and what follows from them (payback, the order of the cards, the total with additions) are left out: they changed on purpose when permit-declared values went
  const earnings = out.map(({ withAdditions, ...r }) => ({ ...r, additions: r.additions.map(({ cost, costGap, payback, ...a }) => (a.id === 'rv_pad' ? { ...a, detail: '' } : a)).sort((a, b) => (a.id < b.id ? -1 : 1)) }));
  assert.equal(createHash('sha256').update(JSON.stringify(earnings)).digest('hex'), '13475a94356540d326e5d5b24307229097645833ef4d87ca5fbfcc5acdcf1bcf', 'recorded from 194c722; re-recorded for the spelling Everyspace in the notice, nothing else');
  const drawn = { adu_present: ownerConfirmed(true, { at: '2026-12-28T00:00:00.000Z' }), adu_area_sqft: ownerConfirmed(500, { at: '2026-12-28T00:00:00.000Z' }) };
  assert.deepEqual(lot(drawn), lot({}), 'only the county figures make one');
});

test('a second dwelling the owner confirms is a home of its own, priced by its bedrooms, and its building is not listed again', () => {
  for (const units of [1, 2]) {
    const r = lot(confirmed('house', { units })), s = by(r, 'second_home');
    assert.deepEqual(ids(r), ['rooms', 'home', 'second_home', 'yard'], String(units));
    assert.equal(s.label, 'Second home on the lot \u2014 600 sq ft, 1 bedroom (you said there is one)');
    assert.deepEqual([s.tag, s.uses[0].monthly, s.where.length], ['size and bedrooms inferred', homeRent(R.house.rents, 1).monthly, 1]);
    assert.match(s.basis, /^You said there is a second home\. Possible ADU or second unit: size and bedrooms estimated from /); assert.equal(r.best.unconfirmed, true);
    assert.equal(r.facts.bedrooms, 3, "the second home's bedroom is not the main home's too");
    assert.equal(by(r, 'home').uses[0].monthly, R.house.rents.byBeds[3]);
    assert.match(by(r, 'home').detail, /1,374 sq ft/);
    assert.equal(r.best.total, by(r, 'rooms').uses[0].monthly + s.uses[0].monthly); assert.equal(r.best.total, sum(r));
    assert.equal(r.facts.units, units, 'the lot still has the homes on record: "which part is yours?" is asked');
    assert.equal(r.additions.some((a) => a.id === 'garage_home' || a.id === 'adu'), false);
  }
  assert.equal(by(lot(confirmed('house', { beds: 2, sqft: 800 })), 'second_home').uses[0].monthly, R.house.rents.byBeds[2]);
});

test('a confirmed second dwelling with no bedroom count says so, and is priced by size as a permitted ADU is', () => {
  const r = by(lot(confirmed('house', { beds: null, sqft: 500 })), 'second_home');
  assert.match(r.label, /500 sq ft, bedrooms not known/); assert.equal(r.tag, 'size inferred, bedrooms not known');
  assert.match(r.detail, /priced as a one-bedroom/); assert.equal(r.uses[0].monthly, R.house.rents.byBeds[1]);
});

test('two buildings that could be the second home: both listed and labelled, never both in the total', () => {
  const r = lot(confirmed(), { geometry: twoBack }), g = by(r, 'garage'), shed = by(r, 'shed');
  assert.deepEqual(by(r, 'second_home').where, []); assert.match(by(r, 'second_home').detail, /which building it is, is not known/);
  for (const s of [g, shed]) assert.match(s.tag, /^inferred, may be the second home$/);
  assert.ok(r.best.picks.second_home); assert.deepEqual([r.best.picks.garage, r.best.picks.shed], [undefined, undefined]);
  assert.equal(r.additions.some((a) => a.id === 'garage_home'), false, 'it may be a home already');
  const tapped = lot(confirmed(), { geometry: twoBack, answers: { use: { garage: 'storage' } } });
  assert.ok(!(tapped.best.picks.second_home && tapped.best.picks.garage), 'nor by a tap');
  const said = lot(confirmed(), { geometry: twoBack, answers: { garage: true } });
  assert.ok(said.best.picks.second_home && said.best.picks.garage && !said.best.picks.shed, 'the owner says one is a garage');
  // one building too small to hold it is not taken for it either
  const small = lot(confirmed('duplex', { sqft: 1100 }), { k: 'duplex', geometry: R.duplex.geometry });
  assert.equal(small.best.picks.second_home, undefined); assert.deepEqual(small.best, lot(withSecond('duplex', { sqft: 1100 }), { k: 'duplex', geometry: R.duplex.geometry }).best);
});

test('a recorded duplex with a confirmed second dwelling: each home once, whichever the host keeps', () => {
  const dup = { ...confirmed(), ...kind('multi_family') };
  const lives = lot(dup), away = lot(dup, { answers: { liveHere: false } });
  assert.equal(by(lives, 'units'), undefined); assert.equal(lives.best.picks.second_home.monthly, R.house.rents.byBeds[1]);
  assert.match(by(away, 'units').label, /^1 home to rent/); assert.equal(by(away, 'units').uses[0].monthly, R.house.rents.byBeds[3]);
  assert.equal(away.best.total, sum(away)); assert.equal(away.best.picks.units.monthly + away.best.picks.second_home.monthly, R.house.rents.byBeds[3] + R.house.rents.byBeds[1]);
  assert.deepEqual([lives.facts.units, away.facts.units], [2, 2]);
});

test('one unit of the lot, or an owner who says there is none: no second home is counted', () => {
  const attributes = { ...R.house.attributes, ...withSecond() }, unit = unitOfBuildingRecord({ attributes }, attributes);
  assert.equal(ids(buildSpaces({ profile: unit, geometry: R.house.geometry, rents: R.house.rents })).includes('second_home'), false);
  assert.equal(by(lot({ ...withSecond(), adu_present: ownerConfirmed(false, { at: '2026-12-28T00:00:00.000Z' }) }), 'second_home'), undefined);
  const resized = by(lot({ ...withSecond(), adu_area_sqft: ownerConfirmed(640, { at: '2026-12-28T00:00:00.000Z' }) }), 'second_home');
  assert.match(resized.label, /640 sq ft.*size set by you/);
});

test('an ADU permit: finished, only issued, unread or none, with and without the possible second home', () => {
  const done = { aduPermit: permit({ date: '2021-05-06', sqft: null }) }, issued = { aduPermit: permit({ date: '2021-05-06', built: false, sqft: null }) };
  const g = by(lot({}, { city: done }), 'guest_house');
  assert.match(g.detail, /806 sq ft \(inferred from the outline\).*permitted as an ADU, 2021 \(City of Los Angeles permit\)/);
  assert.equal(by(lot({}, { city: done }), 'garage'), undefined);
  assert.match(by(lot({}, { city: issued }), 'garage').detail, /permit issued 2021, not finalled/); assert.equal(by(lot({}, { city: issued }), 'garage').tag, 'inferred');
  // one structure, one line, priced from the permit and the outline as 1201308 did; what they lack is said as inferred
  const both = lot(withSecond(), { city: done });
  assert.deepEqual(ids(both), ['units', 'guest_house', 'yard']); assert.equal(both.best.total, 3150 + 2550);
  assert.match(by(both, 'guest_house').detail, /; 1 bedroom \(inferred from /);
  const oneBuilding = { ...R.house.geometry, buildings: [R.house.geometry.buildings[1]] }, bare = by(lot(withSecond('house', { units: 1 }), { city: done, geometry: oneBuilding }), 'guest_house');
  assert.deepEqual([bare.tag, bare.uses[0].monthly], ['size not on record', R.house.rents.byBeds[0]]); assert.match(bare.detail, /about 600 sq ft, 1 bedroom \(inferred from /);
  assert.match(by(lot(withSecond(), { city: issued }), 'second_home').detail, /permit issued 2021, not finalled/);
  const failed = lot(withSecond(), { city: { aduPermit: null, garagePermit: null, permitsFailed: true } });
  assert.equal(failed.facts.permitsFailed, true); assert.doesNotMatch(by(failed, 'second_home').detail, /permit/);
});
test("a permit's own size beats the estimate: 440 sq ft on the permit, 600 in the estimate", () => {
  for (const units of [1, 2]) for (const change of [withSecond('house', { beds: null, units }), confirmed('house', { beds: null, units })]) {
    const r = lot(change, { city: { aduPermit: permit({ sqft: 440 }) } }), g = by(r, 'guest_house');
    assert.match(g.detail, /^about 440 sq ft, priced as a studio/); assert.equal(g.uses[0].monthly, 2290); assert.equal(by(r, 'second_home'), undefined);
    assert.equal(r.best.total, (units === 1 ? 2666 : 3150) + 2290); assert.doesNotMatch(JSON.stringify(r.spaces), /600 sq ft/);
  }
  // the permitted one is already among the homes on record: still its own size
  const g = { ...R.house.geometry, buildings: [R.house.geometry.buildings[1]] }, r = lot(withSecond('house', { beds: null }), { geometry: g, city: { aduPermit: permit({ sqft: 440 }) } });
  assert.match(by(r, 'second_home').label, /^Possible second home \u2014 440 sq ft/); assert.match(by(r, 'second_home').detail, /size from the permit/); assert.equal(r.best.total, 3150);
});

const NEW = 'pi9x-tg5x', MID = 'dyxf-7hc4', OLD = 'e67z-kt2n';
const row = (work_desc, year, more = {}) => ({ permit_nbr: 'q1', issue_date: `${year}-05-06T00:00:00.000`, status_desc: 'Permit Finaled', permit_type: 'Bldg-Alter/Repair', permit_sub_type: '1 or 2 Family Dwelling', work_desc, ...more });
const facts = async (by) => { const asked = []; return { asked, got: await laCityFacts({ apn: '0000-000-002' }, { fetch: async (u) => { const id = /resource\/([\w-]+)\.json/.exec(u)[1]; asked.push(id); return by[id] === 'fail' ? reply({}, 500) : reply(by[id] ?? []); } }) }; };
test('ADU permits issued before 2020 are read from the older tables, newest first, and are a label only', async () => {
  const conv = row('CONVERT (E) DETACHED 2-CAR GARAGE TO ADU', 2019), a = await facts({ [MID]: [conv] });
  assert.deepEqual([a.asked, a.got.aduPermit, a.got.aduOlder.date, a.got.aduOlder.built, a.got.aduOlder.url], [[NEW, MID], null, '2019-05-06', true, `https://data.lacity.org/d/${MID}`]);
  assert.equal((await facts({ [MID]: [{ ...conv, status_desc: 'Issued' }] })).got.aduOlder.built, false);
  assert.equal((await facts({ [MID]: [{ ...conv, status_desc: 'Permit Expired' }] })).got.aduOlder, undefined);
  assert.equal((await facts({ [OLD]: [row('NEW ACCESSORY DWELLING UNIT AT REAR', 2008, { permit_type: 'Bldg-New' })] })).got.aduOlder.date, '2008-05-06');
  assert.deepEqual((await facts({})).got, { aduPermit: null, garagePermit: null }); assert.deepEqual((await facts({})).asked, [NEW, MID, OLD]);
  const built = { permit_nbr: 'p', adu_changed: '1', issue_date: '2024-02-03T00:00:00.000', status_desc: 'CofO Issued' };
  assert.deepEqual((await facts({ [NEW]: [built] })).asked, [NEW], 'already answered');
  const two = (await facts({ [NEW]: [{ ...built, status_desc: 'Issued' }], [MID]: [conv] })).got;
  assert.deepEqual([two.aduPermit.date, two.aduPermit.built, two.aduOlder.date], ['2024-02-03', false, '2019-05-06']);
  assert.match(by(lot({}, { city: two }), 'garage').detail, /permitted as an ADU, 2019/, 'a finished one says more than an issued one');
});
test('a permit of before 2020 prices nothing and confirms nothing', async () => {
  const oneBuilding = { ...R.house.geometry, buildings: [R.house.geometry.buildings[1]] };
  for (const status_desc of ['Permit Finaled', 'Issued']) {
    const { got: city } = await facts({ [MID]: [row('CONVERT GARAGE TO ADU', 2018, { status_desc })] }), label = status_desc === 'Issued' ? /ADU permit issued 2018, not finalled/ : /permitted as an ADU, 2018 \(City of Los Angeles permit\)/;
    const none = lot({}, { city, geometry: oneBuilding }); assert.equal(none.best.total, 2666, 'no estimate, no outline: no studio'); assert.deepEqual(none.spaces, lot({}, { geometry: oneBuilding }).spaces);
    for (const change of [{}, withSecond(), withSecond('house', { sqft: 300 }), confirmed()]) {
      const r = lot(change, { city }), plain = lot(change);
      assert.deepEqual([r.best, r.additions, ids(r)], [plain.best, plain.additions, ids(plain)]); assert.match(by(r, 'second_home')?.detail ?? by(r, 'garage').detail, label);
    }
    assert.match(by(lot({}, { city }), 'garage').detail, label); assert.doesNotMatch(by(lot({}, { city, geometry: twoBack }), 'garage').detail, /permit/, 'which building it is for is not known');
  }
});
test('older permits: when a table does not answer or is cut off, no older permit is named, and nothing else changes', async () => {
  const conv = row('CONVERT GARAGE TO ADU', 2019);
  for (const t of [{ [MID]: 'fail' }, { [OLD]: 'fail' }, { [MID]: {} }, { [MID]: Array(200).fill(conv) }, { [NEW]: Array(50).fill(row('RE-ROOF', 2021)), [MID]: [conv] }]) assert.deepEqual((await facts(t)).got, { aduPermit: null, garagePermit: null });
  assert.deepEqual((await facts({ [NEW]: 'fail', [MID]: [conv] })).got, { aduPermit: null, garagePermit: null, permitsFailed: true });
  assert.equal((await facts({ [NEW]: [{ permit_nbr: 'p', adu_changed: '1', issue_date: '2024-02-03', status_desc: 'Issued' }], [MID]: 'fail' })).got.aduPermit.built, false, 'what the newer table said still holds');
});
test('older permits: only an ADU that is built counts, and not one a later permit may have undone', async () => {
  for (const t of ['NEW 1-STORY 600 SQ FT DETACHED ADU', 'CONSTRUCT NEW ADU ABOVE GARAGE', 'CONVERT 400 SF GARAGE INTO ACCESSORY DWELLING UNIT PER STANDARD PLAN']) assert.ok(saysAdu(t), t);
  for (const t of ['DEMO ADU', 'CONVERT ADU TO GARAGE', 'REMODEL KITCHEN IN (E) ADU', 'NEW SFD; ADU UNDER SEPARATE PERMIT', 'NEW ADU UNDER SEPARATE PERMIT', 'NEW GARAGE, NO ADU', 'NEW ADU KITCHEN CABINETS', 'CONVERT GARAGE TO REC ROOM', 'GRADUATED WALL', '', null]) assert.equal(saysAdu(t), false, String(t));
  const conv = row('CONVERT GARAGE TO ADU', 2015);
  for (const later of [row('DEMOLISH GARAGE', 2018, { permit_type: 'Bldg-Demolition' }), row('CONVERT ADU BACK TO GARAGE', 2018, { status_desc: 'Issued' }), row('NEW 2-STORY SFD', 2018, { permit_type: 'Bldg-New' })]) assert.equal((await facts({ [MID]: [conv, later] })).got.aduOlder, undefined, later.work_desc);
  assert.equal((await facts({ [NEW]: [row('DEMO STRUCTURE', 2022, { permit_type: 'Bldg-Demolition' })], [MID]: [conv] })).got.aduOlder, undefined, 'a later table can undo it');
  assert.ok((await facts({ [MID]: [conv, row('DEMOLISH SHED', 2015, { permit_type: 'Bldg-Demolition' })] })).got.aduOlder, 'the same day it only clears the ground');
  assert.ok((await facts({ [MID]: [conv, row('DEMOLISH ADU', 2018, { status_desc: 'Permit Expired' })] })).got.aduOlder, 'never done');
});

// ---- the estimate is shown as one, and counted once
const LIVE = 3150 + 565; // what 1201308 gave this house with the same figures: one of two homes at the averaged bedrooms, and the back building as storage
const unitPriced = (r) => ['second_home', 'garage', 'shed', 'guest_house'].filter((id) => r.best.picks[id]?.id === 'lease');
test('an unconfirmed second home is an inferred line, and the total is what it was without it', () => {
  const r = lot(withSecond()), s = by(r, 'second_home'), bare = lot({ ...withSecond(), adu_present: undefined, adu_area_sqft: undefined, adu_bedrooms: undefined });
  assert.equal(r.best.total, LIVE); assert.deepEqual(r.best, bare.best); assert.equal(r.best.unconfirmed, true);
  assert.deepEqual([r.facts, r.spaces.filter((x) => x !== s)], [bare.facts, bare.spaces]); assert.equal(r.withAdditions.total, bare.withAdditions.total);
  assert.deepEqual([s.label, s.tag], ['Possible second home \u2014 600 sq ft, 1 bedroom', 'inferred']);
  assert.match(s.basis, /^Possible ADU or second unit: size and bedrooms estimated from .*Confirm it$/); assert.match(s.notCounted, /until you confirm "Guest house or ADU"/);
  assert.doesNotMatch(JSON.stringify([s.label, s.tag, s.detail, s.basis, s.notCounted]), /county record/i);
  assert.equal(lot(withSecond(), { answers: { use: { second_home: 'lease' } } }).best.total, LIVE, 'nor by a tap');
  assert.equal(lot(confirmed()).best.total, 2666 + 2550);
});
test('one second-home value: never two back structures priced as homes', () => {
  for (const make of [withSecond, confirmed]) for (const geometry of [R.house.geometry, twoBack]) for (const sqft of [300, 600, 900]) for (const units of [1, 2]) for (const garage of [null, true, false]) for (const backBuilding of ['garage', 'guest']) for (const liveHere of [true, false]) for (const type of ['single_family', 'multi_family']) {
    const r = lot({ ...make('house', { sqft, units }), ...kind(type) }, { geometry, answers: { garage, backBuilding, liveHere } });
    assert.ok(unitPriced(r).length <= 1, JSON.stringify([make.name, sqft, units, garage, backBuilding, liveHere, type, unitPriced(r)]));
  }
  for (const make of [withSecond, confirmed]) {
    const r = lot(make(), { geometry: twoBack, answers: { garage: true, backBuilding: 'guest' } });
    assert.equal(unitPriced(r).length, 1); assert.equal(r.best.picks.units, undefined, 'nor beside a home that already counts it');
    assert.equal(r.best.total, 2666 + 2550 + 565, 'rooms, one second home, storage in the other building');
  }
});
test('too small to be a home: no second home at all', () => {
  for (const make of [withSecond, confirmed]) { const r = lot(make('house', { sqft: 120, beds: null })); assert.equal(by(r, 'second_home'), undefined); assert.deepEqual(unitPriced(r), []); }
  assert.ok(by(lot(withSecond('house', { sqft: 220 })), 'second_home'));
});
test('a size no building is within a factor of 2 of: both lines inferred, and the homes stay as the record lists them', () => {
  const r = lot(confirmed('house', { sqft: 300 })), s = by(r, 'second_home');
  assert.deepEqual([s.where, s.uses, s.tag], [[], [], 'inferred']); assert.match(s.label, /^Possible second home/); assert.equal(by(r, 'garage').tag, 'inferred');
  assert.deepEqual(r.best, lot(withSecond('house', { sqft: 300 })).best); assert.deepEqual(unitPriced(r), []); assert.equal(r.best.picks.garage.id, 'storage');
  assert.ok(lot(confirmed('house', { sqft: 460 })).best.picks.second_home);
});
test('where the record lists two homes, confirming the estimate never adds or drops one', () => {
  const away = lot({ ...confirmed('house', { sqft: 300 }), ...kind('multi_family') }, { answers: { liveHere: false } }); assert.equal(away.best.total, 6865);
  for (const geometry of [R.house.geometry, twoBack, { ...R.house.geometry, buildings: [R.house.geometry.buildings[1]] }]) for (const type of ['single_family', 'multi_family']) for (const sqft of [220, 300, 447, 600, 1700, 1900, 3000]) for (const beds of [null, 0, 1, 2]) for (const liveHere of [true, false]) {
    const r = lot({ ...confirmed('house', { sqft, beds }), ...kind(type) }, { geometry, answers: { liveHere } }), p = r.best.picks;
    assert.equal((p.units?.count ?? 0) + (p.home ? 1 : 0) + (p.second_home ? 1 : 0), liveHere ? 1 : 2, JSON.stringify([type, sqft, beds, liveHere]));
  }
});
// ---- neither a permit's description nor a lowered ADU count changes a price
const BUILT = { permit_nbr: 'p', adu_changed: '1', square_footage: '600', issue_date: '2021-02-03', status_desc: 'CofO Issued', permit_type: 'Bldg-New', work_desc: 'NEW ADU' }, CONV = row('CONVERT GARAGE TO ADU', 2019);
const LIVE_ADU = 2666 + 2550; // what 1201308 gives this house with the permitted ADU, whatever a later permit says
const DOUBT = 'A 2023 permit may have removed or changed it \u2014 confirm it is still there';
test('ordinary later work in or near the ADU changes nothing at all', async () => {
  const plain = lot({}, { city: (await facts({ [NEW]: [BUILT] })).got }); assert.equal(plain.best.total, LIVE_ADU);
  for (const w of ['CHANGE WINDOWS IN ADU TO DUAL PANE', 'CHANGE (E) ADU 400 SF TO 600 SF', 'CONVERT CLOSET IN ADU TO BATHROOM', 'INTERIOR NON-STRUCTURAL DEMO OF SFD', 'REMOVE HOUSE REAR WALL']) assert.deepEqual(lot({}, { city: (await facts({ [NEW]: [BUILT, row(w, 2023)] })).got }), plain, w);
});
test('a later finished permit whose text suggests the ADU is gone: a note and the inferred mark, and the price as before', async () => {
  const GONE = ['DEMOLISH (E) SFD AND ADU', 'DEMOLISH ALL STRUCTURES', 'DEMOLISH ALL STRUCTURES ON LOT', 'REMOVE UNPERMITTED ADU', 'CONVERT ADU TO REC ROOM', 'DEMOLISH (E) 1-STORY SFD', 'DEMO SFD, DETACHED GARAGE AND ADU', 'DEMOLITION OF SINGLE FAMILY DWELLING WITH ATTACHED GARAGE',
    'CONVERT (E) ADU TO REC ROOM', 'CHANGE OF USE FROM ADU TO STORAGE', 'CONVERT 400 SF DETACHED ADU BACK TO GARAGE', 'DEMOLISH (E) ADU', 'REMOVAL OF ADU AT REAR'];
  const plain = lot({}, { city: (await facts({ [NEW]: [BUILT] })).got }), plainOld = lot({}, { city: (await facts({ [MID]: [CONV] })).got }); assert.equal(plain.best.unconfirmed, false);
  for (const w of GONE) {
    assert.equal(suggestsAduGone(w), true, w);
    const newer = (await facts({ [NEW]: [BUILT, row(w, 2023)] })).got, r = lot({}, { city: newer }), g = by(r, 'guest_house');
    assert.deepEqual([newer.aduPermit.maybeGone, newer.aduPermit.byCount], ['2023-05-06', undefined], w);
    assert.deepEqual([r.best.total, r.best.picks, r.withAdditions.total], [LIVE_ADU, plain.best.picks, plain.withAdditions.total], w);
    assert.ok(g.detail.endsWith(`permitted as an ADU, 2021 (City of Los Angeles permit). ${DOUBT}`), g.detail); assert.deepEqual([g.tag, r.best.unconfirmed], ['inferred', true]);
    // before 2020 it was a label only, and stays one
    const older = (await facts({ [NEW]: [row(w, 2023)], [MID]: [CONV] })).got, o = lot({}, { city: older });
    assert.deepEqual([older.aduPermit, older.aduOlder.maybeGone, older.aduOlder.byCount], [null, '2023-05-06', undefined], w);
    assert.deepEqual([o.best, o.additions], [plainOld.best, plainOld.additions]); assert.ok(by(o, 'garage').detail.endsWith(DOUBT)); assert.equal(by(o, 'garage').tag, 'inferred');
  }
  const city = (await facts({ [NEW]: [BUILT, row('DEMOLISH ADU', 2023)] })).got;
  assert.doesNotMatch(JSON.stringify(lot(YES, { city }).spaces), /may have removed/, 'the owner says it is there');
  const oneBuilding = { ...R.house.geometry, buildings: [R.house.geometry.buildings[1]] }, among = lot({ ...kind('multi_family'), units: { value: 2, tag: 'measured', source: 'LA County Assessor' } }, { city, geometry: oneBuilding });
  assert.equal(by(among, 'guest_house'), undefined); assert.ok(by(among, 'units').detail.endsWith(DOUBT)); assert.match(by(among, 'units').tag, /inferred$/);
  for (const t of ['CONVERT GARAGE TO ADU', 'CONVERT GARAGE TO ADU 400 SF TO REAR', 'REMOVE ADU KITCHEN WALL', 'CHANGE ADU WINDOWS TO DUAL PANE', 'CONVERT ADU TO LARGER ADU', 'REMODEL ADU', 'NEW ADU', 'DEMOLISH (E) SFD, ADU TO REMAIN', 'DEMOLISH ALL STRUCTURES EXCEPT ADU', 'INTERIOR DEMOLITION OF SFD', 'REMOVE HOUSE ROOF', 'DEMOLISH SFD CARPORT', 'DEMOLISH DETACHED GARAGE', '', null]) assert.equal(suggestsAduGone(t), false, String(t));
  for (const [year, more] of [[2020, {}], [2023, { status_desc: 'Permit Expired' }], [2023, { status_desc: 'Issued' }]]) assert.deepEqual(lot({}, { city: (await facts({ [NEW]: [BUILT, row('DEMOLISH ADU', year, more)] })).got }), plain, 'an earlier or unfinished one says nothing');
});
test("a later finished permit that lowers the City's own ADU count: a note and the inferred mark, and the price as before", async () => {
  const less = { ...BUILT, permit_nbr: 'l', adu_changed: '-1', issue_date: '2023-05-06', status_desc: 'Permit Finaled', work_desc: 'CHANGE OF USE' };
  const said = 'A 2023 permit records an ADU removed (City unit count) \u2014 confirm it is still there', second = { ...BUILT, permit_nbr: 's', issue_date: '2022-03-04' };
  const plain = lot({}, { city: (await facts({ [NEW]: [BUILT] })).got });
  for (const rows of [[BUILT, less], [BUILT, second, less], [{ ...BUILT, adu_changed: '2' }, less], [BUILT, { ...less, du_changed: '1' }], [BUILT, { ...less, work_desc: 'DEMOLISH ADU' }], [BUILT, row('DEMOLISH ADU', 2024), less]]) {
    const { got, asked } = await facts({ [NEW]: rows }), r = lot({}, { city: got }), g = by(r, 'guest_house'), w = JSON.stringify(rows.map((x) => [x.adu_changed, x.work_desc]));
    assert.deepEqual([got.aduPermit.date, got.aduPermit.maybeGone, got.aduPermit.byCount, asked], ['2021-02-03', '2023-05-06', true, [NEW]], w);
    assert.deepEqual([r.best.total, r.best.picks, r.withAdditions.total], [LIVE_ADU, plain.best.picks, plain.withAdditions.total], w);
    assert.ok(g.detail.endsWith(said), g.detail); assert.deepEqual([g.tag, r.best.unconfirmed], ['inferred', true]);
    assert.doesNotMatch(JSON.stringify(lot(YES, { city: got }).spaces), /records an ADU removed/, 'the owner says it is there');
  }
  // before 2020 it was a label only, and stays one
  const older = (await facts({ [NEW]: [less], [MID]: [CONV] })).got, o = lot({}, { city: older }), plainOld = lot({}, { city: (await facts({ [MID]: [CONV] })).got });
  assert.deepEqual([older.aduPermit, older.aduOlder.maybeGone, older.aduOlder.byCount], [null, '2023-05-06', true]);
  assert.deepEqual([o.best, o.additions], [plainOld.best, plainOld.additions]); assert.ok(by(o, 'garage').detail.endsWith(said)); assert.equal(by(o, 'garage').tag, 'inferred');
  for (const more of [{ issue_date: '2020-01-01' }, { issue_date: '2021-02-03' }, { status_desc: 'Issued' }, { status_desc: 'Permit Expired' }]) assert.deepEqual(lot({}, { city: (await facts({ [NEW]: [BUILT, { ...less, ...more }] })).got }), plain, 'an earlier or unfinished one says nothing');
});
test('demolished, then built again: the newer ADU permit answers the doubt', async () => {
  const again = { ...BUILT, permit_nbr: 'n', square_footage: '440', issue_date: '2024-02-03' };
  const counted = (await facts({ [NEW]: [BUILT, row('DEMOLISH ALL STRUCTURES', 2022, { adu_changed: '-1' }), again] })).got;
  assert.deepEqual([counted.aduPermit.date, counted.aduPermit.sqft, counted.aduPermit.maybeGone], ['2021-02-03', 600, undefined]); // the permit 1201308 picks
  assert.equal(lot({}, { city: counted }).best.total, LIVE_ADU);
  for (const rows of [[again, row('DEMOLISH ALL STRUCTURES', 2022), BUILT], [again, row('DEMOLISH ALL STRUCTURES', 2022)]]) {
    const { got } = await facts({ [NEW]: rows }); assert.deepEqual([got.aduPermit.date, got.aduPermit.maybeGone], ['2024-02-03', undefined]); assert.equal(lot({}, { city: got }).best.total, 2666 + 2290);
  }
});
test('every example home and 500 seeded variants with no word from the owner: the picks and totals of 1201308', async () => {
  const live = JSON.parse(readFileSync(new URL('./fixtures/spaces-1201308.json', import.meta.url), 'utf8'));
  assert.equal(live.length, Object.keys(R).length + 500);
  // the second number, the total with additions, is left out: a shed or a bedroom has no cost on file now, so it no longer counts there
  const today = (rows) => rows.map((x) => x.replace(/^(\d+) \d+ /, '$1 '));
  assert.deepEqual(today(await variantResults(R, buildSpaces, laCityFacts)), today(live));
});
