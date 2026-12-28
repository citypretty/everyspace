// The Airbnb earnings file panel, reached and driven by real clicks in the Host Console, with a fully mocked backend.
// All file contents are invented (core/tests/fixtures/airbnb-earnings.mjs). Run: node tests/host-airbnb-import.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';
import { GOOD, ROWS, REFUSED, COTTAGE, csv, FIRST_EXPORT, CORRECTED_EXPORT, BLANK_GROSS, BLANK_CLEANING, HUGE_PAYOUTS, HUGE_CANCELLING, many } from '../core/tests/fixtures/airbnb-earnings.mjs';

// ======================================================================= shared mock harness (copied into each test file)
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
      const t = rm[1]; const f = this.fail[`${method} ${t}`]; if (f) return json(f.status ?? 500, { message: f.message ?? 'boom', code: f.code });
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

// Every non-local request is answered here. Nothing can reach the internet.
async function wire(context, backend, seen) {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname.endsWith('.supabase.co')) { seen.supabase++; return backend.handle(route); }
    if (u.hostname === 'cdn.jsdelivr.net' && u.pathname.includes('@supabase/supabase-js')) { if (seen.blockCdn) return route.abort(); return route.fulfill({ contentType: 'application/javascript', body: STUB }); }
    if (u.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
    if (u.hostname === 'public.gis.lacounty.gov' && u.pathname.includes('CAMS_Locator')) return route.fulfill({ contentType: 'application/json', headers: CORS_H, body: JSON.stringify(u.pathname.endsWith('/suggest') ? { suggestions: [] } : { candidates: [] }) }); // the add-a-place form's address suggestions: none here
    if (u.hostname === 'photon.komoot.io') return route.fulfill({ contentType: 'application/json', headers: CORS_H, body: JSON.stringify({ features: [] }) });
    seen.other.push(`${route.request().method()} ${u.href}`); return route.abort();
  });
}
function watch(page, errors) {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e));
}
const hscroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const failures = []; const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures.push(msg); };
// ======================================================================= end shared harness

const empty = () => ({ profiles: [{ id: U, full_name: 'Test Host' }], properties: [], spaces: [], channel_listings: [], calendar_imports: [], calendar_feeds: [], reservations: [], booking_holds: [], booking_alerts: [], conflicts: [], earnings_ledger: [], communications: [], pricing_rules: [], expenses: [], revenue_entries: [] });
const { server, base } = await startServer();
const errors = []; const seen = { supabase: 0, other: [] };
const browser = await launchBrowser();
const session = JSON.stringify({ access_token: 'mock-token', refresh_token: 'r', user: { id: U, email: EMAIL } });

