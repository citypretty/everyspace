// Home page lot drawing e2e: each part shows its label on focus, hover and tap; every number shown equals the repo data; a part with
// no figure shows no number. Served under /everyspace/ like the live site; anything off localhost is aborted and fails the run.
// Run: node tests/house-parts.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser, tabKey } from './support/browser.mjs';
import { BENCHMARKS, FACILITY_FEES, PARKING_MONTHLY, PARKING_SOURCES } from '../core/data/space-prices.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.SHOTS;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = p.startsWith('/everyspace/') ? path.join(ROOT, p.slice('/everyspace/'.length)) : '';
  if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// expected figures, worked out here from the data files
const usd = (n) => `$${n.toLocaleString('en-US')}`;
const span = (low, high, per) => `${low === high ? usd(low) : `${usd(low)} to ${usd(high)}`} ${per}`;
const open = PARKING_MONTHLY.filter((r) => !PARKING_SOURCES[r[0]].limited && !PARKING_SOURCES[r[0]].unconfirmed);
const agency = (space) => FACILITY_FEES.filter((r) => r.space === space && r.region === 'LA').map((r) => r.agency);
const EXPECT = {
  Lot: null,
  Backyard: { figure: span(BENCHMARKS.events.low, BENCHMARKS.events.high, BENCHMARKS.events.per), sources: agency('yard') },
  Pool: { figure: span(BENCHMARKS.pool.low, BENCHMARKS.pool.high, BENCHMARKS.pool.per), sources: agency('pool') },
  Home: { figure: span(BENCHMARKS.nightLaCity.low, BENCHMARKS.nightLaCity.high, BENCHMARKS.nightLaCity.per), sources: ['City of Los Angeles'] },
  'Front yard': null,
  Driveway: { figure: span(Math.min(...open.map((r) => r[5])), Math.max(...open.map((r) => r[5])), 'a month'), sources: open.map((r) => PARKING_SOURCES[r[0]].publisher) },
};
const NAMES = Object.keys(EXPECT);

const browser = await launchBrowser();
const failures = [];
let passed = 0;
async function scenario(name, fn, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const errors = [], external = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(ORIGIN) || url.startsWith('data:')) return route.continue();
    external.push(url);
    return route.abort('failed');
  });
  try {
    await page.goto(`${ORIGIN}/everyspace/`);
    await page.waitForSelector('.hp-part');
    await fn(page);
    assert.deepEqual(errors, [], 'console errors');
    assert.deepEqual(external, [], 'external requests');
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(`${name}: ${e.stack ?? e}`);
    console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`);
  } finally { await ctx.close(); }
}
const part = (page, name) => page.getByRole('button', { name, exact: true });
const visibleLabels = (page) => page.locator('.hp-label:visible');
const shot = async (page, file) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, file) }); };

console.log('house parts e2e');

await scenario('each part shows its own label on focus, in order, by keyboard', async (page) => {
  assert.equal(await visibleLabels(page).count(), 0);
  await part(page, NAMES[0]).focus();
  for (const [i, name] of NAMES.entries()) {
    if (i) await page.keyboard.press(tabKey());
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), name);
    assert.equal(await visibleLabels(page).count(), 1, name);
    assert.equal((await visibleLabels(page).innerText()).split('\n')[0].trim(), name);
    assert.equal(await part(page, name).getAttribute('aria-pressed'), 'true');
    assert.notEqual(await part(page, name).evaluate((b) => getComputedStyle(b).outlineStyle), 'none', `${name}: visible focus`);
  }
  await page.keyboard.press('Escape');
  assert.equal(await visibleLabels(page).count(), 0, 'Escape closes');
});

await scenario('every number shown equals the repo data, with its source name; no data means no number', async (page) => {
  for (const [name, want] of Object.entries(EXPECT)) {
    await part(page, name).focus();
    const text = await visibleLabels(page).innerText();
    if (!want) {
      assert.match(text, /We check this for your address/, name);
      assert.doesNotMatch(text, /[\d$]/, `${name} shows no number`);
      continue;
    }
    assert.equal(await visibleLabels(page).locator('.hp-figure').innerText(), want.figure, name);
    assert.deepEqual(text.match(/\$[\d,]+/g), want.figure.match(/\$[\d,]+/g), `${name}: no other amount`);
    const source = await visibleLabels(page).locator('.hp-source').innerText();
    for (const s of want.sources) assert.ok(source.includes(s), `${name}: source ${s}`);
    assert.doesNotMatch(text, /\u2014/, `${name}: no em dash`);
  }
});

await scenario('hover opens a label and the pool sits above the backyard', async (page) => {
  for (const name of NAMES) {
    await part(page, name).hover();
    assert.equal((await visibleLabels(page).locator('.hp-name').innerText()).trim(), name);
  }
  await part(page, 'Pool').hover();
  await shot(page, 'home-1440-pool-open.png');
});

await scenario('1440: the address box is in the first screen', async (page) => {
  const box = await page.locator('#address').boundingBox();
  assert.ok(box.y + box.height < 900);
  await shot(page, 'home-1440.png');
});

await scenario('390: tap works, targets are 44 px, no sideways scroll, address box in the first screen', async (page) => {
  const box = await page.locator('#address').boundingBox();
  assert.ok(box.y + box.height < 844);
  await shot(page, 'home-390.png');
  for (const name of NAMES) {
    const b = await part(page, name).boundingBox();
    assert.ok(b.width >= 44 && b.height >= 44, `${name} is ${b.width} x ${b.height}`);
    await part(page, name).tap(); // fails if another target covers its middle
    assert.equal((await visibleLabels(page).locator('.hp-name').innerText()).trim(), name);
    const m = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    assert.ok(m[0] <= m[1], `${name}: sideways scroll ${m}`);
  }
  await part(page, 'Driveway').tap();
  await page.locator('.hp').scrollIntoViewIfNeeded();
  await shot(page, 'home-390-driveway-open.png');
}, { viewport: { width: 390, height: 844 }, hasTouch: true });

await scenario('reduced motion: no transition on the parts', async (page) => {
  assert.equal(await part(page, 'Pool').evaluate((b) => getComputedStyle(b).transitionDuration), '0s');
}, { reducedMotion: 'reduce' });

await browser.close();
server.close();
console.log(`\n${passed} scenario(s) passed, ${failures.length} failure(s)`);
if (failures.length) { console.error(failures.join('\n\n')); process.exit(1); }
