// "Test it like a stranger": walks every page and state of the LOCAL copy of the site and writes down what looks wrong.
// Nothing leaves this computer: the site and a made-up backend come from platform/scripts/local-backend.mjs, every outside
// request is answered from the recorded/synthetic test fixtures or refused.
//
//   cd platform && npm ci && cd ..        (once)
//   node scripts/stranger-sweep.mjs       [--vp=390x844,1280x720] [--shots=<folder>] [--only=public,host,failures,slow]
// Port 4212 (SWEEP_PORT). E2E_BROWSER=chromium|webkit|firefox. Playwright is the one already installed (set NODE_PATH if needed).
// Output: <folder>/sweep.json and screenshots. This script reports; it never fails on a finding.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, browserName, tabKey } from '../tests/support/browser.mjs';
import { startWorld, VENICE, SPRING } from '../tests/journeys/world.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const VIEWPORTS = arg('vp', '390x844,412x915,768x1024,1280x720,1920x1080').split(',').map((s) => { const [width, height] = s.split('x').map(Number); return { name: s, width, height }; });
const ONLY = arg('only', 'public,host,failures,slow').split(',');
const SHOTS = path.resolve(ROOT, arg('shots', '../../workstream/shots/stranger'), browserName === 'chromium' ? '' : browserName);
fs.mkdirSync(SHOTS, { recursive: true });

const report = { browser: browserName, states: [], events: [], links: {}, notes: [], errors: [] };
const world = await startWorld({ port: Number(process.env.SWEEP_PORT || 4212) });
const B = world.url;
const browser = await launchBrowser();

/** What a person would notice on the screen right now. Runs inside the page. */
function audit() {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !el.closest('[hidden],[inert]') && r.right > 0 && r.bottom + scrollY > 0; };
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.classList.length ? `.${[...el.classList].slice(0, 2).join('.')}` : ''} "${(el.getAttribute('aria-label') || el.textContent || el.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
  const vw = document.documentElement.clientWidth;
  const scrolls = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true; return false; };
  const all = [...document.querySelectorAll('body *')];
  const wide = document.documentElement.scrollWidth > vw + 1 ? all.filter((e) => vis(e) && e.getBoundingClientRect().right > vw + 1 && !scrolls(e)).slice(0, 5).map((e) => `${name(e)} right=${Math.round(e.getBoundingClientRect().right)}`) : [];
  const tap = [];
  for (const el of document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab]')) {
    if (!vis(el)) continue;
    let box = el.getBoundingClientRect();
    if (el.matches('input[type=checkbox],input[type=radio]') && el.closest('label')) box = el.closest('label').getBoundingClientRect();
    if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.parentElement.textContent.trim().length > el.textContent.trim().length + 15) continue; // a link inside a sentence
    if (el.classList.contains('skip')) continue;
    if (box.height < 43.5 || box.width < 43.5) tap.push(`${name(el)} ${Math.round(box.width)}x${Math.round(box.height)}`);
  }
  const tiny = [];
  for (const el of all) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || !vis(el)) continue;
    const px = parseFloat(getComputedStyle(el).fontSize);
    const r = el.getBoundingClientRect(); if (r.width <= 2) continue; // screen-reader-only text
    if (px < 11.95) tiny.push(`${name(el)} ${px}px`);
  }
  const noAlt = [...document.querySelectorAll('img:not([alt])')].filter(vis).map(name);
  const noLabel = [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]),select,textarea')]
    .filter((e) => vis(e) && !(e.labels?.length || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby'))).map(name);
  const links = [...document.querySelectorAll('[href],[src]')].map((e) => ({ tag: e.tagName.toLowerCase(), raw: e.getAttribute('href') ?? e.getAttribute('src'), abs: typeof e.href === 'string' ? e.href : e.src }))
    .filter((l) => typeof l.abs === 'string' && l.raw != null);
  const deadHash = [...document.querySelectorAll('a[href^="#"]')].filter((a) => vis(a) && a.getAttribute('href').length > 1 && !a.dataset.tab && !a.dataset.act && !a.getAttribute('href').includes('=') && !document.getElementById(a.getAttribute('href').slice(1))).map((a) => a.getAttribute('href'));
  const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
  return { title: document.title, h1: [...document.querySelectorAll('h1')].filter(vis).map((h) => h.textContent.trim()), overflowPx: Math.max(0, document.documentElement.scrollWidth - vw), wide, tap, tiny, noAlt, noLabel, deadHash,
    dupIds: [...new Set(ids.filter((x, i) => x && ids.indexOf(x) !== i))], links };
}

async function open(vp, label, { touch = vp.width < 800 } = {}) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, ...(browserName === 'firefox' ? {} : { hasTouch: touch }) });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  const who = { vp: vp.name, label, state: 'start' };
  const ev = (type, text) => report.events.push({ vp: who.vp, flow: who.label, state: who.state, type, text: String(text).slice(0, 300) });
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) ev('console', m.text()); });
  page.on('pageerror', (e) => ev('pageerror', e.stack || e));
  page.on('dialog', (d) => d.accept());
  page.on('requestfailed', (r) => { if (r.url().startsWith(B)) ev('requestfailed', `${r.method()} ${r.url()} ${r.failure()?.errorText}`); });
  page.on('response', (r) => { if (r.url().startsWith(B) && r.status() >= 400) ev('http', `${r.status()} ${r.request().method()} ${r.url().replace(B, '')}`); });
  const net = await world.install(ctx);
  const snap = async (state, { focus = false, shot = true } = {}) => {
    who.state = state;
    await page.waitForTimeout(250);
    const a = await page.evaluate(audit);
    for (const l of a.links) report.links[l.abs] ??= { tag: l.tag, raw: l.raw, seenOn: `${label}/${state}` };
    delete a.links;
    const file = `${label}-${state}-${vp.name}.png`;
    if (shot) await page.screenshot({ path: path.join(SHOTS, file), fullPage: true }).catch(() => {});
    const entry = { vp: vp.name, flow: label, state, url: page.url().replace(B, '').replace(/(access|refresh)_token=[^&]+/g, '$1_token=…'), shot: shot ? file : null, ...a };
    if (focus) entry.focus = await focusWalk(page);
    report.states.push(entry);
  };
  return { ctx, page, snap, net, who };
}