try {
  for (const [label, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const backend = new Backend(empty()); const context = await browser.newContext({ viewport }); await wire(context, backend, seen);
    await context.addInitScript((s) => { try { if (!sessionStorage.getItem('once')) { sessionStorage.setItem('once', '1'); localStorage.setItem('mock-sb-session', s); } } catch {} }, session);
    const page = await context.newPage(); watch(page, errors);
    page.on('dialog', (d) => d.accept());
    await page.goto(`${base}/everyspace/host/`); await page.waitForSelector('.tabs');
    await page.click('button[data-tab="earnings"]');
    const panel = page.locator('[data-airbnb-import]');
    await panel.waitFor();
    const input = panel.locator('input[type=file]'); const status = panel.locator('[role=status]');
    const text = () => panel.innerText();
    let n = 0;
    const choose = async (body, name = `invented-${++n}.csv`) => {
      await status.evaluate((el) => el.replaceChildren());
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), input.click()]);
      await chooser.setFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(body) });
      await page.waitForFunction(() => /^(Added|File refused)/.test(document.querySelector('[data-airbnb-import] [role=status]').textContent));
      return status.innerText();
    };
    const row = (name, first) => panel.locator(`[data-airbnb-table="${name}"] tbody tr`).filter({ hasText: first }).locator('td').allInnerTexts();
    const writes = () => backend.log.filter((l) => l.method !== 'GET').length;
    const before = writes();

    // every bad file, through the page
    for (const [name, [body, reason]] of Object.entries(REFUSED)) {
      const t0 = Date.now(); const said = await choose(body); const ms = Date.now() - t0;
      check(said.startsWith('File refused.') && reason.test(said) && await panel.locator('table').count() === 0, `[${label}] ${name}: refused whole, with its reason (${ms} ms)`);
      if (/2 MB/.test(name)) check(ms < 5000, `[${label}] ${name} does not hang (${ms} ms)`);
    }

    check(/^Added 10 rows\./.test(await choose(GOOD)), `[${label}] the good file is read`);
    check(/Imported from an Airbnb file on \w+ \d+, \d{4} — not synced/.test(await text()), `[${label}] the figures are labelled as imported, not synced`);
    check(/month of its Date column/.test(await text()), `[${label}] the month rule is stated`);
    check(JSON.stringify(await row('By month', 'All months')) === JSON.stringify(['All months', '$330.00', '$9.00', '$310.70', '$50.00', '$5.00', '$31.20']), `[${label}] all-month totals match the hand sums`);
    check((await row('By month', 'March 2027'))[3] === '$165.20' && (await row('By month', 'April 2027'))[3] === '$145.50', `[${label}] net by month`);
    check((await row('By listing', COTTAGE))[3] === '$242.20' && (await row('By listing', 'Invented Loft'))[3] === '$68.50', `[${label}] net by listing`);
    check((await row('Bank payouts by month', 'All months'))[1] === '$300.70', `[${label}] payouts total`);
    const rec = await panel.locator('[data-airbnb-reconcile]').innerText();
    check(/\$310\.70/.test(rec) && /\$300\.70/.test(rec) && /Difference \(earned less paid out\): \$10\.00/.test(rec) && /timing/.test(rec), `[${label}] the reconciliation shows the difference and says why it may differ`);
    check(await hscroll(page) <= 0, `[${label}] no sideways page scroll`);

    check(/^Added 10 rows\./.test(await choose(GOOD)) && (await row('Bank payouts by month', 'All months'))[1] === '$300.70', `[${label}] the same file again replaces and does not double count`);
    const said = await choose(csv(ROWS, undefined).replace('97.00', '97,00'));
    check(/earlier import only/.test(said) && (await row('By month', 'All months'))[3] === '$310.70', `[${label}] a refused file leaves the earlier import and says so`);

    // a redraw keeps it
    await page.click('[data-act=money][data-v=expenses]'); await page.click('[data-act=money][data-v=earnings]');
    check(await panel.locator('[data-airbnb-table="By month"]').count() === 1, `[${label}] switching Money parts keeps the import`);

    const evil = csv(ROWS.map((r) => (r.Listing ? { ...r, Listing: '<img src=x onerror="window.__xss=1">' } : r)));
    await panel.locator('button', { hasText: 'Clear import' }).click();
    check(await panel.locator('table').count() === 0, `[${label}] Clear removes every figure`);
    await choose(evil);
    check(await page.evaluate(() => window.__xss) === undefined && await panel.locator('img').count() === 0 && /<img src=x/.test(await text()), `[${label}] file text is shown as text, never run`);

    check(writes() === before, `[${label}] choosing files sends nothing to the backend`);
    check(await page.evaluate(() => !JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes('ZZTEST')), `[${label}] nothing from the file is stored`);

    // another account on the same page, with no sign-out in between
    await page.evaluate(() => window.__mockAuth.emit('SIGNED_IN', { access_token: 'mock-token', user: { id: 'u-2', email: 'other@example.test' } }));
    await page.waitForSelector('button[data-tab="earnings"]'); await page.click('button[data-tab="earnings"]'); await panel.waitFor();
    check(await panel.locator('table').count() === 0, `[${label}] another account never sees the import`);
    await choose(GOOD);
    await page.click('[data-act=signout]'); await page.waitForSelector('#authForm');
    check(await page.locator('[data-airbnb-import]').count() === 0, `[${label}] sign-out removes the import`);
    await context.close();
  }
  { // the review's reproductions, then the largest file that is accepted
    const context = await browser.newContext(); await wire(context, new Backend(empty()), seen);
    await context.addInitScript((s) => localStorage.setItem('mock-sb-session', s), session);
    const page = await context.newPage(); watch(page, errors);
    let accept = true; const asked = [];
    page.on('dialog', (d) => { asked.push(d.message()); return accept ? d.accept() : d.dismiss(); });
    await page.goto(`${base}/everyspace/host/`); await page.waitForSelector('.tabs');
    await page.click('button[data-tab="earnings"]');
    const panel = page.locator('[data-airbnb-import]'); await panel.waitFor();
    const choose = async (body) => {
      await panel.locator('[role=status]').evaluate((el) => el.replaceChildren());
      await panel.locator('input[type=file]').setInputFiles({ name: 'invented.csv', mimeType: 'text/csv', buffer: Buffer.from(body) });
      await page.waitForFunction(() => /^(Added|File refused|Kept)/.test(document.querySelector('[data-airbnb-import] [role=status]').textContent), null, { timeout: 60000 });
      return panel.locator('[role=status]').innerText();
    };
    const last = async (name) => (await panel.locator(`[data-airbnb-table="${name}"] tbody tr`).last().locator('td').allInnerTexts());
    const clear = async () => { const b = panel.locator('button', { hasText: 'Clear import' }); if (await b.isVisible()) await b.click(); };

    check(/Shows one Airbnb export at a time\. To cover a longer period, export that whole period from Airbnb\./.test(await panel.innerText()), 'one export at a time is stated');
    await choose(FIRST_EXPORT); await choose(CORRECTED_EXPORT);
    check((await last('By month'))[3] === '$96.99' && (await last('Bank payouts by month'))[1] === '$96.99', `a corrected export replaces the first, never adds to it (${(await last('By month'))[3]})`);
    check(/^This replaces the file imported on \w+ \d+, \d{4}\.$/.test(asked.at(-1) ?? ''), 'replacing is confirmed in a plain line first');
    accept = false; await choose(FIRST_EXPORT); accept = true;
    check((await last('By month'))[3] === '$96.99', 'saying no keeps the earlier file');

    for (const [name, body, column] of [['resolution without gross', BLANK_GROSS, 'Gross earnings'], ['reservation without cleaning fee', BLANK_CLEANING, 'Cleaning fee'], ['704 huge payouts', HUGE_PAYOUTS, 'Paid out'], ['huge payouts that cancel', HUGE_CANCELLING, 'Paid out'], ['50,000 rows', many(50000, '10.00'), '10,000 rows']]) {
      await clear(); const t0 = Date.now(); const said = await choose(body); const ms = Date.now() - t0;
      check(said.startsWith('File refused.') && said.includes(column) && await panel.locator('table').count() === 0, `${name}: refused (${ms} ms)`);
    }

    await clear(); const t0 = Date.now(); const said = await choose(many(10000)); const ms = Date.now() - t0;
    const listings = await panel.locator('[data-airbnb-table="By listing"] tbody tr').count();
    check(/^Added 10000 rows/.test(said) && ms < 5000, `10,000 rows are read and drawn (${ms} ms)`);
    check(listings === 51 && (await last('By listing'))[0] === '9950 more listings', `top 50 listings and one row for the rest (${listings})`);
    check((await last('By month'))[3] === '$99,999,999,900.00', 'the largest total is exact to the cent');
    await context.close();
  }
  check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  check(seen.other.length === 0, `nothing tried to leave the page${seen.other.length ? ': ' + seen.other.length : ''}`);
} finally {
  await browser.close(); server.close();
}
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log('\nall checks passed');
