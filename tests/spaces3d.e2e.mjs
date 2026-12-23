// Spaces in 3D prototype, in a real browser at 390 and 1440 px: tick, clash, edit, export. Anything off localhost fails the run.
// Run: node tests/spaces3d.e2e.mjs     (SHOTS=/some/folder also saves pictures; PORT defaults to 4217)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser, browserName } from './support/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.SHOTS;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  let file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (file.startsWith(ROOT) && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((ok, no) => server.once('error', no).listen(Number(process.env.PORT ?? 4217), '127.0.0.1', ok));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const browser = await launchBrowser();
const failures = [];

async function scenario(name, options, fn) {
  const ctx = await browser.newContext({ acceptDownloads: true, ...options }), page = await ctx.newPage(), bad = [];
  page.setDefaultTimeout(10000);
  // "readback" is a hint about the speed test reading pixels, which the page itself never does
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/readback/.test(m.text())) bad.push(m.text()); });
  page.on('pageerror', (e) => bad.push(String(e)));
  page.on('request', (r) => { if (!/^(data|blob):/.test(r.url()) && !r.url().startsWith(ORIGIN)) bad.push(`left the page: ${r.url()}`); });
  try {
    await page.goto(`${ORIGIN}/lab/spaces3d/`);
    await page.waitForFunction(() => Number(document.querySelector('#picture')?.dataset.frames) > 0);
    await fn(page);
    assert.deepEqual(bad, [], 'console errors or outside requests');
    console.log(`  ok   ${name}`);
  } catch (e) { failures.push(name); console.log(`  FAIL ${name}\n${e.stack}`); } finally { await ctx.close(); }
}
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const frames = (page) => page.evaluate(() => Number(document.querySelector('#picture').dataset.frames));
const rules = (page) => page.locator('#problems li').evaluateAll((l) => l.map((x) => x.dataset.rule));
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); } };
async function tapPart(page, id) {
  await page.locator('#picture').scrollIntoViewIfNeeded();
  await settle(page);
  const [x, y] = await page.evaluate((i) => window.spaces3d.view.centreOf(i), id);
  await page.locator('#picture').click({ position: { x, y } });
}
async function download(page, button) {
  const [d] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
  return { name: d.suggestedFilename(), data: JSON.parse(fs.readFileSync(await d.path(), 'utf8')) };
}

console.log('spaces3d e2e');
for (const width of [390, 1440]) {
  const phone = width === 390;
  await scenario(`${width}: tick in the picture and the list, see clashes, edit, export`, { viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone }, async (page) => {
    assert.equal(await page.getAttribute('meta[name=robots]', 'content'), 'noindex');
    assert.equal(await page.getAttribute('#mode-flat', 'aria-pressed'), String(phone), 'flat plan first on a phone');
    await shot(page, `${width}-start`);

    // picture -> list
    await tapPart(page, 'pool');
    assert.equal(await page.locator('[data-id=pool] [type=checkbox]').isChecked(), true);
    assert.match(await page.innerText('#status'), /Pool ticked\. 1 ticked, 0 clashes/);
    // list -> picture
    await page.getByRole('checkbox', { name: /^House/ }).check();
    assert.deepEqual(await page.evaluate(() => [...window.spaces3d.view.state.selected]), ['pool', 'house']);
    assert.deepEqual(new Set(await rules(page)), new Set(['shared_entrance', 'shared_amenity', 'parking', 'privacy']));
    await page.locator('[data-id=yard] [type=checkbox]').check();
    await page.locator('[data-id=event_area] [type=checkbox]').check();
    const now = await rules(page);
    for (const r of ['double_booking', 'overlap']) assert.ok(now.includes(r), r);
    assert.match(await page.innerText('#problems'), /Event area \(imagined\)/);

    // details: no invented interior, the owner's words are recorded
    await page.getByRole('button', { name: 'Details for House' }).click();
    const box = page.locator('[data-id=house] .details');
    assert.match(await box.innerText(), /No floor plan provided/);
    await box.getByLabel('Height (ft)').fill('25');
    await box.getByRole('button', { name: 'Save size' }).click();
    assert.match(await page.innerText('[data-id=house] small'), /estimated .* 25 ft tall/);
    await box.getByLabel('Width (ft)').fill('abc');
    await box.getByRole('button', { name: 'Save size' }).click();
    assert.match(await box.getByRole('alert').innerText(), /Type sizes in feet/);
    await box.getByRole('button', { name: 'I confirm this' }).click();
    await box.getByLabel('Note').fill('<b>Measured</b> with a tape');
    await box.getByRole('button', { name: 'Add note' }).click();
    assert.match(await box.innerText(), /Note: <b>Measured<\/b> with a tape/);
    await page.getByRole('button', { name: 'Details for Event area (imagined)' }).click();
    assert.equal(await page.getByRole('button', { name: 'Imagined parts cannot be confirmed' }).isDisabled(), true);

    // files
    const geo = await download(page, '#save-geojson'), all = await download(page, '#save-json'), gltf = await download(page, '#save-gltf');
    assert.equal(geo.name, 'sample-lot.geojson');
    const f = (id) => geo.data.features.find((x) => x.id === id).properties;
    assert.equal(f('event_area').label, 'imagined');
    assert.equal(f('house').label, 'confirmed by the owner');
    assert.deepEqual(f('house').edits.map((e) => e.field), ['dimensions.height_m', 'geometry_status', 'geometry_status', 'note']);
    assert.equal(all.data.labels.event_area, 'imagined');
    assert.ok(all.data.conflicts.length >= 6);
    assert.ok(gltf.data.nodes.some((n) => n.name === 'Event area (imagined)'));

    // the shape of the page
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
    const small = await page.locator('button, select, input, textarea, .row > label').evaluateAll((l) => l.filter((e) => {
      const r = (e.type === 'checkbox' ? e.closest('label') : e).getBoundingClientRect();
      return r.width < 44 || r.height < 44;
    }).map((e) => e.outerHTML.slice(0, 80)));
    assert.deepEqual(small, [], '44 px targets');
    await shot(page, `${width}-clashes`);
    await page.click('#mode-3d');
    await page.click('#turn-right');
    await settle(page);
    await shot(page, `${width}-3d-turned`);
  });
}