/** Press Tab up to 40 times: where does focus go, can it be seen, does it jump backwards up the page? */
async function focusWalk(page) {
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  const seen = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press(tabKey());
    const f = await page.evaluate(() => {
      const el = document.activeElement; if (!el || el === document.body) return null;
      const s = getComputedStyle(el); const r = el.getBoundingClientRect();
      const ring = (x) => (x.outlineStyle !== 'none' && parseFloat(x.outlineWidth) > 0) || x.boxShadow !== 'none';
      const wrap = el.closest('label, .suggest-wrap, .seg') ?? el.parentElement;
      return { el: `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} "${(el.getAttribute('aria-label') || el.textContent || el.name || '').trim().replace(/\s+/g, ' ').slice(0, 30)}"`, visible: ring(s) || (wrap && ring(getComputedStyle(wrap))), onScreen: r.width > 1 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth, y: Math.round(r.top + scrollY) };
    });
    if (!f) break;
    if (seen.length && seen[0].el === f.el && seen[0].y === f.y) break;
    seen.push(f);
  }
  return { count: seen.length, first: seen.slice(0, 6).map((f) => f.el), noRing: [...new Set(seen.filter((f) => !f.visible).map((f) => f.el))], offScreen: [...new Set(seen.filter((f) => !f.onScreen).map((f) => f.el))] };
}

const step = async (s, name, fn) => { s.who.state = name; try { await fn(); } catch (e) { report.errors.push({ vp: s.who.vp, flow: s.who.label, step: name, error: String(e.message).split('\n').slice(0, 3).join(' | ') }); await s.page.screenshot({ path: path.join(SHOTS, `ERR-${s.who.label}-${name}-${s.who.vp}.png`), fullPage: true }).catch(() => {}); } };
const text = (page, sel) => page.locator(sel).first().innerText({ timeout: 4000 }).then((t) => t.replace(/\s+/g, ' ').slice(0, 400)).catch(() => '(nothing)');
const note = (s, key, value) => report.notes.push({ vp: s.who.vp, flow: s.who.label, key, value: typeof value === 'string' ? value.replace(/(access|refresh)_token=[^&\s]+/g, '$1_token=…') : value });
const nextButton = (page) => page.locator('#next-earn:not([disabled]):visible, #next-earn-top:visible');

