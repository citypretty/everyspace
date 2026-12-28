// "Add a property" e2e (host/add-property.js, mounted by tests/support/add-property.html with fake deps). Chromium via Playwright.
// The test page supplies a synthetic scan. The estimator's photo request is mocked, and unexpected outside requests fail the run.
// Run: node tests/host-add-property.e2e.mjs      (ADDPROP_SHOTS=<folder> also saves screenshots there)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser, browserName, tabKey } from './support/browser.mjs';
import { legalIncomeView } from '../core/legal-income.js';
import { MAP_ADDRESS, PHOTO_REQUEST, mapScan, mockPhoto, tileValues, dragCorner, measuredOnPhoto, viewSettled, pictureNow } from './support/add-property-map.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.ADDPROP_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const PAGE = '/tests/support/add-property.html';

const browser = await launchBrowser();
const failures = [];
let passed = 0;
const allExternal = [];
async function scenario(name, fn, { viewport = { width: 1280, height: 900 }, colorScheme = 'light', reducedMotion = 'no-preference', photo = null } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme, reducedMotion });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const rec = { external: [], consoleErrors: [], pageErrors: [], local: [], photos: [] };
  page.on('console', (m) => { if (m.type() === 'error') rec.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => rec.pageErrors.push(String(e)));
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(`${ORIGIN}/`)) { rec.local.push(url.slice(ORIGIN.length)); return route.continue(); }
    if (url.startsWith('data:')) return route.continue();
    if (photo && PHOTO_REQUEST.test(url)) { rec.photos.push(url); return photo(route); }
    rec.external.push(url); allExternal.push(url);
    return route.abort('failed');
  });
  try {
    await fn(page, rec, ctx);
    assert.deepEqual(rec.consoleErrors, [], 'console errors');
    assert.deepEqual(rec.pageErrors, [], 'uncaught page errors');
    assert.deepEqual(rec.external, [], 'requests that left the local test server');
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(`${name}: ${e.stack ?? e}`);
    console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `FAIL-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}.png`), fullPage: true }).catch(() => {});
  } finally { await ctx.close(); }
}

// ------------------------------------------------------------------ helpers
const open = async (page, qs = '') => { await page.goto(`${ORIGIN}${PAGE}${qs ? `?${qs}` : ''}`); await page.waitForFunction(() => window.__ready === true); };
const shot = async (page, name) => { if (SHOTS) await page.waitForTimeout(900); if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };
const address = (page) => page.getByLabel('Where is it?');
const scanFor = async (page, text) => { await address(page).fill(text); await page.getByRole('button', { name: 'Scan my property' }).click(); };
const headingIs = (page, text) => page.waitForFunction((t) => document.querySelector('#mount [data-ap="heading"]')?.textContent === t, text);
const focused = (page) => page.evaluate(() => { const a = document.activeElement; return a && a !== document.body ? `${a.tagName.toLowerCase()}:${a.textContent.trim().slice(0, 60)}` : null; });
const liveText = (page, text) => page.waitForFunction((t) => document.querySelector('#mount [data-ap="live"]')?.textContent === t, text);
const summary = (page) => page.locator('[data-ap="summary"]').innerText();
const stages = (page) => page.locator('[data-ap="stages"] li').evaluateAll((els) => els.map((li) => [li.querySelector('.ap-stage-text').textContent, li.dataset.state]));
const next = (page) => page.evaluate(() => window.__next());
const calls = (page) => page.evaluate(() => ({ scans: window.__scans, done: window.__done, cancelled: window.__cancelled }));
const paste = (page, lines) => page.getByLabel('Paste your listing links or calendar links, one per line.').fill(lines.join('\n'));
const rows = (page) => page.locator('[data-ap="link"]').evaluateAll((els) => els.map((li) => ({
  state: li.dataset.state, site: li.querySelector('.ap-link-site').textContent, chip: li.querySelector('.ap-chip')?.textContent ?? null,
  url: li.querySelector('.ap-link-url')?.textContent ?? null, space: li.querySelector('select')?.value ?? null })));
const ideaCards = (scope) => scope.locator('[data-ap="idea"]').evaluateAll((els) => els.map((c) => ({
  name: c.querySelector('.ap-idea-name').textContent, why: c.querySelector('.ap-idea-why')?.textContent ?? null,
  range: c.querySelector('.ap-idea-range')?.textContent ?? null, ticked: c.querySelector('input').checked })));
const css = (page, sel, prop) => page.locator(sel).first().evaluate((el, p) => getComputedStyle(el)[p], prop);

// Plain owner words only ("Los Angeles County" is a place whose rules apply, not a data service): no exclamation marks, no "automatically", no promise of earnings, no data-service names, no failure wording.
const BANNED = [/!/, /automatically/i, /will earn/i, /(?<!Los Angeles )\b(county|openstreetmap|overpass|nominatim|google|census|zillow|mapbox|supabase|assessor|api|geocod\w*|server|503)\b/i,
  /\b(sorry|errors?|failed|failure|could not|couldn't|can't|cannot|unable|went wrong|not found|no results|nothing found|problem|oops|unavailable|invalid)\b/i];
async function checkWords(page, where) {
  // The one line that says where the address is sent ([data-ap="sent"]) must name those services, so it is read
  // separately: it is checked for the names it has to carry, and left out of the plain-words check.
  const sent = await page.locator('#mount [data-ap="sent"]').allInnerTexts();
  for (const s of sent) assert.match(s, /OpenStreetMap/, `${where}: the "sent" line names where the address goes`);
  const t = (await page.locator('#mount').evaluate((m) => {
    const c = m.cloneNode(true); c.querySelectorAll('[data-ap="sent"]').forEach((e) => e.remove());
    document.body.appendChild(c); const x = c.innerText; c.remove(); return x;
  })).replace(/\s+/g, ' ');
  for (const re of BANNED) assert.doesNotMatch(t, re, `${where}: wording (near "${t.slice(Math.max(0, (t.match(re)?.index ?? 0) - 70), (t.match(re)?.index ?? 0) + 40)}")`);
}
// Every field has a name a screen reader can say.
async function checkLabels(page, where) {
  const bare = await page.locator('#mount input, #mount select, #mount textarea').evaluateAll((els) => els.filter((el) =>
    !(el.labels?.length || el.getAttribute('aria-label') || [...(el.getAttribute('aria-labelledby') ?? '').split(/\s+/)].some((id) => id && document.getElementById(id)?.textContent.trim()))).map((el) => el.outerHTML.slice(0, 80)));
  assert.deepEqual(bare, [], `${where}: controls without a label`);
}
// No sideways scroll, nothing poking out of the page, and everything you tap is at least 44 px.
async function checkLayout(page, where) {
  const m = await page.evaluate(() => {
    const d = document.documentElement, small = [], out = [];
    for (const el of document.querySelectorAll('#mount button, #mount input[type=text], #mount select, #mount textarea, #mount summary, #mount label.ap-idea, #mount label.ap-kind')) {
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      const what = `${el.tagName.toLowerCase()} "${(el.textContent || el.id).trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`;
      if (r.height < 44 || r.width < 44) small.push(what);
      if (r.right > d.clientWidth + 0.5 || r.left < -0.5) out.push(what);
    }
    return { sw: d.scrollWidth, cw: d.clientWidth, small, out };
  });
  assert.ok(m.sw <= m.cw, `${where}: sideways scroll (${m.sw} > ${m.cw})`);
  assert.deepEqual(m.out, [], `${where}: controls outside the page`);
  assert.deepEqual(m.small, [], `${where}: tap targets under 44 px: ${m.small.join('; ')}`);
}
async function tabTo(page, selector, max = 40) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(tabKey());
    if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector)) return;
  }
  assert.fail(`the keyboard never reached ${selector}`);
}

const FACTS = [['Home', 'House, built 1954'], ['Inside', '1,480 sq ft, 3 bedrooms'], ['Lot', '6,200 sq ft'], ['Driveway', 'about 540 sq ft'], ['Backyard', 'about 2,100 sq ft'], ['Pool', 'Seen in the photo']];
// the fake scan's ideas carry no rule status, so each is kept as not known to have local rules applied
const KEPT_IDEAS = [
  { key: 'parking_spot', label: 'Driveway parking', lowCents: 120000, highCents: 345678, rulesApplied: false, rulesCoverage: 'none' },
  { key: 'pool', label: 'Pool by the hour', lowCents: 400050, highCents: 1250000, rulesApplied: false, rulesCoverage: 'none' },
  { key: 'adu', label: 'Guest house', lowCents: 1800000, highCents: 3600000, rulesApplied: false, rulesCoverage: 'none' },
  { key: 'ev_charging', label: 'Car charging', lowCents: 30000, highCents: 30000, rulesApplied: false, rulesCoverage: 'none' },
];
const KINDS = ['Whole home', 'Room', 'ADU / guest house', 'Pool', 'Backyard', 'Parking spot', 'Garage', 'Storage', 'Studio / workspace', 'Other'];
const AIRBNB = 'https://www.airbnb.com/rooms/12345?check_in=2026-12-01';

console.log(`host add-property e2e (${browserName})`);

