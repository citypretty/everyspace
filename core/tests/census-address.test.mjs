// The Census Bureau geocoder for an address outside Los Angeles County that the address search does not hold. Invented addresses; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchFrom, readTyped, jsonp, frameHtml, censusPlace, pointWithin, nearestBuildings, CENSUS_LABEL } from '../census-address.js';
import { pointInPolygon } from '../geometry.js';
import { runInNewContext } from 'node:vm';
import { cityConflict } from '../place-check.js';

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
test('a street named by a letter is not the street named by the direction it stands for', () => {
  const at = (line) => ans(m({ matchedAddress: `${line}, EXAMPLETON, CA, 92999` }));
  for (const [t, line] of [['100 E St', '100 EAST ST'], ['100 East St', '100 E ST'], ['100 N Ave', '100 NORTH AVE'], ['100 NE St', '100 NORTHEAST ST']]) assert.equal(matchFrom(`${t}, Exampleton, CA 92999`, at(line)), null, t);
  for (const [t, line] of [['100 E St', '100 E ST'], ['100 East St', '100 EAST ST'], ['100 East Example St', '100 E EXAMPLE ST'], ['100 Northeast Example St', '100 NE EXAMPLE ST'], ["100 O'Example Hill Rd", '100 OEXAMPLE HL RD']]) assert.ok(matchFrom(`${t}, Exampleton, CA 92999`, at(line)), t);
});
test('Saint, Fort and Mount are the same city written short, for the match and for the check after a building is picked', () => {
  for (const [typed, city] of [['Saint Exampleton', 'ST EXAMPLETON'], ['Fort Exampleton', 'FT EXAMPLETON'], ['Mount Exampleton', 'MT EXAMPLETON'], ['St. Exampleton', 'SAINT EXAMPLETON']]) {
    const t = `300 Example Ave, ${typed}, CA 92999`, got = matchFrom(t, ans(m({}, { city })));
    assert.ok(got, typed); assert.equal(cityConflict(t, got.text), null, typed);
  }
  assert.ok(cityConflict('300 Example Ave, Fort Exampleton, CA 92999', '300 Example Ave, St Exampleton, CA 92999'));
  assert.ok(cityConflict('300 Example Ave, Exampleton, CA 92999', '300 Example Ave, Ft Exampleton, CA 92999'));
});
test('an answer of another shape is never used', () => {
  for (const a of [null, 'x', 7, [], {}, { result: null }, { result: { addressMatches: { 0: m(), length: 1 } } }, ans(null), ans(m({ coordinates: { x: '-117.5', y: '33.5' } })), ans(m({ coordinates: { x: NaN, y: 33.5 } })), ans(m({ coordinates: { x: 2, y: 48 } })),
    ans(m({ coordinates: null })), ans(m({ matchedAddress: 'x'.repeat(5000) })), ans(m({ matchedAddress: '300 EXAMPLE AVE<b>, EXAMPLETON, CA, 92999' })), ans(m({}, { city: '<b>' })), ans(m({}, { zip: 92999 })), ans(m({ addressComponents: undefined })),
    ans(m({ matchedAddress: '300 EXAMPLE AVE, OTHERTON, CA, 92999' }))]) assert.equal(matchFrom(TYPED, a), null, JSON.stringify(a)?.slice(0, 90));
});
test('text that cannot be checked against an answer is not sent', () => {
  for (const t of ['', '300 Example Ave', 'Example Ave, Exampleton, CA', '300 Example Ave, CA', '1 Example Rd, Nowhere, ZZ 00000', `300 ${'x'.repeat(300)}, Exampleton, CA`, '300 Example Ave <b>, Exampleton, CA']) assert.equal(readTyped(t), null, t);
});

