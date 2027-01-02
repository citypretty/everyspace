// Host Console: the first visit in 3 steps (host/first-visit.js), with a fully mocked backend. Never touches a real Supabase
// project: every request to *.supabase.co is answered by the in-test Backend below, and anything unknown is aborted and fails the run.
// Covers: which step is next, what each button opens, the card leaving once all three are done, "Hide" being remembered,
// signed out, and a 390 px screen. Screenshots are written when FV_SHOTS names a folder.
// Run: node tests/first-visit.e2e.mjs
import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserName, launchBrowser } from './support/browser.mjs';

const PORT = Number(process.env.FV_PORT) || 4240;
// ======================================================================= shared mock harness (copied into each test file)
// Nothing here may reach a real Supabase project: every request to *.supabase.co is answered by `Backend`, and anything it does not know is aborted and recorded.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const U = 'u-1'; const EMAIL = 'host@example.test'; const PASSWORD = 'correct-horse-9';
const CORS_H = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

// Stand-in for the supabase-js CDN bundle. Queries and auth calls still travel through fetch(), so the page's real network paths are exercised.
const STUB = `
window.supabase = { createClient(url, key) {
  const KEY = 'mock-sb-session', listeners = [];
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
  const write = (s) => { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); };
  const emit = (ev, s) => listeners.forEach((f) => f(ev, s));
  const H = (extra = {}) => ({ apikey: key, 'content-type': 'application/json', ...extra });
  const authFail = (j, status) => ({ name: status === 0 ? 'AuthRetryableFetchError' : 'AuthApiError', message: j.msg || j.message || j.error_description || 'error', status, code: j.error_code });
  const post = async (p, body, method = 'POST') => { const tok = read()?.access_token;
    try { const r = await fetch(url + p, { method, headers: H(tok ? { authorization: 'Bearer ' + tok } : {}), body: JSON.stringify(body ?? {}) }); const j = await r.json().catch(() => ({})); return { ok: r.ok, j, status: r.status }; }
    catch { return { ok: false, j: { message: 'Failed to fetch' }, status: 0 }; } };
  const q = (table) => { const p = new URLSearchParams(); let method = 'GET', body, single = false, maybe = false, upsert = false, wantRows = false;
    const b = { select(c) { if (method === 'GET') p.set('select', c); else wantRows = true; return b; },
      insert(v) { method = 'POST'; body = v; return b; }, upsert(v, o) { method = 'POST'; body = v; upsert = true; p.set('on_conflict', o?.onConflict ?? ''); return b; },
      update(v) { method = 'PATCH'; body = v; return b; }, delete() { method = 'DELETE'; return b; },
      eq(c, v) { p.set(c, 'eq.' + v); return b; }, gte(c, v) { p.set(c, 'gte.' + v); return b; }, is(c, v) { p.set(c, 'is.' + v); return b; },
      order() { return b; }, limit(n) { p.set('limit', n); return b; }, single() { single = true; return b; }, maybeSingle() { maybe = true; return b; },
      then(res, rej) { return (async () => { const tok = read()?.access_token;
        let r; try { r = await fetch(url + '/rest/v1/' + table + '?' + p, { method, headers: H({ authorization: 'Bearer ' + (tok ?? key), ...(upsert ? { prefer: 'resolution=merge-duplicates' } : {}) }), body: body === undefined ? undefined : JSON.stringify(body) }); }
        catch { return { data: null, error: { message: 'Failed to fetch' } }; }
        const j = await r.json().catch(() => null);
        if (!r.ok) return { data: null, error: { message: j?.message ?? 'request failed', code: j?.code, status: r.status } };
        if (method !== 'GET' && !wantRows) return { data: null, error: null };
        const rows = Array.isArray(j) ? j : [j];
        return { data: single ? rows[0] : maybe ? (rows[0] ?? null) : j, error: null }; })().then(res, rej); } };
    return b; };
  window.__mockAuth = { emit, expire() { write(null); emit('SIGNED_OUT', null); } };
  return { from: q,
    rpc: async (name, args) => { const tok = read()?.access_token; try { const r = await fetch(url + '/rest/v1/rpc/' + name, { method: 'POST', headers: H({ authorization: 'Bearer ' + (tok ?? key) }), body: JSON.stringify(args) }); const j = await r.json().catch(() => null);
      return r.ok ? { data: j, error: null } : { data: null, error: { message: j?.message ?? 'request failed', code: j?.code, status: r.status } }; } catch { return { data: null, error: { message: 'Failed to fetch' } }; } },
    auth: {
      storageKey: KEY,
      getSession: async () => ({ data: { session: read() } }),
      async signInWithPassword({ email, password }) { const { ok, j, status } = await post('/auth/v1/token?grant_type=password', { email, password }); if (!ok) return { data: { session: null, user: null }, error: authFail(j, status) };
        write(j); emit('SIGNED_IN', j); return { data: { session: j, user: j.user }, error: null }; },
      async signUp({ email, password, options }) { const { ok, j, status } = await post('/auth/v1/signup?redirect_to=' + encodeURIComponent(options?.emailRedirectTo ?? ''), { email, password, data: options?.data }); if (!ok) return { data: { session: null, user: null }, error: authFail(j, status) };
        if (j.access_token) { write(j); emit('SIGNED_IN', j); return { data: { session: j, user: j.user }, error: null }; } return { data: { session: null, user: j.user ?? j }, error: null }; },
      async resetPasswordForEmail(email, o) { const { ok, j, status } = await post('/auth/v1/recover?redirect_to=' + encodeURIComponent(o?.redirectTo ?? ''), { email }); return ok ? { data: {}, error: null } : { data: null, error: authFail(j, status) }; },
      async updateUser(attrs) { const { ok, j, status } = await post('/auth/v1/user', attrs, 'PUT'); if (!ok) return { data: { user: null }, error: authFail(j, status) }; emit('USER_UPDATED', read()); return { data: { user: j }, error: null }; },
      async signOut(o) { if (o?.scope !== 'local') { const r = await post('/auth/v1/logout', {}); if (r.status === 0) return { error: authFail(r.j, 0) }; } write(null); emit('SIGNED_OUT', null); return { error: null }; },
      onAuthStateChange(f) { listeners.push(f);
        const h = new URLSearchParams(location.hash.slice(1));
        if (h.get('access_token') && h.get('type') === 'recovery') { const s = { access_token: h.get('access_token'), refresh_token: 'r', user: { id: '${U}', email: '${EMAIL}' } }; write(s); history.replaceState(null, '', location.pathname + location.search);
          Promise.resolve().then(() => f('INITIAL_SESSION', s)); setTimeout(() => f('PASSWORD_RECOVERY', s), 0); }
        else Promise.resolve().then(() => f('INITIAL_SESSION', read()));
        return { data: { subscription: { unsubscribe() {} } } }; } } };
} };`;

