// The Census Bureau geocoder for an address outside Los Angeles County that the address search does not hold. Invented addresses; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchFrom, readTyped, jsonp, censusPlace, pointWithin, nearestBuildings, CENSUS_LABEL } from '../census-address.js';
import { pointInPolygon } from '../geometry.js';

const PT = { x: -117.5, y: 33.5 }, TYPED = '300 Example Ave, Exampleton, CA 92999';
const m = (o = {}, c = {}) => { const a = { city: 'EXAMPLETON', state: 'CA', zip: '92999', ...c }; return { matchedAddress: `300 EXAMPLE AVE, ${a.city}, ${a.state}, ${a.zip}`, coordinates: PT, addressComponents: a, ...o }; };
const ans = (...addressMatches) => ({ result: { addressMatches } });
const box = (dx, dy = 0) => { const x = PT.x + dx, y = PT.y + dy; return { type: 'Polygon', coordinates: [[[x, y], [x + 0.0001, y], [x + 0.0001, y + 0.0001], [x, y + 0.0001], [x, y]]] }; };

test('one match that is the address typed is used, however the street, state or city is written', () => {
  const want = { text: '300 Example Ave, Exampleton, CA 92999', lat: PT.y, lng: PT.x, state: 'CA' };
  for (const t of [TYPED, '300 example avenue, exampleton, california 92999', '300 Example Ave, Exampleton CA', '300 Example Ave, 92999', '300 Example Ave, Exampleton, CA 92999, USA']) assert.deepEqual(matchFrom(t, ans(m())), want, t);
  assert.ok(matchFrom('300 North Example Bend, Exampleton, CA', ans(m({ matchedAddress: '300 N EXAMPLE BND, EXAMPLETON, CA, 92999' }))));
});
test('any disagreement is no match: number, street, type, direction, city, state, ZIP; none or several', () => {
  for (const t of ['302 Example Ave, Exampleton, CA 92999', '300 Sample Ave, Exampleton, CA 92999', '300 Example St, Exampleton, CA 92999', '300 Example, Exampleton, CA 92999', '300 N Example Ave, Exampleton, CA 92999',
    '300 Example Ave, Otherton, CA 92999', '300 Example Ave, Exampleton, NV 92999', '300 Example Ave, Exampleton, CA 92998']) assert.equal(matchFrom(t, ans(m())), null, t);
  assert.equal(matchFrom(TYPED, ans()), null); assert.equal(matchFrom(TYPED, ans(m(), m())), null);
});
test('an answer of another shape is never used', () => {
  for (const a of [null, 'x', 7, [], {}, { result: null }, { result: { addressMatches: { 0: m(), length: 1 } } }, ans(null), ans(m({ coordinates: { x: '-117.5', y: '33.5' } })), ans(m({ coordinates: { x: NaN, y: 33.5 } })), ans(m({ coordinates: { x: 2, y: 48 } })),
    ans(m({ coordinates: null })), ans(m({ matchedAddress: 'x'.repeat(5000) })), ans(m({ matchedAddress: '300 EXAMPLE AVE<b>, EXAMPLETON, CA, 92999' })), ans(m({}, { city: '<b>' })), ans(m({}, { zip: 92999 })), ans(m({ addressComponents: undefined })),
    ans(m({ matchedAddress: '300 EXAMPLE AVE, OTHERTON, CA, 92999' }))]) assert.equal(matchFrom(TYPED, a), null, JSON.stringify(a)?.slice(0, 90));
});
test('text that cannot be checked against an answer is not sent', () => {
  for (const t of ['', '300 Example Ave', 'Example Ave, Exampleton, CA', '300 Example Ave, CA', '1 Example Rd, Nowhere, ZZ 00000', `300 ${'x'.repeat(300)}, Exampleton, CA`, '300 Example Ave <b>, Exampleton, CA']) assert.equal(readTyped(t), null, t);
});