await scenario('happy path: type, scan, ticks, tiles, ideas, links, and the exact result handed to the page', async (page) => {
  await open(page, 'case=happy&gate=1');
  // moment 1: one box
  assert.equal(await page.locator('#mount h2').innerText(), 'Where is it?');
  assert.equal(await page.locator('#mount input').count(), 1, 'one box');
  assert.equal(await address(page).getAttribute('autocomplete'), 'street-address');
  assert.deepEqual(await page.evaluate(() => window.__suggest), [await address(page).getAttribute('id')], 'the suggestion list is attached to the box');
  assert.ok(await address(page).evaluate((el) => !!el.closest('.suggest-wrap')), 'the box sits in the wrapper the suggestions need');
  await checkWords(page, 'ask'); await checkLabels(page, 'ask');
  await shot(page, '01-ask-desktop');
  await page.getByRole('button', { name: 'Scan my property' }).click();
  assert.equal(await page.locator('[data-ap="ask"] [role="status"]').innerText(), 'Type the address first.');
  assert.equal((await calls(page)).scans.length, 0, 'an empty box scans nothing');
  assert.equal(await focused(page), 'input:', 'focus returns to the box');

  // moment 2: progress that ticks off
  await scanFor(page, '12 Oak St, Venice');
  await headingIs(page, 'Scanning your property');
  assert.equal(await focused(page), 'h2:Scanning your property');
  assert.deepEqual(await stages(page), [['Finding your address', 'working']]);
  await next(page);
  assert.deepEqual(await stages(page), [['Finding your address', 'done'], ['Checking public records', 'working']]);
  assert.equal(await css(page, '.ap-stage[data-state="done"] .ap-stage-mark', 'animationName'), 'ap-pop', 'the tick animates in');
  assert.equal(await css(page, '.ap-stage[data-state="working"] .ap-stage-mark', 'animationName'), 'ap-spin');
  assert.equal(await css(page, '.ap-stage', 'animationName'), 'ap-rise');
  await next(page); await next(page);
  assert.deepEqual(await stages(page), [['Finding your address', 'done'], ['Checking public records', 'done'], ['Measuring the yard and driveway', 'done'], ['Working out what could earn', 'working']]);
  assert.equal(await page.locator('[data-ap="stages"] li').last().evaluate((li) => li.textContent), 'Working out what could earn, in progress', 'a screen reader hears the state too');
  await checkWords(page, 'scanning');
  await shot(page, '02-scanning-desktop');
  await next(page);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-ap="stages"] li')].every((li) => li.dataset.state === 'done'));

  // what we found
  await headingIs(page, "Here's what we found");
  assert.equal(await focused(page), "h2:Here's what we found", 'focus moves to the heading of the new moment');
  await liveText(page, 'Found 6 things about your property.');
  assert.equal(await page.locator('[data-ap="where"] .ap-where-text').innerText(), '12 Oak St, Venice, CA 90291');
  assert.deepEqual(await page.locator('[data-ap="fact"]').evaluateAll((els) => els.map((li) => [li.querySelector('.ap-fact-label').textContent, li.querySelector('.ap-fact-text').textContent])), FACTS, 'tiles in the scan order');
  assert.equal(await css(page, '[data-ap="fact"]', 'animationName'), 'none', 'the first findings appear without a staggered entrance');
  assert.equal(await page.locator('[data-ap="easy"] h3').innerText(), 'Easy to add');
  assert.deepEqual(await ideaCards(page.locator('[data-ap="easy"]')), [
    { name: 'Driveway parking', why: 'Your driveway fits two cars and is near the train.', range: 'about $1,200 to $3,457 a year', ticked: false },
    { name: 'Pool by the hour', why: 'Pools nearby rent on summer weekends.', range: 'about $4,001 to $12,500 a year', ticked: false },
    { name: 'Garage storage', why: 'A dry garage suits boxes and bikes.', range: null, ticked: false }, // one number missing: no range, never a single number
  ]);
  const more = page.locator('[data-ap="more"]');
  assert.equal(await more.evaluate((d) => d.open), false, '"More ideas" starts collapsed');
  assert.equal(await more.locator('summary').innerText(), 'More ideas (2)');
  assert.equal(await more.getByRole('checkbox').first().isVisible(), false);
  assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0, 'nothing is pre-ticked');
  assert.equal(await summary(page), 'The property will be added on its own. Tick anything you rent to add it too.');
  await more.locator('summary').click();
  assert.deepEqual(await ideaCards(more), [
    { name: 'Guest house', why: 'The lot is large enough for a small second home.', range: 'about $18,000 to $36,000 a year', ticked: false },
    { name: 'Car charging', why: 'Drivers pay to charge near the freeway.', range: null, ticked: false }, // both ends the same: not shown as one number
  ]);
  assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0);
  await more.locator('summary').click();

  // tick two: a small state change and a running line
  await page.getByRole('checkbox', { name: 'Driveway parking' }).check();
  assert.equal(await summary(page), '1 space will be added');
  await page.getByRole('checkbox', { name: 'Pool by the hour' }).check();
  assert.equal(await summary(page), '2 spaces will be added');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-key="pool"]')).borderTopColor === 'rgb(15, 118, 110)');
  assert.equal(await css(page, '[data-key="pool"] .ap-check', 'backgroundColor'), 'rgb(15, 118, 110)');
  assert.equal(await css(page, '[data-key="garage_storage"]', 'borderTopColor'), 'rgb(226, 232, 236)', 'an unticked card stays plain');

  // moment 3: paste links
  assert.equal(await page.locator('[data-ap="renting"] h3').innerText(), 'Already renting it somewhere?');
  assert.equal(await page.locator('[data-ap="links"]').isVisible(), false);
  await paste(page, [AIRBNB, 'webcal://www.vrbo.com/icalendar/abc123.ics', 'my place is great']);
  assert.deepEqual(await rows(page), [
    { state: 'listing', site: 'Airbnb', chip: 'Listing link', url: AIRBNB, space: 'new:entire_home' },
    { state: 'calendar', site: 'Vrbo', chip: 'Calendar link', url: 'https://www.vrbo.com/icalendar/abc123.ics', space: 'new:entire_home' },
    { state: 'ignored', site: 'Not recognised', chip: null, url: 'my place is great', space: null },
  ]);
  const selects = page.getByLabel('For which space?');
  assert.equal(await selects.count(), 2);
  assert.deepEqual(await selects.first().evaluate((s) => [...s.querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)])),
    [['What you ticked', ['Driveway parking', 'Pool by the hour']], ['A new space', KINDS]]);
  assert.equal(await summary(page), '3 spaces and 2 sites will be added');
  await selects.first().selectOption({ label: 'Pool by the hour' }); // one link at a ticked idea
  await selects.nth(1).selectOption('new:entire_home');               // the other at a new "Whole home"
  assert.equal(await summary(page), '3 spaces and 2 sites will be added');
  await checkWords(page, 'found'); await checkLabels(page, 'found');
  await shot(page, '03-found-desktop');

  // one button
  const add = page.locator('[data-ap="add"]');
  assert.equal(await add.innerText(), 'Add property');
  await add.click();
  assert.equal(await add.innerText(), 'Adding…');
  assert.equal(await add.isDisabled(), true);
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]').textContent === 'Added');
  const c = await calls(page);
  assert.deepEqual(c.scans, [{ address: '12 Oak St, Venice', picked: null, unit: null, ownerType: null, hasSignal: true, hasProgress: true }]);
  assert.deepEqual(c.done, [{
    place: { address: '12 Oak St', city: 'Venice', state: 'CA', zip: '90291', title: '12 Oak St' },
    about: { type: 'house', bedrooms: null, lat: null, lng: null }, // the fake scan knows the kind but no bedrooms or position
    spaces: [
      { ref: 's1', type: 'parking_spot', title: 'Driveway parking', fromIdea: 'parking_spot' },
      { ref: 's2', type: 'pool', title: 'Pool by the hour', fromIdea: 'pool' },
      { ref: 's3', type: 'entire_home', title: 'Whole home', fromIdea: null },
    ],
    links: [
      { channel: 'airbnb', kind: 'listing', url: AIRBNB, spaceRef: 's2' },
      { channel: 'vrbo', kind: 'calendar', url: 'https://www.vrbo.com/icalendar/abc123.ics', spaceRef: 's3' },
    ],
    ideas: KEPT_IDEAS,
    scanned: true,
  }]);
  await add.click({ force: true }).catch(() => {});
  assert.equal((await calls(page)).done.length, 1, 'added once');
});