class Backend {
  static all = [];
  constructor(data = {}) {
    Backend.all.push(this);
    this.db = structuredClone(data); this.log = []; this.unmocked = []; this.fail = {}; this.fn = {}; this.delay = 0; this.seq = 0;
    this.users = { [EMAIL]: PASSWORD }; this.unconfirmed = new Set(); this.restDown = null; this.jwtExpired = false;
  }
  session(email = EMAIL) { return { access_token: 'mock-token', refresh_token: 'r', expires_in: 3600, user: { id: U, email } }; }
  async handle(route) {
    const req = route.request(); const u = new URL(req.url()); const method = req.method(); const p = u.pathname;
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS_H });
    this.log.push({ method, path: p, query: u.search, body: req.postData() });
    const json = (status, body) => route.fulfill({ status, headers: { ...CORS_H, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (this.delay) await new Promise((r) => setTimeout(r, this.delay));
    // ---- auth
    if (p.startsWith('/auth/v1/')) {
      const body = req.postDataJSON?.() ?? {};
      if (p === '/auth/v1/token') {
        if (this.users[body.email] !== body.password) return json(400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        if (this.unconfirmed.has(body.email)) return json(400, { error_code: 'email_not_confirmed', msg: 'Email not confirmed' });
        return json(200, this.session(body.email));
      }
      if (p === '/auth/v1/signup') return json(200, { id: 'new-user', email: body.email }); // email confirmation is on: a user and no session; the same for an address that already exists
      if (p === '/auth/v1/recover') return json(200, {});
      if (p === '/auth/v1/user' && method === 'PUT') { this.users[EMAIL] = body.password; return json(200, { id: U, email: EMAIL }); }
      if (p === '/auth/v1/logout') return json(204, {});
    }
    // ---- edge functions
    const fm = p.match(/^\/functions\/v1\/([\w-]+)$/);
    if (fm && this.fn[fm[1]]) { const r = await this.fn[fm[1]](req.postDataJSON?.() ?? {}, this); return json(r.status ?? 200, r.body ?? {}); }
    // ---- tables
    const rm = p.match(/^\/rest\/v1\/(?:rpc\/)?(\w+)$/);
    if (rm) {
      if (this.jwtExpired) return json(401, { code: 'PGRST301', message: 'JWT expired' });
      if (this.restDown) return json(this.restDown, { message: 'upstream unavailable', code: 'XX000' });
      const t = rm[1]; const f0 = this.fail[`${method} ${t}`]; const f = typeof f0 === 'function' ? f0(req.postDataJSON?.() ?? {}) : f0; if (f) return json(f.status ?? 500, { message: f.message ?? 'boom', code: f.code });
      if (p.includes('/rpc/')) { if (t === 'dismiss_alert') { const id = req.postDataJSON().p_alert; this.db.booking_alerts = (this.db.booking_alerts ?? []).filter((a) => a.id !== id); return json(200, true); } return json(404, { message: 'function not found' }); }
      if (!(t in this.db)) return json(404, { message: `relation "${t}" does not exist`, code: '42P01' });
      const rows = this.db[t]; const match = (r) => [...u.searchParams].every(([k, v]) => {
        if (['select', 'order', 'limit', 'on_conflict'].includes(k)) return true;
        if (v.startsWith('eq.')) return String(r[k]) === v.slice(3); if (v.startsWith('gte.')) return String(r[k]) >= v.slice(4); if (v === 'is.null') return r[k] == null; return true; });
      if (method === 'GET') { const lim = +u.searchParams.get('limit') || Infinity; return json(200, rows.filter(match).slice(0, lim)); }
      if (method === 'POST') {
        const body = req.postDataJSON(); const out = [];
        for (const b of Array.isArray(body) ? body : [body]) {
          const keys = (u.searchParams.get('on_conflict') || '').split(',').filter(Boolean);
          const dup = rows.find((r) => keys.length ? keys.every((k) => r[k] === b[k]) : (t === 'channel_listings' || t === 'calendar_feeds') && r.space_id === b.space_id && (r.channel ?? r.for_channel) === (b.channel ?? b.for_channel));
          if (dup && keys.length) { Object.assign(dup, b); out.push(dup); continue; }
          if (dup) return json(409, { code: '23505', message: 'duplicate key value violates unique constraint' });
          if (t === 'channel_listings' && b.booking_mode === 'instant' && rows.some((r) => r.space_id === b.space_id && r.booking_mode === 'instant')) return json(400, { code: 'P0001', message: 'Only one site can take instant bookings for the same space. airbnb already does for "x".' });
          const row = { id: `${t}-${++this.seq}`, created_at: new Date().toISOString(), ...(t === 'properties' ? { timezone: 'America/Los_Angeles' } : {}), ...(t === 'calendar_feeds' ? { token: `tok${this.seq}`.padEnd(64, '0'), last_fetched_at: null } : {}), ...(t === 'channel_listings' ? { booking_mode: 'request', url: null } : {}), ...b };
          rows.push(row); out.push(row);
        }
        return json(201, out);
      }
      if (method === 'PATCH') { const hit = rows.filter(match); const pb = req.postDataJSON();
        if (t === 'channel_listings' && pb.booking_mode === 'instant' && hit.some((h) => rows.some((r) => r !== h && r.space_id === h.space_id && r.booking_mode === 'instant'))) return json(400, { code: 'P0001', message: 'Only one site can take instant bookings for the same space. airbnb already does for "x".' }); hit.forEach((r) => Object.assign(r, req.postDataJSON())); return json(200, hit); }
      if (method === 'DELETE') { const hit = rows.filter(match); this.db[t] = rows.filter((r) => !hit.includes(r)); return json(200, hit); }
    }
    this.unmocked.push(`${method} ${p}`); return route.abort();
  }
  count(method, p) { return this.log.filter((l) => l.method === method && l.path === p).length; }
}

// Serves the repo under /everyspace/ (like GitHub Pages) and also at /.
function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/everyspace(?=\/|$)/, '');
      // the real amenity table is not in the repository: a page opened with ?listed=insideairbnb (private testing) gets the INVENTED one at its path
      if (rel === '/core/data/asking-prices-la.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(ROOT, 'core/tests/fixtures/asking-prices-fictional.js'), 'utf8').replace("'./feature-values-fictional.js'", "'./feature-values-la.js'")); }
      if (rel === '/core/data/feature-values-la.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(ROOT, 'core/tests/fixtures/feature-values-fictional.js'), 'utf8').replace("'../../airbnb-amenities.js'", "'../airbnb-amenities.js'")); }
      let f = path.join(ROOT, rel);
      if (f.startsWith(ROOT) && fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/plain' }); res.end(fs.readFileSync(f));
    });
    server.listen(PORT, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

// Every non-local request is answered here. Nothing can reach the internet.
async function wire(context, backend, seen) {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname.endsWith('.supabase.co')) { seen.supabase++; return backend.handle(route); }
    if (u.hostname === 'cdn.jsdelivr.net' && u.pathname.includes('@supabase/supabase-js')) { if (seen.blockCdn) return route.abort(); return route.fulfill({ contentType: 'application/javascript', body: STUB }); }
    if (seen.lookup) { seen.lookup.push(u.hostname); return route.fulfill({ status: 503, contentType: 'application/json', headers: CORS_H, body: '{}' }); } // the section that runs the page's own lookup
    if (u.hostname === 'public.gis.lacounty.gov' && u.pathname.includes('CAMS_Locator')) { // the address suggestions and their check
      seen.county.push(u.pathname.split('/').pop() + ':' + (u.searchParams.get('text') ?? u.searchParams.get('Single Line Input')));
      const body = u.pathname.endsWith('/suggest') ? { suggestions: seen.suggest(u.searchParams.get('text') ?? '').map((text) => ({ text })) } : { candidates: seen.candidates(u.searchParams.get('Single Line Input') ?? '') };
      return route.fulfill({ contentType: 'application/json', headers: CORS_H, body: JSON.stringify(body) });
    }
    if (u.hostname === 'photon.komoot.io') return route.fulfill({ contentType: 'application/json', headers: CORS_H, body: JSON.stringify({ features: [] }) });
    seen.other.push(`${route.request().method()} ${u.href}`); return route.abort();
  });
}
function watch(page, errors, expectedError = () => false) {
  page.on('console', (m) => { if (m.type() === 'error' && !expectedError(m)) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e));
}
const hscroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const failures = []; const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures.push(msg); };
// ======================================================================= end shared harness

