// Host Console: adding and editing places e2e with a fully mocked backend. Never touches a real Supabase project:
// every request to *.supabase.co is answered by the in-test Backend below, and anything unknown is aborted and fails the run.
// Covers: the "Add a property" panel as the page mounts it (on the page for a first place, in the dialog, and for a place handed
// over from the estimator), what it saves to which table, the panel surviving a redraw, the plain form that takes its place when
// the panel cannot be loaded, editing a place and a space, the quick "what do you rent here" buttons, and the header links.
// The lookup is a stand-in inside the test page (FAKE_SCAN below); one section runs the page's own lookup against services that all answer 503.
// Run: node tests/host-places.e2e.mjs
import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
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
      // the real amenity table is not in the repository: a page opened with ?listed=insideairbnb (private testing) gets the INVENTED one at its path
      if (rel === '/core/data/asking-prices-la.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(ROOT, 'core/tests/fixtures/asking-prices-fictional.js'), 'utf8').replace("'./feature-values-fictional.js'", "'./feature-values-la.js'")); }
      if (rel === '/core/data/feature-values-la.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(ROOT, 'core/tests/fixtures/feature-values-fictional.js'), 'utf8').replace("'../../airbnb-amenities.js'", "'../airbnb-amenities.js'")); }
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
function watch(page, errors, expectedError = () => false) {
  page.on('console', (m) => { if (m.type() === 'error' && !expectedError(m)) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e));
}
const hscroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const failures = []; const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures.push(msg); };
// ======================================================================= end shared harness
import { MAP_ADDRESS, PHOTO_REQUEST, mapScan, mockPhoto, tileValues, dragCorner, measuredOnPhoto, summarizeScanProfile } from './support/add-property-map.mjs';
import { helpFor } from '../core/data/site-help.js';
import { scanProperty } from '../estimate/quick-scan.js';
import { apartments, typedAt, STREET } from './support/apartments-world.mjs';
/** The unit the synthetic assessor record itself carries (null: none), for the real scan above. */
let recordUnit = null, parcel = 'apartments', identity = false; // identity: the county matches the address to that one parcel

const now = Date.now(); const iso = (ms) => new Date(ms).toISOString();
const empty = () => ({ profiles: [{ id: U, full_name: 'Test Host' }], properties: [], spaces: [], channel_listings: [], calendar_imports: [], calendar_feeds: [], reservations: [], booking_holds: [], booking_alerts: [], conflicts: [], earnings_ledger: [] });
const onePlace = () => ({ ...empty(),
  properties: [{ id: 'p1', title: 'Maple House', address: '1 Maple St', city: 'Los Angeles', state: 'CA', postal_code: '90001', timezone: 'America/Los_Angeles', created_at: iso(now - 9e9) }],
  spaces: [{ id: 's1', property_id: 'p1', parent_space_id: null, category: 'private_room', title: 'Guest room', quantity: 1, created_at: iso(now - 8e9) }] });

// The lookup is replaced by this fake in every test page (window.EVERYSPACE_FLAGS.scanProperty, the page's own test seam), so no
// test here looks up a real address. window.__scan records the calls; __scan.hold() makes the next answers wait for __scan.release().
const FAKE_SCAN = (mapResult) => {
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
    X.owner = [...(X.owner ?? []), opts.ownerType ?? null];
    opts.onProgress?.({ key: 'address', label: 'Finding the address', done: false });
    if (X.gate) await X.gate;
    opts.onProgress?.({ key: 'address', label: 'Finding the address', done: true });
    if (/nowhere/i.test(address)) return { ok: false, needsUnit: null, address, parts: split(address), type: null, facts: [], ideas: [] };
    if (mapResult) return { ...mapResult, address, parts: split(address) };
    // a lot with several homes: the REAL estimate/quick-scan.js, run by the test over synthetic county records (tests/support/apartments-world.mjs)
    if (/fixture way/i.test(address)) return window.__realScan(address, { unit: opts.unit ?? null, ownerType: opts.ownerType ?? null, residence: opts.residence ?? null, rulePlace: opts.rulePlace ?? '' });
    // the invented example house of the "Your spaces" tests, with its record and outlines, as the real scan gives them
    if (/200 Example St/i.test(address)) { const f = (await (await fetch('/core/tests/fixtures/spaces-recorded.json')).json()).house, P = (await import('/core/profile.js')).createProfile(); return { ok: true, needsUnit: null, address, parts: split(address), type: 'house', part: { scope: 'whole_said', unit: null, source: 'one_home' }, facts: [fact('bedrooms', 'Bedrooms', '3')], ideas: HOUSE, income: { residenceMatters: true }, profile: { ...P, attributes: { ...P.attributes, ...f.attributes }, geometry: f.geometry } }; }
    const evil = address.includes('<');
    return { ok: true, needsUnit: null, address, parts: split(address), type: 'house', part: { scope: 'whole_said', unit: null, source: 'one_home' }, // as the real scan says of one home on its lot
      facts: [fact('lot_area_sqft', 'Lot size', evil ? '<i>6,200</i> sq ft<img src=x onerror=window.__x=3>' : '6,200 sq ft'), fact('bedrooms', 'Bedrooms', '3')],
      ideas: evil ? EVIL : /cochran/i.test(address) ? COCHRAN : HOUSE,
      // as the real scan does for a found address: the bedrooms as a number, and where the home is (Woodland Hills here)
      ...(/corbin/i.test(address) ? { facts: [fact('lot_area_sqft', 'Lot size', '6,200 sq ft'), { ...fact('bedrooms', 'Bedrooms', '3'), value: 3 }], profile: { attributes: { location: { tag: 'measured', value: { lat: 34.176, lng: -118.562 } } } } } : {}) };
  } };
};

const { server, base } = await startServer();
const PAGE = `${base}/everyspace/host/`;
const errors = [];
const CORBIN = '5741 Corbin Avenue';
const seen = { supabase: 0, other: [], blockCdn: false, county: [], lookup: null,
  suggest: (q) => (/^5741/.test(q) ? [`${CORBIN}, Chatsworth, CA`, `${CORBIN}, Los Angeles, CA`] : []),
  candidates: (street) => (street === CORBIN ? [{ address: `${CORBIN}, Los Angeles, CA, 91356`, score: 100, location: { x: -118.56, y: 34.17 } }, { address: `${CORBIN}, Tarzana, CA, 91356`, score: 100, location: { x: -118.56, y: 34.17 } }] : []) };
const browser = await launchBrowser();
const session = JSON.stringify({ access_token: 'mock-token', refresh_token: 'r', user: { id: U, email: EMAIL } });
async function open(backend, { viewport = { width: 1280, height: 900 }, signedIn = true, fake = true, photo = false, expectedError } = {}) {
  const context = await browser.newContext({ viewport }); await wire(context, backend, seen);
  if (photo) await context.route(PHOTO_REQUEST, (route) => mockPhoto(route));
  if (fake) await context.exposeFunction('__realScan', (address, opts) => scanProperty(address, { ...opts, fetch: apartments(recordUnit, parcel, { identity }) }));
  if (fake) await context.addInitScript(FAKE_SCAN, photo ? mapScan() : null);
  if (signedIn) await context.addInitScript((s) => { try { if (!localStorage.getItem('mock-seeded')) { localStorage.setItem('mock-sb-session', s); localStorage.setItem('mock-seeded', '1'); } } catch {} }, session); // once per context: leaving an account reloads the page, which must not sign it back in
  const page = await context.newPage(); watch(page, errors, expectedError); return { context, page };
}
const SHOTS = process.env.HOST_SHOTS; if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `places-${name}.png`), fullPage: true }); };
const view = (page) => page.locator('main').innerText();
const expected = (re) => { for (let i = errors.length - 1; i >= 0; i--) if (re.test(errors[i])) errors.splice(i, 1); };
const goPlaces = async (page) => { await page.click('button[data-tab="places"]'); await page.waitForSelector('button[data-tab="places"][aria-current="page"]'); };
const posts = (b, table) => b.log.filter((l) => l.method === 'POST' && l.path === `/rest/v1/${table}`).map((l) => JSON.parse(l.body));
const patches = (b, table) => b.log.filter((l) => l.method === 'PATCH' && l.path === `/rest/v1/${table}`).map((l) => ({ query: l.query, body: JSON.parse(l.body) }));
const toastText = async (page) => { await page.waitForSelector('.toast'); return page.locator('.toast').innerText(); };
const HANDOFF = `#add=1&address=${encodeURIComponent('1829 South Cochran Avenue, Los Angeles, CA, 90019')}&spaces=${encodeURIComponent('backyard:Backyard|private_room:Private room|garden_plot:Garden bed space')}`;
const COCHRAN = '1829 South Cochran Avenue, Los Angeles, CA 90019';
// ---- the "Add a property" panel (host/add-property.js) as the page mounts it
const heading = (page, text, scope = '') => page.waitForFunction(([t, s]) => document.querySelector(`${s} .ap [data-ap="heading"]`)?.textContent === t, [text, scope]);
const found = (page, scope = '') => heading(page, "Here's what we found", scope);
const scans = (page) => page.evaluate(() => window.__scan.calls);
const ticked = (page) => page.locator('.ap [data-ap=idea]:has(input:checked) .ap-idea-name').allInnerTexts();
const linkRows = (page) => page.locator('.ap [data-ap=link]').evaluateAll((els) => els.map((li) => [li.dataset.state, li.dataset.channel ?? null, li.querySelector('select')?.value ?? null]));
// the dialog is closed and its `close` event (which ends the panel and drops a handed-over place) has been handled
const closed = async (page) => { await page.waitForSelector('dialog:not([open])', { state: 'attached' }); await page.evaluate(() => new Promise((r) => setTimeout(r, 30))); };
const noToast = (page) => page.evaluate(() => document.querySelector('.toast')?.remove());
// one minute passes on the page's clock: true when the background refresh ran (it reads every table again)
const minute = async (page, b) => {
  const n = b.count('GET', '/rest/v1/earnings_ledger'); await page.clock.fastForward(125000);
  for (let i = 0; i < 30 && b.count('GET', '/rest/v1/earnings_ledger') === n; i++) await page.waitForTimeout(50);
  await page.waitForTimeout(250); return b.count('GET', '/rest/v1/earnings_ledger') > n;
};

