// Booking window e2e (Playwright) against booking/mock-server.mjs. Nothing leaves this computer.
// Run: node tests/booking.e2e.mjs   (BOOKING_SHOTS=<folder> also writes screenshots)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createMock } from '../booking/mock-server.mjs';
import { launchBrowser, tabKey } from './support/browser.mjs';

const mock = createMock({ csp: (p) => p.startsWith('/booking/') });
await new Promise((r) => mock.server.listen(Number(process.env.PORT) || 0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${mock.server.address().port}`;
const DEMO = `${ORIGIN}/booking/demo.html`;
const SHOTS = process.env.BOOKING_SHOTS;
const browser = await launchBrowser();
const failures = [];
let passed = 0;

async function scenario(name, fn, { viewport = { width: 1280, height: 900 }, timezoneId = 'Europe/Paris', colorScheme = 'light', state, url = DEMO, init, networkErrors = false } = {}) {
  mock.reset(state);
  const ctx = await browser.newContext({ viewport, timezoneId, colorScheme, locale: 'en-US' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000); // a busy computer must not read as a failure
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !(networkErrors && /ERR_EMPTY_RESPONSE|Failed to load resource/.test(m.text()))) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await ctx.route('**/*', (route) => (route.request().url().startsWith(ORIGIN) ? route.continue() : route.abort('failed')));
  if (init) await ctx.addInitScript(init);
  try {
    if (url) await page.goto(url);
    await fn(page, ctx);
    assert.deepEqual(errors, [], 'console errors');
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(`${name}: ${e.stack ?? e}`);
    console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`);
  } finally { await ctx.close(); }
}

const dialog = (page) => page.locator('.bk-dialog');
const freeTimes = (page) => page.locator('.bk-time[data-bk="pick"]');
const sent = (action) => mock.state.log.filter((b) => b.action === action);
async function openWindow(page) {
  await page.getByRole('button', { name: /Book a 15-minute call|Want help/ }).click();
  await dialog(page).waitFor();
}
async function toForm(page) {
  await openWindow(page);
  await freeTimes(page).first().click();
  await page.locator('#bk-first_name').waitFor();
}
async function fillForm(page) {
  await page.fill('#bk-first_name', 'Test');
  await page.fill('#bk-last_name', 'Visitor');
  await page.fill('#bk-email', 'visitor@example.com');
  await page.selectOption('#bk-role', 'homeowner');
}
async function toCode(page) {
  await toForm(page);
  await fillForm(page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#bk-code').waitFor();
}
const sendCode = async (page, code) => { await page.fill('#bk-code', code); await page.getByRole('button', { name: 'Send my request' }).click(); };

console.log('booking e2e');

await scenario('lazy: the page ships only the button; the window files come on first pointer or focus', async (page) => {
  const loaded = () => page.evaluate(() => performance.getEntriesByType('resource').map((r) => new URL(r.name).pathname).filter((p) => p.startsWith('/booking/')).sort());
  assert.deepEqual(await loaded(), ['/booking/button.css', '/booking/button.js']);
  assert.equal(mock.state.log.length, 0, 'no call before the visitor acts');
  await page.getByRole('button', { name: 'Book a 15-minute call' }).hover();
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((r) => r.name.endsWith('/booking/booking.css')));
  assert.ok((await page.getByRole('button', { name: 'Book a 15-minute call' }).boundingBox()).height >= 44);
});

