// "See how it works" demo e2e (Chromium via Playwright). Everything is served from this repository; anything that leaves
// localhost is aborted and fails the run. Set SHOTS=<folder> to save screenshots.
// Run: node tests/demo.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser, tabKey } from './support/browser.mjs';
import { STEPS } from '../demo/steps.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
const PREFIX = '/everyspace/'; // the GitHub Pages sub-path: a root-relative URL would 404 here
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = p.startsWith(PREFIX) ? path.join(ROOT, p.slice(PREFIX.length)) : null;
  if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file || !file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(Number(process.env.E2E_PORT ?? 0), '127.0.0.1', r));
const HOME = `http://127.0.0.1:${server.address().port}${PREFIX}`;
const SHOTS = process.env.SHOTS;

const browser = await launchBrowser();
const failures = [];
let passed = 0;
const DESKTOP = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 };
async function scenario(name, fn, { viewport = DESKTOP, reducedMotion = 'no-preference', clock = false } = {}) {
  const ctx = await browser.newContext({ viewport, reducedMotion });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const rec = { errors: [], external: [], local: [] };
  page.on('console', (m) => { if (m.type() === 'error') rec.errors.push(m.text()); });
  page.on('pageerror', (e) => rec.errors.push(String(e)));
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(new URL(HOME).origin) || url.startsWith('data:')) { rec.local.push(url); return route.continue(); }
    rec.external.push(url);
    return route.abort('failed');
  });
  try {
    if (clock) await page.clock.install();
    await fn(page, rec);
    assert.deepEqual(rec.errors, [], 'console errors');
    assert.deepEqual(rec.external, [], 'requests off localhost');
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(`${name}: ${e.stack ?? e}`);
    console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`);
  } finally { await ctx.close(); }
}

const open = async (page) => {
  await page.goto(`${HOME}#how-it-works-demo`);
  await page.waitForSelector('.xd');
};
const count = (page) => page.locator('.xd-count').innerText();
const stepButton = (page, name) => page.locator('.xd-step', { hasText: name });
const playing = (page) => page.locator('.xd').getAttribute('data-playing');

console.log('demo e2e');

await scenario('the demo is not fetched with the page; it loads when the section nears the screen', async (page, rec) => {
  await page.goto(HOME);
  await page.waitForLoadState('networkidle');
  assert.equal(rec.local.filter((u) => u.includes('/demo/')).length, 0);
  await page.locator('#how-it-works-demo').scrollIntoViewIfNeeded();
  await page.waitForSelector('.xd');
  assert.deepEqual(rec.local.filter((u) => u.includes('/demo/')).map((u) => u.split('/').pop()).sort(), ['demo.css', 'demo.js', 'steps.js']);
  assert.equal(await page.getByRole('heading', { name: 'See how it works' }).count(), 1);
});

await scenario('captions are 12 words or fewer, seven steps of 5 to 7 seconds, one sample person and address', async () => {
  assert.deepEqual(STEPS.map((s) => s.label), ['Address', 'Spaces', 'Estimate', 'Sign in', 'Calendar', 'Clash avoided', 'Booking']);
  for (const s of STEPS) {
    assert.ok(s.caption.split(/\s+/).length <= 12, s.caption);
    assert.ok(s.ms >= 5000 && s.ms <= 7000, `${s.id} ${s.ms}`);
    assert.doesNotMatch(s.html(), /Google|<button|<input|<a[ >]|<h[1-6]/, s.id);
    // every money figure is one end of a range
    assert.equal((s.html().match(/\$[\d,]+/g) ?? []).length, 2 * (s.html().match(/\$[\d,]+ to \$[\d,]+/g) ?? []).length, s.id);
  }
});

await scenario('does not start by itself', async (page) => {
  await open(page);
  await page.clock.runFor(30000);
  assert.equal(await count(page), 'Step 1 of 7');
  assert.equal(await playing(page), 'false');
  assert.equal(await page.locator('.xd-play').innerText(), 'Play');
}, { clock: true });

await scenario('Play advances, marks finished steps, and stops at the last one; Play then starts over', async (page) => {
  await open(page);
  await page.locator('.xd-play').click();
  assert.equal(await page.locator('.xd-play').innerText(), 'Pause');
  await page.clock.runFor(STEPS[0].ms + 100);
  assert.equal(await count(page), 'Step 2 of 7');
  assert.equal(await stepButton(page, 'Address').getAttribute('data-done'), '');
  assert.equal(await stepButton(page, 'Spaces').getAttribute('aria-current'), 'step');
  for (const s of STEPS.slice(1)) await page.clock.runFor(s.ms + 100);
  assert.equal(await count(page), 'Step 7 of 7');
  assert.equal(await playing(page), 'false');
  await page.locator('.xd-play').click();
  assert.equal(await count(page), 'Step 1 of 7');
  assert.equal(await page.locator('.xd-step[data-done]').count(), 0);
}, { clock: true });

