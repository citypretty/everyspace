// Type an address and nothing else: comma-less addresses, suggestions instead of a guess, facts from the assessor record, and a photo nothing
// waits for. SYNTHETIC: eight invented homes whose records have the shapes met in the lookup audit of 28 Dec 2026; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTyped, withCommas } from '../property-identity.js';
import { resolveTyped, findLoose, sameWords, MAX_SUGGESTIONS } from '../loose-address.js';
import { scanProperty } from '../../estimate/quick-scan.js';
import { runCountyPath, sessionFetch, mergeProfile, settleProfile } from '../../estimate/county-path.js';
import { BUILDING_FACTS } from '../../estimate/unit-adapter.js';
import { buildSpaces } from '../spaces.js';
import { cityConflict } from '../place-check.js';

const NOW = '2026-12-28T12:00:00.000Z';
const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const SFR = fx('providers/synthetic-assessor-sfr.json').features[0];
const EMPTY = Object.fromEntries([1, 2, 3, 4, 5].flatMap((i) => ['DesignType', 'YearBuilt', 'EffectiveYear', 'Units', 'Bedrooms', 'Bathrooms', 'SQFTmain'].map((k) => [`${k}${i}`, null])));
/** one improvement slot: units, beds, baths, square feet, year, effective year */
const slot = (i, u, b, ba, sf, y, e = y) => ({ [`Units${i}`]: u, [`Bedrooms${i}`]: b, [`Bathrooms${i}`]: ba, [`SQFTmain${i}`]: sf, [`YearBuilt${i}`]: String(y), [`EffectiveYear${i}`]: String(e) });
const USE = { '0100': 'Single', '0200': 'Two Units', '0300': 'Three Units (Any Combination)', '0400': 'Four Units (Any Combination)', '0500': 'Five or more apartments' };
const home = (n, code, ...slots) => ({ attributes: { ...SFR.attributes, ...EMPTY, AIN: `99980000${n}0`, APN: `9998-000-0${n}0`, SitusHouseNo: `${n}100`, SitusDirection: ' ', SitusUnit: ' ', SitusStreet: 'EXAMPLE AVE', SitusAddress: `${n}100 EXAMPLE AVE`,
  SitusCity: 'LOS ANGELES CA', TaxRateCity: 'LOS ANGELES', SitusZIP: '90099', SitusFullAddress: `${n}100 EXAMPLE AVE LOS ANGELES CA 90099`, UseCode: code, UseType: 'Residential', UseDescription: USE[code], LegalDescription: null, ...Object.assign({}, ...slots) }, geometry: SFR.geometry });
const HOMES = {
  1: home(1, '0300', slot(1, 2, 2, 2, 1147, 1940), slot(2, 1, 2, 1, 943, 1914, 1920)),
  2: home(2, '0100', slot(1, 1, 3, 2, 1577, 1947, 1968)),
  3: home(3, '0200', slot(1, 2, 3, 2, 1630, 1952)),
  4: home(4, '0400', slot(1, 2, 6, 6, 2800, 2011), slot(2, 2, 6, 6, 2660, 2011)),
  5: home(5, '0200', slot(1, 2, 4, 3, 2011, 1953, 1960)),
  // 6: no record at all
  7: home(7, '0100', slot(1, 1, 3, 1, 847, 1952, 1961)),
  8: home(8, '0500', slot(1, 34, 40, 54, 31850, 1965)),
};
const cand = (address, score = 100) => ({ address, score, location: { x: -118.31, y: 34.05 }, attributes: {} });

/** The county services for these homes. `cams` answers the address locator; `photo` the photo service. */
function world({ homes = HOMES, cams = () => [], photo = () => json({}, 404) } = {}) {
  const calls = [];
  const f = async (url, init) => {
    const d = decodeURIComponent(String(url)).replace(/\+/g, ' '); calls.push(d);
    if (d.includes('CAMS_Locator')) return json({ candidates: cams(new URL(url).searchParams.get('Single Line Input')) });
    if (d.includes('LACounty_Parcel')) {
      const p = new URL(url).searchParams, w = p.get('where') ?? '', all = Object.values(homes);
      const no = /SitusHouseNo='(\d+)'/.exec(w)?.[1], ain = /AIN='(\d+)'/.exec(w)?.[1], st = /SitusStreet LIKE '([^%']+)%'/.exec(w)?.[1];
      const zip = /SitusZIP LIKE '(\d+)%'/.exec(w)?.[1], city = /SitusCity LIKE '([^%']+)%'/.exec(w)?.[1];
      const hits = !w || w === '1=1' ? [] : all.filter(({ attributes: a }) => (!no || a.SitusHouseNo === no) && (!ain || a.AIN === ain) && (!st || a.SitusStreet.startsWith(st)) && (!zip || a.SitusZIP.startsWith(zip)) && (!city || a.SitusCity.startsWith(city)));
      return json(p.get('returnCountOnly') === 'true' ? { count: hits.length } : { geometryType: 'esriGeometryPolygon', spatialReference: { wkid: 4326 }, features: hits });
    }
    if (d.includes('LARIAC')) return json(fx('providers/synthetic-lariac-sfr.json'));
    if (d.includes('overpass')) return json(fx('parcel/overpass-no-features.json'));
    if (d.includes('nominatim')) return json([]);
    if (d.includes('planetarycomputer')) return photo(d, init);
    return json({}, 404);
  };
  f.calls = calls;
  return f;
}
const deps = (fetch) => ({ fetch, now: NOW, timeoutMs: 8000 });

