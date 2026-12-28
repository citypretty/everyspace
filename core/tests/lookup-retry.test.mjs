// The two slow lookups of the audit of 28 Dec 2026: the pool on the map (504s) and the aerial photo. Each is tried again once when the
// service is busy; a pool is only ever "found" or not known. Invented places, every request answered here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { overpassCapped, runCountyPath, settleProfile, sessionFetch } from '../../estimate/county-path.js';
import { NOT_CHECKED } from '../provenance.js';
import { naipAerial, imageBox } from '../providers/naip-aerial.js';

const NOW = '2026-12-28T12:00:00Z', EP = ['https://map.example/api'], PT = { lat: 34.05, lng: -118.24 };
const fx = (n) => readFileSync(new URL(`./fixtures/providers/${n}`, import.meta.url), 'utf8');
const json = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const silent = (init) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));

// ---- one map request -------------------------------------------------------------------------------------------------
/** Answers in turn; the last one repeats. */
const turns = (...answers) => { const calls = []; const f = async (u, init) => { calls.push(decodeURIComponent(String(u))); return answers[Math.min(calls.length, answers.length) - 1](init); }; f.calls = calls; return f; };
const ask = (f, o = {}, want = ['pools']) => overpassCapped(PT, { want, serverSeconds: 12 }, { fetch: f, now: NOW }, { endpoints: EP, retryMs: 5, ...o });
const EMPTY = () => json({ elements: [] }), BUSY = () => json('busy', 504);

test('the pool question is small: the lot only, no buildings or stops, and it reserves little on the server', async () => {
  const f = turns(EMPTY);
  assert.equal((await ask(f)).ok, true);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0], /\[timeout:12\]\[maxsize:\d+\]/); assert.match(f.calls[0], /swimming_pool/);
  assert.doesNotMatch(f.calls[0], /building|bus_stop|station|1500/);
});

test('504, then an answer: tried again once; a second 504 is the end of it', async () => {
  const good = turns(BUSY, EMPTY);
  assert.equal((await ask(good)).ok, true); assert.equal(good.calls.length, 2);
  const bad = turns(BUSY);
  assert.equal((await ask(bad)).ok, false); assert.equal(bad.calls.length, 2);
});

test('an answer that holds a runtime error is not an empty map: tried again', async () => {
  const f = turns(() => json({ elements: [], remark: 'runtime error: Query timed out' }), EMPTY);
  assert.equal((await ask(f)).ok, true); assert.equal(f.calls.length, 2);
});

test('429, 503, 403, 400 and a refused connection are never tried again', async () => {
  for (const st of [429, 503, 403, 400]) { const f = turns(() => json('', st)); assert.equal((await ask(f)).ok, false); assert.equal(f.calls.length, 1, String(st)); }
  const f = turns(() => { throw new TypeError('Failed to fetch'); });
  assert.equal((await ask(f)).ok, false); assert.equal(f.calls.length, 1);
});

test('no answer: the second try is a request of its own through the page\'s shared fetch, and the whole thing ends at the cap', async () => {
  const f = turns(silent, EMPTY);
  assert.equal((await ask(sessionFetch(f), { attemptMs: 40, capMs: 2000 })).ok, true); assert.equal(f.calls.length, 2);
  const never = turns(silent), t = Date.now();
  assert.equal((await ask(sessionFetch(never), { attemptMs: 40, capMs: 150 })).ok, false); assert.equal(never.calls.length, 2); assert.ok(Date.now() - t < 1000);
});

test('a runtime error is not kept by the page\'s shared fetch: the second try reaches the network, also when the answer is a large partial one', async () => {
  const error = { remark: 'runtime error: Query timed out in "query" at line 1 after 12 seconds.' };
  for (const elements of [[], Array.from({ length: 3000 }, (_, id) => ({ type: 'node', id, lat: 34, lon: -118 }))]) {
    const f = turns(() => json({ elements, ...error }), EMPTY);
    assert.equal((await ask(sessionFetch(f))).ok, true); assert.equal(f.calls.length, 2);
  }
});

