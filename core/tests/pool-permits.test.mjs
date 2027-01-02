// The second pool source for City of Los Angeles homes: finished pool permits. Invented parcel numbers and permits, every request answered here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { poolFromPermits, poolPermitOf, POOL_PERMIT_TABLES, POOL_WORDS } from '../providers/la-city-pool-permits.js';
import { poolFromRecord, runCountyPath, runOlderPath, settleProfile } from '../../estimate/county-path.js';
import { buildSpaces } from '../spaces.js';
import { NOT_CHECKED, NO_POOL_PERMIT, POOL_ASKS } from '../provenance.js';

const NOW = '2026-12-28T12:00:00Z', APN = '9999000001';
const json = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const permit = (o = {}) => ({ permit_nbr: '00000-00000-00001', issue_date: '2021-05-04T00:00:00.000', status_desc: 'CofO Issued', permit_type: 'Swimming-Pool/Spa', permit_sub_type: '1 or 2 Family Dwelling', work_desc: "NEW 15' X 30' POOL AND SPA PER STANDARD PLAN #268", ...o });
const removal = (o = {}) => permit({ permit_type: 'Grading', status_desc: 'Permit Finaled', issue_date: '2023-01-02T00:00:00.000', work_desc: 'BACKFILL (E) POOL AND REMOVE SHELL', ...o });
/** The three tables, newest first, each a list of rows or an HTTP status. */
const tables = (...answers) => { const f = async (u) => { const i = POOL_PERMIT_TABLES.findIndex((t) => String(u).includes(t)); f.calls.push(decodeURIComponent(String(u))); const a = answers[i] ?? []; return typeof a === 'number' ? json('', a) : json(a); }; f.calls = []; return f; };

test('a finished pool permit is a pool, with its source and year; reading stops there', async () => {
  const f = tables([permit()]), r = await poolFromPermits({ apn: '9999-000-001' }, { fetch: f, now: NOW });
  assert.equal(r.ok, true); assert.equal(r.pool.value, true);
  assert.equal(r.pool.source, 'City of Los Angeles building permit, issued 2021'); assert.equal(r.pool.license, 'CC BY 4.0');
  assert.equal(f.calls.length, 1); assert.match(f.calls[0], new RegExp(`apn='${APN}'`));
});

test('older tables are read in turn; no permit is null, never "no"', async () => {
  const old = tables([], [], [permit({ issue_date: '2003-02-01T00:00:00.000', status_desc: 'Permit Finaled' })]);
  assert.match((await poolFromPermits({ apn: APN }, { fetch: old, now: NOW })).pool.source, /, issued 2003$/); assert.equal(old.calls.length, 3);
  assert.deepEqual(await poolFromPermits({ apn: APN }, { fetch: tables(), now: NOW }), { ok: true, pool: null });
});

test('a table that does not answer ends the search unanswered, and is not asked again', async () => {
  for (const st of [401, 403, 429, 500, 503]) {
    const f = tables(st, [permit({ issue_date: '2015-01-01T00:00:00.000' })]);
    assert.equal((await poolFromPermits({ apn: APN }, { fetch: f, now: NOW })).ok, false); assert.equal(f.calls.length, 1, String(st));
  }
  assert.equal((await poolFromPermits({ apn: APN }, { fetch: async () => json({ error: true }), now: NOW })).ok, false);
});

test('only a ten-digit parcel number is ever sent', async () => {
  const f = tables([permit()]);
  for (const apn of [null, '', '123', "9999000001' OR 1=1", '999900000x']) assert.equal((await poolFromPermits({ apn }, { fetch: f, now: NOW })).ok, false);
  assert.equal(f.calls.length, 0);
});