// ---------------------------------------------------------------- A: the address
test('an address without commas gets them, its own words kept; nothing is guessed and no word is dropped', () => {
  for (const [typed, want] of [
    ['100 Sample Ave Los Angeles', '100 Sample Ave, Los Angeles'], ['100 n sample ave los angeles', '100 n sample ave, los angeles'],
    ['100 Sample Ave Los Angeles CA 90001', '100 Sample Ave, Los Angeles, CA 90001'], ['100 Sample Ave 90001', '100 Sample Ave, 90001'],
    ['100 Sample Ave Los Angeles, CA 90001', '100 Sample Ave, Los Angeles, CA 90001'], ['100 Sample Ave LA', '100 Sample Ave, Los Angeles'],
    ['100 Main St West Hollywood', '100 Main St, West Hollywood'], ['100 Sample Ave LA 70001', '100 Sample Ave, LA 70001'],
  ]) assert.equal(withCommas(typed), want, typed);
  for (const typed of ['100 Sample Ave, Los Angeles, CA 90001', '100 Sample Ave', '100 Broadway Los Angeles', '100 Sample Ave 2 Los Angeles', '100 Sample Ave rear', '100 Main St N Pasadena', '100 Sample Ave CA', 'Sample Ave Los Angeles', '', null]) assert.equal(withCommas(typed), null, String(typed));
  assert.equal(parseTyped('100 Sample Ave Apt 4 Los Angeles').unit, '4');
});

test('comma-less addresses open their own parcel, and the city check reads the city from the text handed on', async () => {
  for (const typed of ['2100 Example Ave Los Angeles', '2100 example avenue los angeles ca 90099', '2100 Example Ave 90099', '2100 Example Ave LA']) {
    const r = await resolveTyped({ address: typed }, deps(world()));
    assert.equal(r.id.status, 'matched', typed); assert.equal(r.id.property.parcelId, '9998000020');
  }
  const r = await resolveTyped({ address: '2100 Example Ave Pasadena' }, deps(world()));
  assert.notEqual(r.id.status, 'matched'); assert.equal(r.address, '2100 Example Ave, Pasadena');
  assert.ok(cityConflict(r.address, '2100 Example Ave, Los Angeles, CA 90099', { sameStreet: true }), 'another city is noticed on the path without the parcel record too');
});

test('text that cannot be split: the locator is asked for the whole line; only the very words typed are used without asking', async () => {
  const homes = { 2: { ...HOMES[2], attributes: { ...HOMES[2].attributes, SitusStreet: 'BROADWAY' } } };
  const cams = () => [cand('2100 Broadway, Los Angeles, CA, 90099')];
  const r = await resolveTyped({ address: '2100 Broadway Los Angeles' }, deps(world({ homes, cams })));
  assert.equal(r.id.status, 'matched'); assert.equal(r.address, '2100 Broadway, Los Angeles, CA 90099');
});

test('wrong house: a near answer is a suggestion to confirm, never opened; the number typed comes first', async () => {
  const cams = () => [cand('2102 Example Avenue, Los Angeles, CA, 90099', 97), cand('2100 South Example Avenue, Los Angeles, CA, 90099', 95), cand('Example Avenue, Los Angeles', 99), cand('2100 Example Place, Los Angeles, CA, 90099', 60)];
  const r = await resolveTyped({ address: '2100 Exampel Ave Los Angeles' }, deps(world({ cams })));
  assert.equal(r.id.status, 'needs_confirmation'); assert.equal(r.id.code, 'address_suggestions'); assert.equal(r.id.property, null);
  assert.deepEqual(r.id.candidates.map((c) => c.siteAddress), ['2100 South Example Avenue, Los Angeles, CA 90099', '2102 Example Avenue, Los Angeles, CA 90099']);
  assert.ok(r.id.candidates.every((c) => c.parcelId === null));
  // the host's quick scan opens nothing either, and names them
  const q = await scanProperty('2100 Exampel Ave Los Angeles', { fetch: world({ cams }), now: NOW });
  assert.equal(q.identity.status, 'needs_confirmation'); assert.match(q.identity.reason, /Did you mean 2100 South Example Avenue/);
  assert.ok(!q.ok, 'no property opened');
});