let releasePhoto;
const photoGate = new Promise((resolve) => { releasePhoto = resolve; });
await scenario('editable photo: only the measurements changed by a driveway drag animate', async (page, rec) => {
  await page.addInitScript(() => {
    window.__tileAnimations = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      if (this.matches('[data-ap=fact]')) window.__tileAnimations.push(this.dataset.fact);
      return animate.apply(this, args);
    };
  });
  await open(page, 'case=map');
  await scanFor(page, MAP_ADDRESS);
  await headingIs(page, "Here's what we found");
  const before = await tileValues(page);
  await page.evaluate(() => {
    window.__originalFindings = [...document.querySelectorAll('[data-ap=fact], [data-ap=idea]')];
    window.__lateProgress({ key: 'late', label: 'A late result', done: false });
  });
  releasePhoto();
  const map = page.locator('[data-ap=photo]');
  await map.locator('.lm-img:not([hidden])').waitFor();
  assert.equal(await map.getByRole('heading', { name: 'Check it on the photo' }).count(), 1);
  assert.deepEqual(await tileValues(page), before, 'the photo and late progress leave the findings alone');
  assert.deepEqual(await map.locator('.lm-img').evaluate((img) => [img.complete, img.naturalWidth > 0]), [true, true]);
  assert.deepEqual(await page.locator('[data-ap=fact] .ap-fact-label').allTextContents(), mapScan().facts.map((f) => f.label));
  await page.locator('[data-idea=backyard]').check();

  await dragCorner(page, 'drv', 28, 35);
  const measured = await measuredOnPhoto(page);
  const expected = mapScan().facts.filter(({ key, value }) => Number.isFinite(measured[key]) && measured[key] !== value).map((f) => f.key);
  const fmt = (n) => n.toLocaleString('en-US') + ' sq ft';
  await page.waitForFunction((text) => document.querySelector('[data-fact=driveway_area_sqft] .ap-fact-text').textContent === text, fmt(measured.driveway_area_sqft));
  const after = await tileValues(page);
  const changed = Object.keys(before).filter((key) => after[key] !== before[key]);
  assert.deepEqual(changed, expected);
  assert.ok(changed.includes('driveway_area_sqft') && changed.includes('usable_yard_sqft'), changed.join(' '));
  for (const key of changed) assert.equal(after[key], fmt(measured[key]), key);
  assert.deepEqual(await page.evaluate(() => window.__tileAnimations), changed, 'only changed tiles animate');
  assert.ok(await page.evaluate(() => window.__originalFindings.every((node, i) => node === document.querySelectorAll('[data-ap=fact], [data-ap=idea]')[i])), 'all surviving tiles and cards keep their nodes');
  assert.equal(await page.locator('[data-idea=backyard]').isChecked(), true, 'the selected idea stays ticked');

  await map.getByRole('button', { name: 'Reset this area' }).click();
  await page.waitForFunction((text) => document.querySelector('[data-fact=driveway_area_sqft] .ap-fact-text').textContent === text, before.driveway_area_sqft);
  assert.deepEqual(await tileValues(page), before, 'reset restores the looked-up values');
  assert.equal(rec.photos.length, 1, 'editing and resetting reuse the same photo');
}, { photo: async (route) => { await photoGate; return mockPhoto(route); } });

await scenario('a missing photo leaves the corresponding findings and the Add property flow usable', async (page, rec) => {
  await open(page, 'case=map');
  await scanFor(page, MAP_ADDRESS);
  await headingIs(page, "Here's what we found");
  await page.locator('[data-ap=photo].lm[hidden] .lm-frame[data-photo-url] .lm-img:not([src])').waitFor({ state: 'attached' });
  assert.equal(await page.getByRole('heading', { name: 'Check it on the photo' }).isVisible(), false);
  assert.deepEqual(await tileValues(page), Object.fromEntries(mapScan().facts.map((f) => [f.key, f.text])));
  await page.locator('[data-idea=backyard]').check();
  await page.locator('[data-ap=add]').click();
  await page.waitForFunction(() => document.querySelector('[data-ap=add]').textContent === 'Added');
  assert.deepEqual((await calls(page)).done[0].spaces.map((space) => space.fromIdea), ['backyard']);
  assert.equal(rec.photos.length, 1);
}, { photo: (route) => mockPhoto(route, { missing: true }) });

let photoAsked = 0;
await scenario('editable photo: a driveway corner sticks to the roof corner exactly; the photo moves by drag and by button; one more photo is asked for, and when it does not load the panel stays and says so', async (page, rec) => {
  await open(page, 'case=map');
  await scanFor(page, MAP_ADDRESS);
  await headingIs(page, "Here's what we found");
  const map = page.locator('[data-ap=photo]'), frame = map.locator('.lm-frame');
  await map.locator('.lm-img:not([hidden])').waitFor();
  const before = await tileValues(page);
  const model = async () => JSON.parse(await frame.getAttribute('data-model'));
  await map.locator('[data-edit="drv"]').first().click();
  await map.locator('.lm-h[data-shape="drv"]').first().waitFor();
  await frame.scrollIntoViewIfNeeded(); await viewSettled(frame);

  // sticky: the driveway corner nearest the house, let go 3 px from the roof's corner, is that corner
  const roof = (await model()).blds.find((b) => b.main).geo.coordinates[0].slice(0, -1);
  const corners = await map.locator('.lm-h[data-shape="drv"]').evaluateAll((nodes) => nodes.map((n) => ({ id: n.id, lng: Number(n.dataset.lng), lat: Number(n.dataset.lat) })));
  let pair = null;
  for (const c of corners) for (const r of roof) { const d = Math.hypot((c.lng - r[0]) * 92290, (c.lat - r[1]) * 110540); if (!pair || d < pair.d) pair = { c, r, d }; }
  assert.ok(pair.d > 2, 'the driveway starts away from the roof');
  const from = await pictureNow(frame, pair.c.lng, pair.c.lat), to = await pictureNow(frame, pair.r[0], pair.r[1]);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x + 3, to.y - 2, { steps: 5 });
  assert.equal(await page.locator('#' + pair.c.id).evaluate((n) => n.classList.contains('is-snap')), true, 'the corner shows it is stuck');
  await page.mouse.up();
  const measured = await measuredOnPhoto(page);
  const fmt = (n) => n.toLocaleString('en-US') + ' sq ft';
  await page.waitForFunction((text) => document.querySelector('[data-fact=driveway_area_sqft] .ap-fact-text').textContent === text, fmt(measured.driveway_area_sqft));
  const driveway = (await model()).drv.coordinates[0].slice(0, -1);
  assert.equal(driveway.filter((p) => p[0] === pair.r[0] && p[1] === pair.r[1]).length, 1, 'the driveway corner has the roof corner\'s own numbers');
  assert.notEqual(fmt(measured.driveway_area_sqft), before.driveway_area_sqft);

  // move the photo by dragging it: the view moves, no corner does, and nothing new is asked for inside the first photo
  await viewSettled(frame);
  const spot = await frame.evaluate((el) => {
    const f = el.getBoundingClientRect();
    for (let y = f.top + 24; y < Math.min(f.bottom, innerHeight) - 24; y += 10) for (let x = f.left + 24; x < f.right - 24; x += 10) {
      const hit = document.elementFromPoint(x, y);
      if (hit?.closest('.lm-svg') && !hit.closest('.lm-h, .lm-plus, .lm-edge')) return { x, y };
    }
    return null;
  });
  assert.ok(spot, 'a free place on the photo');
  const v0 = await pictureNow(frame);
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await page.mouse.move(spot.x + 30, spot.y + 24, { steps: 6 });
  await page.mouse.up();
  const v1 = await pictureNow(frame);
  assert.ok(Math.abs((v0.view[0] - v1.view[0]) * v0.view[2] - 30) < 0.6 && Math.abs((v0.view[1] - v1.view[1]) * v0.view[2] - 24) < 0.6, 'the photo followed the pointer');
  assert.equal(v1.moved, '1');
  assert.deepEqual((await model()).drv.coordinates[0].slice(0, -1), driveway, 'no corner moved');
  assert.equal(rec.photos.length, 1);

  // by button, off the first photo: one more request, and this one does not load
  const left = map.getByRole('button', { name: 'See more to the left' });
  for (let i = 0; i < 14 && rec.photos.length < 2; i++) { await left.click(); await viewSettled(frame); await page.waitForTimeout(50); }
  assert.equal(rec.photos.length, 2, 'one more photo was asked for');
  const note = map.locator('.lm-photonote');
  await page.waitForFunction(() => /did not load/.test(document.querySelector('[data-ap=photo] .lm-photonote').textContent));
  assert.equal(await note.textContent(), 'This part of the photo did not load. The outlines still work here.');
  assert.equal(await map.getByRole('heading', { name: 'Check it on the photo' }).isVisible(), true, 'the picture stays in the panel');
  assert.deepEqual(await map.locator('.lm-img').evaluateAll((imgs) => imgs.map((img) => [img.hidden, img.naturalWidth > 0])), [[false, true]], 'with the first photo still in place');
  assert.equal(await map.locator('.lm-credit').isVisible(), true);
  await checkWords(page, 'photo moved, more of it did not load');
  assert.equal(await tileValues(page).then((t) => t.driveway_area_sqft), fmt(measured.driveway_area_sqft));

  // the next move asks once more; it loads, covers what is on screen, and the line goes
  await left.click();
  await viewSettled(frame);
  await page.waitForFunction(() => document.querySelector('[data-ap=photo] .lm-frame').dataset.photoBbox);
  assert.equal(rec.photos.length, 3);
  assert.equal(await note.textContent(), '');
  const asked = new URL(rec.photos[2]).searchParams.get('bbox').split(',').map(Number), shown = (await pictureNow(frame)).ground;
  assert.ok(asked[0] <= shown[0] + 2e-7 && asked[1] <= shown[1] + 2e-7 && asked[2] >= shown[2] - 2e-7 && asked[3] >= shown[3] - 2e-7, `the photo asked for (${asked}) covers what is on screen (${shown})`);
  assert.deepEqual(await map.locator('.lm-img').evaluateAll((imgs) => imgs.map((img) => [img.hidden, img.complete && img.naturalWidth > 0])), [[false, true]]);
  await shot(page, 'photo-moved');

  await map.getByRole('button', { name: 'Back to the whole lot' }).click();
  await viewSettled(frame);
  const back = await pictureNow(frame);
  assert.deepEqual([back.zoom, back.moved], ['1.00', '']);
  assert.equal(rec.photos.length, 3, 'going back asks for nothing');
}, { photo: (route) => mockPhoto(route, { missing: ++photoAsked === 2 }) });