await scenario('choosing a step, Back or Next pauses', async (page) => {
  await open(page);
  for (const press of [() => stepButton(page, 'Calendar').click(), () => page.getByRole('button', { name: 'Back one step' }).click(), () => page.getByRole('button', { name: 'Next step' }).click()]) {
    await page.locator('.xd-play').click();
    assert.equal(await playing(page), 'true');
    await press();
    assert.equal(await playing(page), 'false');
    const now = await count(page);
    await page.clock.runFor(20000);
    assert.equal(await count(page), now);
  }
  assert.equal(await count(page), 'Step 5 of 7');
}, { clock: true });

await scenario('keyboard: arrows move between steps, every button is reachable by Tab with a visible focus', async (page) => {
  await open(page);
  await stepButton(page, 'Address').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  assert.equal(await count(page), 'Step 3 of 7');
  assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), 'Estimate');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await count(page), 'Step 2 of 7');
  const reached = new Set();
  await stepButton(page, 'Address').focus();
  for (let i = 0; i < 9; i++) {
    await page.keyboard.press(tabKey());
    const f = await page.evaluate(() => ({ name: document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent.trim().replace(', done', ''), outline: getComputedStyle(document.activeElement).outlineStyle }));
    assert.equal(f.outline, 'solid', f.name);
    reached.add(f.name);
  }
  assert.deepEqual([...reached], ['Spaces', 'Estimate', 'Sign in', 'Calendar', 'Clash avoided', 'Booking', 'Back one step', 'Play', 'Next step']);
  assert.equal(await page.locator('.xd-say').getAttribute('aria-live'), 'polite');
});

await scenario('reduced motion: no animation, the pointer and the result are there at once', async (page) => {
  await open(page);
  await stepButton(page, 'Clash').click();
  const seen = await page.evaluate(() => {
    const view = document.querySelector('.xd-view'), pointer = document.querySelector('.xd-pointer');
    const t = view.querySelector('[data-target]').getBoundingClientRect(), p = pointer.getBoundingClientRect();
    return {
      moving: document.querySelector('.xd').getAnimations({ subtree: true }).length,
      transition: getComputedStyle(pointer).transitionDuration,
      result: getComputedStyle(view.querySelector('[data-after]')).visibility,
      onTarget: p.left + 5 >= t.left && p.left + 5 <= t.right && p.top + 3 >= t.top && p.top + 3 <= t.bottom,
    };
  });
  assert.deepEqual(seen, { moving: 0, transition: '0s', result: 'visible', onTarget: true });
}, { reducedMotion: 'reduce' });

for (const viewport of [PHONE, DESKTOP]) {
  await scenario(`${viewport.width} px: every step fits, no sideways page scroll, 44 px buttons, no console errors`, async (page) => {
    await open(page);
    for (let i = 0; i < STEPS.length; i++) {
      await page.locator('.xd-step').nth(i).click();
      const bad = await page.evaluate((phone) => {
        const out = [];
        const root = document.querySelector('.xd'), screen = document.querySelector('.xd-screen'), box = screen.getBoundingClientRect();
        if (document.documentElement.scrollWidth > innerWidth) out.push('page scrolls sideways');
        const tabs = screen.querySelector('.xs-tabs');
        const floor = phone && tabs ? tabs.getBoundingClientRect().top : box.bottom;
        for (const el of screen.querySelectorAll('.xs-body *')) {
          const r = el.getBoundingClientRect();
          if (r.width && (r.right > box.right + 1 || r.bottom > floor + 1)) out.push(`cut off: ${el.className} ${el.textContent.slice(0, 30)}`);
        }
        for (const b of root.querySelectorAll('button')) { const r = b.getBoundingClientRect(); if (r.height < 44 || r.width < 44) out.push(`small button ${b.textContent}`); }
        if (phone) for (const el of root.querySelectorAll('*')) {
          if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && !el.closest('.xd-sr') && parseFloat(getComputedStyle(el).fontSize) < 14) out.push(`small text: ${el.textContent.slice(0, 30)}`);
        }
        return out;
      }, viewport === PHONE);
      assert.deepEqual(bad, [], STEPS[i].id);
      const inset = await page.evaluate(() => {
        const t = document.querySelector('.xd-view [data-target]').getBoundingClientRect(), m = document.querySelector('.xd-pointer path').getScreenCTM();
        const tip = new DOMPoint(4, 2.5).matrixTransform(m);
        return Math.min(tip.x - t.left, t.right - tip.x, tip.y - t.top, t.bottom - tip.y);
      });
      assert.ok(inset >= 10, `${STEPS[i].id}: pointer tip ${inset} px inside its control`);
      if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.locator('#how-it-works-demo').screenshot({ path: path.join(SHOTS, `${viewport.width}-step${i + 1}-${STEPS[i].id}.png`), animations: 'disabled', style: 'header.top { visibility: hidden }' });
      }
    }
    if (viewport === PHONE) assert.ok(await page.locator('.xd-strip').evaluate((s) => s.scrollWidth > s.clientWidth && s.scrollLeft > 0), 'the step row scrolls inside itself');
  }, { viewport, reducedMotion: 'reduce' });
}

await browser.close();
server.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) { console.error(failures.join('\n\n')); process.exit(1); }
