// Property identity e2e (Chromium via Playwright), outside review finding #19: the REAL resolver path (core/property-identity.js) in a
// browser, against a fictional county parcel layer. Success, contradictions (a parcel and an address or a point that disagree), choosing
// a condominium unit, the assessor jurisdiction kept across a rerun (#8), markup in a record escaped (#17), the hand-off link reopening the
// same parcel, and a malformed link refused (#16). The fallback (identity service down) is covered by the other suites.
// Every address, parcel number and point here is invented. Every external host is mocked or ABORTED (an aborted request fails the run).
// Run: node tests/identity.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser, isIdentityRequest, isCensusRequest, censusAnswer } from './support/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- the fictional county parcel layer (what the resolver asks) --------------------------------------------------------------
const sq = (lng, lat, d = 0.0002) => [[[lng, lat], [lng, lat + d], [lng + d, lat + d], [lng + d, lat], [lng, lat]]];
const rec = (o) => ({ SitusDirection: null, SitusUnit: null, SitusFraction: null, UseCode: '0100', UseType: 'Residential', UseDescription: 'Single', 'Shape.STArea()': 5000, ...o });
const LAYER = [
  { a: rec({ AIN: '9990001001', APN: '9990-001-001', SitusHouseNo: '100', SitusStreet: 'SAMPLE AVE', SitusCity: 'LOS ANGELES CA', SitusZIP: '90001', TaxRateCity: 'LOS ANGELES', SQFTmain1: 1500, Bedrooms1: 3, Bathrooms1: 2, Units1: 1, YearBuilt1: '1950', CENTER_LAT: 34.0101, CENTER_LON: -118.3099 }), g: sq(-118.31, 34.01) },
  { a: rec({ AIN: '9990001002', APN: '9990-001-002', SitusHouseNo: '104', SitusStreet: 'SAMPLE AVE', SitusCity: 'LOS ANGELES CA', SitusZIP: '90001', TaxRateCity: 'LOS ANGELES', SQFTmain1: 1300, Bedrooms1: 2, Bathrooms1: 1, Units1: 1, YearBuilt1: '1948', CENTER_LAT: 34.0101, CENTER_LON: -118.3104 }), g: sq(-118.3105, 34.01) },
  ...[1, 2, 3].map((u) => ({ a: rec({ AIN: `999000600${u}`, APN: `9990-006-00${u}`, SitusHouseNo: '7700', SitusStreet: 'SAMPLE CT', SitusUnit: `UNIT ${u}`, SitusCity: 'LOS ANGELES CA', SitusZIP: '90003', TaxRateCity: 'LOS ANGELES', UseCode: '010C', UseDescription: 'Condominium', SQFTmain1: 800, Bedrooms1: 2, Units1: 1, YearBuilt1: '1985', CENTER_LAT: 34.0203, CENTER_LON: -118.3197 }), g: sq(-118.32, 34.02, 0.0006) })),
  // postal city Los Angeles, tax-rate area unincorporated; two homes (neither small enough to read as an ADU)
  { a: rec({ AIN: '9990004001', APN: '9990-004-001', SitusHouseNo: '55', SitusStreet: 'HILL RD', SitusCity: 'LOS ANGELES CA', SitusZIP: '90002', TaxRateCity: 'UNINCORPORATED', UseCode: '0200', UseDescription: 'Two Units', SQFTmain1: 1500, Bedrooms1: 3, Units1: 1, SQFTmain2: 1400, Bedrooms2: 2, Units2: 1, YearBuilt1: '1955', CENTER_LAT: 34.0301, CENTER_LON: -118.3399 }), g: sq(-118.34, 34.03) },
  // a record whose tax-rate city carries markup (must be shown as text, never as HTML)
  { a: rec({ AIN: '9990008001', APN: '9990-008-001', SitusHouseNo: '9', SitusStreet: 'MARKUP LN', SitusCity: 'LOS ANGELES CA', SitusZIP: '90004', TaxRateCity: '<B>EXAMPLE</B>', SQFTmain1: 1100, Bedrooms1: 2, Units1: 1, YearBuilt1: '1960', CENTER_LAT: 34.0401, CENTER_LON: -118.3499 }), g: sq(-118.35, 34.04) },
];
function pointIn(lng, lat, ring) { let inside = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if (((yi > lat) !== (yj > lat)) && (lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)) inside = !inside; } return inside; }
/** Answers the few `where` shapes the resolver writes, as the layer would. */
function layerAnswer(url) {
  const p = new URL(url).searchParams; const w = p.get('where') ?? ''; let hits = []; let m;
  if ((m = /AIN='(\d+)'/.exec(w))) hits = LAYER.filter((f) => f.a.AIN === m[1]);
  else if ((m = /^SitusHouseNo='(\d+)' AND SitusStreet LIKE '([A-Z0-9 ]+)%'$/.exec(w))) hits = LAYER.filter((f) => f.a.SitusHouseNo === m[1] && f.a.SitusStreet.startsWith(m[2]));
  else if ((m = /^SitusZIP LIKE '(\d+)%'$/.exec(w))) hits = LAYER.filter((f) => f.a.SitusZIP.startsWith(m[1]));
  else if ((m = /^SitusCity LIKE '([A-Z ]+)%' OR TaxRateCity='([A-Z ]+)'$/.exec(w))) hits = LAYER.filter((f) => f.a.SitusCity.startsWith(m[1]) || f.a.TaxRateCity === m[2]);
  else if ((m = /^SitusStreet LIKE '([A-Z0-9 ]+)%' AND SitusZIP LIKE '(\d+)%'$/.exec(w))) hits = LAYER.filter((f) => f.a.SitusStreet.startsWith(m[1]) && f.a.SitusZIP.startsWith(m[2]));
  else if (p.get('geometry')) { const [lng, lat] = p.get('geometry').split(',').map(Number); hits = LAYER.filter((f) => pointIn(lng, lat, f.g[0])); }
  return p.get('returnCountOnly') ? { count: hits.length } : { features: hits.map((f) => ({ attributes: f.a, ...(p.get('returnGeometry') === 'true' ? { geometry: { rings: f.g } } : {}) })) };
}

