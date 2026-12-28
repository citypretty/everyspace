// Phone pass at 390 x 844: sideways scroll, tap targets under 44 px, text under 12 px, one full-page screenshot per view.
// Nothing leaves this computer: the site and the booking stand-in run on 127.0.0.1 and every other address is refused.
// Run: node tests/phone-pass.mjs   (PHONE_SHOTS=<folder>, default ./phone-shots; PHONE_PORT, default 4220)
// The signed-in Host Console is included only when platform/node_modules is there (npm install in platform/).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMock } from '../booking/mock-server.mjs';
import { launchBrowser } from './support/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.resolve(process.env.PHONE_SHOTS || 'phone-shots');
const PORT = Number(process.env.PHONE_PORT) || 4220;
fs.mkdirSync(SHOTS, { recursive: true });

const mock = createMock({ csp: (p) => p.startsWith('/booking/') });
await new Promise((ok, no) => { mock.server.once('error', no); mock.server.listen(PORT, '127.0.0.1', ok); });
const SITE = `http://127.0.0.1:${PORT}`;
const browser = await launchBrowser();
const results = [];

// runs in the page: what is too small or too wide right now (only inside an open modal window, when there is one)
function measure() {
  const dialog = document.querySelector('dialog[open]');
  const root = dialog ?? document.body;
  const name = (el) => {
    const one = (e) => e.tagName.toLowerCase() + (e.id ? `#${e.id}` : '') + [...e.classList].slice(0, 2).map((c) => `.${c}`).join('');
    return el.id || el.classList.length ? one(el) : `${el.parentElement ? `${one(el.parentElement)} > ` : ''}${one(el)}`;
  };
  const shown = (el) => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && r.right > 0 && r.left < 5000 && r.bottom + scrollY > 0;
  };
  const words = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const looksLikeButton = (a) => {
    if (/(^|[\s-])(btn|button|pill|tab|chip|open)([\s-]|$)/.test(a.className)) return true;
    const s = getComputedStyle(a);
    return s.display !== 'inline' && (parseFloat(s.borderTopWidth) > 0 || !/rgba\(0, 0, 0, 0\)|transparent/.test(s.backgroundColor));
  };
  const small = [];
  for (const el of root.querySelectorAll('button, input, select, textarea, summary, [role="button"], a[href]')) {
    if (el.type === 'hidden' || el.closest('.xd-screen') /* the demo's mock screens are a picture, not controls */) continue;
    if (el.tagName === 'A' && !looksLikeButton(el)) continue;
    // a tick box or a file field is pressed through its label
    const target = /^(checkbox|radio|file)$/.test(el.type) ? el.closest('label') ?? el.labels?.[0] ?? el : el;
    if (!shown(target)) continue;
    const r = target.getBoundingClientRect();
    if (r.width < 43.5 || r.height < 43.5) small.push({ sel: name(el), text: words(el), size: `${Math.round(r.width)}x${Math.round(r.height)}` });
  }
  const tiny = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const el = node.parentElement;
    if (!node.textContent.trim() || !el || el.closest('script, style, noscript, option') || !shown(el)) continue;
    let size = parseFloat(getComputedStyle(el).fontSize);
    if (el.ownerSVGElement) { const m = el.getScreenCTM?.(); if (m) size *= Math.hypot(m.a, m.b); }
    if (size < 11.95) tiny.push({ sel: name(el), text: node.textContent.trim().slice(0, 40), size: `${Math.round(size * 10) / 10}px` });
  }
  // the booking window scrolls inside itself, which the page width does not show
  const inner = root.querySelector('.bk-main');
  const width = Math.max(document.documentElement.scrollWidth, dialog && inner ? 390 + inner.scrollWidth - inner.clientWidth : 0);
  const wide = width > 390 ? [...root.querySelectorAll('*')].filter((e) => shown(e) && e.getBoundingClientRect().right > 390.5).slice(0, 8).map((e) => `${name(e)} (to ${Math.round(e.getBoundingClientRect().right)})`) : [];
  return { width, wide, small, tiny };
}

async function view(page, label, file) {
  await page.waitForTimeout(350);
  const found = await page.evaluate(measure);
  // an open window covers the screen, so a full-page picture of the page behind it would mislead
  await page.screenshot({ path: path.join(SHOTS, `${file}.png`), fullPage: !(await page.locator('dialog[open]').count()), animations: 'disabled' });
  results.push({ label, ...found });
}