test('another lookup is told 429 during the pause before the second try: the server is left alone', async () => {
  const f = async (u) => { const stops = decodeURIComponent(String(u)).includes('bus_stop'); f.calls.push(stops ? 'stops' : 'pool'); return json('', stops ? 429 : 504); };
  f.calls = [];
  const pool = ask(f, { retryMs: 60 });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal((await ask(f, { retryMs: 60 }, ['stops'])).ok, false);
  assert.equal((await pool).ok, false);
  assert.deepEqual(f.calls, ['pool', 'stops']);
});

// ---- the page's path -------------------------------------------------------------------------------------------------
const HOME = '4321 Example Ave, Los Angeles, CA 90099';
const ring = JSON.parse(fx('synthetic-assessor-sfr.json')).features[0].geometry.rings[0];
const mid = [0, 1].map((i) => (Math.min(...ring.map((p) => p[i])) + Math.max(...ring.map((p) => p[i]))) / 2);
const POOL = () => json({ elements: [{ type: 'node', id: 1, lat: mid[1], lon: mid[0], tags: { leisure: 'swimming_pool' } }] });
/** One synthetic house with `code` as its use code; `map` answers the map server, Caltrans has a stop unless `stops` says otherwise. */
function house(map, { code = '0100', stops = () => json({ features: [{ attributes: { stop_name: 'EXAMPLE', agency: 'Example Transit' }, geometry: { x: mid[0], y: mid[1] + 0.001 } }] }) } = {}) {
  const calls = [];
  const f = async (url, init) => {
    const u = decodeURIComponent(String(url));
    if (u.includes('overpass')) { calls.push(u); return map(init, calls.length); }
    if (u.includes('CA_Transit_Stops')) return stops();
    if (u.includes('CAMS_Locator')) return json(fx('synthetic-cams-sfr.json'));
    if (u.includes('LACounty_Parcel')) return json(fx('synthetic-assessor-sfr.json').replace(/("UseCode"\s*:\s*)"\w+"/g, `$1"${code}"`));
    if (u.includes('LARIAC')) return json(fx('synthetic-lariac-sfr.json'));
    return json({}, 404);
  };
  f.calls = calls;
  return f;
}
const look = async (f, o = {}) => { const c = await runCountyPath(HOME, { fetch: f, now: NOW, ...o }); assert.equal(c.kind, 'ok'); return c; };
const extras = async (c) => (await c.pending.find((p) => p.part === 'extras').promise).attrs;

test('a pool mapped on the lot is found, with its source, by one map request', async () => {
  const f = house(POOL), a = (await settleProfile(await look(f))).attributes;
  assert.equal(a.pool_present.value, true); assert.match(a.pool_present.source, /OpenStreetMap/);
  assert.equal(a.transit_distance_m.source, 'Caltrans California Transit Stops');
  assert.equal(f.calls.length, 1); assert.doesNotMatch(f.calls[0], /bus_stop/);
});

test('504 and then the pool: found on the second try', async () => {
  const f = house((_i, n) => (n === 1 ? BUSY() : POOL())), a = (await settleProfile(await look(f))).attributes;
  assert.equal(a.pool_present.value, true); assert.equal(f.calls.length, 2);
});

test('a map without a pool leaves the pool unknown, never "no"', async () => {
  const a = (await settleProfile(await look(house(EMPTY)))).attributes;
  assert.equal(a.pool_present?.value ?? null, null); assert.notEqual(a.pool_present?.note, NOT_CHECKED);
});