// ---- the record lookup after the identity (core/property-profile.js) is a test double keyed by the parcel number ----------------
const PP_STUB = `export * from './property-profile.js?real';
const src = { source: 'Test records', confidence: 0.8, retrieved_at: '2026-12-19T00:00:00.000Z' };
const m = (value) => ({ value, tag: 'measured', ...src });
const e = (value) => ({ value, tag: 'estimated', ...src, confidence: 0.4 });
const rect = (lng, lat) => ({ type: 'Polygon', coordinates: [[[lng, lat], [lng + 0.0002, lat], [lng + 0.0002, lat + 0.0002], [lng, lat + 0.0002], [lng, lat]]] });
const LA = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County' };
const BY_AIN = {
  '9990001001': { address: '100 Sample Ave, Los Angeles, CA 90001', lng: -118.31, lat: 34.01, f: { property_type: e('single_family'), units: m(1), beds: { ...m(3), source: 'LA County Assessor parcel records (test)' }, baths: m(2), house_sqft: m(1500), lot_sqft: m(5000), year_built: m(1950) } },
  '9990001002': { address: '104 Sample Ave, Los Angeles, CA 90001', lng: -118.3105, lat: 34.01, f: { property_type: e('single_family'), units: m(1), beds: m(2), baths: m(1), house_sqft: m(1300), lot_sqft: m(5000), year_built: m(1948) } },
  '9990006001': { address: '7700 Sample Ct Unit 1, Los Angeles, CA 90003', lng: -118.32, lat: 34.02, f: { property_type: m('condo'), units: m(1), beds: m(2), house_sqft: m(800), year_built: m(1985) } },
  '9990006002': { address: '7700 Sample Ct Unit 2, Los Angeles, CA 90003', lng: -118.32, lat: 34.02, f: { property_type: m('condo'), units: m(1), beds: m(2), house_sqft: m(800), year_built: m(1985) } },
  '9990006003': { address: '7700 Sample Ct Unit 3, Los Angeles, CA 90003', lng: -118.32, lat: 34.02, f: { property_type: m('condo'), units: m(1), beds: m(2), house_sqft: m(800), year_built: m(1985) } },
  '9990004001': { address: '55 Hill Rd, Los Angeles, CA 90002', lng: -118.34, lat: 34.03, f: { property_type: e('multi_family'), units: { ...m(2), source: 'LA County Assessor parcel records (test)', method: 'UseDescription "Two Units" (Units1..5 empty)' }, beds: m(5), house_sqft: m(2900), lot_sqft: m(5000), year_built: m(1955) } },
  '9990008001': { address: '9 Markup Ln, Los Angeles, CA 90004', lng: -118.35, lat: 34.04, f: { property_type: e('single_family'), units: m(1), beds: m(2), house_sqft: m(1100), lot_sqft: m(5000), year_built: m(1960) } },
};
export async function buildPropertyProfile(query, ctx) {
  const q = typeof query === 'string' ? { address: query } : query;
  (window.__idCalls ??= []).push(JSON.parse(JSON.stringify(q)));
  const ain = String(q.apn ?? '').replace(/-/g, '');
  const p = BY_AIN[ain];
  // outside the county: a house made from the point and the address handed over
  if (!p && /Santa Ana|Exampleton/.test(q.address ?? '') && Number.isFinite(q.lat)) {
    const out = { fields: { address: m(q.address), lat: m(q.lat), lng: m(q.lng), property_type: e('single_family'), beds: m(/^100 /.test(q.address) ? 7 : 2) }, details: { jurisdiction: { country: 'US', state: 'CA', countyFips: '06059', county: 'Orange County' }, buildings: [] } };
    try { ctx.onPartial?.(out, { stage: 'address' }); ctx.onPartial?.(out, { stage: 'final' }); } catch {}
    return out;
  }
  if (!p) return { fields: { address: { value: null, tag: 'unavailable', ...src } }, details: {} };
  const owner = q.ownerPropertyType ?? null;
  const fields = { address: m(p.address), lat: m(p.lat + 0.0001), lng: m(p.lng + 0.0001), apn: m(ain), ...p.f, ...(owner ? { property_type: { value: owner, tag: 'owner-confirmed', ...src } } : {}) };
  const out = { fields, details: { parcel_boundary: rect(p.lng, p.lat), jurisdiction: LA, buildings: [], parcel: { apn: ain, situs: p.address.toUpperCase().replace(/,/g, '') } } };
  try { ctx.onPartial?.(out, { stage: 'address' }); ctx.onPartial?.(out, { stage: 'final' }); } catch {}
  return out;
}
`;
const STUBS = { '/core/property-profile.js': PP_STUB };
/** Two invented buildings near the Census point of a scenario that answers for it: the nearer one first. */
const CENSUS_PT = { x: -117.5, y: 33.5 };
const OV_STUB = `export * from './overture-buildings.js?real';
import { overtureBuildings as real } from './overture-buildings.js?real';
const box = (lng, lat) => ({ type: 'Polygon', coordinates: [[[lng, lat], [lng + 0.0001, lat], [lng + 0.0001, lat + 0.0001], [lng, lat + 0.0001], [lng, lat]]] });
export const overtureBuildings = { ...real, lookup: async () => ({ ok: true, buildings: [{ polygon: box(-117.5002, 33.5002), areaSqft: 1900 }, { polygon: box(-117.5, 33.5001), areaSqft: 1400 }, { polygon: box(-117.5, 33.5), areaSqft: 90 }] }) };`;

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
/** In the page itself (not in its frames): every script and frame ever added, and every message heard. */
const WATCH = () => {
  if (window !== window.top) return;
  window.__scripts = []; window.__frames = []; window.__said = [];
  window.addEventListener('message', (e) => window.__said.push(e.data));
  new MutationObserver((l) => { for (const n of l.flatMap((x) => [...x.addedNodes])) for (const x of n.querySelectorAll ? [n, ...n.querySelectorAll('script, iframe')] : []) {
    if (x.tagName === 'SCRIPT') window.__scripts.push(x.src);
    if (x.tagName === 'IFRAME') window.__frames.push([x.getAttribute('sandbox'), x.getAttribute('referrerpolicy'), x.srcdoc.includes(location.host)]);
  } }).observe(document, { childList: true, subtree: true });
};
async function scenario(name, fn, { viewport = { width: 1280, height: 900 }, outside = null } = {}) {
  const ctx = await browser.newContext({ viewport, identity: true, census: true, ...(outside ? { spaces: true } : {}) });
  if (outside?.census) await ctx.addInitScript(WATCH);
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  const rec = { external: [], pageErrors: [], consoleErrors: [], identity: [], census: [] };
  page.on('pageerror', (e) => rec.pageErrors.push(String(e.stack ?? e)));
  page.on('console', (m) => { if (m.type() === 'error') rec.consoleErrors.push(m.text()); });
  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(ORIGIN)) {
      const u = new URL(url);
      if (STUBS[u.pathname] && !u.search) return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: STUBS[u.pathname] });
      if (outside?.census && u.pathname === '/core/providers/overture-buildings.js' && !u.search) return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: OV_STUB });
      return route.continue();
    }
    if (isCensusRequest(url)) {
      rec.census.push(url);
      const a = outside?.census?.() ?? { result: { addressMatches: [] } };
      if (typeof a === 'function') return a(route);
      return a === 'never' ? undefined : censusAnswer(route, a);
    }
    if (url.startsWith('data:')) return route.continue();
    if (isIdentityRequest(url) && rec.identityDown) { rec.identity.push(url); return route.fulfill({ status: 503, body: '' }); }
    if (isIdentityRequest(url) && outside?.held && /SitusHouseNo='102'/.test(decodeURIComponent(url))) await new Promise((r) => setTimeout(r, outside.held));
    if (isIdentityRequest(url)) { rec.identity.push(url); return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(layerAnswer(url)) }); }
    const h = new URL(url).hostname;
    if (rec.locator && url.includes('LACounty_Parcel') && url.includes('returnCountOnly=true')) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(layerAnswer(url)) });
    if (rec.locator && (url.includes('CAMS_Locator/GeocodeServer/suggest') || h === 'photon.komoot.io')) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"suggestions":[],"features":[]}' });
    // an address outside the county: the address search answers after a wait of its own; `held` slows the county's answer about number 102
    if (outside) {
      const send = (ms, body) => new Promise((r) => setTimeout(r, ms)).then(() => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) })).catch(() => {});
      if (url.includes('returnCountOnly=true')) return send(0, { count: 0 });
      if (h === 'geo.fcc.gov' && outside.fips) return send(0, { results: [{ county_fips: outside.fips, state_code: outside.st ?? 'CA', county_name: 'Example County' }] });
      if (h === 'imagery.nationalmap.gov') return route.fulfill({ status: 404, body: '' });
      if (h === 'photon.komoot.io') { const [ms, features] = outside.search(new URL(url).searchParams.get('q')); return send(ms, { features }); }
      return send(0, { features: [], candidates: [], suggestions: [], elements: [] });
    }
    // the county address locator, only for a scenario that says what it answers
    if (rec.locator && url.includes('CAMS_Locator') && url.includes('findAddressCandidates')) {
      const { delay = 0, list } = rec.locator(new URL(url).searchParams.get('Single Line Input'));
      return new Promise((r) => setTimeout(r, delay)).then(() => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ candidates: list.map((address) => ({ address, score: 96, location: { x: -118.3099, y: 34.0101 } })) }) })).catch(() => {});
    }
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

