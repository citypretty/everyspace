// Host Console: adding a listing, editing it, and "Where to list it" e2e with a fully mocked backend. Never touches a real Supabase
// project: every request to *.supabase.co is answered by the in-test Backend below, and anything unknown is aborted and fails the run.
// Covers: the one "Add listing" button (header on wide screens, raised middle button of the bottom bar on phones, on every tab), the
// "What are you adding?" chooser (none with no places), the add-a-listing form, the three-part listing editor (basics to the account,
// details kept in this browser, each site's web address by id), the paste helper and its price rule, the "Where to list it" card after
// adding a property or a listing, focus returning to the control that opened a dialog, 320 px, dark, and what happens without the helper modules.
// The address lookup is a stand-in inside the test page (FAKE_SCAN below), the same seam tests/host-places.e2e.mjs uses.
// Run: node tests/host-listings.e2e.mjs   (HOST_SHOTS=<dir> also saves pictures)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockHostHelpers, browserName, launchBrowser } from './support/browser.mjs';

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
function watch(page, errors) {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e));
}
const hscroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const failures = []; const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures.push(msg); };
// ======================================================================= end shared harness

const now = Date.now(); const iso = (ms) => new Date(ms).toISOString();
const empty = () => ({ profiles: [{ id: U, full_name: 'Test Host' }], properties: [], spaces: [], channel_listings: [], calendar_imports: [], calendar_feeds: [], reservations: [], booking_holds: [], booking_alerts: [], conflicts: [], earnings_ledger: [] });
// Two places. Maple House has a whole home on Airbnb, Vrbo and Booking.com, a garage on Neighbor and a pool on no site. North field has no street address.
const MAPLE = '1 Maple St, Los Angeles, CA 90001';
const places = () => ({ ...empty(),
  properties: [
    { id: 'p1', title: 'Maple House', address: '1 Maple St', city: 'Los Angeles', state: 'CA', postal_code: '90001', timezone: 'America/Los_Angeles', created_at: iso(now - 9e9) },
    { id: 'p2', title: 'North field', address: null, city: null, state: 'CA', postal_code: null, timezone: 'America/Los_Angeles', created_at: iso(now - 8e9) }],
  spaces: [
    { id: 's1', property_id: 'p1', parent_space_id: null, category: 'entire_home', title: 'Whole home', quantity: 1, created_at: iso(now - 8e9) },
    { id: 's2', property_id: 'p1', parent_space_id: null, category: 'garage', title: 'Garage', quantity: 1, created_at: iso(now - 7e9) },
    { id: 's3', property_id: 'p1', parent_space_id: null, category: 'pool', title: 'Pool', quantity: 1, created_at: iso(now - 6e9) },
    { id: 's4', property_id: 'p2', parent_space_id: null, category: 'backyard', title: 'Meadow', quantity: 1, created_at: iso(now - 5e9) }],
  channel_listings: [
    { id: 'l1', space_id: 's1', channel: 'airbnb', status: 'live', booking_mode: 'instant', url: 'https://www.airbnb.com/rooms/1', created_at: iso(now - 5e9) },
    { id: 'l2', space_id: 's1', channel: 'vrbo', status: 'live', booking_mode: 'request', url: null, created_at: iso(now - 4e9) },
    { id: 'l3', space_id: 's1', channel: 'booking_com', status: 'live', booking_mode: 'request', url: 'javascript:alert(1)', created_at: iso(now - 3e9) },
    { id: 'l4', space_id: 's2', channel: 'neighbor', status: 'live', booking_mode: 'request', url: null, created_at: iso(now - 3e9) },
    { id: 'l5', space_id: 's4', channel: 'airbnb', status: 'live', booking_mode: 'request', url: null, created_at: iso(now - 3e9) }],
  calendar_imports: [{ id: 'i1', space_id: 's1', channel: 'airbnb', url: 'https://www.airbnb.com/calendar/ical/1.ics?s=SECRET', last_synced_at: iso(now - 600000), last_status: 'ok', last_error: null, event_count: 2 }],
  calendar_feeds: [{ id: 'f1', space_id: 's1', for_channel: 'airbnb', token: 'a'.repeat(64), last_fetched_at: iso(now - 1e6) }, { id: 'f2', space_id: 's1', for_channel: 'vrbo', token: 'b'.repeat(64), last_fetched_at: null }] });
const onePlace = () => { const d = places(); d.properties.pop(); d.spaces.pop(); d.channel_listings.pop(); return d; };

// The lookup is replaced by this fake in every test page (window.EVERYSPACE_FLAGS.scanProperty, the page's own test seam), so no
// test here looks up a real address. window.__scan records the calls; __scan.hold() makes the next answers wait for __scan.release().
const FAKE_SCAN = () => {
  const split = (t) => { const m = /^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\b,?\s*(\d{5})?\s*$/.exec(t); return m ? { street: m[1].trim(), city: m[2].trim(), state: m[3].toUpperCase(), zip: m[4] ?? null } : { street: t, city: null, state: null, zip: null }; };
  const X = window.__scan = { calls: [], gate: null, release: () => {} };
  X.hold = () => { X.gate = new Promise((r) => { X.release = () => { X.gate = null; r(); }; }); };
  const idea = (key, label, easy, lowCents, highCents) => ({ key, label, basis: easy ? 'existing' : 'permit', easy, lowCents, highCents, why: '' });
  const fact = (key, label, text) => ({ key, label, value: null, unit: null, text, tag: 'record', source: 'test' });
  const HOUSE = [idea('entire_home', 'Whole home', true, 2400000, 5200000), idea('private_room', 'Private room', true, 434400, 1218000), idea('pool', 'Pool by the hour', true, 400000, 1250000),
    idea('parking_spot', 'Driveway parking', true, 60000, 180000), idea('adu', 'Guest house', false, 1800000, 3600000)];
  const COCHRAN = [idea('backyard', 'Backyard', true, 249700, 700100), idea('private_room', 'Private room', true, 434400, 1218000), idea('parking_spot', 'Driveway parking', true, 60000, 180000),
    idea('garden_plot', 'Garden bed space', false, 11500, 32200), idea('pool', 'Pool', true, null, 5)];
  const EVIL = [idea('pool', '<b>Pool</b><img src=x onerror=window.__x=2>', true, 400000, 1250000), idea('backyard', 'Backyard', true, 249700, 700100), idea('parking_spot', 'Driveway parking', true, 60000, 180000)];
  window.EVERYSPACE_FLAGS = { ...(window.EVERYSPACE_FLAGS ?? {}), connectAfter: false, scanProperty: async (address, opts = {}) => {
    X.calls.push({ address, picked: opts.picked ?? null, unit: opts.unit ?? null });
    opts.onProgress?.({ key: 'address', label: 'Finding the address', done: false });
    if (X.gate) await X.gate;
    opts.onProgress?.({ key: 'address', label: 'Finding the address', done: true });
    if (/nowhere/i.test(address)) return { ok: false, needsUnit: null, address, parts: split(address), type: null, facts: [], ideas: [] };
    const evil = address.includes('<');
    return { ok: true, needsUnit: null, address, parts: split(address), type: 'house',
      facts: [fact('lot_area_sqft', 'Lot size', evil ? '<i>6,200</i> sq ft<img src=x onerror=window.__x=3>' : '6,200 sq ft'), fact('bedrooms', 'Bedrooms', '3')],
      ideas: evil ? EVIL : /cochran/i.test(address) ? COCHRAN : HOUSE };
  } };
};

