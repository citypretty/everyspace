// Late pool e2e (Chromium via Playwright): the map's answer about a pool arrives after the page stopped waiting for it (6 s) and the host is
// already on the earnings view. A pool that changes the estimate says so in that view, with the old and new totals, until dismissed; an
// answer that brings nothing leaves the page untouched. Invented house; every external host is mocked or ABORTED (which fails the run).
// Run: node tests/late-pool.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pfx = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'core/tests/fixtures/providers', n), 'utf8'));
const HOME = '4321 Example Ave, Los Angeles, CA 90099';
const ring = pfx('synthetic-assessor-sfr.json').features[0].geometry.rings[0];
const mid = [0, 1].map((i) => (Math.min(...ring.map((p) => p[i])) + Math.max(...ring.map((p) => p[i]))) / 2);
const POOL = { status: 200, body: { elements: [{ type: 'node', id: 1, lat: mid[1], lon: mid[0], tags: { leisure: 'swimming_pool' } }] } };
const NOTHING = { status: 400, body: {} }; // refused: could not be checked, and never asked again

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
/** The host is on the earnings view, the page has stopped waiting for the map, and `rec.release(answer)` lets the map answer. */
async function scenario(name, fn, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, stops: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const rec = { external: [], errors: [], maps: 0 };
  const map = new Promise((r) => { rec.release = r; });
  page.on('pageerror', (e) => rec.errors.push(String(e.stack ?? e)));
  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(ORIGIN) || url.startsWith('data:')) return route.continue();
    const send = (a) => route.fulfill({ status: a.status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(a.body) }).catch(() => {});
    if (url.includes('overpass')) { rec.maps++; return send(await map); }
    const h = new URL(url).hostname;
    if (/(^|\.)(planetarycomputer\.microsoft\.com|imagery\.nationalmap\.gov|stac\.overturemaps\.org|amazonaws\.com)$/.test(h)) return send({ status: 404, body: {} });
    const body = answer(url);
    if (body) return send({ status: 200, body });
    rec.external.push(url);
    return route.abort('failed');
  });
  try {
    await page.goto(`${ORIGIN}/estimate/#address=${encodeURIComponent(HOME)}`);
    await page.click('#next-earn:enabled');
    await page.waitForSelector('#earn-headline');
    await page.waitForFunction(() => document.getElementById('progress').hidden, null, { timeout: 15000 });
    await page.waitForTimeout(500); // the photo part (404 here) has ended too
    assert.equal(rec.maps, 1, 'the map was asked and has not answered');
    await fn(page, rec);
    assert.deepEqual(rec.errors, [], 'uncaught page errors');
    assert.deepEqual(rec.external, [], 'unmocked external requests');
    console.log(`  ok   ${name}`);
  } catch (e) { failures.push(`${name}: ${e.stack ?? e}`); console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`); } finally { rec.release(NOTHING); await ctx.close(); }
}
const total = (page) => page.locator('#earn-headline').evaluate((e) => e.textContent.trim());

console.log('late pool e2e');
for (const [size, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
  await scenario(`${size}: a pool found late says so in the earnings view, with the old and new totals, until dismissed`, async (page, rec) => {
    const was = await total(page);
    await page.evaluate(() => window.scrollTo(0, 1500));
    rec.release(POOL);
    const note = page.locator('#late-pool .callout');
    await note.waitFor({ state: 'visible' });
    const now = await total(page), text = await note.innerText();
    assert.notEqual(now, was, 'this pool changes the total');
    assert.ok(text.includes('Pool found on the map (OpenStreetMap) — estimate updated.'), text);
    assert.ok(text.includes(was) && text.includes(now), `${was} -> ${now}: ${text}`);
    const seen = await note.evaluate((e) => { const r = e.getBoundingClientRect(), bar = document.querySelector('.top').getBoundingClientRect(); return { inView: r.top >= bar.bottom && r.bottom <= innerHeight, fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth }; });
    assert.deepEqual(seen, { inView: true, fits: true }, 'in sight though the host had scrolled down');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/late-pool-${size}.png` });
    // it stays: through a change on this view, and there and back again
    await page.locator('#residence-yes').check();
    await page.waitForFunction(() => document.getElementById('residence-yes')?.checked);
    assert.equal(await note.isVisible(), true, 'kept when the view is worked out again');
    await page.locator('#back-property').click(); await page.waitForSelector('#facts'); await page.click('#next-earn');
    await note.waitFor({ state: 'visible' });
    await page.click('#late-pool-dismiss');
    assert.equal(await note.count(), 0);
    await page.locator('#residence-no').check();
    await page.waitForFunction(() => document.getElementById('residence-no')?.checked);
    assert.equal(await note.count(), 0, 'dismissed for good');
  }, viewport);
}

await scenario('starting over clears the notice', async (page, rec) => {
  rec.release(POOL);
  await page.locator('#late-pool .callout').waitFor();
  await page.locator('#back-property').click(); await page.waitForSelector('#facts');
  await page.locator('#manual-start').evaluate((b) => b.click());
  await page.click('#next-earn:enabled');
  await page.waitForSelector('#earn-headline');
  assert.equal(await page.locator('#late-pool .callout').count(), 0);
});

await scenario('no usable late answer: the page is not drawn again and says nothing', async (page, rec) => {
  await page.evaluate(() => { window.__draws = 0; new MutationObserver(() => { window.__draws++; }).observe(document.getElementById('view-earn'), { childList: true }); });
  const answered = page.waitForResponse((r) => r.url().includes('overpass'));
  rec.release(NOTHING);
  await answered; await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.__draws), 0);
  assert.equal(await page.locator('#late-pool .callout').count(), 0);
});

await browser.close();
server.close();
if (failures.length) { console.error(failures.join('\n\n')); process.exit(1); }