const at = (address, search = '', extra = '') => `${ORIGIN}/estimate/${search}#address=${encodeURIComponent(address)}${extra}`;
const settled = (page) => page.waitForFunction(() => document.getElementById('progress').hidden && document.getElementById('facts'), null, { timeout: 15000 });
const summary = async (page) => JSON.parse(await page.locator('#feas-summary-json').textContent());
async function toEarn(page) { await settled(page); await page.click('#next-earn'); await page.waitForSelector('#earn-headline, #scope-ask'); }

console.log('identity e2e (real resolver, fictional parcel layer)');

await scenario('success: one parcel at exactly this address, key and rules city from the assessor record, carried to the summary', async (page, rec) => {
  await page.goto(at('100 Sample Ave, Los Angeles, CA 90001'));
  await settled(page);
  assert.ok(rec.identity.length >= 1, 'the resolver asked the parcel layer');
  const line = await page.locator('#identity-line').innerText();
  assert.equal(await page.locator('#identity-line').getAttribute('data-parcel-key'), 'lac-ain:9990001001');
  assert.doesNotMatch(line, /lac-ain/, 'the internal key is not shown to the visitor');
  assert.match(line, /the City of Los Angeles/);
  await toEarn(page);
  const s = await summary(page);
  assert.equal(s.propertyKey, 'lac-ain:9990001001');
  assert.equal(s.rulesPlace.city, 'Los Angeles');
  assert.match(s.reopenLink, /parcel=lac-ain%3A9990001001/);
});