test('what does not show a pool: unfinished, not a house, not a pool, or a change to another permit', () => {
  for (const o of [{ status_desc: 'Issued' }, { status_desc: 'Permit Expired' }, { status_desc: 'Permit Closed' }, { status_desc: 'CofO in Progress' }, { permit_sub_type: 'Apartment' }, { permit_type: 'Grading' }, { issue_date: null },
    { work_desc: "NEW 7' X 7' SPA PER STD SWIMMING POOL PLAN" }, { work_desc: 'NEW SPA WITH AUTOMATIC POOL COVER AND POOL EQUIPMENT' }, { work_desc: 'NEW KOI POND PER POOL STANDARD' }, { work_desc: 'SUPPL. PERMIT TO REVISE THE POOL LAYOUT' }, { work_desc: 'FILL IN POOL' }, { work_desc: '' }]) {
    assert.equal(poolPermitOf([permit(o)]), null, JSON.stringify(o));
  }
  assert.ok(poolPermitOf([permit({ work_desc: 'REPLASTER (E) SWIMMING POOL' })]));
});

test('a later permit that may have removed the pool or the home leaves it unknown; one that did not, or came before, does not', () => {
  const gone = [{}, { status_desc: 'Issued' }, { issue_date: '2021-05-04T00:00:00.000' }, { issue_date: null }, { work_desc: 'BACK FILL SWIMMING POOL' }, { permit_type: 'Bldg-Demolition', work_desc: 'DEMO SFD, CLEAR LOT' }, { permit_type: 'Bldg-Demolition', work_desc: '' },
    { work_desc: 'EXCAVATION AND BACKFILL FOR POOL' }, { permit_type: 'Bldg-Alter/Repair', work_desc: 'KITCHEN REMODEL. EXISTING POOL TO REMAIN' }, { permit_type: 'Bldg-Demolition', work_desc: 'DEMO SFD. EXISTING POOL TO REMAIN' }];
  for (const o of gone) assert.equal(poolPermitOf([permit(), removal(o)]), null, JSON.stringify(o));
  const kept = [{ status_desc: 'Permit Expired' }, { issue_date: '2020-01-01T00:00:00.000' }, { permit_type: 'Bldg-Demolition', work_desc: 'DEMO DETACHED GARAGE' }, { permit_type: 'Bldg-New', work_desc: 'NEW DETACHED ADU' }, { permit_type: 'Bldg-New', work_desc: 'NEW ACCESSORY DWELLING UNIT' }];
  for (const o of kept) assert.ok(poolPermitOf([permit(), removal(o)]), JSON.stringify(o));
  assert.equal(poolPermitOf([permit(), removal(), permit({ issue_date: '2025-06-01T00:00:00.000' })]).issue_date.slice(0, 4), '2025', 'a newer pool');
});