/** A page that only takes frames: `serve(say, frame, win)` plays the frame, `say(data, from)` is a message heard by the page (from that frame unless told otherwise). */
function page(serve) {
  const heard = new Set(), frames = [], live = new Set();
  const win = { addEventListener: (type, f) => { assert.equal(type, 'message'); heard.add(f); }, removeEventListener: (_, f) => heard.delete(f) };
  const doc = { createElement: (tag) => { assert.equal(tag, 'iframe', 'no script is ever made in the page'); const f = { attrs: {}, contentWindow: {}, setAttribute: (k, v) => { f.attrs[k] = v; }, remove: () => live.delete(f) }; return f; },
    body: { append: (f) => { frames.push(f); live.add(f); const say = (data, from = {}) => { for (const h of [...heard]) h({ source: f.contentWindow, origin: 'null', data: JSON.stringify(data), ...from }); /* as the relay sends it */ }; setTimeout(() => serve(say, f, win), 0); } } };
  return { win, doc, frames, live, heard };
}
const says = (a) => page((say) => say(a));
const clean = (p) => { assert.equal(p.heard.size, 0); assert.equal(p.live.size, 0); };
const URL_ = 'https://x.test/?a=1';
/** The Census URL written into a frame's document. */
const asked = (f) => new URL(/https:[^"\\]+\?[^"\\]+/.exec(f.srcdoc)[0]);
test('the host\'s script runs only in a sandboxed frame without the page\'s origin; the frame is given its URL and nothing else', async () => {
  const p = says({ a: 1 }); assert.deepEqual(await jsonp(URL_, p), { a: 1 }); clean(p);
  const [f] = p.frames; assert.equal(p.frames.length, 1);
  const allowed = f.attrs.sandbox.split(/\s+/); assert.ok(allowed.includes('allow-scripts')); assert.ok(!allowed.includes('allow-same-origin')); assert.equal(f.attrs.sandbox, 'allow-scripts');
  assert.equal(f.attrs.referrerpolicy, 'no-referrer'); assert.equal(f.hidden, true); assert.equal(f.src, undefined);
  assert.equal(f.srcdoc, frameHtml(URL_)); assert.equal(asked(f).href, `${URL_}&callback=censusAnswer`);
});
test('a URL cannot end the script it is written into', () => {
  const bad = `https://x.test/?a=</script><img src=x>"'\u2028<!--`, html = frameHtml(bad);
  assert.equal(html.match(/<\/script>/g).length, 1); assert.doesNotMatch(html, /<img|<!--|\u2028/);
  const inner = JSON.parse(/f\.srcdoc = (".*");/.exec(html)[1]);
  assert.equal(inner.match(/<\/script>/g).length, 1); assert.doesNotMatch(inner, /<img|<!--|\u2028/);
  assert.equal(JSON.parse(/s\.src = (".*");/.exec(inner)[1]), `${bad}&callback=censusAnswer`);
});
test('the frame and the listener are gone afterwards: answered, failed, silent, late or given up', async () => {
  let p = says(null); assert.equal(await jsonp(URL_, p), null); clean(p);
  let late; p = page((say) => { late = () => say({ a: 1 }); });
  assert.equal(await jsonp(URL_, { ...p, timeoutMs: 20 }), null); clean(p);
  late(); clean(p);
  const c = new AbortController(); p = page((say) => { late = () => say({ a: 1 }); c.abort(); });
  assert.equal(await jsonp(URL_, { ...p, signal: c.signal }), null); clean(p); late(); clean(p);
  p = says(1); assert.equal(await jsonp(URL_, { ...p, signal: c.signal }), null); assert.equal(p.frames.length, 0, 'given up before it began');
});
test('only the first message of that very frame is heard', async () => {
  let p = page((say) => { say('window', { source: {} }); say('none', { source: null }); say('origin', { origin: 'https://x.test' }); say({ a: 1 }); say({ a: 2 }); });
  assert.deepEqual(await jsonp(URL_, p), { a: 1 }); clean(p);
  p = page((say) => { say('window', { source: {} }); say('origin', { origin: 'https://x.test' }); });
  assert.equal(await jsonp(URL_, { ...p, timeoutMs: 30 }), null, 'nothing else ends the wait'); clean(p);
  const two = [says(1), says(2)]; assert.deepEqual(await Promise.all(two.map((x) => jsonp(URL_, x))), [1, 2]);
});