await scenario('no commas typed: the same parcel opens; a value from the assessor record says so, a typed one says "Edited by you" and stays', async (page) => {
  await page.goto(at('100 Sample Ave Los Angeles'));
  await settled(page);
  assert.equal(await page.locator('#identity-line').getAttribute('data-parcel-key'), 'lac-ain:9990001001');
  const beds = page.locator('.fact[data-key="bedrooms"]');
  assert.match(await beds.innerText(), /From the county assessor record/);
  assert.doesNotMatch(await page.locator('.fact[data-key="bathrooms"]').innerText(), /assessor/, 'only where the assessor is the source');
  await beds.locator('input').fill('5'); await beds.locator('input').press('Tab');
  await beds.locator('.edited').waitFor(); assert.doesNotMatch(await beds.innerText(), /assessor/);
  assert.equal(await beds.locator('input').inputValue(), '5');
});

await scenario('an address the record does not have: the nearest ones are offered, nothing opens until one is pressed', async (page, rec) => {
  rec.locator = () => ({ list: ['104 Sample Avenue, Los Angeles, CA, 90001', '100 Sample Avenue, Los Angeles, CA, 90001'] });
  await page.goto(at('100 Sampel Ave Los Angeles'));
  await page.waitForSelector('#identity-step');
  assert.match(await page.locator('#identity-reason').innerText(), /could not find that exact address/i);
  assert.equal(await page.locator('#facts').count(), 0);
  const picks = page.locator('[data-act="id-address"]');
  assert.deepEqual([await picks.count(), await picks.first().getAttribute('data-address')], [2, '100 Sample Avenue, Los Angeles, CA 90001']);
  await picks.nth(1).click();
  await settled(page);
  assert.equal(await page.locator('#identity-line').getAttribute('data-parcel-key'), 'lac-ain:9990001002', 'the one pressed');
});

await scenario('the address is changed while the first one is being found: the late answer never appears under the new one', async (page, rec) => {
  rec.locator = () => ({ delay: 1500, list: ['104 Sample Avenue, Los Angeles, CA, 90001'] });
  await page.goto(at('104 Sampel Ave Los Angeles'));
  await page.waitForFunction(() => document.getElementById('address-submit').disabled);
  await page.fill('#address', '100 Sample Ave Los Angeles');
  await page.waitForTimeout(1900);
  assert.equal(await page.locator('#identity-step, #facts').count(), 0, 'the dropped lookup shows nothing');
  await page.press('#address', 'Enter');
  await settled(page);
  assert.equal(await page.locator('#identity-line').getAttribute('data-parcel-key'), 'lac-ain:9990001001');
});