test('same words means every word: a direction, street type, city or ZIP that differs is not the address typed', () => {
  assert.ok(sameWords('100 n sample ave los angeles', '100 North Sample Avenue, Los Angeles, CA 90001'));
  for (const [t, f] of [['100 Sample Ave Los Angeles', '100 N Sample Ave, Los Angeles, CA 90001'], ['100 Sample Ave Los Angeles', '100 Sample St, Los Angeles, CA 90001'], ['100 Sample Ave Los Angeles', '100 Sample Ave, Pasadena, CA 90001'], ['100 Sample Ave Los Angeles 90002', '100 Sample Ave, Los Angeles, CA 90001'], ['100 Sample Ave', '100 Sample Ave, Los Angeles, CA 90001']]) assert.ok(!sameWords(t, f), `${t} / ${f}`);
});

test('two answers with the same words are both shown; the list is short; a locator that is down changes nothing; odd text is not sent', async () => {
  const two = await findLoose('100 Sample Ave Los Angeles', deps(world({ cams: () => [cand('100 Sample Ave, Los Angeles, CA, 90001'), cand('100 Sample Ave, Los Angeles, CA, 90002')] })));
  assert.equal(two.exact, null); assert.equal(two.suggestions.length, 2);
  const many = await findLoose('100 Sampel Ave Los Angeles', deps(world({ cams: () => Array.from({ length: 20 }, (_, i) => cand(`${100 + i} Sample Ave, Los Angeles, CA, 90001`)) })));
  assert.equal(many.suggestions.length, MAX_SUGGESTIONS);
  const down = await resolveTyped({ address: '100 Broadway Los Angeles' }, deps(async (u) => (String(u).includes('CAMS') ? json({}, 500) : json({ features: [] }))));
  assert.equal(down.id.status, 'not_found'); assert.notEqual(down.id.code, 'address_suggestions');
  const w = world(); assert.deepEqual(await findLoose('100 <b>Sample</b>', deps(w)), { exact: null, suggestions: [] }); assert.deepEqual(await findLoose('my house', deps(w)), { exact: null, suggestions: [] });
  assert.equal(w.calls.length, 0);
});

// ---------------------------------------------------------------- B: the record's facts
const APP = readFileSync(new URL('../../estimate/app.js', import.meta.url), 'utf8');
const FACT_ORDER = [.../const FACT_ORDER = \[([^\]]+)\]/.exec(APP)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
const known = (a) => Boolean(a) && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined;
/** the lines of the form left empty for a looked-up profile (the page's own order: factKeys in estimate/app.js) */
const blanks = (p) => {
  const building = p?.attributes?.property_type?.value === 'multi_family';
  return [...new Set([...(building ? BUILDING_FACTS : []), ...FACT_ORDER])].filter((k) => !p?.attributes?.[k]?.hidden && !known(p?.attributes?.[k]));
};
async function look(typed, w = world()) {
  const { id, address } = await resolveTyped({ address: typed }, deps(w));
  if (id.status !== 'matched') return { id, profile: null };
  const out = await runCountyPath(address, { fetch: w, now: NOW, resolved: id.property });
  return { id, out, profile: out.kind === 'ok' ? await settleProfile(out) : null };
}

test('blanks left on the eight audit homes, from the address alone', async () => {
  const left = {};
  for (let n = 1; n <= 8; n++) left[n] = blanks((await look(`${n}100 Example Ave Los Angeles`)).profile).length;
  // without the commas none of them was found before: 15 empty lines each. What is left is not on the record (parking, garage, laundry, roof, floors)
  assert.deepEqual(left, { 1: 11, 2: 5, 3: 11, 4: 11, 5: 10, 6: 15, 7: 5, 8: 13 });
});

test('34 homes on one parcel: the record fills the building lines; what it does not say stays empty', async () => {
  const { profile: p } = await look('8100 Example Ave Los Angeles');
  assert.equal(p.attributes.units.value, 34); assert.match(p.attributes.units.source, /Assessor/); assert.equal(p.attributes.living_area_sqft.value, 31850);
  for (const k of ['units_available_to_rent', 'parking_spaces', 'garage_present', 'laundry_room_present']) assert.ok(!known(p.attributes[k]), k);
});