await scenario('happy path to "Request sent", events, tracking, honeypot, nothing typed is stored', async (page, ctx) => {
  await page.evaluate(() => { window.seen = []; for (const e of ['open', 'close']) document.addEventListener(`everyspace:booking-${e}`, () => window.seen.push(e)); });
  await openWindow(page);
  await freeTimes(page).first().waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'bk-title');
  assert.equal(await dialog(page).getAttribute('aria-modal'), 'true');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).overflow), 'hidden', 'body scroll locked');
  const box = await dialog(page).boundingBox();
  assert.deepEqual([Math.round(box.width), Math.round(box.height)], [766, 790]);
  const taken = page.locator('.bk-time[data-taken]').first();
  assert.equal(await taken.getAttribute('aria-disabled'), 'true');
  assert.match(await taken.textContent(), /taken/);
  await taken.click({ force: true });
  assert.equal(sent('hold').length, 0, 'a taken time does nothing');
  const rows = await page.locator('.bk-times').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns);
  assert.equal(rows.split(' ').length, 5);
  await freeTimes(page).first().click();
  await page.locator('#bk-first_name').waitFor();
  assert.match(await page.locator('#bk-when').innerText(), /^\w+day, \w+ \d+, \d+:\d\d [AP]M \(Paris\)$/);
  assert.match(await page.locator('.bk-count').innerText(), /^(9:\d\d|10:00)$/);
  assert.equal(await page.locator('input[name="share"]').count(), 0, 'no estimate, no checkbox');
  await fillForm(page);
  await page.fill('#bk-note', 'Hello');
  assert.equal(await page.locator('#bk-note-count').innerText(), '5 of 500 characters');
  await page.getByRole('button', { name: 'Continue' }).click();
  assert.equal(await page.getAttribute('#bk-code', 'autocomplete'), 'one-time-code');
  assert.equal(await page.getAttribute('#bk-code', 'inputmode'), 'numeric');
  await sendCode(page, '123456');
  await page.getByText('Request sent. We confirm by email.').first().waitFor();
  const request = sent('request_code')[0];
  assert.equal(request.website, '');
  assert.equal(request.role, 'homeowner');
  assert.ok(!('share_estimate' in request));
  assert.deepEqual(sent('track').map((b) => Object.keys(b).sort().join()), ['action,event', 'action,event']);
  assert.deepEqual(sent('track').map((b) => b.event), ['button_click', 'time_picked']);
  await page.getByRole('button', { name: 'Done' }).click();
  await dialog(page).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.seen), ['open', 'close']);
  assert.deepEqual(await page.evaluate(() => [Object.keys(sessionStorage), localStorage.length, document.cookie]), [['everyspace.booking-browser'], 0, ''], 'only the random browser token is kept, for this tab');
  assert.equal((await ctx.cookies()).length, 0);
});

await scenario('slot just taken: back to the times with a message, form data kept', async (page) => {
  await toForm(page);
  await fillForm(page);
  await page.getByRole('button', { name: 'Change time' }).click();
  await freeTimes(page).first().waitFor();
  mock.state.takeNextHold = true;
  await freeTimes(page).nth(3).click();
  await page.getByText('That time was just taken.', { exact: false }).first().waitFor();
  await freeTimes(page).nth(4).click();
  assert.equal(await page.inputValue('#bk-first_name'), 'Test');
  assert.equal(await page.inputValue('#bk-email'), 'visitor@example.com');
});

await scenario('errors sit next to their field and are announced', async (page) => {
  await toForm(page);
  await page.getByRole('button', { name: 'Continue' }).click();
  assert.equal(await page.getAttribute('#bk-first_name', 'aria-invalid'), 'true');
  assert.equal(await page.getAttribute('#bk-first_name', 'aria-describedby'), 'bk-first_name-error');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'bk-first_name');
  await page.waitForFunction(() => document.querySelector('.bk-live').textContent.includes('Enter your first name.'));
  assert.equal(sent('request_code').length, 0);
});

await scenario('wrong code, then the right code; too many tries', async (page) => {
  await toCode(page);
  await sendCode(page, '000000');
  await page.getByText('4 tries left').waitFor();
  assert.match(await page.locator('#bk-code-error').innerText(), /not right/);
  await sendCode(page, '123456');
  await page.getByText('Request sent. We confirm by email.').first().waitFor();
});

await scenario('too many tries locks the code until a new one is sent', async (page) => {
  await toCode(page);
  await sendCode(page, '000000');
  await page.getByText('Too many tries.', { exact: false }).first().waitFor();
  assert.equal(await page.locator('#bk-code').isDisabled(), true);
  await page.waitForFunction(() => !document.querySelector('[data-bk="resend"]').hasAttribute('aria-disabled'));
  await page.getByRole('button', { name: 'Send a new code' }).click();
  await page.waitForFunction(() => !document.getElementById('bk-code').disabled);
}, { state: { tries: 1, resendS: 1 } });

