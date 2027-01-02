// The home page's demo player, e2e (Chromium via Playwright). Everything is served from this repository; anything that
// leaves localhost is aborted and fails the run. Set SHOTS=<folder> to save screenshots.
// Run: node tests/tour.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser, tabKey } from './support/browser.mjs';
import { STEPS } from '../tour/steps.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
const PREFIX = '/everyspace/'; // the GitHub Pages sub-path: a root-relative URL would 404 here
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  let file = p.startsWith(PREFIX) ? path.join(ROOT, p.slice(PREFIX.length)) : null;
  if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file || !file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  const csp = u.searchParams.has('csp') ? { 'content-security-policy': "style-src 'self'" } : {};
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', ...csp });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(Number(process.env.E2E_PORT ?? 0), '127.0.0.1', r));
const HOME = `http://127.0.0.1:${server.address().port}${PREFIX}`;
const SHOTS = process.env.SHOTS;

const browser = await launchBrowser();
const failures = [];
let passed = 0;
const DESKTOP = { width: 1280, height: 900 }, PHONE = { width: 390, height: 844 };
async function scenario(name, fn, { viewport = DESKTOP, reducedMotion = 'no-preference', clock = false } = {}) {
  const ctx = await browser.newContext({ viewport, reducedMotion });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  page.setDefaultNavigationTimeout(90000);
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

const open = async (page, url = HOME) => {
  await page.goto(url);
  if (page.clock) await page.clock.runFor(2000).catch(() => {}); // the idle wait, when the clock is faked
  await page.waitForSelector('.xd');
};
// the booking button ships separately: without it, what needs it is skipped
const hasBooking = async (page) => {
  const there = (await page.locator('[data-booking-open]').count()) > 0;
  if (!there) console.log('  skip: booking is not on this page');
  return there;
};
const count = (page) => page.locator('.xd-count').innerText();
const playing = (page) => page.locator('.xd').getAttribute('data-playing');
const stepButton = (page, name) => page.locator('.xd-step', { hasText: name });
const stepAt = (id) => STEPS.findIndex((s) => s.id === id);
// the player only starts once it knows it is on screen
const started = (page) => page.waitForFunction(() => document.querySelector('.xd').dataset.playing === 'true');
// for the tests that measure time: the clock stands still from before the load, so a slow machine cannot run ahead
const openFrozen = async (page) => {
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 60000);
  await page.goto(HOME);
  for (let i = 0; i < 200 && (await page.locator('.xd[data-playing="true"]').count()) === 0; i++) {
    await page.clock.runFor(100);
    await page.waitForTimeout(100);
  }
  await started(page);
};
const fillOf = (page, i) => page.locator('.xd-fill').nth(i).evaluate((f) => new DOMMatrix(getComputedStyle(f).transform).a);

console.log('tour e2e');

await scenario('the player loads after the page, and the address box works before it does', async (page, rec) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  await page.route('**/tour/tour.js', async (route) => { await gate; await route.fallback(); });
  await page.goto(HOME);
  await page.locator('#address').fill('12');
  assert.equal(await page.inputValue('#address'), '12');
  assert.equal(await page.locator('.xd').count(), 0);
  const before = await page.locator('.home-demo-mount').boundingBox();
  release();
  await page.waitForSelector('.xd');
  assert.deepEqual(await page.locator('.home-demo-mount').boundingBox(), before, 'the space was already reserved');
  assert.deepEqual(rec.local.filter((u) => u.includes('/tour/')).map((u) => u.split('/').pop()).sort(), ['load.js', 'steps.js', 'tour.css', 'tour.js']);
  assert.equal(await page.getByRole('heading', { name: 'See how it works' }).count(), 1);
});

