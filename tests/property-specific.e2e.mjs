// Property-specific estimates e2e (Chromium via Playwright): the feasibility switch (?feasible=1), the switches kept in the address bar,
// the parcel-number hand-in (?parcel=), "outside the area on file" questions, one unit versus a whole building.
// The lookup is a test double (synthetic records shaped like what the LA County services returned for the baseline addresses on
// 2026-12-19: a house, a 3-unit and a 4-unit lot in Los Angeles, a 34-unit building in Pasadena); the real core does everything else.
// Every external host is mocked or ABORTED (an aborted request fails the run).
// Run: node tests/property-specific.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';
import { apartments, typedAt } from './support/apartments-world.mjs';
import { buildPropertyProfile, SHARED_WHY } from '../core/property-profile.js';
import { createDefaultRegistry } from '../core/providers/registry.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- the lookup double: synthetic records (no raw service response is stored) ------------------------------------------------
// What the real core does with a parcel's record once the owner says they own one unit: the fields it withholds as shared. Read from the
// real core run on the synthetic apartment record, never typed here.
const condoRun = await buildPropertyProfile({ address: typedAt(), ownerPropertyType: 'condo' }, { fetch: apartments(), now: '2026-12-19T00:00:00.000Z', registry: await createDefaultRegistry() });
const CONDO_SHARED = Object.fromEntries(Object.entries(condoRun.fields).filter(([, a]) => a.value === null && a.note === SHARED_WHY));
for (const k of ['lot_sqft', 'front_yard_sqft', 'back_yard_sqft', 'side_yard_sqft', 'driveway_area_sqft', 'building_footprint_sqft']) assert.ok(CONDO_SHARED[k], `the real core withholds ${k} from one unit`);
const PP_STUB = `export * from './property-profile.js?real';
const src = { source: 'Test records', confidence: 0.8, retrieved_at: '2026-12-19T00:00:00.000Z' };
const m = (value) => ({ value, tag: 'measured', ...src });
const e = (value) => ({ value, tag: 'estimated', ...src, confidence: 0.4 });
const rect = (lng, lat) => ({ type: 'Polygon', coordinates: [[[lng, lat], [lng + 0.0006, lat], [lng + 0.0006, lat + 0.0004], [lng, lat + 0.0004], [lng, lat]]] });
const LA = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' };
const PLACES = [
  { match: '200 sample', address: '200 Sample Ave, Los Angeles, CA 90066', lat: 34.01, lng: -118.43, apn: '9990001001', j: LA,
    f: { property_type: e('single_family'), units: m(1), beds: m(3), baths: m(2), house_sqft: m(1577), lot_sqft: m(7332), front_yard_sqft: e(1600), back_yard_sqft: e(2111), side_yard_sqft: e(692), driveway_area_sqft: e(187), building_footprint_sqft: m(1899), year_built: m(1950) } },
  { match: '400 n example', address: '400 N Example Ave, Los Angeles, CA 90027', lat: 34.09, lng: -118.30, apn: '9990002002', j: LA,
    f: { property_type: e('multi_family'), units: m(3), beds: m(4), baths: m(3), house_sqft: m(2090), lot_sqft: m(6791), front_yard_sqft: e(1500), back_yard_sqft: e(1978), side_yard_sqft: e(599), building_footprint_sqft: m(1429), year_built: m(1922) } },
  // a building record that itself names a unit
  { match: '410 n example', address: '410 N Example Ave, Los Angeles, CA 90027', lat: 34.09, lng: -118.30, apn: '9990002012', j: LA,
    f: { property_type: e('multi_family'), units: m(3), unit_label: m('2'), beds: m(4), baths: m(3), house_sqft: m(2090), lot_sqft: m(6791), year_built: m(1922) } },
  { match: '500 w sample', address: '500 W Sample Blvd, Los Angeles, CA 90018', lat: 34.03, lng: -118.32, apn: '9990003003', j: LA,
    f: { property_type: e('multi_family'), units: m(4), beds: m(12), baths: m(4), house_sqft: m(5460), lot_sqft: m(6036), front_yard_sqft: e(900), back_yard_sqft: e(1632), side_yard_sqft: e(337), building_footprint_sqft: m(1621), year_built: m(1910) } },
  { match: '600 s example', address: '600 S Example Ave, Pasadena, CA 91106', lat: 34.14, lng: -118.13, apn: '9990004004', j: { ...LA, city: 'Pasadena' },
    f: { property_type: e('multi_family'), units: m(34), beds: m(40), baths: m(54), house_sqft: m(31850), lot_sqft: m(26412), front_yard_sqft: e(3000), back_yard_sqft: e(2840), side_yard_sqft: e(3118), driveway_area_sqft: e(2312), building_footprint_sqft: m(14882), year_built: m(1965) } },
  // a geocoder answer in a different city from the one typed (the baseline saw Santa Ana resolve to South Gate)
  { match: '100 w example', address: '100 Example Ave, South Gate, CA 90280', lat: 33.95, lng: -118.21, apn: '9990005005', j: { ...LA, city: 'South Gate' },
    f: { property_type: e('single_family'), units: m(1), beds: m(2), baths: m(1), house_sqft: m(900), lot_sqft: m(5000), year_built: m(1940) } },
];
const CONDO_SHARED = ${JSON.stringify(CONDO_SHARED)};
export async function buildPropertyProfile(query, ctx) {
  const q = typeof query === 'string' ? { address: query } : query;
  (window.__psCalls ??= []).push(JSON.parse(JSON.stringify(q)));
  // a parcel number given with the query opens exactly that parcel, as the LA County assessor provider does
  const ain = String(q.apn ?? '').replace(/-/g, '');
  const p = ain ? PLACES.find((x) => x.apn === ain) : PLACES.find((x) => String(q.address ?? '').toLowerCase().startsWith(x.match));
  if (!p) return { fields: { address: { value: null, tag: 'unavailable', ...src } }, details: {} };
  const owner = q.ownerPropertyType ?? null;
  const fields = { address: m(p.address), lat: m(p.lat), lng: m(p.lng), apn: m(p.apn), ...p.f,
    // a typed unit the record does not name is kept as the owner's own words, as core/property-profile.js does
    ...(q.unit && !p.f.unit_label ? { unit_label: { ...m(String(q.unit)), tag: 'owner-confirmed', source: 'Owner (typed with the address)' } } : {}), ...(owner ? { property_type: { value: owner, tag: 'owner-confirmed', ...src } } : {}),
    ...((owner ?? p.f.property_type.value) === 'condo' ? { ...CONDO_SHARED, complex_lot_sqft: p.f.lot_sqft } : {}) };
  const out = { fields, details: { parcel_boundary: rect(p.lng - 0.0003, p.lat - 0.0002), jurisdiction: p.j, buildings: [], parcel: { apn: p.apn, situs: p.address.toUpperCase().replace(/,/g, ''), raw: { AIN: p.apn, TaxRateCity: p.j.city.toUpperCase() } } } }; // raw: the record's tax-rate city, as core/providers/la-assessor.js keeps it
  try { ctx.onPartial?.(out, { stage: 'address' }); ctx.onPartial?.(out, { stage: 'final' }); } catch {}
  return out;
}
`;
const STUBS = { '/core/property-profile.js': PP_STUB };

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.join(ROOT, p);
  if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