const iso = (ms) => new Date(ms).toISOString();
const then = Date.now() - 9e9;
const empty = () => ({ profiles: [{ id: U, full_name: 'Test Host' }], properties: [], spaces: [], channel_listings: [], calendar_imports: [], calendar_feeds: [], reservations: [], booking_holds: [], booking_alerts: [], conflicts: [], earnings_ledger: [] });
const placeOnly = () => ({ ...empty(), properties: [{ id: 'p1', title: 'Test House', address: '1 Test St', city: 'Los Angeles', state: 'CA', postal_code: '90001', timezone: 'America/Los_Angeles', created_at: iso(then) }] });
const withSpace = () => ({ ...placeOnly(), spaces: [{ id: 's1', property_id: 'p1', parent_space_id: null, category: 'private_room', title: 'Guest room', quantity: 1, created_at: iso(then) }] });
const withSite = () => ({ ...withSpace(), channel_listings: [{ id: 'l1', space_id: 's1', channel: 'airbnb', status: 'live', booking_mode: 'request', url: null, created_at: iso(then) }] });
const allDone = () => ({ ...withSite(), calendar_imports: [{ id: 'i1', space_id: 's1', channel: 'airbnb', url: 'https://www.airbnb.com/calendar/ical/1.ics', last_synced_at: null, last_status: null, last_error: null, event_count: 0 }] });