for (const viewport of [DESKTOP, PHONE]) {
  await scenario(`${viewport.width} px: no layout shift, and the first screen is in the right order`, async (page) => {
    await page.addInitScript(() => {
      window.cls = 0;
      new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.goto(HOME);
    if (viewport === PHONE) await page.locator('#how-it-works-demo').scrollIntoViewIfNeeded();
    await page.waitForSelector('.xd');
    await page.waitForTimeout(500);
    assert.ok(await page.evaluate(() => window.cls) <= .05, `CLS ${await page.evaluate(() => window.cls)}`);
    await page.evaluate(() => scrollTo(0, 0));
    const box = (s) => page.locator(s).boundingBox();
    const [title, entry, demo] = [await box('h1'), await box('.home-entry'), await box('#how-it-works-demo')];
    if (await hasBooking(page)) {
      const slot = await box('#book-call-slot');
      assert.ok(slot.height >= 44 && slot.y + slot.height <= title.y, 'the booking slot sits above the title');
      assert.equal(await page.locator('[data-booking-open]').count(), 1, 'one booking button on the page');
      const button = await box('#book-call-slot > [data-booking-open]');
      assert.ok(button.height >= 44 && button.height <= slot.height, 'the button fits the height kept for it');
    }
    if (viewport === PHONE) assert.ok(title.y < entry.y && entry.y + entry.height <= demo.y, 'title, address box, player');
    else {
      assert.ok(demo.x + demo.width < entry.x && Math.abs(demo.y - entry.y) < 2, 'player left, address box right');
      assert.ok(title.y + title.height < demo.y, 'both under the title');
      assert.ok(demo.y + demo.height <= viewport.height, 'the whole player is on the first screen');
    }
  }, { viewport });
}

await scenario('eight steps with their names, captions of 12 words or fewer, 5 to 7 seconds each, money only as a sample', async () => {
  assert.deepEqual(STEPS.map((s) => s.label), ['Address', 'Spaces', 'Estimate', 'Sign in', 'Calendar', 'Clash avoided', 'Booking', 'Earnings']);
  for (const s of STEPS) {
    assert.ok(s.title && s.caption.split(/\s+/).length <= 12, s.caption);
    assert.ok(s.ms >= 5000 && s.ms <= 7000, `${s.id} ${s.ms}`);
    assert.doesNotMatch(s.html(), /Google|<button|<input|<a[ >]|<h[1-6]| style=|<script| on\w+=/i, s.id);
    const money = (s.html().match(/\$[\d,]+/g) ?? []).length;
    if (s.id === 'earnings') { // the example month adds up, and is marked as an example
      const [gross, fees, passed, costs, net] = s.html().match(/\$[\d,]+/g).map((v) => Number(v.replace(/[$,]/g, '')));
      assert.equal(gross - fees - passed - costs, net);
      assert.match(s.html(), />Sample</);
      continue;
    }
    assert.equal(money, 2 * (s.html().match(/\$[\d,]+ to \$[\d,]+/g) ?? []).length, s.id);
    if (money) assert.match(s.html(), />Sample</);
  }
});

await scenario('plays by itself, each step for its own time, bars fill, then starts again', async (page) => {
  await openFrozen(page);
  assert.equal(await page.locator('.xd-say').getAttribute('aria-live'), 'off');
  assert.equal(await page.locator('.xd-play').innerText(), 'Pause');
  for (let i = 0; i < STEPS.length; i++) {
    assert.equal(await count(page), `Step ${i + 1} of ${STEPS.length}`);
    await page.clock.runFor(STEPS[i].ms / 2);
    const half = await fillOf(page, i);
    assert.ok(half > .35 && half < .65, `${STEPS[i].id} bar ${half}`);
    if (i) assert.equal(await fillOf(page, i - 1), 1);
    await page.clock.runFor(STEPS[i].ms / 2 - 300);
    assert.equal(await count(page), `Step ${i + 1} of ${STEPS.length}`, `${STEPS[i].id} is not cut short`);
    await page.clock.runFor(300);
  }
  assert.equal(await count(page), 'Step 1 of 8');
  assert.equal(await page.locator('.xd-step[data-done]').count(), 0);
}, { clock: true });

await scenario('the address is typed letter by letter, then the pointer goes to the button', async (page) => {
  await openFrozen(page);
  const typed = () => page.locator('[data-type]').textContent();
  const lengths = [];
  for (let i = 0; i < 4; i++) { await page.clock.runFor(600); lengths.push((await typed()).length); }
  assert.ok(lengths.every((n, i) => !i || n > lengths[i - 1]) && lengths[0] < 10, lengths.join());
  await page.clock.runFor(2500);
  assert.equal(await typed(), '12 Sample St, Los Angeles, CA 90000');
  assert.equal(await page.locator('.xd-view [data-target].is-hit').count(), 1);
}, { clock: true });

const holds = {
  'pointing at it': [(page) => page.locator('.xd-screen').hover(), (page) => page.mouse.move(2, 2)],
  'focus inside it': [(page) => page.locator('.xd-next').focus(), (page) => page.locator('#address').focus()],
  'scrolled off screen': [(page) => page.evaluate(() => scrollTo(0, document.body.scrollHeight)), (page) => page.evaluate(() => scrollTo(0, 0))],
  'a hidden tab': [
    (page) => page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); }),
    (page) => page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); }),
  ],
  'the booking window': [
    (page) => page.evaluate(() => document.dispatchEvent(new CustomEvent('everyspace:booking-open'))),
    (page) => page.evaluate(() => document.dispatchEvent(new CustomEvent('everyspace:booking-close'))),
  ],
};
for (const [name, [on, off]] of Object.entries(holds)) {
  await scenario(`pauses for ${name}, then carries on`, async (page) => {
    await openFrozen(page);
    await page.clock.runFor(2000);
    await on(page);
    await page.waitForFunction(() => document.querySelector('.xd').dataset.playing === 'false');
    const bar = await fillOf(page, 0);
    await page.clock.runFor(30000);
    assert.equal(await count(page), 'Step 1 of 8');
    assert.equal(await fillOf(page, 0), bar);
    await off(page);
    await started(page);
    await page.clock.runFor(STEPS[0].ms - 2000 + 300);
    assert.equal(await count(page), 'Step 2 of 8');
  }, { clock: true });
}