const place = (p, o = {}) => censusPlace(TYPED, { fetch: async () => { throw new Error('no network'); }, now: '2026-12-29T00:00:00Z', ...p, timeoutMs: 40, county: async () => ({ ok: true, state: 'CA', countyFips: '06059' }),
  outlines: async () => ({ ok: true, buildings: [{ polygon: box(0.0004), areaSqft: 2000 }, { polygon: box(0.0001), areaSqft: 1500 }, { polygon: box(0), areaSqft: 100 }] }), ...o });
test('a match brings the buildings to choose from, nearest first, with its label; one request', async () => {
  const p = says(ans(m())), r = await place(p);
  assert.deepEqual([r.label, r.match.text, r.buildings.map((b) => b.areaSqft)], [CENSUS_LABEL, '300 Example Ave, Exampleton, CA 92999', [1500, 2000]]);
  for (const b of r.buildings) assert.ok(pointInPolygon(b.at, b.polygon));
  assert.equal(p.frames.length, 1); clean(p);
  const u = asked(p.frames[0]);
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

test('the page takes only a string of JSON no longer than 64 KB; anything else is no answer, and still ends the wait', async () => {
  const cyclic = {}; cyclic.self = cyclic;
  for (const data of [{ a: 1 }, cyclic, 7, undefined, 'censusAnswer(1)', '{"a":', JSON.stringify('x'.repeat(64 * 1024))]) {
    const p = page((say) => { say(0, { data }); say({ a: 2 }); });
    assert.equal(await jsonp(URL_, p), null, String(data).slice(0, 40)); clean(p);
  }
  const longest = 'x'.repeat(64 * 1024 - 2);
  assert.equal(await jsonp(URL_, says(longest)), longest);
});
/** The script of a frame's document. */
const script = (html) => /<script>([\s\S]*)<\/script>/.exec(html)[1];
test('both frames send on only a string, and the outer one refuses more than 64 KB', () => {
  const sent = [], parent = { postMessage: (v) => sent.push(v) }, child = {};
  let hear;
  const frame = { contentWindow: child, setAttribute: () => {} };
  runInNewContext(script(frameHtml(URL_)), { parent, addEventListener: (_, f) => { hear = f; }, document: { createElement: () => frame, body: { append: () => {} } } });
  const cyclic = {}; cyclic.self = cyclic;
  for (const data of ['{"a":1}', 'x'.repeat(64 * 1024), 'x'.repeat(64 * 1024 + 1), cyclic, { huge: [] }, null]) hear({ source: child, data });
  hear({ source: {}, data: '"other"' });
  assert.deepEqual(sent, ['{"a":1}', 'x'.repeat(64 * 1024), 'null', 'null', 'null', 'null']);
  sent.length = 0;
  const inner = { parent, document: { createElement: () => ({}), head: { append: () => {} } } };
  runInNewContext(script(JSON.parse(/f\.srcdoc = (".*");/.exec(frameHtml(URL_))[1])), inner);
  inner.censusAnswer({ a: 1 }); inner.censusAnswer(cyclic); inner.censusAnswer(undefined);
  assert.deepEqual(sent, ['{"a":1}', 'null', 'null']);
});
test('a ZIP typed without a city: the city in the answer is shown only when it reads as a name', () => {
  const t = '300 Example Ave, 92999';
  for (const city of ['EXAMPLETON 9', 'EXAMPLE2TON', 'E'.repeat(41), 'EXAMPLETON/OTHERTON', 'EXAMPLETON & CO']) assert.equal(matchFrom(t, ans(m({}, { city }))), null, city);
  for (const city of ["O'EXAMPLE", 'ST. EXAMPLE-ON-SEA', 'E'.repeat(40)]) assert.ok(matchFrom(t, ans(m({}, { city }))), city);
});