const issued = (work_desc, year, permit_type = 'Swimming-Pool/Spa') => permit({ work_desc, permit_type, issue_date: `${year}-05-04T00:00:00.000` });
test('wording that does not say a pool is built or worked on is never a pool', () => {
  for (const t of ['NEW SPA BY BLUE HAVEN POOLS', 'NEW SPA; POOL UNDER SEPARATE PERMIT', 'NEW SPA PER STD. POOL & SPA PLAN', 'SPA ONLY. NOT A POOL', 'NEW SPA WITHOUT POOL', 'CONVERT POOL TO SPA', 'PORTABLE POOL',
    'NEW ABOVE-GROUND POOL', 'BLUE HAVEN POOL & SPA: NEW SPA', 'POOL & SPA: NEW SPA', 'POOL AND SPA STANDARD PLAN #268', 'NEW SPA AND POOL EQUIPMENT', 'NEW POOL AND SPA EQUIPMENT', 'NEW POOL AND SPA COVER', 'NEW POOL HOUSE', 'REMODEL POOL HOUSE', 'REPLASTER POOL DECK',
    'NEW SPA W/O POOL', 'NEW SPA. FUTURE POOL', 'NEW SPA. PROPOSED POOL PER OTHER PERMIT', 'NEW POOL UNDER SEPARATE PERMIT', "NEW SPA, POOL WASN'T BUILT", 'REMODEL POOL TO PATIO', 'REMODEL POOL, CHANGE TO SPA', 'NEW DECK ON EXISTING POOL', 'NEW SPA AT NEIGHBOR OF EXISTING POOL', 'RELOCATE POOL EQUIPMENT', 'SEE POOL PLANS'])
    assert.equal(poolPermitOf([permit({ work_desc: t })]), null, t);
});
test('wording that says so is a pool', () => {
  for (const t of ['NEW SWIMMING POOL', 'New pool/spa.', 'NEW POOL AND SPA', 'CONSTRUCT POOL', '(N) POOL & SPA PER STANDARD PLAN #268', "NEW 13'-6\" X 36'-0\" POOL W/ 4'-0\" X 8'-0\" SPA AND AUTOMATIC POOL COVER PER STD. PLAN #268", 'NEW SPA / POOL',
    'BUILD NEW GUNITE POOL WITH SPA', 'ePlan. NEW POOL AND SPA', "NEW 15' X 28' IRR-SHAPED POOL PER STD PLAN # 267", 'REPLASTER EXISTING SWIMMING POOL', 'REMODEL OF (E) POOL AND SPA PER STANDARD PLAN NO. 268',
    'CONSTRUCTION OF NEW SWIMMING POOL IN THE REAR OF SINGLE FAMILY DWELLING', 'NEW IN-GROUND POOL PER ENGINEER\u2019S DETAILS. 1 OF 2', 'NEW POOL AND SPA PER L.A. CITY STD PLAN #155BE AND DETAIL #640'])
    assert.ok(poolPermitOf([permit({ work_desc: t })]), t);
});
test('the rule is closed: wording it used to read as a pool, but that holds an unknown word or no building verb, is now unknown', () => {
  for (const t of ['SWIMMING POOL & SPA', 'SWIMMING POOL', 'POOL PER STANDARD PLAN #266', "(15' X 30') POOL AND (7' X 7') SPA PER STD PLAN #266", 'PROPOSED NEW SWIMMING POOL AT REAR OF LOT', 'REPLASTER (E) POOL.  NO STRUCTURAL CHANGES.', 'RE-PLASTER EXISTING SWIMMING POOL',
    'REMODEL EXISTING POOL AND ADD SPA', 'POOL REMODEL; NEW SKIMMER', "ADD 7' X 7' SPA TO (E) POOL", "ADD SPA TO (E) POOL PER STD PLAN #268", 'ADD SPA INSIDE OF EXISTING POOL'])
    assert.equal(poolPermitOf([permit({ work_desc: t })]), null, t);
  for (const w of ['ADJACENT', 'LOT', 'EQUIPMENT', 'ONLY', 'EXCLUDED', 'NOW', 'REPLACE', 'REPAIR', 'NOT', 'NO', 'WITHOUT', 'SEPARATE', 'PORTABLE', 'CONVERT', 'TO', 'BY', 'OVER', 'REMOVE', 'HOUSE', 'DECK', 'POOLS']) assert.ok(!POOL_WORDS.includes(w), w);
});
test('reviewer: whatever follows the pool is read too, and one unknown word or a known word out of place is not a pool', () => {
  for (const t of ['REPAIR POOL AND REPLACE WITH SPA', 'REMODEL POOL, NOW SPA', 'NEW POOL, ADJACENT LOT', 'NEW POOL, EQUIPMENT ONLY', 'NEW POOL. POOL EXCLUDED', 'POOL REPAIR EQUIPMENT',
    'REMODEL POOL. NEW SPA', 'NEW SPA FOR POOL', 'NEW SPA WITH POOL COVER', 'NEW SPA PER STANDARD POOL PLAN', 'NEW POOL COVER', 'NEW POOL PLAN', 'NEW POOL DETAILS', 'NEW DWELLING AND POOL', 'NEW POOL BY BLUE HAVEN', 'POOL', 'POOL NEW SPA', 'NEW SPA. EXISTING POOL', 'NEW SPA AND EXISTING POOL', 'NEW POOL W/ O SPA'])
    assert.equal(poolPermitOf([permit({ work_desc: t })]), null, t);
  assert.equal(poolPermitOf([permit({ work_desc: `NEW ${'0 X '.repeat(20000)}POOLS` })]), null, 'long text ends at once');
});
const LATER = [['REPLACE POOL W/ LAWN', 'Grading'], ['RMV POOL', 'Grading'], ['TEAR OUT POOL', 'Bldg-Alter/Repair'], ['DECK OVER EXISTING POOL', 'Bldg-Alter/Repair'], ['NEW GARAGE OVER POOL', 'Bldg-New'], ['DEMO GARAGE & S/P', 'Bldg-Demolition'],
  ['DEMO GARAGE & S / P', 'Bldg-Demolition'], ['NEW SHED AT SWMG AREA', 'Bldg-New'], ['PATIO AT FORMER SWIMMING AREA', 'Bldg-Addition'], ['POOL', 'Electrical'], ['BACKFILL AND COMPACT', 'Swimming-Pool/Spa'], ['NEW SWIMMING POOL', 'Bldg-New']];