await scenario('the photo fits at 320 px in dark mode and measurement edits respect reduced motion', async (page) => {
  await open(page, 'case=map');
  await scanFor(page, MAP_ADDRESS);
  const map = page.locator('[data-ap=photo]');
  await map.locator('.lm-img:not([hidden])').waitFor();
  assert.equal(await css(page, '[data-ap=photo] .lm-frame', 'backgroundColor'), 'rgb(27, 37, 46)');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  const before = await tileValues(page);
  await dragCorner(page, 'drv', 20, 25);
  await page.waitForFunction((text) => document.querySelector('[data-fact=driveway_area_sqft] .ap-fact-text').textContent !== text, before.driveway_area_sqft);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(await page.locator('[data-ap=fact]').evaluateAll((nodes) => nodes.flatMap((node) => node.getAnimations()).length), 0);
  // the buttons that move the photo fit the narrow panel, are big enough to tap, and moving it adds no sideways scroll
  const move = await map.locator('.lm-move button').evaluateAll((nodes) => nodes.map((n) => { const r = n.getBoundingClientRect(); return [n.getAttribute('aria-label') || n.textContent, r.width >= 44 && r.height >= 44, r.left >= 0 && r.right <= 320]; }));
  assert.deepEqual(move, ['See more to the left', 'See more to the right', 'See more above', 'See more below', 'Back to the whole lot'].map((name) => [name, true, true]));
  const view = await map.locator('.lm-frame').getAttribute('data-view');
  await map.getByRole('button', { name: 'See more above' }).click();
  await page.waitForFunction((v) => document.querySelector('[data-ap=photo] .lm-frame').dataset.view !== v, view);
  assert.equal(await map.locator('.lm-frame').getAttribute('data-moved'), '1');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
}, { viewport: { width: 320, height: 720 }, colorScheme: 'dark', reducedMotion: 'reduce', photo: mockPhoto });

await scenario('pasted links: told apart by the host name alone, never fetched, and only the page files are requested', async (page, rec) => {
  await open(page, 'case=happy');
  await scanFor(page, '12 Oak St, Venice');
  await headingIs(page, "Here's what we found");
  await page.getByRole('checkbox', { name: 'Pool by the hour' }).check();
  await paste(page, [
    'airbnb.co.uk/rooms/9',
    'https://www.airbnb.com/calendar/ical/55.ics?s=abc',
    'https://www.booking.com/hotel/us/the-oak.html',
    'https://admin.booking.com/hotel/hoteladmin/ical.html?t=1',
    'WEBCAL://www.furnishedfinder.com/feed/77',
    'https://www.swimply.com/pooldetails/123',
    'http://losangeles.craigslist.org/wst/prk/d/venice/7.html',
    '',
    'https://airbnb.com.evil.example/rooms/1',
    'https://notairbnb.com/rooms/1',
    'ftp://vrbo.com/listing/1',
    'javascript:alert(1)',
    'https://example.com/listing/1',
    'https://www.vrbo.com/123 and some words',
    'airbnb.co.uk/rooms/9',
  ]);
  const got = await rows(page);
  assert.deepEqual(got.map((r) => [r.site, r.chip, r.url, r.space]), [
    ['Airbnb', 'Listing link', 'https://airbnb.co.uk/rooms/9', 'new:entire_home'],
    ['Airbnb', 'Calendar link', 'https://www.airbnb.com/calendar/ical/55.ics?s=abc', 'new:entire_home'],
    ['Booking.com', 'Listing link', 'https://www.booking.com/hotel/us/the-oak.html', 'new:entire_home'],
    ['Booking.com', 'Calendar link', 'https://admin.booking.com/hotel/hoteladmin/ical.html?t=1', 'new:entire_home'],
    ['Furnished Finder', 'Calendar link', 'https://www.furnishedfinder.com/feed/77', 'new:entire_home'],
    ['Swimply', 'Listing link', 'https://www.swimply.com/pooldetails/123', 'idea:pool'], // the ticked pool is the natural home for a pool site
    ['Craigslist', 'Listing link', 'http://losangeles.craigslist.org/wst/prk/d/venice/7.html', 'idea:pool'],
    ['Not recognised', null, 'https://airbnb.com.evil.example/rooms/1', null],
    ['Not recognised', null, 'https://notairbnb.com/rooms/1', null],
    ['Not recognised', null, 'ftp://vrbo.com/listing/1', null],
    ['Not recognised', null, 'javascript:alert(1)', null],
    ['Not recognised', null, 'https://example.com/listing/1', null],
    ['Not recognised', null, 'https://www.vrbo.com/123 and some words', null],
  ], 'a repeated line makes one row');
  assert.equal(await summary(page), '2 spaces and 5 sites will be added');
  // a choice the owner made stays while they keep typing; one that no longer exists falls back
  await page.getByLabel('For which space?').nth(6).selectOption('new:parking_spot');
  await page.getByLabel('Paste your listing links or calendar links, one per line.').press('End');
  await page.getByLabel('Paste your listing links or calendar links, one per line.').pressSequentially('\nhttps://www.spothero.com/spot/5');
  const after = await rows(page);
  assert.equal(after.find((r) => r.site === 'Craigslist').space, 'new:parking_spot');
  assert.equal(after.find((r) => r.site === 'SpotHero').space, 'new:parking_spot');
  await page.getByRole('checkbox', { name: 'Pool by the hour' }).uncheck();
  assert.equal((await rows(page)).find((r) => r.site === 'Swimply').space, 'new:pool', 'unticking the idea moves its link to a new space of that kind');
  assert.equal(await page.locator('#mount a:not([data-find]), #mount img, #mount iframe, #mount link, #mount script').count(), 0, 'a pasted link is never made into something that loads');
  // "Find it": the only links in the panel open each site's own search at this address, in a new tab; they are built from the
  // address text and nothing is requested until the host taps one
  const finds = await page.locator('#mount a[data-find]').evaluateAll((els) => els.map((a) => [a.dataset.find, a.textContent, a.getAttribute('href'), a.target, a.rel]));
  assert.deepEqual(finds.map((f) => f[0]), ['airbnb', 'vrbo', 'booking_com']);
  assert.ok(finds.every((f) => f[3] === '_blank' && /noopener/.test(f[4]) && /^Find it on /.test(f[1])), JSON.stringify(finds));
  const shown = (await page.locator('#mount [data-ap="address"], #mount .ap-address').first().innerText().catch(() => '')).split('\n')[0].trim();
  assert.match(finds[0][2], /^https:\/\/www\.airbnb\.com\/s\/[^/]+\/homes$/);
  assert.match(finds[1][2], /^https:\/\/www\.vrbo\.com\/search\?destination=[^&]+$/);
  assert.match(finds[2][2], /^https:\/\/www\.booking\.com\/searchresults\.html\?ss=[^&]+$/);
  assert.equal(new Set(finds.map((f) => decodeURIComponent(f[2].replace(/^.*(?:\/s\/|destination=|ss=)/, '').replace(/\/homes$/, '')))).size, 1, 'all three carry the same address text');
  assert.ok(await page.locator('#mount [data-ap="paste-button"]').isVisible(), 'a button pastes a copied link');
  await page.waitForTimeout(500);
  assert.deepEqual([...new Set(rec.local.map((u) => u.split('?')[0]))].sort(), ['/host/add-property.css', '/host/add-property.js', PAGE], 'only the page, its script and its styles were requested');
  assert.deepEqual(rec.external, [], 'no pasted link was requested');
});

await scenario('the scan finds nothing: the same panel asks what you rent, with no failure wording', async (page) => {
  await open(page, 'case=none');
  await scanFor(page, '77 Elm Ave, Pasadena, CA 91101');
  await headingIs(page, 'Add what you rent here.');
  assert.equal(await focused(page), 'h2:Add what you rent here.');
  await liveText(page, 'Add what you rent here.');
  assert.equal(await page.locator('[data-ap="fact"], [data-ap="idea"], [data-ap="more"]').count(), 0);
  assert.deepEqual([await page.getByLabel('City').inputValue(), await page.getByLabel('State').inputValue(), await page.getByLabel('ZIP').inputValue()], ['Pasadena', 'CA', '91101']);
  assert.deepEqual(await page.locator('[data-ap="kinds"] label').allInnerTexts(), KINDS);
  assert.equal(await page.locator('[data-ap="kinds"] legend').innerText(), 'What do you rent here?');
  assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0);
  await checkWords(page, 'fill in by hand'); await checkLabels(page, 'fill in by hand');
  await page.getByRole('checkbox', { name: 'Whole home' }).check();
  await page.getByRole('checkbox', { name: 'Pool', exact: true }).check();
  await paste(page, [AIRBNB]);
  assert.deepEqual(await page.getByLabel('For which space?').evaluate((s) => [...s.querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)])),
    [['What you ticked', ['Whole home', 'Pool']], ['A new space', KINDS.filter((k) => k !== 'Whole home' && k !== 'Pool')]]);
  assert.equal(await page.getByLabel('For which space?').inputValue(), 'kind:entire_home');
  assert.equal(await summary(page), '2 spaces and 1 site will be added');
  await page.getByLabel('City').fill('South Pasadena');
  await shot(page, '04-by-hand-desktop');
  await page.locator('[data-ap="add"]').click();
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]').textContent === 'Added');
  assert.deepEqual((await calls(page)).done, [{
    place: { address: '77 Elm Ave', city: 'South Pasadena', state: 'CA', zip: '91101', title: '77 Elm Ave' },
    about: null, // nothing was found, so nothing is known about the home
    spaces: [{ ref: 's1', type: 'entire_home', title: 'Whole home', fromIdea: null }, { ref: 's2', type: 'pool', title: 'Pool', fromIdea: null }],
    links: [{ channel: 'airbnb', kind: 'listing', url: AIRBNB, spaceRef: 's1' }],
    ideas: [],
    scanned: false,
  }]);
});