const { server, base } = await startServer();
const PAGE = `${base}/everyspace/host/`;
const errors = [];
const seen = { supabase: 0, other: [], blockCdn: false, county: [], lookup: null, suggest: () => [], candidates: () => [] };
const browser = await launchBrowser();
const session = JSON.stringify({ access_token: 'mock-token', refresh_token: 'r', user: { id: U, email: EMAIL } });
async function open(backend, { viewport = { width: 1280, height: 900 }, scheme = 'light', reducedMotion = 'no-preference', fake = true, noHelpers = false, own = null } = {}) {
  const context = await browser.newContext({ viewport, colorScheme: scheme, reducedMotion }); await wire(context, backend, seen);
  if (fake) await context.addInitScript(FAKE_SCAN);
  await context.addInitScript((s) => { try { if (!localStorage.getItem('mock-sb-session')) localStorage.setItem('mock-sb-session', s); } catch {} }, session);
  const page = await context.newPage(); watch(page, own ?? errors);
  const downloads = noHelpers ? await blockHostHelpers(page) : null;
  await page.goto(PAGE); await page.waitForSelector('.tabs');
  if (noHelpers) await page.evaluate(() => loadMods());
  else await page.waitForFunction(() => typeof MODS !== 'undefined' && MODS.kit && MODS.caps);
  return { context, page, downloads };
}
const SHOTS = process.env.HOST_SHOTS; if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
// A picture of what is on the screen (the bottom bar and an open dialog are drawn where a person sees them).
const shot = async (page, name) => { if (!SHOTS) return; await page.evaluate(() => document.querySelector('.toast')?.remove()); await page.screenshot({ path: path.join(SHOTS, `${name}-${page.viewportSize().width}.png`) }); };
const TAB_KEYS = ['today', 'calendar', 'places', 'requests', 'earnings'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const goTab = async (page, k) => { await page.click(`button[data-tab="${k}"]`); await page.waitForSelector(`button[data-tab="${k}"][aria-current="page"]`); };
const posts = (b, table) => b.log.filter((l) => l.method === 'POST' && l.path === `/rest/v1/${table}`).map((l) => JSON.parse(l.body));
const patches = (b, table) => b.log.filter((l) => l.method === 'PATCH' && l.path === `/rest/v1/${table}`).map((l) => ({ query: l.query, body: JSON.parse(l.body) }));
const closed = async (page) => { await page.waitForSelector('dialog:not([open])', { state: 'attached' }); await page.evaluate(() => new Promise((r) => setTimeout(r, 60))); };
const noToast = (page) => page.evaluate(() => document.querySelector('.toast')?.remove());
const focusIs = (page) => page.evaluate(() => { const a = document.activeElement; return a ? [a.dataset.act ?? null, a.dataset.from ?? a.dataset.id ?? null] : null; });
const dialogFits = (page) => page.evaluate(() => { const d = document.querySelector('dialog[open]'); const r = d.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 && d.scrollWidth <= d.clientWidth && document.documentElement.scrollWidth <= document.documentElement.clientWidth; });
// buttons, links and big choices a person can see inside `scope` that are smaller than 30 px either way
const small = (page, scope) => page.evaluate((sel) => [...document.querySelectorAll(`${sel} button, ${sel} a.btn, ${sel} label.kind`)].filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(); return [e.textContent.trim().slice(0, 24), Math.round(r.width), Math.round(r.height)]; }).filter((x) => x[1] < 30 || x[2] < 30), scope);
const draft = (page, id) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), `everyspace.listing.${id}`);
const saved = (page, name, text) => page.waitForFunction(([n, t]) => document.querySelector(`dialog [data-saved="${n}"]`)?.textContent === t, [name, text]);
const openEditor = async (page, id) => { await page.click(`#space-${id} [data-act=editspace]`); await page.waitForSelector(`dialog[open] [data-editor="${id}"]`); };
const BANNED = /automatic|posts for you|we post|!/i;