test('reviewer: any later or same-day live permit that names a pool cancels it, whatever its wording or type, unless it shows a pool itself', () => {
  const pool = issued('NEW SWIMMING POOL', 2015);
  for (const [t, type] of LATER) for (const year of [2015, 2020]) assert.equal(poolPermitOf([pool, issued(t, year, type)]), null, `${year} ${t}`);
  for (const [t, type] of LATER) assert.ok(poolPermitOf([pool, issued(t, 2014, type)]), `before it: ${t}`);
  assert.equal(poolPermitOf([pool, { ...issued('NEW POOL', 2020), status_desc: 'Issued' }]), null, 'not finished: the old one may be gone');
  assert.ok(poolPermitOf([pool, { ...issued('RMV POOL', 2020), status_desc: 'Permit Expired' }]));
  assert.ok(poolPermitOf([pool, issued('REPLASTER (E) POOL', 2020)])); assert.ok(poolPermitOf([pool, issued('NEW BATHS/PATIO COVER', 2020, 'Bldg-Alter/Repair')]));
});
test('every permit that can cancel is asked for, whatever its type', async () => {
  const f = tables([]); await poolFromPermits({ apn: APN }, { fetch: f, now: NOW });
  for (const u of f.calls) {
    const like = [...u.replace(/\+/g, ' ').matchAll(/upper\(work_desc\) like '%([^%]+)%'/g)].map((m) => m[1]);
    for (const [t, type] of LATER) assert.ok(like.some((x) => t.includes(x)) || ['Swimming-Pool/Spa', 'Bldg-New', 'Bldg-Demolition'].includes(type), t);
    assert.ok(like.includes('S/P') && like.includes('POOL') && like.includes('SWMG') && like.includes('SWIM'));
  }
});
test('a later permit that takes a pool away, or builds over the lot, cancels it whatever else it says is new', () => {
  const pool = issued('NEW SWIMMING POOL', 2015);
  for (const [t, type] of [['NEW ADU. REMOVE POOL', 'Bldg-New'], ['FILL POOL AND BUILD NEW ADU', 'Bldg-New'], ['NEW SFD. DEMO POOL', 'Bldg-New'], ['CONVERT POOL TO POND'], ['DECOMMISSION POOL'], ['DEMO (E) SFD AND BUILD NEW', 'Bldg-New'], ['NEW 2-STORY DUPLEX', 'Bldg-New'], ['', 'Bldg-New'],
    ['CAP AND ABANDON POOL', 'Grading'], ['(N) PATIO. INFILL (E) POOL', 'Bldg-Alter/Repair'], ['REPLACE POOL WITH LAWN', 'Grading'], ['CHANGE POOL TO PATIO', 'Bldg-Alter/Repair'], ['DEMO GARAGE AND DWELLING', 'Bldg-Demolition']])
    for (const year of [2015, 2020]) assert.equal(poolPermitOf([pool, issued(t, year, type)]), null, `${year} ${t}`);
  assert.ok(poolPermitOf([pool, issued('NEW ADU', 2020, 'Bldg-New')]));
});
test('new-building permits are asked for too', async () => {
  const f = tables([]); await poolFromPermits({ apn: APN }, { fetch: f, now: NOW });
  assert.equal(f.calls.length, 3); for (const u of f.calls) assert.match(u, /'Bldg-New'/);
});

test('a removal in a newer table hides a pool in an older one', async () => {
  const f = tables([removal()], [permit({ issue_date: '2012-01-01T00:00:00.000' })]);
  assert.deepEqual(await poolFromPermits({ apn: APN }, { fetch: f, now: NOW }), { ok: true, pool: null, said: 'pool-work' });
});