await scenario('the scan throws: still the same calm panel, and a bare address adds on its own', async (page) => {
  await open(page, 'case=throws');
  await scanFor(page, '9 Hill Rd');
  await headingIs(page, 'Add what you rent here.');
  await checkWords(page, 'scan threw');
  assert.doesNotMatch(await page.locator('body').innerText(), /503|upstream/);
  assert.deepEqual([await page.getByLabel('City').inputValue(), await page.getByLabel('State').inputValue(), await page.getByLabel('ZIP').inputValue()], ['', '', '']);
  await page.locator('[data-ap="add"]').click();
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]').textContent === 'Added');
  assert.deepEqual((await calls(page)).done, [{ place: { address: '9 Hill Rd', city: null, state: null, zip: null, title: '9 Hill Rd' }, about: null, spaces: [], links: [], ideas: [], scanned: false }]);
});

await scenario('several homes at the address: "Which one is yours?", a filter over 8, arrow keys, then a second scan', async (page) => {
  await open(page, 'case=units');
  await scanFor(page, '500 Main St, Santa Monica');
  await headingIs(page, 'Which one is yours?');
  assert.equal(await focused(page), 'h2:Which one is yours?');
  assert.equal(await page.locator('[data-ap="unit-intro"]').innerText(), 'This address has 12 homes.');
  const units = page.locator('[data-ap="units"] button');
  assert.equal(await units.count(), 12);
  const filter = page.getByLabel('Find yours');
  assert.equal(await filter.count(), 1, 'more than 8 homes: a filter box');
  await checkWords(page, 'units'); await checkLabels(page, 'units');
  await shot(page, '05-units-desktop');
  await filter.fill('10 7');
  assert.deepEqual(await units.allInnerTexts(), ['Unit 107']);
  assert.equal(await page.locator('[data-ap="unit-count"]').innerText(), '1 of 12');
  await filter.fill('zzz');
  assert.equal(await units.count(), 0);
  assert.equal(await page.locator('[data-ap="unit-count"]').innerText(), 'No match. Check the number.');
  await filter.fill('');
  assert.equal(await units.count(), 12);
  // one tab stop for the list; arrows move inside it
  await filter.focus();
  await page.keyboard.press(tabKey());
  assert.equal(await focused(page), 'button:Unit 101');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  assert.equal(await focused(page), 'button:Unit 103');
  await page.keyboard.press('End');
  assert.equal(await focused(page), 'button:Unit 112');
  await page.keyboard.press(tabKey());
  assert.equal(await focused(page), 'button:I own the whole building');
  await page.getByRole('button', { name: 'Unit 105' }).click();
  await headingIs(page, "Here's what we found");
  assert.deepEqual((await calls(page)).scans.map((s) => [s.address, s.unit, s.ownerType]), [['500 Main St, Santa Monica', null, null], ['500 Main St, Santa Monica', '105', null]]);
  // regression: the chosen unit stays in the saved address (it used to be saved as the building's street alone)
  await page.locator('[data-ap="add"]').click();
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]')?.textContent === 'Added');
  assert.match((await calls(page)).done[0].place.address, /\bUnit 105$/);
});

await scenario('"I own the whole building" scans again as the whole building; 8 homes or fewer show no filter', async (page) => {
  await open(page, 'case=few');
  await scanFor(page, '500 Main St, Santa Monica');
  await headingIs(page, 'Which one is yours?');
  assert.equal(await page.locator('[data-ap="units"] button').count(), 3);
  assert.equal(await page.locator('[data-ap="unit-filter"]').count(), 0);
  await page.getByRole('button', { name: 'I own the whole building' }).click();
  await headingIs(page, "Here's what we found");
  assert.deepEqual((await calls(page)).scans.map((s) => [s.unit, s.ownerType]), [[null, null], [null, 'building']]);
});

await scenario('several homes but no list of them: the owner types the unit, and it goes with the second scan', async (page) => {
  await open(page, 'case=nounits');
  await scanFor(page, '500 Main St, Santa Monica');
  await headingIs(page, 'Which one is yours?');
  assert.equal(await page.locator('[data-ap="units"], [data-ap="unit-filter"], [data-ap="unit-intro"]').count(), 0);
  await checkWords(page, 'typed unit'); await checkLabels(page, 'typed unit'); await checkLayout(page, 'typed unit');
  await page.getByRole('button', { name: 'Use this unit' }).click();
  assert.equal((await calls(page)).scans.length, 1, 'an empty unit scans nothing');
  await page.getByLabel('Your unit number').fill('4B');
  await page.getByLabel('Your unit number').press('Enter');
  await headingIs(page, "Here's what we found");
  assert.deepEqual((await calls(page)).scans.map((s) => [s.unit, s.ownerType]), [[null, null], ['4B', null]]);
});

await scenario('facts but no ideas: the tiles show and the owner ticks the standard kinds of space', async (page) => {
  await open(page, 'case=factsonly');
  await scanFor(page, '12 Oak St, Venice');
  await headingIs(page, "Here's what we found");
  await liveText(page, 'Found 6 things about your property.');
  assert.equal(await page.locator('[data-ap="fact"]').count(), 6);
  assert.equal(await page.locator('[data-ap="easy"], [data-ap="more"], [data-ap="place-fields"]').count(), 0);
  assert.deepEqual(await page.locator('[data-ap="kinds"] label').allInnerTexts(), KINDS);
  await page.getByRole('checkbox', { name: 'Backyard' }).check();
  assert.equal(await summary(page), '1 space will be added');
  await page.locator('[data-ap="add"]').click();
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]').textContent === 'Added');
  assert.deepEqual((await calls(page)).done, [{ place: { address: '12 Oak St', city: 'Venice', state: 'CA', zip: '90291', title: '12 Oak St' },
    about: { type: 'house', bedrooms: null, lat: null, lng: null },
    spaces: [{ ref: 's1', type: 'backyard', title: 'Backyard', fromIdea: null }], links: [], ideas: [], scanned: true }]);
});

await scenario('the page refuses the save: its message shows as plain text and the button comes back', async (page) => {
  await open(page, 'case=happy&reject=1');
  await scanFor(page, '12 Oak St, Venice');
  await headingIs(page, "Here's what we found");
  await page.getByRole('checkbox', { name: 'Driveway parking' }).check();
  const add = page.locator('[data-ap="add"]');
  await add.click();
  assert.equal(await add.innerText(), 'Adding…');
  await page.waitForFunction(() => document.querySelector('[data-ap="error"]').textContent !== '');
  const error = page.locator('[data-ap="error"]');
  assert.equal(await error.innerText(), 'That address is already in your list. <b>Open it</b> to add more.');
  assert.equal(await error.getAttribute('role'), 'alert');
  assert.equal(await error.locator('*').count(), 0, 'the message is text, not markup');
  assert.equal(await add.innerText(), 'Add property');
  assert.equal(await add.isEnabled(), true);
  assert.equal(await page.getByRole('checkbox', { name: 'Driveway parking' }).isChecked(), true, 'what was ticked is kept');
  await add.click();
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]').textContent === 'Added');
  assert.equal(await error.innerText(), '');
  assert.equal((await calls(page)).done.length, 2);
});

await scenario('prefill: the address is in the box, nothing is scanned until the button, and the earlier choices are ticked', async (page) => {
  await open(page, 'case=happy&prefill=1');
  assert.equal(await address(page).inputValue(), '12 Oak St, Venice, CA 90291');
  await page.waitForTimeout(300);
  assert.equal((await calls(page)).scans.length, 0, 'no scan before the button');
  await page.getByRole('button', { name: 'Scan my property' }).click();
  await headingIs(page, "Here's what we found");
  assert.deepEqual(await page.getByRole('checkbox', { checked: true }).evaluateAll((els) => els.map((el) => el.dataset.idea)), ['pool', 'adu']);
  assert.equal(await page.locator('[data-ap="more"]').evaluate((d) => d.open), true, '"More ideas" is open because it holds a ticked idea');
  assert.equal(await summary(page), '2 spaces will be added');
  await page.locator('[data-ap="add"]').click();
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]').textContent === 'Added');
  assert.deepEqual((await calls(page)).done[0].spaces, [
    { ref: 's1', type: 'pool', title: 'Pool by the hour', fromIdea: 'pool' },
    { ref: 's2', type: 'adu', title: 'Guest house', fromIdea: 'adu' },
  ]);
});