const browser = await launchBrowser();
const failures = [];
let passed = 0;
// The real aggregate file (Inside Airbnb listed asking prices) is not in the repository: a scenario that opts in serves the INVENTED fixture at that
// path ({ asking: true }); otherwise the path is a 404, as in a published build. Every request for it is recorded.
const FICTIONAL_ASKING = fs.readFileSync(path.join(ROOT, 'core/tests/fixtures/asking-prices-fictional.js'), 'utf8').replace("'./feature-values-fictional.js'", "'./feature-values-la.js'");
const FICTIONAL_FEATURES = fs.readFileSync(path.join(ROOT, 'core/tests/fixtures/feature-values-fictional.js'), 'utf8').replace("'../../airbnb-amenities.js'", "'../airbnb-amenities.js'");
async function scenario(name, fn, { viewport = { width: 1280, height: 900 }, asking = false } = {}) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  const rec = { external: [], pageErrors: [], consoleErrors: [], askingRequests: [] };
  page.on('pageerror', (e) => rec.pageErrors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') rec.consoleErrors.push(m.text()); });
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(ORIGIN)) {
      const u = new URL(url);
      if (/asking-prices|feature-values/.test(u.pathname)) {
        rec.askingRequests.push(u.pathname);
        if (asking && u.pathname === '/core/data/asking-prices-la.js') return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: FICTIONAL_ASKING });
        if (asking && u.pathname === '/core/data/feature-values-la.js') return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: FICTIONAL_FEATURES });
      }
      if (STUBS[u.pathname] && !u.search) return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: STUBS[u.pathname] });
      return route.continue();
    }
    if (url.startsWith('data:')) return route.continue();
    const h = new URL(url).hostname;
    // pictures and map extras are optional: an empty answer keeps the page quiet
    if (h === 'imagery.nationalmap.gov') return route.fulfill({ status: 404, body: '' });
    if (/^overpass\.private\.coffee$/.test(h)) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"elements":[]}' });
    rec.external.push(url);
    return route.abort('failed');
  });
  try {
    await fn(page, rec);
    assert.deepEqual(rec.pageErrors, [], 'uncaught page errors');
    assert.deepEqual(rec.consoleErrors.filter((m) => !/status of 404|Failed to load resource/.test(m)), [], 'console errors');
    assert.deepEqual(rec.external, [], 'unmocked external requests');
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(`${name}: ${e.stack ?? e}`);
    console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`);
  } finally { await ctx.close(); }
}

const PL = {
  house: { address: '200 Sample Ave, Los Angeles, CA 90066', lat: 34.01, lng: -118.43 },
  triplex: { address: '400 N Example Ave, Los Angeles, CA 90027', lat: 34.09, lng: -118.30 },
  listed: { address: '410 N Example Ave, Los Angeles, CA 90027', lat: 34.09, lng: -118.30 },
  fourplex: { address: '500 W Sample Blvd, Los Angeles, CA 90018', lat: 34.03, lng: -118.32 },
  bldg34: { address: '600 S Example Ave, Pasadena, CA 91106', lat: 34.14, lng: -118.13 },
};
const entry = (p, search = '', extra = '') => `${ORIGIN}/estimate/${search}#address=${encodeURIComponent(p.address)}&lat=${p.lat}&lng=${p.lng}&precision=rooftop&source=Photon${extra}`;
const settled = (page) => page.waitForFunction(() => document.getElementById('progress').hidden && document.getElementById('facts'), null, { timeout: 15000 });
async function toEarn(page) { await settled(page); await page.click('#next-earn'); await page.waitForSelector('#earn-headline'); }
/** A parcel with 2+ homes: until the owner says "whole property or one unit" (defect D5), the figures are the whole lot's and say so. */
async function toEarnWhole(page) {
  await settled(page); await page.click('#next-earn'); await page.waitForSelector('#scope-ask');
  await page.waitForSelector('#earn-headline');
  assert.match(await page.locator('#scope-ask').innerText(), /For the whole lot — tell us which part is yours to narrow it/);
  assert.equal(await page.locator('#earn-handoff').count(), 0, 'whole-lot figures are not carried off as the owner\'s');
  await page.click('#scope-whole'); await settled(page);
  if (!(await page.locator('#earn-headline').count())) { if (await page.locator('#view-earn').isHidden()) await page.click('#next-earn'); }
  await page.waitForSelector('#earn-headline');
}
const rows = (page) => page.locator('[data-feas-row]').evaluateAll((els) => els.map((e) => ({ id: e.dataset.feasRow, feasible: e.dataset.feasible, legal: e.dataset.legal, physical: e.dataset.physical })));
const summary = async (page) => JSON.parse(await page.locator('#feas-summary-json').textContent());
const NO_EXPORT = '#copy-summary, #download-summary, #open-city-pretty, #reopen-link, #feas-summary-json, #add-to-host';
const headline = (page) => page.locator('#earn-headline').innerText().then((t) => t.replace(/\s+/g, ' ').trim());

console.log('property-specific e2e');

await scenario('several homes, not yet said which part: whole-lot totals, labelled, then the answer drops the label', async (page) => {
  await page.goto(entry(PL.triplex));
  await settled(page); await page.click('#next-earn'); await page.waitForSelector('#earn-headline');
  assert.equal(await page.locator('#h-earn').innerText(), 'What the whole lot could earn');
  assert.match(await page.locator('.earn-total #scope-ask').innerText(), /For the whole lot/);
  assert.equal(await page.locator(NO_EXPORT).count(), 0, 'nothing carries whole-lot figures off the page');
  assert.match(await page.locator('#scope-left-out').innerText(), /rent from whole homes/);
  assert.equal(await page.title(), 'What the whole lot could earn - Everyspace');
  assert.equal(await page.locator('#status').innerText(), 'Showing what the whole lot could earn.');
  await page.click('#scope-whole'); await settled(page);
  await page.waitForSelector('#earn-handoff');
  assert.equal(await page.locator('#scope-ask').count(), 0);
  assert.equal(await page.locator('#h-earn').innerText(), 'What your property could earn');
  assert.equal(await page.title(), 'What your property could earn - Everyspace');
  assert.equal((await summary(page)).ownership, 'building');
});

const typedUnit = (unit, p = PL.triplex) => entry({ ...p, address: p.address.replace(',', ` ${unit},`) });
for (const unit of ['Unit 2', 'Unit 99']) {
  await scenario(`"${unit}" typed on a triplex whose record lists no units: said as typed, whole-lot figures until the host picks`, async (page) => {
    await page.goto(typedUnit(unit));
    await settled(page); await page.click('#next-earn'); await page.waitForSelector('#earn-headline');
    assert.match(await page.locator('#scope-ask').innerText(), /For the whole lot/);
    assert.ok((await page.locator('#scope-typed-ask').innerText()).startsWith(`You typed ${unit}.`));
    assert.equal(await page.locator(NO_EXPORT).count(), 0);
    await page.click('#scope-unit'); await settled(page);
    await page.waitForSelector('#scope-typed');
    assert.ok((await page.locator('#scope-typed').innerText()).includes(`${unit}, from the address you typed`));
    assert.equal(await page.locator('#scope-ask').count(), 0);
    const s = await summary(page);
    assert.deepEqual([s.ownership, s.unit], ['condo', unit.slice(5)]);
    await page.click('#scope-change'); await settled(page);
    await page.waitForSelector('#earn-handoff');
    assert.equal(await page.locator('#scope-typed, #scope-ask').count(), 0);
    assert.equal((await summary(page)).ownership, 'building');
  });
}

await scenario('a typed unit that the record lists is pre-selected, said, and can be changed', async (page) => {
  await page.goto(typedUnit('Unit 2', PL.listed));
  await settled(page); await page.click('#next-earn'); await page.waitForSelector('#scope-typed');
  assert.match(await page.locator('#scope-typed').innerText(), /Unit 2, from the address you typed/);
  assert.equal(await page.locator('#scope-ask').count(), 0);
  await page.click('#scope-change'); await settled(page);
  await page.waitForSelector('#earn-handoff');
  assert.equal(await page.locator('#scope-typed, #scope-ask').count(), 0);
  assert.equal((await summary(page)).ownership, 'building');
});

await scenario('escape ?feasible=0: the older page (no feasibility section, no realistic net)', async (page) => {
  await page.goto(entry(PL.house, '?feasible=0'));
  await toEarn(page);
  assert.equal(await page.locator('#feasibility, #earn-feasible-net').count(), 0);
  assert.match(await headline(page), /^\$[\d,]+ to \$[\d,]+ a year$/);
});

await scenario('default page (no switch in the link): the realistic net and the feasibility section are shown', async (page) => {
  await page.goto(entry(PL.house));
  await toEarn(page);
  assert.equal(await page.locator('#feasibility').count(), 1);
  assert.match((await page.locator('#earn-feasible-net').innerText()).replace(/\s+/g, ' '), /^\$[\d,]+ to \$[\d,]+ a year, net$/);
});

await scenario('switch on, house: realistic net from feasible options only, gross shown apart, upper estimate kept, summary JSON', async (page) => {
  await page.goto(entry(PL.house));
  await toEarn(page);
  const net = (await page.locator('#earn-feasible-net').innerText()).replace(/\s+/g, ' ');
  assert.match(net, /^\$[\d,]+ to \$[\d,]+ a year, net$/, net);
  assert.match(await page.locator('#earn-gross-potential').innerText(), /Gross potential: .* Not income to count on/);
  assert.ok(await page.locator('#h-upper').count(), 'the earlier upper estimate stays, labelled');
  const r = await rows(page);
  const pr = r.find((x) => x.id === 'private_room');
  assert.deepEqual([pr.feasible, pr.legal, pr.physical], ['yes', 'allowed', 'fits'], '3 bedrooms, City of LA rules on file');
  assert.equal(r.find((x) => x.id === 'parking_spot')?.physical, 'fits', 'a 187 sq ft driveway holds the assumed 153 sq ft stall');
  for (const x of r.filter((y) => y.feasible !== 'yes')) assert.ok(await page.locator(`[data-feas-row="${x.id}"] h3 + ul li`).count() >= 1, `${x.id} says why it is left out`);
  const json = JSON.parse(await page.locator('#feas-summary-json').textContent());
  assert.equal(json.schema, 'everyspace.property-summary/1');
  assert.equal(json.parcelId, '9990001001');
  assert.equal(json.ownership, 'house');
  assert.ok(json.options.every((o) => 'feasible' in o && 'legal' in o && 'assumptions' in o && 'confidence' in o));
  assert.doesNotMatch(JSON.stringify(json), /@|listing_url|host_name/);
});

await scenario('default page: no request for the aggregate file, no Inside Airbnb or listed-price wording, prices are labelled planning defaults', async (page, rec) => {
  await page.goto(entry(PL.house));
  await toEarn(page);
  await settled(page);
  assert.deepEqual(rec.askingRequests, [], 'the aggregate file is never requested by the default page');
  assert.equal(await page.locator('[data-sourced-input="price"]').count(), 0);
  assert.equal(await page.locator('#asking-prices:not([hidden])').count(), 0);
  assert.equal(await page.locator('#worth-adding:not([hidden])').count(), 0, 'no amenity comparison card');
  assert.doesNotMatch(await page.evaluate(() => document.body.textContent), /Inside Airbnb|insideairbnb|listed asking price|What comparable listings ask/i, 'no Inside Airbnb text anywhere, footer included');
  const t = await page.evaluate(() => document.querySelector('main')?.innerText ?? '');
  assert.match(t, /default assumption/i);
  const json = JSON.parse(await page.locator('#feas-summary-json').textContent());
  assert.doesNotMatch(JSON.stringify(json), /Inside Airbnb|listed asking price/i, 'the hand-off summary names no listed prices either');
});

await scenario('opted in (?listed=insideairbnb) but no aggregate file in this build: a plain note, no error, defaults stand', async (page, rec) => {
  await page.goto(entry(PL.house, '?listed=insideairbnb'));
  await toEarn(page);
  await page.waitForSelector('#asking-unavailable');
  assert.match(await page.locator('#asking-unavailable').innerText(), /Listed prices are not available in this build/);
  assert.equal(await page.locator('[data-sourced-input="price"]').count(), 0);
  assert.ok(rec.askingRequests.length >= 1, 'it did try the file, because the owner opted in');
});

await scenario('review #10: an option priced from a listed asking price says so in the ranking, and its price is not called a default', async (page) => {
  await page.goto(entry(PL.house, '?listed=insideairbnb'));
  await toEarn(page);
  await page.waitForSelector('[data-rank-row] [data-sourced-input="price"]', { state: 'attached', timeout: 20000 });
  const rowsWith = await page.$$eval('[data-rank-row]', (trs) => trs.filter((tr) => tr.querySelector('[data-sourced-input="price"]')).map((tr) => tr.innerText));
  assert.ok(rowsWith.length >= 1);
  for (const t of rowsWith) {
    assert.match(t, /Price from Inside Airbnb.*listed asking price, CC BY 4\.0/s, t);
    assert.match(t, /not earnings/i);
    assert.doesNotMatch(t, /Default assumptions \(not from local data\):[^\n]*\bprice\b/, t);
  }
}, { asking: true });

for (const [key, units] of [['triplex', 3], ['fourplex', 4]]) {
  await scenario(`switch on, ${units}-unit lot: no "entire home", rooms and yard not assumed to be the owner's`, async (page) => {
    await page.goto(entry(PL[key]));
    await toEarnWhole(page);
    assert.match(await page.locator('#feas-removed').innerText(), new RegExp(`${units} homes on it`));
    const r = await rows(page);
    assert.equal(r.some((x) => x.id === 'entire_home'), false);
    assert.equal(r.find((x) => x.id === 'private_room')?.physical, 'not_known');
    assert.equal(r.find((x) => x.id === 'backyard')?.physical, 'not_known');
    assert.equal(await page.locator('[data-card="entire_home"], #card-entire_home').count(), 0);
  });
}

await scenario('switch on, 34-unit building in Pasadena: whole building vs one unit give different analyses; building totals never shown as the unit', async (page) => {
  await page.goto(entry(PL.bldg34));
  await toEarnWhole(page);
  assert.match(await page.locator('#earn-feasible-net').innerText(), /No option is confirmed feasible yet/);
  const building = await rows(page);
  assert.equal(building.find((x) => x.id === 'apartment_unit')?.physical, 'not_known');
  assert.ok(building.every((x) => x.legal === 'not_on_file'), 'no Pasadena rules on file');
  await page.click('#back-property');
  await page.click('#own-condo');
  await settled(page);
  await page.waitForFunction(() => document.getElementById('f-bedrooms')?.value === '');
  assert.equal(await page.locator('#f-living_area_sqft').inputValue(), '');
  await page.fill('#f-bedrooms', '2'); await page.press('#f-bedrooms', 'Enter');
  await page.click('#next-earn'); await page.waitForSelector('#feas-table');
  const unit = await rows(page);
  assert.equal(unit.find((x) => x.id === 'entire_home')?.physical, 'fits', 'their own unit, rented whole');
  assert.equal(unit.find((x) => x.id === 'private_room')?.physical, 'fits', '2 bedrooms said by the owner');
  assert.notDeepEqual(unit.map((x) => x.id).sort(), building.map((x) => x.id).sort());
});

await scenario('safe switches stay in the address bar after the address loads; money-affecting ones are dropped', async (page) => {
  await page.goto(entry(PL.house, '?listed=insideairbnb&price=99&feasible=1'));
  await settled(page);
  assert.equal(new URL(page.url()).search, '?listed=insideairbnb&feasible=1');
});

await scenario('parcel hand-in: the same parcel as the address opens with no question', async (page) => {
  await page.goto(entry(PL.house, '', '&parcel=9990-001-001'));
  await settled(page);
  assert.equal(await page.locator('#h-confirm').count(), 0);
  assert.equal(new URL(page.url()).search, '', 'the parcel number is not kept in the address bar');
  assert.equal(JSON.parse(await (await toEarn(page), page.locator('#feas-summary-json').textContent())).parcelId, '9990001001');
});

await scenario('parcel hand-in: a parcel that is not at the address asks first and never swaps silently', async (page) => {
  await page.goto(entry(PL.house, '', '&parcel=9990002002'));
  await page.waitForSelector('#outside-area');
  assert.match(await page.locator('#outside-area').innerText(), /parcel number handed over \(9990002002\) is at 400 N EXAMPLE AVE/);
  assert.equal(await page.locator('#facts').count(), 0, 'no property shown until the owner answers');
  await page.click('#confirm-no');
  assert.equal(await page.locator('#h-confirm').count(), 0);
  assert.equal(await page.locator('#facts').count(), 0);
});

await scenario('a match in another city is never accepted silently: "Outside the area on file", then the owner decides', async (page) => {
  await page.goto(entry({ address: '100 W Example Ave, Santa Ana, CA 92704', lat: 33.74, lng: -117.91 }));
  await page.waitForSelector('#outside-area');
  assert.match(await page.locator('#outside-area').innerText(), /^Outside the area on file/);
  assert.match(await page.locator('#matched-address').innerText(), /South Gate/);
  assert.equal(await page.locator('#facts').count(), 0);
  await page.click('#confirm-yes');
  await page.waitForSelector('#facts');
});

await scenario('390 px phone (item 6): long sections start folded; opened, the feasibility cards fit with no sideways scroll; the page is short', async (page) => {
  await page.goto(entry(PL.house));
  await toEarn(page);
  // folded on a phone: the realistic net stays open, the feasibility list and the ranking start closed
  await page.waitForSelector('details.phone-fold[data-fold="feasibility"]:not([open])');
  assert.equal(await page.locator('details.phone-fold[data-fold="ranking"]:not([open])').count(), 1);
  assert.ok(await page.locator('#earn-feasible-net').isVisible());
  const folded = await page.evaluate(() => document.documentElement.scrollHeight);
  // a link to a folded section opens it
  await page.click('a[href="#feasibility"]');
  await page.waitForSelector('#feas-table', { state: 'visible' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal scroll');
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight) > folded, 'opening it shows the list');
  // a figure is struck through exactly when its own headline says local rules were not applied to it (class "unchecked"), never otherwise, and the
  // same figure is never shown both struck through and not (the "other" total is unchecked by itself when no option in it has a rule on file)
  const strikes = await page.evaluate(() => [...document.querySelectorAll('#earn-headline strong, #earn-headline-other strong')].map((x) => ({ id: x.parentElement.id, unchecked: x.parentElement.classList.contains('unchecked'), line: getComputedStyle(x).textDecorationLine })));
  for (const x of strikes) assert.equal(x.line === 'line-through', x.unchecked, `${x.id}: struck through only when marked unchecked (${JSON.stringify(x)})`);
  for (const id of new Set(strikes.map((x) => x.id))) assert.equal(new Set(strikes.filter((x) => x.id === id).map((x) => x.line)).size, 1, `${id}: every copy has the same style`);
}, { viewport: { width: 390, height: 844 } });

await browser.close();
server.close();
console.log(`\n${passed} scenario(s) passed, ${failures.length} failure(s)`);
if (failures.length) { console.error(failures.join('\n\n')); process.exit(1); }
