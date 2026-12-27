// The owner screens against the LIVE schema (the parts switched on for real hosts: see LIVE in platform/scripts/local-backend.mjs).
// Money keeps payouts and expenses. Every other new screen must say "isn't switched on yet" and change nothing, while the rest of
// the Host Console keeps working. Fictional data only. The full browser run includes it through tests/host-money.e2e.mjs.
// Run: node tests/local-backend/live-schema-screens.mjs   (needs Playwright, like the other browser tests)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../support/browser.mjs';
import { startLocalBackend } from '../../platform/scripts/local-backend.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.LIVE_SCREENS_PORT || 9983);
const SHOTS = process.env.JOURNEY_SHOTS || '';
const be = await startLocalBackend({ port: PORT, schema: 'live', confirmEmail: 'auto', quiet: true });
const B = be.url;
const sql = async (s, p = []) => (await be.serviceQuery(s, p)).rows;
const results = [];
const record = (name, ok, note = '') => { results.push({ name, ok, note }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${note ? ` — ${note}` : ''}`); };
const expect = (c, m) => { if (!c) throw new Error(m); };
let page;
async function step(name, fn) { try { record(name, true, (await fn()) || ''); } catch (e) { record(name, false, String(e.message ?? e).split('\n')[0]); if (SHOTS) await page?.screenshot({ path: path.join(SHOTS, `LIVE-FAIL-${name.slice(0, 40).replace(/[^a-z0-9]+/gi, '-')}.png`), fullPage: true }).catch(() => {}); } }

// a fictional owner with one place and one room, made through the local stand-in's own sign-up and REST
const email = 'live.schema@example.test', password = `ls-${Math.random().toString(36).slice(2, 12)}`;
const su = await (await fetch(`${B}/auth/v1/signup`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: 'local-anon-key' }, body: JSON.stringify({ email, password, data: { full_name: 'Fictional Owner' } }) })).json();
const auth = { 'content-type': 'application/json', apikey: 'local-anon-key', authorization: `Bearer ${su.access_token}`, prefer: 'return=representation' };
const place = (await (await fetch(`${B}/rest/v1/properties`, { method: 'POST', headers: auth, body: JSON.stringify({ host_id: su.user.id, title: 'Fictional cottage', address: '1 Example Way', city: 'Los Angeles', state: 'CA', timezone: 'America/Los_Angeles' }) })).json())[0];
const room = (await (await fetch(`${B}/rest/v1/spaces`, { method: 'POST', headers: auth, body: JSON.stringify({ property_id: place.id, title: 'Back room', category: 'private_room', quantity: 1 }) })).json())[0];

const browser = await launchBrowser();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const errors = [], external = [];
page = await ctx.newPage(); page.setDefaultTimeout(15000);
page.on('pageerror', (e) => errors.push(String(e)));
page.on('dialog', (d) => d.accept());
await ctx.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith(`${B}/`) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
  if (/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js/.test(url)) return route.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(path.join(ROOT, 'platform/node_modules/@supabase/supabase-js/dist/umd/supabase.js')) });
  external.push(url);
  return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
});
const tab = async (name) => { await page.locator('.tabs button', { hasText: name }).first().click(); await page.waitForTimeout(500); };
const off = async (sel) => (await page.locator(sel).textContent()).replace(/\s+/g, ' ');
const counts = async () => (await sql(`select (select count(*)::int from public.reservations) r, (select count(*)::int from public.booking_holds) h`))[0];

try {
  await step('L1 sign in on the live schema; the Host Console loads', async () => {
    const cfg = await (await fetch(`${B}/__local/config`)).json();
    expect(cfg.schema === 'live' && cfg.migrations.at(-1) === '20261124040000_operations.sql', JSON.stringify(cfg.migrations));
    await page.goto(`${B}/host/?backend=local`);
    await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.locator('.tabs').waitFor();
    expect(await page.getByText('Something went wrong').count() === 0, 'an error screen');
  });
  await step('L2 Inbox: booking requests still work; guest messages say "isn\'t switched on yet"; "Add a guest message" changes nothing', async () => {
    await tab('Inbox');
    expect(await page.getByText('No open requests.').count() === 1, 'requests section missing');
    const t = await off('[data-off]');
    expect(/Keeping guest messages isn't switched on for Everyspace yet\. Nothing was changed\./.test(t), t);
    await page.locator('[data-act="addmsg"]').click(); await page.waitForTimeout(300);
    expect(await page.locator('dialog[open]').count() === 0, 'the add dialog opened on a schema without the table');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'live-inbox.png'), fullPage: true });
  });
  const dlg = page.locator('dialog[open]');
  const part = (v) => page.locator(`[data-act="money"][data-v="${v}"]`).click();
  const net = async () => (await page.locator('[data-month="2026-11"] [data-net]').textContent()).trim();
  const paste = async (kind, csv) => {
    await page.locator(`[data-act="pastecsv"][data-kind="${kind}"]`).click();
    await dlg.locator('textarea[name="csv"]').fill(csv);
    await dlg.getByRole('button', { name: 'Add 1 row' }).click(); await dlg.waitFor({ state: 'detached' });
  };
  await step('L3 Money: a payout and an expense, typed and pasted, are saved to the account; the month\'s net is right after a reload', async () => {
    await tab('Money');
    await page.locator('[data-money-empty]').waitFor();
    expect(await page.getByText('How Everyspace gets paid').count() === 1, 'the fee ledger is gone');
    await page.locator('[data-act="addpayout"]').click();
    for (const [n, v] of [['day', '2026-11-20'], ['gross', '500'], ['fee', '15'], ['cleaning', '60'], ['tax', '40']]) await dlg.locator(`input[name="${n}"]`).fill(v);
    await dlg.getByRole('button', { name: 'Add payout' }).click(); await dlg.waitFor({ state: 'detached' });
    await paste('payouts', 'date,space,site,gross,fee\n2026-11-25,Back room,Vrbo,300,9');
    await part('expenses');
    await page.locator('[data-expenses-empty]').waitFor();
    await page.locator('[data-act="addexpense"]').click();
    await dlg.locator('input[name="amount"]').fill('85'); await dlg.locator('input[name="day"]').fill('2026-11-14');
    await dlg.getByRole('button', { name: 'Add expense' }).click(); await dlg.waitFor({ state: 'detached' });
    await paste('expenses', 'date,amount,category,place,note\n2026-11-15,23.00,supplies,Fictional cottage,soap');
    await page.reload(); await page.locator('.tabs').waitFor(); await tab('Money'); await part('earnings');
    await page.locator('[data-month="2026-11"]').waitFor();
    // gross 800, site fees 24, cleaning and tax 100, expenses 108
    expect(await net() === '$568', `net ${await net()}`);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'live-money-earnings.png'), fullPage: true });
  });
  await step('L3b Money: a removed payout and expense leave the totals; another host sees none of it and cannot add to this place', async () => {
    await page.locator('[data-payout-list] summary').click();
    await page.locator('[data-payout]', { hasText: 'Vrbo' }).locator('[data-act="delpayout"]').click();
    await page.waitForFunction(() => document.querySelector('[data-month="2026-11"] [data-net]')?.textContent.trim() === '$277');
    await part('expenses');
    await page.locator('[data-expense]', { hasText: 'soap' }).locator('[data-act="delexpense"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-expense]').length === 1);
    const o = await (await fetch(`${B}/auth/v1/signup`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: 'local-anon-key' }, body: JSON.stringify({ email: 'other.host@example.test', password }) })).json();
    const other = { ...auth, authorization: `Bearer ${o.access_token}` };
    for (const t of ['expenses', 'revenue_entries']) {
      const seen = await (await fetch(`${B}/rest/v1/${t}?select=id`, { headers: other })).json();
      expect(Array.isArray(seen) && !seen.length, `${t}: another host sees ${JSON.stringify(seen)}`);
    }
    const add = await fetch(`${B}/rest/v1/expenses`, { method: 'POST', headers: other, body: JSON.stringify({ property_id: place.id, category: 'other', amount_cents: 1, incurred_on: '2026-11-01' }) });
    expect(add.status >= 400, `another host added an expense: ${add.status}`);
    const left = (await sql('select (select count(*)::int from public.expenses) e, (select count(*)::int from public.revenue_entries) p'))[0];
    expect(left.e === 1 && left.p === 1, JSON.stringify(left));
  });
  await step('L3c Money, Prices: still says "isn\'t switched on yet" and offers no form', async () => {
    await part('prices');
    const pr = await off('[data-money="prices"]');
    expect(/Keeping prices isn't switched on/.test(pr) && /does not change other sites/.test(pr), pr);
    expect(await page.locator('form[data-form="price"]').count() === 0, 'a price form is offered');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'live-money-prices.png'), fullPage: true });
  });
  await step('L4 Calendar: "Keep dates for myself" says it isn\'t switched on yet, cannot be saved, and nothing is written', async () => {
    const before = await counts();
    await tab('Calendar');
    await page.locator('#keep [data-act="keepdates"]').click();
    await page.waitForFunction(() => /switched on|Free|Not free/.test(document.querySelector('#keepCheck')?.textContent ?? ''));
    const t = await off('#keepCheck');
    expect(/Keeping dates for yourself isn't switched on for Everyspace yet\. Nothing was changed\./.test(t), t);
    expect(await page.locator('dialog[open] button[type="submit"]').isDisabled(), 'save is enabled');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'live-calendar-keep.png'), fullPage: true });
    await page.keyboard.press('Escape');
    expect(JSON.stringify(await counts()) === JSON.stringify(before), 'something was written');
  });
  await step('L5 Manager tab (shown on the local backend only): says the AI manager isn\'t switched on yet', async () => {
    await tab('Manager');
    await page.waitForFunction(() => /switched on|Off/.test(document.querySelector('#ai')?.textContent ?? ''));
    const t = await off('#ai');
    expect(/isn't switched on for Everyspace yet/.test(t), t);
  });
  await step('L6 Today: no guest-message note, no error; the rest of the console is unchanged', async () => {
    await tab('Today');
    expect(await page.locator('[data-msgs-waiting]').count() === 0, 'a message note');
    expect(!errors.length, errors.join(' | '));
  });
} finally {
  await browser.close(); await be.close();
  record('no request left the machine (other than answered-locally mocks)', !external.some((u) => /supabase\.co/.test(u)), external.join(' '));
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length} of ${results.length} live-schema checks passed`);
  process.exitCode = bad.length ? 1 : 0;
}