await scenario('hold expiry: told so, pick again, nothing lost', async (page) => {
  await toForm(page);
  await fillForm(page);
  await page.getByText('Your 10-minute hold ran out.', { exact: false }).first().waitFor();
  assert.equal(await page.inputValue('#bk-first_name'), 'Test');
  mock.state.holdMs = 600000;
  await page.getByRole('button', { name: 'Pick a time again' }).click();
  await freeTimes(page).first().click();
  assert.equal(await page.inputValue('#bk-last_name'), 'Visitor');
}, { state: { holdMs: 2500 } });

await scenario('paused: contact email in place of the times', async (page) => {
  await openWindow(page);
  await page.getByText('Online booking is paused right now').waitFor();
  assert.equal(await page.getByRole('link', { name: 'calls@example.com' }).getAttribute('href'), 'mailto:calls@example.com');
  assert.equal(await freeTimes(page).count(), 0);
}, { state: { paused: true } });

await scenario('no times left: contact email', async (page) => {
  await openWindow(page);
  await page.getByText('No times left in the next two weeks').waitFor();
  await page.getByRole('link', { name: 'calls@example.com' }).waitFor();
}, { state: { noTimes: true } });

await scenario('network errors offer a retry and keep what was typed', async (page) => {
  await openWindow(page);
  await page.getByRole('button', { name: 'Try again' }).click();
  await freeTimes(page).first().click();
  await fillForm(page);
  mock.state.fail = 1;
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Try again' }).waitFor();
  assert.equal(await page.inputValue('#bk-email'), 'visitor@example.com');
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.locator('#bk-code').waitFor();
}, { state: { fail: 1 }, networkErrors: true });

await scenario('Escape closes and focus returns; with typed data it asks first', async (page) => {
  await openWindow(page);
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached' });
  assert.match(await page.evaluate(() => document.activeElement.textContent), /Book a 15-minute call/);
  await toForm(page);
  await page.fill('#bk-first_name', 'Test');
  await page.keyboard.press('Escape');
  await page.getByText('Close and lose what you typed?').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#bk-first_name'), 'Test');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Close anyway' }).click();
  await dialog(page).waitFor({ state: 'detached' });
  assert.match(await page.evaluate(() => document.activeElement.textContent), /Book a 15-minute call/);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).overflow), 'visible');
});

await scenario('keyboard only, with focus kept inside the window', async (page) => {
  await page.keyboard.press(tabKey());
  await page.keyboard.press('Enter');
  await freeTimes(page).first().waitFor();
  const inside = () => page.evaluate(() => !!document.activeElement.closest('.bk-dialog'));
  await page.keyboard.press(tabKey(true));
  assert.ok(await inside(), 'shift-tab from the heading stays inside');
  await page.keyboard.press(tabKey());
  assert.ok(await inside());
  const until = async (test) => {
    for (let i = 0; i < 80; i++) { await page.keyboard.press(tabKey()); assert.ok(await inside()); if (await page.evaluate(test)) return; }
    throw new Error(`not reached: ${test}`);
  };
  await until(() => document.activeElement.dataset.bk === 'pick');
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none', 'visible focus');
  await page.keyboard.press('Enter');
  await page.locator('#bk-first_name').waitFor();
  await until(() => document.activeElement.id === 'bk-first_name');
  await page.keyboard.type('Test');
  await page.keyboard.press(tabKey()); await page.keyboard.type('Visitor');
  await page.keyboard.press(tabKey()); await page.keyboard.type('visitor@example.com');
  await page.keyboard.press(tabKey()); await page.keyboard.type('Homeowner');
  await until(() => document.activeElement.type === 'submit');
  await page.keyboard.press('Enter');
  await page.locator('#bk-code').waitFor();
  await page.keyboard.type('123456');
  await page.keyboard.press('Enter');
  await page.getByText('Request sent. We confirm by email.').first().waitFor();
});

