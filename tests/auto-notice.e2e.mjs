// Automatic results e2e (Chromium via Playwright): whatever arrives by itself while the host is on the earnings view and changes a total or the
// list of options says so there, with its cause, source and old and new totals. The lookup's later parts are stand-ins the test releases by
// hand (county-path.js is wrapped). Invented house; every external host is mocked or ABORTED (which fails the run).
// Run: node tests/auto-notice.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';
import { NOT_CHECKED, NO_POOL_PERMIT, POOL_ASKS } from '../core/provenance.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pfx = (n) => JSON.parse(read(`core/tests/fixtures/providers/${n}`));
const HOME = '4321 Example Ave, Los Angeles, CA 90099';
const FICTIONAL_ASKING = read('core/tests/fixtures/asking-prices-fictional.js').replace("'./feature-values-fictional.js'", "'./feature-values-la.js'");
const FICTIONAL_FEATURES = read('core/tests/fixtures/feature-values-fictional.js').replace("'../../airbnb-amenities.js'", "'../airbnb-amenities.js'");
const STAND_IN = `export * from './county-path.js?real';
import * as real from './county-path.js?real';
export async function runCountyPath(...a) {
  const r = await real.runCountyPath(...a);
  if (r.kind === 'ok' && window.__units) r.profile.attributes.units = { value: window.__units, tag: 'measured', source: 'LA County Assessor' };
  if (r.kind === 'ok') r.pending = ['buildings', 'lot', 'extras', 'late-pool', 'photo'].map((part) => ({ keys: [], part, late: part === 'late-pool',
    promise: new Promise((done) => { (window.__release ??= {})[part] = (attrs) => done(attrs ? { attrs } : null); }) }));
  return r;
}`;