async function visit(label, fn, { origin = SITE, state, init } = {}) {
  mock.reset(state);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en-US', timezoneId: 'Europe/Paris', reducedMotion: 'reduce', realSignIn: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await ctx.route('**/*', (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort('failed')));
  if (init) await ctx.addInitScript(init);
  try { await fn(page); } catch (error) { results.push({ label, error: String(error.message).split('\n')[0] }); } finally { await ctx.close(); }
}

const useMock = 'window.EVERYSPACE_BOOKING_URL = "/functions/v1/booking";';

async function bookingWindow(page, prefix, file) {
  await page.locator('[data-booking-open]:visible').first().click();
  await page.locator('.bk-time[data-bk="pick"]').first().waitFor();
  await view(page, `${prefix}: booking window, times`, `${file}-1-times`);
  await page.locator('.bk-time[data-bk="pick"]').first().click();
  await page.locator('#bk-first_name').waitFor();
  await view(page, `${prefix}: booking window, form`, `${file}-2-form`);
  await page.fill('#bk-first_name', 'Test');
  await page.fill('#bk-last_name', 'Visitor');
  await page.fill('#bk-email', 'visitor@example.com');
  await page.selectOption('#bk-role', 'homeowner');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#bk-code').waitFor();
  await view(page, `${prefix}: booking window, code`, `${file}-3-code`);
  await page.fill('#bk-code', '123456');
  await page.getByRole('button', { name: 'Send my request' }).click();
  await page.locator('.bk-sent').waitFor();
  await view(page, `${prefix}: booking window, sent`, `${file}-4-sent`);
}

await visit('home', async (page) => {
  await page.goto(`${SITE}/`);
  await page.locator('#how-it-works-demo').scrollIntoViewIfNeeded();
  await page.locator('.xd-controls').waitFor();
  await page.evaluate(() => scrollTo(0, 0));
  await view(page, 'home', '01-home');
  for (let step = 2; step <= 6; step++) {
    await page.locator('.xd-next').click();
    await view(page, `home: demo step ${step}`, `02-home-demo-step-${step}`);
  }
}, { init: useMock });

await visit('home: booking window', async (page) => {
  await page.goto(`${SITE}/`);
  await bookingWindow(page, 'home', '03-home-booking');
}, { init: useMock });

await visit('estimate', async (page) => { await page.goto(`${SITE}/estimate/`); await view(page, 'estimate', '04-estimate'); });

await visit('host signed out', async (page) => {
  await page.goto(`${SITE}/host/`);
  await page.locator('#authForm').waitFor();
  await view(page, 'host: sign in', '05-host-signin');
  await page.locator('a[data-act="authmode"]').last().click();
  await page.locator('input[name="name"]').waitFor();
  await view(page, 'host: create account', '06-host-create-account');
});

await visit('host: reset password', async (page) => { await page.goto(`${SITE}/host/reset/`); await view(page, 'host: reset password', '07-host-reset'); });

await visit('booking demo page', async (page) => {
  await page.goto(`${SITE}/booking/demo.html`);
  await view(page, 'booking/demo.html', '08-booking-demo');
  await bookingWindow(page, 'demo', '09-demo-booking');
});

const TOKEN = 'made-up-key-1';
await visit('manage', async (page) => {
  await page.goto(`${SITE}/booking/manage.html#manage=${TOKEN}`);
  await page.locator('#manage[data-view="call"]').waitFor();
  await view(page, 'manage: your call', '10-manage-call');
  await page.locator('[data-bk="ask"]').click();
  await view(page, 'manage: cancel?', '11-manage-cancel');
  await page.locator('[data-bk="back"]').click();
  await page.locator('[data-bk="times"]').click();
  await page.locator('.bk-time[data-bk="pick"]').first().waitFor();
  await view(page, 'manage: pick another time', '12-manage-times');
  await page.locator('.bk-time[data-bk="pick"]').first().click();
  await view(page, 'manage: confirm new time', '13-manage-confirm');
}, { init: useMock, state: { calls: new Map([[TOKEN, { status: 'accepted', start_utc: '2027-01-05T20:15:00.000Z', tz: 'Europe/Paris', first_name: 'Test' }]]) } });

if (fs.existsSync(path.join(ROOT, 'platform/node_modules/@electric-sql/pglite'))) {
  const { startLocalBackend } = await import('../platform/scripts/local-backend.mjs');
  const backend = await startLocalBackend({ port: PORT + 1, confirmEmail: 'auto', quiet: true });
  await visit('host signed in', async (page) => {
    await page.goto(`${backend.url}/host/?backend=local`);
    await page.locator('a[data-act="authmode"]').last().click();
    await page.fill('input[name="name"]', 'Test Host');
    await page.fill('input[name="email"]', 'host@example.test');
    await page.fill('input[name="password"]', crypto.randomBytes(12).toString('base64url'));
    await page.locator('#authForm button[type="submit"]').click();
    await page.locator('[data-tab]:visible').first().waitFor();
    const tabs = await page.locator('[data-tab]:visible').evaluateAll((els) => [...new Set(els.map((e) => e.dataset.tab))]);
    for (const tab of tabs) {
      await page.locator(`[data-tab="${tab}"]:visible`).first().click();
      await view(page, `host signed in: ${tab}`, `14-host-${tab}`);
    }
  }, { origin: backend.url });
  await backend.close();
} else console.log('signed-in Host Console skipped: platform/node_modules is not there');

await browser.close();
mock.server.closeAllConnections();
mock.server.close();

console.log('\n| view | page width | small targets | text under 12 px |\n|---|---|---|---|');
for (const r of results) console.log(r.error ? `| ${r.label} | NOT MEASURED: ${r.error} | | |` : `| ${r.label} | ${r.width}${r.width > 390 ? ' SIDEWAYS SCROLL' : ''} | ${r.small.length} | ${r.tiny.length} |`);

// each element once, with the views it shows up in
const distinct = new Map();
for (const r of results.filter((x) => !x.error)) {
  const add = (kind, f) => {
    const key = `${kind} | ${f.sel} | ${f.text} | ${f.size}`;
    if (!distinct.has(key)) distinct.set(key, []);
    distinct.get(key).push(r.label);
  };
  r.small.forEach((f) => add('target', f));
  r.tiny.forEach((f) => add('text', f));
  if (r.wide.length) console.log(`wide on ${r.label}: ${r.wide.join(', ')}`);
}
console.log(`\n${distinct.size} distinct findings`);
for (const [key, views] of distinct) console.log(`${key} | ${views[0]}${views.length > 1 ? ` (+${views.length - 1})` : ''}`);
if (results.some((r) => r.error)) process.exitCode = 1;