await scenario('time zone change regroups the days (Los Angeles, New York, Paris, Tokyo)', async (page) => {
  await openWindow(page);
  await freeTimes(page).first().waitFor();
  assert.equal(await page.inputValue('#bk-tz'), 'Europe/Paris');
  const seen = {};
  for (const [tz, city] of [['America/Los_Angeles', 'Los Angeles'], ['America/New_York', 'New York'], ['Europe/Paris', 'Paris'], ['Asia/Tokyo', 'Tokyo']]) {
    await page.selectOption('#bk-tz', tz);
    await page.waitForFunction(([c, n]) => document.querySelector('[data-zone]').textContent === c && document.querySelector('.bk-slots').getAttribute('aria-busy') === 'false' && n, [city, true]);
    seen[city] = await page.locator('.bk-day').evaluateAll((els) => els.map((el) => `${el.dataset.date} ${el.querySelector('.bk-time span, .bk-time').textContent}`));
    assert.equal(sent('slots').at(-1).tz, tz);
  }
  assert.match(seen['Los Angeles'][0], /12:00 PM|12:15 PM|12:30 PM|12:45 PM|1:00 PM|1:15 PM|2:00 PM/);
  assert.match(seen['Tokyo'][0], /AM/);
  assert.notDeepEqual(seen['Tokyo'], seen['Los Angeles']);
  assert.notDeepEqual(seen['New York'], seen['Paris']);
});

await scenario('estimate on screen: unticked box, sent only when ticked', async (page) => {
  await page.evaluate(() => sessionStorage.setItem('everyspace.pendingPlace', JSON.stringify({ address: '1 Example St' })));
  await toCode(page);
  assert.ok(!('share_estimate' in sent('request_code')[0]));
  await page.getByRole('button', { name: 'Edit my details' }).click();
  const box = page.getByRole('checkbox', { name: 'Share my estimate for the call' });
  assert.equal(await box.isChecked(), false);
  await box.check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#bk-code').waitFor();
  assert.deepEqual(sent('request_code')[1].share_estimate, { address: '1 Example St' });
});

await scenario('phone: full screen, rows of 3, no sideways scroll on any screen', async (page) => {
  const fits = async () => assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollWidth <= 390, [...document.querySelectorAll('.bk-main')].every((m) => m.scrollWidth <= m.clientWidth)]), [true, true]);
  await openWindow(page);
  await freeTimes(page).first().waitFor();
  const box = await dialog(page).boundingBox();
  assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, 390, 844]);
  assert.equal((await page.locator('.bk-times').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns)).split(' ').length, 3);
  await fits();
  await freeTimes(page).first().click();
  await fillForm(page);
  await fits();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#bk-code').waitFor();
  await fits();
  await sendCode(page, '123456');
  await page.getByText('Request sent. We confirm by email.').first().waitFor();
  await fits();
}, { viewport: { width: 390, height: 844 } });

const useMock = 'window.EVERYSPACE_BOOKING_URL = "/functions/v1/booking";';

await scenario('a third calendar week shows under "Later", after the others', async (page) => {
  let last = '';
  await page.route('**/functions/v1/booking', async (route) => { // whatever today is, make the last day a third-week one
    const response = await route.fetch(); const data = await response.json();
    if (data.days?.length) { data.days.at(-1).week = 'later'; last = data.days.at(-1).date; }
    await route.fulfill({ response, json: data });
  });
  await openWindow(page);
  await page.locator('.bk-week[data-week="later"]').waitFor();
  assert.equal(await page.locator('.bk-week h3').last().innerText(), 'Later');
  assert.equal(await page.locator('.bk-week').last().locator('.bk-day').last().getAttribute('data-date'), last);
  await page.locator('.bk-week[data-week="later"] .bk-time[data-bk="pick"]').first().click();
  await page.locator('#bk-first_name').waitFor();
});