// ------------------------------------------------------------------ home, estimate (two addresses), 404
async function publicFlow(vp) {
  const s = await open(vp, 'public'); const { page, snap } = s;
  const focus = ['390x844', '1280x720'].includes(vp.name);
  await step(s, 'home', async () => { await page.goto(`${B}/`); await snap('home', { focus }); });
  await step(s, 'home-empty-submit', async () => { await page.getByRole('button', { name: 'Find my property' }).click(); await snap('home-empty-submit'); });
  for (const [tag, address] of [['venice', VENICE], ['spring', SPRING]]) {
    await step(s, `estimate-${tag}`, async () => {
      await page.goto(`${B}/`);
      await page.locator('#address').fill(address);
      await page.locator('#home-form button[type=submit]').click();
      await page.waitForURL(/estimate\//);
      await nextButton(page).or(page.getByRole('button', { name: 'This is mine' })).first().waitFor();
      await page.waitForTimeout(800);
      const pick = page.getByRole('button', { name: 'This is mine' });
      if (await pick.count()) { note(s, `${tag}-asks-which-property`, await text(page, '#lookup')); await snap(`${tag}-which-one`); await pick.first().click(); await nextButton(page).first().waitFor(); await page.waitForTimeout(800); }
      await snap(`${tag}-property`, { focus: focus && tag === 'venice' });
      await nextButton(page).first().click();
      await page.locator('#view-earn:not([hidden])').waitFor();
      await page.waitForTimeout(800);
      await snap(`${tag}-earn`, { focus: focus && tag === 'venice' });
      if (tag !== 'venice') return;
      note(s, 'url-on-earn', page.url().replace(B, ''));
      await page.goBack(); await page.waitForTimeout(800);
      note(s, 'back-from-earn', `${page.url().replace(B, '')} :: h1=${await text(page, 'h1:visible')}`);
      await snap('back-from-earn');
      await page.goForward(); await page.waitForTimeout(800);
      note(s, 'forward-again', `${page.url().replace(B, '')} :: earn visible=${await page.locator('#view-earn').isVisible()}`);
      await page.reload(); await page.waitForTimeout(2000);
      note(s, 'refresh-on-estimate', `${page.url().replace(B, '')} :: earn visible=${await page.locator('#view-earn').isVisible()} address="${await page.locator('#address').inputValue()}"`);
      await snap('after-refresh');
    });
  }
  await step(s, 'estimate-empty', async () => {
    await page.goto(`${B}/estimate/`); await snap('estimate-empty', { focus });
    await page.locator('#address-submit').click(); note(s, 'empty-submit', await text(page, '#status')); await snap('estimate-empty-submit');
    await page.locator('#address').fill('asdf'); await page.locator('#address-submit').click(); await page.waitForTimeout(3000);
    note(s, 'nonsense-address', await text(page, '#status')); await snap('estimate-nonsense');
  });
  await step(s, 'manual', async () => { await page.goto(`${B}/estimate/`); await page.locator('#manual-start').click(); await page.waitForTimeout(800); await snap('manual-entry'); });
  for (const p of ['/nope', '/estimate/nope', '/a/b/c/nope', '/everyspace.html']) {
    await step(s, `404${p}`, async () => { await page.goto(`${B}${p}`); await page.waitForTimeout(400); note(s, `landing ${p}`, `${page.url().replace(B, '')} :: ${await text(page, 'h1')}`); await snap(`page${p.replaceAll('/', '_')}`); });
  }
  s.net.unmocked.length && note(s, 'unmocked-hosts', [...new Set(s.net.unmocked.map((u) => new URL(u).host))].join(', '));
  await s.ctx.close();
}

// ------------------------------------------------------------------ signed out, sign-up, sign-in, reset, place, space, calendars
async function hostFlow(vp) {
  const s = await open(vp, 'host'); const { page, snap } = s;
  const focus = ['390x844', '1280x720'].includes(vp.name);
  const owner = world.owner(`sweep.${vp.name}`);
  await step(s, 'signed-out', async () => {
    await page.goto(`${B}/host/?backend=local`); await page.getByRole('heading', { name: 'Sign in' }).waitFor(); await snap('sign-in', { focus });
    await page.getByRole('button', { name: 'Sign in' }).click(); note(s, 'sign-in-empty', await text(page, '#authMsg')); await snap('sign-in-empty');
    await page.getByRole('link', { name: 'Create an account' }).click(); await page.getByRole('heading', { name: 'Create your host account' }).waitFor(); await snap('sign-up', { focus });
    await page.goBack(); await page.waitForTimeout(500); note(s, 'back-from-sign-up', `${page.url().replace(B, '')} :: ${await text(page, 'h1')}`);
    await page.goto(`${B}/host/?backend=local`);
    await page.getByRole('link', { name: 'Forgot your password?' }).click(); await page.waitForTimeout(300); await snap('forgot', { focus });
    await page.goto(`${B}/host/reset/`); await page.waitForTimeout(800); note(s, 'reset-no-link', await text(page, 'main')); await snap('reset-no-link', { focus });
    await page.goto(`${B}/host/reset/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`); await page.reload(); await page.waitForTimeout(800); note(s, 'reset-expired', await text(page, 'main')); await snap('reset-expired');
  });
  await step(s, 'sign-up', async () => {
    await world.signUp(page, owner, { onState: snap });
    await snap('onboarding', { focus });
  });
  await step(s, 'add-place', async () => {
    await world.addPlace(page, { onState: snap });
    await snap('listings', { focus });
  });
  await step(s, 'add-space', async () => {
    await page.getByRole('button', { name: /^Add a space/ }).first().click(); await page.waitForTimeout(600);
    await snap('add-space-dialog', { focus }); await page.keyboard.press('Escape');
    await world.addSpace(page, 'Sweep garage');
    await snap('space-added');
  });
  await step(s, 'tabs', async () => {
    for (const tab of ['today', 'requests', 'calendar', 'earnings', 'manager', 'account', 'places']) {
      const b = page.locator(`[data-tab="${tab}"]:visible`).first();
      if (!(await b.count())) { note(s, 'tab-missing', tab); continue; }
      await b.click(); await page.waitForTimeout(600); await snap(`tab-${tab}`, { focus: focus && tab === 'today' });
    }
    await page.locator('[data-tab="calendar"]:visible').first().click(); await page.waitForTimeout(300);
    await page.reload(); await page.waitForTimeout(2000); note(s, 'refresh-on-calendar', `${page.url().replace(B, '')} :: ${await text(page, 'h1:visible')}`);
    await page.locator('[data-tab="earnings"]:visible').first().click(); await page.waitForTimeout(300);
    await page.goBack(); await page.waitForTimeout(1200); note(s, 'browser-back-inside-console', `${page.url().replace(B, '')} :: ${await text(page, 'h1:visible')}`); await snap('after-back');
    if (!page.url().includes('/host/')) await page.goto(`${B}/host/?backend=local`);
  });
  await step(s, 'link-calendar', async () => {
    await page.goto(`${B}/host/?backend=local`); await page.waitForTimeout(1000);
    await world.linkCalendarsWithClash(page, { onState: snap });
    await page.locator('[data-tab="calendar"]:visible').first().click(); await page.waitForTimeout(800); await snap('calendar-with-clash');
    // a calendar link that does not work
    await page.locator('[data-tab="places"]:visible').first().click(); await page.waitForTimeout(500);
    const bad = await world.connect(page, 'Airbnb', 'https://ical.example.com/fictional/missing.ics');
    note(s, 'broken-calendar-link', bad); await snap('broken-calendar-link');
  });
  await step(s, 'expired-session', async () => {
    await page.goto(`${B}/host/?backend=local`); await page.waitForTimeout(1200);
    // the server stops accepting the token while the page is open
    const dead = (r) => r.fulfill({ status: 401, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ code: 'PGRST301', message: 'JWT expired' }) });
    await page.route(/\/(rest|functions)\/v1\//, dead);
    await page.locator('[data-tab="places"]:visible').first().click(); await page.waitForTimeout(500);
    await page.locator('[data-tab="today"]:visible').first().click(); await page.waitForTimeout(500);
    const sync = page.getByRole('button', { name: 'Sync calendars now' });
    if (await sync.count()) { await sync.first().click(); await page.waitForTimeout(2000); }
    note(s, 'token-refused-mid-session', await text(page, 'body')); await snap('token-refused');
    await page.reload(); await page.waitForTimeout(2500); note(s, 'token-refused-after-reload', await text(page, 'body')); await snap('token-refused-reload');
    await page.unroute(/\/(rest|functions)\/v1\//);
    // the stored sign-in has run out and cannot be renewed
    await page.goto(`${B}/host/?backend=local`); await page.waitForTimeout(800);
    await page.evaluate(() => { const k = Object.keys(localStorage).find((x) => /auth-token$/.test(x)); if (!k) return; const v = JSON.parse(localStorage.getItem(k)); v.expires_at = 1; v.refresh_token = 'gone'; v.access_token = 'x.y.z'; localStorage.setItem(k, JSON.stringify(v)); });
    await page.reload(); await page.waitForTimeout(2500); note(s, 'expired-session-reload', await text(page, 'body')); await snap('expired-session');
  });
  await s.ctx.close();
}

// ------------------------------------------------------------------ what the page says when a source fails
async function failureFlow(vp) {
  const s = await open(vp, 'fail'); const { page, snap } = s;
  const owner = world.owner(`fail.${vp.name}`);
  const providers = (u) => !u.href.startsWith(B) && !/jsdelivr|fonts\./.test(u.href);
  await step(s, 'estimate-providers-down', async () => {
    await page.goto(`${B}/estimate/`);
    await page.route(providers, (r) => r.abort('failed'));
    await page.locator('#address').fill(VENICE); await page.locator('#address-submit').click(); await page.waitForTimeout(6000);
    note(s, 'providers-blocked', `status="${await text(page, '#status')}" lookup="${await text(page, '#lookup')}" results="${(await text(page, '#results')).slice(0, 150)}"`);
    await snap('providers-blocked'); await page.unroute(providers);
  });
  await step(s, 'estimate-providers-hang', async () => {
    await page.goto(`${B}/estimate/`);
    await page.route(providers, () => { /* never answered */ });
    await page.locator('#address').fill(VENICE); await page.locator('#address-submit').click();
    for (const sec of [2, 20, 45]) { await page.waitForTimeout((sec - (sec === 2 ? 0 : sec === 20 ? 2 : 20)) * 1000); note(s, `providers-hang-${sec}s`, `status="${await text(page, '#status')}" button-disabled=${await page.locator('#address-submit').isDisabled()} results="${(await text(page, '#results')).slice(0, 100)}"`); await snap(`providers-hang-${sec}s`); }
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await step(s, 'module-fails', async () => {
    await page.route(/\/estimate\/app\.js$/, (r) => r.abort('failed'));
    await page.goto(`${B}/estimate/#address=${encodeURIComponent(VENICE)}`); await page.waitForTimeout(1500);
    note(s, 'app-js-blocked', await text(page, 'main')); await snap('app-js-blocked'); await page.unroute(/\/estimate\/app\.js$/);
  });
  await step(s, 'sign-in-library-blocked', async () => {
    await page.route(/cdn\.jsdelivr\.net/, (r) => r.abort('failed'));
    await page.goto(`${B}/host/?backend=local`); await page.waitForTimeout(2000); note(s, 'supabase-js-blocked', await text(page, 'body')); await snap('supabase-js-blocked');
    await page.goto(`${B}/host/reset/`); await page.waitForTimeout(2000); note(s, 'supabase-js-blocked-reset', await text(page, 'body')); await snap('supabase-js-blocked-reset');
    await page.unroute(/cdn\.jsdelivr\.net/);
  });
  await step(s, 'auth-down', async () => {
    await page.goto(`${B}/host/?backend=local`); await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    await page.route(/\/auth\/v1\//, (r) => r.abort('failed'));
    await page.getByLabel('Email').fill(owner.email); await page.getByLabel('Password').fill(owner.password); await page.getByRole('button', { name: 'Sign in' }).click(); await page.waitForTimeout(2500);
    note(s, 'auth-down-sign-in', await text(page, '#authMsg')); await snap('auth-down'); await page.unroute(/\/auth\/v1\//);
  });
  await step(s, 'data-down', async () => {
    await world.signUp(page, owner);
    await world.addPlace(page);
    await page.route(/\/rest\/v1\//, (r) => r.abort('failed'));
    await page.reload(); await page.waitForTimeout(3000); note(s, 'rest-down-on-load', await text(page, 'body')); await snap('rest-down');
    await page.unroute(/\/rest\/v1\//);
    await page.route(/\/rest\/v1\//, async (r) => { await new Promise((ok) => setTimeout(ok, 4000)); await r.continue(); });
    await page.reload(); await page.waitForTimeout(1500); note(s, 'rest-slow-loading-state', await text(page, 'body')); await snap('rest-slow-loading');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await s.ctx.close();
}

// ------------------------------------------------------------------ a slow phone connection (about 400 ms, 400 kbit/s)
async function slowFlow() {
  const s = await open({ name: '390x844-slow', width: 390, height: 844 }, 'slow'); const { page, snap } = s;
  if (browserName === 'chromium') { const cdp = await s.ctx.newCDPSession(page); await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000 }); }
  world.delayMs = 2000; // the mocked outside services are slow too (CDP does not throttle answered requests)
  for (const [name, url] of [['home', '/'], ['estimate', '/estimate/'], ['host', '/host/?backend=local']]) {
    await step(s, `slow-${name}`, async () => {
      const t0 = Date.now();
      await page.goto(`${B}${url}`, { waitUntil: 'commit' }); await page.waitForTimeout(1500);
      note(s, `slow-${name}-at-1.5s`, await text(page, 'body')); await snap(`${name}-1500ms`);
      await page.waitForLoadState('load', { timeout: 90000 }); note(s, `slow-${name}-load-ms`, Date.now() - t0);
    });
  }
  await step(s, 'slow-lookup', async () => {
    await page.goto(`${B}/estimate/`, { waitUntil: 'load', timeout: 90000 });
    await page.locator('#address').fill(VENICE); const t0 = Date.now(); await page.locator('#address-submit').click(); await page.waitForTimeout(1000);
    note(s, 'slow-lookup-1s', `status="${await text(page, '#status')}" button-disabled=${await page.locator('#address-submit').isDisabled()}`); await snap('lookup-1s');
    await nextButton(page).first().waitFor({ timeout: 90000 }); note(s, 'slow-lookup-done-ms', Date.now() - t0);
  });
  world.delayMs = 0;
  await s.ctx.close();
}

/** Every href and src seen, checked once. Local ones are fetched; outside ones are listed, not contacted. */
async function checkLinks() {
  const out = { broken: [], external: [] };
  for (const [abs, info] of Object.entries(report.links)) {
    if (/^(data|blob|mailto|tel|javascript):/.test(abs)) continue;
    if (!abs.startsWith(`${B}/`)) { out.external.push({ url: abs.slice(0, 160), ...info, raw: undefined }); continue; }
    const res = await fetch(abs.split('#')[0]).catch((e) => ({ status: e.message }));
    if (res.status !== 200) out.broken.push({ url: abs.replace(B, ''), status: res.status, ...info });
  }
  report.links = out;
}

try {
  const jobs = [];
  for (const vp of VIEWPORTS) { if (ONLY.includes('public')) jobs.push(() => publicFlow(vp)); if (ONLY.includes('host')) jobs.push(() => hostFlow(vp)); }
  if (ONLY.includes('failures')) jobs.push(() => failureFlow({ name: '390x844', width: 390, height: 844 }), () => failureFlow({ name: '1280x720', width: 1280, height: 720 }));
  // at most two pages at once, in one browser
  let i = 0;
  await Promise.all([0, 1].map(async () => { while (i < jobs.length) await jobs[i++]().catch((e) => report.errors.push({ step: 'flow', error: String(e.message) })); }));
  if (ONLY.includes('slow')) await slowFlow();
  await checkLinks();
} finally {
  fs.writeFileSync(path.join(SHOTS, 'sweep.json'), JSON.stringify(report, null, 1));
  await browser.close(); await world.close();
}
console.log(`${report.states.length} screens looked at, ${report.events.length} page events, ${report.errors.length} steps that did not work, ${report.links.broken?.length} broken local links. See ${path.join(SHOTS, 'sweep.json')}`);