const santaAna = (housenumber, street, lng) => ({ geometry: { coordinates: [lng, 33.75] }, properties: { housenumber, street, city: 'Santa Ana', state: 'California', postcode: '92701', countrycode: 'US', type: 'house' } });
const late = { held: 3500, search: (q) => (/^100/.test(q) ? [2500, [santaAna('100', 'Main St', -117.86)]] : [300, [santaAna('102', 'Main St', -117.87)]]) };
await scenario('overlap outside the county: 100 Main changed to 102 Main while 100 is still being found; 100\'s late answer is never used for 102', async (page) => {
  await page.goto(at('100 Main St, Santa Ana'));
  await page.waitForRequest((r) => r.url().includes('photon.komoot.io'));
  // 100's answer (2.5 s) lands while 102 is still at its first step (3.5 s)
  await page.fill('#address', '102 Main St, Santa Ana'); await page.press('#address', 'Enter');
  await page.waitForSelector('#facts', { timeout: 30000 });
  assert.equal(await page.locator('.fact[data-key="bedrooms"] input').inputValue(), '2', '102\'s own facts');
  const calls = await page.evaluate(() => window.__idCalls);
  assert.ok(calls.length && calls.every((q) => /^102 /.test(q.address) && q.lng === -117.87), JSON.stringify(calls));
}, { outside: late });

await scenario('outside the county, only a direction differs (102 / 102 N): asked, not opened', async (page) => {
  await page.goto(at('102 Main St, Santa Ana'));
  await page.waitForSelector('#identity-step');
  assert.match(await page.locator('#identity-step').innerText(), /102 N(?:orth)? Main St/); assert.equal(await page.locator('#facts').count(), 0);
}, { outside: { search: () => [0, [santaAna('102', 'North Main Street', -117.87)]] } });

// ---- the Census Bureau geocoder, for an address the address search does not hold (core/census-address.js); every address is invented ----
const EX = '300 Example Ave, Santa Ana, CA 92701';
const cm = (line = '300 EXAMPLE AVE', city = 'SANTA ANA', state = 'CA', zip = '92701') => ({ matchedAddress: `${line}, ${city}, ${state}, ${zip}`, coordinates: CENSUS_PT, addressComponents: { city, state, zip }, tigerLine: { side: 'L', tigerLineId: '1' } });
const answers = (...addressMatches) => () => ({ result: { addressMatches } });
const world = (census, o = {}) => ({ outside: { search: () => [0, []], fips: '06059', census, ...o } });
const cleaned = async (page) => assert.deepEqual(await page.evaluate(() => [Object.keys(window).filter((k) => /census/i.test(k)), window.__scripts.filter((u) => /census\.gov/.test(u)), document.querySelectorAll('script[src*="census"], iframe').length, window.__frames]),
  [[], [], 0, [['allow-scripts', 'no-referrer', false]]], 'the script was never in the page; it had one sandboxed frame, which is gone');
const LABEL = /Address matched by the US Census Bureau geocoder — the map point is placed along the street, so check the building outlined is yours/;

await scenario('Census: one agreeing match asks which building, opens nothing until one is pressed, then the same lookup goes on from inside it', async (page, rec) => {
  await page.goto(at(EX));
  await page.waitForSelector('#building-step');
  assert.equal(rec.census.length, 1); assert.equal(new URL(rec.census[0]).searchParams.get('address'), EX);
  await cleaned(page);
  assert.match(await page.locator('#census-label').innerText(), LABEL);
  assert.equal(await page.locator('#matched-address').innerText(), '300 Example Ave, Santa Ana, CA 92701');
  assert.equal(await page.locator('#facts').count(), 0); assert.equal(await page.evaluate(() => window.__idCalls), undefined, 'no building is taken');
  assert.deepEqual([await page.locator('button[data-act="building-pick"]').count(), await page.locator('.bld-map path').count()], [2, 2], 'the shed is not offered');
  if (process.env.SHOT) await page.locator('#building-step').screenshot({ path: process.env.SHOT });
  await page.click('#bld-pick-1');
  await page.waitForSelector('#facts');
  assert.match(await page.locator('#identity-line').innerText(), LABEL);
  const calls = await page.evaluate(() => window.__idCalls);
  assert.ok(calls.length && calls.every((q) => Math.abs(q.lng + 117.50015) < 1e-6 && Math.abs(q.lat - 33.50025) < 1e-6 && q.pointPrecision === 'rooftop' && /building you chose/.test(q.pointSource)), JSON.stringify(calls));
  await settled(page);
  await page.click('#building-again');
  await page.waitForSelector('#building-step'); assert.equal(await page.locator('#facts').count(), 0);
  await page.click('#bld-none');
  await page.waitForSelector('#facts');
  assert.doesNotMatch(await page.locator('main').innerText(), LABEL); assert.equal(rec.census.length, 1);
  assert.match(await page.locator('#privacy-line').textContent(), /do not find the exact address you typed, the address is also sent to the US Census Bureau's public geocoder/);
}, world(answers(cm())));

const TODAY = 'No Los Angeles County parcel has the ZIP 92701: the address is outside the area covered (Los Angeles County only). Add your property details below if you want an estimate anyway.';
for (const [name, census, o] of [['no match', answers()], ['another house number', answers(cm('302 EXAMPLE AVE'))], ['another ZIP', answers(cm(undefined, undefined, undefined, '92702'))], ['two matches', answers(cm(), cm())],
  ['another shape', () => ({ result: { addressMatches: [{ ...cm(), coordinates: { x: '-117.5', y: '<b>' } }] } })], ['no answer in time', () => 'never'], ['a point in Los Angeles County', answers(cm()), { fips: '06037' }]]) {
  await scenario(`Census: ${name}: the page says what it said before`, async (page, rec) => {
    await page.goto(at(EX));
    await page.waitForSelector('#not-found');
    assert.equal(await page.locator('#not-found').innerText(), TODAY);
    assert.equal(await page.locator('#building-step, #census-label, #identity-line').count(), 0);
    assert.equal(rec.census.length, 1); await cleaned(page);
  }, world(census, o));
}

const js = (body) => () => (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body });
await scenario('Census: a hostile answer can read neither the sign-in nor the address of the page, and gives no match', async (page) => {
  await page.goto(at(EX, '', '&secret=1'));
  await page.evaluate(() => localStorage.setItem('token', 'x'));
  await page.waitForSelector('#not-found');
  const [seen] = (await page.evaluate(() => window.__said)).map((s) => JSON.parse(s));
  assert.deepEqual([seen.storage, seen.page], ['SecurityError', 'SecurityError'], JSON.stringify(seen));
  assert.doesNotMatch(JSON.stringify(seen), /secret|127\.0\.0\.1:\d+\/|estimate/, JSON.stringify(seen));
  await cleaned(page);
}, world(js(`const no = (f) => { try { return String(f()); } catch (e) { return e.name; } };
  const bases = [document.baseURI]; document.querySelectorAll('base').forEach((b) => b.remove()); bases.push(document.baseURI);
  censusAnswer({ storage: no(() => localStorage.token), page: no(() => top.document.title), bases, at: location.href, from: document.referrer });`)));

