// Host Console: the familiar structure (bottom tab bar, reservations by what is happening, a month per listing, listing cards,
// setup progress, empty states). Fully mocked backend, like the other host suites: nothing reaches a real Supabase project.
// The clock is pinned and the browser sits in another time zone, so every day boundary checked here is the property's own.
// Run: node tests/host-familiar.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockHostHelpers, launchBrowser } from './support/browser.mjs';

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
    // the owner screens' tables (Inbox, Money) as on a database with the operations migrations applied: empty unless a test fills them
    for (const t of ['communications', 'pricing_rules', 'expenses', 'revenue_entries']) this.db[t] ??= [];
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

const SHOTS = process.env.FAMILIAR_SHOTS; if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
// 8:30 pm on Wednesday June 10, 2026 in Los Angeles; already June 11 in UTC, in New York (… no: 11:30 pm June 10 there) and in Tokyo, where the browser is.
const NOW = Date.parse('2026-06-11T03:30:00.000Z');
const la = (day, time = '00:00') => new Date(`${day}T${time}:00-07:00`).toISOString(); // Los Angeles is UTC-7 in June
const ny = (day, time = '00:00') => new Date(`${day}T${time}:00-04:00`).toISOString();
const ago = (ms) => new Date(NOW - ms).toISOString();
const empty = () => ({ profiles: [{ id: U, full_name: 'Test Host' }], properties: [], spaces: [], channel_listings: [], calendar_imports: [], calendar_feeds: [], reservations: [], booking_holds: [], booking_alerts: [], conflicts: [], earnings_ledger: [] });
const booking = (id, space_id, channel, starts_at, ends_at, guest_name = null, extra = {}) => ({ id, space_id, channel, kind: 'booking', status: 'confirmed', starts_at, ends_at, all_day: true, guest_name, summary: null, payout_cents: null, ...extra });
const listing = (id, space_id, channel, booking_mode = 'request') => ({ id, space_id, channel, status: 'live', booking_mode, url: null, created_at: ago(5e9) });
const imp = (id, space_id, channel, last_status = 'ok') => ({ id, space_id, channel, url: `https://${channel}.example/ical/${id}.ics`, last_synced_at: ago(600000), last_status, last_error: last_status === 'error' ? 'fetch_failed' : null, event_count: 2 });
const fixture = () => ({
  ...empty(),
  properties: [
    { id: 'p1', title: 'Maple House', address: '1 Maple St', city: 'Los Angeles', state: 'CA', postal_code: '90001', timezone: 'America/Los_Angeles', created_at: ago(9e9) },
    { id: 'p2', title: 'Hudson Loft', address: '2 Hudson St', city: 'New York', state: 'NY', postal_code: '10013', timezone: 'America/New_York', created_at: ago(8e9) },
  ],
  spaces: [
    { id: 's1', property_id: 'p1', parent_space_id: null, category: 'entire_home', title: 'Whole home', quantity: 1, created_at: ago(8e9) },
    { id: 's2', property_id: 'p1', parent_space_id: 's1', category: 'private_room', title: 'Guest room', quantity: 1, created_at: ago(7e9) },
    { id: 's3', property_id: 'p1', parent_space_id: null, category: 'pool', title: 'Pool', quantity: 1, created_at: ago(6e9) },
    { id: 's5', property_id: 'p1', parent_space_id: null, category: 'storage', title: 'Garage shelves', quantity: 1, created_at: ago(5e9) },
    { id: 's4', property_id: 'p2', parent_space_id: null, category: 'entire_home', title: 'Loft', quantity: 1, created_at: ago(4e9) },
  ],
  channel_listings: [listing('l1', 's1', 'airbnb', 'instant'), listing('l2', 's1', 'vrbo'), listing('l3', 's2', 'airbnb'), listing('l4', 's2', 'booking_com'), listing('l5', 's2', 'expedia'), listing('l6', 's3', 'swimply'), listing('l7', 's4', 'vrbo')],
  calendar_imports: [imp('i1', 's1', 'airbnb'), imp('i2', 's1', 'vrbo'), imp('i3', 's2', 'airbnb'), imp('i6', 's3', 'swimply', 'error'), imp('i7', 's4', 'vrbo')],
  calendar_feeds: [
    { id: 'f1', space_id: 's1', for_channel: 'airbnb', token: 'a'.repeat(64), last_fetched_at: ago(1e6) },
    { id: 'f2', space_id: 's1', for_channel: 'vrbo', token: 'b'.repeat(64), last_fetched_at: null },
    { id: 'f7', space_id: 's4', for_channel: 'vrbo', token: 'c'.repeat(64), last_fetched_at: ago(1e6) },
  ],
  reservations: [
    booking('rB', 's1', 'vrbo', la('2026-06-08'), la('2026-06-10'), 'Ben'), // ended at midnight this morning in Los Angeles: checking out today there (yesterday by UTC)
    booking('rC', 's2', 'airbnb', la('2026-06-10'), la('2026-06-12'), 'Cy'), // in the house now; leaves the day after tomorrow in Los Angeles (tomorrow by UTC)
    booking('rD', 's3', 'swimply', la('2026-06-10', '18:00'), la('2026-06-10', '21:30'), null, { all_day: false }), // by the hour, under way, done tonight
    booking('rA', 's1', 'airbnb', la('2026-06-12'), la('2026-06-15'), 'Ana'), // three nights: 12, 13, 14
    booking('rF', 's1', 'airbnb', la('2026-06-17'), la('2026-06-19'), 'Fay'), // starts on the 7th day from today: still "arriving soon"
    booking('rG', 's4', 'vrbo', ny('2026-06-18'), ny('2026-06-21'), 'Gus'), // June 18 in New York (still June 17 in Los Angeles): later than 7 days there
    booking('rE', 's1', 'airbnb', la('2026-06-20'), la('2026-06-23'), 'Eve'),
    booking('rI', 's1', 'vrbo', la('2026-06-21'), la('2026-06-24'), 'Ian'), // overlaps rE on the 21st and 22nd
    { ...booking('rH', 's1', 'airbnb', la('2026-06-25'), la('2026-06-27')), kind: 'block' }, // closed by the host on Airbnb
    booking('rJ', 's1', 'airbnb', la('2026-07-03'), la('2026-07-06'), 'Jo'),
  ],
  booking_holds: [
    { id: 'h1', space_id: 's1', channel: 'vrbo', guest_name: 'Lee', starts_at: la('2026-06-27'), ends_at: la('2026-06-29'), all_day: true, status: 'holding', released_reason: null, expires_at: new Date(NOW + 86400000).toISOString(), verified_at: null, created_at: ago(1e5) },
    { id: 'h2', space_id: 's1', channel: 'vrbo', guest_name: 'Old', starts_at: la('2026-06-14'), ends_at: la('2026-06-16'), all_day: true, status: 'released', released_reason: 'declined', expires_at: ago(1e5), verified_at: null, created_at: ago(2e5) },
  ],
});

