// "Your spaces" in the estimator, on two example homes (core/tests/fixtures/spaces-recorded.json): the lookup is
// doubled, everything after it is real. Any request that is not doubled here is aborted and fails the run.
// Run: node tests/your-spaces.e2e.mjs   (SPACES_SHOTS=<folder> also saves pictures)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';
import { POOL_ASKS } from '../core/provenance.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.SPACES_SHOTS ?? null;
const FX = JSON.parse(fs.readFileSync(path.join(ROOT, 'core/tests/fixtures/spaces-recorded.json'), 'utf8'));
const pick = "const FX = await fetch('/core/tests/fixtures/spaces-recorded.json').then((r) => r.json()); const pick = (t) => (/smallHouse|700 Example/.test(JSON.stringify(t)) ? 'smallHouse' : 'house');";
const STUBS = {
  '/core/property-identity.js': `export * from './property-identity.js?real'; ${pick} export async function resolveProperty(i) { const id = FX[pick(i)].identity; if (window.__zip) id.property.jurisdiction.zip = window.__zip; return id; }`,
  '/estimate/county-path.js': `import { createProfile } from '../core/profile.js'; export * from './county-path.js?real'; ${pick}
    export async function runCountyPath(typed) { const f = FX[pick(typed)], p = createProfile(); return { kind: 'ok', pending: [], profile: { ...p, geometry: window.__mapHouse ? { ...f.geometry, mapHouse: window.__mapHouse } : f.geometry, attributes: { ...p.attributes, ...f.attributes, ...(window.__change ?? {}), address: { value: window.__address ?? f.address, tag: 'measured', source: 'test' } } } }; }`,
};
// the page's own card, with its calls for a lease's area rent counted
STUBS['/estimate/your-spaces.js'] = `export * from './your-spaces.js?real'; import { initYourSpaces as real } from './your-spaces.js?real';
  window.__told = 0; export const initYourSpaces = (o) => real({ ...o, onRentFacts: () => { window.__told++; o.onRentFacts?.(); } });`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const browser = await launchBrowser();
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const failures = []; let passed = 0;
async function scenario(name, fn, viewport = { width: 1280, height: 900 }, { permits = [], change = null, permitStatus = 200, photo = false, photoDelay = 0, hud = null } = {}) { // hud: answers HUD's own rent layer, outside the Los Angeles metro table
  const ctx = await browser.newContext({ viewport, spaces: true, identity: true }), page = await ctx.newPage(), bad = [], photos = [];
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => bad.push(String(e)));
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin === ORIGIN) return STUBS[u.pathname] && !u.search ? route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: STUBS[u.pathname] }) : route.continue();
    if (u.protocol === 'data:') return route.continue();
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    if (hud && u.hostname === 'services.arcgis.com' && u.pathname.includes('Small_Area_Fair_Market_Rents')) return Promise.resolve(hud(/ID='(\d{5})'/.exec(u.searchParams.get('where'))[1])).then((rents) => json({ features: [{ attributes: Object.fromEntries(rents.map((v, i) => [`SAFMR_${i}BR`, v])) }] })).catch(() => {});
    if (u.hostname === 'data.lacity.org') return permitStatus === 200 ? json(permits) : route.fulfill({ status: permitStatus, headers: { 'access-control-allow-origin': '*' }, body: '' });
    if (u.hostname === 'imagery.nationalmap.gov') { photos.push(u.href); if (photo) return new Promise((r) => setTimeout(r, photoDelay)).then(() => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: PIXEL })).catch(() => {}); }
    if (/imagery\.nationalmap\.gov|overpass|nominatim|lacounty\.gov/.test(u.hostname)) return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' });
    bad.push(`not doubled: ${u.href.slice(0, 160)}`);
    return route.abort('failed');
  });
  if (change) await page.addInitScript((c) => { window.__change = c; }, change);
  try { await fn(page, photos); assert.deepEqual(bad, []); passed++; console.log(`  ok   ${name}`); } catch (e) { failures.push(name); console.log(`  FAIL ${name}\n       ${String(e.stack).split('\n').slice(0, 6).join('\n       ')}`); if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'fail.png') }).catch(() => {}); } finally { await ctx.close(); }
}
const open = async (page, address, q = '') => { await page.goto(`${ORIGIN}/estimate/${q}`); await page.fill('#address', address); await page.click('#address-submit'); await page.waitForSelector('#property'); };
const text = async (page, sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ').trim();

await scenario('address in, answer out: spaces, total, map and additions', async (page) => {
  await open(page, FX.house.address);
  await page.waitForFunction(() => /\$3,231/.test(document.getElementById('ys-total')?.textContent ?? ''));
  assert.match(await text(page, '[data-space="rooms"]'), /2 spare bedrooms \$2,666/);
  assert.match(await text(page, '[data-space="garage"]'), /\$565/);
  assert.match(await text(page, '[data-space="yard"]'), /Backyard.*Price not available yet.*Small events\. For comparison: to reserve an outdoor area, public parks in Los Angeles County charge \$80 to \$142 per reservation or day \(2 public agencies, 2025-26\) — a public-facility price, not what a backyard earns\./);
  await page.click('#ys-has-pool');
  assert.match(await text(page, '[data-space="pool"]'), /Price not available yet.*For comparison: public pools in Los Angeles County rent for \$100 to \$210 an hour \(2 public agencies, 2025-26\), staff or lifeguard costs extra/);
  assert.match(await text(page, '#ys-left-out'), /backyard, pool/);
  await page.click('#ys-has-pool');
  assert.match(await text(page, '[data-space="yard"]'), /Garden plot: \$60 to \$200 a year/);
  assert.match(await text(page, '[data-space="rooms"] [data-bench="nightly"]'), /\$349 a night.*average.*home you live in.*up to 120 nights a year, or more with an Extended.*Not in the total/);
  assert.match(await text(page, '[data-space="rooms"] [data-bench="office"]'), /\$300 to \$440 a month per 100 sq ft/);
  assert.match(await text(page, '[data-space="home"]'), /Price not available yet: furnished, 1 to 12 months \(no current public record of furnished rents was found\)/);
  assert.match(await text(page, '[data-add="shed"]'), /\+\$339 \/month.*Cost not on file/); assert.doesNotMatch(await text(page, '[data-add="shed"]'), /Pays back/);
  assert.ok(await page.locator('.ys-map [data-map="garage"]').count() && await page.locator('.ys-map [data-map="adu"]').count());
  assert.match(await text(page, '[data-add="adu"]'), /\+\$2,550 \/month.*Cost \$269k to \$403\.5k \(publisher's calculator figure, not observed prices\)\. Pays back in 8\.8 to 13 years, before design, permits, city fees and contingency.*Build Advisor CA estimate, November 2026, not a quote/);
  assert.doesNotMatch(await text(page, '#your-spaces'), /declared/i);
  assert.match(await text(page, '#your-spaces .ys-add'), /2 additions that fit together, for \$353\.5k to \$510k, before design, permits, city fees and contingency\. Not counted: garage conversion — cost not on file\./);
  assert.match(await text(page, '[data-add="garage_home"]'), /\+\$1,985 \/month.*Cost not on file for this size \(the source prices a 400 sq ft unit\).*Not in the total: cost not on file/); assert.doesNotMatch(await text(page, '[data-add="garage_home"]'), /Pays back/);
  await page.locator('[data-ys-src="s-rooms"] summary').click();
  assert.match(await text(page, '[data-ys-src="s-rooms"]'), /HUD/);
  assert.equal(await page.locator('.ys-photo img').count(), 0, 'a photo that does not load leaves no broken picture');
  if (SHOTS) await page.locator('#your-spaces').screenshot({ path: path.join(SHOTS, 'recorded-house.png') });
});
await scenario('the Host Console link carries the picked spaces, never a figure, and follows a change', async (page) => {
  await open(page, FX.house.address); await page.waitForFunction(() => /\$3,231/.test(document.getElementById('ys-total')?.textContent ?? ''));
  await page.click('#next-earn'); await page.waitForSelector('#add-to-host');
  const picks = async () => { await page.focus('#add-to-host'); return JSON.parse(new URLSearchParams((await page.getAttribute('#add-to-host', 'href')).split('#')[1]).get('picks')); };
  assert.deepEqual(await picks(), { v: 1, picks: { rooms: 'lease', garage: 'storage' }, said: {}, owner: {} });
});
const near = (lat, lng) => ({ location: { value: { lat, lng }, tag: 'measured', source: 'test' } });
const ready = (page) => page.waitForFunction(() => /\$\d/.test(document.getElementById('ys-total')?.textContent ?? ''));
await scenario('what to add: a parking space with its price, every rate behind it and why it is not in the total', async (page) => {
  await open(page, FX.smallHouse.address); await ready(page);
  const card = '[data-add="parking"]';
  assert.match(await text(page, card), /2 parking spaces inferred \+\$250 to \$308 \/month Room for 2 cars off the alley, if none park there today\. The nearest public garages charge \$125 to \$154 a month per car \((?=[^)]*City of Los Angeles, Department of Transportation, adopted 12 June 2025)(?=[^)]*City of Santa Monica, in effect from 12 January 2026)[^)]*; nearest [\d.]+ km away\)\. What a home space earns is not known Cost not on file Check with the city first Not in the total/);
  assert.match(await text(page, '#ys-add-note'), /not a promise of what yours will earn/);
  await page.locator('[data-ys-src="a-parking"] summary').click();
  assert.equal(await page.locator('[data-ys-src="a-parking"] li a').count(), 3);
  if (SHOTS) await page.locator('.ys-add').screenshot({ path: path.join(SHOTS, 'what-to-add.png') });
}, undefined, { change: near(34.03, -118.476) });
await scenario('what to add: no parking space on an alley lot with a building behind the house', async (page) => {
  await open(page, FX.house.address); await ready(page);
  assert.equal(await page.locator('[data-add="parking"]').count(), 0);
  await page.click('#ys-no-garage');
  assert.equal(await page.locator('[data-space="garage"]').count(), 0);
  assert.equal(await page.locator('[data-add="parking"]').count(), 0, 'the building still stands there');
  assert.match(await text(page, '#ys-with'), /a month/);
});
const DRIVE = { driveway_area_sqft: { value: 400, tag: 'estimated', source: 'test' } };
await scenario('a space with no price is named under each total', async (page) => {
  await open(page, FX.smallHouse.address); await ready(page);
  assert.match(await text(page, '[data-space="driveway"]'), /Price not available yet/);
  for (const id of ['#ys-left-out', '#ys-with-left-out']) assert.match(await text(page, id), /^Not included: driveway parking, backyard — price not available yet$/, id);
  if (SHOTS) await page.locator('#your-spaces').screenshot({ path: path.join(SHOTS, 'left-out.png') });
}, undefined, { change: { ...DRIVE, ...near(34.1450, -118.0300) } });
await scenario('an EV charger and a boat on the yard show the public price as a comparison, not income', async (page) => {
  await open(page, FX.smallHouse.address); await ready(page);
  assert.match(await text(page, '[data-add="ev"]'), /Driveway EV charger Not in the total .*Public charging: \$0\.28 to \$0\.45 per kWh\. What drivers pay at public chargers.*low end includes Long Beach's 15% surcharge.*read 28 December 2026; they give no effective date.*What a home charger earns is not known\./);
  assert.match(await text(page, '[data-space="yard"] [data-bench="boat"]'), /Boat storage: \$123 a month\. City of Long Beach lot, boat plus trailer up to 25 ft, 2026 rate, a public facility's charge\./);
  assert.equal(await page.locator('[data-bench="rv"]').count(), 0);
  assert.match(await text(page, '[data-space="yard"]'), /Price not available yet: RV or other trailer storage/);
  await page.locator('[data-ys-src="b-ev-ev"] summary').click();
  assert.equal(await page.locator('[data-ys-src="b-ev-ev"] li a').count(), 3);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (SHOTS) await page.locator('[data-add="ev"]').screenshot({ path: path.join(SHOTS, 'ev.png') });
}, { width: 390, height: 844 }, { change: DRIVE });
await scenario('a rate whose effective date is not confirmed says so on the row', async (page) => {
  await open(page, FX.smallHouse.address); await ready(page);
  assert.match(await text(page, '[data-space="driveway"] .ys-money'), /inferred rate's effective date not confirmed \$80 \/month/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (SHOTS) await page.locator('#your-spaces').screenshot({ path: path.join(SHOTS, 'unconfirmed.png') });
}, { width: 390, height: 844 }, { change: { ...DRIVE, ...near(33.773, -118.14) } });
await scenario('what to add: a bedroom with no cost on file is left out and says so, and the junior unit counts', async (page) => {
  await open(page, FX.house.address);
  await page.waitForSelector('[data-add="jadu"]');
  assert.match(await text(page, '[data-add="bedroom"]'), /\+\$688 \/month.*Cost not on file.*Not in the total: cost not on file/);
  assert.match(await text(page, '[data-add="jadu"]'), /Cost \$84\.5k to \$106\.5k \(publisher's calculator figure, not observed prices\)\. Pays back in .*In the total with additions/);
}, undefined, { permits: [{ permit_nbr: 'p', adu_changed: '1', issue_date: '2024-02-03T00:00:00.000', status_desc: 'CofO Issued', square_footage: '700', work_desc: 'NEW DETACHED ADU' }] });
await scenario('one tap changes the answer and keeps the focus', async (page) => {
  await open(page, FX.house.address);
  await page.waitForFunction(() => /\$3,231/.test(document.getElementById('ys-total')?.textContent ?? ''));
  await page.click('#ys-live-no');
  assert.match(await text(page, '#ys-total'), /\$4,565/);
  assert.match(await text(page, '[data-space="home"] [data-bench="nightly"]'), /does not allow this in a home you do not live in/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'ys-live-no');
  await page.click('#ys-use-garage-none');
  assert.match(await text(page, '#ys-total'), /\$4,000/);
  await page.click('#ys-live-yes'); await page.click('#ys-bedroomsUsed-up');
  assert.match(await text(page, '[data-space="rooms"]'), /1 spare bedroom \$1,333/);
  await page.click('#ys-has-garage');
  assert.equal(await page.locator('[data-space="garage"]').count(), 0);
});
await scenario('a phone: no sideways scrolling, tappable controls; another address starts fresh', async (page) => {
  await open(page, FX.smallHouse.address);
  await page.waitForFunction(() => /\$2,666/.test(document.getElementById('ys-total')?.textContent ?? ''));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  const small = await page.evaluate(() => [...document.querySelectorAll('#your-spaces button')].filter((b) => { const r = b.getBoundingClientRect(); return r.height < 40 || r.width < 40; }).map((b) => b.id));
  assert.deepEqual(small, []);
}, { width: 390, height: 844 });
const gone = { value: null, tag: 'unavailable' };
const silent = { ...gone, source: 'test', note: 'Could not check' }; // what the lookup leaves when the map server does not answer
await scenario('a map that did not answer is said for the pool and the bus stop, and one tap settles the pool', async (page) => {
  await open(page, FX.house.address);
  await page.waitForSelector('#ys-pool-unchecked');
  for (const k of ['pool_present', 'transit_distance_m']) assert.match(await text(page, `.fact[data-key="${k}"]`), /Could not check/, k);
  await page.click('#ys-has-pool');
  assert.equal(await page.locator('#ys-pool-unchecked').count(), 0);
}, undefined, { change: { pool_present: silent, transit_distance_m: silent } });
await scenario('later work on the pool in the city permits: the page asks, and one tap answers either way', async (page) => {
  await open(page, FX.house.address);
  assert.equal(await text(page, '#ys-pool-ask'), POOL_ASKS['pool-work']); assert.match(await text(page, '.fact[data-key="pool_present"]'), /is it still there\?/);
  assert.equal(await page.locator('[data-space="pool"]').count(), 0);
  await page.click('#ys-yes-pool'); await page.waitForSelector('[data-space="pool"]'); assert.equal(await page.locator('#ys-pool-ask').count(), 0);
}, undefined, { change: { pool_present: { ...gone, source: 'test', note: POOL_ASKS['pool-work'] } } });
await scenario('an assumption is tagged beside its number and one tap settles it', async (page) => {
  await open(page, FX.house.address);
  await page.waitForSelector('#ys-unconfirmed');
  assert.match(await text(page, '[data-space="rooms"] .ys-money'), /bedrooms assumed/);
  assert.match(await text(page, '[data-space="garage"] .ys-money'), /inferred/);
  await page.click('#ys-yes-garage'); await page.click('#ys-bedrooms-up');
  assert.equal(await page.locator('#ys-list .ys-tag').count(), 0);
  assert.equal(await page.locator('#ys-unconfirmed').count(), 0);
}, undefined, { change: { bedrooms: gone } });
await scenario('commercial property: said plainly, no homes or rooms', async (page) => {
  await open(page, FX.house.address);
  assert.match(await text(page, '#ys-notice'), /commercial property\. Everyspace covers homes/);
  assert.equal(await page.locator('[data-space], [data-add]').count(), 0);
  await page.click('#ys-is-home');
  await page.waitForSelector('[data-space="rooms"]');
}, undefined, { change: { property_type: { value: 'commercial', tag: 'estimated', source: 'LA County Assessor' } } });
await scenario('no kind of property on record: no numbers until one tap says it is a home', async (page) => {
  await open(page, FX.house.address);
  assert.match(await text(page, '#ys-notice'), /does not say this is a home/);
  assert.doesNotMatch(await text(page, '#your-spaces'), /\$/);
  await page.click('#ys-is-home');
  assert.match(await text(page, '[data-space="rooms"]'), /bedrooms assumed/);
  assert.equal(await page.locator('#ys-bedrooms-up').count(), 1);
}, undefined, { change: { property_type: gone, bedrooms: gone, units: gone, use_code: gone } });
await scenario('a big building: one home, no building total', async (page) => {
  await open(page, FX.house.address);
  await page.waitForFunction(() => /\$2,550 a month for one home/.test(document.getElementById('ys-total')?.textContent ?? ''));
  assert.match(await text(page, '#ys-big'), /up to 4 homes\. This one has 28/);
  assert.equal(await page.locator('[data-add]').count(), 0);
}, undefined, { change: { property_type: { value: 'multi_family', tag: 'estimated', source: 'LA County Assessor' }, units: { value: 28, tag: 'measured', source: 'LA County Assessor' }, bedrooms: { value: 33, tag: 'measured', source: 'LA County Assessor' } } });
await scenario('permits that cannot be read are said', async (page) => {
  await open(page, FX.house.address);
  await page.waitForSelector('#ys-permits');
  assert.match(await text(page, '#ys-permits'), /Could not check permits/);
  assert.match(await text(page, '[data-space="garage"]'), /could not check permits/);
}, undefined, { permitStatus: 500 });
await scenario('a permitted ADU is a home to rent', async (page) => {
  await open(page, FX.house.address);
  await page.waitForSelector('[data-space="guest_house"]');
  assert.match(await text(page, '[data-space="guest_house"]'), /\$2,550/);
  assert.doesNotMatch(await text(page, '[data-space="guest_house"] [data-bench="nightly"]'), /\$/);
  assert.equal(await page.locator('[data-space="garage"], [data-add="garage_home"], [data-add="adu"]').count(), 0);
}, undefined, { permits: [{ permit_nbr: 'p', adu_changed: '1', issue_date: '2024-02-03T00:00:00.000', status_desc: 'CofO Issued', square_footage: '700', work_desc: 'NEW DETACHED ADU' }] });
await scenario('an ADU permit that is only issued: said, and nothing else changes', async (page) => {
  await open(page, FX.house.address);
  await page.waitForSelector('#ys-adu-pending');
  assert.match(await text(page, '#ys-adu-pending'), /ADU permit issued, not recorded as finished/);
  assert.match(await text(page, '#ys-total'), /\$3,231/);
  assert.equal(await page.locator('[data-space="guest_house"]').count(), 0);
  assert.equal(await page.locator('[data-space="garage"]').count(), 1);
}, undefined, { permits: [{ permit_nbr: 'p', adu_changed: '1', issue_date: '2024-02-03T00:00:00.000', status_desc: 'Issued', square_footage: '700', work_desc: 'CONVERT GARAGE TO ADU' }] });
const onRoll = (value, method = 'test') => ({ value, tag: 'measured', source: 'LA County Assessor', method });
const guessed = (value, method) => ({ value, tag: 'estimated', source: 'LA County Assessor', confidence: 0.4, method });
const SECOND = { use_code: onRoll('0100', 'assessor roll 2026'), units: onRoll(2), bedrooms: onRoll(4), living_area_sqft: onRoll(1974), adu_present: guessed(true, 'second living-area record on the county record (record 2)'), adu_area_sqft: guessed(600, 'living area of the second improvement record (SQFTmain2)'), adu_bedrooms: guessed(1, 'bedrooms of the second improvement record (Bedrooms2)') };
await scenario('a possible second home: inferred and not in the total until the owner confirms it', async (page) => {
  await open(page, FX.house.address);
  await page.waitForFunction(() => /\$3,715/.test(document.getElementById('ys-total')?.textContent ?? ''));
  assert.match(await text(page, '[data-space="second_home"]'), /^Possible second home — 600 sq ft, 1 bedroom inferred \$2,550 \/month .*Not in the total until you confirm "Guest house or ADU"/);
  assert.equal(await page.locator('[data-space="second_home"] .ys-chip').count(), 0);
  assert.equal(await page.locator('#ys-unconfirmed').count(), 1);
  if (SHOTS) await page.locator('#your-spaces').screenshot({ path: path.join(SHOTS, 'second-home-possible.png') });
  await page.click('#f-adu_present-yes');
  await page.waitForFunction(() => /\$5,216/.test(document.getElementById('ys-total')?.textContent ?? ''));
  assert.match(await text(page, '[data-space="second_home"]'), /^Second home on the lot — 600 sq ft, 1 bedroom \(you said there is one\) size and bedrooms inferred \$2,550/);
  assert.equal(await page.locator('#ys-unconfirmed').count(), 1);
}, undefined, { change: SECOND });
await scenario('a possible second home with an ADU permit of 2019: the permit is a label, and the total is what it was without it', async (page) => {
  await open(page, FX.house.address);
  await page.waitForFunction(() => /permitted as an ADU, 2019/.test(document.querySelector('[data-space="second_home"]')?.textContent ?? ''));
  assert.match(await text(page, '[data-space="second_home"]'), /^Possible second home — 600 sq ft, 1 bedroom inferred \$2,550 \/month permitted as an ADU, 2019 \(City of Los Angeles permit\)/);
  assert.match(await text(page, '[data-space="garage"]'), /permitted as an ADU, 2019/);
  assert.match(await text(page, '#ys-total'), /\$3,715/);
  assert.match(await text(page, '#ys-whole-lot'), /^For the whole lot except one home/);
  assert.equal(await page.locator('[data-space="guest_house"]').count(), 0);
  if (SHOTS) await page.locator('#your-spaces').screenshot({ path: path.join(SHOTS, 'second-home.png') });
}, undefined, { permits: [{ permit_nbr: 'p', permit_type: 'Bldg-Alter/Repair', issue_date: '2019-05-06T00:00:00.000', status_desc: 'Permit Finaled', work_desc: 'CONVERT GARAGE TO ADU' }], change: SECOND });
const ADU_2021 = { permit_nbr: 'p', adu_changed: '1', issue_date: '2021-02-03T00:00:00.000', status_desc: 'CofO Issued', square_footage: '600', permit_type: 'Bldg-New', work_desc: 'NEW DETACHED ADU' };
await scenario('a later demolition permit with no unit count: the ADU keeps its price, marked inferred, with a note', async (page) => {
  await open(page, FX.house.address);
  await page.waitForFunction(() => /\$5,216/.test(document.getElementById('ys-total')?.textContent ?? ''));
  assert.match(await text(page, '[data-space="guest_house"]'), /inferred \$2,550 \/month .*A 2023 permit may have removed or changed it — confirm it is still there/);
  assert.equal(await page.locator('#ys-unconfirmed').count(), 1);
  if (SHOTS) await page.locator('#your-spaces').screenshot({ path: path.join(SHOTS, 'adu-in-doubt.png') });
}, undefined, { permits: [ADU_2021, { permit_nbr: 'l', issue_date: '2023-05-06T00:00:00.000', status_desc: 'Permit Finaled', permit_type: 'Bldg-Demolition', work_desc: 'DEMOLISH ALL STRUCTURES' }] });
await scenario("a later permit that lowers the City's ADU count: the ADU keeps its price, marked inferred, with a note", async (page) => {
  await open(page, FX.house.address);
  await page.waitForFunction(() => /\$5,216/.test(document.getElementById('ys-total')?.textContent ?? ''));
  assert.match(await text(page, '[data-space="guest_house"]'), /inferred \$2,550 \/month .*A 2023 permit records an ADU removed \(City unit count\) — confirm it is still there/);
  assert.equal(await page.locator('#ys-unconfirmed').count(), 1);
}, undefined, { permits: [ADU_2021, { permit_nbr: 'l', adu_changed: '-1', issue_date: '2023-05-06T00:00:00.000', status_desc: 'Permit Finaled', permit_type: 'Bldg-Demolition', work_desc: 'DEMOLISH ALL STRUCTURES' }] });
await scenario('a church with bedrooms on record is not a home', async (page) => {
  await open(page, FX.house.address);
  assert.match(await text(page, '#ys-notice'), /does not say this is a home/);
  assert.equal(await page.locator('[data-space], [data-add], #ys-total').count(), 0);
}, undefined, { change: { use_code: { value: '7100', tag: 'measured', source: 'LA County Assessor' }, property_type: gone, bedrooms: { value: 3, tag: 'measured', source: 'LA County Assessor' } } });
const CHURCH = { use_code: { value: '7100', tag: 'measured', source: 'LA County Assessor' }, units: { value: 2, tag: 'measured', source: 'LA County Assessor' }, property_type: gone };
const stillNotAHome = async (page) => {
  await page.waitForSelector('#ys-notice', { state: 'attached' });
  assert.match((await page.locator('#ys-notice').textContent()), /does not say this is a home/);
  assert.equal(await page.locator('[data-space], [data-add], #ys-total').count(), 0);
};
await scenario('"the whole property" in the link does not make a church a home', async (page) => {
  await page.goto(`${ORIGIN}/estimate/?parcel=lac-ain%3A0000000002&scope=whole#address=${encodeURIComponent(FX.house.address)}`);
  await page.waitForSelector('#property'); await page.waitForTimeout(1500);
  await stillNotAHome(page);
  await page.click('#next-earn'); await page.waitForSelector('#earn-headline');
  assert.equal(await page.locator('#scope-ask').count(), 0, 'the link did answer how much of it is theirs');
  await page.click('#back-property'); await page.waitForSelector('#ys-notice');
  await stillNotAHome(page);
  await page.click('#ys-is-home'); await page.waitForSelector('[data-space="units"]');
}, undefined, { change: CHURCH });
await scenario('nor does the "whole property" button on the earnings page', async (page) => {
  await open(page, FX.house.address); await stillNotAHome(page);
  await page.click('#next-earn'); await page.click('#scope-whole'); await page.waitForTimeout(1500);
  if (await page.locator('#back-property').isVisible()) await page.click('#back-property');
  await page.waitForSelector('#ys-notice'); await stillNotAHome(page);
}, undefined, { change: CHURCH });
await scenario('several homes, which part not yet said: the monthly total says it is for the whole lot', async (page) => {
  await open(page, FX.house.address);
  await page.waitForSelector('#ys-total');
  assert.equal(await text(page, '#ys-whole-lot'), 'For the whole lot except one home, left out as the one you live in — tell us which part is yours to narrow it.');
  assert.match(await text(page, '[data-space="units"]'), /2 homes to rent/);
  await page.click('#ys-live-no');
  assert.equal(await text(page, '#ys-whole-lot'), 'For the whole lot — tell us which part is yours to narrow it.');
  assert.match(await text(page, '[data-space="units"]'), /3 homes to rent/);
}, undefined, { change: { units: { value: 3, tag: 'measured', source: 'LA County Assessor' }, property_type: { value: 'multi_family', tag: 'measured', source: 'LA County Assessor' } } });
await scenario('several homes and a unit typed in the address, as the real core returns it: the total is still labelled', async (page) => {
  await open(page, FX.house.address);
  await page.waitForSelector('#ys-total');
  assert.match(await text(page, '[data-space="units"]'), /2 homes to rent/);
  assert.match(await text(page, '#ys-whole-lot'), /^For the whole lot except one home/);
}, undefined, { change: { units: { value: 3, tag: 'measured', source: 'LA County Assessor' }, property_type: { value: 'multi_family', tag: 'measured', source: 'LA County Assessor' }, unit_label: { value: '2', tag: 'owner-confirmed', source: 'Owner (typed with the address)' } } });
const LA = (value, more = {}) => ({ value, tag: 'measured', source: 'LA County Assessor', ...more }), MAYBE = (value, method) => ({ value, tag: 'estimated', source: 'LA County Assessor', method });
await scenario('a 3-bedroom and a 1-bedroom home on record: each at its own rent, the total both ways, and no "possible" second home', async (page) => {
  await open(page, FX.house.address);
  await page.waitForFunction(() => /\$4,000/.test(document.querySelector('[data-space="units"]')?.textContent ?? ''));
  assert.match(await text(page, '[data-space="units"]'), /^1 home to rent \$2,550 to \$4,000 \/month 2 homes on record: 3-bedroom \$4,000; 1-bedroom \$2,550; you keep one/);
  assert.equal(await page.locator('[data-space="second_home"]').count(), 0);
  const [, low, high] = /^If you live in the 3-bedroom: \$([\d,]+)\. If you live in the 1-bedroom: \$([\d,]+)\.$/.exec(await text(page, '#ys-lives-in')), n = (s) => Number(s.replace(',', ''));
  assert.equal(n(high) - n(low), 1450); assert.equal(await text(page, '#ys-total'), `$${low} to $${high} a month`);
  await page.click('[data-ys-src="s-units"] summary');
  assert.match(await text(page, '[data-ys-src="s-units"]'), /Assessor record of building 1: 1 home, 3 bedrooms.*Assessor record of building 2: 1 home, 1 bedroom/);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'two-homes.png'), fullPage: false });
  await page.click('#ys-live-no');
  assert.match(await text(page, '[data-space="units"]'), /^2 homes to rent \$6,550 \/month/); assert.equal(await page.locator('#ys-lives-in').count(), 0);
}, undefined, { change: { units: LA(2), bedrooms: LA(4), living_area_sqft: LA(2000), property_type: LA('multi_family'), use_code: LA('0200'),
  building_records: LA([{ building: 1, units: 1, beds: 3, sqft: 1400, year: 1948 }, { building: 2, units: 1, beds: 1, sqft: 600, year: 1960 }], { hidden: true }),
  adu_present: MAYBE(true, 'second living-area record on the county record (record 2: 600 sq ft)'), adu_area_sqft: MAYBE(600, 'living area of the second improvement record (SQFTmain2)'), adu_bedrooms: MAYBE(1, 'bedrooms of the second improvement record (Bedrooms2)') } });
const OUTSIDE = { jurisdiction: { value: { country: 'US', state: 'CA', countyFips: '06059', county: 'Orange County', city: 'Example City' }, tag: 'measured', source: 'example' }, use_code: gone, property_type: gone };
await scenario('outside Los Angeles County a house on the map is taken as one; "change" asks as before, and the answer given then stays', async (page) => {
  await page.addInitScript(() => { window.__mapHouse = { kind: 'house', value: 'house', source: 'OpenStreetMap building tag via Overture Maps' }; });
  await open(page, FX.house.address);
  await page.waitForSelector('[data-space="rooms"]');
  assert.equal(await text(page, '#ys-taken'), 'Taken as a house (OpenStreetMap building tag via Overture Maps) — change');
  assert.equal(await page.locator('#ys-notice').count(), 0);
  if (SHOTS) await page.locator('#your-spaces').screenshot({ path: path.join(SHOTS, 'taken-as-a-house.png') });
  const total = await text(page, '#ys-total');
  await page.click('#ys-taken-change');
  assert.match(await text(page, '#ys-notice'), /does not say this is a home/);
  assert.equal(await page.locator('[data-space], [data-add], #ys-total').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'ys-is-home');
  assert.deepEqual(await page.locator('#your-spaces .ys-chip').allInnerTexts(), ['It is a home', 'It is not a home']);
  await page.click('#ys-is-home'); await page.waitForSelector('[data-space="rooms"]');
  assert.equal(await text(page, '#ys-total'), total);
  assert.equal(await page.locator('#ys-taken').count(), 0, 'now it is the owner who said so');
  await page.click('#ys-is-home');
  assert.match(await text(page, '#ys-notice'), /You said this is not a home/);
}, undefined, { change: OUTSIDE });
const none = { value: null, tag: 'unavailable', source: 'none' };
const OUTSIDE_HOUSE = { ...OUTSIDE, property_type: { value: 'single_family', tag: 'measured', source: 'example' }, bedrooms: none, units: none }, HUD_RENTS = [2350, 2410, 2840, 3860, 4600];
await scenario('outside Los Angeles County the ZIP\'s HUD rent stands beside the 12-month lease and follows the bedroom count', async (page) => {
  await page.addInitScript((a) => { window.__address = a; window.__zip = a.slice(-5); window.__mapHouse = { kind: 'house', value: 'house', source: 'OpenStreetMap building tag via Overture Maps' }; }, `${FX.house.address} 92701`);
  await open(page, FX.house.address); await ready(page);
  const row = async (id) => { await page.waitForSelector(`[data-feas-row="${id}"]`, { state: 'attached' }); return (await page.locator(`[data-feas-row="${id}"]`).textContent()).replace(/\s+/g, ' '); };
  const earn = async () => { await page.click('#next-earn'); await page.waitForSelector('#feasibility', { state: 'attached' }); };
  await earn();
  const net = await page.locator('#feas-headline-block').textContent(), first = await row('entire_home--lease');
  assert.match(first, /Benchmark: \$3,860 a month .*HUD Small Area Fair Market Rents FY2026, ZIP 92701, for 3 bedrooms \(assumed: no record gives a count/);
  assert.match(await page.locator('#long-stay-note').textContent(), /for ZIP 92701, not this home's rent/);
  assert.doesNotMatch(await row('entire_home--30plus'), /Benchmark/);
  await page.goBack(); await page.click('#ys-bedrooms-up'); await earn();
  assert.match(await row('entire_home--lease'), /Benchmark: \$4,600 a month .*for 4 bedrooms \(bedrooms: you said\)/);
  assert.equal(await page.locator('#feas-headline-block').textContent(), net, 'a benchmark moves no total');
}, undefined, { change: OUTSIDE_HOUSE, hud: async () => HUD_RENTS });
await scenario('outside Los Angeles County the 2021 cost is labelled with its year on the card and in the total, with no payback', async (page) => {
  await page.addInitScript((a) => { window.__address = a; window.__zip = a.slice(-5); window.__mapHouse = { kind: 'house', value: 'house', source: 'OpenStreetMap building tag via Overture Maps' }; }, `${FX.house.address} 92701`);
  await open(page, FX.house.address); await ready(page);
  assert.match(await text(page, '[data-add="adu"]'), /Cost about \$200k \(2021 dollars\), .*Payback not shown: the only cost on file is from 2021/); assert.doesNotMatch(await text(page, '[data-add="adu"]'), /Pays back/);
  assert.match(await text(page, '#your-spaces .ys-add'), /for about \$200k \(2021 dollars\)/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
}, { width: 390, height: 844 }, { change: OUTSIDE_HOUSE, hud: async () => HUD_RENTS });
let letIn = null;
await scenario('outside Los Angeles County the earnings view is drawn again only for rents that came or a new bedroom count, in silence, and what is typed stays', async (page) => {
  await page.addInitScript((a) => { window.__address = a; window.__zip = a.slice(-5); window.__mapHouse = { kind: 'house', value: 'house', source: 'OpenStreetMap building tag via Overture Maps' }; }, `${FX.house.address} 92701`);
  const told = () => page.evaluate(() => window.__told), draws = () => page.evaluate(() => window.__draws);
  const benchmark = (re) => page.waitForFunction((t) => new RegExp(t).test(document.querySelector('[data-feas-row="entire_home--lease"]')?.textContent ?? ''), re);
  await open(page, FX.house.address);
  await page.waitForSelector('#ys-bedrooms-up');
  assert.equal(await told(), 0, 'an address alone is not news');
  await page.click('#next-earn'); await page.waitForSelector('#feasibility', { state: 'attached' });
  // every drawing of the view replaces its content; every word to a screen reader is a change of the status line
  await page.evaluate(() => { window.__draws = 0; window.__said = 0; new MutationObserver(() => { window.__draws++; }).observe(document.getElementById('view-earn'), { childList: true }); new MutationObserver(() => { window.__said++; }).observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true }); });
  const status = await page.locator('#status').textContent();
  const typed = await page.evaluate(() => { const i = [...document.querySelectorAll('#view-earn input[id]')].find((x) => /^(text|number)$/.test(x.type)); for (let d = i.closest('details'); d; d = d.parentElement.closest('details')) d.open = true; i.focus(); i.value = '12'; return i.id; });
  await page.waitForTimeout(100);
  letIn(); await benchmark('Benchmark: \\$3,860 a month');
  assert.deepEqual([await told(), await draws()], [1, 1], 'the rents came: one call, one drawing');
  assert.deepEqual(await page.evaluate(() => [document.activeElement.id, document.activeElement.value]), [typed, '12']);
  assert.equal(await page.locator('#status').textContent(), status);
  await page.evaluate(() => document.getElementById('ys-bedrooms-up').click()); await benchmark('Benchmark: \\$4,600 a month');
  assert.deepEqual([await told(), await draws()], [2, 2], 'a new bedroom count: one more');
  await page.evaluate(() => document.getElementById('ys-has-pool').click()); await page.waitForTimeout(100);
  assert.deepEqual([await told(), await draws()], [2, 2], 'another answer: none');
  assert.equal(await page.evaluate(() => window.__said), 0);
  // back on the property view, another address in the same ZIP: its rents are told of once, and the hidden earnings view is not drawn
  await page.goBack(); await page.waitForSelector('#property'); const before = await draws();
  await page.evaluate((a) => { window.__address = `${a} 92701`; document.getElementById('address').value = a; document.getElementById('address-submit').click(); }, FX.smallHouse.address);
  await page.waitForFunction(() => window.__told === 3); await page.waitForTimeout(300);
  assert.deepEqual([await told(), await draws()], [3, before]);
}, undefined, { change: OUTSIDE_HOUSE, hud: () => (letIn ? HUD_RENTS : new Promise((r) => { letIn = () => r(HUD_RENTS); })) });
await scenario('a ZIP of the Los Angeles metro table that crosses the county line: nothing beside the lease of a home in Orange County', async (page) => {
  await page.addInitScript((a) => { window.__address = a; window.__zip = a.slice(-5); window.__mapHouse = { kind: 'house', value: 'house', source: 'OpenStreetMap building tag via Overture Maps' }; }, `${FX.house.address} 90630`);
  await open(page, FX.house.address); await page.waitForFunction(() => document.getElementById('ys-total') && !/Looking up rents/.test(document.getElementById('ys-total').textContent));
  for (const [id, use] of [['rooms', 'monthly room rent'], ['home', 'monthly rent']]) {
    assert.doesNotMatch(await text(page, `[data-space="${id}"] .ys-money`), /\$/, id);
    assert.ok((await text(page, `[data-space="${id}"]`)).includes(`Price not available yet: ${use}`), id);
  }
  const card = await page.locator('#your-spaces').textContent();
  assert.doesNotMatch(card, /Small Area Fair Market|4,210|2,806|did not load/);
  await page.click('#next-earn'); await page.waitForSelector('[data-feas-row="entire_home--lease"]', { state: 'attached' });
  assert.doesNotMatch(await page.locator('[data-feas-row="entire_home--lease"]').textContent(), /Benchmark/);
  assert.equal(await page.evaluate(() => window.__told), 0);
}, undefined, { change: OUTSIDE_HOUSE });
await scenario('"It is not a home" clears the spaces and the picks, and holds when the same address is looked up again and its parcel comes late', async (page) => {
  await page.addInitScript(() => { window.__zip = '92701'; window.__mapHouse = { kind: 'house', value: 'house', source: 'OpenStreetMap building tag via Overture Maps' }; });
  // the app fills the Host Console link in at the press: a link of that name, pressed, shows what it would carry
  const carried = () => page.evaluate(() => { const a = Object.assign(document.createElement('a'), { id: 'add-to-host' }); a.setAttribute('href', '#add=1'); document.body.append(a); a.dispatchEvent(new Event('pointerdown', { bubbles: true })); const t = new URLSearchParams(a.getAttribute('href').slice(1)).get('picks'); a.remove(); return t && JSON.parse(t); });
  const saidNo = async () => { assert.match(await page.locator('#ys-notice').textContent(), /You said this is not a home/); assert.equal(await page.locator('[data-space], [data-add], #ys-total').count(), 0); };
  await open(page, FX.house.address);
  await page.waitForFunction(() => /\$/.test(document.querySelector('[data-space="rooms"] .ys-money')?.textContent ?? ''));
  const before = await carried();
  assert.ok(before.picks.rooms); assert.equal(before.said.isHome, true, 'the map\'s yes goes along as a tapped one');
  await page.click('#ys-taken-change'); await page.click('#ys-not-home'); await saidNo();
  assert.equal(await carried(), null);
  const again = async (parcel) => {
    await page.evaluate(([p, a]) => { window.__change = { ...window.__change, parcel_id: p }; document.getElementById('address').value = a; document.getElementById('address-submit').click(); }, [parcel, FX.house.address]);
    await page.waitForTimeout(1500); await page.waitForSelector('#ys-notice', { state: 'attached' });
  };
  await again(gone); await saidNo();
  await again(FX.house.attributes.parcel_id); await saidNo();
}, undefined, { change: OUTSIDE, hud: async () => HUD_RENTS });
await scenario('outside Los Angeles County with no class on the map the page asks as before', async (page) => {
  await open(page, FX.house.address);
  await stillNotAHome(page);
  assert.equal(await page.locator('#ys-taken').count(), 0);
}, undefined, { change: OUTSIDE });
await scenario('two manual entries in a row: "It is a home" stays with its own address, and no address keeps no answer', async (page) => {
  const manual = async (address) => {
    if (!(await page.locator('#manual-start').isVisible())) await page.goto(`${ORIGIN}/estimate/`);
    await page.fill('#address', address); await page.click('#manual-start'); await page.waitForSelector('#property');
  };
  const again = async (address) => { await page.evaluate((a) => { document.getElementById('address').value = a; document.getElementById('manual-start').click(); document.getElementById('manual-start').click(); }, address); await page.waitForTimeout(300); };
  await manual('1 Example St, Los Angeles, CA 90012');
  await page.click('#ys-is-home'); await page.waitForSelector('[data-space="rooms"]');
  await again('2 Example St, Los Angeles, CA 90012');
  assert.match(await page.locator('#ys-notice').textContent(), /does not say this is a home/);
  await again('');
  assert.equal(await page.locator('#your-spaces').isVisible(), false);
  await again('1 Example St, Los Angeles, CA 90012');
  assert.equal(await page.locator('#ys-notice').count(), 1, 'coming back asks again');
});
await scenario('a slow photo holds nothing back: the spaces and the total are there while it loads, then it takes its place', async (page) => {
  await open(page, '700 Example Ave, Los Angeles, CA 90099');
  await page.waitForSelector('#ys-total');
  await page.waitForFunction(() => document.querySelector('.ys-photonote')?.textContent === 'Loading the photo…' && document.querySelector('#lot-map .lm-photonote')?.textContent === 'Loading the photo…');
  assert.ok(await page.locator('#ys-list li').count() > 0);
  await page.waitForSelector('.ys-photo canvas', { state: 'attached' });
  await page.waitForFunction(() => document.querySelector('.ys-photonote').textContent === '' && document.querySelector('#lot-map .lm-photonote').textContent === '');
}, undefined, { photo: true, photoDelay: 2500 });

await scenario('a photo that does not come: said once in plain words, everything else stays', async (page) => {
  await open(page, '700 Example Ave, Los Angeles, CA 90099');
  await page.waitForFunction(() => document.querySelector('.ys-photonote')?.textContent === 'Photo not available right now' && document.querySelector('#lot-map .lm-photonote')?.textContent === 'Photo not available right now');
  assert.ok(await page.locator('#ys-list li').count() > 0);
});

await scenario('the photo under the spaces is the lot map\'s own: one request, and it stays after a tap', async (page, photos) => {
  await open(page, FX.house.address);
  await page.waitForSelector('.ys-photo canvas');
  await page.click('#ys-live-no');
  assert.equal(await page.locator('.ys-photo canvas').count(), 1);
  assert.equal(photos.length, 1);
}, undefined, { photo: true });
await scenario('?spaces=0 hides it', async (page) => {
  await open(page, FX.house.address, '?spaces=0');
  assert.equal(await page.locator('#your-spaces').isVisible(), false);
});
await browser.close(); server.close();
console.log(`${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