await scenario('markup in the scan, in the address and in pasted lines is shown as text', async (page) => {
  const PWN = '<img src=x onerror="window.__pwn=1">';
  await open(page, 'case=markup');
  await scanFor(page, `12 Oak St ${PWN}`);
  await headingIs(page, 'Scanning your property');
  assert.equal(await page.locator('[data-ap="where"] .ap-where-text').innerText(), `12 Oak St ${PWN}`);
  await headingIs(page, "Here's what we found");
  assert.equal(await page.locator('[data-ap="where"] .ap-where-text').innerText(), `12 Oak St ${PWN}, Venice, CA 90291`);
  assert.deepEqual(await page.locator('[data-ap="fact"]').first().evaluate((li) => [li.querySelector('.ap-fact-label').textContent, li.querySelector('.ap-fact-text').textContent]), [`Home ${PWN}`, `House ${PWN}`]);
  assert.deepEqual((await ideaCards(page.locator('[data-ap="easy"]')))[0], { name: `Driveway ${PWN}`, why: `Near the train ${PWN}`, range: 'about $1,200 to $3,457 a year', ticked: false });
  await page.getByRole('checkbox', { name: `Driveway ${PWN}` }).check();
  await paste(page, ['<img src=x onerror="window.__pwn=2">', '<script>window.__pwn=3</script>', 'https://www.airbnb.com/rooms/1?x=<svg onload="window.__pwn=4">']);
  const got = await rows(page);
  assert.deepEqual(got.map((r) => [r.site, r.url]), [
    ['Not recognised', '<img src=x onerror="window.__pwn=2">'],
    ['Not recognised', '<script>window.__pwn=3</script>'],
    ['Not recognised', 'https://www.airbnb.com/rooms/1?x=<svg onload="window.__pwn=4">'], // a line with spaces is not one link
  ]);
  await paste(page, ['https://www.airbnb.com/rooms/1?x=<b>bold</b>']);
  assert.deepEqual((await rows(page)).map((r) => [r.site, r.url]), [['Airbnb', 'https://www.airbnb.com/rooms/1?x=%3Cb%3Ebold%3C/b%3E']]);
  assert.equal(await page.getByLabel('For which space?').locator('option').first().innerText(), `Driveway ${PWN}`);
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__pwn), undefined, 'no pasted or scanned markup ran');
  assert.equal(await page.locator('#mount img, #mount script, #mount b, #mount svg:not([aria-hidden])').count(), 0);
  await page.locator('[data-ap="add"]').click();
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]').textContent === 'Added');
  const done = (await calls(page)).done[0];
  assert.equal(done.place.title, `12 Oak St ${PWN}`);
  assert.equal(done.spaces[0].title, `Driveway ${PWN}`);
});

await scenario('a recogniser from the page is used in place of the built-in one; profile pages and non-web links are ignored', async (page) => {
  await open(page, 'case=happy&recog=1');
  await scanFor(page, '12 Oak St, Venice');
  await headingIs(page, "Here's what we found");
  await paste(page, ['https://www.airbnb.com/users/show/77', 'https://stays.example/cabin', 'javascript:alert(1)', 'https://www.vrbo.com/123']);
  assert.deepEqual((await rows(page)).map((r) => [r.state, r.site, r.chip]), [
    ['ignored', 'Airbnb profile page', null],
    ['listing', 'Direct booking', 'Listing link'],
    ['ignored', 'Not recognised', null],
    ['ignored', 'Not recognised', null],
  ]);
  assert.deepEqual([...new Set(await page.evaluate(() => window.__recognised))], ['https://www.airbnb.com/users/show/77', 'https://stays.example/cabin', 'javascript:alert(1)', 'https://www.vrbo.com/123']);
  await page.locator('[data-ap="add"]').click();
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]').textContent === 'Added');
  const done = (await calls(page)).done[0];
  assert.deepEqual(done.links, [{ channel: 'direct', kind: 'listing', url: 'https://stays.example/cabin', spaceRef: 's1' }]);
  assert.deepEqual(done.spaces, [{ ref: 's1', type: 'entire_home', title: 'Whole home', fromIdea: null }]);
});

await scenario('progress that names its stages and says when each is done ticks them one by one', async (page) => {
  await open(page, 'case=objects&gate=1');
  await scanFor(page, '12 Oak St, Venice');
  await headingIs(page, 'Scanning your property');
  assert.deepEqual(await stages(page), [['Finding your address', 'working'], ['Looking at the photo', 'working']]);
  await next(page);
  assert.deepEqual(await stages(page), [['Finding your address', 'working'], ['Looking at the photo', 'done']]);
  await next(page);
  assert.deepEqual(await stages(page), [['Finding your address', 'done'], ['Looking at the photo', 'done']]);
  await next(page);
  await headingIs(page, "Here's what we found");
});

await scenario('change address, a picked suggestion, cancel and destroy', async (page) => {
  await open(page, 'case=happy&gate=1');
  await page.evaluate(() => window.__choose('12 Oak St, Venice, CA 90291', { lat: 33.99, lng: -118.46 }));
  await page.getByRole('button', { name: 'Scan my property' }).click();
  await headingIs(page, 'Scanning your property');
  await page.getByRole('button', { name: 'Change address' }).click();
  assert.equal(await page.locator('#mount h2').innerText(), 'Where is it?');
  assert.equal(await address(page).inputValue(), '12 Oak St, Venice, CA 90291', 'the typed address is kept');
  assert.equal(await focused(page), 'input:');
  assert.equal(await page.evaluate(() => window.__aborted), 1, 'the scan was told to stop');
  for (let i = 0; i < 5; i++) await next(page); // the abandoned scan finishes in the background
  await page.waitForTimeout(700);
  assert.equal(await page.locator('#mount h2').innerText(), 'Where is it?', 'a scan that was left behind changes nothing');
  assert.equal(await address(page).evaluate((el) => el.selectionEnd - el.selectionStart), 27, 'the old address is selected, ready to be typed over');
  await address(page).press('ArrowRight'); // collapse the selected address to the right, including on macOS
  await address(page).pressSequentially(' ');
  await address(page).press('Backspace');
  await address(page).press('Enter');
  await headingIs(page, 'Scanning your property');
  for (let i = 0; i < 4; i++) { await next(page); await page.waitForTimeout(20); }
  await headingIs(page, "Here's what we found");
  assert.deepEqual((await calls(page)).scans.map((s) => s.picked), [{ lat: 33.99, lng: -118.46 }, null], 'a picked place goes with the scan until the owner types again');
  assert.equal(await page.evaluate(() => window.__suggest.length), 2, 'the suggestion list is attached again when the box comes back');
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await calls(page)).cancelled, 1);
  await page.evaluate(() => window.__handle.destroy());
  assert.deepEqual(await page.locator('#mount').evaluate((el) => [el.childNodes.length, el.classList.contains('ap')]), [0, false], 'destroy leaves the element as it was given');
  await open(page, 'case=happy&cancel=0');
  assert.equal(await page.getByRole('button', { name: 'Cancel' }).count(), 0, 'no Cancel when the page gives no onCancel');
  await scanFor(page, '12 Oak St');
  await headingIs(page, "Here's what we found");
  assert.equal(await page.getByRole('button', { name: 'Cancel' }).count(), 0);
});

// Every moment at a phone width: no sideways scroll and 44 px tap targets.
async function phoneWalk(page, tag) {
  await open(page, 'case=happy&gate=1');
  await checkLayout(page, 'ask');
  await shot(page, `${tag}-1-ask`);
  await scanFor(page, '1234 North Extremely Long Boulevard Name Apartment 5, Rancho Santa Margarita, CA 92688');
  await headingIs(page, 'Scanning your property');
  await next(page); await next(page);
  await checkLayout(page, 'scanning');
  await shot(page, `${tag}-2-scanning`);
  await next(page); await next(page);
  await headingIs(page, "Here's what we found");
  await page.locator('[data-ap="more"] summary').click();
  await page.getByRole('checkbox', { name: 'Driveway parking' }).check();
  await page.getByRole('checkbox', { name: 'Guest house' }).check();
  await paste(page, [`${AIRBNB}&a_very_long_parameter=${'x'.repeat(120)}`, 'webcal://www.vrbo.com/icalendar/abc123.ics', `not-a-link-${'y'.repeat(120)}`]);
  assert.equal(await page.locator('[data-ap="link"]').count(), 3);
  await checkLayout(page, 'found');
  const tiles = await page.locator('[data-ap="fact"]').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
  assert.ok(tiles.every((w) => w >= 120), `tiles stay readable (${tiles.map(Math.round).join(', ')})`);
  await shot(page, `${tag}-3-found`);
  await open(page, 'case=units');
  await scanFor(page, '500 Main St, Santa Monica');
  await headingIs(page, 'Which one is yours?');
  await checkLayout(page, 'units');
  await shot(page, `${tag}-4-units`);
  await open(page, 'case=none');
  await scanFor(page, '77 Elm Ave, Pasadena, CA 91101');
  await headingIs(page, 'Add what you rent here.');
  await page.getByRole('checkbox', { name: 'Whole home' }).check();
  await paste(page, [AIRBNB]);
  await checkLayout(page, 'by hand');
  await shot(page, `${tag}-5-by-hand`);
}
await scenario('320 px wide: no sideways scroll and 44 px tap targets in every moment', (page) => phoneWalk(page, 'phone320'), { viewport: { width: 320, height: 640 } });
await scenario('390 px wide: no sideways scroll and 44 px tap targets in every moment', async (page) => {
  await phoneWalk(page, 'phone390');
  const box = await page.locator('[data-ap="add"]').boundingBox();
  const foot = await page.locator('.ap-foot').boundingBox();
  assert.ok(box.width >= foot.width * 0.6, 'on a phone the one button takes most of the row');
}, { viewport: { width: 390, height: 800 } });