// ---- the page's path -------------------------------------------------------------------------------------------------
const fx = (n) => readFileSync(new URL(`./fixtures/providers/${n}`, import.meta.url), 'utf8');
const ring = JSON.parse(fx('synthetic-assessor-sfr.json')).features[0].geometry.rings[0];
const mid = [0, 1].map((i) => (Math.min(...ring.map((p) => p[i])) + Math.max(...ring.map((p) => p[i]))) / 2);
const MAPPED = () => json({ elements: [{ type: 'node', id: 1, lat: mid[1], lon: mid[0], tags: { leisure: 'swimming_pool' } }] }), EMPTY = () => json({ elements: [] }), REFUSED = () => json('', 400);
const never = (init) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
async function look(map, permits, { code = '0100', city = 'LOS ANGELES', ...o } = {}) {
  const calls = { map: 0, permits: 0 };
  const fetch = async (url, init) => {
    const u = decodeURIComponent(String(url));
    if (u.includes('overpass')) { calls.map++; return map(init); }
    if (u.includes('data.lacity.org')) { calls.permits++; return permits(u, init); }
    if (u.includes('CA_Transit_Stops')) return json({ features: [{ attributes: { stop_name: 'EXAMPLE', agency: 'Example Transit' }, geometry: { x: mid[0], y: mid[1] + 0.001 } }] });
    if (u.includes('CAMS_Locator')) return json(fx('synthetic-cams-sfr.json'));
    if (u.includes('LACounty_Parcel')) { const j = JSON.parse(fx('synthetic-assessor-sfr.json')); for (const x of j.features) Object.assign(x.attributes, { UseCode: code, TaxRateCity: city, Roll_Year: '2026' }); return json(j); }
    if (u.includes('LARIAC')) return json(fx('synthetic-lariac-sfr.json'));
    return json({}, 404);
  };
  const c = await runCountyPath('4321 Example Ave, Los Angeles, CA 90099', { fetch, now: NOW, ...o });
  assert.equal(c.kind, 'ok');
  return { c, calls };
}
const settled = async (...a) => { const r = await look(...a); return { ...r, pool: (await settleProfile(r.c)).attributes.pool_present }; };
const slow = (f, ms) => () => new Promise((r) => setTimeout(() => r(f()), ms));
const HIT = () => json([permit()]), NONE = () => json([]);

test('the map does not answer: the permit shows the pool, without waiting for the map', async () => {
  const { c } = await look(never, HIT, { extrasCapMs: 3000 }), t = Date.now();
  const { attrs } = await c.pending.find((p) => p.part === 'extras').promise;
  assert.equal(attrs.pool_present.source, 'City of Los Angeles building permit, issued 2021'); assert.ok(Date.now() - t < 1500);
});

test('either source showing a pool is enough; one showing none never overrules the other', async () => {
  assert.match((await settled(EMPTY, HIT)).pool.source, /building permit, issued 2021/);
  assert.match((await settled(MAPPED, NONE)).pool.source, /OpenStreetMap/);
  assert.match((await settled(MAPPED, () => json('', 503))).pool.source, /OpenStreetMap/);
  assert.match((await settled(slow(MAPPED, 100), HIT)).pool.source, /building permit, issued 2021/);
});

test('no source shows a pool: unknown, never "no"; still "could not check" when the map did not answer', async () => {
  const a = (await settled(EMPTY, NONE)).pool, b = (await settled(REFUSED, NONE)).pool;
  assert.equal(a?.value ?? null, null); assert.notEqual(a?.note, NOT_CHECKED);
  assert.deepEqual([b.value, b.note], [null, NO_POOL_PERMIT], 'the permits did answer');
  const notAsked = (await settled(REFUSED, () => json('', 503))).pool, dead = (await settled(REFUSED, () => json([permit({ status_desc: 'Permit Expired' })]))).pool;
  for (const x of [notAsked, dead]) assert.deepEqual([x.value, x.note], [null, NOT_CHECKED]);
});