const { server, base } = await startServer();
const PAGE = `${base}/everyspace/host/`;
const errors = [];
const seen = { supabase: 0, other: [], blockCdn: false, county: [], lookup: null, suggest: () => [], candidates: () => [] };
const browser = await launchBrowser();
const session = JSON.stringify({ access_token: 'mock-token', refresh_token: 'r', user: { id: U, email: EMAIL } });
async function open(backend, { viewport = { width: 1440, height: 900 }, signedIn = true, colorScheme = 'light', slowModules = 0 } = {}) {
  const context = await browser.newContext({ viewport, colorScheme, reducedMotion: 'reduce' }); await wire(context, backend, seen);
  if (slowModules) await context.route(/\/core\/advisor\.js/, async (route) => { await new Promise((r) => setTimeout(r, slowModules)); await route.fallback(); });
  if (signedIn) await context.addInitScript((s) => { try { if (!localStorage.getItem('mock-seeded')) { localStorage.setItem('mock-sb-session', s); localStorage.setItem('mock-seeded', '1'); } } catch {} }, session);
  const page = await context.newPage(); watch(page, errors); await page.goto(PAGE);
  await page.waitForSelector(signedIn ? '.tabs' : '#authForm'); return { context, page };
}
const SHOTS = process.env.FV_SHOTS; if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const card = (page) => page.locator('#first-visit .fv');
const states = (page) => page.locator('#first-visit .fv-step').evaluateAll((els) => els.map((e) => e.dataset.state).join(','));
const press = (page, id) => page.click(`#first-visit [data-fv="${id}"]`);
const heights = (page) => page.locator('#first-visit button').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));