try {
  // ---------------------------------------------------------------- 1. first place: the panel is on the page; address, scan, ticks and links are saved with one button
  {
    const b = new Backend(empty()); const syncs = []; b.fn['calendar-sync'] = async (body) => { syncs.push(body); return { body: { synced: 1, results: [{ ok: true }] } }; };
    const { context, page } = await open(b);
    const asked = []; page.on('request', (r) => asked.push(new URL(r.url()).pathname));
    const mods = () => asked.filter((p) => /\/(host\/add-property\.js|estimate\/quick-scan\.js|estimate\/address-suggest\.js)$/.test(p));
    await page.goto(PAGE); await page.waitForSelector('.tabs'); await page.waitForSelector('#assistant');
    check(mods().length === 0 && asked.some((p) => p.endsWith('/host/add-property.css')), `on load the panel's styles are linked and none of its scripts is asked for (${mods()})`);
    await goPlaces(page); await page.waitForSelector('[data-add-slot] .ap input[name=address]');
    check(mods().length === 3, `opening Listings on an empty account loads the panel, the lookup and the suggestions, each once (${mods()})`);
    check(/Add your first place/.test(await view(page)) && await page.locator('form[data-form=place]').count() === 0, 'empty account: the add panel is on the page, in place of the old form');
    check(await page.locator('.ap [data-ap=cancel]').count() === 0 && await page.locator('[data-act=estimatefirst]').count() === 0, 'the first-place panel has no Cancel (there is nothing to go back to), and no “See what it could earn first”');
    check(seen.county.length === 0 && seen.other.length === 0 && (await scans(page)).length === 0, 'nothing is looked up before the host types');
    const addr = page.locator('[data-add-slot] input[name=address]');
    await addr.pressSequentially('5741 Corbin', { delay: 15 });
    await page.waitForSelector('[role="option"]');
    check(JSON.stringify(await page.locator('[role="option"]').allInnerTexts()) === JSON.stringify([`${CORBIN}, Los Angeles, CA 91356`, `${CORBIN}, Tarzana, CA 91356`]), `the address box offers the checked county suggestions (${JSON.stringify(await page.locator('[role="option"]').allInnerTexts())})`);
    await page.locator('[role="option"]').first().click();
    check(await addr.inputValue() === `${CORBIN}, Los Angeles, CA 91356` && (await scans(page)).length === 0 && b.count('POST', '/rest/v1/properties') === 0, 'choosing a suggestion fills the box; nothing is scanned or saved yet');
    await page.click('.ap [data-ap=scan]'); await found(page);
    check(JSON.stringify((await scans(page)).map((c) => c.address)) === JSON.stringify([`${CORBIN}, Los Angeles, CA 91356`]), 'pressing “Scan my property” looks that address up once');
    check(await page.locator('.ap [data-ap=fact]').count() === 2 && await page.locator('.ap [data-ap=idea]').count() === 5 && (await ticked(page)).length === 0, 'what the scan found is shown, and nothing starts ticked');
    for (const k of ['entire_home', 'private_room', 'pool']) await page.locator(`.ap [data-idea=${k}]`).check();
    const ICAL = 'https://www.airbnb.com/calendar/ical/12345.ics?s=abc';
    await page.locator('.ap [data-ap=paste]').fill(['https://www.airbnb.com/rooms/12345', ICAL, 'https://www.airbnb.com/rooms/99999', 'https://swimply.com/pooldetails/777', 'not a link', 'https://www.vrbo.com/555'].join('\n'));
    check(JSON.stringify(await linkRows(page)) === JSON.stringify([['listing', 'airbnb', 'idea:entire_home'], ['calendar', 'airbnb', 'idea:entire_home'], ['listing', 'airbnb', 'idea:entire_home'], ['listing', 'swimply', 'idea:pool'], ['ignored', null, null], ['listing', 'vrbo', 'idea:entire_home']]), `each pasted link is recognised and pointed at a ticked space (${JSON.stringify(await linkRows(page))})`);
    check((await page.locator('.ap [data-ap=summary]').innerText()) === '3 spaces and 3 sites will be added', 'the panel says what will be added');
    check(['properties', 'spaces', 'channel_listings', 'calendar_feeds', 'calendar_imports'].every((t) => b.count('POST', `/rest/v1/${t}`) === 0) && syncs.length === 0, 'nothing is saved before “Add property”');
    await shot(page, 'first-place-panel');
    await page.click('.ap [data-ap=add]');
    const toast = await toastText(page);
    check(toast === 'Property added with 3 spaces and 3 sites.' && await page.locator('.toast.done svg').count() === 1, `the note counts what was added (${toast})`);
    const [place] = posts(b, 'properties'); const placeId = b.db.properties[0].id;
    check(posts(b, 'properties').length === 1 && JSON.stringify(place) === JSON.stringify({ host_id: U, title: CORBIN, address: CORBIN, city: 'Los Angeles', state: 'CA', postal_code: '91356', timezone: 'America/Los_Angeles' }), `the place is saved with its parts; the name is the street (${JSON.stringify(place)})`);
    const sp = posts(b, 'spaces'); const id = (cat) => b.db.spaces.find((s) => s.category === cat).id;
    check(JSON.stringify(sp.map((s) => [s.category, s.title])) === JSON.stringify([['entire_home', 'Whole home'], ['private_room', 'Private room'], ['pool', 'Pool by the hour']]) && sp.every((s) => s.property_id === placeId && s.quantity === 1), 'three spaces are saved for that place, the whole home first');
    check(sp[1].parent_space_id === id('entire_home') && sp[0].parent_space_id === null && sp[2].parent_space_id === null, 'the room sits inside the whole home; the pool does not');
    const ls = posts(b, 'channel_listings');
    check(JSON.stringify(ls) === JSON.stringify([{ space_id: id('entire_home'), channel: 'airbnb', status: 'live', booking_mode: 'request', url: 'https://www.airbnb.com/rooms/12345' }, { space_id: id('pool'), channel: 'swimply', status: 'live', booking_mode: 'request', url: 'https://swimply.com/pooldetails/777' }, { space_id: id('entire_home'), channel: 'vrbo', status: 'live', booking_mode: 'request', url: 'https://www.vrbo.com/555' }]), `the first link for a space and site adds the site, with the listing's address (${JSON.stringify(ls)})`);
    check(JSON.stringify(posts(b, 'calendar_feeds')) === JSON.stringify([{ space_id: id('entire_home'), for_channel: 'airbnb' }, { space_id: id('pool'), for_channel: 'swimply' }, { space_id: id('entire_home'), for_channel: 'vrbo' }]), 'each added site gets its Everyspace calendar link');
    const lp = patches(b, 'channel_listings');
    check(lp.length === 1 && lp[0].query.includes(`space_id=eq.${id('entire_home')}`) && lp[0].query.includes('channel=eq.airbnb') && JSON.stringify(lp[0].body) === JSON.stringify({ url: 'https://www.airbnb.com/rooms/99999' }), `a later listing link for the same space and site updates its address (${JSON.stringify(lp)})`);
    const imp = b.log.filter((l) => l.method === 'POST' && l.path === '/rest/v1/calendar_imports');
    check(imp.length === 1 && imp[0].query.includes('on_conflict=space_id%2Cchannel') && JSON.stringify(JSON.parse(imp[0].body)) === JSON.stringify({ space_id: id('entire_home'), channel: 'airbnb', url: ICAL }), `the calendar link is saved for its space and site (${imp.map((l) => l.query + l.body)})`);
    check(JSON.stringify(syncs) === JSON.stringify([{ space_id: id('entire_home') }]), `the calendar that was connected is read once, for its space only (${JSON.stringify(syncs)})`);
    const card = page.locator(`#place-${placeId}`);
    check(await page.locator('[data-add-slot]').count() === 0 && (await card.locator('[data-place-address]').innerText()) === `${CORBIN}, Los Angeles, CA 91356`, 'the panel gives way to the place card, which shows the whole address');
    check(await card.locator('a[data-earn]').getAttribute('href') === `../estimate/#address=${encodeURIComponent(`${CORBIN}, Los Angeles, CA 91356`)}`, 'the place still links to its estimate');
    check(await card.locator('h3').count() === 3 && await card.locator('[data-act=editspace]').count() === 3, 'each space is listed with an Edit button');
    check(/Listed on Airbnb and Vrbo/.test(await page.locator(`#space-${id('entire_home')} .lstatus`).innerText()) && /Listed on Swimply/.test(await page.locator(`#space-${id('pool')} .lstatus`).innerText()) && await page.locator(`#space-${id('entire_home')} form[data-form=import] input`).first().inputValue() === ICAL, 'each space shows the sites it was added with, and the calendar link that was pasted');
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('everyspace.ideas')));
    check(JSON.stringify({ [placeId]: kept[placeId].map(({ key, label, lowCents, highCents }) => ({ key, label, lowCents, highCents })) }) === JSON.stringify({ [placeId]: [{ key: 'entire_home', label: 'Whole home', lowCents: 2400000, highCents: 5200000 }, { key: 'private_room', label: 'Private room', lowCents: 434400, highCents: 1218000 }, { key: 'pool', label: 'Pool by the hour', lowCents: 400000, highCents: 1250000 }, { key: 'parking_spot', label: 'Driveway parking', lowCents: 60000, highCents: 180000 }, { key: 'adu', label: 'Guest house', lowCents: 1800000, highCents: 3600000 }] }), `the scan's ideas are kept for that place in this browser (${JSON.stringify(kept)})`);
    check(kept[placeId].every((x) => x.fromScan === true && typeof x.rulesApplied === 'boolean'), 'each kept idea is marked as worked out here, with whether local rules were applied to it');
    await page.evaluate(() => scrollTo(0, 0)); await shot(page, 'listings-after-add');
    await context.close();
  }

  // ---------------------------------------------------------------- 1b. the panel on the page survives the page redrawing itself
  {
    const b = new Backend(empty()); const { context, page } = await open(b); await page.clock.install();
    await page.goto(PAGE); await page.waitForSelector('.tabs'); await page.waitForSelector('#assistant'); await goPlaces(page);
    await page.waitForSelector('[data-add-slot] .ap input[name=address]');
    const mark = () => page.evaluate(() => {
      const slot = document.querySelector('#app [data-add-slot]');
      window.__panelBefore = { slot, panel: slot.querySelector('.ap'), findings: [...slot.querySelectorAll('[data-ap=fact], [data-ap=idea]')] };
      document.querySelector('header .logo').__old = true;
    });
    const same = () => page.evaluate(() => document.querySelector('#app [data-add-slot] .ap') === window.__panelBefore.panel);
    const redrawn = () => page.evaluate(() => document.querySelector('header .logo').__old === undefined);
    const sameFindings = () => page.evaluate(() => {
      const current = document.querySelector('#app [data-add-slot]');
      const old = window.__panelBefore;
      const findings = [...current.querySelectorAll('[data-ap=fact], [data-ap=idea]')];
      return current === old.slot && findings.length === old.findings.length && findings.every((node, i) => node === old.findings[i] && node.getAnimations().length === 0);
    });
    await page.evaluate(() => window.__scan.hold()); await mark();
    await page.fill('[data-add-slot] input[name=address]', '12 Elm St, Pasadena, CA 91101'); await page.click('.ap [data-ap=scan]'); await heading(page, 'Scanning your property');
    check(await minute(page, b) && await redrawn() && await same() && (await page.locator('.ap [data-ap=heading]').innerText()) === 'Scanning your property' && await page.locator('.ap [data-ap=stages] li').count() === 1, 'a redraw during a scan keeps the panel in place and the scan running');
    await page.evaluate(() => window.__scan.release()); await found(page);
    check((await scans(page)).length === 1 && await same(), 'the scan that was running finishes in that panel; it is not started again');
    check(await page.locator('[data-ap=photo]').count() === 0, 'findings render with no map when the scan supplies no profile');
    await page.locator('.ap [data-idea=parking_spot]').check(); await page.locator('.ap [data-ap=more] summary').click(); await page.locator('.ap [data-idea=adu]').check();
    await page.locator('.ap [data-ap=paste]').fill('https://www.airbnb.com/rooms/1\nmy own notes'); await page.locator('.ap [data-ap=link-space]').selectOption('new:studio');
    const state = () => page.evaluate(() => ({ ticks: [...document.querySelectorAll('.ap [data-idea]')].filter((i) => i.checked).map((i) => i.dataset.idea), text: document.querySelector('.ap [data-ap=paste]').value,
      rows: [...document.querySelectorAll('.ap [data-ap=link]')].map((li) => [li.dataset.state, li.querySelector('select')?.value ?? null]), more: document.querySelector('.ap [data-ap=more]').open, summary: document.querySelector('.ap [data-ap=summary]').textContent }));
    const before = JSON.stringify(await state());
    await page.locator('.ap [data-ap=paste]').focus();
    check(!(await minute(page, b)), 'the background refresh waits while the caret is in the links box');
    await page.locator('.ap [data-idea=pool]').focus(); await mark();
    check(await minute(page, b) && await redrawn() && await same() && await sameFindings(), 'the minute refresh leaves the slot, every tile and every idea card in place');
    check(JSON.stringify(await state()) === before && before === JSON.stringify({ ticks: ['parking_spot', 'adu'], text: 'https://www.airbnb.com/rooms/1\nmy own notes', rows: [['listing', 'new:studio'], ['ignored', null]], more: true, summary: '3 spaces and 1 site will be added' }), `the ticks, the pasted text, the link rows and the chosen space are all as they were (${JSON.stringify(await state())})`);
    check(await page.evaluate(() => document.activeElement?.dataset.idea) === 'pool', 'the keyboard focus is back where it was');
    await mark(); await page.evaluate(() => render()); // any other redraw (a helper module arriving, a note's follow-up) goes the same way
    check(await redrawn() && await same() && await sameFindings() && JSON.stringify(await state()) === before, 'other redraws preserve the same unanimated findings, selections and links');
    await page.click('button[data-tab="today"]'); await page.waitForSelector('button[data-tab="today"][aria-current="page"]'); await goPlaces(page);
    check(await same() && JSON.stringify(await state()) === before, 'going to another tab and back keeps it as well');
    await page.click('.ap [data-ap=add]'); await page.waitForSelector('.place');
    check(JSON.stringify(posts(b, 'spaces').map((s) => [s.category, s.title])) === JSON.stringify([['parking_spot', 'Driveway parking'], ['adu', 'Guest house'], ['studio', 'Studio / workspace']]) && posts(b, 'channel_listings')[0].space_id === b.db.spaces.find((s) => s.category === 'studio').id, 'and what is saved afterwards is exactly what was ticked and chosen');
    await context.close();
  }

  // The actual Listings panel uses the estimator photo and preserves the drag during a page redraw.
  for (const width of [1280, 390]) {
    const b = new Backend(empty());
    const { context, page } = await open(b, { viewport: { width, height: width === 390 ? 844 : 900 }, photo: true });
    await page.goto(PAGE); await page.waitForSelector('.tabs'); await goPlaces(page);
    await page.fill('[data-add-slot] input[name=address]', MAP_ADDRESS);
    await page.click('[data-add-slot] [data-ap=scan]');
    await found(page);
    const map = page.locator('[data-add-slot] [data-ap=photo]');
    await map.locator('.lm-img:not([hidden])').waitFor();
    check(await map.getByRole('heading', { name: 'Check it on the photo' }).isVisible() && await hscroll(page) <= 0, 'the photo is visible and fits at ' + width + ' px');
    if (SHOTS && width === 390) {
      // Capture the phone viewport after scrolling to the findings. In a full
      // page screenshot the fixed nav would land across the photo heading.
      await page.locator('[data-ap=heading]').evaluate((el) => {
        const header = document.querySelector('header.top').getBoundingClientRect().height;
        window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - header - 12);
      });
      await page.screenshot({ path: path.join(SHOTS, 'places-property-photo-390.png') });
    } else {
      await shot(page, 'property-photo-' + width);
    }

    if (width === 1280) {
      const before = await tileValues(page);
      await page.locator('[data-idea=backyard]').check();
      await page.evaluate(() => {
        window.__oldPhoto = document.querySelector('[data-ap=photo] .lm-img');
        window.__oldBedroom = document.querySelector('[data-ap=fact][data-fact=bedrooms]');
        window.__oldIdea = document.querySelector('[data-ap=idea][data-key=private_room]');
      });
      await dragCorner(page, 'back', 15, 43, { duringDrag: () => page.evaluate(() => render()) });
      const measured = await measuredOnPhoto(page);
      const fmt = measured.back_yard_sqft.toLocaleString('en-US') + ' sq ft';
      await page.waitForFunction((text) => document.querySelector('[data-ap=fact][data-fact=back_yard_sqft] .ap-fact-text').textContent === text, fmt);
      const after = await tileValues(page);
      const changed = Object.keys(before).filter((key) => before[key] !== after[key]);
      const expected = mapScan().facts.filter(({ key, value }) =>
        (key === 'back_yard_sqft' || key === 'usable_front_yard_sqft' || key === 'usable_yard_sqft' || key === 'front_yard_sqft') && measured[key] !== value).map((f) => f.key);
      assert.deepEqual(changed, expected, 'the back-yard drag changes exactly its dependent tiles');
      for (const key of changed) assert.equal(after[key], measured[key].toLocaleString('en-US') + ' sq ft', key);
      check(changed.includes('back_yard_sqft') && await page.locator('[data-idea=backyard]').isChecked(), 'the drag changes the back yard and keeps the host’s selection');
      check(await page.evaluate(() => window.__oldPhoto === document.querySelector('[data-ap=photo] .lm-img')
        && window.__oldBedroom === document.querySelector('[data-ap=fact][data-fact=bedrooms]')
        && window.__oldIdea === document.querySelector('[data-ap=idea][data-key=private_room]')), 'the redraw during the drag leaves the photo, unrelated tile and idea card in place');
      const updated = summarizeScanProfile(mapScan().profile, { type: 'house', owner: { back_yard_sqft: { value: measured.back_yard_sqft, unit: 'sqft' } } });
      const backyard = updated.ideas.find((i) => i.key === 'backyard');
      const yearly = (cents) => '$' + Math.round(cents / 100).toLocaleString('en-US');
      const card = page.locator('[data-ap=idea][data-key=backyard]');
      assert.equal(await card.locator('.ap-idea-why').innerText(), backyard.why);
      assert.equal(await card.locator('.ap-idea-range').innerText(), 'about ' + yearly(backyard.lowCents) + ' to ' + yearly(backyard.highCents) + ' a year');
      if (SHOTS) await page.evaluate(() => window.scrollTo(0, 0));
      await shot(page, 'property-photo-edit-1280');
    }
    await context.close();
  }

  // ---------------------------------------------------------------- 2. another place by dialog: nothing found -> filled in by hand; what cannot be saved is named
  {
    const b = new Backend(onePlace()); const { context, page } = await open(b);
    await page.goto(PAGE); await page.waitForSelector('.tabs'); await goPlaces(page);
    check(await page.locator('[data-add-slot]').count() === 0 && await page.locator('#place-p1 a[data-earn]').count() === 1 && (await page.locator('#place-p1 a[data-earn]').innerText()) === 'See what it could earn', 'an account with a place has no panel on the page; each place keeps “See what it could earn”');
    await page.click('[data-act=addplace]'); await page.waitForSelector('dialog[open] .ap input[name=address]');
    check(await page.evaluate(() => document.activeElement.name === 'address' && Boolean(document.activeElement.closest('dialog[open] .ap'))), 'the dialog opens with the address box focused');
    check(await page.locator('dialog form[data-form=place]').count() === 0 && await page.locator('dialog [data-act=estimatefirst]').count() === 0 && await page.locator('dialog .ap [data-ap=cancel]').count() === 1, 'the dialog holds the add panel, with Cancel, and no “See what it could earn first”');
    await page.click('dialog [data-ap=scan]');
    check((await page.locator('dialog .ap-note').innerText()) === 'Type the address first.' && (await scans(page)).length === 0 && b.count('POST', '/rest/v1/properties') === 0, 'an empty address is refused in plain words; nothing is looked up or sent');
    await page.fill('dialog input[name=address]', '99 Nowhere Rd, Pasadena, CA 91101'); await page.click('dialog [data-ap=scan]'); await heading(page, 'Add what you rent here.', 'dialog');
    const pv = (n) => page.locator(`dialog [data-ap=place-fields] input[name=${n}]`).inputValue();
    check(await pv('city') === 'Pasadena' && await pv('state') === 'CA' && await pv('zip') === '91101' && await page.locator('dialog [data-ap=kinds] input').count() === 10 && await page.locator('dialog [data-ap=kinds] input:checked').count() === 0, 'when the lookup finds nothing, the typed address is split into its parts and the kinds of space are offered, none ticked');
    await page.fill('dialog input[name=state]', 'c1');
    await page.click('dialog [data-ap=add]'); await closed(page);
    const place = posts(b, 'properties')[0];
    check(JSON.stringify(place) === JSON.stringify({ host_id: U, title: '99 Nowhere Rd', address: '99 Nowhere Rd', city: 'Pasadena', postal_code: '91101', timezone: 'America/Los_Angeles' }), `the place is saved with its parts; a state that is not two letters is left out (${JSON.stringify(place)})`);
    check((await toastText(page)) === 'Property added. Now add what you rent there.' && b.count('POST', '/rest/v1/spaces') === 0, 'with nothing ticked only the place is added');
    const card = page.locator(`#place-${b.db.properties[1].id}`);
    check(await card.locator('[data-act=quickspace]').count() === 9, 'a place with no spaces offers quick buttons');
    await shot(page, 'quick-buttons');
    await card.locator('[data-act=quickspace][data-type=pool]').click(); await page.waitForFunction((id) => document.querySelectorAll(`#place-${id} h3`).length === 1, b.db.properties[1].id);
    const pool = posts(b, 'spaces')[0];
    check(pool.title === 'Pool' && pool.category === 'pool' && pool.property_id === b.db.properties[1].id && await card.locator('[data-act=quickspace]').count() === 0, 'one tap adds that space, and the quick buttons give way to it');
    await noToast(page);
    // Cancel closes the dialog without saving, whatever was ticked or pasted
    await page.click('[data-act=addplace]'); await page.waitForSelector('dialog[open] .ap input[name=address]');
    check(await page.locator('dialog input[name=address]').inputValue() === '', 'each “Add a place” starts with an empty panel');
    await page.fill('dialog input[name=address]', '12 Elm St, Pasadena, CA 91101'); await page.click('dialog [data-ap=scan]'); await found(page, 'dialog');
    await page.locator('dialog [data-idea=pool]').check(); await page.locator('dialog [data-idea=parking_spot]').check(); await page.locator('dialog [data-ap=paste]').fill('https://swimply.com/pooldetails/777\nhttps://www.airbnb.com/rooms/12345');
    const box = await page.locator('dialog[open]').boundingBox();
    check(box.x >= 0 && box.x + box.width <= 1280 && box.width > 700 && await hscroll(page) <= 0, `the dialog is wide enough for what was found and fits the screen (${Math.round(box.width)} px)`);
    await shot(page, 'dialog-after-scan-1280');
    await page.click('dialog [data-ap=cancel]'); await closed(page);
    check(b.count('POST', '/rest/v1/properties') === 1 && b.count('POST', '/rest/v1/spaces') === 1 && await page.locator('dialog [data-ap]').count() === 0, 'Cancel closes the panel, ends it, and saves nothing');
    // the place itself cannot be saved: the panel says so and its button works again
    await page.click('[data-act=addplace]'); await page.waitForSelector('dialog[open] .ap input[name=address]');
    await page.fill('dialog input[name=address]', '12 Elm St, Pasadena, CA 91101'); await page.click('dialog [data-ap=scan]'); await found(page, 'dialog');
    for (const k of ['pool', 'parking_spot', 'entire_home']) await page.locator(`dialog [data-idea=${k}]`).check();
    await page.locator('dialog [data-ap=paste]').fill('https://swimply.com/pooldetails/777\nhttps://www.airbnb.com/rooms/12345');
    b.fail['POST properties'] = { status: 500, message: 'upstream unavailable' };
    await page.click('dialog [data-ap=add]'); await page.waitForFunction(() => document.querySelector('dialog [data-ap=error]')?.textContent);
    check((await page.locator('dialog [data-ap=error]').innerText()) === 'upstream unavailable' && await page.locator('dialog[open]').count() === 1 && await page.locator('dialog [data-ap=add]').isEnabled() && (await page.locator('dialog [data-ap=add]').innerText()) === 'Add property', 'when the place cannot be saved the panel stays open, says why in the page\'s words, and the button works again');
    check(b.db.properties.length === 2 && b.count('POST', '/rest/v1/spaces') === 1 && JSON.stringify(await ticked(page)) === JSON.stringify(['Whole home', 'Pool by the hour', 'Driveway parking']), 'nothing else was sent, and the ticks are still there');
    expected(/status of 500/);
    // a space that cannot be saved is named; the place, the other spaces and their sites are added
    delete b.fail['POST properties']; b.fail['POST spaces'] = (body) => (body.title === 'Pool by the hour' ? { status: 500, message: 'boom' } : null);
    await page.click('dialog [data-ap=add]'); await closed(page); await page.waitForSelector('.toast.bad');
    const said = await page.locator('.toast').innerText();
    check(said === 'Property added with 2 spaces and 1 site, but Pool by the hour couldn\'t be added. Use “Add a space”.', `a space that fails to save is named and the rest are counted (${said})`);
    const elm = b.db.properties[2]; const saved = b.db.spaces.filter((s) => s.property_id === elm.id);
    check(elm.address === '12 Elm St' && JSON.stringify(saved.map((s) => s.category)) === JSON.stringify(['entire_home', 'parking_spot']) && JSON.stringify(posts(b, 'channel_listings')) === JSON.stringify([{ space_id: saved[0].id, channel: 'airbnb', status: 'live', booking_mode: 'request', url: 'https://www.airbnb.com/rooms/12345' }]), `the place and the other spaces are added; the link for the space that failed is left out, the other is saved (${JSON.stringify(posts(b, 'channel_listings'))})`);
    check(await page.locator(`#place-${elm.id} h3`).count() === 2, 'the new place shows the spaces that were added');
    expected(/status of 500/); delete b.fail['POST spaces']; await noToast(page);

    // ---- 3. edit a place and a space (the plain form, as before)
    await page.click('#place-p1 [data-act=editplace]'); await page.waitForSelector('dialog[open] #place-address');
    const dv = (n) => page.locator(`dialog [name="${n}"]`).inputValue();
    check(await dv('address') === '1 Maple St' && await dv('city') === 'Los Angeles' && await dv('title') === 'Maple House' && await dv('postal_code') === '90001' && await page.locator('dialog .picks-set').count() === 0, 'Edit opens the place with its values and no space tick-list');
    await page.fill('dialog [name=title]', 'Maple bungalow'); await page.fill('dialog [name=city]', 'Tarzana'); await page.selectOption('dialog [name=timezone]', 'America/Denver');
    await page.click('dialog [type=submit]'); await closed(page);
    const pp = patches(b, 'properties')[0];
    check(pp.query.includes('id=eq.p1') && pp.body.title === 'Maple bungalow' && pp.body.city === 'Tarzana' && pp.body.address === '1 Maple St' && pp.body.timezone === 'America/Denver', `the edit is saved to that place only (${JSON.stringify(pp)})`);
    check(/Maple bungalow/.test(await page.locator('#place-p1 h2').innerText()) && (await page.locator('#place-p1 [data-place-address]').innerText()) === '1 Maple St, Tarzana, CA 90001', 'the card shows the edited place');
    await page.click('#space-s1 [data-act=editspace]'); await page.waitForSelector('dialog[open] [name=title]');
    // "Edit" on a card is now "Edit listing": one editor whose Basics part saves by its own button and stays open for the other parts
    await page.fill('dialog [name=title]', 'Back bedroom'); await page.fill('dialog [name=quantity]', '2'); await page.click('dialog [type=submit]');
    await page.waitForFunction(() => document.querySelector('dialog [data-saved=basics]')?.textContent === 'Saved.');
    await page.click('dialog [data-act=close]'); await closed(page);
    const sp = patches(b, 'spaces')[0];
    check(sp.query.includes('id=eq.s1') && sp.body.title === 'Back bedroom' && sp.body.quantity === 2 && sp.body.category === 'private_room', `a space can be renamed (${JSON.stringify(sp)})`);
    check(/Back bedroom/.test(await page.locator('#space-s1 h3').innerText()), 'the space shows its new name');
    await context.close();
  }
  { // the sign-in ran out while the panel was open: pressing the button ends the session, as elsewhere in the page
    const b = new Backend(onePlace()); const { context, page } = await open(b);
    await page.goto(PAGE); await page.waitForSelector('.tabs'); await goPlaces(page);
    await page.click('[data-act=addplace]'); await page.waitForSelector('dialog[open] .ap input[name=address]');
    await page.fill('dialog input[name=address]', '12 Elm St, Pasadena, CA 91101'); await page.click('dialog [data-ap=scan]'); await found(page, 'dialog');
    b.jwtExpired = true; await page.click('dialog [data-ap=add]'); await page.waitForSelector('#authForm');
    check((await page.locator('#authMsg').innerText()) === 'Your session ended. Please sign in again.' && await page.locator('dialog[open]').count() === 0 && b.db.properties.length === 1, 'an expired sign-in ends the session with the usual sentence, and nothing is added');
    expected(/status of 401/);
    await context.close();
  }

  // ---------------------------------------------------------------- 4. handed over from the estimator, signed in
  {
    const b = new Backend(onePlace()); const { context, page } = await open(b);
    await page.goto(PAGE + HANDOFF); await page.waitForSelector('dialog[open] [data-from-estimate]');
    check(await page.evaluate(() => location.hash) === '', 'the address is taken out of the address bar');
    await found(page, 'dialog');
    check(JSON.stringify(await scans(page)) === JSON.stringify([{ address: COCHRAN, picked: null, unit: null }]) && (await page.locator('dialog [data-ap=where] .ap-where-text').innerText()) === COCHRAN, 'the address from the estimate is scanned straight away, once, without another press');
    check(JSON.stringify(await ticked(page)) === JSON.stringify(['Backyard', 'Private room', 'Garden bed space']) && await page.locator('dialog [data-ap=idea]').count() === 5 && await page.locator('dialog [data-ap=more]').evaluate((d) => d.open), `the ideas ticked in the estimate arrive ticked, and only those (${JSON.stringify(await ticked(page))})`);
    check(/Nothing is saved until you press “Add property”\./.test(await page.locator('dialog [data-from-estimate]').innerText()), 'the dialog says where the address came from and that nothing is saved yet');
    await shot(page, 'handoff-dialog');
    check(b.count('POST', '/rest/v1/properties') === 0 && b.count('POST', '/rest/v1/spaces') === 0, 'arriving saves nothing');
    await page.click('dialog [data-ap=add]'); await closed(page);
    const place = posts(b, 'properties')[0]; const sp = posts(b, 'spaces');
    check(place.address === '1829 South Cochran Avenue' && place.title === '1829 South Cochran Avenue' && place.city === 'Los Angeles' && place.state === 'CA' && place.postal_code === '90019', 'the place is added once the host presses the button');
    check(JSON.stringify(sp.map((s) => [s.category, s.title])) === JSON.stringify([['backyard', 'Backyard'], ['private_room', 'Private room'], ['other', 'Garden bed space']]) && sp.every((s) => s.parent_space_id === null), `its ideas become spaces (an idea with no matching kind is "Other"); with no whole home the room stands alone (${JSON.stringify(sp.map((s) => [s.category, s.title]))})`);
    check(await page.evaluate(() => sessionStorage.length) === 0, 'the handed-over address is dropped once used');
    await page.reload(); await page.waitForSelector('.tabs'); await page.waitForTimeout(300);
    check(await page.locator('dialog[open]').count() === 0 && b.count('POST', '/rest/v1/properties') === 1 && (await scans(page)).length === 0, 'a reload does not offer it again');
    await context.close();
  }
  { // Escape drops it
    const b = new Backend(onePlace()); const { context, page } = await open(b);
    await page.goto(PAGE + HANDOFF); await page.waitForSelector('dialog[open] [data-from-estimate]'); await found(page, 'dialog');
    await page.keyboard.press('Escape'); await closed(page);
    check(await page.evaluate(() => sessionStorage.length) === 0 && b.count('POST', '/rest/v1/properties') === 0, `closing the panel drops the handed-over address and saves nothing (${await page.evaluate(() => JSON.stringify(Object.entries(sessionStorage)))}, ${b.count('POST', '/rest/v1/properties')})`);
    await page.click('[data-act=addplace]'); await page.waitForSelector('dialog[open] .ap input[name=address]');
    check(await page.locator('dialog input[name=address]').inputValue() === '' && await page.locator('dialog [data-from-estimate]').count() === 0, 'the next “Add a place” starts empty');
    await context.close();
  }

  // ---------------------------------------------------------------- 5. handed over while signed out: the sign-in screen says so, and the panel follows sign-in
  {
    const b = new Backend(empty()); const { context, page } = await open(b, { signedIn: false, viewport: { width: 390, height: 844 } });
    await page.goto(PAGE + HANDOFF); await page.waitForSelector('#authForm');
    const note = await page.locator('[data-pending]').innerText();
    check(/^Sign in to add 1829 South Cochran Avenue, Los Angeles, CA 90019 to your places\. Nothing is saved until you press “Add property”\./.test(note), `the sign-in screen says what is waiting (${note})`);
    check(await hscroll(page) <= 0, 'phone: the sign-in screen with the note does not scroll sideways');
    await shot(page, 'signin-note-390');
    await page.reload(); await page.waitForSelector('#authForm [name=email]'); // the address is no longer in the link: it and the ticked ideas come back from this tab's storage
    check(JSON.stringify(await page.evaluate(() => JSON.parse(sessionStorage.getItem('everyspace.pendingPlace')).keys)) === JSON.stringify(['backyard', 'private_room', 'garden_plot']) && await page.locator('[data-pending]').count() === 1, 'the ideas ticked in the estimate are kept with the address while the host signs in');
    check((await scans(page)).length === 0 && seen.other.length === 0, 'nothing is looked up before sign-in');
    await page.fill('#authForm [name=email]', EMAIL); await page.fill('#authForm [name=password]', PASSWORD); await page.click('#authForm [type=submit]');
    await page.waitForSelector('button[data-tab="places"][aria-current="page"]'); await found(page, '[data-add-slot]');
    check(JSON.stringify((await scans(page)).map((c) => c.address)) === JSON.stringify([COCHRAN]) && JSON.stringify(await ticked(page)) === JSON.stringify(['Backyard', 'Private room', 'Garden bed space']), 'after sign-in an empty account lands on the panel, already scanned, with the estimate\'s ideas ticked');
    check(await page.locator('[data-add-slot] [data-ap=cancel]').count() === 1 && b.count('POST', '/rest/v1/properties') === 0, 'it can still be cancelled, and nothing is saved yet');
    check(await hscroll(page) <= 0, 'phone: the panel with what was found does not scroll sideways');
    await shot(page, 'inline-found-390');
    await page.click('[data-add-slot] [data-ap=cancel]'); await page.waitForSelector('[data-add-slot] input[name=address]');
    check(await page.locator('[data-add-slot] input[name=address]').inputValue() === '' && await page.evaluate(() => sessionStorage.length) === 0 && await page.locator('[data-add-slot] [data-ap=cancel]').count() === 0, 'Cancel empties the panel and drops the address');
    check(await hscroll(page) <= 0, 'phone: the empty panel does not scroll sideways');
    await shot(page, 'inline-empty-390');
    await context.close();
  }
  { // "Not now" on the sign-in screen
    const b = new Backend(empty()); const { context, page } = await open(b, { signedIn: false });
    await page.goto(PAGE + HANDOFF); await page.waitForSelector('[data-pending]');
    await page.click('[data-act=droppending]');
    check(await page.locator('[data-pending]').count() === 0 && await page.evaluate(() => sessionStorage.length) === 0, '“Not now” removes the note and drops the address');
    await page.fill('#authForm [name=email]', EMAIL); await page.fill('#authForm [name=password]', PASSWORD); await page.click('#authForm [type=submit]'); await page.waitForSelector('.tabs'); await page.waitForTimeout(300);
    check(await page.locator('button[data-tab="today"][aria-current="page"]').count() === 1 && (await scans(page)).length === 0, 'and signing in afterwards offers nothing');
    await context.close();
  }
  { // what arrives in the link, what the lookup returns and what is pasted are text, never markup; junk is ignored
    const b = new Backend(onePlace()); const { context, page } = await open(b);
    const evil = `#add=1&address=${encodeURIComponent('<img src=x onerror=window.__x=1> 5 Elm St, Pasadena, CA 91101')}&spaces=${encodeURIComponent('pool:<b>Pool</b>|../../x:Bad|javascript:alert(1)|:nokey|backyard')}`;
    await page.goto(PAGE + evil); await page.waitForSelector('dialog[open] [data-from-estimate]'); await found(page, 'dialog');
    check(JSON.stringify(await page.evaluate(() => JSON.parse(sessionStorage.getItem('everyspace.pendingPlace')).keys)) === JSON.stringify(['pool', 'javascript', 'backyard']), 'only well-formed idea keys are kept');
    await page.locator('dialog [data-ap=paste]').fill('https://airbnb.com/rooms/1"><img src=x onerror=window.__x=4>\njavascript:alert(1)\nhttps://www.airbnb.com/rooms/7?x=<b>');
    check(await page.evaluate(() => window.__x) === undefined && await page.locator('dialog img, dialog b, dialog i').count() === 0, 'markup in the link, in what the lookup returns and in what is pasted is shown as text');
    check(JSON.stringify(await ticked(page)) === JSON.stringify(['<b>Pool</b><img src=x onerror=window.__x=2>', 'Backyard']) && /<img src=x onerror=window\.__x=1> 5 Elm St/.test(await page.locator('dialog [data-ap=where]').innerText()), 'the ticked ideas and the address read exactly as they arrived');
    check(JSON.stringify((await linkRows(page)).map((r) => r[0])) === JSON.stringify(['ignored', 'ignored', 'listing']), 'a pasted line that is not a plain link to a known site is set aside');
    await page.click('dialog [data-ap=add]'); await closed(page); await page.waitForSelector('.toast');
    check(await page.evaluate(() => window.__x) === undefined && await page.locator('main img, main h2 b, main h3 b, .toast b, .toast img').count() === 0 && /<b>Pool<\/b>/.test(await page.locator('main').innerText()), 'once saved, the place and its spaces still show it as text');
    check(posts(b, 'channel_listings')[0].url === 'https://www.airbnb.com/rooms/7?x=%3Cb%3E', `a saved listing address is the link itself, encoded (${posts(b, 'channel_listings')[0].url})`);
    await context.close();
  }
  { // an empty or missing address in the link is ignored
    const b = new Backend(onePlace()); const { context, page } = await open(b);
    await page.goto(PAGE + '#add=1&address=%20%20'); await page.waitForSelector('.tabs'); await page.waitForTimeout(300);
    check(await page.locator('dialog[open]').count() === 0 && await page.evaluate(() => sessionStorage.length) === 0 && (await scans(page)).length === 0, 'a link with no address does nothing');
    await context.close();
  }

  // ---------------------------------------------------------------- 5b. the spaces picked under "Your spaces" arrive as drafts
  {
    const EXAMPLE = '200 Example St, Los Angeles, CA 90012', picks = JSON.stringify({ v: 1, picks: { rooms: 'lease', garage: 'storage' }, said: {}, owner: {} });
    const link = `#add=1&address=${encodeURIComponent(EXAMPLE)}&spaces=${encodeURIComponent('entire_home:Whole home|pool:Pool')}&picks=${encodeURIComponent(picks)}`;
    const drafts = (page) => page.locator('.ap [data-draft]').evaluateAll((els) => els.map((e) => [e.dataset.draft, e.querySelector('input')?.checked ?? 'saved']));
    const kept = (page) => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('everyspace.listing.')).map((k) => [k.slice('everyspace.listing.'.length), JSON.parse(localStorage.getItem(k))])));
    const cityAnswers = async (context) => { await context.route('https://data.lacity.org/**', (r) => r.fulfill({ contentType: 'application/json', headers: CORS_H, body: '[]' })); await context.route(PHOTO_REQUEST, (route) => mockPhoto(route)); };
    const b = new Backend(empty()); const { context, page } = await open(b, { signedIn: false, viewport: { width: 390, height: 844 } }); await cityAnswers(context);
    await page.goto(PAGE + link); await page.waitForSelector('#authForm');
    check((await kept(page), Object.keys(await kept(page)).length) === 0 && JSON.stringify(await page.evaluate(() => [Object.keys(sessionStorage), JSON.parse(sessionStorage.getItem('everyspace.pendingPlace')).picks])) === JSON.stringify([['everyspace.pendingPlace'], picks]), 'signed out: the picks wait in the hand-over this tab already keeps, and nowhere else');
    await page.reload(); await page.fill('#authForm [name=email]', EMAIL); await page.fill('#authForm [name=password]', PASSWORD); await page.click('#authForm [type=submit]');
    await found(page, '[data-add-slot]');
    check(JSON.stringify(await drafts(page)) === JSON.stringify([['rooms', true], ['garage', true]]) && JSON.stringify(await ticked(page)) === JSON.stringify(['Pool by the hour']), `after sign-in the picked spaces are offered as drafts; the whole home is not ticked beside its rooms (${JSON.stringify([await drafts(page), await ticked(page)])})`);
    const card = await page.locator('.ap [data-draft=garage]').innerText();
    check(/Back building/.test(card) && /\$\d+ a month \(inferred/.test(card) && /About [\d,]+ sq ft/.test(card), `a draft shows its name, price with its mark, and size (${card.replace(/\n/g, ' / ')})`);
    check(await hscroll(page) <= 0 && b.count('POST', '/rest/v1/spaces') === 0, 'phone: nothing scrolls sideways, and arriving saves nothing');
    await shot(page, 'drafts-panel-390');
    await page.click('.ap [data-ap=add]'); await page.waitForSelector('[data-estimate-draft]');
    const sp = posts(b, 'spaces'), saved = await kept(page), idOf = (c) => b.db.spaces.find((s) => s.category === c).id;
    check(JSON.stringify(sp.map((s) => [s.category, s.title, s.quantity])) === JSON.stringify([['private_room', 'Spare bedroom', 2], ['garage', 'Back building', 1], ['pool', 'Pool by the hour', 1]]), `one space each is saved (${JSON.stringify(sp)})`);
    check(b.count('POST', '/rest/v1/channel_listings') === 0 && b.count('POST', '/rest/v1/calendar_feeds') === 0, 'drafts only: put on no site');
    check(Number(saved[idOf('private_room')].price) > 0, 'the suggested price is filled in');
    check(saved[idOf('garage')].estimate.space === 'garage' && /^About/.test(saved[idOf('garage')].description) && saved[idOf('pool')] === undefined, 'the size and where the figure came from are kept; a space with no price gets no details');
    const cards = page.locator('[data-estimate-draft]');
    check(await cards.count() === 2 && /Draft from your estimate — review before publishing/.test(await cards.nth(0).innerText()) && /Suggested price from your estimate.*Source: HUD/.test(await cards.nth(0).innerText()), `each draft says so, with the source of its price (${await cards.nth(0).innerText()})`);
    check(await hscroll(page) <= 0, 'phone: the saved drafts do not scroll sideways');
    await shot(page, 'drafts-saved-390');
    // the host changes one, then comes back from the estimator with the same link
    await noToast(page); await page.click(`[data-act=editspace][data-id="${idOf('garage')}"]`);
    await page.fill('dialog form[data-form=details] [name=price]', '321'); await page.click('dialog form[data-form=details] [type=submit]'); await page.click('dialog [data-act=close]'); await closed(page);
    check(await page.locator(`#space-${idOf('garage')} [data-estimate-draft]`).count() === 0 && await page.locator('[data-estimate-draft]').count() === 1, 'once saved by the host it is no longer marked as a draft from the estimate');
    b.db.spaces.find((s) => s.category === 'garage').title = 'My workshop';
    const before = JSON.stringify([b.db.properties, b.db.spaces, await kept(page)]);
    await page.goto('about:blank'); await page.goto(PAGE + link); await page.waitForSelector('dialog[open] [data-from-estimate]'); await found(page, 'dialog');
    check(JSON.stringify(await drafts(page)) === JSON.stringify([['rooms', 'saved'], ['garage', 'saved']]) && /already in your places\. Nothing new to add/.test(await page.locator('.ap [data-ap=summary]').innerText()), `a second visit says they are already there (${JSON.stringify(await drafts(page))}, ${await page.locator('.ap [data-ap=summary]').innerText()})`);
    await page.locator('dialog [data-ap=live-no]').check();
    check(JSON.stringify(await drafts(page)) === JSON.stringify([['garage', 'saved']]), 'the whole home is not drafted beside the rooms already there');
    await page.click('dialog [data-ap=add]'); await closed(page);
    check(/Nothing was added twice/.test(await toastText(page)) && JSON.stringify([b.db.properties, b.db.spaces, await kept(page)]) === before, 'nothing is added twice and the host\'s own words and price stay');
    // another account in the same browser
    await noToast(page); await page.click('[data-act=signout]'); const yes = page.locator('dialog[open] [data-act=signoutnow]'); if (await yes.count()) await yes.click(); await page.waitForSelector('#authForm');
    check(Object.keys(await kept(page)).length === 0 && await page.evaluate(() => sessionStorage.getItem('everyspace.pendingPlace')) === null, 'signing out leaves no draft and no pick in the browser');
    await context.close();
    { // the answer to "Do you live here?" decides between the rooms and the whole home
      const c3 = await open(new Backend(empty())); await cityAnswers(c3.context);
      await c3.page.goto(PAGE + link); await found(c3.page, '[data-add-slot]');
      await c3.page.locator('.ap [data-ap=live-no]').check();
      check(JSON.stringify(await drafts(c3.page)) === JSON.stringify([['home', true], ['garage', true]]), `not living there: the whole home is drafted instead of its rooms (${JSON.stringify(await drafts(c3.page))})`);
      await c3.page.locator('.ap [data-ap=live-yes]').check();
      check(JSON.stringify(await drafts(c3.page)) === JSON.stringify([['rooms', true], ['garage', true]]), 'living there: the rooms again');
      await c3.context.close();
    }
    // the place already has its whole home, listed on a site: the room goes inside it, and a pasted calendar link is kept
    {
      const own = () => new Backend({ ...empty(), properties: [{ id: 'p1', title: 'Example', address: '200 Example St', city: 'Los Angeles', state: 'CA', postal_code: '90012', timezone: 'America/Los_Angeles', created_at: iso(now - 9e9) }],
        spaces: [{ id: 'h1', property_id: 'p1', parent_space_id: null, category: 'entire_home', title: 'Our house', quantity: 1, created_at: iso(now - 8e9) }],
        channel_listings: [{ id: 'l1', space_id: 'h1', channel: 'airbnb', status: 'live', booking_mode: 'request', url: 'https://www.airbnb.com/rooms/1', created_at: iso(now - 8e9) }] });
      const visit = async (b) => { b.fn['calendar-sync'] = async () => ({ body: { synced: 1, results: [{ ok: true }] } }); const c = await open(b); await cityAnswers(c.context); await c.page.goto(PAGE + link); await c.page.waitForSelector('dialog[open] [data-from-estimate]'); await found(c.page, 'dialog'); return c; };
      const b4 = own(), c4 = await visit(b4);
      check(JSON.stringify(await drafts(c4.page)) === JSON.stringify([['rooms', true], ['garage', true]]), `the rooms are drafted for a place that has its whole home (${JSON.stringify(await drafts(c4.page))})`);
      await c4.page.click('dialog [data-ap=add]'); await closed(c4.page);
      check(JSON.stringify(posts(b4, 'spaces').map((s) => [s.category, s.parent_space_id])) === JSON.stringify([['private_room', 'h1'], ['garage', null], ['pool', null]]), `a room is saved inside the whole home that is there, so either booking blocks the other (${JSON.stringify(posts(b4, 'spaces'))})`);
      await c4.context.close();
      const b5 = own(), c5 = await visit(b5), ICAL = 'https://www.airbnb.com/calendar/ical/1.ics?s=x';
      for (const box = c5.page.locator('dialog .ap [data-draft] input:checked, dialog .ap [data-ap=idea] input:checked'); await box.count();) await box.first().click();
      await c5.page.locator('dialog .ap [data-ap=paste]').fill(ICAL); await c5.page.locator('dialog .ap [data-ap=link] select').selectOption('new:entire_home');
      await c5.page.click('dialog [data-ap=add]'); await closed(c5.page); const said = await toastText(c5.page);
      check(JSON.stringify(b5.db.calendar_imports.map((x) => [x.space_id, x.channel, x.url])) === JSON.stringify([['h1', 'airbnb', ICAL]]) && b5.count('POST', '/rest/v1/channel_listings') === 0 && b5.db.spaces.length === 1, `a calendar link pasted for a space already on that site is kept, and the site is not added again (${JSON.stringify(b5.db.calendar_imports)})`);
      check(said === '1 calendar link added to the place you already have.', `and the note says so (${said})`);
      await c5.context.close();
    }
    { // picks held for the sign-in step too long are dropped; the address stays
      const c6 = await open(new Backend(empty()), { signedIn: false }); await cityAnswers(c6.context);
      await c6.page.goto(PAGE + link); await c6.page.waitForSelector('#authForm');
      await c6.page.evaluate(() => { const k = 'everyspace.pendingPlace', p = JSON.parse(sessionStorage.getItem(k)); p.at = Date.now() - 3 * 3600e3; sessionStorage.setItem(k, JSON.stringify(p)); });
      await c6.page.reload(); await c6.page.fill('#authForm [name=email]', EMAIL); await c6.page.fill('#authForm [name=password]', PASSWORD); await c6.page.click('#authForm [type=submit]'); await found(c6.page, '[data-add-slot]');
      check((await drafts(c6.page)).length === 0 && await c6.page.evaluate(() => { const p = JSON.parse(sessionStorage.getItem('everyspace.pendingPlace')); return p.picks === '' && /200 Example/.test(p.address); }), 'picks held over two hours are dropped, the address is not');
      await c6.context.close();
    }
    // another device: no local mark there, still nothing twice
    const c2 = await open(b); await cityAnswers(c2.context);
    await c2.page.goto(PAGE + link); await c2.page.waitForSelector('dialog[open] [data-from-estimate]'); await found(c2.page, 'dialog');
    await c2.page.click('dialog [data-ap=add]'); await closed(c2.page);
    check(JSON.stringify([b.db.properties, b.db.spaces]) === JSON.stringify(JSON.parse(before).slice(0, 2)) && Object.keys(await kept(c2.page)).length === 0, 'on another device nothing is added twice either');
    await c2.context.close();
  }

  // ---------------------------------------------------------------- 6. header links, and small screens
  {
    const b = new Backend(onePlace()); const { context, page } = await open(b, { viewport: { width: 320, height: 640 } });
    await page.goto(PAGE); await page.waitForSelector('.tabs');
    check(await page.locator('header a.logo').getAttribute('href') === '../' && await page.locator('header a[data-nav=estimate]').getAttribute('href') === '../', 'signed in: the name and “Estimate a property” lead to the estimator');
    await goPlaces(page);
    check(await hscroll(page) <= 0, '320 px: Places with the new buttons does not scroll sideways');
    await page.click('[data-act=addplace]'); await page.waitForSelector('dialog[open] .ap [data-ap=scan]');
    const fits = () => page.evaluate((sel) => { const d = document.querySelector('dialog').getBoundingClientRect(); const s = document.querySelector(sel); s.scrollIntoView(); const r = s.getBoundingClientRect(); return d.left >= 0 && d.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }, 'dialog [data-ap=scan], dialog [data-ap=add]');
    check(await fits() && await hscroll(page) <= 0, '320 px: the add-a-place dialog fits and its button can be reached');
    await page.fill('dialog input[name=address]', '12 Elm St, Pasadena, CA 91101'); await page.click('dialog [data-ap=scan]'); await found(page, 'dialog');
    await page.locator('dialog [data-idea=pool]').check(); await page.locator('dialog [data-ap=paste]').fill('https://swimply.com/pooldetails/777');
    check(await fits() && await hscroll(page) <= 0 && await page.evaluate(() => { const d = document.querySelector('dialog'); return d.scrollWidth <= d.clientWidth; }), '320 px: with what was found the dialog still fits, scrolls only up and down, and “Add property” can be reached');
    await shot(page, 'dialog-after-scan-320');
    await context.close();
    const out = await open(new Backend(empty()), { signedIn: false });
    await out.page.goto(PAGE); await out.page.waitForSelector('#authForm');
    check(await out.page.locator('header a.logo').getAttribute('href') === '../' && (await out.page.locator('header a[data-nav=estimate]').innerText()) === 'Estimate a property' && await out.page.locator('[data-pending]').count() === 0, 'signed out: the header leads back to the estimator, and no note is shown without a hand-over');
    await out.context.close();
  }

  // ---------------------------------------------------------------- 7. the panel cannot be loaded: the plain form adds the place instead
  {
    const b = new Backend(empty()); const { context, page } = await open(b);
    await page.route('**/host/add-property.js', (r) => r.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }));
    await page.goto(PAGE); await page.waitForSelector('.tabs'); await goPlaces(page);
    await page.waitForSelector('form[data-form=place] #place-address');
    check(/Add your first place/.test(await view(page)) && await page.locator('.ap').count() === 0 && await page.locator('.pick input[type=checkbox]').count() === 9 && await page.locator('[data-act=estimatefirst]').count() === 0, 'without the panel, an empty account gets the plain add-a-place form (and no “See what it could earn first”)');
    await page.fill('#place-address', '12 Elm St, Pasadena, CA 91101'); await page.locator('.pick', { hasText: 'Whole home' }).click(); await page.locator('.pick', { hasText: /^\s*Room\s*$/ }).click();
    await page.click('form[data-form=place] button[type=submit]');
    check(/Place added with 2 spaces\. Now add the sites each one is listed on\./.test(await toastText(page)), 'the plain form adds the place and what was ticked');
    const place = posts(b, 'properties')[0]; const sp = posts(b, 'spaces');
    check(place.title === '12 Elm St' && place.address === '12 Elm St' && place.city === 'Pasadena' && place.state === 'CA' && place.postal_code === '91101' && sp.length === 2 && sp[0].category === 'entire_home' && sp[1].parent_space_id === b.db.spaces[0].id, `with the same values as before (${JSON.stringify(place)})`);
    await noToast(page);
    await page.click('[data-act=addplace]'); await page.waitForSelector('dialog[open] form[data-form=place] #place-address');
    check(await page.locator('dialog .ap').count() === 0 && !(await page.locator('dialog').evaluate((d) => d.classList.contains('wide'))), '“Add a place” opens the plain form in its dialog');
    await page.fill('dialog [name=title]', 'North field'); await page.click('dialog [type=submit]'); await closed(page);
    check(posts(b, 'properties')[1].title === 'North field' && posts(b, 'properties')[1].address === null, 'and that form still adds a place by name alone');
    check((await scans(page)).length === 0, 'nothing was looked up');
    expected(/status of 404/);
    await context.close();
    // a hand-over without the panel: the plain form, filled in from the estimate
    const b2 = new Backend(onePlace()); const h = await open(b2);
    await h.page.route('**/host/add-property.js', (r) => r.abort());
    await h.page.goto(PAGE + HANDOFF); await h.page.waitForSelector('dialog[open] form[data-form=place] #place-address');
    check(await h.page.locator('dialog #place-address').inputValue() === '1829 South Cochran Avenue' && JSON.stringify(await h.page.locator('dialog .pick:has(input:checked)').allInnerTexts().then((a) => a.map((t) => t.trim()))) === JSON.stringify(['Backyard', 'Private room', 'Garden bed space']) && await h.page.locator('dialog [data-from-estimate]').count() === 1, 'a hand-over then arrives in the plain form, filled in, with the estimate\'s ideas ticked');
    await h.page.keyboard.press('Escape'); await closed(h.page);
    check(await h.page.evaluate(() => sessionStorage.length) === 0 && b2.count('POST', '/rest/v1/properties') === 0, 'and closing it drops the address as before');
    expected(/Failed to load resource|ERR_FAILED|add-property\.js/);
    await h.context.close();
  }
  { // without the test's stand-in, the page's own lookup is the one that runs, and only once the host presses the button
    const b = new Backend(empty()); const { context, page } = await open(b, { fake: false });
    await page.goto(PAGE); await page.waitForSelector('.tabs'); await goPlaces(page); await page.waitForSelector('[data-add-slot] .ap input[name=address]');
    seen.lookup = []; await page.waitForTimeout(400);
    check(seen.lookup.length === 0, `with the panel open and untouched, no lookup service is asked anything (${seen.lookup})`);
    await page.fill('[data-add-slot] input[name=address]', '12 Elm St, Pasadena, CA 91101'); await page.click('.ap [data-ap=scan]'); await heading(page, 'Add what you rent here.');
    check(seen.lookup.length > 0 && b.count('POST', '/rest/v1/properties') === 0, `pressing “Scan my property” runs the real lookup (${[...new Set(seen.lookup)].join(', ')}); with every service answering “unavailable” the host adds what they rent by hand`);
    seen.lookup = null; expected(/status of 503|Failed to load resource/);
    await context.close();
  }

  // ---------------------------------------------------------------- 8. the assistant on Today, and one listing prepared for each site
  {
    const day = 86400000; const at = (n, h = 20) => { const d = new Date(now + n * day); d.setUTCHours(h, 0, 0, 0); return d.toISOString(); };
    const data = onePlace();
    data.channel_listings = [{ id: 'l1', space_id: 's1', channel: 'airbnb', status: 'live', booking_mode: 'request', url: null, created_at: iso(now - 5e9) }];
    data.calendar_imports = [{ id: 'i1', space_id: 's1', channel: 'airbnb', url: 'https://www.airbnb.com/calendar/ical/1.ics?s=SECRET', last_synced_at: iso(now - 600000), last_status: 'ok', last_error: null, event_count: 1 }];
    data.calendar_feeds = [{ id: 'f1', space_id: 's1', for_channel: 'airbnb', token: 'a'.repeat(64), last_fetched_at: iso(now - 1e6) }];
    data.reservations = [{ id: 'r1', space_id: 's1', channel: 'airbnb', kind: 'booking', status: 'confirmed', starts_at: at(40), ends_at: at(42), all_day: true, guest_name: 'Sam', summary: null, payout_cents: null }];
    const b = new Backend(data); const { context, page } = await open(b);
    await context.addInitScript(() => { window.EVERYSPACE_FLAGS = { ...(window.EVERYSPACE_FLAGS ?? {}), assistantChat: true }; }); // the paid-model parts are opt-in (D12)
    // ideas from this place's estimate, as the hand-over leaves them in this browser
    await context.addInitScript(() => { try { localStorage.setItem('everyspace.ideas', JSON.stringify({ p1: [{ key: 'private_room', label: 'Private room', lowCents: 434400, highCents: 1218000 }, { key: 'garage_storage', label: 'Garage storage', lowCents: 120000, highCents: 340000, fromScan: true, rulesApplied: true },
      // a range that came from a link (no fromScan): never shown; one worked out here with no local rule applied: shown with the warning
      { key: 'rv_parking', label: 'RV parking', lowCents: 1234500, highCents: 6789000 }, { key: 'workspace', label: 'Workspace', lowCents: 50000, highCents: 90000, fromScan: true, rulesApplied: false }] })); } catch {} });
    await page.goto(PAGE); await page.waitForSelector('#assistant .item');
    const advice = await page.locator('#assistant .item').evaluateAll((els) => els.map((e) => [e.dataset.advice, e.querySelector('b').textContent, e.querySelector('.grow').textContent]));
    check(advice.some(([k, t, d]) => k === 'idea-not-added' && t === 'Add “Garage storage” at Maple House' && /about \$1,200 to \$3,400 a year/.test(d)), `the assistant points at an idea from the estimate that is not a space yet, with the range worked out here (${JSON.stringify(advice)})`);
    check(advice.some(([k, t, d]) => k === 'idea-not-added' && /RV parking/.test(t) && !/\$/.test(d)) && !JSON.stringify(advice).includes('12,345'), `a range that only a link carried is never shown (${JSON.stringify(advice)})`);
    check(advice.some(([k, t, d]) => k === 'idea-not-added' && /Workspace/.test(t) && /\$500 to \$900 a year, but local rules were NOT applied to that figure/.test(d)), `a figure with no local rule applied says so (${JSON.stringify(advice)})`);
    check(!advice.some(([k, t]) => k === 'idea-not-added' && /Private room/.test(t)), 'an idea that is already a space is not suggested');
    check(advice.some(([k, t]) => k === 'mostly-open' && /^“Guest room” has 0 booked nights in the next 30\.$/.test(t)), 'it reads the calendar: how booked a connected space is');
    check(advice.every(([k]) => !['sync-error', 'no-calendar', 'feed-not-read', 'no-site', 'no-space'].includes(k)), 'what “Finish setting up” already lists is not repeated');
    check(await page.locator('#ask').count() === 1 && await page.locator('#suggest [data-act=suggest]').count() === 1, 'the question box and “Suggest next steps” are there');
    await shot(page, 'assistant');
    // partly checked (the garage idea is kept for the steps below): a use the place's verified rules do not cover says "no local rule on file", not the red "NOT applied"
    await context.addInitScript(() => { try { localStorage.setItem('everyspace.ideas', JSON.stringify({ p1: [{ key: 'garage_storage', label: 'Garage storage', lowCents: 120000, highCents: 340000, fromScan: true, rulesApplied: true }, { key: 'pool', label: 'Pool', lowCents: 70000, highCents: 80000, fromScan: true, rulesApplied: false, rulesCoverage: 'no_rule_on_file' }] })); } catch {} });
    await page.goto(PAGE); await page.waitForSelector('#assistant .item');
    const advice2 = await page.locator('#assistant .item').evaluateAll((els) => els.map((e) => [e.dataset.advice, e.querySelector('b').textContent, e.querySelector('.grow').textContent]));
    check(advice2.some(([k, t, d]) => k === 'idea-not-added' && /Pool/.test(t) && /\$700 to \$800 a year; no local rule is on file for this use: check before renting/.test(d) && !/NOT applied/.test(d)), `a use the place's rules do not cover says "no local rule on file", not "NOT applied" (${JSON.stringify(advice2)})`);
    // act on the idea: the space is added and its listing opens
    await page.locator('#assistant .item', { hasText: 'Garage storage' }).locator('button').click();
    await page.waitForSelector('dialog[open] form[data-form=listing]');
    const sp = posts(b, 'spaces')[0];
    check(sp.title === 'Garage storage' && sp.category === 'garage' && sp.property_id === 'p1', `the idea becomes a space (${JSON.stringify(sp)})`);
    const dialogText = () => page.locator('dialog').innerText();
    check(/Everyspace cannot post to these sites for you\./.test(await dialogText()) && !/automatic/i.test(await dialogText()), 'the dialog says plainly that Everyspace does not post for you');
    check(JSON.stringify(await page.locator('dialog .picks').first().locator('.pick').allInnerTexts().then((a) => a.map((t) => t.trim()))) === JSON.stringify(['Neighbor', 'Peerspace', 'Craigslist', 'Facebook Marketplace']), 'sites that suit a garage are offered first');
    check(/Still to add: a headline, a description, a price\./.test(await page.locator('[data-kit-missing]').innerText()), 'it says what the listing still needs');
    await page.fill('dialog [name=headline]', 'Dry, lockable garage storage'); await page.fill('dialog [name=description]', 'Half of a clean two-car garage. Ground level, easy to load.');
    await page.fill('dialog [name=price]', '150'); await page.fill('dialog [name=rules]', 'No fuel or paint\nAccess by appointment');
    await page.waitForFunction(() => !document.querySelector('[data-kit-missing]') && document.querySelectorAll('.draft').length === 3 && /Access by appointment/.test(document.querySelector('.draft[data-draft=neighbor] [data-kit-description]')?.textContent ?? ''));
    const nb = page.locator('.draft[data-draft=neighbor]');
    check((await nb.locator('[data-kit-title]').innerText()) === 'Dry, lockable garage storage' && /Half of a clean two-car garage[\s\S]*Where: Los Angeles, CA[\s\S]*Good to know:\s*- No fuel or paint\s*- Access by appointment/.test(await nb.locator('[data-kit-description]').innerText()), 'each site gets the title and a description built from what was typed, with the city and never the street');
    check(!/1 Maple St/.test(await dialogText()) && /\$150 per month/.test(await nb.innerText()), 'the street address is not in any version; the price is shown the way it was entered');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    await nb.locator('button', { hasText: 'Copy title' }).click();
    check(/^(Copied\.|Selected\. Copy it from here\.)$/.test(await toastText(page)), 'Copy puts the text on the clipboard (or selects it and says so), and the note shows above the dialog');
    await page.evaluate(() => document.querySelector('.toast')?.remove());
    await nb.locator('[data-listing-url]').fill('not a link'); await nb.locator('[data-act=marklisted]').click();
    check(/does not look right/.test(await toastText(page)) && b.count('POST', '/rest/v1/channel_listings') === 0, 'a listing web address that is not one is refused');
    await page.evaluate(() => document.querySelector('.toast')?.remove());
    await nb.locator('[data-listing-url]').fill('https://www.neighbor.com/storage/123'); await nb.locator('[data-act=marklisted]').click();
    await page.waitForSelector('.draft[data-draft=neighbor] .chip.ok');
    const listing = posts(b, 'channel_listings')[0]; const feed = posts(b, 'calendar_feeds')[0];
    check(listing.channel === 'neighbor' && listing.status === 'live' && listing.booking_mode === 'request' && listing.url === 'https://www.neighbor.com/storage/123' && feed.for_channel === 'neighbor', `“I posted it” records the site on the space with its web address and makes its Everyspace link (${JSON.stringify(listing)})`);
    await shot(page, 'listing-kit');
    check(await hscroll(page) <= 0, 'the listing dialog does not scroll sideways');
    await page.click('dialog [data-act=close]'); await page.waitForSelector('dialog:not([open])', { state: 'attached' });
    const newSpace = b.db.spaces.find((x) => x.title === 'Garage storage');
    check(/Neighbor/.test(await page.locator(`#space-${newSpace.id}`).innerText()), 'back on Places the space shows the site, ready for its calendar');
    // the draft is kept in this browser, and reopening shows it
    // "Write a listing" left the card: it is "Prepare it for more sites" inside "Edit listing"
    await page.locator(`#space-${newSpace.id} [data-act=editspace]`).click(); await page.locator('dialog[open] [data-act=listspace]').click(); await page.waitForSelector('dialog[open] form[data-form=listing]');
    check(await page.locator('dialog [name=headline]').inputValue() === 'Dry, lockable garage storage' && await page.locator('dialog .pick', { hasText: 'Neighbor' }).count() === 0, 'reopening shows the draft; a site the space is already on is not offered again');
    await page.click('dialog [data-act=close]');
    // adding a site says what connecting means for that site
    await page.locator(`#space-${newSpace.id} [data-act=addsite]`).click(); await page.waitForSelector('dialog[open] #siteCap');
    const cap1 = await page.locator('#siteCap').innerText();
    await page.selectOption('dialog select[name=channel]', 'craigslist');
    const cap2 = await page.locator('#siteCap').innerText();
    check(/Airbnb/.test(cap1) && /Craigslist/.test(cap2) && cap1 !== cap2, `the add-a-site dialog says what that site's calendar can do (“${cap1}” / “${cap2}”)`);
    await context.close();
    // phone
    const ph = await open(new Backend(data), { viewport: { width: 390, height: 844 } });
    await ph.page.goto(PAGE); await ph.page.waitForSelector('#assistant'); check(await hscroll(ph.page) <= 0, 'phone: Today with the assistant does not scroll sideways');
    await goPlaces(ph.page); await ph.page.click('#space-s1 [data-act=editspace]'); await ph.page.click('dialog[open] [data-act=listspace]'); await ph.page.waitForSelector('dialog[open] form[data-form=listing]');
    check(await ph.page.evaluate(() => { const d = document.querySelector('dialog').getBoundingClientRect(); return d.left >= 0 && d.right <= innerWidth; }) && await hscroll(ph.page) <= 0, 'phone: the listing dialog fits the screen');
    await ph.context.close();
  }

  // Calendar connection uses the verified guides for each direction.
  {
    const data = onePlace();
    const channels = ['hipcamp', 'outdoorsy', 'craigslist', 'airbnb'];
    data.channel_listings = channels.map((channel, i) => ({ id: 'help-l' + i, space_id: 's1', channel, status: 'live', booking_mode: 'request', url: null }));
    data.calendar_feeds = channels.map((channel, i) => ({ id: 'help-f' + i, space_id: 's1', for_channel: channel, token: String(i).repeat(64), last_fetched_at: null }));
    const panel = (page, channel) => page.locator('details[data-key="s1:' + channel + '"]');
    const steps = (part) => part.locator('ol li').allTextContents();

    const { context, page } = await open(new Backend(data), { viewport: { width: 390, height: 844 } });
    await page.goto(PAGE);
    await page.waitForSelector('.tabs');
    await goPlaces(page);
    const hipcamp = panel(page, 'hipcamp');
    await hipcamp.locator('ol').first().waitFor();
    const guide = helpFor('hipcamp');
    const from = hipcamp.locator('.step').filter({ has: page.getByRole('heading', { name: 'Hipcamp → Everyspace' }) });
    const to = hipcamp.locator('.step').filter({ has: page.getByRole('heading', { name: 'Everyspace → Hipcamp' }) });
    assert.deepEqual(await steps(from), guide.exportSteps);
    assert.deepEqual(await steps(to), guide.importSteps);
    check(await from.getByRole('textbox', { name: 'Hipcamp calendar link' }).count() === 1
      && await to.getByRole('textbox', { name: 'Everyspace calendar link for Hipcamp' }).count() === 1,
    'Hipcamp shows its exact steps next to the matching calendar fields');
    assert.deepEqual(await hipcamp.locator('.calendar-note').allTextContents(), [guide.notes.join(' ')]);
    check(await hscroll(page) <= 0, 'the calendar steps and note fit at 390 px');

    const outdoorsy = panel(page, 'outdoorsy');
    const outdoorsyFrom = outdoorsy.locator('.step').filter({ has: page.getByRole('heading', { name: 'Outdoorsy → Everyspace' }) });
    const outdoorsyTo = outdoorsy.locator('.step').filter({ has: page.getByRole('heading', { name: 'Everyspace → Outdoorsy' }) });
    assert.deepEqual(await steps(outdoorsyFrom), helpFor('outdoorsy').exportSteps);
    check(await outdoorsyTo.locator('ol').count() === 0 && !/look for “Import calendar”/.test(await outdoorsyTo.innerText()), 'an export-only guide offers the confirmed direction');

    const craigslist = panel(page, 'craigslist');
    check(/look for “Export calendar”/.test(await craigslist.innerText())
      && /look for “Import calendar”/.test(await craigslist.innerText()) && await craigslist.locator('ol, .calendar-note').count() === 0,
    'a site without an entry keeps the generic fallback');
    await context.close();

    const modulePath = '/everyspace/core/data/site-help.js';
    const offline = await open(new Backend(data), { expectedError: (message) =>
      message.location().url === base + modulePath || message.text().includes(base + modulePath) });
    const failed = [];
    offline.page.on('requestfailed', (request) => failed.push(new URL(request.url()).pathname));
    await offline.context.route(base + modulePath, (route) => route.abort('failed'));
    await offline.page.goto(PAGE);
    await offline.page.waitForSelector('.tabs');
    await offline.page.evaluate(() => loadMods());
    await goPlaces(offline.page);
    const airbnb = panel(offline.page, 'airbnb');
    assert.deepEqual(failed, [modulePath]);
    check(/Airbnb: Calendar → pick the listing/.test(await airbnb.innerText())
      && /On that same Airbnb screen/.test(await airbnb.innerText()) && await airbnb.locator('ol, .calendar-note').count() === 0,
    'the three-site table still supplies instructions when the module is missing');
    await offline.context.close();
  }

  // ---------------------------------------------------------------- 9. the scan's ideas stay with the place
  {
    const b = new Backend(onePlace()); const { context, page } = await open(b);
    const withIdeas = `${HANDOFF}&ideas=${encodeURIComponent('backyard:Backyard:1:2|garage_storage:Garage storage:120000:340000|bad key:x:1:2|pool:Pool:abc:5')}`;
    await page.goto(PAGE + withIdeas); await page.waitForSelector('dialog[open] [data-from-estimate]'); await found(page, 'dialog');
    await page.click('dialog [data-ap=add]'); await closed(page);
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('everyspace.ideas')));
    const placeId = b.db.properties[1].id;
    check(JSON.stringify(Object.keys(kept)) === JSON.stringify([placeId]) && JSON.stringify(kept[placeId].map((x) => [x.key, x.label, x.lowCents, x.highCents])) === JSON.stringify([['backyard', 'Backyard', 249700, 700100], ['private_room', 'Private room', 434400, 1218000], ['parking_spot', 'Driveway parking', 60000, 180000], ['garden_plot', 'Garden bed space', 11500, 32200]]), `the ideas the scan found here are kept for that place in this browser, each with both ends of its range (${JSON.stringify(kept)})`);
    await page.click('button[data-tab="today"]'); await page.waitForSelector('#assistant .item');
    const titles = await page.locator('#assistant .item b').allInnerTexts();
    check(JSON.stringify(titles.filter((t) => t.startsWith('Add “'))) === JSON.stringify(['Add “Driveway parking” at 1829 South Cochran Avenue']), `only the idea that was not added is suggested (${JSON.stringify(titles)})`);
    // removing the place forgets its ideas
    await goPlaces(page); page.once('dialog', (d) => d.accept()); await page.click(`#place-${placeId} [data-act=delplace]`); await page.waitForFunction((id) => !document.getElementById(`place-${id}`), placeId);
    check(JSON.stringify(await page.evaluate(() => JSON.parse(localStorage.getItem('everyspace.ideas')))) === '{}', 'removing a place forgets its ideas');
    await context.close();
    // when the lookup finds nothing here, the ideas that came with the estimate are the ones kept
    const b2 = new Backend(onePlace()); const n = await open(b2);
    await n.page.goto(`${PAGE}#add=1&address=${encodeURIComponent('7 Nowhere Lane, Ojai, CA 93023')}&spaces=${encodeURIComponent('pool:Pool')}&ideas=${encodeURIComponent('pool:Pool:400000:1250000|garage_storage:Garage storage:120000:340000|bad key:x:1:2')}`);
    await n.page.waitForSelector('dialog[open] [data-from-estimate]'); await heading(n.page, 'Add what you rent here.', 'dialog');
    check(JSON.stringify(await n.page.locator('dialog [data-ap=kinds] input:checked').evaluateAll((els) => els.map((i) => i.dataset.kind))) === JSON.stringify(['pool']), 'nothing found: the kind of space ticked in the estimate arrives ticked');
    await n.page.click('dialog [data-ap=add]'); await closed(n.page);
    const kept2 = await n.page.evaluate(() => JSON.parse(localStorage.getItem('everyspace.ideas')));
    check(JSON.stringify(Object.values(kept2)[0]) === JSON.stringify([{ key: 'pool', label: 'Pool' }, { key: 'garage_storage', label: 'Garage storage' }]) && posts(b2, 'spaces')[0].category === 'pool', `then the estimate's own ideas stay with the place by name only: the figures in the link are not kept; junk is dropped (${JSON.stringify(kept2)})`);
    await n.context.close();
  }

  // ---------------------------------------------------------------- 10. questions in the host's own words: only when switched on
  {
    const b = new Backend(onePlace());
    const asked = [];
    b.fn.assistant = async (body) => { asked.push(body); return asked.length === 1 ? { body: { answer: 'Your guest room has no bookings in the next 30 nights.', model: 'm', usage: { input_tokens: 1, output_tokens: 1 } } } : { status: 503, body: { error: 'assistant_not_configured' } }; };
    const { context, page } = await open(b);
    await context.addInitScript(() => { window.EVERYSPACE_FLAGS = { assistantChat: true }; });
    await page.goto(PAGE); await page.waitForSelector('#ask form');
    check(/It has no market prices and cannot change anything on other sites\./.test(await page.locator('#ask').innerText()), 'switched on: the box says what the assistant reads and what it cannot do');
    await page.fill('#ask input', 'When is my guest room free?'); await page.click('#ask button[type=submit]');
    await page.waitForFunction(() => document.querySelectorAll('#ask .ask-turns p').length === 2);
    check(JSON.stringify(await page.locator('#ask .ask-turns p').allInnerTexts()) === JSON.stringify(['When is my guest room free?', 'Your guest room has no bookings in the next 30 nights.']), 'a question is sent and its answer shown');
    check(JSON.stringify(asked[0]) === JSON.stringify({ question: 'When is my guest room free?', history: [] }), `only the question and the earlier turns are sent (${JSON.stringify(asked[0])})`);
    await page.fill('#ask input', 'And the pool?'); await page.click('#ask button[type=submit]');
    await page.waitForFunction(() => !document.getElementById('ask'));
    check(asked[1].history.length === 2 && /aren.t switched on yet/.test(await toastText(page)), 'if the server side is not set up, the box goes away and says so once');
    expected(/status of 503/);
    await context.close();
    const off = new Backend(onePlace()); const o = await open(off);
    await o.context.addInitScript(() => { window.EVERYSPACE_FLAGS = { ...(window.EVERYSPACE_FLAGS ?? {}), assistantChat: false }; });
    await o.page.goto(PAGE); await o.page.waitForSelector('#assistant');
    check(await o.page.locator('#ask').count() === 0 && await o.page.locator('#suggest').count() === 0 && off.log.every((l) => !/\/functions\/v1\/(assistant|optimizer)/.test(l.path)), 'switched off by its flag: no box, no suggestions card and no request');
    await o.context.close();
    // D12: with no flag at all, the paid-model parts are off (no box, no card, no request)
    const dflt = new Backend(onePlace()); const n = await open(dflt);
    await n.page.goto(PAGE); await n.page.waitForSelector('#assistant');
    check(await n.page.locator('#ask').count() === 0 && await n.page.locator('#suggest').count() === 0 && dflt.log.every((l) => !/\/functions\/v1\/(assistant|optimizer)/.test(l.path)), 'off by default: no question box, no “Suggest next steps”, no request to a paid model');
    await n.context.close();
  }

  // ---------------------------------------------------------------- 11. "Suggest next steps": proposals from the optimizer, each one only a proposal
  {
    const d = onePlace();
    d.channel_listings = [{ id: 'l1', space_id: 's1', channel: 'airbnb', status: 'live', booking_mode: 'request', url: null, created_at: iso(now - 7e9) }];
    const b = new Backend(d);
    const sent = [];
    const range = (low, estimate, high) => ({ low, estimate, high });
    const PROPOSALS = [
      { id: 'a1', kind: 'connect_site', title: 'Connect the Airbnb calendar for the Guest room', why: 'It is listed but its calendar is not linked, so two guests could book the same dates.', needsApproval: true, target: { spaceId: 's1', propertyId: 'p1', site: 'airbnb' } },
      { id: 'a2', kind: 'add_amenity', title: 'Consider a pool', why: 'Comparable houses with one ask more a night.', needsApproval: true, target: { propertyId: 'p1' },
        numbers: { label: 'Private pool', phrase: 'a private pool', percent: range(16, 24, 33), share: range(0.158, 0.243, 0.333), perNight: null, perYear: null, comparedWith: { with: 665, without: 3328 }, rate: null, nights: null, kind: 'house', bedrooms: 3, band: '3', who: 'Houses', source: {} } },
      { id: 'a3', kind: 'ask_owner', title: 'How many bedrooms does Maple House have?', why: 'Needed to compare it with <b>similar</b> homes.', needsApproval: true, target: { propertyId: 'p1' } },
      { id: 'a4', kind: 'connect_site', title: 'Someone else\'s space', why: 'x', needsApproval: true, target: { spaceId: 'not-mine', site: 'airbnb' } },
      { id: 'a5', kind: 'send_email', title: 'Email the guest', why: 'x', needsApproval: true, target: {} },
    ];
    b.fn.optimizer = async (body) => { sent.push(body); return sent.length === 1 ? { body: { proposals: PROPOSALS, summary: '**Two** things', model: 'm', usage: { input_tokens: 1, output_tokens: 1 }, steps: 3 } } : sent.length === 2 ? { status: 429, body: { error: 'You have asked for a lot of suggestions this hour. Try again later.' } } : { status: 503, body: { error: 'optimizer_not_configured' } }; };
    const { context, page } = await open(b);
    await context.addInitScript(() => { window.EVERYSPACE_FLAGS = { ...(window.EVERYSPACE_FLAGS ?? {}), assistantChat: true }; }); // the paid-model parts are opt-in (D12)
    await page.goto(PAGE); await page.waitForSelector('#suggest [data-act=suggest]');
    check(/It changes nothing: you do each step yourself\./.test(await page.locator('#suggest').innerText()), 'the card says the assistant only proposes');
    check(sent.length === 0, 'nothing is asked until the button is pressed');
    await page.click('#suggest [data-act=suggest]');
    await page.waitForSelector('#suggest [data-proposal]');
    check(JSON.stringify(sent[0]) === JSON.stringify({ facts: {} }), `only what the page knows about the places is sent; here nothing is known (${JSON.stringify(sent[0])})`);
    const rows = await page.locator('#suggest [data-proposal]').evaluateAll((els) => els.map((e) => [e.dataset.proposal, e.querySelector('b').textContent, [...e.querySelectorAll('button')].map((x) => x.textContent)]));
    check(JSON.stringify(rows) === JSON.stringify([['connect_site', 'Connect the Airbnb calendar for the Guest room', ['Connect it', 'Not now']], ['add_amenity', 'Consider a pool', ['Got it']], ['ask_owner', 'How many bedrooms does Maple House have?', ['Got it']]]),
      `three proposals are shown; one about a space that is not this host's and one of an unknown kind are dropped (${JSON.stringify(rows)})`);
    const pool = (await page.locator('#suggest [data-proposal=add_amenity]').innerText()).replace(/\s+/g, ' ');
    check(/Houses like yours with a private pool ask about 24% more a night \(roughly 16% to 33%\)\. This compares listings with and without each amenity\. It is not proof that adding one would earn this/.test(pool), `figures are worded by the page from the function's numbers, with the caveat (${pool.slice(0, 200)})`);
    check(await page.locator('#suggest [data-proposal=ask_owner] b').count() === 1 && await page.locator('#suggest [data-proposal=ask_owner] .grow b').evaluateAll((els) => els.length) === 1 && /<b>similar<\/b>/.test(await page.locator('#suggest [data-proposal=ask_owner]').innerText()), 'markup in a reason is shown as text');
    check(!/\*\*/.test(await page.locator('#suggest').innerText()), 'the model\'s own summary is not shown');
    if (process.env.SHOT_DIR) await page.locator('#suggest').screenshot({ path: `${process.env.SHOT_DIR}/suggest.png` }); // for a person to look at; never asserted on
    await page.locator('#suggest [data-proposal=add_amenity] [data-act=proposaldismiss]').click();
    check(await page.locator('#suggest [data-proposal]').count() === 2, '“Got it” puts a proposal away');
    for (const w of [320, 390]) {
      await page.setViewportSize({ width: w, height: 844 });
      const m = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...document.querySelectorAll('#suggest button')].filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.textContent.trim()) }));
      check(m.over <= 0 && m.small.length === 0, `${w} px: the suggestions fit and every button is at least 44 px tall (${JSON.stringify(m)})`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    const before = b.log.filter((l) => l.method !== 'GET').length;
    await page.locator('#suggest [data-act=proposaldo]').click();
    await page.waitForFunction(() => document.activeElement?.closest('form')?.dataset.form === 'import');
    check(await page.evaluate(() => document.activeElement.closest('form').dataset.channel) === 'airbnb' && await page.locator('button[data-tab=places][aria-current=page]').count() === 1, '“Connect it” opens the listing with the cursor in its Airbnb calendar link box');
    check(b.log.filter((l) => l.method !== 'GET').length === before, 'approving a proposal saves nothing by itself');
    await page.click('button[data-tab="today"]'); await page.waitForSelector('#suggest [data-act=suggest]');
    await page.click('#suggest [data-act=suggest]'); await page.waitForSelector('[data-suggest-note]');
    check(/a lot of suggestions for one hour/.test(await page.locator('[data-suggest-note]').innerText()), 'the hourly limit is said plainly');
    expected(/status of 429/);
    await page.click('#suggest [data-act=suggest]');
    await page.waitForFunction(() => !document.getElementById('suggest'));
    check(/aren.t switched on yet/.test(await toastText(page)) && await page.locator('#assistant').count() === 1, 'if the server side is not set up, the card goes away, says so once, and the rest stays');
    expected(/status of 503/);
    await context.close();
  }

  // ---------------------------------------------------------------- 9. "Set up <place>": only the address is asked; sites are connected first (Airbnb before others); then photos, labelled; then more sites
  {
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const b = new Backend(empty()); b.fn['calendar-sync'] = async () => ({ body: { synced: 1, results: [{ ok: true }] } });
    const tagCalls = [];
    b.fn['photo-tag'] = async (body) => { tagCalls.push(body); return { body: { tags: body.images.map((i) => ({ id: i.id, label: 'pool', confidence: 0.95, caption: 'A pool with a wide deck' })), model: 'm', usage: { input_tokens: 1, output_tokens: 1 } } }; };
    const { context, page } = await open(b);
    await page.goto(`${PAGE}?listed=insideairbnb`); await page.waitForSelector('.tabs'); // opt in: the amenity comparison is private-testing only
    await page.evaluate(() => { window.EVERYSPACE_FLAGS.connectAfter = true; }); // the page's default: sites are connected after the property is added
    await goPlaces(page); await page.waitForSelector('[data-add-slot] .ap input[name=address]');
    await page.locator('[data-add-slot] input[name=address]').fill(`${CORBIN}, Los Angeles, CA 91356`);
    await page.click('.ap [data-ap=scan]'); await found(page);
    check(await page.locator('.ap [data-ap=paste]').count() === 0 && await page.locator('.ap [data-ap=renting]').count() === 0, 'adding a property no longer asks for listing links');
    check(/connect any site this is already on, starting with Airbnb/.test(await page.locator('.ap [data-ap=after]').innerText()), 'it says what comes next instead');
    await page.locator('.ap [data-idea=entire_home]').check();
    await page.click('.ap [data-ap=add]');
    await page.waitForSelector('#guide');
    const guide = page.locator('#guide');
    check(/^Set up 5741 Corbin Avenue/.test(await guide.locator('h2').innerText()) && /0 of 3 done/.test(await guide.innerText()), 'a "Set up" card opens for the new place');
    check(await guide.locator('[aria-current=step]').count() === 1 && await guide.locator('[aria-current=step]').getAttribute('data-step') === 'connect', 'the first open step is connecting the sites already in use');
    check(JSON.stringify(await guide.locator('[data-guide-ask] button').allInnerTexts()) === JSON.stringify(['Airbnb', 'Vrbo', 'Booking.com', 'Another site', 'No, it is not listed yet']), 'Airbnb comes first, then the other big sites, then "not listed yet"');
    check(await guide.locator('[data-photos-mount]').count() === 0, 'photos wait until the sites are dealt with');
    for (const w of [320, 390]) {
      await page.setViewportSize({ width: w, height: 844 });
      const m = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        small: [...document.querySelectorAll('#guide button')].filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.textContent.trim()) }));
      check(m.over <= 0 && m.small.length === 0, `${w} px: the "Set up" card fits and every button is at least 44 px tall (${JSON.stringify(m)})`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await guide.locator('[data-guide-ask] button', { hasText: 'Airbnb' }).click();
    await page.waitForSelector('dialog[open] form[data-form=site]');
    check(await page.locator('dialog[open] select[name=channel]').inputValue() === 'airbnb', 'Airbnb arrives already chosen in "Add a site"');
    await page.click('dialog[open] button[type=submit]');
    await page.waitForSelector('#guide [data-guide-connect]');
    check(posts(b, 'channel_listings').length === 1 && posts(b, 'channel_listings')[0].channel === 'airbnb', 'the Airbnb listing is saved');
    check(/Connect Airbnb/.test(await page.locator('#guide [data-guide-connect]').innerText()) && await page.locator('#guide [data-photos-mount]').count() === 0, 'with a site listed, connecting it is still the step before photos');
    const spaceId = b.db.spaces[0].id;
    await page.locator('#guide [data-act=guideconnect]').click();
    check(await page.evaluate(() => document.activeElement?.closest('form')?.dataset.channel) === 'airbnb', 'Connect Airbnb opens that listing and puts the cursor in its calendar link box');
    await page.keyboard.type('https://www.airbnb.com/calendar/ical/12345.ics?s=abc'); await page.keyboard.press('Enter');
    await page.waitForSelector('#guide [data-photos-mount] .ph');
    check(b.db.calendar_imports.some((i) => i.space_id === spaceId && i.channel === 'airbnb'), 'the calendar link is saved, and the guide moves on to photos');
    // photos
    check(/stay on this page/.test(await page.locator('#guide [data-ph=local]').innerText()) && /sends a smaller copy to Claude/.test(await page.locator('#guide [data-ph=privacy]').innerText()), 'it says photos are not saved yet and that a smaller copy goes to Claude');
    await page.setInputFiles('#guide [data-ph=file]', [{ name: 'IMG_0001.png', mimeType: 'image/png', buffer: PNG }]);
    await page.waitForSelector('#guide .ph-tile[data-state=ok]');
    check(tagCalls.length === 1 && tagCalls[0].images.length === 1 && tagCalls[0].images[0].media_type === 'image/jpeg' && !JSON.stringify(tagCalls[0]).includes('IMG_0001'), 'one shrunk JPEG is sent for reading, without its file name');
    check(await page.locator('#guide [data-ph=badge]').innerText() === 'Suggested: Pool', 'the photo is labelled as a pool');
    check(await page.locator('#guide .ph-tile img').getAttribute('alt') === 'A pool with a wide deck', 'the picture has a text description');
    const cmp = (await page.locator('#guide [data-ph=compare]').innerText()).replace(/\s+/g, ' ');
    check(/^What comparable listings ask/.test(cmp) && /You already have Private pool Houses like yours with a private pool ask about \d+% more a night/.test(cmp) && /Put a photo of it among your first few\./.test(cmp) && /not proof that adding one would earn this/.test(cmp),
      `for the whole home, the pool the photo shows is named as already there, with what comparable houses ask (${cmp.slice(0, 200)})`);
    check(!/Not there yet.*Private pool/.test(cmp), 'and it is not offered as something to add');
    check(/Add Pool/.test(await page.locator('#guide [data-ph=seen]').innerText()), `a photo of a pool offers to add the pool as a space (${(await page.locator('#guide [data-ph=seen]').innerText()).replace(/\s+/g, ' ')})`);
    await page.locator('#guide [data-ph=seen] button').click();
    await page.waitForFunction(() => document.querySelectorAll('#guide [data-ph=seen]').length === 0);
    check(posts(b, 'spaces').some((x) => x.category === 'pool'), 'the pool space is saved');
    await page.selectOption('#guide .ph-tile [data-ph=label]', 'backyard');
    check(await page.locator('#guide [data-ph=badge]').innerText() === 'You chose this', 'the owner can change the label, and their choice is marked');
    await page.locator('#guide [data-act=guideskip][data-step=photos]').click();
    await page.waitForSelector('#guide li[data-step=sites][aria-current=step]');
    check(await page.locator('#guide li[data-step=sites] [data-where] [data-site=swimply]').count() === 1, 'the pool the photo showed is now offered Swimply in the last step');
    // what the scan learned about the home is kept in this browser, and with it the photo panel can compare the place with similar listings
    const about = await page.evaluate((id) => JSON.parse(localStorage.getItem('everyspace.about') ?? '{}')[id] ?? null, b.db.properties[0].id);
    check(about && about.type === 'house' && Number.isFinite(about.bedrooms) && Number.isFinite(about.lat) && Number.isFinite(about.lng), `the home's kind, bedrooms and position are kept on the device (${JSON.stringify(about)})`);
    // the photos reach the listing: "Prepare the listing" for the pool says which photos to use, in order, and what is missing
    await page.locator('#guide li[data-step=sites] [data-where] [data-act=whereprep]').last().click();
    await page.waitForSelector('dialog[open] #kit-photos');
    check(/Write a listing for .Pool/.test(await page.locator('dialog[open] h2').innerText()), 'the listing being prepared is the pool');
    check(await page.locator('dialog[open] [data-kit-photo]').count() === 0 && /Photos that would help: pool\./.test(await page.locator('dialog[open] [data-kit-photo-missing]').innerText()), 'a photo the owner called a backyard is not offered for the pool listing, and the missing shot is named');
    await page.locator('dialog[open] .kit-photos summary').click();
    await page.selectOption('dialog[open] #kit-photos-panel [data-ph=label]', 'pool');
    await page.waitForSelector('dialog[open] [data-kit-photo]');
    const row = (await page.locator('dialog[open] [data-kit-photo]').innerText()).replace(/\s+/g, ' ');
    check(/^1\. IMG_0001\.png First photo/.test(row) && /Small photo\./.test(row), `once it is called a pool it leads the pool listing, with its file name and a note that it is small (${row})`);
    if (process.env.SHOT_DIR) await page.locator('dialog[open]').screenshot({ path: `${process.env.SHOT_DIR}/listing-tour.png` }); // for a person to look at; never asserted on
    check(await page.locator('dialog[open] [data-tour-room=pool] h4').innerText() === 'Pool' && await page.locator('dialog[open] [data-tour-room]').count() === 1, 'the tour is grouped by room, here one room: Pool');
    check(await page.locator('dialog[open] [data-kit-photo-missing]').count() === 0, 'nothing is listed as missing any more');
    check(await page.locator('dialog[open] [data-kit-photo] img').getAttribute('alt') === 'A pool with a wide deck', 'the photo keeps its text description');
    check(await page.locator('dialog[open] [data-ph=compare]').count() === 0, 'a pool listing is compared with nothing: the figures are about whole homes');
    await page.locator('dialog[open] [data-act=close]').click();
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    await page.locator('#guide [data-act=guidedismiss]').click();
    check(await page.locator('#guide').count() === 0, '"Not now" closes the guide');
    await context.close();
  }

  // ---------------------------------------------------------------- which part is yours: a unit typed on a lot with several homes
  {
    const open1 = async (address) => {
      const b = new Backend(empty()); const o = await open(b);
      await o.context.route(PHOTO_REQUEST, (route) => mockPhoto(route)); // the real scan knows the outlines, so the panel asks for the photo
      await o.page.goto(PAGE); await o.page.waitForSelector('.tabs'); await goPlaces(o.page);
      await o.page.fill('[data-add-slot] input[name=address]', address);
      await o.page.click('.ap [data-ap=scan]'); await found(o.page);
      return { ...o, b };
    };
    const answered = async (page, b, said) => { await page.click(`.ap [data-ap=part-${said}]`); return saved(page, b); };
    const added = async (page, b) => { await page.click('.ap [data-ap=add]'); return saved(page, b); };
    const saved = async (page, b) => { await toastText(page);
      const id = b.db.properties[0].id;
      return page.evaluate((i) => ({ ideas: JSON.parse(localStorage.getItem('everyspace.ideas') ?? '{}')[i] ?? [], about: JSON.parse(localStorage.getItem('everyspace.about') ?? '{}')[i] ?? null }), id); };
    const lot = (page) => page.locator('.ap [data-ap=lot]');
    const owner = (page) => page.evaluate(() => window.__scan.owner.at(-1));
    const tile = (page) => page.locator('.ap [data-ap=facts]').innerText();
    const said = (page, re) => page.waitForFunction((r) => new RegExp(r).test(document.querySelector('.ap [data-ap=live]')?.textContent ?? ''), re.source).then(() => true, () => false);
    /** One unit of the lot: no question, no lot fact, no lot income, and the rest of the lot named as shared. */
    const isUnit = async (page, name) => {
      check(await lot(page).count() === 0, `${name}: the question is closed`);
      check(!/Bedrooms|yard|Lot size|Driveway/i.test(await tile(page)), `${name}: no whole-lot bedrooms, yard or lot size (${(await tile(page)).replace(/\s+/g, ' ')})`);
      check(await page.locator('.ap [data-idea=private_room], .ap [data-idea=backyard], .ap [data-idea=garden_plot]').count() === 0 && await page.locator('.ap .ap-idea-range').count() === 0, `${name}: no yard, garden or room idea, and no whole-lot income`);
      check(/shared with the other homes \u2014 not counted/.test(await page.locator('.ap [data-ap=shared]').innerText()), `${name}: the shared spaces are said to be not counted`);
    };
    // the record carries no unit, or carries unit 2 and another one, none or two are typed: the same open question
    for (const [label, typed, line] of [[null, 'Unit 2', /You typed Unit 2\./], ['2', 'Unit 3', /You typed Unit 3\. The county record lists Unit 2 here/], ['2', '', null], ['2', '#1, 2', /You typed more than one unit/]]) {
      recordUnit = label;
      const name = `record unit ${label ?? 'none'}, typed "${typed}"`;
      const { context, page, b } = await open1(typedAt(typed));
      const text = await lot(page).count() ? await lot(page).innerText() : '';
      check(/For the whole lot \u2014 tell us which part is yours/.test(text) && /8 homes/.test(text) && (line ? line.test(text) : !/You typed/.test(text)), `${name}: whole-lot figures, labelled, question open (${text.replace(/\s+/g, ' ')})`);
      check(await page.locator('.ap .ap-idea-why').count() === 0 && await page.locator('.ap [data-ap=facts]').getAttribute('aria-label') === 'About the whole lot', `${name}: nothing about the lot is called the host\u2019s own`);
      check(await said(page, /^Found \d+ things about the whole lot\. Which part is yours\?$/), `${name}: the announcement says the whole lot too`);
      await page.locator('.ap [data-idea=private_room]').check();
      // Add without an answer: asked right there, nothing saved before the tap, and what was ticked is kept
      await page.click('.ap [data-ap=add]');
      await page.waitForSelector('.ap [data-ap=part-ask]');
      check(posts(b, 'properties').length === 0 && await page.locator('.ap [data-ap=add]').isHidden(), `${name}: "Add property" asks which part is theirs and saves nothing yet`);
      const n = (await scans(page)).length;
      const kept = await answered(page, b, 'unit');
      check((await scans(page)).length === n, `${name}: the answer needs no second lookup`);
      check(kept.ideas.length === 0, `${name}: one home, no whole-lot figure is saved (${JSON.stringify(kept.ideas)})`);
      check(kept.about && Object.keys(kept.about).join() === 'type,bedrooms,lat,lng,scope,homes' && kept.about.type === 'condo' && kept.about.bedrooms === null && Number.isFinite(kept.about.lat) && Number.isFinite(kept.about.lng) && kept.about.scope === 'unit' && kept.about.homes === 8, `${name}: the place is marked as one home, its position kept, the lot's bedrooms not (${JSON.stringify(kept.about)})`);
      check(posts(b, 'spaces').map((x) => x.category).join() === 'private_room', `${name}: the room the host ticked is still added`);
      check(posts(b, 'properties').length === 1 && posts(b, 'properties')[0].address === (/^Unit/.test(typed) ? `${STREET} ${typed}` : STREET), `${name}: the saved street has only a unit the host typed (${posts(b, 'properties')[0].address})`);
      check(await page.locator('[data-part-notice]').count() === 0, `${name}: said, so nothing is asked again`);
      await context.close();
    }
    for (const [label, typed] of [[null, '2'], ['2', '3']]) {
      recordUnit = label;
      const { context, page, b } = await open1(typedAt(`Unit ${typed}`));
      await page.click('.ap [data-ap=lot-unit]'); await found(page);
      check((await scans(page)).at(-1).unit === typed && await owner(page) === 'condo', `"One unit" scans the unit typed (${typed}), not the record's`);
      await isUnit(page, `"One unit", Unit ${typed}`);
      const kept = await added(page, b);
      check(kept.ideas.length === 0 && kept.about.bedrooms === null && kept.about.scope === 'unit' && kept.about.homes === 8 && posts(b, 'properties')[0].address === `${STREET} Unit ${typed}`, `then nothing of the lot is kept, and the street names the unit (${JSON.stringify(kept)})`);
      await context.close();
    }
    {
      recordUnit = null;
      const { context, page, b } = await open1(typedAt('#1, 2'));
      const before = (await scans(page)).length;
      await page.click('.ap [data-ap=lot-unit]');
      const box = page.locator('.ap [data-ap=unit-typed] input'); await box.waitFor();
      check((await scans(page)).length === before, 'two units typed, then "One unit": which one is asked, unit 1 is not assumed');
      await box.fill('1 and 2'); await box.press('Enter');
      check((await scans(page)).length === before && /Type one unit number/.test(await page.locator('.ap [data-ap=unit-count]').innerText()), 'two units are not taken there either');
      await box.fill('2'); await box.press('Enter'); await found(page);
      check((await scans(page)).at(-1).unit === '2', 'the one named is scanned');
      await isUnit(page, 'the unit named');
      await added(page, b);
      check(posts(b, 'properties')[0].address === `${STREET} Unit 2`, `the unit named is saved (${posts(b, 'properties')[0].address})`);
      await context.close();
    }
    {
      recordUnit = '2';
      const { context, page, b } = await open1(typedAt('Unit 3'));
      await page.click('.ap [data-ap=lot-whole]'); await found(page);
      check(await lot(page).count() === 0 && await owner(page) === 'building', '"The whole property" closes the question too');
      check(/12/.test(await tile(page)) && await page.locator('.ap [data-ap=shared]').count() === 0, 'and the lot\u2019s own figures are theirs');
      const kept = await added(page, b);
      check(kept.about?.scope !== 'whole_unsaid' && posts(b, 'properties')[0].address === STREET, 'saved as the whole property, with no unit and no unsaid marker');
      await context.close();
    }
    {
      recordUnit = '2';
      const { context, page } = await open1(typedAt('Unit 2'));
      await isUnit(page, 'a typed unit the record lists');
      await context.close();
    }
    // a house and its second home on one parcel: 2 homes, 5 bedrooms in all
    for (const said of ['whole', 'unit']) {
      recordUnit = null; parcel = 'adu';
      const { context, page, b } = await open1(typedAt());
      await page.locator('.ap [data-idea=backyard]').check();
      await page.click('.ap [data-ap=add]');
      if (process.env.SHOT_DIR) await page.locator('.ap .ap-foot').screenshot({ path: `${process.env.SHOT_DIR}/ask.png` });
      check(/2 homes on this lot/.test(await page.locator('.ap [data-ap=part-ask]').innerText()) && posts(b, 'properties').length === 0, 'house with a second home: Add asks which part, and saves nothing yet');
      const kept = await answered(page, b, said), a = kept.about;
      check(a.scope === said && a.homes === 2 && Number.isFinite(a.lat) && a.bedrooms === (said === 'whole' ? 5 : null), `"${said}": the answer, the position and only the bedrooms that are theirs are kept (${JSON.stringify(a)})`);
      check(said === 'whole' ? kept.ideas.some((i) => i.key === 'backyard' && i.lowCents > 0) : kept.ideas.length === 0, `"${said}": ${said === 'whole' ? 'the lot\u2019s ideas are kept with their figures' : 'no figure of the lot is kept'}`);
      check(posts(b, 'spaces').map((x) => x.category).join() === 'backyard', `"${said}": the backyard the host ticked is added either way`);
      await context.close();
    }
    // one condominium record, Unit 1 with 2 bedrooms, and "Apt 99" typed
    {
      recordUnit = null; parcel = 'condo';
      const start = async () => { const b = new Backend(empty()); const o = await open(b); await o.page.goto(PAGE); await o.page.waitForSelector('.tabs'); await goPlaces(o.page);
        await o.page.fill('[data-add-slot] input[name=address]', typedAt('Apt 99')); await o.page.click('.ap [data-ap=scan]'); await o.page.waitForSelector('.ap [data-ap=unit-missed]'); return { ...o, b }; };
      const one = await start();
      check(/Unit 99 was not found at this address\. The only record here is Unit 1\./.test(await one.page.locator('.ap [data-ap=unit-missed]').innerText()) && await one.page.locator('.ap [data-ap=fact], .ap [data-ap=idea]').count() === 0, '"Apt 99": said as not found, and nothing of Unit 1 is shown');
      await one.page.click('.ap [data-ap=unit-by-hand]'); await heading(one.page, 'Add what you rent here.');
      check(await one.page.locator('.ap [data-ap=fact], .ap [data-ap=idea]').count() === 0, 'going on with Unit 99 fills in nothing');
      await one.page.locator('.ap [data-kind=entire_home]').check();
      const kept = await added(one.page, one.b), row = posts(one.b, 'properties')[0];
      check(kept.ideas.length === 0 && kept.about.bedrooms === null && kept.about.type === null, `no bed or figure of Unit 1 is saved (${JSON.stringify(kept)})`);
      check(row.address === `${STREET} Unit 99` && row.city === 'Los Angeles' && row.postal_code === '90097' && posts(one.b, 'spaces').length === 1, `the place is saved as Unit 99 with what the host ticked (${JSON.stringify(row)})`);
      await one.context.close();
      const two = await start();
      await two.page.fill('.ap [data-ap=unit-typed] input', '1'); await two.page.click('.ap [data-ap=unit-typed] button'); await found(two.page);
      check(/2/.test(await two.page.locator('.ap [data-fact=bedrooms]').innerText()), 'corrected to Unit 1: that unit\u2019s own record opens');
      await added(two.page, two.b);
      check(posts(two.b, 'properties')[0].address === `${STREET} Unit 1`, `and it is saved as Unit 1 (${posts(two.b, 'properties')[0].address})`);
      await two.context.close();
    }
    // places saved before: the unsaid marker, and no marker at all
    const savedPlaces = async (list, o = {}) => {
      const db = { ...empty(), properties: list.map((x, n) => ({ id: `p${n + 1}`, title: `Fixture place ${n + 1}`, address: x.address ?? STREET, city: 'Los Angeles', state: 'CA', postal_code: '90097', timezone: 'America/Los_Angeles', created_at: iso(now - 9e9) })),
        spaces: list.map((x, n) => ({ id: `s${n + 1}`, property_id: `p${n + 1}`, parent_space_id: null, category: 'entire_home', title: 'Whole home', quantity: 1, created_at: iso(now - 8e9) })) };
      const b = new Backend(db); const w = await open(b, o);
      const kept = (k) => Object.fromEntries(list.flatMap((x, n) => (x[k] ? [[`p${n + 1}`, x[k]]] : [])));
      await w.context.addInitScript(([a, i]) => { try { if (!localStorage.getItem('seeded')) { localStorage.setItem('seeded', '1'); localStorage.setItem('everyspace.about', a); localStorage.setItem('everyspace.ideas', i); } } catch {} }, [JSON.stringify(kept('about')), JSON.stringify(kept('ideas'))]);
      const asked = []; w.page.on('request', (r) => { const h = new URL(r.url()).hostname; if (/^https?:/.test(r.url()) && h !== '127.0.0.1' && !h.endsWith('.supabase.co') && h !== 'cdn.jsdelivr.net') asked.push(r.url()); });
      await w.page.goto(PAGE); await w.page.waitForSelector('.tabs'); await goPlaces(w.page); return { ...w, b, asked };
    };
    const savedPlace = (about, ideas, address = STREET) => savedPlaces([{ about, ideas, address }]);
    const store = (page) => page.evaluate(() => ({ about: JSON.parse(localStorage.getItem('everyspace.about')).p1 ?? null, ideas: JSON.parse(localStorage.getItem('everyspace.ideas')).p1 ?? [] }));
    const subject = (page) => page.evaluate(async () => { await loadMods(); MODS.fv ??= await import('../core/data/feature-values-la.js').catch(() => null) ?? { FEATURE_VALUES_LA: {} }; const real = MODS.vc.covers; MODS.vc = { ...MODS.vc, covers: () => true }; const out = suggestFacts(); MODS.vc = { ...MODS.vc, covers: real }; return { facts: out, ideas: ideasNow().map((x) => [x.key, x.lowCents]) }; });
    const OLD = { type: 'condo', bedrooms: 12, lat: 34.06, lng: -118.26 }, OLD_IDEAS = [{ key: 'backyard', label: 'Backyard', lowCents: 249700, highCents: 700100, rulesApplied: false, fromScan: true }];
    recordUnit = null; parcel = 'apartments'; identity = true;
    const UNSAID = { type: null, bedrooms: null, lat: null, lng: null, scope: 'whole_unsaid', homes: 8 };
    // the ideas the synthetic records give, as they are kept; a saved place holding exactly these differs in nothing
    const idea = (key, label, lowCents, highCents, rulesApplied) => ({ key, label, lowCents, highCents, rulesApplied, fromScan: true, rulesCoverage: rulesApplied ? 'full' : 'no_rule_on_file' });
    const YARD = idea('backyard', 'Backyard', 249696, 700128, false), ROOM = idea('private_room', 'Private room', 284364, 561864, true), BED = idea('garden_plot', 'Garden bed space', 11472, 32172, false);
    const POOL = { key: 'pool', label: 'Pool' }, HOUSE_IDEAS = [YARD, POOL, ROOM, BED], CONDO_IDEAS = [{ key: 'backyard', label: 'Backyard' }, POOL, ROOM];
    const YARD_LINE = 'Backyard: $2,497 to $7,001 a year (local rules not applied), becomes $2,497 to $7,001 a year (local rules none on file)';
    const NEW_LINES = ['Private room: $2,844 to $5,619 a year (local rules applied), added as an idea', 'Garden bed space: $115 to $322 a year (local rules none on file), added as an idea'];
    const YARD_ADDED = 'Backyard: $2,497 to $7,001 a year (local rules none on file), added as an idea';
    // the ways to answer the list: the saved values can be kept, or the reason why not is said. `keep`: 'yes', 'unmarked' (kept, with the line about an earlier address), 'unit_lost', or why not
    const KEEP_NOTE = { yes: '“Keep my saved values” only notes which part of the lot is yours. Every other value stays as you saved it.', unit_lost: 'Keeps your saved values; the unit you just chose is not saved.',
      address: 'The address was changed after these values were saved. They belong to the earlier address, so they cannot be kept for this one.', lot: 'The saved values may be the whole lot’s, so they cannot be kept for one home on it.',
      spot: 'The record found is not at the exact spot where this place was saved. The saved values may be an earlier address’s, so they cannot be kept for this one.' };
    const answers = async (page, keep, what) => {
      const canKeep = ['yes', 'unmarked', 'unit_lost'].includes(keep), earlier = await page.locator('dialog[open] [data-ap=recheck-earlier]').allInnerTexts();
      check(JSON.stringify(earlier) === JSON.stringify(keep === 'unmarked' ? ['If you changed the address since saving, these are the earlier address’s.'] : []), `${what}: the line about an earlier address (${JSON.stringify(earlier)})`);
      const got = await page.locator('dialog[open] [data-add-panel] .ap-actions button').allInnerTexts(), note = await page.locator('dialog[open] [data-ap=recheck-keep-note]').innerText();
      check(JSON.stringify(got) === JSON.stringify(['Use these values', ...(canKeep ? ['Keep my saved values'] : []), 'Cancel']) && note === KEEP_NOTE[keep === 'unmarked' ? 'yes' : keep], `${what}: the answers offered (${got.join(' | ')}; ${note})`); };
    const listed = async (page, lines, what, keep = 'yes') => { await page.waitForSelector('dialog[open] [data-ap=recheck-changes]'); const got = await page.locator('dialog[open] [data-ap=recheck-changes] li').allInnerTexts();
      check(JSON.stringify(got) === JSON.stringify(lines), `${what}: every difference is listed, old and new (${JSON.stringify(got)})`); await answers(page, keep, what); };
    const confirmList = async (page) => { await page.click('dialog[open] [data-ap=recheck-confirm]'); const told = await toastText(page); await closed(page); return told; };
    const ask = async (page) => { await page.click('#place-p1 [data-act=whichpart]'); await page.waitForSelector('dialog[open] [data-ap=part-ask]'); };
    const noWrites = (b) => !b.log.some((r) => r.method !== 'GET' && /\/rest\/v1\/(properties|spaces)/.test(r.path));
    {
      const { context, page, b } = await savedPlace(UNSAID, []);
      const btn = page.locator('#place-p1 [data-act=whichpart]');
      check(await btn.innerText() === 'Tell us which part is yours' && /8 homes/.test(await page.locator('[data-part-notice=unsaid]').innerText()), 'a place saved as unsaid shows "Tell us which part is yours"');
      check((await scans(page)).length === 0, 'and is not looked up before the tap');
      await ask(page);
      check((await scans(page)).length === 1, 'one tap looks the address up and asks');
      const lines = ['Bedrooms: 12, added', 'Map position: 34.06, -118.26, added', YARD_ADDED, ...NEW_LINES], before = JSON.stringify({ about: UNSAID, ideas: [] });
      await page.click('dialog[open] [data-ap=part-whole]'); await listed(page, lines, '"The whole lot"');
      check(JSON.stringify(await store(page)) === before && noWrites(b), 'nothing is saved before Confirm');
      await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      check(JSON.stringify(await store(page)) === before && noWrites(b), 'Cancel: the saved place is unchanged');
      await ask(page); await page.click('dialog[open] [data-ap=part-whole]'); await listed(page, lines, '"The whole lot" again'); await confirmList(page);
      const s = await store(page);
      check(isDeepStrictEqual(s, { about: { type: null, bedrooms: 12, lat: 34.06, lng: -118.26, scope: 'whole', homes: 8 }, ideas: [YARD, ROOM, BED] }), `confirmed: exactly what was listed is saved (${JSON.stringify(s)})`);
      check(await page.locator('[data-part-notice]').count() === 0 && noWrites(b), 'and the question is gone');
      await context.close();
    }
    {
      // the host said they do not live there, so a private room was left out, and they had corrected the yard on the photo
      const about = { ...UNSAID, type: 'house', bedrooms: 5, lat: 34.06, lng: -118.26, homes: 2 };
      parcel = 'adu';
      const { context, page, b } = await savedPlace(about, OLD_IDEAS);
      const x = await subject(page);
      check(JSON.stringify(x) === JSON.stringify({ facts: {}, ideas: [['backyard', null]] }), `while unsaid, the bedrooms are compared with nothing and the figures withheld (${JSON.stringify(x)})`);
      await ask(page); await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      check(JSON.stringify(await store(page)) === JSON.stringify({ about, ideas: OLD_IDEAS }), 'nothing changes by opening the question and leaving it');
      const lines = [YARD_LINE, ...NEW_LINES], before = JSON.stringify({ about, ideas: OLD_IDEAS });
      await ask(page); await page.click('dialog[open] [data-ap=part-whole]'); await listed(page, lines, '"The whole lot", the private room left out earlier among them');
      check(JSON.stringify(await store(page)) === before && noWrites(b), 'nothing is saved before Confirm');
      await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      check(JSON.stringify(await store(page)) === before && JSON.stringify(await subject(page)) === JSON.stringify(x) && noWrites(b), 'Cancel: the saved ideas and figures are as they were, no private room comes back');
      await ask(page); await page.click('dialog[open] [data-ap=part-whole]'); await listed(page, lines, '"The whole lot" again'); await confirmList(page);
      const s = await store(page);
      check(isDeepStrictEqual(s, { about: { ...about, scope: 'whole' }, ideas: [YARD, ROOM, BED] }), `confirmed: exactly what was listed is saved (${JSON.stringify(s)})`);
      check((await subject(page)).ideas[0][1] === YARD.lowCents && noWrites(b), 'the figures are shown again, and nothing in the account is rewritten');
      await context.close();
    }
    {
      parcel = 'apartments';
      const { context, page, b } = await savedPlace({ ...OLD, scope: 'whole_unsaid', homes: 8 }, OLD_IDEAS);
      await ask(page); await page.click('dialog[open] [data-ap=part-unit]'); await page.waitForSelector('dialog[open] [data-ap=recheck-changes]');
      check((await store(page)).about.bedrooms === 12, '"One home on it": what goes is listed before anything is removed');
      await page.click('dialog[open] [data-ap=recheck-confirm]'); await toastText(page); await closed(page);
      const s = await store(page);
      check(s.about.scope === 'unit' && s.about.bedrooms === null && JSON.stringify(s.ideas) === JSON.stringify([{ key: 'backyard', label: 'Backyard' }]), `"One home on it": no lot bedrooms, and the earlier idea stays by name (${JSON.stringify(s)})`);
      check(noWrites(b), 'the saved place and its spaces are not rewritten');
      await context.close();
    }
    {
      // the address is found, but not matched to exactly one parcel: another parcel must not answer for this place
      identity = false;
      const { context, page, b } = await savedPlace(UNSAID, OLD_IDEAS);
      await page.click('#place-p1 [data-act=whichpart]'); await page.waitForSelector('dialog[open] [data-ap=recheck-none]');
      const text = await page.locator('dialog[open] [data-ap=recheck-none]').innerText();
      check(text === 'Could not match this address to one parcel — nothing was changed' && await page.locator('dialog[open] [data-ap=part-ask]').count() === 0, `not matched to one parcel: said, and nothing is asked (${text})`);
      await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      check(JSON.stringify(await store(page)) === JSON.stringify({ about: UNSAID, ideas: OLD_IDEAS }) && noWrites(b), 'and nothing is marked');
      identity = true; await context.close();
    }
    {
      const known = await savedPlace({ ...OLD, bedrooms: 2, scope: 'unit', homes: 1 }, OLD_IDEAS), k = await subject(known.page);
      check(k.facts.p1?.bedrooms === 2 && k.ideas[0][1] === 249700 && await known.page.locator('[data-part-notice]').count() === 0, `a place whose part is known is compared and keeps its figures, with nothing asked (${JSON.stringify(k)})`);
      await known.page.waitForTimeout(400);
      check((await scans(known.page)).length === 0, 'and it is not looked up again');
      await known.context.close();
    }
    for (const fake of [true, false]) {
      // saved before the question existed, no marker: as they were. fake: false runs the page's own lookup, were it ever called
      const N = 6, list = Array.from({ length: N }, (_, n) => ({ about: { ...OLD, bedrooms: n + 1 }, ideas: OLD_IDEAS, address: `${8800 + n} Fixture Way` }));
      const { context, page, b, asked } = await savedPlaces(list, { fake });
      const x = await subject(page); await page.waitForTimeout(800);
      check(asked.length === 0 && (!fake || (await scans(page)).length === 0), `${N} places with no marker${fake ? '' : ', the real lookup in place'}: zero outside requests on load (${asked.join(' | ')})`);
      check(Object.keys(x.facts).length === N && list.every((_, n) => x.facts[`p${n + 1}`].bedrooms === n + 1) && x.ideas.length === N && x.ideas.every((i) => i[1] === 249700), 'their bedrooms are compared and their figures shown, as saved');
      // the same cards as places with nothing saved from a scan, which never had anything to ask
      const cards = (p) => p.locator('.place').evaluateAll((els) => els.map((el) => el.outerHTML)), bare = await savedPlaces(list.map(({ address }) => ({ address })), { fake });
      check(await page.locator('[data-part-notice], [data-act=whichpart]').count() === 0 && JSON.stringify(await cards(page)) === JSON.stringify(await cards(bare.page)), 'no question and no notice on any card');
      await bare.context.close();
      const kept = await page.evaluate(() => [localStorage.getItem('everyspace.about'), localStorage.getItem('everyspace.ideas')]);
      check(kept[0] === JSON.stringify(Object.fromEntries(list.map((p, n) => [`p${n + 1}`, p.about]))) && kept[1] === JSON.stringify(Object.fromEntries(list.map((p, n) => [`p${n + 1}`, p.ideas]))) && noWrites(b), 'no marker is written and nothing saved is changed');
      await context.close();
    }
    {
      parcel = 'condo';
      const { context, page, b } = await savedPlace({ ...OLD, bedrooms: 2, lat: 34.05, lng: -118.25, scope: 'whole_unsaid', homes: 8 }, [], `${STREET} Unit 99`);
      await page.click('#place-p1 [data-act=whichpart]'); await page.waitForSelector('dialog[open] [data-ap=unit-missed]');
      check(/Unit 99 was not found/.test(await page.locator('dialog[open] [data-ap=unit-missed]').innerText()), 'a place saved as Unit 99 with Unit 1\u2019s beds: checking it says Unit 99 was not found');
      await page.click('dialog[open] [data-unit="1"]'); await page.waitForSelector('dialog[open] [data-ap=recheck-changes]');
      const list = await page.locator('dialog[open] [data-ap=recheck-changes] li').allInnerTexts();
      check(list[0] === `Address: ${STREET} Unit 99, becomes ${STREET} Unit 1` && list.length === 2 && /^Private room: \$[\d,]+ to \$[\d,]+ a year \(local rules applied\), added as an idea$/.test(list[1]) && noWrites(b), `the unit the host picked is listed before it goes into the address (${JSON.stringify(list)})`);
      await page.click('dialog[open] [data-ap=recheck-confirm]'); await toastText(page); await closed(page);
      const s = await store(page);
      check(s.about.scope === 'unit' && s.about.bedrooms === 2 && b.db.properties[0].address === `${STREET} Unit 1`, `picking Unit 1 keeps its own beds, under its own address (${b.db.properties[0].address})`);
      await context.close();
    }
    {
      // one home already said, saved as Unit 99; the host picks Unit 1 in the check and then keeps what was saved
      parcel = 'condo';
      const about = { ...OLD, bedrooms: 2, lat: 34.05, lng: -118.25, scope: 'unit', homes: 8 }, at = `${STREET} Unit 99`;
      const { context, page, b } = await savedPlace(about, OLD_IDEAS, at);
      await page.click('#place-p1 .place-actions [data-act=checkplace]'); await page.waitForSelector('dialog[open] [data-ap=unit-missed]');
      await page.click('dialog[open] [data-unit="1"]'); await page.waitForSelector('dialog[open] [data-ap=recheck-changes]');
      await answers(page, 'unit_lost', 'a unit picked in this step');
      await page.click('dialog[open] [data-ap=recheck-keep]'); await toastText(page); await closed(page);
      check(isDeepStrictEqual(await store(page), { about, ideas: OLD_IDEAS }) && b.db.properties[0].address === at && noWrites(b), `kept: the values and Unit 99 stay as saved (${b.db.properties[0].address})`);
      await context.close();
    }
    // ---- "Check this address again" on every saved place: the real lookup over synthetic records, answered by the real core
    const AT = { lat: 34.06, lng: -118.26 }, HOUSE3 = { type: 'house', bedrooms: 3, ...AT }, LOT12 = { type: 'house', bedrooms: 12, ...AT };
    const NOT_MATCHED = 'Could not match this address to one parcel — nothing was changed', FAILED = 'This address could not be looked up just now — nothing was changed';
    const PICKED = [...OLD_IDEAS, { key: 'pool', label: 'Pool' }];
    const checkBtn = '#place-p1 .place-actions [data-act=checkplace]';
    const again = async (page, sel) => { await page.click(checkBtn); await page.waitForSelector(`dialog[open] ${sel}`); };
    const same = async (page, about, ideas) => JSON.stringify(await store(page)) === JSON.stringify({ about, ideas });
    parcel = 'house'; identity = true;
    {
      const { context, page, b } = await savedPlace(HOUSE3, HOUSE_IDEAS);
      check(await page.locator(checkBtn).innerText() === 'Check this address again' && (await scans(page)).length === 0, 'a saved place offers "Check this address again", and nothing is looked up before the tap');
      await page.click(checkBtn); const said = await toastText(page); await closed(page);
      check(said === 'Checked — nothing changed' && await same(page, { ...HOUSE3, scope: 'whole', homes: 1 }, HOUSE_IDEAS) && noWrites(b), `one home on the record: only the marker is added (${said}; ${JSON.stringify(await store(page))})`);
      check((await scans(page)).length === 1, 'one tap is one scan');
      await context.close();
    }
    for (const [what, about, kind, matched] of [['saved 34.176,-118.562, record 34.060,-118.260', { ...HOUSE3, lat: 34.176, lng: -118.562 }, 'house', true], ['the same, on a lot of 8', { ...LOT12, lat: 34.176, lng: -118.562 }, 'apartments', true],
      ['not matched to one parcel', HOUSE3, 'house', false], ['saved without a position', null, 'apartments', true]]) {
      parcel = kind; identity = matched;
      const { context, page, b } = await savedPlace(about, PICKED);
      await again(page, '[data-ap=recheck-none]');
      const text = await page.locator('dialog[open] [data-ap=recheck-none]').innerText();
      check(text === NOT_MATCHED && await page.locator('dialog[open] [data-ap=part-ask]').count() === 0, `${what}: said, and nothing is asked (${text})`);
      await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      check(await same(page, about, PICKED) && noWrites(b), `${what}: nothing is changed`);
      await context.close();
    }
    identity = true;
    for (const kind of ['down', 'timeout']) {
      parcel = kind;
      const { context, page, b } = await savedPlace(HOUSE3, HOUSE_IDEAS);
      await again(page, '[data-ap=recheck-none]');
      const text = await page.locator('dialog[open] [data-ap=recheck-none]').innerText();
      check(text === FAILED && await same(page, HOUSE3, HOUSE_IDEAS) && noWrites(b), `${kind}: said plainly, nothing changed (${text})`);
      parcel = 'house';
      check(await page.locator('dialog[open] [data-ap=recheck-again]').innerText() === 'Retry', `${kind}: Retry is offered`);
      await page.click('dialog[open] [data-ap=recheck-again]');
      check(await toastText(page) === 'Checked — nothing changed' && await same(page, { ...HOUSE3, scope: 'whole', homes: 1 }, HOUSE_IDEAS) && noWrites(b), `${kind}: Retry looks again and finishes`);
      await context.close();
    }
    parcel = 'apartments';
    {
      const asRecord = { ...LOT12, type: null };
      const { context, page, b } = await savedPlace(asRecord, HOUSE_IDEAS);
      await again(page, '[data-ap=part-ask]'); await shot(page, 'recheck-ask');
      check(JSON.stringify(await page.locator('dialog[open] [data-ap=part-ask] button').allInnerTexts()) === JSON.stringify(['The whole lot', 'One home on it']), 'several homes: the question is asked there');
      await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      check(await same(page, asRecord, HOUSE_IDEAS), 'Cancel at the question: untouched');
      await again(page, '[data-ap=part-ask]'); await page.click('dialog[open] [data-ap=part-whole]'); const said = await toastText(page); await closed(page);
      check(said === 'Checked — nothing changed', `nothing differs (${said})`);
      check(await same(page, { ...asRecord, scope: 'whole', homes: 8 }, HOUSE_IDEAS) && noWrites(b), `"The whole lot" with nothing differing adds only the marker (${JSON.stringify(await store(page))})`);
      await context.close();
    }
    {
      const { context, page, b } = await savedPlace(LOT12, PICKED);
      await again(page, '[data-ap=part-ask]'); await page.click('dialog[open] [data-ap=part-unit]'); await page.waitForSelector('dialog[open] [data-ap=recheck-changes]'); await shot(page, 'recheck-lost');
      const lost = await page.locator('dialog[open] [data-ap=recheck-changes] li').allInnerTexts();
      check(JSON.stringify(lost) === JSON.stringify(['Kind of home: House, becomes Condo', 'Bedrooms: 12, removed', 'Backyard: $2,497 to $7,001 a year (local rules not applied), removed (the idea stays, without a figure)']), `"One home on it": what would go is listed (${JSON.stringify(lost)})`); await answers(page, 'lot', '"One home on it"');
      await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      check(await same(page, LOT12, PICKED), 'Cancel at the list: untouched');
      await again(page, '[data-ap=part-ask]'); await page.click('dialog[open] [data-ap=part-unit]'); await page.click('dialog[open] [data-ap=recheck-confirm]'); await toastText(page); await closed(page);
      const s = await store(page);
      check(s.about.scope === 'unit' && s.about.homes === 8 && s.about.bedrooms === null && JSON.stringify(s.ideas) === JSON.stringify([{ key: 'backyard', label: 'Backyard' }, { key: 'pool', label: 'Pool' }]) && noWrites(b), `confirmed: the lot's beds and yard figure are gone, the ideas stay by name (${JSON.stringify(s)})`);
      await context.close();
    }
    {
      // the whole lot is theirs, the beds are corrected and the private room was ruled out: the answer is saved without losing either
      const mine = { ...LOT12, type: null, bedrooms: 4 }, lines = ['Bedrooms: 4, becomes 12', YARD_LINE, ...NEW_LINES];
      const { context, page, b } = await savedPlace(mine, PICKED), address = b.db.properties[0].address;
      await again(page, '[data-ap=part-ask]'); await page.click('dialog[open] [data-ap=part-whole]'); await listed(page, lines, 'the whole lot, with corrections', 'unmarked'); await shot(page, 'recheck-keep');
      check(await same(page, mine, PICKED) && noWrites(b), 'nothing is saved before an answer');
      await page.click('dialog[open] [data-ap=recheck-keep]'); const said = await toastText(page); await closed(page);
      const answeredRow = { ...mine, scope: 'whole', homes: 8 };
      check(said === 'Checked. Your saved values are kept.' && await same(page, answeredRow, PICKED) && b.db.properties[0].address === address && noWrites(b), `"Keep my saved values": the answer is saved, the beds and ideas are byte for byte the same (${said}; ${JSON.stringify(await store(page))})`);
      check(!(await subject(page)).ideas.some(([k]) => k === 'private_room'), 'and no private room comes back');
      await noToast(page); await again(page, '[data-ap=part-ask]'); await page.click('dialog[open] [data-ap=part-whole]'); await listed(page, lines, 'checked once more');
      await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      check(await same(page, answeredRow, PICKED) && noWrites(b), 'Cancel after that: untouched');
      await again(page, '[data-ap=part-ask]'); await page.click('dialog[open] [data-ap=part-whole]'); await listed(page, lines, 'and again');
      const told = await confirmList(page), s = await store(page);
      check(told === 'Saved: the whole lot is yours.' && isDeepStrictEqual(s, { about: { ...answeredRow, bedrooms: 12 }, ideas: [YARD, POOL, ROOM, BED] }) && noWrites(b), `"Use these values": exactly what was listed is saved (${told}; ${JSON.stringify(s)})`);
      await context.close();
    }
    {
      // cancelled while the lookup is still running: its late answer changes nothing
      parcel = 'house';
      const { context, page } = await savedPlace(HOUSE3, PICKED);
      await page.evaluate(() => window.__scan.hold()); await again(page, '[data-ap=stages]'); await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      await page.evaluate(() => window.__scan.release()); await page.waitForTimeout(900);
      check(await same(page, HOUSE3, PICKED) && await page.locator('.toast').count() === 0, 'Cancel during the lookup: untouched, also when the answer comes later');
      await context.close();
    }
    {
      // something typed on the page and not saved yet
      const { context, page, b } = await savedPlace({ ...HOUSE3, scope: 'whole_unsaid', homes: 8 }, HOUSE_IDEAS);
      b.db.channel_listings.push({ id: 'l1', space_id: 's1', channel: 'airbnb', status: 'live', booking_mode: 'request', url: null, created_at: iso(now) });
      await page.reload(); await page.waitForSelector('.tabs'); await goPlaces(page);
      const box = page.locator('form[data-form=import] input[name=url]').first();
      if (!await box.isVisible()) await page.locator('#space-s1 details summary').first().click();
      await box.fill('https://www.airbnb.com/calendar/ical/1.ics');
      await page.evaluate(() => { document.querySelector('form[data-form=import] input[name=url]').dataset.same = '1'; });
      await page.click(checkBtn); const said = await toastText(page); await closed(page);
      check(said === 'Checked — nothing changed', `nothing differs (${said})`);
      check(await box.inputValue() === 'https://www.airbnb.com/calendar/ical/1.ics' && await box.getAttribute('data-same') === '1', 'the check does not redraw over something typed on the page');
      check((await store(page)).about.scope === 'whole' && await page.locator('#place-p1 [data-part-notice]').count() === 0, 'and this place\u2019s own lines are up to date');
      await context.close();
    }
    {
      // the address is edited: the marker was the old address's
      const marked = { ...HOUSE3, scope: 'whole', homes: 1 };
      const { context, page, b } = await savedPlace(marked, PICKED, '400 N Example Ave');
      const edit = async (fill) => { await noToast(page); await page.click('#place-p1 [data-act=editplace]'); await page.waitForSelector('dialog[open] #place-address'); await fill(); await page.click('dialog[open] button[type=submit]'); await toastText(page); await closed(page); };
      await edit(() => page.fill('dialog[open] input[name=title]', 'New name'));
      check(await same(page, marked, PICKED) && await page.locator('[data-part-notice]').count() === 0, 'an edit that leaves the address alone keeps the marker');
      for (const [what, box, text] of [['ZIP+4', 'input[name=postal_code]', '90097-0001'], ['no ZIP', 'input[name=postal_code]', ''], ['a ZIP', 'input[name=postal_code]', '90097'], ['North, Avenue', '#place-address', '400 North Example Avenue'], ['N, Ave', '#place-address', '400 N Example Ave']]) {
        await edit(() => page.fill(`dialog[open] ${box}`, text));
        check(await same(page, what === 'no ZIP' ? { ...marked, at: '400 N Example Ave, Los Angeles, CA 90097-0001' } : marked, PICKED) && await page.locator('[data-part-notice]').count() === 0, `${what}: the same address, the marker stays`);
      }
      const shown0 = await subject(page);
      const n = (await scans(page)).length;
      await edit(() => page.fill('dialog[open] #place-address', STREET));
      const BEFORE = '400 N Example Ave, Los Angeles, CA 90097', changed = { ...HOUSE3, addressChanged: true, was: { address: BEFORE, about: marked } };
      check(await same(page, changed, PICKED), `a changed address clears the marker and drops nothing (${JSON.stringify(await store(page))})`);
      const x = await subject(page);
      check(JSON.stringify(x) === JSON.stringify(shown0) && shown0.ideas[0][1] === 249700, `what the old address had is still shown (${JSON.stringify(x)})`);
      check(await page.locator('[data-part-notice=address] p').innerText() === 'Bedrooms and figures here are from the previous address \u2014 check again.', 'with one plain line that says where it is from');
      await page.click('button[data-tab="today"]');
      check(/\$2,497 to \$7,001 a year.*The figure is from the previous address \u2014 check again\./.test(await page.locator('[data-advice=idea-not-added]').first().innerText()), 'and the figure itself says so where it is shown');
      await goPlaces(page);
      await edit(() => page.fill('dialog[open] #place-address', '400 North Example Avenue'));
      check(await same(page, marked, PICKED) && await page.locator('[data-part-notice]').count() === 0, 'back at the earlier address, everything is as it was before');
      await edit(() => page.fill('dialog[open] #place-address', STREET));
      check((await store(page)).about.addressChanged === true, 'and changed again');
      check((await scans(page)).length === n && await page.locator('[data-part-notice=address] [data-act=checkplace]').count() === 1, 'the check is offered, and nothing is looked up before the tap');
      const waiting = JSON.stringify(await store(page));
      await noToast(page); await page.click('[data-part-notice=address] [data-act=checkplace]'); await page.waitForSelector('dialog[open] [data-ap=recheck-changes]');
      const near = await page.locator('dialog[open] [data-ap=recheck-changes] li').allInnerTexts();
      check(near.some((t) => /^Backyard: \$2,497 to \$7,001 a year/.test(t)) && !near.some((t) => /^(Kind|Bedrooms|Map|Address)/.test(t)), `another address at the same spot, same kind and bedrooms: the earlier figure is listed, not kept as current (${JSON.stringify(near)})`); await answers(page, 'address', 'another address at the same spot');
      await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      check(JSON.stringify(await store(page)) === waiting && await page.locator('[data-part-notice=address]').count() === 1, 'Cancel: nothing is written, not even the marker, and the line about the previous address stays');
      await page.click('[data-part-notice=address] [data-act=checkplace]'); await page.click('dialog[open] [data-ap=recheck-confirm]'); const told = await toastText(page); await closed(page);
      const kept = await store(page);
      check(told === 'Checked and saved.' && kept.about.scope === 'whole' && !kept.about.addressChanged && kept.ideas.find((i) => i.key === 'backyard').lowCents !== 249700 && await page.locator('[data-part-notice]').count() === 0, `confirmed: only the new address's figures are left (${told}; ${JSON.stringify(kept)})`);
      await page.evaluate((i) => localStorage.setItem('everyspace.ideas', JSON.stringify({ p1: i })), PICKED);
      // and to another property altogether
      b.db.properties[0].address = '400 N Example Ave'; await page.evaluate(() => { const o = JSON.parse(localStorage.getItem('everyspace.about')); Object.assign(o.p1, { type: 'condo', lat: 34.176, lng: -118.562, bedrooms: 5 }); localStorage.setItem('everyspace.about', JSON.stringify(o)); });
      await page.reload(); await page.waitForSelector('.tabs'); await goPlaces(page);
      await edit(() => page.fill('dialog[open] #place-address', STREET));
      await noToast(page); await again(page, '[data-ap=recheck-changes]');
      const lost = await page.locator('dialog[open] [data-ap=recheck-changes] li').allInnerTexts();
      check(lost[0] === 'Kind of home: Condo, becomes House' && lost[1] === 'Bedrooms: 5, becomes 3' && lost[2] === 'Map position: 34.176, -118.562, becomes 34.06, -118.26' && lost.some((t) => /^Backyard: \$2,497 to \$7,001 a year/.test(t)), `another property: what the old one had is listed first (${JSON.stringify(lost)})`); await answers(page, 'address', 'another property');
      await page.click('dialog[open] [data-ap=recheck-confirm]'); await toastText(page); await closed(page);
      const s = await store(page);
      check(s.about.bedrooms === 3 && s.about.lat === 34.06 && s.about.scope === 'whole' && !s.about.addressChanged && posts(b, 'properties').length === 0, `then the new address's record is kept (${JSON.stringify(s.about)})`);
      check(b.db.properties[0].address === STREET, 'and the address is the text the host typed');
      await context.close();
    }
    {
      // a condominium record that is Unit 1's own: the check never writes that unit into the host's address
      parcel = 'condo';
      const CONDO = { type: 'condo', bedrooms: 2, lat: 34.05, lng: -118.25 };
      const { context, page, b } = await savedPlace(CONDO, CONDO_IDEAS);
      await page.click(checkBtn); const said = await toastText(page); await closed(page);
      check(said === 'Checked \u2014 nothing changed' && b.db.properties[0].address === STREET && noWrites(b) && await page.locator('#place-p1 [data-place-address]').innerText() === typedAt(), `the record's unit is not added to the address (${b.db.properties[0].address})`);
      const s = await store(page);
      check(s.about.scope === 'unit' && await same(page, { ...CONDO, scope: s.about.scope, homes: s.about.homes }, CONDO_IDEAS), `the marker alone is added (${JSON.stringify(s)})`);
      await context.close();
      // the same after a change of address, through the list; and each other way out of the check
      const far = await savedPlace({ ...CONDO, bedrooms: 5, lat: 34.176, lng: -118.562, addressChanged: true, was: { address: '400 N Example Ave, Los Angeles, CA 90097', about: { ...CONDO, scope: 'unit', homes: null } } }, PICKED);
      await again(far.page, '[data-ap=recheck-changes]'); await far.page.click('dialog[open] [data-ap=recheck-confirm]'); await toastText(far.page); await closed(far.page);
      check((await store(far.page)).about.bedrooms === 2 && far.b.db.properties[0].address === STREET && noWrites(far.b), 'another property confirmed from the list: the address text is untouched');
      await far.context.close();
    }
    for (const said of ['whole', 'unit']) {
      parcel = 'apartments'; const typed = `  8800  Fixture Way`; // the host's own spacing too
      const { context, page, b } = await savedPlace(LOT12, [], typed);
      await again(page, '[data-ap=part-ask]'); await page.click(`dialog[open] [data-ap=part-${said}]`);
      if (said === 'whole') {
        await listed(page, ['Kind of home: House, removed', YARD_ADDED, ...NEW_LINES], '"The whole lot" on a record with no kind of home', 'unmarked');
        check(await same(page, LOT12, []) && noWrites(b), 'nothing is saved before Confirm');
        await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
        check(await same(page, LOT12, []) && b.db.properties[0].address === typed && noWrites(b), 'Cancel: the saved place is unchanged');
        await again(page, '[data-ap=part-ask]'); await page.click('dialog[open] [data-ap=part-whole]');
      }
      await confirmList(page);
      check((await store(page)).about.scope === said && b.db.properties[0].address === typed && noWrites(b), `"${said}": the address is byte for byte the same`);
      await context.close();
    }
    {
      // a place that was never marked: an address edit touches nothing, as before the check existed
      parcel = 'house';
      const { context, page } = await savedPlace(HOUSE3, PICKED), shown = JSON.stringify(await subject(page));
      for (const to of ['8800 Fixture Wy', '8800 Fixture Way', '400 N Example Ave']) {
        await noToast(page); await page.click('#place-p1 [data-act=editplace]'); await page.fill('dialog[open] #place-address', to); await page.click('dialog[open] button[type=submit]'); await toastText(page); await closed(page);
        check(await same(page, HOUSE3, PICKED) && JSON.stringify(await subject(page)) === shown && await page.locator('[data-part-notice]').count() === 0, `never marked, address edited to ${to}: nothing is hidden, marked or said`);
      }
      await context.close();
    }
    {
      // never marked, the address edited to the neighbour's, whose record is 16.6 m from the saved position: the first address's values cannot be kept
      parcel = 'house';
      const first = { ...HOUSE3, lat: 34.06015, bedrooms: 4 };
      const { context, page, b } = await savedPlace(first, PICKED, '8798 Fixture Way');
      await page.click('#place-p1 [data-act=editplace]'); await page.fill('dialog[open] #place-address', STREET); await page.click('dialog[open] button[type=submit]'); await toastText(page); await closed(page); await noToast(page);
      const writes = b.log.filter((r) => r.method !== 'GET').length;
      await again(page, '[data-ap=recheck-changes]'); await answers(page, 'spot', 'the neighbour\u2019s address, never marked'); await shot(page, 'recheck-spot');
      await page.click('dialog[open] [data-ap=cancel]'); await closed(page);
      check(await same(page, first, PICKED) && b.log.filter((r) => r.method !== 'GET').length === writes, 'Cancel: untouched');
      await context.close();
    }
    for (const what of ['address', 'position']) {
      // changed in another tab while the lookup runs
      parcel = 'house';
      const { context, page, b } = await savedPlace(HOUSE3, HOUSE_IDEAS), moved = { ...HOUSE3, lat: 34.0601 };
      await page.evaluate(() => window.__scan.hold()); await again(page, '[data-ap=stages]');
      if (what === 'address') b.db.properties[0].address = '400 N Example Ave';
      else await page.evaluate((a) => localStorage.setItem('everyspace.about', JSON.stringify({ p1: a })), moved);
      await page.evaluate(() => window.__scan.release());
      if (what === 'position') { // the moved position differs from the record, so there is a list; Confirm is then refused
        await listed(page, ['Map position: 34.0601, -118.26, becomes 34.06, -118.26'], 'moved during the lookup', 'spot');
        check(await same(page, moved, HOUSE_IDEAS) && noWrites(b), 'nothing is saved before Confirm');
        await page.click('dialog[open] [data-ap=recheck-confirm]');
      }
      const said = await toastText(page); await closed(page);
      check(said === 'This place changed \u2014 check again' && await same(page, what === 'address' ? HOUSE3 : moved, HOUSE_IDEAS) && noWrites(b), `${what} changed since the tap: nothing is applied (${said})`);
      if (what === 'address') check(/^400 N Example Ave/.test(await page.locator('#place-p1 [data-place-address]').innerText()), 'and the page shows the place as it is now');
      await context.close();
    }
  }

  check(errors.length === 0, `zero console errors and unhandled rejections${errors.length ? ': ' + errors.join(' | ') : ''}`);
  const unmocked = [...seen.other, ...Backend.all.flatMap((x) => x.unmocked)];
  check(unmocked.length === 0, `zero unmocked requests${unmocked.length ? ': ' + [...new Set(unmocked)].join(' | ') : ''}`);
  check(seen.supabase > 0 && seen.county.length > 0, `backend and address requests were intercepted (${seen.supabase}, ${seen.county.length})`);
} catch (e) { check(false, 'test crashed: ' + e.stack); }
finally { await browser.close(); server.close(); }
if (failures.length) { console.error(`\n${failures.length} failure(s)`); process.exit(1); }
console.log('\nall host places e2e checks passed');
