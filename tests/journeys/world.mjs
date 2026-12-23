// The made-up world shared by the three journey tests (tests/journey-*.e2e.mjs) and scripts/stranger-sweep.mjs.
// The site and a stand-in backend come from platform/scripts/local-backend.mjs (in-memory database). Outside services are
// answered from the recorded/synthetic fixtures or refused: nothing leaves this computer. Test people only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WORLD } from '../local-backend/world.mjs';
import { mockPhoto, PHOTO_REQUEST } from '../support/add-property-map.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FX = path.join(ROOT, 'core/tests/fixtures/parcel');
const fx = (n) => JSON.parse(fs.readFileSync(path.join(FX, n), 'utf8'));

export const VENICE = '99999 Venice Blvd, Los Angeles, CA 90034';
export const SPRING = '200 S Spring St, Los Angeles, CA 90012';
export const HOUSE = WORLD.house.address;

/** The estimator's outside services (same answers as tests/estimate.e2e.mjs). */
function estimatorAnswer(url) {
  const u = new URL(url); const d = decodeURIComponent(url);
  if (u.hostname === 'nominatim.openstreetmap.org') {
    const q = u.searchParams.get('q') ?? '';
    if (/spring/i.test(q)) { const [r] = fx('nominatim-la.json'); return [{ ...r, lat: '34.051622610747', lon: '-118.245593523439', display_name: '200, South Spring Street, Los Angeles, California, 90012, United States', address: { ...r.address, house_number: '200', road: 'South Spring Street', postcode: '90012' } }]; }
    return /venice/i.test(q) ? fx('nominatim-la.json') : [];
  }
  if (u.hostname.endsWith('lacounty.gov')) {
    if (d.includes('CAMS_Locator')) return d.includes('/suggest') ? { suggestions: [] } : { candidates: [] };
    if (d.includes('-118.2455')) return url.includes('distance=') ? fx('arcgis-la-buffer-spring-st-recorded.json') : fx('arcgis-empty.json');
    return fx('arcgis-la-parcel.json');
  }
  if (u.hostname.includes('overpass')) return d.includes('34.0516') ? fx('overpass-no-features.json') : fx('overpass-la.json');
  if (u.hostname === 'photon.komoot.io') return { features: [] };
  return null;
}

/** platform/ needs its test packages once: `cd platform && npm ci`. Returns null when they are not there. */
export async function loadBackend() {
  if (!fs.existsSync(path.join(ROOT, 'platform/node_modules/@electric-sql/pglite'))) return null;
  return (await import('../../platform/scripts/local-backend.mjs')).startLocalBackend;
}