await scenario('Census: a message from the page or another frame is not the answer', async (page, rec) => {
  await page.goto(at(EX));
  await page.waitForFunction(() => window.__frames.length === 1);
  await page.evaluate((a) => {
    window.postMessage(JSON.stringify(a), '*'); // as the frame itself would send it
    const f = document.createElement('iframe'); f.id = 'other'; f.setAttribute('sandbox', 'allow-scripts'); f.srcdoc = `<script>parent.postMessage(${JSON.stringify(JSON.stringify(a))}, '*')<\/script>`; document.body.append(f);
  }, { result: { addressMatches: [cm()] } });
  await page.waitForFunction(() => window.__said.length === 2);
  await page.waitForSelector('#not-found');
  assert.equal(await page.locator('#building-step').count(), 0); assert.equal(rec.census.length, 1);
  assert.equal(await page.locator('iframe:not(#other)').count(), 0);
}, world(() => 'never'));

await scenario('Census: another address typed meanwhile gives the request up at once', async (page, rec) => {
  await page.goto(at(EX));
  await page.waitForFunction(() => window.__frames.length === 1);
  await page.locator('#address').fill('300 Example Ave, Santa Ana, CA 92709');
  await cleaned(page);
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal(await page.locator('#building-step, #not-found').count(), 0); assert.equal(rec.census.length, 1);
}, world(() => async (route) => { await new Promise((r) => setTimeout(r, 1200)); return censusAnswer(route, { result: { addressMatches: [cm()] } }).catch(() => {}); }));

await scenario('Census: "Saint" typed and "ST" matched is the same city, also after a building is picked', async (page) => {
  await page.goto(at('300 Example Ave, Saint Exampleton, CA 92701'));
  await page.waitForSelector('#building-step');
  await page.click('#bld-pick-0');
  await page.waitForSelector('#facts');
  assert.doesNotMatch(await page.locator('main').innerText(), /Outside the area on file/);
}, world(answers(cm(undefined, 'ST EXAMPLETON'))));

await scenario('Census: another state the address search does not hold is asked too', async (page, rec) => {
  await page.goto(at('300 Example Ave, Springfield, IL 62799'));
  await page.waitForSelector('#building-step', { timeout: 30000 });
  assert.match(await page.locator('#census-label').innerText(), LABEL); assert.equal(rec.census.length, 1);
}, world(answers(cm(undefined, 'SPRINGFIELD', 'IL', '62799')), { fips: '17167', st: 'IL' }));

await scenario('Census: never asked for an address the address search holds, nor for one in Los Angeles County', async (page, rec) => {
  await page.goto(at('102 Main St, Santa Ana'));
  await page.waitForSelector('#facts');
  assert.equal(await page.locator('#identity-line').count(), 0);
  await page.goto('about:blank'); await page.goto(at('100 Sample Ave, Los Angeles, CA 90001'));
  await page.waitForSelector('#facts');
  assert.equal(await page.locator('#identity-line').getAttribute('data-parcel-key'), 'lac-ain:9990001001');
  assert.deepEqual(rec.census, []);
}, world(answers(cm()), { search: () => [0, [santaAna('102', 'Main St', -117.87)]] }));