const { server, base } = await startServer();
const PAGE = `${base}/everyspace/host/`;
const errors = []; const seen = { supabase: 0, other: [], blockCdn: false };
const browser = await launchBrowser();
const session = JSON.stringify({ access_token: 'mock-token', refresh_token: 'r', user: { id: U, email: EMAIL } });
async function open(backend, { viewport = { width: 1280, height: 900 }, scheme = 'light', reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport, colorScheme: scheme, reducedMotion, timezoneId: 'Asia/Tokyo' }); await wire(context, backend, seen);
  await context.addInitScript((s) => { try { if (!localStorage.getItem('mock-sb-session')) localStorage.setItem('mock-sb-session', s); } catch {} }, session);
  const page = await context.newPage(); watch(page, errors); await page.clock.setFixedTime(new Date(NOW));
  await page.goto(PAGE); await page.waitForSelector('.tabs');
  return { context, page };
}
const expected = (re) => { for (let i = errors.length - 1; i >= 0; i--) if (re.test(errors[i])) errors.splice(i, 1); };
const view = (page) => page.locator('main').innerText();
const goTab = async (page, k) => { await page.click(`button[data-tab="${k}"]`); await page.waitForSelector(`button[data-tab="${k}"][aria-current="page"]`); };
const clipped = (page) => page.evaluate(() => { const w = innerWidth; return [...document.querySelectorAll('body *')].filter((e) => { if (e.closest('dialog:not([open]), .toast')) return false; const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > w + 1 || r.left < -1); }).map((e) => `${e.tagName.toLowerCase()}.${e.className}`).slice(0, 5); });
// A whole-page picture. On a phone the window is stretched to the page's height first, so the fixed bar is drawn where it ends up: at the bottom.
const shot = async (page, name) => {
  if (!SHOTS) return;
  const size = page.viewportSize(); const tall = await page.evaluate(() => { scrollTo(0, 0); document.querySelector('.toast')?.remove(); return document.documentElement.scrollHeight; });
  if (size.width <= 800) await page.setViewportSize({ width: size.width, height: tall });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
  if (size.width <= 800) { await page.setViewportSize(size); await page.screenshot({ path: path.join(SHOTS, `${name}-screen.png`) }); }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const chips = (page) => page.locator('.fchip').evaluateAll((els) => els.map((e) => [e.dataset.v, e.textContent.replace(/\s+/g, ' ').trim(), e.getAttribute('aria-pressed')]));
const cards = (page) => page.locator('#reservations .rcard').evaluateAll((els) => els.map((e) => [e.dataset.res, e.querySelector('.site').textContent, e.querySelector('.rtitle').textContent, e.querySelector('.rwhen').textContent, e.querySelector('.rguest')?.textContent ?? null]));
const pick = async (page, k) => { await page.click(`.fchip[data-v="${k}"]`); await page.waitForSelector(`#reservations[data-shown="${k}"]`); };
const bars = (page, sel = '.mbar') => page.locator(`#month ${sel}`).evaluateAll((els) => els.map((e) => [e.dataset.kind, e.dataset.from, e.dataset.to, e.textContent, e.title]));
const TAB_KEYS = ['today', 'calendar', 'places', 'requests', 'earnings'];

try {
  // ---------------------------------------------------------------- 1. navigation: header tabs on a wide screen
  const b = new Backend(fixture()); const { context, page } = await open(b);
  {
    const nav = await page.evaluate(() => { const t = document.querySelector('.tabs'); const h = document.querySelector('header.top').getBoundingClientRect(); const r = t.getBoundingClientRect();
      return { keys: [...t.querySelectorAll('button')].map((x) => x.dataset.tab), labels: [...t.querySelectorAll('button')].map((x) => x.innerText.trim()), position: getComputedStyle(t).position, inHeader: r.top >= h.top && r.bottom <= h.bottom + 1,
        icons: [...t.querySelectorAll('button svg')].filter((x) => getComputedStyle(x).display !== 'none').length, current: t.querySelector('[aria-current=page]')?.dataset.tab }; });
    check(same(nav.keys, TAB_KEYS) && same(nav.labels, ['Today', 'Calendar', 'Listings', 'Inbox', 'Money']), `the tabs read Today, Calendar, Listings, Inbox, Money, with the same keys as before (${nav.labels.join(', ')})`);
    check(nav.position !== 'fixed' && nav.inHeader && nav.icons === 0, '1280 px: the tabs sit in the header as words, and there is no bottom bar');
    check(nav.current === 'today' && await page.locator('.tabs [data-tab=requests] .dot').count() === 1 && await page.locator('.tabs [data-tab=today] .dot').count() === 0, 'the current tab is marked, and a waiting request still puts a dot on the Inbox');
    check(await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('main')).paddingBottom)) === 60, '1280 px: the page keeps its usual bottom padding');
  }

  // ---------------------------------------------------------------- 2. Today: reservations by what is happening, counted in each property's own time zone
  {
    check((await page.locator('[data-today-date]').innerText()) === 'Wednesday, June 10', `Today shows the property's own date, not the browser's (${await page.locator('[data-today-date]').innerText()})`);
    check(same(await chips(page), [['arriving', 'Arriving soon 2', 'true'], ['hosting', 'Currently hosting 2', 'false'], ['checkout', 'Checking out 2', 'false'], ['upcoming', 'Upcoming 4', 'false'], ['requests', 'Requests 1', 'false']]), `the five chips carry their counts, and the first with anything in it is chosen (${JSON.stringify(await chips(page))})`);
    check(same(await cards(page), [['rA', 'Airbnb', 'Whole home', 'Jun 12 – Jun 15', 'Ana'], ['rF', 'Airbnb', 'Whole home', 'Jun 17 – Jun 19', 'Fay']]), `Arriving soon: bookings that start within 7 days, the 7th day included, each with site, space, dates and guest (${JSON.stringify(await cards(page))})`);
    check(await page.locator('#reservations .rcard .site').first().evaluate((e) => getComputedStyle(e, '::before').backgroundColor) === 'rgb(224, 71, 94)', "a reservation card carries its site's colour dot");
    await pick(page, 'hosting');
    check(same(await cards(page), [['rC', 'Airbnb', 'Guest room', 'Jun 10 – Jun 12', 'Cy'], ['rD', 'Swimply', 'Pool', 'Jun 10, 6–9:30 PM', null]]), `Currently hosting: now is inside the booking; a booking with no guest name shows none (${JSON.stringify(await cards(page))})`);
    await pick(page, 'checkout');
    check(same(await cards(page), [['rB', 'Vrbo', 'Whole home', 'Jun 8 – Jun 10', 'Ben'], ['rD', 'Swimply', 'Pool', 'Jun 10, 6–9:30 PM', null]]), `Checking out: a stay that ended at midnight this morning in Los Angeles counts as today there, and one ending on the 12th does not count as tomorrow (${JSON.stringify(await cards(page))})`);
    await pick(page, 'upcoming');
    check(same(await cards(page), [['rG', 'Vrbo', 'Loft', 'Jun 18 – Jun 21', 'Gus'], ['rE', 'Airbnb', 'Whole home', 'Jun 20 – Jun 23', 'Eve'], ['rI', 'Vrbo', 'Whole home', 'Jun 21 – Jun 24', 'Ian'], ['rJ', 'Airbnb', 'Whole home', 'Jul 3 – Jul 6', 'Jo']]), `Upcoming: later than 7 days; the New York stay is counted and dated in New York time, and a closed-by-host row is not a reservation (${JSON.stringify(await cards(page))})`);
    check(same((await chips(page)).map((c) => c[2]), ['false', 'false', 'false', 'true', 'false']) && await page.evaluate(() => document.activeElement?.dataset.v) === 'upcoming', 'the chosen chip is marked as pressed and keeps the keyboard focus');
    await pick(page, 'requests');
    const req = page.locator('#reservations .list .item');
    check(await req.count() === 1 && /Vrbo/.test(await req.innerText()) && /Jun 27 – Jun 29/.test(await req.innerText()) && /Lee/.test(await req.innerText()) && (await req.locator('[data-act=check]').innerText()) === 'Check again' && (await req.locator('[data-act=release]').innerText()) === 'Declined it', 'Requests: the open hold with its Check again and Declined it buttons; a released one is not listed');
    await shot(page, 'today-requests-1280');
    b.fn['booking-guard'] = async (body) => ({ body: { step: 'close_dates', message: 'Close Jun 27 to Jun 29 on Airbnb first.', hold_id: body.hold_id } });
    await req.locator('[data-act=check]').click(); await page.waitForSelector('#verdict');
    check(await page.locator('.tabs [aria-current=page]').getAttribute('data-tab') === 'requests' && JSON.parse(b.log.filter((l) => l.path === '/functions/v1/booking-guard').pop().body).hold_id === 'h1', 'Check again from Today asks about that hold and shows the answer under Requests, as before');
    await goTab(page, 'today');
    check(await page.locator('#reservations').getAttribute('data-shown') === 'requests', 'coming back to Today keeps the chip the host chose');
    await page.click('main a[data-tab=requests]'); await page.waitForSelector('button[data-tab=requests][aria-current=page]'); await goTab(page, 'today');
    // setup progress: 17 checks apply to this account and 5 are still open
    const prog = await page.evaluate(() => { const p = document.querySelector('.progress'); return { text: document.querySelector('[data-setup-progress]').textContent, now: p.getAttribute('aria-valuenow'), max: p.getAttribute('aria-valuemax'), width: p.firstElementChild.style.width, rows: document.querySelectorAll('.progress + .list .item').length }; });
    check(prog.text === '12 of 17 done' && prog.now === '12' && prog.max === '17' && prog.width === '71%' && prog.rows === 5, `setup progress counts the checks that apply and the ones done, and lists the 5 still open (${JSON.stringify(prog)})`);
    check(/No double bookings/.test(await view(page)) && await page.locator('[data-sync=error]').count() === 1 && await page.locator('[data-act=newreq]').count() >= 1 && await page.locator('[data-act=syncall]').count() === 1, 'Today keeps its greeting row, the double-booking card, the sync banner and both buttons');
    await page.click('.fchip[data-v="arriving"]'); await shot(page, 'today-1280');
  }

  // ---------------------------------------------------------------- 3. Calendar: one listing, one month, in the property's days
  {
    await goTab(page, 'calendar'); await page.waitForSelector('#month');
    const head = await page.evaluate(() => ({ month: document.querySelector('#month').dataset.month, title: document.querySelector('.mcal-title').textContent, space: document.querySelector('#calSpace').value,
      options: [...document.querySelectorAll('#calSpace option')].map((o) => o.textContent), groups: [...document.querySelectorAll('#calSpace optgroup')].map((o) => o.label),
      wds: [...document.querySelectorAll('.mcal .wds div')].map((d) => d.textContent), days: document.querySelectorAll('.mcal .md[data-day]').length, firstCol: document.querySelector('.mcal .md[data-day="2026-06-01"]').style.gridColumn,
      today: [...document.querySelectorAll('.mcal .md.t')].map((d) => [d.dataset.day, d.getAttribute('aria-current')]), prevOff: document.querySelector('[data-act=calprev]').disabled }));
    check(head.month === '2026-06' && head.title === 'June 2026' && head.space === 's1' && same(head.options, ['Whole home', 'Guest room', 'Pool', 'Garage shelves', 'Loft']) && same(head.groups, ['Maple House', 'Hudson Loft']), `the calendar opens on the first listing and this month, with every listing in the picker under its place (${JSON.stringify(head.options)})`);
    check(same(head.wds, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) && head.days === 30 && /^2\b/.test(head.firstCol), `a weekday header, 30 days, and June 1, 2026 under Monday (${head.firstCol})`);
    check(same(head.today, [['2026-06-10', 'date']]) && head.prevOff, `today is marked on June 10, the day it is in Los Angeles (${JSON.stringify(head.today)}); months already past cannot be opened`);
    // the three-night stay: Friday 12 and Saturday 13 in one row, Sunday 14 at the start of the next
    const stay = await bars(page, '.mbar[title="Airbnb: Jun 12 – Jun 15"]');
    check(same(stay.map((x) => x.slice(0, 4)), [['b', '2026-06-12', '2026-06-13', 'Airbnb'], ['b', '2026-06-14', '2026-06-14', 'Airbnb']]), `a three-night booking draws on the 12th, 13th and 14th, with the site's name (${JSON.stringify(stay)})`);
    const geo = await page.evaluate(() => { const box = (s) => document.querySelector(s).getBoundingClientRect(); const [a, c] = [...document.querySelectorAll('#month .mbar[title="Airbnb: Jun 12 – Jun 15"]')];
      const d12 = box('.md[data-day="2026-06-12"]'), d13 = box('.md[data-day="2026-06-13"]'), d14 = box('.md[data-day="2026-06-14"]'), d15 = box('.md[data-day="2026-06-15"]'); const ra = a.getBoundingClientRect(), rc = c.getBoundingClientRect();
      return { one: ra.left >= d12.left && ra.left < d12.left + 8 && ra.right > d13.left + 10 && ra.right <= d13.right + 1 && ra.top > d12.top && ra.bottom < d12.bottom, two: rc.left >= d14.left - 1 && rc.right <= d14.right && rc.right > d14.left + 10 && rc.right <= d15.left + 1 && rc.top > d14.top && rc.bottom < d14.bottom,
        starts: a.classList.contains('s') && !a.classList.contains('e'), ends: c.classList.contains('e') && !c.classList.contains('s'), color: getComputedStyle(a).backgroundColor }; });
    check(geo.one && geo.two && geo.starts && geo.ends, `the bar runs unbroken across the 12th and 13th and ends inside the 14th, leaving the 15th clear (${JSON.stringify(geo)})`);
    const tint = await page.evaluate(() => { const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); const rgb = (v) => { c.clearRect(0, 0, 1, 1); c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const of = (t) => rgb(getComputedStyle(document.querySelector(`#month .mbar[title^="${t}"]`)).backgroundColor); return { airbnb: of('Airbnb: Jun 12'), vrbo: of('Vrbo: Jun 8'), raw: rgb(getComputedStyle(document.documentElement).getPropertyValue('--s-airbnb')) }; });
    check(tint.airbnb[0] > 150 && tint.airbnb[0] > 2 * tint.airbnb[2] && Math.abs(tint.airbnb[0] - tint.raw[0] * 0.88) < 3 && tint.vrbo[2] > 150 && tint.vrbo[2] > 2 * tint.vrbo[0], `each bar is filled in its site's colour, a little deeper so the name reads on it (${JSON.stringify(tint)})`);
    const label = (d) => page.locator(`.mcal .md[data-day="${d}"]`).getAttribute('aria-label');
    check(await label('2026-06-12') === '2026-06-12: Airbnb' && await label('2026-06-14') === '2026-06-14: Airbnb' && await label('2026-06-15') === '2026-06-15: open', 'each day says what it holds, in the same words as the strip below');
    // a room's booking shows on the whole home, an owner block is hatched, a hold is dashed, a double booking is outlined
    check(same((await bars(page, '.mbar[title="Airbnb: Jun 10 – Jun 12"]')).map((x) => x.slice(0, 3)), [['b', '2026-06-10', '2026-06-11']]), "the guest room's booking also shows on the whole home it is inside");
    const kinds = await page.evaluate(() => { const one = (s) => { const e = document.querySelector(`#month ${s}`); const c = getComputedStyle(e); return { from: e.dataset.from, to: e.dataset.to, text: e.textContent, image: c.backgroundImage.slice(0, 25), outline: c.outlineStyle }; };
      return { block: one('.mbar.k'), hold: one('.mbar.h'), holds: document.querySelectorAll('#month .mbar.h').length, x: [...document.querySelectorAll('#month .md.x')].map((d) => d.dataset.day), xStyle: getComputedStyle(document.querySelector('#month .md.x')).outlineColor }; });
    check(kinds.block.from === '2026-06-25' && kinds.block.to === '2026-06-26' && kinds.block.text === 'Closed' && /^repeating-linear-gradient/.test(kinds.block.image) && kinds.block.outline === 'none', `dates the host closed are hatched and say Closed (${JSON.stringify(kinds.block)})`);
    check(kinds.hold.from === '2026-06-27' && kinds.hold.text === 'Request held' && kinds.hold.outline === 'dashed' && kinds.hold.image === 'none' && kinds.holds === 2, `held dates are dashed, say Request held, and cannot be mistaken for closed ones (${JSON.stringify(kinds.hold)})`);
    check(same(kinds.x, ['2026-06-21', '2026-06-22']) && kinds.xStyle === 'rgb(198, 40, 40)', `the two days booked twice are outlined in the error colour (${JSON.stringify(kinds.x)})`);
    check(await page.locator('#month .md').evaluateAll((els) => els.every((e) => !e.matches('button, a, [tabindex], [data-act]') && getComputedStyle(e).cursor === 'auto')), 'days are not clickable');
    await shot(page, 'calendar-1280');
    // the strip is still there, under its own heading
    check(await page.locator('h2', { hasText: 'All listings' }).count() === 1 && await page.locator('.cal .label').count() === 5 && await page.locator('.cal .d').count() === 5 * 28 && await page.locator('.cal .d.x').count() === 4, 'the all-listings strip is unchanged under “All listings”');
    // a parent's booking shows on the child; an unrelated listing does not get it
    await page.selectOption('#calSpace', 's2'); await page.waitForSelector('#month[data-space="s2"]');
    check((await bars(page, '.mbar[title="Airbnb: Jun 12 – Jun 15"]')).length === 2 && (await bars(page, '.mbar[title="Airbnb: Jun 10 – Jun 12"]')).length === 1 && await page.evaluate(() => document.activeElement?.id) === 'calSpace', "the whole home's booking shows on the room inside it, next to the room's own");
    await page.selectOption('#calSpace', 's3'); await page.waitForSelector('#month[data-space="s3"]');
    check(same((await bars(page)).map((x) => x.slice(0, 4)), [['p', '2026-06-10', '2026-06-10', 'Swimply 6–9:30 PM']]), `the pool shares nothing with the home: only its own booking by the hour, with its hours (${JSON.stringify(await bars(page))})`);
    await page.selectOption('#calSpace', 's4'); await page.waitForSelector('#month[data-space="s4"]');
    check(same((await bars(page)).map((x) => x.slice(1, 3)), [['2026-06-18', '2026-06-20']]) && await page.locator('#month .md.t').getAttribute('data-day') === '2026-06-10', `the New York loft is drawn in New York days (${JSON.stringify(await bars(page))})`);
    // month change
    await page.selectOption('#calSpace', 's1'); await page.waitForSelector('#month[data-space="s1"]');
    await page.click('[data-act=calnext]'); await page.waitForSelector('#month[data-month="2026-07"]');
    const july = await page.evaluate(() => ({ title: document.querySelector('.mcal-title').textContent, days: document.querySelectorAll('.mcal .md[data-day]').length, today: document.querySelectorAll('.mcal .md.t').length, first: document.querySelector('.mcal .md[data-day="2026-07-01"]').style.gridColumn, prevOff: document.querySelector('[data-act=calprev]').disabled, focus: document.activeElement?.dataset.act }));
    check(july.title === 'July 2026' && july.days === 31 && july.today === 0 && /^4\b/.test(july.first) && !july.prevOff && july.focus === 'calnext', `Next opens July 2026: 31 days from a Wednesday, no day marked as today (${JSON.stringify(july)})`);
    check(same((await bars(page)).map((x) => x.slice(0, 4)), [['b', '2026-07-03', '2026-07-04', 'Airbnb'], ['b', '2026-07-05', '2026-07-05', 'Airbnb']]), `July shows the July booking only (${JSON.stringify(await bars(page))})`);
    await page.click('[data-act=calnext]'); await page.waitForSelector('#month[data-month="2026-08"]'); await page.click('[data-act=caltoday]'); await page.waitForSelector('#month[data-month="2026-06"]');
    await page.click('[data-act=calnext]'); await page.click('[data-act=calprev]'); await page.waitForSelector('#month[data-month="2026-06"]');
    check(await page.locator('.mcal-title').innerText() === 'June 2026' && await page.locator('#month .md.t').count() === 1, 'Today and Previous both lead back to this month');
  }

  // ---------------------------------------------------------------- 4. Listings: each space is a card with one status line
  {
    await goTab(page, 'places');
    check((await page.locator('main h1').innerText()) === 'Listings' && same(await page.locator('main .place h2').allInnerTexts(), ['Maple House', 'Hudson Loft']) && (await page.locator('#place-p1 [data-place-address]').innerText()) === '1 Maple St, Los Angeles, CA 90001', 'the tab is headed Listings, with each place and its address above its cards');
    const status = await page.locator('.lcard').evaluateAll((els) => els.map((e) => [e.id, e.querySelector('h3').textContent, e.querySelector('.lstatus').dataset.status, e.querySelector('.lstatus').innerText.replace(/\s*\n\s*/g, ' | ')]));
    check(same(status, [['space-s1', 'Whole home', 'listed', 'Listed on Airbnb and Vrbo'], ['space-s2', 'Guest room', 'listed', 'Listed on Airbnb, Booking.com and Expedia'], ['space-s3', 'Pool', 'attention', 'Calendar needs attention | Listed on Swimply'], ['space-s5', 'Garage shelves', 'unlisted', 'Not listed yet'], ['space-s4', 'Loft', 'listed', 'Listed on Vrbo']]), `each card says where it is listed, that it is not listed yet, or that a calendar needs attention (${JSON.stringify(status.map((x) => x[3]))})`);
    const kept = await page.locator('.lcard').evaluateAll((els) => els.every((e) => ['addsite', 'editspace', 'delspace'].every((a) => e.querySelectorAll(`[data-act=${a}]`).length === 1) && e.querySelectorAll('[data-act=listspace]').length === 0 /* "Write a listing" moved into "Edit listing" */ && e.querySelector('.thumb svg') && e.classList.contains('step')));
    check(kept && await page.locator('#place-p1 [data-act=addspace], #place-p1 [data-act=editplace], #place-p1 [data-act=delplace], #place-p1 a[data-earn]').count() === 4 && await page.locator('[data-act=addplace]').count() === 1 && await page.locator('form[data-form=import]').count() === 7, 'every card keeps its buttons and its calendar connections; every place keeps its own');
    check(/inside “Whole home”/.test(await page.locator('#space-s2').innerText()) && /Instant: Airbnb/.test(await page.locator('#space-s1').innerText()), 'a card still says what a room is inside and which site books instantly');
    await shot(page, 'listings-1280');
    await goTab(page, 'earnings'); check(await page.locator('main .blank svg.art').count() === 1 && /No finished stays with a known payout yet\./.test(await view(page)) && /How Everyspace gets paid/.test(await view(page)), 'Earnings with nothing in it shows a small drawing and its sentence; the fee box is untouched');
    let words = ''; for (const k of TAB_KEYS) { await goTab(page, k); words += await view(page); }
    check(!/!|automatic/i.test(words) && !/undefined|NaN|\bnull\b/.test(words), 'no exclamation marks, no “automatically”, and no “undefined”, “NaN” or “null” on any tab');
    await context.close();
  }

  // ---------------------------------------------------------------- 5. phone: the tabs become a bottom bar
  {
    const b2 = new Backend(fixture()); const ph = await open(b2, { viewport: { width: 390, height: 844 } }); const p = ph.page;
    const bar = await p.evaluate(() => { const t = document.querySelector('.tabs'); const r = t.getBoundingClientRect(); const cs = getComputedStyle(t); const h = document.querySelector('header.top').getBoundingClientRect();
      const btn = [...t.querySelectorAll('button')].map((x) => { const q = x.getBoundingClientRect(); const s = x.querySelector('svg').getBoundingClientRect(); const l = x.querySelector('span').getBoundingClientRect(); return { w: Math.round(q.width), h: Math.round(q.height), icon: s.width > 0 && s.height > 0, above: s.bottom <= l.top + 1, label: x.innerText.trim() }; });
      const cur = t.querySelector('[aria-current=page]'); const other = t.querySelector('button:not([aria-current])');
      return { position: cs.position, left: r.left, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight, height: r.height, belowHeader: r.top > h.bottom, headerHeight: Math.round(h.height), btn, safe: cs.paddingBottom,
        current: cur.dataset.tab, curColor: getComputedStyle(cur).color, otherColor: getComputedStyle(other).color, curPill: getComputedStyle(cur.querySelector('svg')).backgroundColor, otherPill: getComputedStyle(other.querySelector('svg')).backgroundColor,
        pad: parseFloat(getComputedStyle(document.querySelector('main')).paddingBottom) }; });
    check(bar.position === 'fixed' && bar.left === 0 && bar.right === bar.vw && Math.abs(bar.bottom - bar.vh) < 1 && bar.belowHeader, `390 px: the tabs are a bar fixed along the bottom, out of the header (${JSON.stringify({ bottom: bar.bottom, vh: bar.vh, header: bar.headerHeight })})`);
    check(bar.btn.length === 5 && bar.btn.every((x) => x.h >= 44 && x.w >= 44 && x.icon && x.above) && same(bar.btn.map((x) => x.label), ['Today', 'Calendar', 'Listings', 'Inbox', 'Money']), `each of its five buttons is at least 44 px with a drawn icon above its label (${JSON.stringify(bar.btn.map((x) => [x.w, x.h]))})`);
    check(bar.current === 'today' && bar.curColor !== bar.otherColor && bar.curPill !== bar.otherPill && bar.curColor === 'rgb(15, 118, 110)', `the current tab is marked in the Everyspace colour (${bar.curColor})`);
    check(bar.pad >= bar.height + 16 && parseFloat(bar.safe) >= 4, `the page leaves room under its last line for the bar (${bar.pad} px for a ${Math.round(bar.height)} px bar)`);
    check(await p.evaluate(() => /viewport-fit=cover/.test(document.querySelector('meta[name=viewport]').content)) && await p.evaluate(() => [...document.styleSheets[0].cssRules].some((r) => r.cssText.includes('.tabs') && r.cssText.includes('safe-area-inset-bottom'))), "the bar's bottom padding follows the phone's safe area");
    for (const k of TAB_KEYS) {
      await goTab(p, k);
      const hidden = await p.evaluate(() => { scrollTo(0, document.documentElement.scrollHeight); const top = document.querySelector('.tabs').getBoundingClientRect().top; const last = [...document.querySelectorAll('main .wrap > *')].filter((e) => e.getBoundingClientRect().height > 0).pop().getBoundingClientRect(); return Math.round(last.bottom - top); });
      check(hidden <= 0, `390 px ${k}: scrolled to the end, nothing sits behind the bar (${hidden})`);
      check(await hscroll(p) <= 0 && (await clipped(p)).length === 0, `390 px ${k}: no horizontal scroll, nothing off the screen ${JSON.stringify(await clipped(p))}`);
      const small = await p.evaluate(() => [...document.querySelectorAll('main button, main a[data-tab], .tabs button, .who button')].filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(); return { t: (e.textContent || '').trim().slice(0, 20), h: Math.round(r.height), w: Math.round(r.width) }; }).filter((x) => x.h < 30 || x.w < 30));
      check(small.length === 0, `390 px ${k}: every button is at least 30 px${small.length ? ' ' + JSON.stringify(small) : ''}`);
      if (['today', 'calendar', 'places'].includes(k)) await shot(p, `${k === 'places' ? 'listings' : k}-390`);
    }
    await goTab(p, 'calendar');
    check(same((await bars(p, '.mbar[title="Airbnb: Jun 12 – Jun 15"]')).map((x) => x.slice(1, 3)), [['2026-06-12', '2026-06-13'], ['2026-06-14', '2026-06-14']]) && await p.locator('.cal .d').count() === 5 * 14, '390 px: the month grid draws the same days, above a 14-day strip');
    // a finished step draws a check; the note stays clear of the bar
    await goTab(p, 'places'); await p.click('#place-p1 [data-act=addspace]'); await p.fill('dialog input[name=title]', 'Driveway'); await p.click('dialog button[type=submit]');
    await p.waitForSelector('.toast.done svg');
    const fl = await p.evaluate(() => { const t = document.querySelector('.toast'); const r = t.getBoundingClientRect(); return { text: t.textContent, anim: getComputedStyle(t).animationName, tick: getComputedStyle(t.querySelector('svg path')).animationName, clear: r.bottom <= document.querySelector('.tabs').getBoundingClientRect().top }; });
    check(/^Space added\. Now add the sites it's listed on\.$/.test(fl.text) && fl.anim === 'toast-in' && fl.tick === 'toast-tick' && fl.clear, `adding a space ends with the usual note and a small drawn check, above the bar (${JSON.stringify(fl)})`);
    await p.evaluate(() => document.querySelector('.toast')?.remove());
    b2.fn['calendar-sync'] = async () => ({ body: { synced: 0, skipped: 0, results: [] } });
    await goTab(p, 'today'); await p.click('[data-act=syncall]'); await p.waitForSelector('.toast');
    check(await p.locator('.toast.done').count() === 0 && await p.locator('.toast svg').count() === 0, 'a note that is not a finished step has no check');
    await ph.context.close();
  }

  // ---------------------------------------------------------------- 6. 320 px, and dark
  {
    const small = await open(new Backend(fixture()), { viewport: { width: 320, height: 640 } });
    for (const k of TAB_KEYS) { await goTab(small.page, k); const off = await clipped(small.page); check(await hscroll(small.page) <= 0 && off.length === 0, `320 px ${k}: no horizontal scroll, nothing off the screen ${JSON.stringify(off)}`); }
    await goTab(small.page, 'calendar'); await small.page.click('[data-act=calnext]'); await small.page.waitForSelector('#month[data-month="2026-07"]');
    check(await hscroll(small.page) <= 0 && await small.page.evaluate(() => { const g = document.querySelector('.mcal').getBoundingClientRect(); return [...document.querySelectorAll('.mcal .md, .mbar')].every((e) => { const r = e.getBoundingClientRect(); return r.left >= g.left - 1 && r.right <= g.right + 1; }); }), '320 px: every day and bar of the month stays inside the grid');
    await shot(small.page, 'calendar-320');
    await small.context.close();
    const dark = await open(new Backend(fixture()), { scheme: 'dark' }); const d = dark.page;
    const dk = await d.evaluate(() => { const c = (s, p = 'backgroundColor') => getComputedStyle(document.querySelector(s))[p]; return { body: c('body'), card: c('.rcard'), ink: c('.rcard .rtitle', 'color'), chip: c('.fchip[aria-pressed=true]', 'color') }; });
    check(dk.body === 'rgb(11, 16, 22)' && dk.card === 'rgb(18, 26, 35)' && dk.ink === 'rgb(238, 243, 246)' && dk.chip === 'rgb(45, 212, 191)', `dark: the reservation cards and chips use the dark surfaces and inks (${JSON.stringify(dk)})`);
    await shot(d, 'today-1280-dark');
    await goTab(d, 'calendar');
    const dc = await d.evaluate(() => { const c = (s, p = 'backgroundColor') => getComputedStyle(document.querySelector(s))[p]; return { grid: c('.mcal'), today: c('.mcal .md.t .n'), x: c('.mcal .md.x', 'outlineColor'), num: c('.mcal .md:not(.t):not(.past) .n', 'color') }; });
    check(dc.grid === 'rgb(18, 26, 35)' && dc.today === 'rgb(45, 212, 191)' && dc.x === 'rgb(248, 113, 113)' && dc.num === 'rgb(195, 206, 215)', `dark: the month grid follows the dark theme (${JSON.stringify(dc)})`);
    await shot(d, 'calendar-1280-dark');
    await goTab(d, 'places'); check(await d.evaluate(() => getComputedStyle(document.querySelector('.lcard')).backgroundColor) === 'rgb(18, 26, 35)', 'dark: listing cards use the dark surface'); await shot(d, 'listings-1280-dark');
    await dark.context.close();
    const dph = await open(new Backend(fixture()), { viewport: { width: 390, height: 844 }, scheme: 'dark' });
    check(await dph.page.evaluate(() => getComputedStyle(document.querySelector('.tabs')).backgroundColor) === 'rgb(18, 26, 35)', 'dark: the bottom bar uses the dark surface'); await shot(dph.page, 'today-390-dark');
    await dph.context.close();
  }

  // ---------------------------------------------------------------- 7. an empty account: friendly, and honest about there being nothing
  {
    const be = new Backend(empty()); const em = await open(be); const p = em.page;
    check(same((await chips(p)).map((c) => c[1]), ['Arriving soon 0', 'Currently hosting 0', 'Checking out 0', 'Upcoming 0', 'Requests 0']) && (await chips(p))[0][2] === 'true', 'empty account: every chip counts zero and the first is chosen');
    check(await p.locator('[data-res-empty] svg.art').count() === 1 && /No reservations yet/.test(await p.locator('[data-res-empty]').innerText()), 'with no reservations at all Today shows a small drawing and says so');
    const said = []; for (const k of ['arriving', 'hosting', 'checkout', 'upcoming', 'requests']) { await pick(p, k); said.push(await p.locator('[data-res-empty] p').innerText()); }
    check(same(said, ['No one is arriving in the next 7 days.', 'No one is staying right now.', 'No one is checking out today or tomorrow.', 'Nothing is booked further ahead yet.', 'No requests are waiting right now.']), `each chip's empty state is one plain sentence (${JSON.stringify(said)})`);
    check((await p.locator('[data-setup-progress]').innerText()) === '0 of 1 done' && await p.locator('.progress').getAttribute('aria-valuemax') === '1', 'setup progress starts at 0 of 1: adding a place');
    await pick(p, 'arriving'); await shot(p, 'today-empty-1280');
    await goTab(p, 'calendar'); check(await p.locator('main .blank svg.art').count() === 1 && await p.locator('#month').count() === 0 && (await p.locator('main [data-tab=places]').innerText()) === 'Go to Listings', 'empty account: Calendar shows a drawing and a button to Listings, no grid');
    // Adding a place is now the "Add a property" panel; its lookup is replaced by a stand-in that finds nothing (the page's test seam), so nothing outside is asked.
    await p.evaluate(() => { window.EVERYSPACE_FLAGS = { ...(window.EVERYSPACE_FLAGS ?? {}), scanProperty: async (address) => ({ ok: false, needsUnit: null, address, parts: {}, type: null, facts: [], ideas: [] }) }; });
    await goTab(p, 'places'); await p.waitForSelector('[data-add-slot] .ap input[name=address]');
    check(await p.locator('main svg.art').count() === 1 && (await p.locator('main h1').innerText()) === 'Listings' && await p.locator('[data-add-slot] .ap').count() === 1, 'empty account: Listings shows a drawing beside the add-a-place panel');
    await shot(p, 'listings-empty-1280');
    await p.fill('[data-add-slot] input[name=address]', '12 Elm St'); await p.click('[data-add-slot] [data-ap=scan]'); await p.locator('[data-add-slot] [data-kind=pool]').check(); await p.click('[data-add-slot] [data-ap=add]'); await p.waitForSelector('.toast.done svg');
    check(/^Property added with 1 space\./.test(await p.locator('.toast').textContent()) && (await p.locator('.lcard .lstatus').innerText()) === 'Not listed yet', 'adding the first place ends with the check, and its space shows as a card that is not listed yet');
    await goTab(p, 'today'); check((await p.locator('[data-setup-progress]').innerText()) === '1 of 2 done', 'setup progress moves to 1 of 2 once the place exists');
    await em.context.close();
    // reduced motion: the same note, with no movement
    const still = await open(new Backend(fixture()), { reducedMotion: 'reduce' });
    await goTab(still.page, 'places'); await still.page.click('#place-p1 [data-act=addspace]'); await still.page.fill('dialog input[name=title]', 'Driveway'); await still.page.click('dialog button[type=submit]'); await still.page.waitForSelector('.toast.done svg');
    const rm = await still.page.evaluate(() => { const t = document.querySelector('.toast'); const path = getComputedStyle(t.querySelector('svg path')); return { anim: getComputedStyle(t).animationName, tick: path.animationName, offset: path.strokeDashoffset }; });
    await goTab(still.page, 'today');
    const rm2 = await still.page.evaluate(() => ({ chip: getComputedStyle(document.querySelector('.fchip')).transitionProperty, bar: getComputedStyle(document.querySelector('.progress > i')).transitionProperty }));
    check(rm.anim === 'none' && rm.tick === 'none' && parseFloat(rm.offset) === 0 && rm2.chip === 'none' && rm2.bar === 'none', `with reduced motion the check is simply shown and nothing animates (${JSON.stringify({ ...rm, ...rm2 })})`);
    await still.context.close();
  }

  // ---------------------------------------------------------------- 8. a long list is cut with a pointer to the calendar; names are text; the page works without its helper modules
  {
    const many = fixture(); const evil = '<img src=x onerror="window.__xss=1">';
    many.spaces[0].title = evil; many.properties[0].title = evil; many.reservations[3].guest_name = evil;
    many.reservations.push(...Array.from({ length: 15 }, (_, i) => booking(`m${i}`, 's3', 'swimply', la(`2026-08-${String(i + 1).padStart(2, '0')}`, '10:00'), la(`2026-08-${String(i + 1).padStart(2, '0')}`, '12:00'), null, { all_day: false })));
    const bm = new Backend(many); const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Tokyo' }); await wire(context, bm, seen);
    await context.addInitScript((s) => { try { localStorage.setItem('mock-sb-session', s); } catch {} }, session);
    const p = await context.newPage(); const own = []; watch(p, own); await p.clock.setFixedTime(new Date(NOW));
    const downloads = await blockHostHelpers(p);
    await p.goto(PAGE); await p.waitForSelector('.tabs'); await p.evaluate(() => loadMods());
    check(same((await chips(p)).map((c) => c[1]), ['Arriving soon 2', 'Currently hosting 2', 'Checking out 2', 'Upcoming 19', 'Requests 1']) && await p.locator('#assistant').count() === 0, 'without the helper modules Today still loads and counts; only the Assistant is missing');
    await pick(p, 'upcoming');
    check(await p.locator('#reservations .rcard').count() === 12 && /^Showing the first 12 of 19\. The rest are on the Calendar\.$/.test(await p.locator('[data-res-more]').innerText()) && await p.locator('[data-res-more] a[data-tab=calendar]').count() === 1, 'a long list shows its first 12 and says how many there are, with a link to the Calendar');
    await p.click('.fchip[data-v="arriving"]');
    let html = await p.locator('main').innerHTML(); for (const k of ['calendar', 'places']) { await goTab(p, k); html += await p.locator('main').innerHTML(); }
    check(await p.evaluate(() => window.__xss) === undefined && !/<img src=x/.test(html) && (html.match(/&lt;img src=x/g) ?? []).length >= 6, 'names typed by a host or read from a calendar are shown as text in cards, the picker, the grid and the listings');
    await goTab(p, 'calendar'); await p.selectOption('#calSpace', 's3'); await p.click('[data-act=calnext]'); await p.click('[data-act=calnext]'); await p.waitForSelector('#month[data-month="2026-08"]');
    check((await bars(p, '.mbar.p')).length === 15 && await p.locator('#month .md.x').count() === 0, 'the month grid works without the helper modules too');
    check(downloads.allFailed() && own.every((e) => !e.startsWith('pageerror:') && /Failed to load resource|ERR_FAILED|core\//.test(e)),
      'only the intended helper downloads failed: ' + JSON.stringify({ failed: downloads.failed, errors: own }));
    await context.close();
  }

  check(errors.length === 0, `zero console errors and unhandled rejections${errors.length ? ': ' + errors.join(' | ') : ''}`);
  const unmocked = [...seen.other, ...Backend.all.flatMap((x) => x.unmocked)];
  check(unmocked.length === 0, `zero unmocked requests${unmocked.length ? ': ' + [...new Set(unmocked)].join(' | ') : ''}`);
  check(seen.supabase > 0, `backend requests were intercepted (${seen.supabase})`);
} catch (e) { check(false, 'test crashed: ' + e.stack); }
finally { await browser.close(); server.close(); }
if (failures.length) { console.error(`\n${failures.length} failure(s)`); process.exit(1); }
console.log('\nall host familiar-structure e2e checks passed');
