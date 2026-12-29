// Estimator -> Host Console handover, through both real pages in one browser (Chromium via Playwright).
// The estimator page is used as a visitor would: look up an address, answer "Do you live here?", type the monthly rent for the 30+ day option, then
// press "Add this property to my Host Console". The Host Console (signed in to a mocked backend) opens the link, runs its own quick scan on the same
// recorded county data, and must show the same assumptions and the same figures. Every outside service is answered from recorded fixtures; anything
// else is aborted and fails the run. Nothing here reaches a real service.
// Run: node tests/handover.e2e.mjs      (HANDOVER_SHOTS=<folder> also saves screenshots there)
import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserName, launchBrowser } from './support/browser.mjs';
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
      let f = path.join(ROOT, rel);
      if (f.startsWith(ROOT) && fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/plain' }); res.end(fs.readFileSync(f));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

// ---- the outside services the two pages ask, answered from the repo's recorded fixtures (the same ones tests/estimate.e2e.mjs uses)
const FX = path.join(ROOT, 'core/tests/fixtures');
const fx = (sub, n) => JSON.parse(fs.readFileSync(path.join(FX, sub, n), 'utf8'));
const OTHER_SOURCES = /(^|\.)(geo\.fcc\.gov|tigerweb\.geo\.census\.gov|stac\.overturemaps\.org|amazonaws\.com|imagery\.nationalmap\.gov|planetarycomputer\.microsoft\.com)$/;
const SFR = '4321 Example Ave, Los Angeles, CA 90099';
const world = { older: false };
function outside(urlStr) {
  const u = new URL(urlStr); const dec = decodeURIComponent(urlStr);
  if (world.older) {
    if (u.hostname === 'nominatim.openstreetmap.org') { const r = fx('parcel', 'nominatim-la.json'); return r; }
    if (u.hostname.endsWith('lacounty.gov') && dec.includes('CAMS_Locator')) return dec.includes('/suggest') ? { suggestions: [] } : { candidates: [] };
    if (u.hostname.endsWith('lacounty.gov')) return fx('parcel', 'arcgis-la-parcel.json');
    if (u.hostname.includes('overpass')) return fx('parcel', 'overpass-la.json');
  }
  if (u.hostname === 'public.gis.lacounty.gov') {
    if (dec.includes('CAMS_Locator') && dec.includes('maxLocations=20')) return {};
    if (dec.includes('CAMS_Locator') && dec.includes('/suggest')) return fx('providers', 'la-cams-suggest.json');
    if (dec.includes('CAMS_Locator')) return fx('providers', 'synthetic-cams-sfr.json');
    if (dec.includes('LACounty_Parcel')) return fx('providers', 'synthetic-assessor-sfr.json');
    if (dec.includes('LARIAC')) return fx('providers', 'synthetic-lariac-sfr.json');
  }
  if (u.hostname.includes('overpass')) return fx('parcel', 'overpass-no-features.json');
  if (u.hostname === 'photon.komoot.io') return { features: [] };
  if (OTHER_SOURCES.test(u.hostname)) return {};
  return undefined;
}
// Every non-local request is answered here. Nothing can reach the internet.
async function wire(context, backend, seen) {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname.endsWith('.supabase.co')) { seen.supabase++; return backend.handle(route); }
    if (u.hostname === 'cdn.jsdelivr.net' && u.pathname.includes('@supabase/supabase-js')) return route.fulfill({ contentType: 'application/javascript', body: STUB });
    const body = outside(u.href);
    if (body !== undefined) { seen.outside.push(u.hostname); return route.fulfill({ status: OTHER_SOURCES.test(u.hostname) ? 404 : 200, contentType: 'application/json', headers: CORS_H, body: JSON.stringify(body) }); }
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

const empty = () => ({ profiles: [{ id: U, full_name: 'Test Host' }], properties: [], spaces: [], channel_listings: [], calendar_imports: [], calendar_feeds: [], reservations: [], booking_holds: [], booking_alerts: [], conflicts: [], earnings_ledger: [] });
const { server, base } = await startServer();
const errors = [];
const seen = { supabase: 0, other: [], outside: [] };
const browser = await launchBrowser();
const session = JSON.stringify({ access_token: 'mock-token', refresh_token: 'r', user: { id: U, email: EMAIL } });
const SHOTS = process.env.HANDOVER_SHOTS; if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const text = async (page, sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ').trim();

const dollars = (cents) => `$${Math.round(cents / 100).toLocaleString('en-US')}`;
const check2 = check;
try {
  // ---------------------------------------------------------------- the 30+ day stay, a typed rent and "I do not live here" survive the handover
  {
    const b = new Backend(empty());
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await wire(context, b, seen);
    await context.addInitScript((s) => { try { if (!localStorage.getItem('mock-sb-session')) localStorage.setItem('mock-sb-session', s); } catch {} }, session);
    const page = await context.newPage(); watch(page, errors, (m) => /status of 404/.test(m.text()));
    // 1. the estimator, as a visitor uses it
    await page.goto(`${base}/estimate/`); // the default page: feasibility on; listed asking prices are OFF by default, so the stay prices are the page's own defaults until typed
    await page.fill('#address', SFR); await page.click('#address-submit');
    await page.waitForSelector('#facts');
    await page.waitForFunction(() => document.getElementById('progress').hidden && !document.querySelector('.fact[data-state="loading"]'));
    await page.click('#next-earn'); await page.waitForSelector('#earn-headline');
    await page.check('#residence-no');
    // the 30+ day stay has no price of its own on the default page (listed asking prices are off); the owner types their own rent
    await page.waitForSelector('tr[data-rank-row="entire_home--30plus"]');
    // with no listed price the row starts folded (it has no figure to show): open the panels around its price input
    await page.waitForFunction(() => { // keep opening them until the button shows (a redraw can fold them again)
      const b = document.querySelector('[data-act="edit-input"][data-oid="entire_home--30plus"][data-key="priceCents"]');
      if (!b) return false;
      for (let a = b; a; a = a.parentElement) if (a.tagName === 'DETAILS') a.open = true;
      return b.getClientRects().length > 0;
    }, null, { timeout: 20000 });
    // (a script click: the row sits in nested folded panels whose redraw can fold them between the check and a pointer click)
    await page.evaluate(() => document.querySelector('[data-act="edit-input"][data-oid="entire_home--30plus"][data-key="priceCents"]').click());
    await page.waitForSelector('#ei-entire_home--30plus-priceCents', { state: 'attached' });
    await page.fill('#ei-entire_home--30plus-priceCents', '4500');
    await page.click('#ei-save-entire_home--30plus-priceCents');
    await page.waitForFunction(() => /4,500/.test(document.querySelector('[data-feas-row="entire_home--30plus"]')?.textContent ?? ''));
    const rows = await page.locator('table.rank').first().locator('tr[data-rank-row]').evaluateAll((els) => els.map((e) => ({ id: e.dataset.rankRow, status: e.dataset.status, net: e.dataset.netCents ? Number(e.dataset.netCents) : null })));
    // the realistic net's options (feasible only): what the Host Console link carries and starts ticked
    // or, when no option is confirmed feasible (rules for long stays are not on file here), the upper estimate's options, flagged as unconfirmed
    const inNet = await page.locator('[data-feas-row][data-in-net="true"]').evaluateAll((els) => els.map((e) => e.dataset.feasRow));
    const inTotal = inNet.length ? inNet : String(await page.getAttribute('#h-upper', 'data-upper-options')).split(' ').filter(Boolean);
    // options that need a permit or building work are in their own group on the estimate and are not offered by the Host Console's quick scan
    const permits = await page.locator('#combo-investments [data-opp-card]').evaluateAll((els) => els.map((e) => e.dataset.oppCard));
    const est = Object.fromEntries(rows.map((r) => [r.id, r]));
    check(est['entire_home--30plus']?.status === 'estimated' && est['entire_home--30plus'].net > 0, `estimator: the 30+ day stay shows a figure once the rent is typed (${est['entire_home--30plus']?.net})`);
    check(est.entire_home?.status === 'not_permitted', 'estimator: nightly whole-home renting is not permitted when the owner does not live there');
    check(inTotal.includes('entire_home--30plus'), `estimator: the options carried include the 30+ day stay (${inTotal})`);
    const href = await page.getAttribute('#add-to-host', 'href');
    const q = new URLSearchParams(href.split('#')[1]);
    check(q.get('feas') === (inNet.length ? 'net' : 'unconfirmed'), `the link says whether its options were confirmed feasible (${q.get('feas')})`);
    check(q.get('spaces').split('|').map((x) => x.split(':')[0]).join() === inTotal.join(), `the link carries the full option keys in the total (${q.get('spaces')})`);
    check(q.get('live') === 'no' && JSON.parse(q.get('assume')).ov['entire_home--30plus'].priceCents === 450000, `the link carries the answer and the typed rent (${q.get('live')} ${q.get('assume')})`);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'handover-1-estimate.png'), fullPage: true });

    // the price rows say "Default assumption", not "Estimated", while no number of the owner's is used
    await page.evaluate(() => { for (let d = document.querySelector('table[data-assumptions="backyard"]')?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true; });
    for (const [vp, nm] of [[{ width: 1400, height: 1000 }, 'desktop'], [{ width: 390, height: 844 }, 'phone']]) for (const scheme of ['light', 'dark']) {
      await page.setViewportSize(vp); await page.emulateMedia({ colorScheme: scheme }); await page.waitForTimeout(100);
      const chip = (await text(page, 'table[data-assumptions="backyard"] tr[data-input="priceCents"] .chip'));
      check(chip === 'Default assumption', `estimate ${nm}-${scheme}: backyard price is labelled "${chip}"`);
      if (SHOTS) { await page.locator('table[data-assumptions="backyard"]').scrollIntoViewIfNeeded(); await page.locator('table[data-assumptions="backyard"]').screenshot({ path: path.join(SHOTS, `estimate-default-assumption-${nm}-${scheme}.png`) }); }
    }
    await page.setViewportSize({ width: 1280, height: 900 }); await page.emulateMedia({ colorScheme: 'light' });
    // 2. the Host Console opens that link
    await page.click('#add-to-host');
    await page.waitForURL(/\/host\//);
    await page.waitForSelector('.ap [data-ap=heading]');
    await page.waitForFunction(() => document.querySelector('.ap [data-ap=heading]')?.textContent === "Here's what we found", null, { timeout: 20000 });
    check(await page.locator('.ap [data-ap=live-no]').isChecked(), 'host: "No, an investment or second home" is already chosen, as on the estimate');
    check(/From your estimate: your price for entire home \(30\+ day stays\) \(please confirm\)/.test(await text(page, '[data-ap=from-estimate-settings]')), 'host: names each number carried from the estimate, to confirm');
    if (!inNet.length) check(await page.locator('.ap [data-ap=from-estimate-unconfirmed]').isVisible(), 'host: says the ticked options were not confirmed feasible on the estimate');
    const feasLines = await page.locator('.ap .ap-idea-feas').allTextContents();
    check(feasLines.length > 0 && feasLines.every((t) => /^(Can run here|Not feasible here|Not confirmed yet)/.test(t.trim())), `host: every idea says whether it can run here (${feasLines.slice(0, 3).join(' | ')})`);
    check(/parcel was not checked against the county parcel record|One county parcel matches/.test(await text(page, '.ap [data-ap=identity]')), 'host: says whether the parcel was checked against the county record');
    const tickedKeys = await page.locator('.ap [data-ap=idea]:has(input:checked)').evaluateAll((els) => els.map((e) => e.dataset.key));
// the spaces picked under "Your spaces" arrive as ticked drafts, and those kinds are not ticked a second time in the ideas
    const drafted = await page.locator('.ap [data-draft]:has(input:checked)').evaluateAll((els) => els.map((e) => e.dataset.draft)), byDraft = (k) => drafted.length > 0 && /^(entire_home|private_room|adu|garage|parking|driveway|storage|apartment_unit)/.test(k);
    check(drafted.includes('home') && JSON.stringify(tickedKeys.sort()) === JSON.stringify(inTotal.filter((k) => !byDraft(k)).sort()), `host: exactly the options in the estimate's total start ticked, the whole home as its draft (${JSON.stringify([tickedKeys, drafted, inTotal])})`);
    const hostIdea = (key) => page.locator(`.ap [data-ap=idea][data-key="${key}"]`).locator('xpath=..');
    // 3. every option the estimator ranked has the same status and the same net figure here
    let compared = 0;
    const comparable = rows.filter((r) => !permits.includes(r.id));
    for (const r of comparable) {
      const card = hostIdea(r.id);
      if (await card.count() === 0) { check2(false, `host: ${r.id} is missing`); continue; }
      compared++;
      if (r.status === 'estimated') {
        const net = (await card.locator('.ap-money-net strong').textContent()).trim();
        check(net === `Net ${dollars(r.net)} a year`, `host: ${r.id} shows ${dollars(r.net)} net, as the estimator (${net})`);
      } else if (r.status === 'not_permitted') {
        check(await card.locator('[data-ap=not-permitted]').count() === 1, `host: ${r.id} is not permitted, as on the estimate`);
      } else {
        check(await card.locator('[data-ap=no-figure]').count() === 1, `host: ${r.id} has no figure, as on the estimate`);
      }
    }
    check(compared === comparable.length && compared >= 6, `host: all ${comparable.length} ranked options outside the permit group compared (${compared}; left out: ${permits})`);
    check(b.log.filter((l) => l.method !== 'GET').length === 0 || b.log.filter((l) => l.method === 'POST' && l.path === '/rest/v1/properties').length === 0, 'nothing is saved before "Add property"');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'handover-2-host.png'), fullPage: true });
    // 4. adding keeps the stay-length keys for the place
    await page.click('.ap [data-ap=add]');
    await page.waitForSelector('.toast');
    const kept = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('everyspace.ideas') ?? '{}')).flat().map((x) => x.key));
    check(kept.includes('entire_home--30plus'), `host: the estimate's ideas kept for the place include the stay-length key (${kept})`);
    const spaces = b.log.filter((l) => l.method === 'POST' && l.path === '/rest/v1/spaces').flatMap((l) => JSON.parse(l.body));
    check(spaces.some((x) => x.category === 'entire_home'), `host: the 30+ day whole home became an entire_home space (${spaces.map((x) => x.category)})`);
    await context.close();
  }

  // ---------------------------------------------------------------- the Host Console's own quick scan, end to end, with and without a place of rules
  // The real lookup and the real quick scan run on recorded county data. Every real lookup names a state, so the place is always found; to
  // see the "no place found" state the test page's seam calls the real quick scan and then drops the jurisdiction from the profile (as a
  // lookup that could not place the address would). Figures are compared with core/legal-income.js called directly on that same profile:
  // the call the estimator page makes.
  const NOPLACE_SEAM = () => {
    window.EVERYSPACE_FLAGS = { ...(window.EVERYSPACE_FLAGS ?? {}), scanProperty: async (address, opts = {}) => {
      const Q = await import('/estimate/quick-scan.js');
      const r = await Q.scanProperty(address, opts);
      if (!r.ok || !r.profile) return r;
      const attributes = { ...r.profile.attributes }; delete attributes.jurisdiction;
      const profile = { ...r.profile, attributes };
      window.__scanned = { profile, type: r.type };
      return { ...r, profile, ...Q.summarizeScanProfile(profile, { type: r.type, residence: opts.residence ?? null, rulePlace: opts.rulePlace ?? '', assumptions: opts.assumptions ?? null }) };
    } };
  };
  const hostPanel = async (viewport, colorScheme, { noPlace = true } = {}) => {
    const b = new Backend(empty());
    const context = await browser.newContext({ viewport, colorScheme });
    await wire(context, b, seen);
    await context.addInitScript((x) => { try { if (!localStorage.getItem('mock-sb-session')) localStorage.setItem('mock-sb-session', x); } catch {} }, session);
    if (noPlace) await context.addInitScript(NOPLACE_SEAM);
    const page = await context.newPage(); watch(page, errors, (m) => /status of 404/.test(m.text()));
    await page.goto(`${base}/host/`); await page.waitForSelector('.tabs');
    await page.click('button[data-tab="places"]');
    await page.waitForSelector('[data-add-slot] .ap input[name=address]');
    await page.fill('[data-add-slot] input[name=address]', SFR); await page.click('.ap [data-ap=scan]');
    await page.waitForFunction(() => document.querySelector('.ap [data-ap=heading]')?.textContent === "Here's what we found", null, { timeout: 20000 });
    return { page, context, b };
  };
  const hostRows = (page) => page.locator('.ap [data-ap=idea]').evaluateAll((els) => els.map((label) => {
    const wrap = label.parentElement; const k = label.dataset.key;
    const netEl = wrap.querySelector('.ap-money-net strong');
    const status = wrap.querySelector('[data-ap=not-permitted]') ? 'not_permitted' : wrap.querySelector('[data-ap=no-figure]') ? 'needs_input' : netEl ? 'estimated' : 'none';
    return { id: k, status, net: netEl ? netEl.textContent.trim() : null, unchecked: Boolean(wrap.querySelector('[data-ap=idea-rules-not-applied], [data-ap=idea-no-rule-on-file]')), noRule: Boolean(wrap.querySelector('[data-ap=idea-no-rule-on-file]')) };
  }));
  // what core says for the scanned profile with this place and answer (the estimator page's own call)
  const coreRows = (page, rulePlace, residence) => page.evaluate(async ([place, res]) => {
    const { legalIncomeView } = await import('/core/legal-income.js');
    const { priceInputs } = await import('/core/price-inputs.js');
    const { type, profile } = window.__scanned;
    // the estimator's default page: the same sourced prices (HUD, commercial; no listed asking prices by default) and feasibility inputs the quick scan uses
    const now = new Date().toISOString();
    const L = legalIncomeView(profile, { now, view: type, residence: res, rulePlace: place,
      feasibility: { assumptions: {}, demand: {}, ...priceInputs({ profile, now, view: type, asking: profile.asking ?? null }) } });
    const invest = new Set(L.main.opt.investments);
    return L.main.ranking.filter((r) => !invest.has(r.id)).map((r) => ({ id: r.id, status: r.status, net: r.netCentsPerYear, rulesApplied: r.rulesApplied, uncheckedReason: r.uncheckedReason }));
  }, [rulePlace, residence]);
  const sameFigures = (host, est, label) => {
    const byId = Object.fromEntries(host.map((r) => [r.id, r]));
    let ok = est.length >= 5 && host.length === est.length;
    const bad = [];
    for (const r of est) {
      const h = byId[r.id];
      const want = r.status === 'estimated' ? `Net ${dollars(r.net)} a year` : null;
      if (!h || h.status !== r.status || h.net !== want) { ok = false; bad.push(`${r.id}: core ${r.status} ${r.net} / host ${h?.status} ${h?.net}`); }
    }
    check(ok, `${label}: ${est.length} options, same status and net as core${bad.length ? ` (${bad.join('; ')})` : ''}`);
  };
  const SIZES = [[{ width: 1400, height: 1000 }, 'desktop'], [{ width: 390, height: 844 }, 'phone']];
  for (const [viewport, vname] of SIZES) {
    for (const scheme of ['light', 'dark']) {
      const { page, context, b } = await hostPanel(viewport, scheme);
      const tag = `${vname}-${scheme}`;
      const first = vname === 'desktop' && scheme === 'light';
      // (a) no place chosen
      check(await page.locator('.ap [data-ap=rules-place-field]').isVisible(), `host ${tag}: the lookup found no place, so "Which local rules apply?" is asked`);
      check(await page.locator('.ap [data-ap=rules-not-applied]').isVisible() && /NOT applied/.test(await text(page, '.ap [data-ap=rules-not-applied]')), `host ${tag}: no place chosen: the warning says rules were NOT applied`);
      check(await page.locator('.ap [data-ap=live-skip]').isChecked(), `host ${tag}: "Do you live here?" starts on Skip`);
      if (first) sameFigures(await hostRows(page), await coreRows(page, '', 'yes'), 'no place chosen');
      check(await page.locator('.ap [data-ded=occupancy_tax]').count() === 0, `host ${tag}: no place chosen: no tax or fee is taken off (nothing is applied)`);
      const warnColour = await page.locator('.ap [data-ap=rules-not-applied]').evaluate((e) => getComputedStyle(e).color);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(over <= 0, `host ${tag}: no sideways scrolling with no place chosen (${over}px over; warning text colour ${warnColour})`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `host-quickscan-noplace-${tag}.png`), fullPage: true });
      // (b) a place chosen
      await page.selectOption('.ap [data-ap=rules-place]', 'us-ca-los-angeles');
      await page.waitForFunction(() => !/Choose the place/.test(document.querySelector('.ap [data-ap=rules-not-applied]')?.textContent ?? ''));
      {
        // the City's rules now apply to the short stays; options with no City rule on file (a pool, a lease) keep their own NOT-applied mark
        const host = await hostRows(page), core = await coreRows(page, 'us-ca-los-angeles', 'yes');
        const wrong = core.filter((r) => r.status === 'estimated' && (host.find((x) => x.id === r.id)?.unchecked !== !r.rulesApplied || host.find((x) => x.id === r.id)?.noRule !== (r.uncheckedReason === 'no_rule_on_file'))).map((r) => r.id);
        // three states: a known place whose rules cover some figures and not others is PARTLY CHECKED: an amber note naming the rest
        if (core.some((r) => r.status === 'estimated' && r.rulesApplied) && core.some((r) => r.status === 'estimated' && !r.rulesApplied)) {
          const note = page.locator('.ap [data-ap=rules-not-applied]');
          check(await note.getAttribute('data-coverage') === 'partial' && /^Short-term rental rules for City of Los Angeles are applied\. No local rule is on file for: .+ — check before renting\.$/.test(await note.innerText()) && !/NOT applied/.test(await note.innerText()),
            `host ${tag}: place chosen: the panel note is the amber "partly checked" note (${await note.innerText()})`);
          const edge = await note.evaluate((e) => getComputedStyle(e).borderTopColor);
          const warnVar = await note.evaluate((e) => { const t = document.createElement('span'); t.style.color = 'var(--warn)'; e.appendChild(t); const c = getComputedStyle(t).color; t.remove(); return c; });
          check(edge === warnVar, `host ${tag}: the partly checked note uses the amber warning colour (${edge} vs ${warnVar})`);
        }
        const anyUnchecked = core.some((r) => r.status === 'estimated' && !r.rulesApplied);
        check(!wrong.length && (await page.locator('.ap [data-ap=rules-not-applied]').isVisible()) === anyUnchecked,
          `host ${tag}: place chosen: "Choose the place" goes; each figure with no local rule on file is marked, the others are not (${wrong.join(', ') || 'all match core'})`);
      }
      check(await page.locator('.ap [data-ded=occupancy_tax]').count() >= 1 && await page.locator('.ap [data-ap=how] a[href^="http"]').count() >= 1, `host ${tag}: place chosen: taxes and fees are taken off, with sources`);
      if (first) sameFigures(await hostRows(page), await coreRows(page, 'us-ca-los-angeles', 'yes'), 'City of Los Angeles chosen');
      await page.check('.ap [data-ap=live-no]');
      await page.waitForFunction(() => document.querySelector('.ap [data-ap=not-permitted]'));
      if (first) sameFigures(await hostRows(page), await coreRows(page, 'us-ca-los-angeles', 'no'), 'City of Los Angeles chosen, "I do not live here"');
      check(await page.locator('.ap [data-ap=not-permitted]').count() >= 1, `host ${tag}: "do not live here": short stays show Not permitted`);
      const over2 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(over2 <= 0, `host ${tag}: no sideways scrolling with a place chosen (${over2}px over)`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `host-quickscan-place-${tag}.png`), fullPage: true });
      check(b.log.filter((l) => l.method === 'POST' && l.path === '/rest/v1/properties').length === 0, `host ${tag}: scanning saves nothing`);
      await context.close();
    }
  }
  // (c) the real lookup, no seam: the place is found from the address, so the question is not asked and the rules are applied at once
  {
    const { page, context } = await hostPanel({ width: 1400, height: 1000 }, 'light', { noPlace: false });
    check(await page.locator('.ap [data-ap=rules-place-field]').isHidden() && !/Choose the place/.test(await page.locator('.ap [data-ap=rules-not-applied]').textContent()), 'host, real lookup: the place came from the address, so there is no place question and no "choose the place" warning');
    check(await page.locator('.ap [data-ded=occupancy_tax]').count() >= 1, 'host, real lookup: City of Los Angeles rules are applied (occupancy tax taken off)');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'host-quickscan-realplace-desktop-light.png'), fullPage: true });
    await context.close();
  }
} finally { await browser.close(); server.close(); }

if (errors.length) { console.log('console errors:', errors); failures.push('console errors'); }
if (seen.other.length) { console.log('unmocked requests:', seen.other); failures.push('unmocked requests'); }
console.log(failures.length ? `\n${failures.length} check(s) FAILED:\n- ${failures.join('\n- ')}` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