await scenario('Pause stops it until Play; Back, Next, a bar and the arrows step by hand and are announced', async (page) => {
  await open(page);
  await started(page);
  await page.locator('.xd-play').click();
  assert.equal(await page.locator('.xd-play').innerText(), 'Play');
  await page.clock.runFor(30000);
  assert.equal(await count(page), 'Step 1 of 8');
  await page.locator('.xd-play').click();
  assert.equal(await playing(page), 'true', 'Play runs even with the pointer still on the button');
  await page.getByRole('button', { name: 'Next step' }).click();
  assert.equal(await count(page), 'Step 2 of 8');
  assert.equal(await playing(page), 'false');
  assert.equal(await page.locator('.xd-say').getAttribute('aria-live'), 'polite');
  await page.getByRole('button', { name: 'Back one step' }).click();
  await page.getByRole('button', { name: 'Back one step' }).click();
  assert.equal(await count(page), 'Step 8 of 8', 'Back wraps round');
  await stepButton(page, 'Calendar').click();
  assert.equal(await count(page), 'Step 5 of 8');
  await page.keyboard.press('ArrowRight');
  assert.equal(await count(page), 'Step 6 of 8');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await count(page), 'Step 4 of 8');
  await page.mouse.move(2, 2);
  await page.locator('#address').focus();
  await page.clock.runFor(30000);
  assert.equal(await count(page), 'Step 4 of 8', 'stepping by hand stays put');
}, { clock: true });

await scenario('Pause wins over every automatic resume', async (page) => {
  await openFrozen(page);
  await page.locator('.xd-play').click();
  for (const [name, [on, off]] of Object.entries(holds)) {
    await on(page);
    await page.clock.runFor(1000);
    await off(page);
    await page.clock.runFor(30000);
    assert.equal(await playing(page), 'false', name);
    assert.equal(await count(page), 'Step 1 of 8', name);
    assert.equal(await page.locator('.xd-play').innerText(), 'Play', name);
  }
}, { clock: true });

