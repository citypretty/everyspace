// Homepage e2e (Chromium via Playwright). Every external host is answered from the recorded core fixtures; anything else
// that leaves localhost is ABORTED and recorded, and the run fails. Never touches a real network.
// Run: node tests/home.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FX = path.join(ROOT, 'core/tests/fixtures/parcel');
const fx = (n) => JSON.parse(fs.readFileSync(path.join(FX, n), 'utf8'));
const VENICE = '99999 Venice Blvd, Los Angeles, CA 90034';
const DEMO = 'https://milessilverman.github.io/everyspace-demo/';

function answer(urlStr) {
  const u = new URL(urlStr);
  const dec = decodeURIComponent(urlStr);
  if (u.hostname === 'nominatim.openstreetmap.org') return { status: 200, body: fx('nominatim-la.json') };
  if (u.hostname.endsWith('lacounty.gov') && dec.includes('CAMS_Locator')) return { status: 200, body: dec.includes('/suggest') ? { suggestions: [] } : { candidates: [] } };
  if (u.hostname.endsWith('lacounty.gov')) return { status: 200, body: fx('arcgis-la-parcel.json') };
  if (u.hostname.includes('overpass')) return { status: 200, body: dec.includes('34.0516') ? fx('overpass-no-features.json') : fx('overpass-la.json') };
  if (/(^|\.)(geo\.fcc\.gov|tigerweb\.geo\.census\.gov|stac\.overturemaps\.org|amazonaws\.com|imagery\.nationalmap\.gov|planetarycomputer\.microsoft\.com)$/.test(u.hostname)) return { status: 404, body: {} }; // other data sources: "not here"
  return null;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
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
const allExternal = [];
async function scenario(name, fn, { viewport = { width: 1280, height: 900 }, javaScriptEnabled = true } = {}) {
  const ctx = await browser.newContext({ viewport, javaScriptEnabled });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  const rec = { external: [], mocked: [], consoleErrors: [], pageErrors: [], local: [] };
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 404/.test(m.text())) rec.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => rec.pageErrors.push(String(e)));
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(ORIGIN) || url.startsWith('data:')) { rec.local.push(url); return route.continue(); }
    const a = answer(url);
    if (!a) { rec.external.push(url); allExternal.push(url); return route.abort('failed'); }
    rec.mocked.push(url);
    return route.fulfill({ status: a.status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(a.body) });
  });
  try {
    await fn(page, rec, ctx);
    assert.deepEqual(rec.consoleErrors, [], 'console errors');
    assert.deepEqual(rec.pageErrors, [], 'uncaught page errors');
    assert.deepEqual(rec.external, [], 'unmocked external requests');
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(`${name}: ${e.stack ?? e}`);
    console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`);
  } finally { await ctx.close(); }
}
const storageEmpty = (page) => page.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0 && document.cookie === '');
const nominatimCalls = (rec) => rec.mocked.filter((u) => u.includes('nominatim')).length;

console.log('home e2e');

await scenario('homepage renders: no console errors, no requests off localhost, nothing stored', async (page, rec) => {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('#address');
  assert.equal(await page.locator('h1').innerText(), 'What could your property earn?');
  assert.equal(await page.locator('form').count(), 1);
  assert.equal(await page.locator('label[for="address"]').count(), 1);
  assert.equal(await page.getAttribute('#address', 'autocomplete'), 'street-address');
  assert.equal(await page.getAttribute('#address', 'required'), '');
  const map = page.getByRole('img', { name: /example lot/i });
  assert.ok(await map.evaluate((image) => image.complete && image.naturalWidth > 0), 'local lot drawing loaded');
  const formBounds = await page.locator('#home-form').boundingBox();
  // the first screen: the demo on the left; the address box, with the lot map under it, on the right
  const demoBounds = await page.locator('#how-it-works-demo').boundingBox(), mapBounds = await map.boundingBox();
  assert.ok(demoBounds.x + demoBounds.width < formBounds.x, 'desktop: the form beside the demo');
  assert.ok(mapBounds.x > demoBounds.x + demoBounds.width && mapBounds.y >= formBounds.y + formBounds.height, 'desktop: the map under the form, in the same column');
  // the address box still leads: only the booking button above the title comes before it, and the form holds the one filled button
  const lead = await page.evaluate(() => {
    const controls = [...document.querySelectorAll('#main a[href], #main button, #main input, #main select')];
    const fill = (e) => getComputedStyle(e).backgroundColor;
    const accent = fill(document.querySelector('#home-form .btn.primary'));
    const area = (e) => { const r = e.getBoundingClientRect(); return r.width * r.height; };
    return { first: controls.filter((e) => !e.closest('#book-call-slot'))[0].id, filled: controls.filter((e) => fill(e) === accent).map((e) => e.textContent.trim()),
      ratio: area(document.querySelector('.home-entry')) / area(document.querySelector('#book-call-slot button')) };
  });
  assert.equal(lead.first, 'address', 'the address box is the first control after the booking button');
  assert.deepEqual(lead.filled, ['Find my property'], 'one filled button on the first screen');
  assert.ok(lead.ratio > 5, `the address card is far larger than the booking button (${lead.ratio})`);
  assert.equal(rec.external.length + rec.mocked.length, 0, 'no external or mocked request');
  assert.ok(rec.local.every((u) => !/everyspace\.html/.test(u)));
  assert.equal(await storageEmpty(page), true, 'no storage or cookies');
  assert.match(await page.title(), /Everyspace/);
});

await scenario('Host Console link and attribution', async (page) => {
  await page.goto(`${ORIGIN}/`);
  // the header's button bar: the name leads home, the current page is marked, the Host Console is one tap away
  assert.equal(await page.getAttribute('header.top a.logo', 'href'), './');
  assert.deepEqual(await page.locator('header.top nav a').evaluateAll((els) => els.map((a) => [a.textContent.trim(), a.getAttribute('href'), a.getAttribute('aria-current')])), [['Estimate', '#address', 'page'], ['Host Console', 'host/', null]]);
  assert.equal(await page.getByRole('link', { name: 'Manage your spaces' }).getAttribute('href'), 'host/');
  assert.equal(await page.getByRole('link', { name: 'See the earlier demo' }).count(), 0);
  assert.match(await page.locator('#attribution').innerText(), /Property data: Los Angeles County public GIS services\. Bus and train stops: Caltrans, California Transit Stops\. Map data © OpenStreetMap contributors \(ODbL\)\./);
});

await scenario('submit goes to the estimator: lookup runs once, profile shows, address leaves the URL', async (page, rec) => {
  await page.goto(`${ORIGIN}/`);
  await page.fill('#address', VENICE);
  await page.press('#address', 'Enter');
  await page.waitForURL(/\/estimate\//);
  await page.waitForSelector('#facts');
  assert.equal(await page.inputValue('#address'), VENICE);
  assert.equal(nominatimCalls(rec), 1, 'geocoded once');
  assert.ok(!page.url().includes('address') && !page.url().includes('Venice'), `address removed from URL: ${page.url()}`);
  assert.equal(await page.evaluate(() => location.hash + location.search), '');
  assert.equal(await page.locator('a:text("Start over")').getAttribute('href'), '../');
  assert.equal(await storageEmpty(page), true);
  await page.waitForTimeout(400);
  assert.equal(nominatimCalls(rec), 1, 'still once');
});

await scenario('without JavaScript the form says so and the address leaves the page nowhere', async (page, rec) => {
  await page.goto(`${ORIGIN}/`);
  assert.match(await page.locator('#home-form').innerText(), /needs JavaScript/);
  await page.fill('#address', VENICE);
  await page.press('#address', 'Enter');
  await page.waitForURL(/\/estimate\//);
  assert.equal(new URL(page.url()).search + new URL(page.url()).hash, '');
  assert.ok(!rec.local.some((u) => /address=/.test(u)), 'no request carries the address');
  assert.equal(rec.mocked.length, 0, 'no lookup');
}, { javaScriptEnabled: false });

await scenario('form semantics: labelled, native GET fallback, required, capped, whitespace-only is refused', async (page, rec) => {
  await page.goto(`${ORIGIN}/`);
  const f = await page.evaluate(() => { const form = document.getElementById('home-form'); const i = document.getElementById('address'); return { action: form.getAttribute('action'), method: form.method, name: i.name, maxlength:i.maxLength, type: i.type, required: i.required, labelFor: document.querySelector('label[for="address"]').textContent.trim(), buttons: [...form.querySelectorAll('button')].map((b) => [b.type, b.textContent.trim()]) }; });
  // The box has no name, so a press without the script sends nothing typed.
  assert.deepEqual(f, { action: 'estimate/', method: 'get', name: '',maxlength: 300, type: 'text', required: true, labelFor: 'Property address', buttons: [['submit', 'Find my property']] });
  await page.fill('#address', '   ');
  await page.click('button[type=submit]');
  assert.equal(new URL(page.url()).pathname, '/', 'whitespace-only address does not leave the homepage');
  assert.equal(await page.evaluate(() => document.getElementById('address').validity.valid), false);
  await page.fill('#address', '');
  await page.click('button[type=submit]');
  assert.equal(new URL(page.url()).pathname, '/', 'empty address does not leave the homepage');
  assert.equal(rec.mocked.length + rec.external.length, 0);
});

await scenario('homepage says where the address goes and promises nothing it does not do', async (page) => {
  await page.goto(`${ORIGIN}/`);
  const t = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  assert.match(t, /Start typing and pick your address/);
  assert.match(t, /Nothing you enter is saved\. While you type, the text is sent to Los Angeles County's public address service to suggest matches\. Your property is looked up only when you press the button: the address goes to Los Angeles County's public map services, and addresses they cannot find go to OpenStreetMap's public search\./);
  assert.match(t, /Free · No sign-up · Your address is not saved/);
  assert.doesNotMatch(t, /sign in|log in|your account|save your|we will email|subscribe/i, 'no account or save promise');
  assert.doesNotMatch(t, /earlier demo/i);
  assert.equal(await page.locator('a[href^="http"]').count(), 0, 'homepage links are local');
  assert.match(t, /surfboards/);
  assert.match(t, /weekdays could rent by the hour/);
  const earnings = page.getByRole('region', { name: 'What can earn' });
  assert.equal(await earnings.getByRole('listitem').count(), 7);
  assert.equal(await earnings.locator('a, button, [role="button"], [tabindex]').count(), 0, 'earnings labels are static');
});

await scenario('typed markup reaches the estimator as text', async (page, rec) => {
  await page.goto(`${ORIGIN}/`);
  await page.fill('#address', '<img src=x onerror=window.__pwn=1>');
  await page.press('#address', 'Enter');
  await page.waitForURL(/\/estimate\//);
  await page.waitForSelector('#facts, #confirm-yes, #cand-none');
  assert.equal(await page.evaluate(() => window.__pwn), undefined);
  assert.equal(await page.locator('img[src="x"]').count(), 0);
});

await scenario('390 px wide: the full-width form and privacy note come before the map', async (page) => {
  await page.goto(`${ORIGIN}/`);
  const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, left: document.querySelector('h1').getBoundingClientRect().left }));
  assert.ok(m.sw <= m.cw, `scrollWidth ${m.sw} > ${m.cw}`);
  assert.equal(m.left, 20, '20 px gutter');
  const form = await page.locator('#home-form').boundingBox();
  const button = await page.getByRole('button', { name: 'Find my property' }).boundingBox();
  const note = await page.getByText('Free · No sign-up · Your address is not saved').boundingBox();
  const map = await page.getByRole('img', { name: /example lot/i }).boundingBox();
  assert.equal(button.width, form.width, 'submit button spans the form');
  assert.ok(button.y + button.height < note.y && note.y + note.height < map.y, 'form and note appear above the map');
}, { viewport: { width: 390, height: 800 } });

await scenario('dark mode follows the colour scheme', async (page) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`${ORIGIN}/`);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(11, 16, 22)');
});

await scenario('old everyspace.html redirects to the demo', async (page) => {
  const html = fs.readFileSync(path.join(ROOT, 'everyspace.html'), 'utf8');
  assert.match(html, new RegExp(`http-equiv="refresh"[^>]*${DEMO.replace(/[.]/g, '\\.')}`));
  assert.ok(html.split('\n').length < 25);
});

await browser.close();
server.close();
console.log(`\n${passed} scenario(s) passed, ${failures.length} failure(s)`);
if (allExternal.length) failures.push(`unmocked external requests: ${allExternal.join(', ')}`);
if (failures.length) { console.error(failures.join('\n\n')); process.exit(1); }