try {
  // ---- no place yet
  {
    const { context, page } = await open(new Backend(empty()));
    await card(page).waitFor();
    check(await states(page) === 'next,later,later', `zero places: step 1 is next (${await states(page)})`);
    check(await page.evaluate(() => document.querySelector('main > .wrap').firstElementChild.id) === 'first-visit', 'the card is at the top of the page');
    check((await heights(page)).every((h) => h >= 44) && await page.locator('#first-visit .fv-step button').count() === 3, 'one button in each step, every button at least 44 px high');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'first-visit-1440.png') });
    await press(page, 'place'); await page.waitForSelector('[data-add-slot] input[name=address]');
    await page.waitForFunction(() => document.activeElement?.name === 'address');
    check(await card(page).count() === 1, '“Add place” goes to the add panel with the caret in the address box; the card stays');
    await context.close();
  }
  // ---- a place with no space
  {
    const { context, page } = await open(new Backend(placeOnly()));
    await card(page).waitFor();
    check(await states(page) === 'done,next,later', `a place and no space: step 2 is next (${await states(page)})`);
    await press(page, 'spaces'); await page.waitForSelector('dialog[open] form[data-form=space]');
    check(true, '“Name spaces” opens the page’s “Add a space” form');
    await context.close();
  }
  // ---- a space, no site, no calendar
  {
    const { context, page } = await open(new Backend(withSpace()));
    await card(page).waitFor();
    check(await states(page) === 'done,done,next', `a place with spaces and no calendar: step 3 is next (${await states(page)})`);
    await press(page, 'calendar'); await page.waitForSelector('dialog[open] form[data-form=site]');
    check(true, 'with no site yet, “Connect calendar” opens the page’s “Add a site” form');
    await context.close();
  }
  // ---- a site with no calendar link, then the link is saved
  {
    const b = new Backend(withSite()); b.fn['calendar-sync'] = async () => ({ body: { synced: 1, results: [{ ok: true }] } });
    const { context, page } = await open(b, { slowModules: 1500 }); // pressed before the page's late redraw: the link box must keep the keyboard
    await card(page).waitFor();
    await press(page, 'calendar');
    await page.waitForFunction(() => document.activeElement?.closest('form[data-form=import]'));
    await page.waitForTimeout(2000); // past the delayed modules
    check(await page.locator('button[data-tab="places"][aria-current="page"]').count() === 1, 'with a site, “Connect calendar” goes to its calendar link box');
    await page.keyboard.type('https://www.airbnb.com/calendar/ical/1.ics'); await page.keyboard.press('Enter');
    await card(page).waitFor({ state: 'detached' });
    check(b.db.calendar_imports.length === 1, 'the card leaves as soon as the calendar is connected');
    await context.close();
  }
  // ---- all done, and signed out
  {
    const { context, page } = await open(new Backend(allDone()));
    check(await card(page).count() === 0, 'all three done: no card');
    await context.close();
    const out = await open(new Backend(empty()), { signedIn: false });
    check(await card(out.page).count() === 0, 'signed out: no card');
    await out.context.close();
  }
  // ---- hide, by keyboard, and remembered
  {
    const { context, page } = await open(new Backend(withSpace()));
    await card(page).waitFor();
    await page.locator('#first-visit [data-fv="hide"]').focus(); await page.keyboard.press('Tab');
    check(await page.evaluate(() => document.activeElement.dataset.fv) === 'place', 'Tab goes from “Hide” to the first step');
    check(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle) === 'solid', 'the focused button shows an outline');
    await page.evaluate(() => render());
    check(await page.evaluate(() => document.activeElement?.dataset.fv) === 'place', 'a redraw keeps the keyboard where it was');
    await page.locator('#first-visit [data-fv="hide"]').focus(); await page.keyboard.press('Enter');
    check(await card(page).count() === 0, '“Hide” removes the card');
    await page.reload(); await page.waitForSelector('.tabs');
    check(await card(page).count() === 0, 'hide is remembered after a reload');
    await context.close();
  }
  // ---- 390 px, both themes
  for (const colorScheme of ['light', 'dark']) {
    const { context, page } = await open(new Backend(empty()), { viewport: { width: 390, height: 844 }, colorScheme });
    await card(page).waitFor();
    check(await hscroll(page) <= 0 && (await heights(page)).every((h) => h >= 44), `390 px ${colorScheme}: no sideways scroll, buttons 44 px high`);
    if (SHOTS && colorScheme === 'light') await page.screenshot({ path: path.join(SHOTS, 'first-visit-390.png'), fullPage: true });
    await page.click('button[data-tab="places"]'); await page.waitForSelector('button[data-tab="places"][aria-current="page"]');
    check(await card(page).count() === 1 && await hscroll(page) <= 0, `390 px ${colorScheme}: the card is on Listings too`);
    await context.close();
  }
  check(!errors.length, `no page errors (${errors.join(' | ')})`);
  check(!seen.other.length, `nothing else was asked for (${seen.other.join(' | ')})`);
  check(Backend.all.every((b) => !b.unmocked.length), 'every backend request was a known one');
} finally {
  await browser.close(); server.close();
}
console.log(failures.length ? `\n${failures.length} check(s) failed` : `\nfirst-visit e2e passed (${browserName})`);
process.exit(failures.length ? 1 : 0);