try {
  // ---------------------------------------------------------------- 1. one button to add, on every tab, at 1280 px and 390 px
  {
    const b = new Backend(places()); const { context, page } = await open(b);
    for (const k of TAB_KEYS) {
      await goTab(page, k);
      const a = await page.evaluate(() => { const all = [...document.querySelectorAll('header [data-act=addlisting]')]; const e = all[0]; const r = e.getBoundingClientRect(); const h = document.querySelector('header.top').getBoundingClientRect(); const cs = getComputedStyle(e);
        return { n: all.length, text: e.innerText.trim(), name: e.getAttribute('aria-label'), w: Math.round(r.width), h: Math.round(r.height), inHeader: r.top >= h.top && r.bottom <= h.bottom + 1 && r.left >= 0 && r.right <= innerWidth, position: cs.position, bg: cs.backgroundColor, icon: Boolean(e.querySelector('svg')) }; });
      check(a.n === 1 && a.text === 'Add listing' && a.name === 'Add listing' && a.inHeader && a.position !== 'fixed' && a.h >= 44 && a.w >= 44 && a.icon && a.bg === 'rgb(15, 118, 110)', `1280 px ${k}: “Add listing” is in the header, a primary button at least 44 px tall (${JSON.stringify([a.w, a.h, a.text])})`);
    }
    check(same(await page.locator('.tabs button').evaluateAll((els) => els.map((x) => x.dataset.tab)), TAB_KEYS) && await hscroll(page) <= 0, '1280 px: the five tabs are as they were, and nothing scrolls sideways');
    await goTab(page, 'today'); await shot(page, 'add-button-today');
    await goTab(page, 'places');
    const main = await page.evaluate(() => { const e = document.querySelector('main .section-title [data-act=addlisting]'); return { text: e?.innerText.trim(), primary: e?.classList.contains('primary'), first: e?.parentElement.firstElementChild === e, addplace: document.querySelectorAll('[data-act=addplace]').length, placeIsPrimary: document.querySelector('[data-act=addplace]').classList.contains('primary') }; });
    check(main.text === 'Add listing' && main.primary && main.first && main.addplace === 1 && !main.placeIsPrimary, `Listings: “Add listing” is the main button; “Add a place” is still there, beside it (${JSON.stringify(main)})`);
    check(await page.locator('#wherelist').count() === 0, 'an account that has just been opened shows no “Where to list it” card, even with a space on no site');
    // keyboard: the button can be reached and pressed without a mouse
    await page.locator('header [data-act=addlisting]').focus(); await page.keyboard.press('Enter'); await page.waitForSelector('dialog[open] [data-act=addlisting-property]');
    check((await focusIs(page))[0] === 'addlisting-property', 'pressing Enter on the button opens the chooser with its first choice focused');
    await page.keyboard.press('Escape'); await closed(page);
    check(same(await focusIs(page), ['addlisting', 'top']), 'Escape closes the chooser and the focus is back on the button that opened it');
    await context.close();

    for (const width of [390, 320]) {
      const ph = await open(new Backend(places()), { viewport: { width, height: width === 390 ? 844 : 640 } }); const p = ph.page;
      for (const k of TAB_KEYS) {
        await goTab(p, k);
        const a = await p.evaluate(() => { const all = [...document.querySelectorAll('header [data-act=addlisting]')]; const e = all[0]; const r = e.getBoundingClientRect(); const bar = document.querySelector('.tabs').getBoundingClientRect(); const c = e.querySelector('i').getBoundingClientRect();
          const tabs = [...document.querySelectorAll('.tabs button')].map((x) => x.getBoundingClientRect()); const label = [...e.querySelectorAll('span')].filter((x) => x.offsetParent).map((x) => x.textContent);
          return { n: all.length, vw: innerWidth, position: getComputedStyle(e).position, w: Math.round(r.width), h: Math.round(r.height), cx: Math.round(r.left + r.width / 2), left: tabs.filter((t) => t.right <= r.left + 1).length, right: tabs.filter((t) => t.left >= r.right - 1).length,
            overlap: tabs.some((t) => t.left < r.right - 1 && t.right > r.left + 1), bottomIn: r.bottom <= bar.bottom && r.bottom > bar.top, raised: Math.round(bar.top - r.top), circle: [Math.round(c.width), Math.round(c.height)], label, name: e.getAttribute('aria-label'), icon: Boolean(e.querySelector('i svg')),
            tabsW: Math.round(Math.min(...tabs.map((t) => t.width))), tabsH: Math.round(Math.min(...tabs.map((t) => t.height))) }; });
        check(a.n === 1 && a.position === 'fixed' && a.bottomIn && !a.overlap && a.left === 3 && a.right === 2 && Math.abs(a.cx - a.vw / 2) <= a.vw / 6 && a.raised > 0,
          `${width} px ${k}: “Add” is in the bottom bar's row, in its middle third with tabs on both sides, and stands ${a.raised} px above the bar (centre ${a.cx} of ${a.vw})`);
        check(a.w >= 44 && a.h >= 44 && a.circle[0] >= 44 && a.icon && same(a.label, ['Add']) && a.name === 'Add listing' && a.tabsW >= 44 && a.tabsH >= 44, `${width} px ${k}: it is at least 44 px, a plus over the label “Add”, and the five tabs keep their size (${JSON.stringify([a.w, a.h, a.tabsW, a.tabsH])})`);
        check(await hscroll(p) <= 0, `${width} px ${k}: no horizontal scroll`);
      }
      check(same(await p.locator('.tabs button').evaluateAll((els) => els.map((x) => x.innerText.trim())), ['Today', 'Calendar', 'Listings', 'Inbox', 'Money']), `${width} px: the five tabs stay, in the same order`);
      if (width === 390) { await goTab(p, 'today'); await shot(p, 'add-button-today'); }
      // the chooser, the add form and the editor fit a small screen
      await p.click('header [data-act=addlisting]'); await p.waitForSelector('dialog[open] [data-act=addlisting-property]');
      check(await dialogFits(p) && (await small(p, 'dialog[open]')).length === 0, `${width} px: the chooser fits the screen and its choices are easy to tap ${JSON.stringify(await small(p, 'dialog[open]'))}`);
      if (width === 390) await shot(p, 'chooser');
      await p.click('dialog [data-act=addlisting-space][data-id=p1]'); await p.waitForSelector('dialog[open] form[data-form=space]');
      check(await dialogFits(p) && (await small(p, 'dialog[open]')).length === 0, `${width} px: the add-a-listing form fits, and each kind is a big choice ${JSON.stringify(await small(p, 'dialog[open]'))}`);
      await p.keyboard.press('Escape'); await closed(p);
      await goTab(p, 'places'); await openEditor(p, 's1');
      check(await dialogFits(p) && (await small(p, 'dialog[open]')).length === 0, `${width} px: the editor fits the screen and every control in it is at least 30 px ${JSON.stringify(await small(p, 'dialog[open]'))}`);
      await p.keyboard.press('Escape'); await closed(p);
      await ph.context.close();
    }
  }

  // ---------------------------------------------------------------- 2. no places yet: no chooser, straight to the add-a-property panel
  {
    const b = new Backend(empty()); const { context, page } = await open(b);
    const t = await page.evaluate(() => ({ empty: document.querySelector('[data-res-empty] [data-act=addlisting]')?.innerText.trim(), primary: document.querySelector('[data-res-empty] [data-act=addlisting]')?.classList.contains('primary'), setup: [...document.querySelectorAll('.progress + .list .item')].map((r) => [r.querySelector('.grow').textContent, r.querySelector('button').dataset.act, r.querySelector('button').innerText.trim()]) }));
    check(t.empty === 'Add listing' && t.primary && same(t.setup, [['Add your first place to get started.', 'addlisting', 'Add listing']]), `empty account: Today's empty state and its “Finish setting up” row both lead to “Add listing” (${JSON.stringify(t)})`);
    await page.click('[data-res-empty] [data-act=addlisting]');
    await page.waitForFunction(() => document.activeElement?.name === 'address' && Boolean(document.activeElement.closest('[data-add-slot] .ap')));
    check(await page.locator('dialog[open]').count() === 0 && await page.locator('button[data-tab=places][aria-current=page]').count() === 1 && (await page.locator('main h1').innerText()) === 'Listings', 'with no places “Add listing” skips the chooser: it opens Listings with the caret in the add-a-property panel');
    await goTab(page, 'calendar');
    check(await page.locator('main .blank [data-act=addlisting]').count() === 1 && await page.locator('main [data-tab=places]').count() === 1, 'empty account: Calendar offers “Add listing” next to “Go to Listings”');
    await page.click('header [data-act=addlisting]'); await page.waitForFunction(() => document.activeElement?.name === 'address' && Boolean(document.activeElement.closest('[data-add-slot] .ap')));
    check(await page.locator('dialog[open]').count() === 0 && await page.locator('[data-add-slot] .ap').count() === 1 && b.count('POST', '/rest/v1/properties') === 0, 'the header button does the same from any tab, with one panel on the page and nothing saved');
    // ---- 3a. a property is added: "Where to list it" names the new spaces that are on no site
    await page.fill('[data-add-slot] input[name=address]', '12 Elm St, Pasadena, CA 91101'); await page.click('.ap [data-ap=scan]');
    await page.waitForFunction(() => document.querySelector('.ap [data-ap="heading"]')?.textContent === "Here's what we found");
    for (const k of ['entire_home', 'pool', 'parking_spot']) await page.locator(`.ap [data-idea=${k}]`).check();
    await page.locator('.ap [data-ap=paste]').fill('https://www.airbnb.com/rooms/12345');
    await page.click('.ap [data-ap=add]');
    // the "Set up" guide opens first for a new place; "Where to list it" is what the Listings page shows once it is put aside
    await page.waitForSelector('#guide'); await page.locator('#guide [data-act=guidedismiss]').click();
    await page.waitForSelector('#wherelist');
    const id = (cat) => b.db.spaces.find((s) => s.category === cat).id;
    const where = () => page.evaluate(() => ({ heading: document.querySelector('#wherelist h2')?.textContent, line: document.querySelector('#wherelist > p')?.textContent, text: document.querySelector('#wherelist')?.innerText ?? '',
      aboveCards: Boolean(document.querySelector('#wherelist') && document.querySelector('#wherelist').compareDocumentPosition(document.querySelector('.place')) & Node.DOCUMENT_POSITION_FOLLOWING),
      rows: [...document.querySelectorAll('#wherelist [data-where]')].map((r) => ({ id: r.dataset.where, name: r.querySelector('b').textContent, sites: [...r.querySelectorAll('.where-sites li')].map((li) => [li.dataset.site, li.querySelector('.site').textContent, li.querySelector('.note')?.textContent ?? null]), buttons: [...r.querySelectorAll('button')].map((x) => [x.dataset.act, x.innerText.trim()]) })) }));
    const w = await where();
    check(w.heading === 'Where to list it' && w.line === 'Everyspace prepares the listing for each site. You publish it there.' && w.aboveCards, `after adding a property the Listings tab shows “Where to list it” above the cards, with its one plain line (${w.line})`);
    check(same(w.rows.map((r) => [r.id, r.name]), [[id('pool'), 'Pool by the hour'], [id('parking_spot'), 'Driveway parking']]), `it lists the spaces just added that are on no site, and leaves out the one that came with its Airbnb link (${JSON.stringify(w.rows.map((r) => r.name))})`);
    check(same(w.rows.map((r) => r.sites.map((x) => x[0])), [['swimply', 'craigslist', 'facebook'], ['spothero', 'neighbor', 'craigslist']]) && same(w.rows[0].sites, await page.evaluate((cat) => MODS.kit.suggestSites(cat, []).slice(0, 3).map((c) => [c, SITES[c], ({ 'two-way': 'calendar links both ways', 'reads-site': 'Everyspace reads its calendar', 'site-reads': "it reads Everyspace's calendar", 'by-hand': 'no calendar link', unknown: 'calendar link not confirmed' })[MODS.caps.connectLevel(c)]]), 'pool')),
      `each shows the first three sites the listing kit suggests for its kind, each with a short calendar tag from what is confirmed about that site (${JSON.stringify(w.rows.map((r) => r.sites.map((x) => `${x[1]}: ${x[2]}`)))})`);
    const tags = w.rows.flatMap((r) => r.sites.map((x) => x[2]));
    check(tags.every((x) => ['calendar links both ways', 'Everyspace reads its calendar', "it reads Everyspace's calendar", 'no calendar link', 'calendar link not confirmed'].includes(x)) && tags.includes('calendar link not confirmed'), `a site whose calendar link is not confirmed says so (${JSON.stringify([...new Set(tags)])})`);
    check(w.rows.every((r) => same(r.buttons, [['whereprep', 'Prepare the listing'], ['whereadd', 'Already on one of these']])) && !BANNED.test(w.text) && (await small(page, '#wherelist')).length === 0, 'each has its two buttons; the card never says “automatically”, “posts for you” or “we post”, and has no exclamation mark');
    await noToast(page); await page.evaluate(() => document.querySelector('#wherelist').scrollIntoView({ block: 'center' })); await shot(page, 'where-to-list');
    // "Already on one of these" opens the add-a-site dialog for that space
    await page.click(`#wherelist [data-where="${id('pool')}"] [data-act=whereadd]`); await page.waitForSelector('dialog[open] form[data-form=site]');
    check(await page.locator('dialog form[data-form=site]').getAttribute('data-space') === id('pool') && await page.locator('dialog select[name=channel]').inputValue() === 'swimply' && /Swimply/.test(await page.locator('#siteCap').innerText()), 'the add-a-site dialog opens for that space, on the first suggested site, with what its calendar can do');
    await page.keyboard.press('Escape'); await closed(page);
    check(same(await focusIs(page), ['whereadd', id('pool')]), 'closing it puts the focus back on “Already on one of these”');
    // "Prepare the listing" opens the kit for that space with those sites ticked
    await page.click(`#wherelist [data-where="${id('parking_spot')}"] [data-act=whereprep]`); await page.waitForSelector('dialog[open] form[data-form=listing]');
    check(await page.locator('dialog form[data-form=listing]').getAttribute('data-space') === id('parking_spot') && same(await page.locator('dialog input[name=channel]:checked').evaluateAll((els) => els.map((i) => i.value)), ['spothero', 'neighbor', 'craigslist']) && await page.locator('.draft').count() === 3, 'the listing kit opens for that space with those three sites ticked, one version for each');
    await page.click('dialog [data-act=close]'); await closed(page);
    // a space that gets a site leaves the card; "Not now" puts the card away
    await page.click(`#wherelist [data-where="${id('pool')}"] [data-act=whereadd]`); await page.waitForSelector('dialog[open] form[data-form=site]'); await page.click('dialog button[type=submit]'); await closed(page);
    check(same((await where()).rows.map((r) => r.id), [id('parking_spot')]) && posts(b, 'channel_listings').some((l) => l.space_id === id('pool') && l.channel === 'swimply'), 'once a space is on a site it leaves the card');
    await noToast(page); await page.click('#wherelist [data-act=wheredismiss]');
    check(await page.locator('#wherelist').count() === 0 && same(await focusIs(page), ['addlisting', 'listings']) && await page.locator('.lcard').count() === 3, '“Not now” puts the card away and leaves the listings as they are');
    await page.reload(); await page.waitForSelector('.tabs'); await goTab(page, 'places');
    check(await page.locator('#wherelist').count() === 0, 'it does not come back on a reload');
    await context.close();
  }

  // ---------------------------------------------------------------- 3. with places: the chooser, and a listing added at the place that was picked
  {
    const b = new Backend(places()); const { context, page } = await open(b);
    await page.click('header [data-act=addlisting]'); await page.waitForSelector('dialog[open] [data-act=addlisting-property]');
    const ch = await page.evaluate(() => { const d = document.querySelector('dialog[open]'); return { heading: d.querySelector('h2').textContent, first: d.querySelector('[data-act=addlisting-property]').innerText.replace(/\s*\n\s*/g, ' | '), group: d.querySelector('.choice-group b').textContent,
      picks: [...d.querySelectorAll('[data-act=addlisting-space]')].map((x) => [x.dataset.id, x.innerText.replace(/\s*\n\s*/g, ' | ')]), h: Math.round(d.querySelector('[data-act=addlisting-property]').getBoundingClientRect().height), text: d.innerText }; });
    check(ch.heading === 'What are you adding?' && ch.first === "A new property | Type the address and Everyspace finds what's there" && ch.h >= 64, `the chooser asks “What are you adding?”; its first large choice is a new property, with its one line (${ch.first})`);
    check(ch.group === 'A listing at a place you have' && same(ch.picks, [['p1', `Maple House | ${MAPLE}`], ['p2', 'North field | No address yet']]) && !BANNED.test(ch.text), `the second is a listing at a place you have, with each place to pick from (${JSON.stringify(ch.picks)})`);
    await shot(page, 'chooser');
    // a new property -> the existing add-a-property panel
    await page.click('dialog [data-act=addlisting-property]'); await page.waitForSelector('dialog[open] .ap input[name=address]');
    check(await page.evaluate(() => document.activeElement.name === 'address' && document.querySelector('dialog').classList.contains('wide')) && await page.locator('dialog [data-act=addlisting-property]').count() === 0, '“A new property” opens the add-a-property panel in the same dialog, with the address box focused');
    await page.keyboard.press('Escape'); await closed(page);
    check(same(await focusIs(page), ['addlisting', 'top']) && b.count('POST', '/rest/v1/properties') === 0, 'closing the panel saves nothing and returns the focus to “Add listing”');
    // a listing at a place: pick the place, then the add form
    await page.click('header [data-act=addlisting]'); await page.click('dialog [data-act=addlisting-space][data-id=p2]'); await page.waitForSelector('dialog[open] form[data-form=space]');
    const form = () => page.evaluate(() => { const f = document.querySelector('dialog form[data-form=space]'); return { place: f.dataset.property, sub: f.querySelector('.dh p').textContent, kinds: [...f.querySelectorAll('.kind')].map((k) => k.innerText.trim()), kindH: Math.round(Math.min(...[...f.querySelectorAll('.kind')].map((k) => k.getBoundingClientRect().height))),
      kind: f.querySelector('input[name=category]:checked')?.value, name: f.elements.title.value, inside: !f.querySelector('[data-inside]').hidden && f.querySelector('[data-inside]').offsetParent !== null, parent: f.elements.parent.disabled ? null : f.elements.parent.value, focus: document.activeElement?.name }; });
    let f = await form();
    check(f.place === 'p2' && /^At North field\./.test(f.sub) && f.kinds.length === 10 && f.kinds[0] === 'Whole home' && f.kindH >= 44 && f.focus === 'category', `the form is for the place that was picked, and the kinds of space are ten big choices (${f.kindH} px)`);
    check(f.kind === 'entire_home' && f.name === 'Whole home' && !f.inside, 'a place with no whole home starts on “Whole home”, named after it, and is not asked whether it is inside one');
    await page.locator('dialog .kind', { hasText: 'Parking spot' }).click(); f = await form();
    check(f.kind === 'parking_spot' && f.name === 'Parking spot', 'picking another kind renames it after that kind');
    await page.fill('dialog input[name=title]', 'Gravel pad by the gate'); await page.locator('dialog .kind', { hasText: 'Storage' }).click(); f = await form();
    check(f.kind === 'storage' && f.name === 'Gravel pad by the gate', 'once the host has typed a name, changing the kind leaves it alone');
    await page.locator('dialog .kind', { hasText: /^Room$/ }).click();
    check(!(await form()).inside, 'a room at a place with no whole home is not asked whether it is inside one');
    await page.locator('dialog .kind', { hasText: 'Storage' }).click();
    await shot(page, 'add-listing-form');
    await page.click('dialog button[type=submit]'); await closed(page); await page.waitForSelector('#wherelist');
    const sp = posts(b, 'spaces')[0]; const newId = b.db.spaces.at(-1).id;
    check(posts(b, 'spaces').length === 1 && same(sp, { property_id: 'p2', title: 'Gravel pad by the gate', category: 'storage', parent_space_id: null, quantity: 1 }), `the listing is saved to the place that was picked, with the kind and name that were chosen (${JSON.stringify(sp)})`);
    check(await page.locator('button[data-tab=places][aria-current=page]').count() === 1 && await page.locator(`#place-p2 #space-${newId} h3`).innerText() === 'Gravel pad by the gate' && /^Space added\./.test(await page.locator('.toast').innerText()), 'it lands on Listings, where the new card is under its place');
    check(same(await focusIs(page), ['addlisting', 'top']), 'and the focus is back on “Add listing”');
    // ---- 3b. "Where to list it" after adding a listing
    const w = await page.evaluate(() => [...document.querySelectorAll('#wherelist [data-where]')].map((r) => [r.dataset.where, r.querySelector('b').textContent, [...r.querySelectorAll('.where-sites li')].map((li) => li.dataset.site), [...r.querySelectorAll('button')].map((x) => x.dataset.act)]));
    check(same(w, [[newId, 'Gravel pad by the gate', ['neighbor', 'craigslist', 'facebook'], ['whereprep', 'whereadd']]]), `after adding a listing the card shows that space only (not the pool that was already on no site), with three sites and both buttons (${JSON.stringify(w)})`);
    await noToast(page); await page.click('#wherelist [data-act=wheredismiss]');
    // a room at a place that has a whole home: asked, and inside by default
    await page.click('#place-p1 [data-act=addspace]'); await page.waitForSelector('dialog[open] form[data-form=space]'); f = await form();
    check(f.kind === 'private_room' && f.name === 'Room' && f.inside && f.parent === 's1' && (await page.locator('dialog [data-inside] option').allInnerTexts()).join('|') === 'Yes, inside “Whole home”|No, it is separate', '“Add a space” on a place opens the same form; a room at a place with a whole home is asked whether it is inside it, and it is by default');
    await page.locator('dialog .kind', { hasText: 'Pool' }).click(); check(!(await form()).inside && (await form()).parent === null, 'the question goes away for a pool');
    await page.locator('dialog .kind', { hasText: /^Room$/ }).click(); await page.click('dialog button[type=submit]'); await closed(page);
    check(same(posts(b, 'spaces')[1], { property_id: 'p1', title: 'Room', category: 'private_room', parent_space_id: 's1', quantity: 1 }), `the room is saved inside the whole home (${JSON.stringify(posts(b, 'spaces')[1])})`);
    check(same(await focusIs(page), ['addspace', 'p1']), 'the focus is back on that place\'s “Add a space”');
    await context.close();
    // one place: the second choice is one large button for that place
    const one = await open(new Backend(onePlace()));
    await one.page.click('header [data-act=addlisting]'); await one.page.waitForSelector('dialog[open] [data-act=addlisting-space]');
    const c1 = await one.page.locator('dialog [data-act=addlisting-space]').evaluateAll((els) => els.map((x) => [x.dataset.id, x.innerText.replace(/\s*\n\s*/g, ' | '), Math.round(x.getBoundingClientRect().height)]));
    check(c1.length === 1 && c1[0][0] === 'p1' && /^A listing at a place you have \| At Maple House:/.test(c1[0][1]) && c1[0][2] >= 64, `with one place the second choice is one large button for that place (${c1[0]?.[1]})`);
    await one.page.click('dialog [data-act=addlisting-space]'); await one.page.waitForSelector('dialog[open] form[data-form=space][data-property=p1]');
    check(true, 'and it opens the add form for it');
    await one.context.close();
    // phone: the raised button in the bar opens the same chooser, and the card after adding fits the screen
    const pb = new Backend(onePlace()); const ph = await open(pb, { viewport: { width: 390, height: 844 } }); const p = ph.page;
    await p.click('header [data-act=addlisting]'); await p.click('dialog [data-act=addlisting-space]'); await p.waitForSelector('dialog[open] form[data-form=space]');
    await p.locator('dialog .kind', { hasText: 'Backyard' }).click(); await p.click('dialog button[type=submit]'); await closed(p); await p.waitForSelector('#wherelist');
    const off = await p.evaluate(() => [...document.querySelectorAll('#wherelist, #wherelist *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).length);
    check(same(posts(pb, 'spaces')[0], { property_id: 'p1', title: 'Backyard', category: 'backyard', parent_space_id: null, quantity: 1 }) && same(await p.locator('#wherelist .where-sites li').evaluateAll((els) => els.map((li) => li.dataset.site)), ['peerspace', 'sniffspot', 'hipcamp']) && off === 0 && await hscroll(p) <= 0 && (await small(p, '#wherelist')).length === 0,
      '390 px: a listing added from the bar\'s button is saved, and “Where to list it” fits the screen with buttons of at least 30 px');
    check(same(await focusIs(p), ['addlisting', 'top']), '390 px: the focus is back on the bar\'s Add button');
    await noToast(p); await p.evaluate(() => scrollTo(0, 0)); await shot(p, 'where-to-list');
    await ph.context.close();
  }

  // ---------------------------------------------------------------- 4. one editor for a listing: basics, details, where it is listed
  {
    const b = new Backend(places()); const { context, page } = await open(b); await goTab(page, 'places');
    const card = await page.evaluate(() => [...document.querySelectorAll('.lcard')].map((c) => [...c.querySelectorAll('.lacts button')].map((x) => [x.dataset.act, x.innerText.trim()])));
    check(card.every((x) => same(x, [['editspace', 'Edit listing'], ['addsite', 'Add a site'], ['delspace', 'Remove']])) && await page.locator('main [data-act=listspace]').count() === 0, `each card has one “Edit listing” button, and no separate “Edit” or “Write a listing” (${JSON.stringify(card[0])})`);
    await openEditor(page, 's1');
    const parts = await page.evaluate(() => ({ title: document.querySelector('dialog [data-editor-title]').textContent, heads: [...document.querySelectorAll('dialog .epart > h3')].map((h) => h.textContent), saves: [...document.querySelectorAll('dialog .epart button[type=submit]')].map((x) => x.innerText.trim()), note: document.querySelector('dialog form[data-form=details] > p').textContent, focus: document.activeElement?.name }));
    check(parts.title === 'Edit “Whole home”' && same(parts.heads, ['Basics', 'Details', 'Where it is listed']) && same(parts.saves, ['Save basics', 'Save details', 'Save address', 'Save address', 'Save address']) && parts.focus === 'title', `“Edit listing” opens one editor with three parts, each with its own Save (${JSON.stringify(parts.saves)})`);
    check(/Kept on this device for now\./.test(parts.note), `Details says where it is kept (${parts.note})`);
    // a. basics -> the account
    await page.fill('dialog form[data-form=editspace] [name=title]', 'Maple bungalow'); await page.selectOption('dialog form[data-form=editspace] [name=category]', 'adu'); await page.fill('dialog form[data-form=editspace] [name=quantity]', '2');
    await page.click('dialog form[data-form=editspace] button[type=submit]'); await saved(page, 'basics', 'Saved.');
    const bp = patches(b, 'spaces');
    check(bp.length === 1 && bp[0].query === '?id=eq.s1' && same(bp[0].body, { title: 'Maple bungalow', category: 'adu', quantity: 2 }), `Basics are saved to the account, for that space only (${JSON.stringify(bp)})`);
    check(await page.locator('dialog[open]').count() === 1 && (await page.locator('dialog [data-editor-title]').innerText()) === 'Edit “Maple bungalow”' && (await page.locator('#space-s1 h3').textContent()) === 'Maple bungalow', 'the editor stays open with its new name, and the card behind it is already renamed');
    // b. details -> this browser only
    const before = b.log.length;
    await page.fill('dialog [name=headline]', 'Bright bungalow near the park'); await page.fill('dialog [name=description]', 'Two bedrooms and a shaded yard.\nStreet parking is easy.');
    check((await page.locator('dialog [data-saved=details]').innerText()) === 'Not saved yet.', 'typing in Details says it is not saved yet');
    await page.fill('dialog [name=price]', '180'); await page.selectOption('dialog [name=unit]', 'night'); await page.fill('dialog [name=rules]', 'No parties\nQuiet after 10 pm'); await page.fill('dialog [name=availability]', 'Most weekends');
    await page.click('dialog form[data-form=details] button[type=submit]'); await saved(page, 'details', 'Saved on this device.');
    const kept = await draft(page, 's1');
    check(same([kept.headline, kept.description, kept.price, kept.unit, kept.rules, kept.availability], ['Bright bungalow near the park', 'Two bedrooms and a shaded yard.\nStreet parking is easy.', '180', 'night', 'No parties\nQuiet after 10 pm', 'Most weekends']) && b.log.length === before, 'Details are kept in this browser under the listing kit\'s own key, and nothing is sent to the account');
    check((await page.locator('#space-s1 [data-card-headline]').textContent()) === 'Bright bungalow near the park' && (await page.locator('#space-s1 [data-card-price]').textContent()) === '$180 per night' && await page.locator('#space-s2 [data-card-headline], #space-s2 [data-card-price]').count() === 0, 'the card shows the headline under the title and the price line; a listing without them shows neither');
    await page.evaluate(() => { document.querySelector('dialog').scrollTop = document.querySelector('dialog form[data-form=details]').offsetTop - 12; }); await shot(page, 'editor-details');
    // c. where it is listed
    const rows = await page.evaluate(() => [...document.querySelectorAll('dialog .esite')].map((r) => ({ id: r.dataset.esite, site: r.querySelector('.site').textContent, chips: [...r.querySelectorAll('.chip')].map((c) => c.textContent.replace(/\d+ min ago/, 'N min ago')), label: r.querySelector('label').firstChild.textContent, url: r.querySelector('input[name=url]').value,
      links: [...r.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href'), a.target, a.rel]), acts: [...r.querySelectorAll('button[data-act]')].map((x) => [x.dataset.act, x.innerText.trim()]) })));
    check(same(rows.map((r) => [r.id, r.site, r.chips, r.label, r.url]), [['l1', 'Airbnb', ['Synced N min ago', 'Airbnb reads Everyspace'], 'Listing web address', 'https://www.airbnb.com/rooms/1'], ['l2', 'Vrbo', ['Link needed', 'Paste Everyspace link'], 'Listing web address', ''], ['l3', 'Booking.com', ['Link needed', 'Paste Everyspace link'], 'Listing web address', 'javascript:alert(1)']]), `one row per site, with the same status chips as the card and its “Listing web address” (${JSON.stringify(rows.map((r) => [r.site, r.chips]))})`);
    check(rows.every((r) => same(r.acts, [['opencal', 'Calendar connection'], ['delsite', `Remove ${r.site}`]])) && await page.locator('dialog [data-editor-sites] [data-act=addsite]').count() === 1 && (await page.locator('dialog [data-act=listspace]').innerText()) === 'Prepare it for more sites', 'each row reaches its calendar connection and its Remove; “Add a site” and “Prepare it for more sites” are below');
    const enc = encodeURIComponent(MAPLE);
    check(same(rows.map((r) => r.links.find((l) => /^Find it on/.test(l[0]))), [['Find it on Airbnb', `https://www.airbnb.com/s/${enc}/homes`, '_blank', 'noopener noreferrer'], ['Find it on Vrbo', `https://www.vrbo.com/search?destination=${enc}`, '_blank', 'noopener noreferrer'], ['Find it on Booking.com', `https://www.booking.com/searchresults.html?ss=${enc}`, '_blank', 'noopener noreferrer']]), `Airbnb, Vrbo and Booking.com each get “Find it on …”: that site's own search at the place's address, in a new tab (${rows[1].links[0]?.[1]})`);
    check(same(rows.map((r) => r.links.filter((l) => /^Open it on/.test(l[0])).map((l) => l[1])), [['https://www.airbnb.com/rooms/1'], [], []]) && seen.other.length === 0, 'a saved https address can be opened; one that is not https is never made into a link; and the page itself asked none of these sites anything');
    const url = (id) => page.locator(`dialog form[data-form=siteurl][data-id=${id}] input[name=url]`); const saveUrl = (id) => page.click(`dialog form[data-form=siteurl][data-id=${id}] button[type=submit]`);
    for (const bad of ['http://www.vrbo.com/555', 'vrbo.com/555', 'javascript:alert(1)', 'https://localhost/x']) {
      await url('l2').fill(bad); await saveUrl('l2'); await saved(page, 'site-l2', 'That web address does not look right. It should start with https://');
    }
    check(patches(b, 'channel_listings').length === 0 && b.db.channel_listings.find((l) => l.id === 'l2').url === null && await page.locator('dialog [data-saved=site-l2].bad').count() === 1, 'an address that is not https is refused in plain words, and nothing is sent');
    await url('l2').fill('https://www.vrbo.com/555'); await saveUrl('l2'); await saved(page, 'site-l2', 'Saved.');
    let lp = patches(b, 'channel_listings');
    check(lp.length === 1 && lp[0].query === '?id=eq.l2' && same(lp[0].body, { url: 'https://www.vrbo.com/555' }) && await url('l2').inputValue() === 'https://www.vrbo.com/555' && await page.locator('dialog .esite[data-esite=l2] a', { hasText: 'Open it on Vrbo' }).count() === 1, `a good address is saved to that site's row by its id, and nothing else is changed (${JSON.stringify(lp)})`);
    await url('l3').fill(''); await saveUrl('l3'); await saved(page, 'site-l3', 'Saved. No web address is kept for this site.'); lp = patches(b, 'channel_listings');
    check(lp.length === 2 && lp[1].query === '?id=eq.l3' && same(lp[1].body, { url: null }), 'an empty box clears the address');
    check((await page.locator('dialog [name=headline]').inputValue()) === 'Bright bungalow near the park' && await page.locator('dialog[open] [data-editor=s1]').count() === 1, 'saving an address leaves the rest of the editor as it was');
    // remove a site from the editor
    page.once('dialog', (d) => d.accept()); await page.click('dialog .esite[data-esite=l3] [data-act=delsite]'); await page.waitForFunction(() => document.querySelectorAll('dialog .esite').length === 2);
    check(!b.db.channel_listings.some((l) => l.id === 'l3') && await page.locator('dialog[open] [data-editor=s1]').count() === 1 && /Listed on Airbnb and Vrbo/.test(await page.locator('#space-s1 .lstatus').textContent()), 'Remove takes the site off the listing, and the editor stays open without it');
    await noToast(page);
    // "Prepare it for more sites": the kit, with the details (even ones not saved yet) already in it
    await page.fill('dialog [name=headline]', 'Bright bungalow by the park');
    await page.click('dialog [data-act=listspace]'); await page.waitForSelector('dialog[open] form[data-form=listing]');
    check(await page.locator('dialog form[data-form=listing] [name=headline]').inputValue() === 'Bright bungalow by the park' && await page.locator('dialog form[data-form=listing] [name=price]').inputValue() === '180' && await page.locator('dialog form[data-form=listing] [name=unit]').inputValue() === 'night' && /Everyspace cannot post to these sites for you\./.test(await page.locator('dialog').innerText()), '“Prepare it for more sites” opens the listing kit with the details already filled in');
    await page.click('dialog [data-act=close]'); await closed(page);
    check(same(await focusIs(page), ['editspace', 's1']) && (await page.locator('#space-s1 [data-card-headline]').textContent()) === 'Bright bungalow by the park', 'closing it returns the focus to that card\'s “Edit listing”');
    // calendar connection from the editor
    await openEditor(page, 's1'); await page.click('dialog .esite[data-esite=l2] [data-act=opencal]'); await closed(page);
    check(await page.evaluate(() => { const d = document.querySelector('#space-s1 details[data-key="s1:vrbo"]'); return d.open && document.activeElement === d.querySelector('summary'); }), '“Calendar connection” closes the editor and opens that site\'s calendar steps on the card');
    // kept in the browser: a reload still shows it, on the card and in the editor
    await page.reload(); await page.waitForSelector('.tabs'); await goTab(page, 'places');
    check((await page.locator('#space-s1 [data-card-price]').textContent()) === '$180 per night', 'after a reload the card still shows what was kept on this device');
    await page.evaluate(() => scrollTo(0, 0)); await shot(page, 'card-headline-price');
    await openEditor(page, 's1'); check(await page.locator('dialog [name=rules]').inputValue() === 'No parties\nQuiet after 10 pm', 'and the editor opens with it');
    await page.click('dialog [data-act=close]'); await closed(page);
    check(same(await focusIs(page), ['editspace', 's1']), 'Close returns the focus to “Edit listing”');
    // a place with no street address has no "Find it on" link; a site with no search link has none either
    await openEditor(page, 's4'); check(await page.locator('dialog .esite').count() === 1 && await page.locator('dialog a[data-find]').count() === 0, 'a place with no address gets no “Find it on …” link');
    await page.keyboard.press('Escape'); await closed(page);
    await openEditor(page, 's2'); check((await page.locator('dialog .esite .site').innerText()) === 'Neighbor' && await page.locator('dialog a[data-find]').count() === 0, 'nor does a site Everyspace has no search address for');
    await page.keyboard.press('Escape'); await closed(page);
    await openEditor(page, 's3'); check(/Not on any site yet\./.test(await page.locator('dialog [data-editor-sites]').innerText()) && await page.locator('dialog [data-editor-sites] button').count() === 2, 'a listing on no site says so, with “Add a site” and “Prepare it for more sites”');
    await context.close();
    // phone pictures of the same things
    const ph = await open(new Backend(places()), { viewport: { width: 390, height: 844 } }); const p = ph.page;
    await p.evaluate(() => localStorage.setItem('everyspace.listing.s1', JSON.stringify({ headline: 'Bright bungalow near the park', description: 'Two bedrooms and a shaded yard.', price: '180', unit: 'night', rules: 'No parties', availability: 'Most weekends' })));
    await goTab(p, 'places');
    check((await p.locator('#space-s1 [data-card-headline]').textContent()) === 'Bright bungalow near the park' && await hscroll(p) <= 0, '390 px: the card shows the headline and price without scrolling sideways');
    await shot(p, 'card-headline-price');
    await openEditor(p, 's1'); await p.evaluate(() => { document.querySelector('dialog').scrollTop = document.querySelector('dialog .pastebox').offsetTop + document.querySelector('dialog .pastebox').offsetHeight - 40; });
    check(await dialogFits(p), '390 px: the editor with details filled fits the screen'); await shot(p, 'editor-details');
    await ph.context.close();
  }

  // ---------------------------------------------------------------- 5. "Paste the text of a listing you already have"
  {
    const b = new Backend(places()); const { context, page } = await open(b); await goTab(page, 'places'); await openEditor(page, 's3');
    const asked = []; page.on('request', (r) => asked.push(r.url()));
    check((await page.locator('dialog .pastebox label').innerText()).startsWith('Paste the text of a listing you already have') && /The first line becomes the headline and the rest the description\. A price written like “\$120 per night” is picked up\. Only empty boxes are filled, and Everyspace does not open other sites\./.test(await page.locator('dialog .pastebox').innerText()), 'the helper is in Details and states its rules');
    const fields = () => page.evaluate(() => { const f = document.querySelector('dialog form[data-form=details]').elements; return [f.headline.value, f.description.value, f.price.value, f.unit.value]; });
    const clear = () => page.evaluate(() => { const f = document.querySelector('dialog form[data-form=details]').elements; f.headline.value = ''; f.description.value = ''; f.price.value = ''; f.unit.value = 'hour'; document.querySelector('dialog [data-paste-msg]').textContent = ''; });
    const fill = async (text) => { await page.fill('dialog [data-paste]', text); await page.click('dialog [data-act=pastefill]'); return page.locator('dialog [data-paste-msg]').innerText(); };
    // fills only what is empty
    await page.fill('dialog [name=headline]', 'My own headline');
    let msg = await fill('Sunny guest room near the park\n\nQuiet room with a queen bed.\nShared bathroom.\n\n$120 per night, two night minimum.');
    check(msg === 'Filled in from your text. Check it.' && same(await fields(), ['My own headline', 'Quiet room with a queen bed.\nShared bathroom.\n\n$120 per night, two night minimum.', '120', 'night']), `what the host typed is never overwritten; the empty boxes are filled, and it says “Filled in from your text. Check it.” (${JSON.stringify(await fields())})`);
    msg = await fill('Another headline\nAnother description. $9 per hour');
    check(msg === 'Nothing was filled in: those boxes already have something in them.' && (await fields())[0] === 'My own headline' && (await fields())[2] === '120', 'with nothing empty, nothing is changed, and it says so');
    check(await draft(page, 's3') === null && (await page.locator('dialog [data-saved=details]').innerText()) === 'Not saved yet.', 'filling in saves nothing by itself: “Save details” does');
    // the price rule, on sample texts
    const SAMPLES = [
      ['Pool by the hour\nHeated saltwater pool. $45/hour for up to 5 guests.', 'Pool by the hour', '45', 'hour'],
      ['Garage storage\nDry and lockable.\nOnly $1,250.50 a month.', 'Garage storage', '1250.50', 'month'],
      ['Backyard for events\n$50 cleaning fee. Then $30 for each day you book.', 'Backyard for events', '30', 'day'],
      ['Studio space\nDaylight studio, $400 total per week', 'Studio space', '400', 'week'],
      ['Beach bungalow\nJust $5 minutes from the sand. Ask about our rates.', 'Beach bungalow', '', 'hour'],
      ['Driveway parking\nEasy access, fits an SUV. 20 dollars a day or so.', 'Driveway parking', '', 'hour'],
    ];
    for (const [text, head, price, unit] of SAMPLES) {
      await clear(); msg = await fill(text); const got = await fields();
      check(msg === 'Filled in from your text. Check it.' && got[0] === head && got[1] === text.split('\n').slice(1).join('\n') && got[2] === price && got[3] === unit, `price rule: “${text.split('\n').slice(1).join(' ')}” -> ${price ? `$${price} per ${unit}` : 'no price'} (${JSON.stringify(got.slice(2))})`);
    }
    // a long first line is cut at a word; a pasted link is not read
    const long = 'Spacious sunlit two bedroom craftsman bungalow with a large shaded garden, a hammock, a fire pit and room for six guests near downtown';
    await clear(); await fill(`${long}\nBody`); const cut = (await fields())[0];
    check(cut.length <= 120 && long.startsWith(cut) && long[cut.length] === ' ' && cut === 'Spacious sunlit two bedroom craftsman bungalow with a large shaded garden, a hammock, a fire pit and room for six guests', `a first line over 120 characters is cut at a word (${cut.length}: …${cut.slice(-24)})`);
    await clear(); msg = await fill('https://www.airbnb.com/rooms/12345');
    check(msg === 'That is a link. Paste the words of the listing; Everyspace does not open other sites.' && same(await fields(), ['', '', '', 'hour']), 'a pasted link is not followed and fills nothing: the helper asks for the words');
    // markup is text
    await clear(); await fill('<img src=x onerror="window.__x=1"><b>Bold</b> pool\n<script>window.__x=2</script> $60 per hour');
    check(same((await fields()).slice(0, 1), ['<img src=x onerror="window.__x=1"><b>Bold</b> pool']) && (await fields())[2] === '60', 'markup in the pasted text goes into the boxes as text');
    await page.click('dialog form[data-form=details] button[type=submit]'); await saved(page, 'details', 'Saved on this device.');
    check(await page.evaluate(() => window.__x) === undefined && await page.locator('main img, main h3 b, main .lhead b, main script').count() === 0 && (await page.locator('#space-s3 [data-card-headline]').textContent()) === '<img src=x onerror="window.__x=1"><b>Bold</b> pool' && (await page.locator('#space-s3 [data-card-price]').textContent()) === '$60 per hour', 'and it is shown as text on the card once saved');
    // a real paste event fills in by itself
    await clear(); await page.evaluate(() => { const t = document.querySelector('dialog [data-paste]'); t.value = 'Lap pool\nTwenty metres, heated. $55 an hour'; t.dispatchEvent(new Event('paste', { bubbles: true })); });
    await page.waitForFunction(() => document.querySelector('dialog [data-paste-msg]').textContent === 'Filled in from your text. Check it.');
    check(same(await fields(), ['Lap pool', 'Twenty metres, heated. $55 an hour', '55', 'hour']), 'pasting into the box fills the empty boxes without pressing the button');
    check(asked.length === 0 && seen.other.length === 0, `the helper made no network request at all (${asked.length})`);
    await context.close();
  }

  // ---------------------------------------------------------------- 6. without the helper modules: no suggestions, and everything else still works
  {
    const own = []; const b = new Backend(places()); const { context, page, downloads } = await open(b, { noHelpers: true, own });
    await page.click('header [data-act=addlisting]'); await page.click('dialog [data-act=addlisting-space][data-id=p1]'); await page.waitForSelector('dialog[open] form[data-form=space]');
    await page.locator('dialog .kind', { hasText: 'Backyard' }).click(); await page.click('dialog button[type=submit]'); await closed(page); await page.waitForSelector('.toast');
    check(posts(b, 'spaces').length === 1 && posts(b, 'spaces')[0].category === 'backyard' && await page.locator('.lcard').count() === 5 && await page.locator('#wherelist').count() === 0, 'if the helper modules did not load, a listing is still added and no “Where to list it” card is shown');
    await openEditor(page, 's1'); check(await page.locator('dialog .epart').count() === 3, 'and the editor still opens');
    check(downloads.allFailed() && own.every((e) => !e.startsWith('pageerror:') && /Failed to load resource|ERR_FAILED|core\//.test(e)),
      'only the intended helper downloads failed: ' + JSON.stringify({ failed: downloads.failed, errors: own }));
    await context.close();
  }

  // ---------------------------------------------------------------- 7. dark, and reduced motion
  {
    const dark = await open(new Backend(places()), { scheme: 'dark' }); const d = dark.page;
    await d.evaluate(() => { S.justAdded = ['s3']; }); await goTab(d, 'places'); await d.waitForSelector('#wherelist');
    const dk = await d.evaluate(() => { const c = (s, p = 'backgroundColor') => getComputedStyle(document.querySelector(s))[p]; return { add: c('header [data-act=addlisting]'), ink: c('header [data-act=addlisting]', 'color'), where: c('#wherelist'), chip: c('#wherelist .where-sites li'), note: c('#wherelist .note', 'color') }; });
    check(dk.add === 'rgb(45, 212, 191)' && dk.ink === 'rgb(6, 43, 40)' && dk.where === 'rgb(18, 26, 35)' && dk.chip === 'rgb(18, 26, 35)' && dk.note === 'rgb(154, 168, 181)', `dark: the Add button and the “Where to list it” card use the dark theme (${JSON.stringify(dk)})`);
    await openEditor(d, 's1');
    const de = await d.evaluate(() => { const c = (s, p = 'backgroundColor') => getComputedStyle(document.querySelector(s))[p]; return { dialog: c('dialog'), ink: c('dialog h2', 'color'), field: c('dialog [name=headline]'), paste: c('dialog .pastebox'), line: c('dialog .epart', 'borderTopColor') }; });
    check(de.dialog === 'rgb(18, 26, 35)' && de.ink === 'rgb(238, 243, 246)' && de.field === 'rgb(18, 26, 35)' && de.paste === 'rgb(24, 34, 45)' && de.line === 'rgb(36, 50, 65)', `dark: the editor uses the dark surfaces and inks (${JSON.stringify(de)})`);
    await d.keyboard.press('Escape'); await closed(d);
    await d.click('header [data-act=addlisting]'); await d.waitForSelector('dialog[open] .choice');
    check(await d.evaluate(() => getComputedStyle(document.querySelector('dialog .choice')).backgroundColor) === 'rgb(18, 26, 35)' && await d.evaluate(() => getComputedStyle(document.querySelector('dialog .choice b')).color) === 'rgb(238, 243, 246)', 'dark: the chooser too');
    await dark.context.close();
    const dph = await open(new Backend(places()), { viewport: { width: 390, height: 844 }, scheme: 'dark', reducedMotion: 'reduce' });
    const pb = await dph.page.evaluate(() => { const e = document.querySelector('header [data-act=addlisting]'); const i = getComputedStyle(e.querySelector('i')); const cs = getComputedStyle(e); return { circle: i.backgroundColor, plus: i.color, label: cs.color, bg: cs.backgroundColor, anim: cs.animationName, move: cs.transitionDuration, ianim: i.animationName, imove: i.transitionDuration }; });
    check(pb.circle === 'rgb(45, 212, 191)' && pb.plus === 'rgb(6, 43, 40)' && pb.label === 'rgb(45, 212, 191)' && pb.bg === 'rgba(0, 0, 0, 0)', `dark, 390 px: the raised button is the Everyspace colour on the dark bar (${JSON.stringify([pb.circle, pb.label])})`);
    check(pb.anim === 'none' && pb.ianim === 'none' && pb.move === '0s' && pb.imove === '0s', 'with reduced motion (as without) the new button does not move or fade');
    await dph.context.close();
  }

  check(errors.length === 0, `zero console errors and unhandled rejections${errors.length ? ': ' + errors.join(' | ') : ''}`);
  const unmocked = [...seen.other, ...Backend.all.flatMap((x) => x.unmocked)];
  check(unmocked.length === 0, `zero unmocked requests${unmocked.length ? ': ' + [...new Set(unmocked)].join(' | ') : ''}`);
  check(seen.supabase > 0, `backend requests were intercepted (${seen.supabase})`);
} catch (e) { check(false, 'test crashed: ' + e.stack); }
finally { await browser.close(); server.close(); }
if (failures.length) { console.error(`\n${failures.length} failure(s)`); process.exit(1); }
console.log('\nall host listings e2e checks passed');