const FILLED = () => json([removal()]), REBUILT = () => json([permit({ permit_type: 'Bldg-New', work_desc: 'NEW 2-STORY SFD' })]);
test('a pool on the map with a permit after which it may be gone: never settled, the owner is asked', async () => {
  for (const [permits, said] of [[FILLED, 'pool-work'], [() => json([permit({ issue_date: '2015-01-01T00:00:00.000' }), removal()]), 'pool-work'], [REBUILT, 'building']]) {
    const p = (await settled(slow(MAPPED, 100), permits)).pool;
    assert.deepEqual([p.value, p.tag, p.note], [null, 'unavailable', POOL_ASKS[said]]);
  }
  assert.equal((await settled(MAPPED, (u) => (u.includes(POOL_PERMIT_TABLES[0]) ? FILLED() : json('', 503)))).pool.note, POOL_ASKS['pool-work'], 'an older table that fails does not hide the removal');
  assert.equal((await settled(EMPTY, FILLED)).pool?.value ?? null, null);
});
test('a mapped pool already shown is taken back when the permits answer later, in either pending part', async () => {
  for (const [map, o] of [[MAPPED, { extrasCapMs: 3000 }], [slow(MAPPED, 300), { extrasCapMs: 100, mapMs: 3000 }]]) {
    const { c } = await look(map, slow(FILLED, 600), o), late = await c.pending.find((p) => p.late).promise;
    const last = late.next ? await late.next : late;
    assert.equal(last.attrs.pool_present.note, POOL_ASKS['pool-work']);
    assert.equal((await settleProfile(c)).attributes.pool_present.value, null);
  }
});
test('"Your spaces" asks, or says what could not be checked', () => {
  const facts = (note, answers = {}) => buildSpaces({ profile: { attributes: { property_type: { value: 'single_family', tag: 'measured' }, jurisdiction: { value: { city: 'Los Angeles', state: 'CA', countyFips: '06037' }, tag: 'measured' }, bedrooms: { value: 3, tag: 'measured' }, use_code: { value: '0100', tag: 'measured' }, pool_present: { value: null, tag: 'unavailable', note } } }, answers }).facts;
  const ask = facts(POOL_ASKS['pool-work']); assert.deepEqual([ask.pool, ask.poolUnchecked, ask.poolAsk], [false, false, 'City permits record later work on the pool \u2014 is it still there?']);
  for (const pool of [true, false]) assert.equal(facts(POOL_ASKS['pool-work'], { pool }).poolAsk, null);
  assert.deepEqual([facts(NO_POOL_PERMIT).poolUnchecked, facts(NO_POOL_PERMIT).poolNote], [true, 'No pool permit on record; could not check the map']);
});

test('a permit that answers after the page stopped waiting comes through the one late part', async () => {
  const { c } = await look(EMPTY, () => new Promise((r) => setTimeout(() => r(HIT()), 500)), { extrasCapMs: 150, mapMs: 3000 });
  assert.equal((await c.pending.find((p) => p.part === 'extras').promise).attrs.pool_present.note, NOT_CHECKED);
  assert.deepEqual(c.pending.map((p) => p.part), ['buildings', 'extras', 'late-pool', 'photo']);
  assert.match((await c.pending.find((p) => p.late).promise).attrs.pool_present.source, /building permit, issued 2021/);
});

test('a pool on the map is shown while the permit tables are still being read', async () => {
  const t = Date.now(), { c } = await look(MAPPED, slow(HIT, 1500), { extrasCapMs: 3000 });
  assert.match((await c.pending.find((p) => p.part === 'extras').promise).attrs.pool_present.source, /OpenStreetMap/); assert.ok(Date.now() - t < 1200);
  assert.equal(await c.pending.find((p) => p.late).promise, null, 'shown once');
});
test('a map pool that comes after the page stopped waiting is not held back by the permits either', async () => {
  const t = Date.now(), { c } = await look(slow(MAPPED, 400), slow(HIT, 2000), { extrasCapMs: 150, mapMs: 3000 });
  assert.match((await c.pending.find((p) => p.late).promise).attrs.pool_present.source, /OpenStreetMap/); assert.ok(Date.now() - t < 1600);
});