await scenario('the real booking button holds the player, and closing the window lets it go on', async (page) => {
  await open(page);
  await started(page);
  if (!(await hasBooking(page))) return;
  await page.getByRole('button', { name: 'Book a 15-minute call' }).click();
  await page.waitForSelector('dialog[open]');
  await page.waitForFunction(() => document.querySelector('.xd').dataset.playing === 'false');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog', { state: 'detached' });
  await page.mouse.move(2, 2);
  await started(page);
});

await scenario('a booking window opened before the player arrives still holds it', async (page) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  await page.route('**/tour/tour.js', async (route) => { await gate; await route.fallback(); });
  await page.goto(HOME);
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('everyspace:booking-open')));
  release();
  await page.waitForSelector('.xd');
  await page.waitForTimeout(500);
  assert.equal(await playing(page), 'false');
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('everyspace:booking-close')));
  await started(page);
});

await scenario('keyboard: the address box comes first; in the player Pause is first; every control shows focus', async (page) => {
  await open(page);
  await page.locator('#address').focus();
  const order = [];
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press(tabKey());
    order.push(await page.evaluate(() => {
      const el = document.activeElement;
      return { name: el.getAttribute('aria-label') ?? el.textContent.trim().replace(', done', ''), inDemo: !!el.closest('.xd'), outline: getComputedStyle(el).outlineStyle };
    }));
  }
  assert.equal(order[0].name, 'Find my property');
  const demo = order.filter((o) => o.inDemo);
  assert.deepEqual(demo.map((o) => o.name), ['Pause', 'Back one step', 'Address', 'Spaces', 'Estimate', 'Sign in', 'Calendar', 'Clash avoided', 'Booking', 'Earnings', 'Next step', 'Full screen']);
  assert.ok(demo.every((o) => o.outline === 'solid'));
});

await scenario('full screen opens, and Escape or the button leaves it', async (page) => {
  await open(page);
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('xd'));
  await page.getByRole('button', { name: 'Leave full screen' }).click();
  await page.waitForFunction(() => !document.fullscreenElement);
});

await scenario('without the Fullscreen API it fills the window; Escape leaves, and so does the booking window', async (page) => {
  await page.addInitScript(() => Object.defineProperty(document, 'fullscreenEnabled', { get: () => false }));
  await open(page);
  const full = () => page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await full();
  assert.deepEqual(await page.locator('.xd').boundingBox(), { x: 0, y: 0, ...DESKTOP });
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.xd-large').count(), 0);
  await full();
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('everyspace:booking-open')));
  assert.equal(await page.locator('.xd-large').count(), 0);
});

await scenario('reduced motion: still on step 1, nothing moves, the buttons step', async (page) => {
  await open(page);
  await page.clock.runFor(30000);
  assert.equal(await count(page), 'Step 1 of 8');
  assert.equal(await playing(page), 'false');
  assert.equal(await page.locator('.xd-play').isVisible(), false);
  assert.equal(await page.locator('[data-type]').textContent(), '12 Sample St, Los Angeles, CA 90000');
  await page.getByRole('button', { name: 'Next step' }).click();
  assert.equal(await count(page), 'Step 2 of 8');
  await page.getByRole('button', { name: 'Back one step' }).click();
  assert.equal(await count(page), 'Step 1 of 8');
  await page.getByRole('button', { name: 'Next step' }).click();
  assert.deepEqual(await page.evaluate(() => ({
    moving: document.querySelector('.xd').getAnimations({ subtree: true }).length,
    glide: getComputedStyle(document.querySelector('.xd-pointer')).transitionDuration,
  })), { moving: 0, glide: '0s' });
}, { reducedMotion: 'reduce', clock: true });

await scenario('a style policy without inline styles changes nothing', async (page) => {
  await open(page, `${HOME}?csp`);
  await page.locator('.xd-step').nth(stepAt('calendar')).click();
  assert.equal(await page.locator('.xs-day[data-from="3"]').first().evaluate((e) => getComputedStyle(e).gridColumnStart), '3');
  assert.equal(await page.locator('[style]').evaluateAll((els) => els.filter((e) => !e.matches('.xd-fill, .xd-pointer') && !e.closest('.suggest-wrap')).length), 0);
});