await scenario('dark mode: every surface follows the page colours', async (page) => {
  await open(page, 'case=happy');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(11, 16, 22)');
  assert.equal(await css(page, '#mount input', 'backgroundColor'), 'rgb(18, 26, 35)');
  assert.equal(await css(page, '[data-ap="scan"]', 'backgroundColor'), 'rgb(45, 212, 191)');
  assert.equal(await css(page, '[data-ap="scan"]', 'color'), 'rgb(6, 43, 40)');
  await scanFor(page, '12 Oak St, Venice');
  await headingIs(page, "Here's what we found");
  await page.getByRole('checkbox', { name: 'Pool by the hour' }).check();
  await paste(page, [AIRBNB, 'nope']);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-key="pool"]')).borderTopColor === 'rgb(45, 212, 191)');
  assert.equal(await css(page, '#mount h2', 'color'), 'rgb(238, 243, 246)');
  assert.equal(await css(page, '[data-ap="fact"]', 'backgroundColor'), 'rgb(24, 34, 45)');
  assert.equal(await css(page, '[data-ap="fact"] .ap-fact-text', 'color'), 'rgb(238, 243, 246)');
  assert.equal(await css(page, '[data-key="parking_spot"]', 'backgroundColor'), 'rgb(18, 26, 35)');
  assert.equal(await css(page, '[data-ap="paste"]', 'backgroundColor'), 'rgb(18, 26, 35)');
  assert.equal(await css(page, '[data-ap="paste"]', 'color'), 'rgb(238, 243, 246)');
  assert.equal(await css(page, '[data-ap="link-space"]', 'backgroundColor'), 'rgb(18, 26, 35)');
  assert.equal(await css(page, '[data-ap="add"]', 'backgroundColor'), 'rgb(45, 212, 191)');
  // nothing in the panel is left with a light background or dark text
  const stray = await page.locator('#mount *').evaluateAll((els) => els.filter((el) => {
    const s = getComputedStyle(el), rgb = (v) => (v.match(/[\d.]+/g) ?? []).map(Number);
    const [r, g, b, a = 1] = rgb(s.backgroundColor), [tr, tg, tb] = rgb(s.color);
    return (a > 0.5 && r + g + b > 600) || (el.childElementCount === 0 && el.textContent.trim() && tr + tg + tb < 200 && !el.closest('.ap-primary, option, optgroup'));
  }).map((el) => `${el.tagName.toLowerCase()}.${el.className}`));
  assert.deepEqual(stray, []);
  await shot(page, '06-found-dark');
}, { colorScheme: 'dark' });

await scenario('reduced motion: nothing animates and the flow still works', async (page) => {
  await open(page, 'case=happy&gate=1');
  await scanFor(page, '12 Oak St, Venice');
  await headingIs(page, 'Scanning your property');
  await next(page);
  assert.equal(await css(page, '.ap-stage', 'animationName'), 'none');
  assert.equal(await css(page, '.ap-stage[data-state="done"] .ap-stage-mark', 'animationName'), 'none');
  assert.equal(await css(page, '.ap-stage[data-state="done"] .ap-stage-mark svg', 'animationName'), 'none');
  assert.equal(await css(page, '.ap-stage[data-state="done"] .ap-stage-mark svg', 'opacity'), '1', 'the tick still shows');
  assert.equal(await css(page, '.ap-stage[data-state="working"] .ap-stage-mark', 'animationName'), 'none');
  await next(page); await next(page); await next(page);
  await headingIs(page, "Here's what we found");
  assert.equal(await css(page, '[data-ap="fact"]', 'animationName'), 'none');
  assert.equal(await css(page, '[data-ap="fact"]', 'opacity'), '1');
  await page.getByRole('checkbox', { name: 'Driveway parking' }).check();
  assert.equal(await css(page, '[data-key="parking_spot"]', 'transitionDuration'), '0s');
  assert.equal(await css(page, '[data-key="parking_spot"] .ap-check', 'transitionDuration'), '0s');
  assert.equal(await css(page, '[data-key="parking_spot"]', 'borderTopColor'), 'rgb(15, 118, 110)', 'the ticked state shows at once');
  assert.equal(await css(page, '[data-ap="summary"]', 'animationName'), 'none');
  await paste(page, [AIRBNB]);
  assert.equal(await css(page, '[data-ap="link"]', 'animationName'), 'none');
  const moving = await page.locator('#mount *').evaluateAll((els) => els.filter((el) => { const s = getComputedStyle(el); return s.animationName !== 'none' || s.transitionDuration.split(',').some((d) => parseFloat(d) > 0); }).length);
  assert.equal(moving, 0);
  await page.locator('[data-ap="add"]').click();
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]').textContent === 'Added');
  assert.equal((await calls(page)).done[0].spaces.length, 2);
}, { reducedMotion: 'reduce' });

await scenario('keyboard only: the whole happy path without a pointer', async (page) => {
  await open(page, 'case=happy');
  await page.keyboard.press(tabKey());
  assert.equal(await page.evaluate(() => document.activeElement?.name), 'address', 'the box is the first stop');
  await page.keyboard.type('12 Oak St, Venice');
  await page.keyboard.press('Enter');
  await headingIs(page, "Here's what we found");
  assert.equal(await focused(page), "h2:Here's what we found");
  await tabTo(page, 'input[data-idea="parking_spot"]');
  assert.notEqual(await css(page, '[data-key="parking_spot"]', 'outlineStyle'), 'none', 'the focused card shows a focus ring');
  await page.keyboard.press('Space');
  await tabTo(page, 'input[data-idea="pool"]');
  await page.keyboard.press('Space');
  assert.equal(await summary(page), '2 spaces will be added');
  await tabTo(page, '[data-ap="more"] summary');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('[data-ap="more"]').evaluate((d) => d.open), true);
  await tabTo(page, 'textarea');
  await page.keyboard.type(AIRBNB);
  await page.keyboard.press('Enter');
  await page.keyboard.type('webcal://www.vrbo.com/icalendar/abc123.ics');
  await page.keyboard.press('Enter');
  await page.keyboard.type('junk');
  await tabTo(page, 'select');
  assert.equal(await page.evaluate(() => document.activeElement.value), 'new:entire_home');
  if (browserName === 'chromium') {
    // Type ahead to the same option. On macOS ArrowUp alone keeps the old selection.
    for (const key of 'pool by') await page.keyboard.press(key === ' ' ? 'Space' : key);
    assert.equal(await page.evaluate(() => document.activeElement.value), 'idea:pool');
    assert.equal(await summary(page), '3 spaces and 2 sites will be added');
  }
  await tabTo(page, '[data-ap="add"]');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]').textContent === 'Added');
  const done = (await calls(page)).done;
  assert.equal(done.length, 1);
  assert.deepEqual(done[0].spaces.map((s) => s.title), ['Driveway parking', 'Pool by the hour', 'Whole home']);
  assert.deepEqual(done[0].links.map((l) => [l.channel, l.kind, l.spaceRef]), [['airbnb', 'listing', browserName === 'chromium' ? 's2' : 's3'], ['vrbo', 'calendar', 's3']]);
});

// ---------------------------------------------------------------- "Do you live here?", legal net per idea, and the place of rules (same pipeline as the estimator)
const NOW_RULES = '2026-11-29T12:00:00Z';
const dollarsText = (cents) => '$' + Math.round(cents / 100).toLocaleString('en-US');
const rangeOf = (cents) => `about ${dollarsText(cents.low)} to ${dollarsText(cents.high)} a year`;
const rowOf = (L, id) => L.main.ranking.find((r) => r.id === id);
const card = (page, key) => page.locator(`[data-ap=idea][data-key="${key}"]`);
const extra = (page, key) => page.locator(`[data-ap=idea][data-key="${key}"]`).locator('xpath=following-sibling::*[@data-ap="idea-extra"]');
const answer = (page, text) => page.locator('label.ap-kind', { hasText: text }).click();