await scenario('a hold carries a random browser token: one per browser, in sessionStorage only', async (page) => {
  await toForm(page);
  await page.getByRole('button', { name: 'Change time' }).click();
  await freeTimes(page).nth(2).click();
  await page.locator('#bk-first_name').waitFor();
  const first = sent('hold').map((b) => b.browser_token);
  assert.equal(first.length, 2);
  assert.match(first[0], /^[0-9a-f]{32}$/);
  assert.equal(first[1], first[0], 'the same browser keeps its token');
  assert.equal(mock.state.holds.size, 1, 'the new hold freed the one before');
  await page.reload();
  await toForm(page);
  assert.equal(sent('hold').at(-1).browser_token, first[0], 'also after a reload');
  assert.ok(mock.state.log.every((b) => b.action === 'hold' || !('browser_token' in b)), 'sent with a hold only');
  assert.deepEqual(await page.evaluate(() => [Object.values(sessionStorage), localStorage.length, document.cookie]), [[first[0]], 0, '']);
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await toForm(page);
  assert.notEqual(sent('hold').at(-1).browser_token, first[0], 'another browser gets another token');
});

// ------------------------------------------------------------------ fallback mode: no server address yet (the state it ships in)
const TO = 'citypretty.contact@gmail.com';
const BARE = `mailto:${TO}?subject=EverySpace%20call%20request`;
const emailButton = (page) => page.getByRole('link', { name: 'Email us' });
const dayButtons = (page) => page.locator('.bk-time[data-bk="day"]');
const watchServer = (page) => { const asked = []; page.on('request', (r) => { if (/functions\/v1|YOUR-PROJECT|supabase/i.test(r.url())) asked.push(r.url()); }); return asked; };
const nothingKept = async (page, ctx, before) => {
  assert.deepEqual(await page.evaluate(() => [Object.keys(localStorage).sort(), Object.keys(sessionStorage).sort(), document.cookie]), before);
  assert.equal((await ctx.cookies()).length, 0);
};
const stored = (page) => page.evaluate(() => [Object.keys(localStorage).sort(), Object.keys(sessionStorage).sort(), document.cookie]);

for (const [name, where, selector] of [['home page', '/', '.bk-home'], ['Host Console', '/host/', '.bk-host'], ['estimator', '/estimate/', '.bk-estimate']]) {
  await scenario(`fallback, ${name}: email button, no server call, nothing stored, no form`, async (page, ctx) => {
    if (where === '/host/') {
      await page.waitForFunction(() => !document.querySelector('#app .auth-status'));
      await page.evaluate(() => { document.getElementById('app').innerHTML = '<div class="wrap auth auth-layout"><div class="card">Sign in</div></div>'; });
    }
    if (where === '/estimate/') await page.evaluate(() => {
      const earn = document.getElementById('view-earn');
      earn.hidden = false;
      earn.innerHTML = '<p id="earn-headline" data-low-cents="100" data-high-cents="200"><strong>$1 to $2</strong> a year</p>';
    });
    const asked = watchServer(page);
    await page.waitForLoadState('load');
    const before = await stored(page);
    await page.locator(selector).click();
    await page.getByRole('heading', { name: 'Tell us when suits you' }).waitFor();
    assert.equal(await emailButton(page).getAttribute('href'), BARE, 'no day chosen, no body');
    assert.equal(await dialog(page).locator('form, input, select, textarea, .bk-zone, .bk-skeleton').count(), 0);
    assert.equal(await dayButtons(page).count(), 10);
    assert.doesNotMatch(await dialog(page).innerText(), /YOUR-|Pick any open time|manage/i);
    assert.equal(await page.locator('a[href*="manage"]').count(), 0, 'nothing links to the change-or-cancel page');
    await dayButtons(page).first().click();
    await page.waitForTimeout(700); // past a tick of the window's clock
    await page.keyboard.press('Escape');
    await dialog(page).waitFor({ state: 'detached' });
    assert.deepEqual(asked, []);
    await nothingKept(page, ctx, before);
  }, { url: `${ORIGIN}${where}`, networkErrors: where === '/host/' });
}