// the older path: Nominatim, then the parcel service; the map also carries the building outlines there
const laParcel = JSON.parse(fx('../parcel/arcgis-la-parcel.json')), hit = JSON.parse(fx('../parcel/nominatim-la.json'))[0];
const MAPPED_THERE = () => json({ elements: [{ type: 'node', id: 1, lat: Number(hit.lat), lon: Number(hit.lon), tags: { leisure: 'swimming_pool' } }] });
async function older(map, permits, o = {}) {
  const parcel = structuredClone(laParcel);
  for (const x of parcel.features) Object.assign(x.attributes, { AIN: APN, UseCode: '0100', UseType: 'Residential', UseDescription: 'Single', TaxRateCity: 'LOS ANGELES' });
  const fetch = async (url, init) => {
    const u = decodeURIComponent(String(url));
    if (u.includes('nominatim')) return json([hit]);
    if (u.includes('overpass')) return map(init);
    if (u.includes('data.lacity.org')) return permits(u, init);
    if (u.includes('CA_Transit_Stops')) return json({ features: [{ attributes: { stop_name: 'EXAMPLE', agency: 'Example Transit' }, geometry: { x: Number(hit.lon), y: Number(hit.lat) } }] });
    return u.includes('LACounty_Parcel') ? json(parcel) : json({}, 404);
  };
  const c = await runOlderPath('99999 Venice Blvd, Los Angeles, CA 90034', { fetch, now: NOW, ...o });
  assert.equal(c.kind, 'ok');
  return c;
}
test('the older path gives the same answer: whichever source shows a pool first, late or not', async () => {
  const part = (c, k) => c.pending.find((p) => p.part === k).promise;
  let t = Date.now(), c = await older(MAPPED_THERE, slow(HIT, 1500));
  assert.match((await part(c, 'extras')).attrs.pool_present.source, /OpenStreetMap/); assert.ok(Date.now() - t < 1200);
  t = Date.now(); c = await older(never, HIT, { extrasCapMs: 2000 });
  assert.match((await part(c, 'extras')).attrs.pool_present.source, /issued 2021/); assert.ok(Date.now() - t < 1200, 'not held back by the map');
  c = await older(EMPTY, slow(HIT, 500), { extrasCapMs: 150 });
  assert.equal((await part(c, 'extras')).attrs.pool_present.note, NOT_CHECKED);
  assert.match((await part(c, 'late-pool')).attrs.pool_present.source, /issued 2021/);
});

test('permits are asked only inside the city, and not when the use code already shows a pool, which names its roll year', async () => {
  assert.equal((await settled(EMPTY, HIT, { city: 'PASADENA' })).calls.permits, 0);
  const r = await settled(EMPTY, HIT, { code: '0101' });
  assert.deepEqual(r.calls, { map: 0, permits: 0 }); assert.equal(r.pool.source, 'LA County Assessor use code, 2026');
  assert.equal(poolFromRecord(r.c.profile, NOW).value, true);
});

test('every page that runs the lookup says the parcel number goes to the city, and credits it', () => {
  for (const p of ['estimate/index.html', 'index.html', 'host/add-property.js']) {
    const s = readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
    assert.match(s, /parcel number (is sent|goes) to the city['\u2019]s public building-permit records/, p); assert.match(s, p === 'index.html' ? /LADBS, CC BY 4\.0, <a href=\"https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/\" rel=\"noopener\">https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/<\/a>\)/ : /LADBS, .{0,30}https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/.{0,80}CC BY 4\.0/, p); // the home page shows the licence address as its one outside link
  }
});

test('"Your spaces" names the permit as the reason for the pool', () => {
  const attributes = { property_type: { value: 'single_family', tag: 'measured' }, jurisdiction: { value: { city: 'Los Angeles', state: 'CA', countyFips: '06037' }, tag: 'measured' }, use_code: { value: '0100', tag: 'measured' }, bedrooms: { value: 3, tag: 'measured' }, pool_present: { value: true, tag: 'estimated', source: 'City of Los Angeles building permit, issued 2021' } };
  assert.equal(buildSpaces({ profile: { attributes }, answers: {} }).spaces.find((s) => s.id === 'pool').basis, 'City of Los Angeles building permit, issued 2021');
});