/** Each figure on screen is marked "Local rules were NOT applied" exactly when core says no rule was applied to it; the panel note shows when any is. */
async function marksMatchCore(page, L) {
  const est = L.main.ranking.filter((r) => r.status === 'estimated' && !L.main.opt.investments.includes(r.id));
  for (const r of est) {
    if (!(await card(page, r.id).count())) continue;
    // three states: red "NOT applied" when not checked or a lease; amber "no local rule on file" for a use the place's rules do not cover
    const amber = !r.rulesApplied && r.uncheckedReason === 'no_rule_on_file';
    assert.equal(await extra(page, r.id).locator('[data-ap=idea-rules-not-applied]').count(), !r.rulesApplied && !amber ? 1 : 0, `${r.id}: NOT-applied mark matches core`);
    assert.equal(await extra(page, r.id).locator('[data-ap=idea-no-rule-on-file]').count(), amber ? 1 : 0, `${r.id}: "no rule on file" mark matches core`);
  }
  const any = est.some((r) => !r.rulesApplied);
  const note = page.locator('[data-ap=rules-not-applied]');
  assert.equal(await note.isVisible(), any);
  if (any) assert.doesNotMatch(await note.innerText(), /Choose the place/);
  if (any && est.some((r) => r.rulesApplied)) {
    assert.equal(await note.getAttribute('data-coverage'), 'partial');
    assert.match(await note.innerText(), /^Short-term rental rules for City of Los Angeles are applied\. No local rule is on file for: .+ — check before renting\.$/);
  }
}
async function rulesScenario(page, shotName) {
  await open(page, 'case=maprules');
  await scanFor(page, MAP_ADDRESS);
  await headingIs(page, "Here's what we found");
  const scan = mapScan(MAP_ADDRESS, { rules: true });
  const L = (residence) => legalIncomeView(scan.profile, { now: NOW_RULES, view: 'house', residence });
  // not answered: the "live here" figure, with the "do not live here" case beside it
  const yes = L('yes'), no = L('no'), skip = L(null);
  const room = rowOf(skip, 'private_room');
  assert.equal(await card(page, 'private_room').locator('.ap-idea-range').innerText(), rangeOf({ low: room.netLowCentsPerYear, high: room.netHighCentsPerYear }), 'the figure is the estimator pipeline\'s net range');
  assert.match(await extra(page, 'private_room').innerText(), /If you do not live here: not permitted/i);
  assert.equal(await page.locator('[data-ap=rules-place-field]').isVisible(), false, 'the place is known: no question about it');
  // the place is known, so the note never asks for it; it shows only because some figures (a backyard, a 30+ day stay) have no local
  // rule on file, and then each of those figures is marked, and only those (the review: a figure with no rules applied must say so)
  await marksMatchCore(page, skip);
  // the deductions, each with its rule and source
  await extra(page, 'private_room').locator('summary').click();
  const how = await extra(page, 'private_room').locator('.ap-money').innerText();
  for (const word of [/Gross \$/, /listing-site fee/i, /occupancy tax/i, /registration/i, /Net \$/]) assert.match(how, word);
  assert.ok(await extra(page, 'private_room').locator('.ap-money a[href^="https://"]').count() >= 2, 'rules link to their sources');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${shotName}-skip.png`), fullPage: true });
  // I do not live here: not permitted, no figure, the rule named, listed after the figures
  await answer(page, 'No, an investment');
  await page.waitForFunction(() => document.querySelector('[data-ap=idea][data-key=private_room]').closest('.ap-idea-wrap').querySelector('[data-ap=not-permitted]'));
  assert.match(await extra(page, 'private_room').innerText(), /^Not permitted because you do not live here: City of Los Angeles allows short-term rental/);
  assert.equal(await card(page, 'private_room').locator('.ap-idea-range').count(), 0, 'no figure for what is not permitted');
  const back = rowOf(no, 'backyard');
  assert.equal(await card(page, 'backyard').locator('.ap-idea-range').innerText(), rangeOf({ low: back.netLowCentsPerYear, high: back.netHighCentsPerYear }));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${shotName}-no.png`), fullPage: true });
  // yes: the figure with no "do not live here" line
  await answer(page, 'Yes, it is my primary residence');
  const r2 = rowOf(yes, 'private_room');
  await page.waitForFunction((t) => document.querySelector('[data-ap=idea][data-key=private_room] .ap-idea-range')?.textContent === t, rangeOf({ low: r2.netLowCentsPerYear, high: r2.netHighCentsPerYear }));
  assert.equal(await extra(page, 'private_room').locator('[data-ap=if-not-living]').count(), 0);
  // stay-length options: no figure, nothing taken off, said plainly
  assert.match(await extra(page, 'private_room--30plus').innerText(), /No figure yet: no sourced price/);
  assert.match(await extra(page, 'private_room--30plus').innerText(), /do not apply to stays over 30 days/);
  assert.deepEqual((await page.evaluate(() => window.__scanAsked)).length, 1, 'answering does not scan the property again');
  await checkWords(page, 'rules');
  await checkLabels(page, 'rules');
}
await scenario('Do you live here?: the net of each idea, each deduction with its source, Not permitted where the rules say so, and the same figures as the estimator pipeline', (page) => rulesScenario(page, 'rules-1280'), { photo: (route) => mockPhoto(route) });
await scenario('Do you live here? at 390 px: fits, 44 px targets', async (page) => {
  await rulesScenario(page, 'rules-390');
  await page.locator('[data-ap=photo]').evaluate((el) => el.remove()); // the photo's own buttons are checked in the photo scenarios
  await checkLayout(page, 'rules 390');
}, { viewport: { width: 390, height: 844 }, photo: (route) => mockPhoto(route) });

await scenario('no place found: the figures say plainly that local rules were NOT applied; choosing the place applies them and the warning goes', async (page) => {
  await open(page, 'case=map');
  await scanFor(page, MAP_ADDRESS);
  await headingIs(page, "Here's what we found");
  const bare = mapScan(MAP_ADDRESS);
  const without = legalIncomeView(bare.profile, { now: NOW_RULES, view: 'house' });
  const r0 = rowOf(without, 'private_room');
  assert.equal(await card(page, 'private_room').locator('.ap-idea-range').innerText(), rangeOf({ low: r0.netLowCentsPerYear, high: r0.netHighCentsPerYear }));
  const warn = page.locator('[data-ap=rules-not-applied]');
  assert.equal(await warn.isVisible(), true);
  assert.match(await warn.innerText(), /Local rules were NOT applied to these figures/);
  assert.equal(await page.locator('[data-ap=rules-place]').inputValue(), '');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'norules-before.png'), fullPage: true });
  await page.locator('[data-ap=rules-place]').selectOption('us-ca-los-angeles');
  const withPlace = legalIncomeView(bare.profile, { now: NOW_RULES, view: 'house', rulePlace: 'us-ca-los-angeles' });
  const r1 = rowOf(withPlace, 'private_room');
  await page.waitForFunction((t) => document.querySelector('[data-ap=idea][data-key=private_room] .ap-idea-range')?.textContent === t, rangeOf({ low: r1.netLowCentsPerYear, high: r1.netHighCentsPerYear }));
  assert.doesNotMatch(await warn.innerText(), /Choose the place/);
  await marksMatchCore(page, withPlace);
  assert.ok(r1.netHighCentsPerYear < r0.netHighCentsPerYear, 'the City of Los Angeles figure is lower than the unchecked one');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'norules-after.png'), fullPage: true });
  await checkWords(page, 'no place');
}, { photo: (route) => mockPhoto(route) });

await scenario('"Do you live here?" handed over from the estimator is reused, not asked again', async (page) => {
  await open(page, 'case=maprules&prefill=1&live=no');
  await scanFor(page, MAP_ADDRESS);
  await headingIs(page, "Here's what we found");
  assert.equal(await page.locator('[data-ap=live-no]').isChecked(), true);
  assert.deepEqual(await page.evaluate(() => window.__scanAsked), [{ residence: 'no', rulePlace: '' }]);
  assert.match(await extra(page, 'private_room').innerText(), /Not permitted/);
}, { photo: (route) => mockPhoto(route) });

// ---- review of the default-feasible change (codex-review-es-default-feasible) ------------------------------------------------
await scenario('review #3/#5: a handed-over unit rides as handUnit (the scan checks it against the address) and is kept in the saved street', async (page) => {
  await open(page, `case=happy&prefill=1&haddr=${encodeURIComponent('500 Main St, Santa Monica, CA 90401')}&hscope=unit&hunit=4&hparcel=lac-ain:9990000004`);
  await page.getByRole('button', { name: 'Scan my property' }).click();
  await headingIs(page, "Here's what we found");
  const o = await page.evaluate(() => window.__scanOpts[0]);
  assert.deepEqual([o.handUnit, o.parcel, o.scope], ['4', 'lac-ain:9990000004', 'unit']);
  assert.equal((await calls(page)).scans[0].unit, null, 'the handed unit is not passed as the owner\'s own pick');
  await page.locator('[data-ap="add"]').click();
  await page.waitForFunction(() => document.querySelector('[data-ap="add"]')?.textContent === 'Added');
  assert.match((await calls(page)).done[0].place.address, /\bUnit 4\b/, 'the unit is in the saved street');
});

await scenario('review #6: the estimate\'s typed prices belong to the address it sent: another address is scanned without them', async (page) => {
  await open(page, 'case=happy&prefill=1&hassume=1');
  await page.getByRole('button', { name: 'Scan my property' }).click();
  await headingIs(page, "Here's what we found");
  await page.getByRole('button', { name: 'Change address' }).click();
  await scanFor(page, '14 Elm St, Venice, CA 90291');
  await headingIs(page, "Here's what we found");
  const opts = await page.evaluate(() => window.__scanOpts.map((o) => o.assumptions));
  assert.ok(opts[0]?.ov, 'the first address carries the typed rent');
  assert.equal(opts.at(-1), null, 'another address does not');
});

await scenario('review #13: a matched parcel whose records could not be read is never shown as an exact match; the reason is shown', async (page) => {
  for (const c of ['recordsfail', 'matchedfail']) {
    await open(page, `case=${c}`);
    await scanFor(page, '12 Oak St, Venice, CA 90291');
    await page.waitForSelector('[data-ap="identity"]');
    const t = await page.locator('[data-ap="identity"]').innerText();
    assert.doesNotMatch(t, /matches this address exactly/, c);
    assert.match(t, /could not be read/, c);
  }
});

await scenario('review #10: an idea priced from a listed asking price names the source; its price is not called a default', async (page) => {
  await open(page, 'case=mapsourced');
  await scanFor(page, MAP_ADDRESS);
  await headingIs(page, "Here's what we found");
  const notes = await page.locator('.ap-idea-note').allTextContents(); // inside folded "how this is worked out" parts
  const priced = notes.filter((t) => /Price from Inside Airbnb/.test(t));
  assert.ok(priced.length >= 1, notes.join(' | '));
  for (const t of priced) {
    assert.match(t, /listed asking price, CC BY 4\.0/);
    assert.match(t, /not earnings/i);
    assert.doesNotMatch(t, /Default assumptions \(not from local data\):[^.]*\bprice\b/, t);
  }
});

await browser.close();
server.close();
console.log(`\n${passed} scenario(s) passed, ${failures.length} failure(s)`);
if (allExternal.length) failures.push(`requests that left the local test server: ${allExternal.join(', ')}`);
if (failures.length) { console.error(failures.join('\n\n')); process.exit(1); }