await scenario('fallback: the chosen day goes into the email body; pressing it again removes it', async (page) => {
  await page.locator('.bk-home').click();
  const href = () => emailButton(page).getAttribute('href');
  const day = dayButtons(page).nth(1);
  const label = await day.getAttribute('aria-label');
  assert.match(label, /^(Mon|Tues|Wednes|Thurs|Fri)day, \w+ \d+$/);
  await day.click();
  assert.equal(await day.getAttribute('aria-pressed'), 'true');
  const url = new URL(await href());
  assert.equal(url.pathname, TO);
  assert.equal(url.searchParams.get('subject'), 'EverySpace call request');
  assert.equal(url.searchParams.get('body'), `Hello,\r\n\r\nI would like a call on ${label}.\r\n`);
  await dayButtons(page).nth(4).click();
  assert.equal(await page.locator('[data-day][aria-pressed="true"]').count(), 1);
  await dayButtons(page).nth(4).click();
  assert.equal(await href(), BARE);
  await day.click();
  await page.keyboard.press('Escape');
  await page.locator('.bk-home').click();
  assert.equal(await href(), BARE, 'the choice is not remembered');
}, { url: `${ORIGIN}/` });

await scenario('fallback keyboard: pick a day, reach the button, focus stays in, Escape returns it', async (page) => {
  await page.locator('.bk-home').focus();
  await page.keyboard.press('Enter');
  await dialog(page).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'bk-title');
  const inside = () => page.evaluate(() => !!document.activeElement.closest('.bk-dialog'));
  await page.keyboard.press(tabKey(true));
  assert.ok(await inside());
  const until = async (test) => {
    for (let i = 0; i < 30; i++) { await page.keyboard.press(tabKey()); assert.ok(await inside()); if (await page.evaluate(test)) return; }
    throw new Error(`not reached: ${test}`);
  };
  await until(() => document.activeElement.dataset.bk === 'day');
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none', 'visible focus');
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-pressed')), 'true', 'focus stays on the chosen day');
  await until(() => document.activeElement.hasAttribute('data-mail'));
  assert.match(await page.evaluate(() => document.activeElement.href), /&body=/);
  await until(() => document.activeElement.dataset.bk === 'close'); // wraps round
  await page.keyboard.press(tabKey(true));
  assert.ok(await page.evaluate(() => document.activeElement.hasAttribute('data-mail')), 'and back');
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached' });
  assert.ok(await page.evaluate(() => document.activeElement.classList.contains('bk-home')));
}, { url: `${ORIGIN}/` });

for (const width of [390, 1280]) {
  await scenario(`fallback at ${width} px: no sideways scroll, 44 px targets, no motion when reduced`, async (page) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.bk-home').click();
    await dayButtons(page).first().click();
    assert.deepEqual(await page.evaluate((w) => [document.documentElement.scrollWidth <= w, [...document.querySelectorAll('.bk-main')].every((m) => m.scrollWidth <= m.clientWidth)], width), [true, true]);
    assert.deepEqual(await dialog(page).locator('button, a').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML)), []);
    assert.ok(await dialog(page).locator('*').evaluateAll((els) => els.every((e) => getComputedStyle(e).animationName === 'none' && getComputedStyle(e).transitionDuration === '0s')));
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(SHOTS, `fallback-${width}.png`) });
    }
  }, { url: `${ORIGIN}/`, viewport: { width, height: width === 390 ? 844 : 900 } });
}

await scenario('fallback: every server call is refused in the page before any request', async (page) => {
  const asked = watchServer(page);
  const out = await page.evaluate(async () => {
    const m = await import('/booking/api.js');
    m.track('button_click');
    return { open: m.isOpen(), code: await m.api('slots').catch((e) => e.code) };
  });
  assert.deepEqual(out, { open: false, code: 'NOT_OPEN' });
  assert.deepEqual(asked, []);
}, { url: `${ORIGIN}/` });