await scenario('contradiction: a parcel number handed over with another parcel\'s address asks, and shows no property', async (page) => {
  await page.goto(at('100 Sample Ave, Los Angeles, CA 90001', '', '&parcel=9990001002'));
  await page.waitForSelector('#identity-step');
  assert.match(await page.locator('#identity-reason').innerText(), /9990001002/);
  assert.equal(await page.locator('#facts').count(), 0, 'no property is shown before the owner chooses');
  assert.equal(await page.locator('#id-pick-9990001001, #id-pick-9990001002').count(), 2);
});

await scenario('contradiction: a chosen point inside another parcel asks (#5)', async (page) => {
  // the suggestion's point lies inside 104 Sample Ave while the address is 100 Sample Ave
  await page.goto(at('100 Sample Ave, Los Angeles, CA 90001', '', '&lat=34.0101&lng=-118.3104&precision=rooftop&source=Photon'));
  await page.waitForSelector('#identity-step');
  assert.match(await page.locator('#identity-reason').innerText(), /point given is not on the parcel/);
  await page.click('#id-pick-9990001001');
  await settled(page);
  assert.equal(await page.locator('#identity-line').getAttribute('data-parcel-key'), 'lac-ain:9990001001');
});

await scenario('unit choice: a condominium address lists its units; the unit chosen is that unit\'s own parcel, in the summary', async (page) => {
  await page.goto(at('7700 Sample Ct, Los Angeles, CA 90003'));
  await page.waitForSelector('#unit-list [role="option"]');
  assert.equal(await page.locator('#unit-list [role="option"]').count(), 3);
  await page.click('#unit-list [data-unit="2"]');
  await settled(page);
  assert.equal(await page.locator('#identity-line').getAttribute('data-parcel-key'), 'lac-ain:9990006002');
  await toEarn(page);
  const s = await summary(page);
  assert.equal(s.propertyKey, 'lac-ain:9990006002');
  assert.equal(s.unit, '2');
  assert.match(s.reopenLink, /scope=unit&unit=2/);
});

await scenario('a different unit typed is never matched to the unit on record (#6): it asks', async (page) => {
  await page.goto(at('7700 Sample Ct Unit 9, Los Angeles, CA 90003'));
  await page.waitForSelector('#unit-list [role="option"]');
  assert.match(await page.locator('#unit-missed').innerText(), /Unit 9/);
});

