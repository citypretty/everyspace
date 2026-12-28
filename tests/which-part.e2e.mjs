// The estimator page on a parcel with several homes: which part is the host's, for every way of typing a unit. The REAL lookup and the REAL
// core run in the page; only the county's answers are synthetic (tests/support/apartments-world.mjs: 8 homes, 12 bedrooms, invented address).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';
import { apartments, typedAt, STREET } from './support/apartments-world.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (file.startsWith(ROOT) && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' }); fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const browser = await launchBrowser();
const failures = []; let passed = 0;

async function scenario(name, recordUnit, typed, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), page = await ctx.newPage(), errors = [], world = apartments(recordUnit);
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => errors.push(String(e)));
  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(ORIGIN) || url.startsWith('data:')) return route.continue();
    const r = await world(url);
    return route.fulfill({ status: r.status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: await r.text() });
  });
  try {
    await page.goto(`${ORIGIN}/estimate/#address=${encodeURIComponent(typedAt(typed))}`);
    await settled(page); await page.click('#next-earn'); await page.waitForSelector('#earn-headline'); await settled(page);
    await fn(page);
    assert.deepEqual(errors, []);
    passed++; console.log(`  ok   ${name}`);
  } catch (e) { failures.push(`${name}: ${e.stack ?? e}`); console.log(`  FAIL ${name}\n       ${String(e.message).split('\n').slice(0, 6).join('\n       ')}`); } finally { await ctx.close(); }
}
const settled = (page) => page.waitForFunction(() => document.getElementById('progress').hidden && document.getElementById('facts'), null, { timeout: 25000 });
const summary = async (page) => JSON.parse(await page.locator('#feas-summary-json').textContent());
const isOpen = async (page) => {
  assert.equal(await page.locator('#h-earn').innerText(), 'What the whole lot could earn');
  assert.match(await page.locator('#scope-ask').innerText(), /For the whole lot[\s\S]*8 homes/);
  assert.equal(await page.locator('#feas-summary-json, #add-to-host, #open-city-pretty, #scope-shared').count(), 0, 'nothing carries whole-lot figures off the page');
};
/** One unit, on the page, in the summary and in the Host Console link: the same unit, and nothing of the lot. */
const isUnit = async (page, unit) => {
  await page.waitForSelector('#scope-shared'); await settled(page); await page.waitForSelector('#feas-summary-json', { state: 'attached' });
  assert.equal(await page.locator('#scope-ask').count(), 0);
  assert.match(await page.locator('#scope-shared').innerText(), /shared with the other homes — not counted/);
  const s = await summary(page);
  assert.deepEqual([s.ownershipScope, s.unit, s.property.bedrooms, s.property.lotAreaSqft, s.property.backYardSqft, s.property.drivewaySqft, s.property.garage], ['unit', unit, null, null, null, null, null]);
  assert.deepEqual(s.options.filter((o) => /yard|garden|private_room|parking/.test(o.id) && o.grossCentsPerYear).map((o) => o.id), [], 'no income from the shared lot or its bedrooms');
  const q = new URLSearchParams((await page.locator('#add-to-host').getAttribute('href')).split('#')[1]);
  assert.deepEqual([q.get('scope'), q.get('unit')], ['unit', unit]);
};

console.log('which part e2e');
for (const [label, typed] of [['2', ''], ['2', 'Unit 3'], [null, 'Unit 2'], ['2', '#1, 2']]) {
  await scenario(`record unit ${label ?? 'none'}, typed "${typed}": open, as the whole lot; "whole" then closes it`, label, typed, async (page) => {
    await isOpen(page);
    await page.click('#scope-whole'); await settled(page); await page.waitForSelector('#feas-summary-json', { state: 'attached' });
    const s = await summary(page);
    assert.deepEqual([s.ownershipScope, s.unit, s.property.bedrooms.value], ['whole', null, 12]);
    assert.ok(!/unit/i.test(s.address) && s.address.toUpperCase().startsWith(STREET.toUpperCase()), s.address);
  });
}
await scenario('record unit 2, typed "Unit 2": that unit, with nothing of the lot', '2', 'Unit 2', (page) => isUnit(page, '2'));
await scenario('record unit 2, typed "Unit 3", then "One unit": Unit 3, never the record\'s Unit 2', '2', 'Unit 3', async (page) => {
  assert.match(await page.locator('#scope-typed-ask').innerText(), /You typed Unit 3\. The county record lists Unit 2 here/);
  await page.click('#scope-unit'); await isUnit(page, '3');
});
await scenario('record unit 2, no unit typed, then "One unit": one unit, not named after the record', '2', '', async (page) => { await page.click('#scope-unit'); await isUnit(page, null); });
await scenario('"#1, 2" then "One unit": which one is asked, unit 1 is not assumed', null, '#1, 2', async (page) => {
  await page.click('#scope-unit'); await page.waitForSelector('#scope-which');
  await isOpen(page);
  await page.fill('#scope-which', '1 and 2'); await page.click('#scope-which-ok');
  assert.equal(await page.locator('#status').innerText(), 'Type one unit number.');
  await page.fill('#scope-which', '2'); await page.click('#scope-which-ok');
  await isUnit(page, '2');
});

await browser.close(); server.close();
if (failures.length) { console.error(`\n${failures.length} failure(s)\n${failures.join('\n')}`); process.exit(1); }
console.log(`\nall ${passed} which-part scenarios passed`);