await scenario('the demo on the home page waits while the booking window is open, then carries on', async (page) => {
  const bars = () => page.evaluate(() => [document.querySelector('.xd-count').textContent, ...[...document.querySelectorAll('.xd-fill')].map((f) => f.style.transform)].join());
  const plays = (yes) => page.waitForFunction((v) => document.querySelector('.xd')?.dataset.playing === v, String(yes));
  await plays(true);
  await openWindow(page);
  await freeTimes(page).first().waitFor();
  await plays(false);
  const before = await bars();
  await page.waitForTimeout(1500);
  assert.equal(await bars(), before, 'nothing moves behind the window');
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached' });
  await plays(true);
  await page.waitForTimeout(500);
  assert.notEqual(await bars(), before, 'it moves again');
}, { url: `${ORIGIN}/`, init: useMock });

// ------------------------------------------------------------------ the "change or cancel" page
const TOKEN = 'made-up-key-1';
const manageUrl = (extra = '') => `${ORIGIN}/booking/manage.html#manage=${TOKEN}${extra}`;
const oneCall = (over = {}) => ({ calls: new Map([[TOKEN, { status: 'accepted', start_utc: '2027-01-05T20:15:00.000Z', tz: 'Europe/Paris', first_name: 'Test', ...over }]]) });
async function manageScenario(name, fn, { state = oneCall(), extra = '', ...options } = {}) {
  await scenario(`change or cancel: ${name}`, async (page) => {
    const asked = [];
    page.on('request', (r) => asked.push({ url: r.url(), referer: r.headers().referer }));
    await page.goto(manageUrl(extra));
    await page.waitForFunction(() => !['', 'loading', undefined].includes(document.getElementById('manage').dataset.view));
    await fn(page);
    assert.equal(page.url(), `${ORIGIN}/booking/manage.html`, 'the key is out of the address');
    assert.ok(asked.every((r) => r.url.startsWith(ORIGIN) && !r.referer), 'only our own site is asked, with no referrer');
    assert.ok(asked.slice(1).every((r) => !r.url.includes(TOKEN)), 'the key is in no other address');
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length + document.cookie.length), 0, 'the key is not stored');
    assert.equal(await page.evaluate(() => '__esManage' in window), false);
  }, { url: null, init: useMock, state, ...options });
}

await manageScenario('shows the call, asks before cancelling, cancels', async (page) => {
  assert.equal(await page.locator('meta[name="robots"]').getAttribute('content'), 'noindex, nofollow');
  await page.getByRole('heading', { name: 'Your call is confirmed.' }).waitFor();
  assert.match(await page.locator('.bk-when').innerText(), /Tuesday, January 5, 9:15 PM \(Paris\)/);
  await page.getByRole('button', { name: 'Cancel this call' }).click();
  assert.equal(sent('manage_cancel').length, 0, 'one press does not cancel');
  await page.getByRole('button', { name: 'Keep my call' }).click();
  await page.getByRole('button', { name: 'Cancel this call' }).click();
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await page.getByRole('heading', { name: 'This call is cancelled.' }).waitFor();
  assert.deepEqual(sent('manage_cancel'), [{ action: 'manage_cancel', manage_token: TOKEN }]);
  assert.equal(await page.locator('[data-bk]').count(), 0);
});

await manageScenario('&rebook=1 opens the times; a taken one is handled; the new time replaces the old', async (page) => {
  await page.getByRole('heading', { name: 'Pick another time' }).waitFor();
  mock.state.takeNextHold = true;
  await freeTimes(page).first().click();
  await page.getByRole('button', { name: 'Yes, ask for this time' }).click();
  await page.locator('.bk-notice', { hasText: 'That time was just taken.' }).waitFor();
  const target = freeTimes(page).nth(2);
  const start = await target.getAttribute('data-start');
  await target.click();
  await page.getByRole('button', { name: 'Yes, ask for this time' }).click();
  await page.getByRole('heading', { name: 'We have your request.' }).waitFor();
  assert.equal(sent('manage_rebook').at(-1).start_utc, start);
  await page.getByRole('button', { name: 'Cancel this call' }).click();
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await page.getByRole('heading', { name: 'This call is cancelled.' }).waitFor();
  assert.equal(sent('manage_cancel')[0].manage_token, `${TOKEN}-next`, 'the new link is used from then on');
}, { state: oneCall({ status: 'declined', reason: 'reschedule_offered' }), extra: '&rebook=1' });