await scenario('jurisdiction kept (#8): postal city Los Angeles but unincorporated on the record, still unincorporated after "the whole property"', async (page) => {
  await page.goto(at('55 Hill Rd, Los Angeles, CA 90002'));
  await settled(page);
  assert.match(await page.locator('#identity-line').innerText(), /unincorporated Los Angeles County/);
  assert.match(await page.locator('.fact[data-key="units"]').innerText(), /From the county assessor record's description \(“Two Units”\)/, 'a count read from the words says so');
  await page.click('#next-earn'); await page.waitForSelector('#scope-ask');
  await page.click('#scope-whole'); await settled(page);
  if (!(await page.locator('#earn-headline').count())) { if (await page.locator('#view-earn').isHidden()) await page.click('#next-earn'); }
  await page.waitForSelector('#earn-headline');
  const s = await summary(page);
  assert.equal(s.rulesPlace.unincorporated, true);
  assert.equal(s.rulesPlace.city, null);
  assert.equal(s.ownership, 'building');
  assert.doesNotMatch(await page.locator('#notice').innerText(), /City of Los Angeles/);
});

await scenario('markup in a county record is shown as text, never as HTML (#17)', async (page) => {
  await page.goto(at('9 Markup Ln, Los Angeles, CA 90004'));
  await settled(page);
  await toEarn(page);
  assert.equal(await page.locator('#rules-caution b, #identity-line b, #notice b').count(), 0, 'no element made from the record\'s text');
  assert.match(await page.locator('#rules-caution').innerText(), /<b>Example<\/b>/i);
});

await scenario('hand-off reopen: the summary\'s link opens exactly the same parcel and scope, with no question', async (page) => {
  await page.goto(at('7700 Sample Ct Unit 2, Los Angeles, CA 90003'));
  await settled(page);
  await toEarn(page);
  const first = await summary(page);
  const link = new URL(first.reopenLink);
  await page.goto(`${ORIGIN}/estimate/${link.search}${link.hash}`);
  await settled(page);
  assert.equal(await page.locator('#identity-step, #unit-step').count(), 0);
  await toEarn(page);
  const again = await summary(page);
  assert.equal(again.propertyKey, first.propertyKey);
  assert.equal(again.unit, '2');
  assert.deepEqual(again.ownershipScopeFromLink, { scope: 'unit', unit: '2' });
});

await scenario('City Pretty link: parcel key, scope=whole and an assessor-style address with no commas open exactly that parcel, no question', async (page, rec) => {
  // the exact shape City Pretty sends: ?feasible=1&parcel=lac-ain%3A<AIN>&scope=whole#address=<SITE ADDRESS AS ON THE RECORD>
  await page.goto(`${ORIGIN}/estimate/?feasible=1&parcel=lac-ain%3A9990001001&scope=whole#address=${encodeURIComponent('100 SAMPLE AVE LOS ANGELES CA 90001')}`);
  await settled(page);
  assert.equal(await page.locator('#identity-step, #unit-step').count(), 0, 'no question');
  assert.equal(await page.locator('#identity-line').getAttribute('data-parcel-key'), 'lac-ain:9990001001');
  assert.ok(rec.identity.some((u) => u.includes('9990001001')), 'the parcel number was used for the lookup');
  await toEarn(page);
  const s = await summary(page);
  assert.equal(s.propertyKey, 'lac-ain:9990001001');
  // the same link with the parcel's address replaced by another parcel's: asked, never opened
  await page.goto(`${ORIGIN}/estimate/?parcel=lac-ain%3A9990001001&scope=whole#address=${encodeURIComponent('104 SAMPLE AVE LOS ANGELES CA 90001')}`);
  await page.waitForSelector('#identity-step');
  assert.equal(await page.locator('#facts').count(), 0);
});

await scenario('a malformed or repeated parcel in a link is refused with its reason, and nothing is looked up (#16)', async (page, rec) => {
  await page.goto(at('100 Sample Ave, Los Angeles, CA 90001', '?feasible=1&parcel=lac-ain:123'));
  await page.waitForFunction(() => /parcel number in the link/.test(document.getElementById('status')?.textContent ?? ''));
  assert.equal(rec.identity.length, 0, 'no lookup');
  assert.equal(await page.locator('#facts').count(), 0);
  assert.equal(await page.inputValue('#address'), '100 Sample Ave, Los Angeles, CA 90001');
  await page.goto(at('100 Sample Ave, Los Angeles, CA 90001', '?feasible=1&parcel=9990001001', '&parcel=9990001002'));
  await page.waitForFunction(() => /more than one parcel number/.test(document.getElementById('status')?.textContent ?? ''));
  assert.equal(rec.identity.length, 0, 'still no lookup');
});

await scenario('county service down (item 5): says the service did not answer, never "couldn\'t find that address", and "Try again" opens the parcel once it answers', async (page, rec) => {
  rec.identityDown = true;
  await page.goto(at('100 Sample Ave, Los Angeles, CA 90001'));
  await page.waitForSelector('#service-down', { timeout: 30000 });
  const said = await page.locator('main').innerText();
  assert.match(said, /The county property service did not answer, so this address was not checked\. This does not mean the address is wrong/);
  assert.doesNotMatch(said, /couldn.t find that address/i);
  assert.equal(await page.locator('#not-found').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'retry-lookup', 'focus is on the retry button');
  rec.identityDown = false;
  rec.external.length = 0; // the older path's geocoders were refused on purpose while the service was down
  await page.click('#retry-lookup');
  await settled(page);
  assert.equal(await page.locator('#service-down').count(), 0);
  assert.match(await page.locator('#h-profile').innerText(), /100 SAMPLE AVE|100 Sample Ave/i);
  rec.external.length = 0;
});

// ---- review of the default-feasible change (codex-review-es-default-feasible) + the coordinator's scope=whole check ----------------
await scenario('scope=whole in a link is not asked again: a 2-home parcel opens as the whole property', async (page) => {
  await page.goto(at('55 Hill Rd, Los Angeles, CA 90002', '?parcel=lac-ain%3A9990004001&scope=whole'));
  await settled(page);
  assert.equal(await page.locator('#own input:checked').count(), 1, 'what the owner owns is already chosen');
  await page.click('#next-earn');
  await page.waitForSelector('#earn-headline, #scope-ask');
  assert.equal(await page.locator('#scope-ask').count(), 0, 'no "whole property or one unit?" question');
});

await scenario('scope=whole in a link on a complex of unit parcels: no "which unit?" question', async (page, rec) => {
  await page.goto(at('7700 Sample Ct, Los Angeles, CA 90003', '?scope=whole'));
  await page.waitForSelector('#facts, #unit-filter, #id-none, #not-found, #service-down', { timeout: 20000 });
  await page.waitForFunction(() => document.getElementById('progress')?.hidden, null, { timeout: 20000 });
  assert.equal(await page.locator('#unit-filter').count(), 0, 'the unit list is not asked');
  assert.equal(await page.locator('#own-building:checked').count(), 1, 'the whole building is the answer');
  rec.external.length = 0; // the whole-complex lookup goes on to the county locator, which this suite does not answer
});

await scenario('review #5: one unit typed on a 2-home parcel: the Host Console link carries the unit', async (page) => {
  await page.goto(at('55 Hill Rd Unit 2, Los Angeles, CA 90002'));
  await settled(page);
  await page.click('#next-earn');
  await page.waitForSelector('#earn-headline, #scope-ask');
  if (await page.locator('#scope-unit').count()) { await page.click('#scope-unit'); await page.waitForSelector('#earn-headline'); }
  const href = await page.getAttribute('#add-to-host', 'href');
  const q = new URLSearchParams(href.split('#')[1]);
  assert.equal(q.get('scope'), 'unit');
  assert.equal(q.get('unit'), '2', `the unit rides along (${href.slice(0, 160)})`);
});

await browser.close();
server.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.error(`\n${f}`); process.exit(1); }