export async function startWorld({ port = 0 } = {}) {
  const start = await loadBackend();
  if (!start) throw new Error('platform test packages are missing: cd platform && npm ci');
  const be = await start({ port, confirmEmail: 'required', quiet: true });
  const B = be.url;
  const world = { url: B, be, delayMs: 0 };
  const password = `jp-${crypto.randomBytes(6).toString('hex')}`; // new every run, exists only in this process's database
  world.owner = (tag) => ({ name: 'Fictional Owner', email: `${tag}@example.test`, password, tag: tag.replace(/[^a-z0-9]/gi, '-') });
  world.close = () => be.close();

  world.install = async (ctx) => {
    const net = { unmocked: [] };
    const json = (body, status = 200) => ({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    await ctx.route('**/*', async (route) => {
      const url = route.request().url();
      if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      if (url.startsWith(`${B}/`)) {
        // GitHub Pages answers a missing page with 404.html; the local stand-in only says "not found"
        const p = decodeURIComponent(new URL(url).pathname);
        if (route.request().resourceType() === 'document' && !/^\/(auth|rest|functions|__local)\//.test(p)) {
          const f = path.join(ROOT, p.endsWith('/') ? `${p}index.html` : p);
          if (!fs.existsSync(f)) return route.fulfill({ status: 404, contentType: 'text/html; charset=utf-8', body: fs.readFileSync(path.join(ROOT, '404.html')) });
        }
        return route.continue();
      }
      if (world.delayMs) await new Promise((ok) => setTimeout(ok, world.delayMs));
      if (/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js/.test(url)) return route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: fs.readFileSync(path.join(ROOT, 'platform/node_modules/@supabase/supabase-js/dist/umd/supabase.js')) });
      if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
      if (PHOTO_REQUEST.test(url)) return mockPhoto(route);
      let where = ''; try { where = new URL(route.request().frame().url()).pathname; } catch { /* no frame */ }
      if (where.startsWith('/host')) { // the Host Console's made-up house
        const d = decodeURIComponent(url); const files = WORLD.house.files;
        if (d.includes('CAMS_Locator')) return route.fulfill(json(files[0]));
        if (d.includes('LACounty_Parcel')) return route.fulfill(json(files[1]));
        if (d.includes('LARIAC')) return route.fulfill(json(files[2]));
      }
      const a = estimatorAnswer(url);
      if (a) return route.fulfill(json(a));
      net.unmocked.push(url);
      return route.fulfill(json({}, 404));
    });
    return net;
  };

  const settle = (page, ms = 800) => page.waitForTimeout(ms);
  const tab = async (page, name) => { await page.locator(`[data-tab="${name}"]:visible`).first().click(); await settle(page, 400); };
  const nothing = async () => {};

  world.signUp = async (page, owner, { onState = nothing } = {}) => {
    await page.goto(`${B}/host/?backend=local`);
    await page.getByRole('link', { name: 'Create an account' }).click();
    await page.getByLabel('Your name').fill(owner.name);
    await page.getByLabel('Email').fill(owner.email);
    await page.getByLabel('Password').fill(owner.password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByText('Check your email to confirm your account').waitFor();
    await onState('check-email');
    const mail = be.outbox.filter((m) => m.to === owner.email && m.kind === 'confirm_signup').at(-1);
    await page.goto(mail.link);
    await page.getByRole('heading', { name: /Hi Fictional/ }).waitFor();
  };

  world.addPlace = async (page, { onState = nothing } = {}) => {
    if (!(await page.locator('[data-add-slot] [data-ap]').count())) await page.getByRole('button', { name: /^Add (listing|a place|your first place)$/ }).first().click();
    const dialog = (await page.locator('dialog[open] [data-add-panel]').count()) > 0;
    const root = page.locator(dialog ? 'dialog[open] [data-add-panel]' : '[data-add-slot]');
    await root.getByLabel('Where is it?').fill(HOUSE);
    await onState('address-typed');
    await root.getByRole('button', { name: 'Scan my property' }).click();
    await page.waitForFunction(() => { const h = document.querySelector('[data-ap="heading"]'); return h && !/Scanning|Looking|Finding/.test(h.textContent); }, null, { timeout: 30000 });
    await settle(page);
    await root.getByRole('radio', { name: 'Yes, it is my primary residence' }).check();
    await settle(page, 500);
    await root.getByRole('checkbox', { name: 'Private room', exact: true }).check();
    await root.getByRole('checkbox', { name: 'Backyard', exact: true }).check();
    await onState('scan-result');
    await root.getByRole('button', { name: 'Add property' }).click();
    await page.locator('[data-act="addspace"]').first().waitFor({ state: 'attached', timeout: 20000 }).catch(() => {});
    await settle(page, 1200);
    if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
  };

  world.addSpace = async (page, title) => {
    await tab(page, 'places');
    await page.locator('[data-act="addspace"]').first().click();
    const d = page.locator('dialog[open] form[data-form="space"]');
    await d.locator('label.kind', { hasText: 'Garage' }).click();
    await d.locator('input[name="title"]').fill(title);
    await d.locator('button[type="submit"]').click();
    await page.locator('[id^="space-"]', { hasText: title }).first().waitFor({ state: 'attached' });
    await settle(page);
    if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
  };

  /** Give one calendar link to a site of the private room; answers with what the screen then says about that space. */
  world.connect = async (page, channel, url) => {
    await tab(page, 'places');
    const space = page.locator('[id^="space-"]', { hasText: 'Private room' }).first();
    const input = space.getByLabel(`${channel} calendar link`).first();
    if (!(await input.isVisible())) await page.locator('details', { has: input }).locator('summary').first().click();
    await input.fill(url);
    await input.press('Enter');
    await settle(page, 2000);
    return (await space.innerText()).replace(/\s+/g, ' ').slice(0, 500);
  };

  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  world.day = day;
  world.feed = async (url, stays) => {
    const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//fictional//EN\r\n${stays.map(([uid, a, b]) => `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;VALUE=DATE:${a.replaceAll('-', '')}\r\nDTEND;VALUE=DATE:${b.replaceAll('-', '')}\r\nSUMMARY:Reserved\r\nEND:VEVENT\r\n`).join('')}END:VCALENDAR\r\n`;
    be.icalFeeds.set(url, ics);
  };

  world.syncNow = async (page) => { await tab(page, 'today'); await page.getByRole('button', { name: 'Sync calendars now' }).first().click(); await settle(page, 2000); };

  /** Two made-up sites on one room, one stay on each, then an overlapping one: the console must flag it. */
  world.linkCalendarsWithClash = async (page, { onState = nothing, owner = 'sweep', afterConnect = nothing } = {}) => {
    const key = `${owner}-${crypto.randomBytes(3).toString('hex')}`;
    const airbnb = `https://ical.example.com/fictional/${key}-airbnb.ics`; const vrbo = `https://ical.example.com/fictional/${key}-vrbo.ics`;
    await world.feed(airbnb, [['A1@fictional', day(20), day(23)]]);
    await world.feed(vrbo, [['V1@fictional', day(30), day(32)]]);
    for (const [channel, instant] of [['Airbnb', true], ['Vrbo', false]]) {
      await tab(page, 'places');
      await page.locator('[id^="space-"]', { hasText: 'Private room' }).first().locator('[data-act="addsite"]').click();
      await page.locator('dialog[open] select[name="channel"]').selectOption({ label: channel });
      if (instant) await page.locator('dialog[open] input[name="mode"][value="instant"]').check();
      await onState(`add-site-${channel.toLowerCase()}`);
      await page.locator('dialog[open] button[type="submit"]').click();
      await settle(page);
      if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
    }
    await world.connect(page, 'Airbnb', airbnb);
    await world.connect(page, 'Vrbo', vrbo);
    await onState('calendars-connected');
    await afterConnect({ airbnb, vrbo });
    await world.feed(vrbo, [['V1@fictional', day(30), day(32)], ['V2@fictional', day(21), day(22)]]);
    await world.syncNow(page);
    await onState('clash-on-today');
    return { airbnb, vrbo };
  };
  return world;
}