await scenario('keyboard only: tick, open details, add and remove a booking', { viewport: { width: 1440, height: 900 } }, async (page) => {
  await page.locator('[data-id=adu] [type=checkbox]').focus();
  await page.keyboard.press('Space');
  assert.match(await page.innerText('#status'), /ADU ticked/);
  await page.locator('[data-id=adu] .row button').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('[data-id=adu] .row button').getAttribute('aria-expanded'), 'true');
  await page.selectOption('#booking-part', 'adu');
  await page.locator('#booking-form button').press('Enter');
  await page.locator('#booking-form button').press('Enter');
  assert.deepEqual(await rules(page), ['double_booking']);
  await page.locator('#bookings button').last().press('Enter');
  assert.deepEqual(await rules(page), []);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'booking-part');
  await page.fill('#booking-end', '2027-05-01T10:00');
  await page.locator('#booking-form button').press('Enter');
  assert.match(await page.innerText('#booking-error'), /end must be after/);
});

await scenario('reduced motion starts flat; still picture is never redrawn; names go away when zoomed out', { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }, async (page) => {
  assert.equal(await page.getAttribute('#mode-flat', 'aria-pressed'), 'true');
  await settle(page);
  const before = await frames(page);
  await page.waitForTimeout(400);
  await page.click('#mode-flat'); await page.click('#reset');
  await settle(page);
  assert.equal(await frames(page), before, 'nothing changed, nothing drawn');
  await page.click('#mode-3d');
  await settle(page);
  assert.equal(await frames(page), before + 1);
  // count the words drawn at normal size and zoomed out: only imagined parts keep their name
  const words = () => page.evaluate(() => {
    const p = CanvasRenderingContext2D.prototype, real = p.fillText, out = [];
    p.fillText = function (t, ...a) { out.push(t); return real.call(this, t, ...a); };
    window.spaces3d.view.draw(); p.fillText = real; return out;
  });
  assert.ok((await words()).includes('House'));
  await page.click('#zoom-out'); await page.click('#zoom-out');
  await settle(page);
  assert.deepEqual((await words()).sort(), ['EV charger', 'Event area', 'imagined', 'imagined']);
});

await scenario('every part can be hit in the picture, in all eight turns', { viewport: { width: 390, height: 844 } }, async (page) => {
  const wrong = await page.evaluate(async () => {
    const { view, project } = window.spaces3d, out = [];
    for (const o of project.objects.filter((x) => x.keys.rentable && x.id !== 'driveway')) { const c = view.centreOf(o.id); if (view.pick(c[0], c[1]) !== o.id && o.id !== 'yard') out.push(o.id); }
    for (let i = 0; i < 8; i++) { view.set({ flat: false, yaw: i * Math.PI / 4 }); view.draw(); for (const id of ['house', 'adu', 'garage', 'guesthouse']) { const c = view.centreOf(id); if (view.pick(c[0], c[1]) !== id) out.push(`${id} turn ${i}`); } }
    return out;
  });
  assert.deepEqual(wrong, []);
});

await scenario('speed with 500 made-up blocks', { viewport: { width: 1440, height: 900 } }, async (page) => {
  const measure = () => page.evaluate(async () => {
    const { createView } = await import('/lab/spaces3d/render.js'), { syntheticObjects, proj } = await import('/lab/spaces3d/sample-lot.js');
    const c = document.createElement('canvas'), v = createView(c), times = [];
    v.resize(860, 600); v.setScene(syntheticObjects(500), proj);
    for (let i = 0; i < 40; i++) { v.set({ flat: false, yaw: i / 6 }); const t = performance.now(); v.draw(); c.getContext('2d').getImageData(0, 0, 1, 1); times.push(performance.now() - t); }
    times.sort((a, b) => a - b);
    return { median: +times[20].toFixed(1), p95: +times[37].toFixed(1) };
  });
  const fast = await measure();
  console.log(`       500 blocks: median ${fast.median} ms, p95 ${fast.p95} ms per picture`);
  if (browserName === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const slow = await measure();
    console.log(`       4x slower computer: median ${slow.median} ms, p95 ${slow.p95} ms`);
  }
  assert.ok(fast.median < 100, `too slow: ${fast.median} ms`);
});

await browser.close();
server.close();
if (failures.length) { console.error(`\n${failures.length} failed`); process.exit(1); }
console.log('all passed');