await manageScenario('an unknown link says what to do', async (page) => {
  await page.getByRole('heading', { name: 'Open the link in your email again' }).waitFor();
}, { state: { calls: new Map() } });

await manageScenario('a network error offers a retry; the visitor\'s name is plain text', async (page) => {
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByText('Hi <img src=x>,', { exact: false }).waitFor();
  assert.equal(await page.locator('#manage img').count(), 0);
}, { state: { ...oneCall({ first_name: '<img src=x>' }), fail: 1 }, networkErrors: true });

await manageScenario('in fallback mode there is nothing to manage yet, and no call is made', async (page) => {
  await page.getByRole('heading', { name: 'Nothing to manage yet' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'citypretty.contact@gmail.com' }).getAttribute('href'), 'mailto:citypretty.contact@gmail.com');
  assert.equal(mock.state.log.length, 0);
}, { init: undefined });

await manageScenario('phone: no sideways scroll, 44 px targets', async (page) => {
  for (const next of ['Pick another time', null]) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390));
    assert.deepEqual(await page.locator('.bk-page button, .bk-page a, .bk-page select').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML)), []);
    if (next) { await page.getByRole('button', { name: next }).click(); await freeTimes(page).first().waitFor(); }
  }
}, { viewport: { width: 390, height: 844 } });

await scenario('home page: button above the title, works under the /everyspace/ sub-path', async (page) => {
  const button = page.getByRole('button', { name: 'Book a 15-minute call' });
  assert.ok((await button.boundingBox()).y < (await page.locator('h1').boundingBox()).y);
  await openWindow(page);
  await freeTimes(page).first().waitFor();
}, { url: `${ORIGIN}/everyspace/`, init: useMock });

await scenario('estimator: the button waits for the estimate', async (page) => {
  const button = page.locator('.bk-estimate');
  assert.equal(await button.isVisible(), false);
  await page.evaluate(() => {
    const earn = document.getElementById('view-earn');
    earn.hidden = false;
    earn.innerHTML = '<p id="earn-headline" data-low-cents="100" data-high-cents="200"><strong>$1 to $2</strong> a year</p>';
  });
  await button.click();
  await freeTimes(page).first().click();
  await page.getByRole('checkbox', { name: 'Share my estimate for the call' }).waitFor();
}, { url: `${ORIGIN}/estimate/`, init: useMock });

await scenario('Host Console: the button shows on the sign-in view only', async (page) => {
  const button = page.locator('.bk-host');
  await page.waitForFunction(() => !document.querySelector('#app .auth-status'));
  assert.equal(await button.isVisible(), false);
  await page.evaluate(() => { document.getElementById('app').innerHTML = '<div class="wrap auth auth-layout"><div class="card">Sign in</div></div>'; });
  await button.click();
  await freeTimes(page).first().waitFor();
}, { url: `${ORIGIN}/host/`, init: useMock, networkErrors: true });

if (SHOTS) {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [size, viewport] of [['1280', { width: 1280, height: 900 }], ['390', { width: 390, height: 844 }]]) {
    for (const colorScheme of ['light', 'dark']) {
      await scenario(`screenshots ${size} ${colorScheme}`, async (page) => {
        const shot = async (name) => { await page.mouse.move(0, 0); await page.screenshot({ path: path.join(SHOTS, `${name}-${size}-${colorScheme}.png`), animations: 'disabled' }); };
        await openWindow(page);
        await freeTimes(page).first().waitFor();
        await shot('times');
        await freeTimes(page).first().click();
        await fillForm(page);
        await shot('form');
        await page.getByRole('button', { name: 'Continue' }).click();
        await page.locator('#bk-code').waitFor();
        await shot('code');
        await sendCode(page, '123456');
        await page.locator('#bk-sent').waitFor();
        await shot('sent');
      }, { viewport, colorScheme });
    }
  }
}

await browser.close();
mock.server.close();
console.log(`\n${passed} scenario(s) passed, ${failures.length} failure(s)`);
if (failures.length) { console.error(failures.join('\n\n')); process.exit(1); }