await scenario('the old #how-it-works-demo link still lands on the player', async (page) => {
  await page.goto(`${HOME}#how-it-works-demo`);
  await page.waitForSelector('.xd');
  const top = await page.locator('#how-it-works-demo').evaluate((e) => e.getBoundingClientRect().top);
  assert.ok(top >= 0 && top < 200, `top ${top}`);
}, { viewport: PHONE });

for (const viewport of [PHONE, DESKTOP, { width: 1000, height: 800 }]) {
  await scenario(`${viewport.width} px: every step fits, no sideways page scroll, 44 px targets, no console errors`, async (page) => {
    await open(page);
    for (let i = 0; i < STEPS.length; i++) {
      await page.locator('.xd-step').nth(i).click();
      const bad = await page.evaluate(() => {
        const out = [];
        const root = document.querySelector('.xd'), screen = document.querySelector('.xd-screen'), box = screen.getBoundingClientRect();
        if (document.documentElement.scrollWidth > innerWidth) out.push('page scrolls sideways');
        const mount = root.parentElement.getBoundingClientRect(), note = root.querySelector('.xd-note').getBoundingClientRect();
        if (note.bottom > mount.bottom + 1) out.push('the player is taller than its space');
        const say = root.querySelector('.xd-say');
        if (say.scrollHeight > say.clientHeight + 1) out.push('the words above are cut off');
        const tabs = screen.querySelector('.xs-tabs');
        const floor = tabs && getComputedStyle(tabs).position === 'absolute' ? tabs.getBoundingClientRect().top : box.bottom;
        for (const el of screen.querySelectorAll('.xs-body *, .xs-top *')) {
          const r = el.getBoundingClientRect();
          const under = el.closest('.xs-tabs') ? box.bottom : floor;
          if (r.width && (r.right > box.right + 1 || r.bottom > under + 1 || r.top < box.top - 1)) out.push(`cut off: ${el.getAttribute('class')} ${el.textContent.slice(0, 30)}`);
        }
        for (const b of root.querySelectorAll('button:not([hidden])')) { const r = b.getBoundingClientRect(); if (r.height < 43.5 || r.width < 43.5) out.push(`small target ${b.textContent} ${r.width}x${r.height}`); }
        for (const el of root.querySelectorAll('*')) {
          if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && !el.closest('.xd-sr') && parseFloat(getComputedStyle(el).fontSize) < 14) out.push(`small text: ${el.textContent.slice(0, 30)}`);
        }
        const t = screen.querySelector('[data-target]').getBoundingClientRect();
        const tip = new DOMPoint(4, 2.5).matrixTransform(screen.querySelector('.xd-pointer path').getScreenCTM());
        const inset = Math.min(tip.x - t.left, t.right - tip.x, tip.y - t.top, t.bottom - tip.y);
        if (inset < 10) out.push(`pointer tip ${inset} px inside its control`);
        return out;
      });
      assert.deepEqual(bad, [], STEPS[i].id);
      if (SHOTS && viewport.width !== 1000) {
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.locator('#how-it-works-demo').screenshot({ path: path.join(SHOTS, `${viewport.width}-step${i + 1}-${STEPS[i].id}.png`), animations: 'disabled', style: 'header.top { visibility: hidden }' });
      }
    }
    if (SHOTS && viewport.width !== 1000) {
      await page.emulateMedia({ reducedMotion: 'no-preference' }); // the first screen as most visitors get it, playing
      await page.reload();
      await page.waitForSelector('#address');
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForSelector('.xd');
      await started(page).catch(() => {}); // on a phone the player is still below the fold
      await page.waitForTimeout(4500);
      await page.screenshot({ path: path.join(SHOTS, `${viewport.width}-first-screen.png`) });
      await page.screenshot({ path: path.join(SHOTS, `${viewport.width}-full-page.png`), animations: 'disabled', fullPage: true });
    }
  }, { viewport, reducedMotion: 'reduce' });
}

await browser.close();
server.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) { console.error(failures.join('\n\n')); process.exit(1); }