function answer(url) {
  const u = new URL(url), dec = decodeURIComponent(url);
  if (u.hostname === 'public.gis.lacounty.gov') {
    if (dec.includes('CAMS_Locator') && !dec.includes('/suggest') && !dec.includes('maxLocations=20')) return pfx('synthetic-cams-sfr.json');
    if (dec.includes('CAMS_Locator')) return {};
    if (dec.includes('LACounty_Parcel')) return pfx('synthetic-assessor-sfr.json');
    if (dec.includes('LARIAC')) return pfx('synthetic-lariac-sfr.json');
  }
  if (u.hostname === 'caltrans-gis.dot.ca.gov') return { features: [] };
  return null;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  let file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (file.startsWith(ROOT) && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

const browser = await launchBrowser();
const failures = [];
async function scenario(name, fn, { parts = true, asking = false, units = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, stops: true });
  const page = await ctx.newPage();
  if (units) await page.addInitScript((n) => { window.__units = n; }, units);
  page.setDefaultTimeout(8000);
  const rec = { external: [], errors: [] };
  const gate = new Promise((r) => { rec.releaseAsking = r; });
  page.on('pageerror', (e) => rec.errors.push(String(e.stack ?? e)));
  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    const js = (body) => route.fulfill({ status: 200, contentType: 'text/javascript', body });
    if (url.startsWith(ORIGIN)) {
      const u = new URL(url);
      if (parts && u.pathname === '/estimate/county-path.js' && !u.search) return js(STAND_IN);
      if (asking && u.pathname === '/core/data/asking-prices-la.js') { await gate; return js(FICTIONAL_ASKING); }
      if (asking && u.pathname === '/core/data/feature-values-la.js') return js(FICTIONAL_FEATURES);
      return route.continue();
    }
    if (url.startsWith('data:')) return route.continue();
    const send = (status, body) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) }).catch(() => {});
    if (url.includes('overpass')) return send(400, {});
    const h = new URL(url).hostname;
    if (/(^|\.)(planetarycomputer\.microsoft\.com|imagery\.nationalmap\.gov|stac\.overturemaps\.org|amazonaws\.com)$/.test(h)) return send(404, {});
    const body = answer(url);
    if (body) return send(200, body);
    rec.external.push(url);
    return route.abort('failed');
  });
  try {
    await page.goto(`${ORIGIN}/estimate/${asking ? '?listed=insideairbnb' : ''}#address=${encodeURIComponent(HOME)}`);
    await page.click('#next-earn:enabled');
    await page.waitForSelector('#earn-headline');
    await fn(page, rec);
    assert.deepEqual(rec.errors, [], 'uncaught page errors');
    assert.deepEqual(rec.external, [], 'unmocked external requests');
    console.log(`  ok   ${name}`);
  } catch (e) { failures.push(`${name}: ${e.stack ?? e}`); console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`); } finally { rec.releaseAsking(); await ctx.close(); }
}

const attr = (value, source) => ({ value, tag: 'estimated', source, confidence: 0.7, retrievedAt: '2026-01-01T00:00:00Z' });
const POOL = { pool_present: attr(true, 'OpenStreetMap') };
const release = async (page, part, attrs) => { await page.evaluate(([p, a]) => window.__release[p](a), [part, attrs]); await page.waitForTimeout(150); };
const total = (page) => page.locator('#earn-headline').evaluate((e) => e.textContent.trim());
const note = (page) => page.locator('#late-pool .callout');
const noteText = async (page) => ((await note(page).count()) ? note(page).innerText() : '');

const PATHS = [
  ['pool answered inside the first 6 s', 'extras', POOL, 'Pool found on the map (OpenStreetMap)'],
  ['pool from the county record', 'extras', { pool_present: attr(true, 'LA County Assessor use code') }, 'Pool found (LA County Assessor use code)'],
  ['late pool', 'late-pool', POOL, 'Pool found on the map (OpenStreetMap)'],
  ['building outlines', 'buildings', { ...POOL, building_footprint_sqft: attr(1900, 'LARIAC (synthetic)') }, 'Building outline loaded (LARIAC (synthetic))'],
  ['building outlines from the older map request', 'extras', { building_footprint_sqft: attr(1900, 'OpenStreetMap'), ...POOL, pool_present: undefined, garage_present: attr(true, 'OpenStreetMap') }, 'Building outline loaded (OpenStreetMap)'],
  ['lot records', 'lot', { ...POOL, front_yard_sqft: attr(900, 'County parcels (synthetic)') }, 'Lot records loaded (County parcels (synthetic))'],
  ['lot photo', 'photo', { ...POOL, driveway_area_sqft: attr(900, 'USDA NAIP, photo of 2024-05-01') }, 'Lot photo read (USDA NAIP, photo of 2024-05-01)'],
];

console.log('automatic results e2e');
for (const [name, part, attrs, cause] of PATHS) {
  await scenario(`${name}: the earnings view names the cause and source, with old and new totals`, async (page) => {
    const was = await total(page);
    await release(page, part, attrs);
    const now = await total(page), text = await noteText(page);
    assert.notEqual(now, was, 'this result changes the total');
    assert.ok(text.includes(`${cause} — estimate updated.`), text || 'no notice');
    assert.ok(text.includes(`was ${was}; changed to ${now}`), `${was} -> ${now}: ${text}`);
  });
}

await scenario('several results gather in one notice until dismissed', async (page) => {
  const first = await total(page);
  await release(page, 'buildings', { garage_present: attr(true, 'LARIAC (synthetic)') });
  const second = await total(page);
  await release(page, 'photo', { pool_present: attr(true, 'USDA NAIP') });
  const third = await total(page), text = await noteText(page);
  assert.equal(await note(page).count(), 1);
  assert.ok(text.includes('Building outline loaded') && text.includes('Lot photo read (USDA NAIP)'), text);
  assert.ok(text.includes(`was ${first}; changed to ${second}`) && text.includes(`was ${second}; changed to ${third}`), text);
  assert.ok(text.includes('Added to the list:'), text);
  await page.click('#late-pool-dismiss');
  assert.equal(await note(page).count(), 0);
});

await scenario('nothing visible changed, or the host made the change: no notice', async (page) => {
  const was = await total(page);
  await release(page, 'extras', { transit_distance_m: attr(250, 'Caltrans (synthetic)') });
  await release(page, 'photo', null);
  assert.equal(await total(page), was);
  assert.equal(await note(page).count(), 0);
  await page.locator('#residence-no').check();
  await page.waitForFunction(() => document.getElementById('residence-no')?.checked);
  await release(page, 'late-pool', null);
  assert.equal(await note(page).count(), 0);
});

await scenario('a new lookup drops the old notice: it states totals the page no longer shows', async (page) => {
  await release(page, 'late-pool', POOL);
  assert.equal(await note(page).count(), 1);
  await page.locator('#back-property').click(); await page.waitForSelector('#facts');
  await page.evaluate(() => { window.__release = {}; });
  await page.locator('#own-condo').check();
  await page.waitForFunction(() => window.__release.photo); // the lookup ran again
  await page.click('#next-earn:enabled');
  await page.waitForSelector('#h-earn');
  assert.equal(await note(page).count(), 0, await noteText(page));
});

await scenario('a result landing while the host is on the property view is said on return, from the totals last seen', async (page) => {
  const was = await total(page);
  await page.locator('#back-property').click(); await page.waitForSelector('#facts');
  await release(page, 'late-pool', POOL);
  await page.click('#next-earn'); await page.waitForSelector('#earn-headline');
  const now = await total(page), text = await noteText(page);
  assert.notEqual(now, was);
  assert.ok(text.includes('Pool found on the map (OpenStreetMap) — estimate updated.'), text || 'no notice');
  assert.ok(text.includes(`was ${was}; changed to ${now}`), `${was} -> ${now}: ${text}`);
  await page.locator('#back-property').click(); await page.waitForSelector('#facts');
  await page.click('#next-earn'); await page.waitForSelector('#earn-headline');
  assert.equal(await note(page).count(), 1, 'said once');
  assert.equal((await noteText(page)).split('estimate updated').length, 2);
});

const unknown = (note) => ({ pool_present: { value: null, tag: 'unavailable', source: 'test', confidence: 0, retrievedAt: null, note } });
await scenario('a mapped pool the city permits take back leaves the total, and the page asks about it', async (page) => {
  const was = await total(page);
  await release(page, 'extras', POOL); assert.notEqual(await total(page), was);
  await release(page, 'late-pool', unknown(POOL_ASKS['pool-work']));
  assert.equal(await total(page), was);
  assert.ok((await noteText(page)).includes('City permits record later work, so the pool on the map is no longer counted — estimate updated.'), await noteText(page));
  await page.locator('#back-property').click();
  await page.locator('#ys-pool-ask').waitFor(); assert.equal(await page.locator('#ys-pool-ask').innerText(), POOL_ASKS['pool-work']);
});
await scenario('"could not check" waits until every pool source has answered', async (page) => {
  await page.locator('#back-property').click(); await page.waitForSelector('#ys-has-pool');
  const row = page.locator('.fact[data-key="pool_present"]');
  await release(page, 'extras', unknown(NOT_CHECKED));
  assert.equal(await page.locator('#ys-pool-unchecked').count(), 0); assert.doesNotMatch(await row.innerText(), /Could not check/);
  await release(page, 'late-pool', null);
  assert.equal(await page.locator('#ys-pool-unchecked').innerText(), 'Could not check the map for a pool.'); assert.match(await row.innerText(), /Could not check/);
});
await scenario('permits answered, map failed: both are said', async (page) => {
  await page.locator('#back-property').click(); await page.waitForSelector('#ys-has-pool');
  await release(page, 'late-pool', unknown(NO_POOL_PERMIT));
  assert.equal(await page.locator('#ys-pool-unchecked').innerText(), `${NO_POOL_PERMIT}.`);
});

await scenario('two results in the same tick share one note with one old and one new total', async (page) => {
  const was = await total(page);
  await page.evaluate(([a, b]) => { window.__release.buildings(a); window.__release.photo(b); },
    [{ garage_present: attr(true, 'LARIAC (synthetic)') }, { pool_present: attr(true, 'USDA NAIP') }]);
  await page.waitForTimeout(250);
  const now = await total(page), text = await noteText(page);
  assert.ok(text.includes('Building outline loaded') && text.includes('Lot photo read (USDA NAIP)'), text);
  assert.equal(text.split('estimate updated').length, 2, text);
  assert.equal(text.split(`changed to ${now}`).length, 2, text);
  assert.ok(text.includes(`was ${was}; changed to ${now}`), text);
});

await scenario("the host's own ownership change never produces a listed-prices notice", async (page, rec) => {
  rec.releaseAsking();
  await note(page).waitFor();
  await page.click('#late-pool-dismiss');
  await page.locator('#back-property').click(); await page.waitForSelector('#facts');
  await page.locator('#own-condo').check();
  await page.waitForTimeout(1500); // the lookup runs again
  await page.click('#next-earn:enabled'); await page.waitForSelector('#h-earn'); await page.waitForTimeout(600);
  assert.equal(await note(page).count(), 0, await noteText(page));
}, { parts: false, asking: true });

await scenario("the host's own edit that changes a total closes the open notice; a later automatic result is still said", async (page) => {
  await release(page, 'buildings', { garage_present: attr(true, 'LARIAC (synthetic)') });
  assert.equal(await note(page).count(), 1);
  const was = await total(page);
  await page.locator('#residence-no').check();
  await page.waitForTimeout(150);
  assert.notEqual(await total(page), was, 'this edit changes the total');
  assert.equal(await note(page).count(), 0, await noteText(page));
  const edited = await total(page);
  await release(page, 'late-pool', POOL);
  const text = await noteText(page);
  assert.ok(text.includes(`was ${edited}; changed to ${await total(page)}`), text || 'no notice');
  assert.ok(!text.includes('Building outline loaded'), text);
});

await scenario('an edit on the property view that changes a total closes the open notice on return', async (page) => {
  await release(page, 'late-pool', POOL);
  const was = await total(page);
  await page.locator('#back-property').click(); await page.waitForSelector('#facts');
  await page.locator('[data-act="fact-bool"][data-key="pool_present"][data-v="no"]').evaluate((b) => b.click());
  await page.waitForTimeout(200);
  await page.click('#next-earn'); await page.waitForSelector('#earn-headline');
  assert.notEqual(await total(page), was, 'this edit changes the total');
  assert.equal(await note(page).count(), 0, await noteText(page));
});

await scenario('an edit that only hides a total drops its line and keeps the rest of the notice', async (page) => {
  await release(page, 'late-pool', POOL);
  const now = await total(page);
  await page.locator('#residence-yes').check();
  await page.waitForTimeout(150);
  assert.equal(await total(page), now);
  const text = await noteText(page);
  assert.ok(text.includes(`changed to ${now}`), text || 'no notice');
  assert.ok(!text.includes('if you do not live here'), text);
});

await scenario('which part is yours not yet said: whole-lot totals and the notice still show', async (page) => {
  await page.waitForSelector('#scope-ask');
  const was = await total(page);
  await release(page, 'late-pool', POOL);
  const now = await total(page), text = await noteText(page);
  assert.equal(await page.locator('#scope-ask').count(), 1, 'still not answered');
  assert.notEqual(now, was);
  assert.ok(text.includes(`was ${was}; changed to ${now}`), text || 'no notice');
}, { units: 3 });

await scenario('a result for the previous property never shows a notice', async (page) => {
  await page.locator('#back-property').click(); await page.waitForSelector('#facts');
  await page.evaluate(() => { window.__old = window.__release; });
  await page.locator('#manual-start').evaluate((b) => b.click());
  await page.click('#next-earn:enabled');
  await page.waitForSelector('#earn-headline');
  const was = await total(page);
  for (const part of ['buildings', 'lot', 'extras', 'late-pool', 'photo']) await page.evaluate(([p, a]) => window.__old[p](a), [part, POOL]);
  await page.waitForTimeout(300);
  assert.equal(await total(page), was);
  assert.equal(await note(page).count(), 0);
});

await scenario('listed asking prices arriving after the view is drawn say so; a later edit of the host does not', async (page, rec) => {
  const figures = () => page.locator('#view-earn [id^="earn-headline"], #view-earn [id^="earn-feasible-net"]').allTextContents();
  const was = await figures();
  rec.releaseAsking();
  await note(page).waitFor();
  assert.notDeepEqual(await figures(), was, 'listed prices change the figures');
  assert.ok((await noteText(page)).includes('Listed asking prices loaded (Inside Airbnb) — estimate updated.'));
  await page.click('#late-pool-dismiss');
  await page.locator('#back-property').click(); await page.waitForSelector('#facts');
  const beds = page.locator('input[data-fact="bedrooms"]');
  await beds.fill('1'); await beds.press('Tab'); await page.waitForTimeout(200);
  await page.click('#next-earn'); await page.waitForSelector('#earn-headline'); await page.waitForTimeout(400);
  assert.equal(await note(page).count(), 0);
}, { parts: false, asking: true });

await browser.close();
server.close();
if (failures.length) { console.error(failures.join('\n\n')); process.exit(1); }