test('the number of homes from the use description when the unit columns are empty; 0 and an unreadable use are not a number', async () => {
  const of = async (code, over) => (await look('3100 Example Ave Los Angeles', world({ homes: { 3: home(3, code, slot(1, null, 3, 2, 1630, 1952), over) } }))).profile.attributes;
  const two = (await of('0200', {})).units;
  assert.equal(two.value, 2); assert.match(two.note, /use description says "Two Units"/); assert.match(two.method, /^UseDescription "Two Units"/, 'what the page\'s note is made from');
  assert.equal((await of('0200', { Units1: 0 })).units.value, 2);
  assert.ok(!known((await of('0500', { Units1: 0 })).units), '"five or more" is not a number');
  const zero = await of('0100', { Units1: 0, Bedrooms1: 0, Bathrooms1: 0, SQFTmain1: 0, YearBuilt1: '0000', EffectiveYear1: '0000' });
  for (const k of ['bedrooms', 'bathrooms', 'living_area_sqft', 'year_built', 'remodeled_year']) assert.ok(!known(zero[k]), `${k}: 0 is not known`);
});

test('a parcel with no record opens nothing and shows no other parcel\'s facts', async () => {
  const r = await look('6100 Example Ave Los Angeles');
  assert.notEqual(r.id.status, 'matched'); assert.equal(r.id.property, null); assert.equal(r.profile, null);
});

test('what the owner typed stays on top of the record, on every later part and on a second lookup', async () => {
  const first = (await look('2100 Example Ave Los Angeles')).profile, owner = { bedrooms: { value: 5, tag: 'owner-confirmed', source: 'owner' } };
  for (const p of [first, (await look('2100 Example Ave Los Angeles')).profile]) {
    const m = mergeProfile(p, {}, owner);
    assert.equal(m.attributes.bedrooms.value, 5); assert.equal(m.attributes.bathrooms.value, 2);
  }
});

// ---------------------------------------------------------------- C: the photo
test('a photo that never answers holds back neither the outlines nor the yard, and the quick scan does not wait longer for it', async () => {
  const w = world({ photo: (_u, init) => new Promise((_, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted')))) });
  const { id, address } = await resolveTyped({ address: '2100 Example Ave Los Angeles' }, deps(w));
  const t0 = Date.now();
  const out = await runCountyPath(address, { fetch: w, now: NOW, resolved: id.property, photoMs: 900, extrasCapMs: 300 });
  const b = await out.pending.find((p) => p.part === 'buildings').promise;
  assert.ok(Date.now() - t0 < 700, `outlines after ${Date.now() - t0} ms`);
  assert.ok(b.geometry.buildings.length > 0, 'outlines are there'); assert.ok(w.calls.some((u) => u.includes('planetarycomputer')), 'the photo was asked for');
  assert.equal(await out.pending.find((p) => p.part === 'photo').promise, null);
  assert.ok(Date.now() - t0 < 2500);
});

test('the shared request may last as long as its caller asks, and that never reaches the network call', async () => {
  let aborted = 0, seen;
  const base = (_u, init) => { seen = init; return new Promise((_, rej) => init.signal.addEventListener('abort', () => { aborted = Date.now(); rej(new Error('stopped')); })); };
  const f = sessionFetch(base, { hardMs: 30 });
  let t0 = Date.now(); await assert.rejects(f('https://x.test/a')); assert.ok(aborted - t0 < 100);
  t0 = Date.now(); await assert.rejects(f('https://x.test/b', { maxMs: 200 })); assert.ok(aborted - t0 >= 180); assert.ok(!('maxMs' in seen));
});

test('a described two-unit record gives the total it gave before (447ece7 had no count and assumed 2)', async () => {
  const R = fx('spaces-recorded.json'), d = R.duplex, two = (await look('3100 Example Ave Los Angeles', world({ homes: { 3: home(3, '0200', slot(1, null, 3, 2, 1630, 1952)) } }))).profile.attributes.units;
  const total = (units) => { const r = buildSpaces({ profile: { attributes: { ...d.attributes, units } }, geometry: d.geometry, rents: d.rents, city: d.city, answers: {} }); return [r.best.total, r.best.low, r.best.high, r.withAdditions.total]; };
  const before = total({ value: null, tag: 'unavailable', source: 'LA County Assessor', confidence: 0 });
  assert.equal(two.value, 2); assert.ok(before[0] > 0); assert.deepEqual(total(two), before);
});

// ---------------------------------------------------------------- overlapping lookups
test('in lookup(), every wait is followed by the "is this still the lookup asked for?" check before anything is kept', () => {
  const body = APP.slice(APP.indexOf('async function lookup('), APP.indexOf('/** Show a found property'));
  assert.doesNotMatch(body, /\bS\.\w+ = await/, 'an answer is never written straight into the page state');
  const waits = [...body.matchAll(/\bawait /g)];
  assert.ok(waits.length >= 7);
  for (const w of waits) {
    const after = body.slice(w.index), check = after.search(/if \(run !== S\.run\) return/), write = after.search(/\b(?:S\.\w+ = |els\.|renderAll|announce\()/);
    assert.ok(check >= 0 && (write < 0 || check < write), `unchecked: ${after.slice(0, 90)}`);
  }
});