/** A page of one script at a time: `serve(callback, script)` plays the host. */
function page(serve) {
  const win = {}, scripts = [], live = new Set();
  const doc = { createElement: () => { const s = { remove: () => live.delete(s) }; return s; }, head: { append: (s) => { scripts.push(s); live.add(s); setTimeout(() => serve(new URL(s.src).searchParams.get('callback'), s, win), 0); } } };
  return { win, doc, scripts, live };
}
const says = (a) => page((cb, s, win) => { win[cb](a); s.onload(); });
const clean = (p) => { assert.deepEqual(Object.keys(p.win), []); assert.equal(p.live.size, 0); };
test('the script and the function it calls are gone afterwards: answered, failed, silent or late', async () => {
  let p = says({ a: 1 }); assert.deepEqual(await jsonp('https://x.test/?a=1', p), { a: 1 }); clean(p);
  p = page((cb, s) => s.onerror()); assert.equal(await jsonp('https://x.test/?a=1', p), null); clean(p);
  p = page((cb, s) => s.onload()); assert.equal(await jsonp('https://x.test/?a=1', p), null); clean(p);
  let late; p = page((cb, s, win) => { late = () => { win[cb]({ a: 1 }); s.onload(); }; });
  assert.equal(await jsonp('https://x.test/?a=1', { ...p, timeoutMs: 20 }), null); assert.equal(p.live.size, 0);
  late(); clean(p);
  const two = [says(1), says(2)]; await Promise.all(two.map((x) => jsonp('https://x.test/?a=1', x)));
  assert.notEqual(two[0].scripts[0].src, two[1].scripts[0].src, 'a name of its own each time');
});

const place = (p, o = {}) => censusPlace(TYPED, { fetch: async () => { throw new Error('no network'); }, now: '2026-12-29T00:00:00Z', ...p, timeoutMs: 40, county: async () => ({ ok: true, state: 'CA', countyFips: '06059' }),
  outlines: async () => ({ ok: true, buildings: [{ polygon: box(0.0004), areaSqft: 2000 }, { polygon: box(0.0001), areaSqft: 1500 }, { polygon: box(0), areaSqft: 100 }] }), ...o });
test('a match brings the buildings to choose from, nearest first, with its label; one request', async () => {
  const p = says(ans(m())), r = await place(p);
  assert.deepEqual([r.label, r.match.text, r.buildings.map((b) => b.areaSqft)], [CENSUS_LABEL, '300 Example Ave, Exampleton, CA 92999', [1500, 2000]]);
  for (const b of r.buildings) assert.ok(pointInPolygon(b.at, b.polygon));
  assert.equal(p.scripts.length, 1); clean(p);
  const u = new URL(p.scripts[0].src);
  assert.deepEqual([u.origin + u.pathname, u.searchParams.get('address'), u.searchParams.get('benchmark'), u.searchParams.get('format')], ['https://geocoding.geo.census.gov/geocoder/locations/onelineaddress', TYPED, 'Public_AR_Current', 'jsonp']);
});
test('nothing is offered in Los Angeles County, in an unknown county or another state, without outlines, or with no answer', async () => {
  const ok = () => says(ans(m()));
  for (const c of [{ ok: true, state: 'CA', countyFips: '06037' }, { ok: false }, { ok: true, state: 'NV', countyFips: '32003' }]) assert.equal(await place(ok(), { county: async () => c }), null);
  assert.equal(await place(ok(), { outlines: async () => ({ ok: true, buildings: [] }) }), null);
  assert.equal(await place(ok(), { outlines: async () => ({ ok: false, reason: 'x' }) }), null);
  assert.equal(await place(page(() => {})), null);
});
test('the point used is inside a building whose centroid is not', () => {
  const [x, y] = [PT.x, PT.y], k = 0.0001, u = { type: 'Polygon', coordinates: [[[0, 0], [5, 0], [5, 5], [4, 5], [4, 1], [1, 1], [1, 5], [0, 5], [0, 0]].map(([a, b]) => [x + a * k, y + b * k])] };
  assert.ok(pointInPolygon(pointWithin(u), u)); assert.equal(pointWithin(null), null);
  assert.equal(nearestBuildings(Array.from({ length: 20 }, (_, i) => ({ polygon: box(i * k), areaSqft: 900 })), { lat: y, lng: x }).length, 8);
});
test('both pages say the address may go to the Census geocoder', () => {
  for (const f of ['index.html', 'estimate/index.html']) assert.match(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').match(/<p id="privacy-line">.*<\/p>/)[0], /do not find the exact address you typed, the address is also sent to the US Census Bureau's public geocoder\./, f);
});