test('no answer in time: "could not check", and a late answer still fills in without anything waiting for it', async () => {
  const slow = (body) => () => new Promise((r) => setTimeout(() => r(body()), 500));
  const c = await look(house(slow(POOL)), { extrasCapMs: 150, mapMs: 3000 });
  const first = await extras(c);
  assert.equal(first.pool_present.note, NOT_CHECKED); assert.equal(first.pool_present.value, null);
  const late = c.pending.find((p) => p.late);
  assert.deepEqual(late.keys, []); assert.equal((await late.promise).attrs.pool_present.value, true);
  assert.equal((await settleProfile(c)).attributes.pool_present.value, true);
  const none = await settleProfile(await look(house(slow(EMPTY)), { extrasCapMs: 150, mapMs: 3000 }));
  assert.equal(none.attributes.pool_present?.value ?? null, null); assert.notEqual(none.attributes.pool_present?.note, NOT_CHECKED, 'the map did answer');
  const never = await settleProfile(await look(house(silent), { extrasCapMs: 100, mapMs: 200 }));
  assert.deepEqual([never.attributes.pool_present.value, never.attributes.pool_present.note], [null, NOT_CHECKED]);
});

test('a pool on the county record: the map is not asked at all; it is asked for stops only when Caltrans cannot answer', async () => {
  const f = house(EMPTY, { code: '0101' });
  assert.equal((await settleProfile(await look(f))).attributes.pool_present.source, 'LA County Assessor use code');
  assert.equal(f.calls.length, 0);
  const g = house(() => json({ elements: [{ type: 'node', id: 2, lat: mid[1] + 0.002, lon: mid[0], tags: { highway: 'bus_stop' } }] }), { code: '0101', stops: () => json({}, 500) });
  const a = (await settleProfile(await look(g))).attributes;
  assert.equal(g.calls.length, 1); assert.match(g.calls[0], /bus_stop/); assert.match(a.transit_distance_m.source, /OpenStreetMap/);
});

// ---- the photo -------------------------------------------------------------------------------------------------------
const Q = { ...PT, radiusM: 12 }, { W, H } = imageBox(Q);
/** A grey photo in the format the service answers: 4 bands and a mask, unsigned bytes. */
function npy() {
  let h = `{'descr': '|u1', 'fortran_order': False, 'shape': (5, ${H}, ${W}), }`; h = h.padEnd(117, ' ') + '\n';
  const out = new Uint8Array(10 + h.length + 5 * W * H).fill(255);
  out.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, h.length & 255, h.length >> 8]); out.set(new TextEncoder().encode(h), 10);
  return new Response(out, { status: 200 });
}
const CATALOGUE = () => json({ features: [{ id: 'example_item', bbox: [-119, 33, -118, 35], properties: { gsd: 0.6, datetime: '2024-05-01T00:00:00Z', 'naip:year': '2024' } }] });
const photo = (f, o = {}) => naipAerial.lookup(Q, { fetch: f, now: NOW, retryMs: 5, ...o });

test('photo: read at once; 504 for the catalogue or the picture is tried again once', async () => {
  for (const [answers, n] of [[[CATALOGUE, npy], 2], [[CATALOGUE, BUSY, npy], 3], [[BUSY, CATALOGUE, npy], 3]]) {
    const f = turns(...answers), r = await photo(f);
    assert.equal(r.ok, true, r.reason); assert.equal(r.date, '2024-05-01'); assert.equal(f.calls.length, n); assert.equal(r.counts.requests, n);
  }
});

test('photo: a second 504, a 429 or no answer is no photo, with nothing made up', async () => {
  const busy = turns(CATALOGUE, BUSY), r = await photo(busy);
  assert.deepEqual([r.ok, r.code, busy.calls.length], [false, 'server_error', 3]);
  const limited = turns(CATALOGUE, () => json('', 429)); assert.equal((await photo(limited)).code, 'rate_limited'); assert.equal(limited.calls.length, 2);
  const hung = turns(CATALOGUE, silent); assert.equal((await photo(hung, { timeoutMs: 40 })).ok, false); assert.equal(hung.calls.length, 2);
});
