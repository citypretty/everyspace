// "Continue with Google" on the Host Console sign-in screen, with a fully mocked backend: neither Google nor a real Supabase project is
// ever contacted. Run: node tests/signin-google.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';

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
      getSession: async () => ({ data: { session: read() } }),
      async signInWithPassword({ email, password }) { const { ok, j, status } = await post('/auth/v1/token?grant_type=password', { email, password }); if (!ok) return { data: { session: null, user: null }, error: authFail(j, status) };
        write(j); emit('SIGNED_IN', j); return { data: { session: j, user: j.user }, error: null }; },
      // like supabase-js 2.45.4: builds the authorize address and sends the browser there
      async signInWithOAuth({ provider, options }) { const u = url + '/auth/v1/authorize?provider=' + encodeURIComponent(provider) + '&redirect_to=' + encodeURIComponent(options?.redirectTo ?? ''); location.assign(u); return { data: { provider, url: u }, error: null }; },
      async signUp({ email, password, options }) { const { ok, j, status } = await post('/auth/v1/signup?redirect_to=' + encodeURIComponent(options?.emailRedirectTo ?? ''), { email, password, data: options?.data }); if (!ok) return { data: { session: null, user: null }, error: authFail(j, status) };
        if (j.access_token) { write(j); emit('SIGNED_IN', j); return { data: { session: j, user: j.user }, error: null }; } return { data: { session: null, user: j.user ?? j }, error: null }; },
      async resetPasswordForEmail(email, o) { const { ok, j, status } = await post('/auth/v1/recover?redirect_to=' + encodeURIComponent(o?.redirectTo ?? ''), { email }); return ok ? { data: {}, error: null } : { data: null, error: authFail(j, status) }; },
      async updateUser(attrs) { const { ok, j, status } = await post('/auth/v1/user', attrs, 'PUT'); if (!ok) return { data: { user: null }, error: authFail(j, status) }; emit('USER_UPDATED', read()); return { data: { user: j }, error: null }; },
      async setSession({ access_token, refresh_token }) { try { const r = await fetch(url + '/auth/v1/user', { headers: H({ authorization: 'Bearer ' + access_token }) }); const j = await r.json().catch(() => ({}));
          if (!r.ok) return { data: { session: null, user: null }, error: authFail(j, r.status) }; const s = { access_token, refresh_token, user: j }; write(s); emit('SIGNED_IN', s); return { data: { session: s, user: j }, error: null }; }
        catch { return { data: { session: null, user: null }, error: authFail({ message: 'Failed to fetch' }, 0) }; } },
      async verifyOtp(params) { const { ok, j, status } = await post('/auth/v1/verify', params); if (!ok) return { data: { session: null, user: null }, error: authFail(j, status) };
        write(j); emit('SIGNED_IN', j); return { data: { session: j, user: j.user }, error: null }; },
      async exchangeCodeForSession(code) { const [v, redirectType] = (localStorage.getItem(KEY + '-code-verifier') ?? '').split('/'); localStorage.removeItem(KEY + '-code-verifier');
        const { ok, j, status } = await post('/auth/v1/token?grant_type=pkce', { auth_code: code, code_verifier: v }); if (!ok) return { data: { session: null, user: null, redirectType: null }, error: authFail(j, status) };
        write(j); emit('SIGNED_IN', j); return { data: { session: j, user: j.user, redirectType: redirectType ?? null }, error: null }; },
      async signOut(o) { if (o?.scope !== 'local') { const r = await post('/auth/v1/logout', {}); if (r.status === 0) return { error: authFail(r.j, 0) }; } write(null); emit('SIGNED_OUT', null); return { error: null }; },
      onAuthStateChange(f) { listeners.push(f);
        const h = new URLSearchParams(location.hash.slice(1));
        if (h.get('access_token')) { const s = { access_token: h.get('access_token'), refresh_token: 'r', user: { id: '${U}', email: '${EMAIL}' } }; write(s); history.replaceState(null, '', location.pathname + location.search);
          Promise.resolve().then(() => f('INITIAL_SESSION', s)); setTimeout(() => f(h.get('type') === 'recovery' ? 'PASSWORD_RECOVERY' : 'SIGNED_IN', s), 0); }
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
    if (p === '/auth/v1/settings') return json(200, { external: { google: this.google !== false, email: true } });
    if (p === '/auth/v1/authorize') { // stands in for the sign-in service and Google together: straight back with this.googleBack
      return route.fulfill({ status: 200, contentType: 'text/html', body: `<title>google</title><script>location.replace(${JSON.stringify(u.searchParams.get('redirect_to') + this.googleBack)})</script>` }); }
    if (p.startsWith('/auth/v1/')) {
      const body = req.postDataJSON?.() ?? {};
      if (p === '/auth/v1/token' && u.searchParams.get('grant_type') === 'pkce') return body.code_verifier === 'good-verifier' ? json(200, this.session()) : json(400, { error_code: 'bad_code_verifier', msg: 'code challenge does not match previously saved code verifier' });
      if (p === '/auth/v1/token') {
        if (this.users[body.email] !== body.password) return json(400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        if (this.unconfirmed.has(body.email)) return json(400, { error_code: 'email_not_confirmed', msg: 'Email not confirmed' });
        return json(200, this.session(body.email));
      }
      if (p === '/auth/v1/signup') return json(200, { id: 'new-user', email: body.email }); // email confirmation is on: a user and no session; the same for an address that already exists
      if (p === '/auth/v1/recover') return json(200, {});
      if (p === '/auth/v1/user' && method === 'GET') { const tok = (req.headers().authorization ?? '').replace(/^Bearer /, ''); this.bearers = [...(this.bearers ?? []), tok];
        return ['rec-token', 'mock-token'].includes(tok) ? json(200, { id: U, email: EMAIL }) : json(403, { error_code: 'bad_jwt', msg: 'invalid JWT: unable to parse or verify signature, token has invalid claims: token is expired' }); }
      if (p === '/auth/v1/verify') return body.token_hash === 'good-hash' ? json(200, this.session()) : json(403, { error_code: 'otp_expired', msg: 'Email link is invalid or has expired' });
      if (p === '/auth/v1/user' && method === 'PUT' && body.password === 'password1234') return json(422, { error_code: 'weak_password', msg: 'Password is known to be weak and easy to guess, please choose a different one.', weak_password: { reasons: ['pwned'] } });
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
      if (method === 'PATCH') { const hit = rows.filter(match); hit.forEach((r) => Object.assign(r, req.postDataJSON())); return json(200, hit); }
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
      res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/plain' }); res.end(fs.readFileSync(f)); // scripts get a script type: the page loads its helper modules after sign-in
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

const iso = (ms) => new Date(ms).toISOString();
const baseData = () => ({
  profiles: [{ id: U, full_name: 'Test Host' }], properties: [], spaces: [], channel_listings: [], calendar_imports: [], calendar_feeds: [],
  reservations: [], booking_holds: [], booking_alerts: [], conflicts: [], earnings_ledger: [],
});

const { server, base } = await startServer();
const PAGE = `${base}/everyspace/host/`; // served under a sub-path like GitHub Pages
const errors = []; const seen = { supabase: 0, other: [], blockCdn: false };
const browser = await launchBrowser();
async function fresh(backend, { viewport = { width: 1280, height: 900 } } = {}) {
  const context = await browser.newContext({ viewport }); await wire(context, backend, seen);
  const page = await context.newPage(); watch(page, errors); return { context, page };
}
const text = (page, sel) => page.locator(sel).innerText();
const signedOut = async (page) => (await page.locator('#authForm, #resetForm, #newPwForm').count()) === 1 && (await page.locator('.tabs').count()) === 0;
const dashboard = async (page) => { await page.waitForSelector('.tabs', { timeout: 5000 }); return page.locator('h1', { hasText: 'Hi Test' }).count(); };
// Console messages caused by a failure the test injects on purpose are removed here, so the final "zero errors" check stays strict.
const expected = (re) => { for (let i = errors.length - 1; i >= 0; i--) if (re.test(errors[i])) errors.splice(i, 1); };


const BACK_OK = '#access_token=mock-token&refresh_token=r&expires_in=3600&token_type=bearer&provider_token=pt';
const DENIED = '?error=access_denied&error_description=The+user+denied+access#error=access_denied&error_description=The+user+denied+access';
const on = (context) => context.addInitScript(() => { window.EVERYSPACE_FLAGS = { googleSignin: true }; });
const GB = 'button[data-act=google]';
const authText = async (page, re) => { await page.waitForFunction((s) => new RegExp(s, 'i').test(document.querySelector('#authMsg')?.textContent ?? ''), re.source, { timeout: 5000 }).catch(() => {}); return text(page, '#authMsg'); };

try {
  // ---------------------------------------------------------------- 1. the switch is off by default: nothing changes
  {
    const b = new Backend(baseData()); const { context, page } = await fresh(b);
    await page.goto(PAGE); await page.waitForSelector('#authForm');
    check(await page.locator(GB).count() === 0 && !/google/i.test(await text(page, '#app')), 'switch off: no Google button or wording on Sign in');
    await page.click('a[data-act=authmode]:not([data-mode])');
    check(await page.locator(GB).count() === 0, 'switch off: no Google button on Create account');
    // an account made by email gives no access until the link in the email is opened
    await page.fill('#authForm input[name=name]', 'New Host'); await page.fill('#authForm input[name=email]', 'new@example.test'); await page.fill('#authForm input[name=password]', 'longenough1');
    await page.click('#authForm button[type=submit]');
    check(/check your email/i.test(await authText(page, /check your email/)) && !/google/i.test(await text(page, '#authMsg')), 'email sign-up says to check email');
    b.users['new@example.test'] = 'longenough1'; b.unconfirmed.add('new@example.test');
    await page.fill('#authForm input[name=email]', 'new@example.test'); await page.fill('#authForm input[name=password]', 'longenough1'); await page.click('#authForm button[type=submit]');
    check(/confirm your email/i.test(await authText(page, /confirm your email/)), 'an unconfirmed email account cannot sign in');
    check(await signedOut(page) && b.log.every((l) => !l.path.startsWith('/rest/')), 'an unconfirmed email account sees no console and no data is requested');
    check(b.count('GET', '/auth/v1/settings') + b.count('GET', '/auth/v1/authorize') === 0, 'switch off: no Google request is made');
    expected(/status of 400/);
    await context.close();
    const one = await fresh(new Backend(baseData())); await one.context.addInitScript(() => localStorage.setItem('everyspace.google', 'on'));
    await one.page.goto(PAGE); await one.page.waitForSelector('#authForm');
    check(await one.page.locator(GB).count() === 1, 'one browser can try it with localStorage everyspace.google = on');
    await one.context.close();
  }

  // ---------------------------------------------------------------- 2. switch on: the button, the trip and the return
  for (const [where, at] of [['sub-path like GitHub Pages', PAGE], ['root like Vercel', `${base}/host/`]]) {
    const b = new Backend(baseData()); b.googleBack = BACK_OK; const { context, page } = await fresh(b); await on(context);
    await page.goto(at); await page.waitForSelector('#authForm');
    if (at === PAGE) {
      check(await page.evaluate((s) => Boolean(document.querySelector(s).compareDocumentPosition(document.querySelector('#authForm')) & Node.DOCUMENT_POSITION_FOLLOWING), GB), 'the Google button comes before the email form');
      check(await page.getByRole('button', { name: 'Continue with Google', exact: true }).count() === 1, 'a screen reader hears exactly "Continue with Google"');
      check(await page.locator('#authForm input[name=password]').count() === 1, 'the email form is still there');
      for (const [tag, vp] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 360, height: 740 }]]) {
        await page.setViewportSize(vp); const box = await page.locator(GB).boundingBox();
        check(box.height >= 44 && await hscroll(page) <= 0, `${tag}: button is ${box.height}px tall, no horizontal scroll`);
        if (process.env.ES_AUTH_SHOTS) { fs.mkdirSync(process.env.ES_AUTH_SHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.ES_AUTH_SHOTS, `google-${tag}.png`) }); }
      }
      await page.click('a[data-act=authmode]:not([data-mode])'); check(await page.locator(GB).count() === 1, 'the button is on Create account too');
      await page.click('a[data-act=authmode]:not([data-mode])'); await page.click('a[data-mode=reset]'); check(await page.locator(GB).count() === 0, 'the button is not on the reset form');
      await page.click('a[data-mode=signin]');
    }
    await page.locator(GB).focus(); await page.keyboard.press('Enter');
    check(await dashboard(page) === 1, `${where}: coming back from Google with a session opens the dashboard`);
    const q = new URLSearchParams(b.log.find((l) => l.path === '/auth/v1/authorize')?.query);
    check(q.get('provider') === 'google' && q.get('redirect_to') === at, `${where}: asks for provider=google and returns to ${q.get('redirect_to')}`);
    check(page.url().replace(/#$/, '') === at, `${where}: the session codes are gone from the address (${page.url()})`); // the real library leaves a bare #
    await page.reload(); check(await dashboard(page) === 1, `${where}: a reload stays signed in`);
    await page.click('[data-act=signout]'); await page.waitForSelector('#authForm'); check(await signedOut(page), `${where}: sign out works`);
    await context.close();
  }

  // ---------------------------------------------------------------- 3. things that go wrong, in plain words
  {
    const b = new Backend(baseData()); const { context, page } = await fresh(b); await on(context);
    await page.goto(PAGE); await page.waitForSelector('#authForm');
    for (const [back, re, what] of [
      [DENIED, /was cancelled/, 'cancelling at Google'],
      ['?error=server_error&error_code=unexpected_failure#error=server_error&error_code=unexpected_failure&error_description=Unable+to+exchange+external+code', /didn.t work/, 'a Google setup fault'],
      ['#error=access_denied&error_code=signup_disabled&error_description=Signups+not+allowed', /new accounts are closed/, 'sign-ups closed'],
      ['#error=access_denied&error_code=provider_email_needs_verification&error_description=Unverified+email', /check your email to confirm/, 'an unverified Google email'],
    ]) {
      b.googleBack = back; await page.click(GB); const m = await authText(page, re);
      check(re.test(m.toLowerCase()) && await signedOut(page), `${what}: "${m}"`);
      check(page.url() === PAGE, `${what}: the error is gone from the address`);
    }
    await page.goto(PAGE + '?x=1' + '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'); await page.reload(); await page.waitForSelector('#resetForm');
    check(/email link has expired/i.test(await text(page, '#authMsg')), 'an expired email link still gets its own words');
    await page.goto(PAGE); await page.waitForSelector('#authForm');
    b.google = false; const n = b.count('GET', '/auth/v1/authorize'); await page.click(GB);
    check(/isn.t ready yet/i.test(await authText(page, /ready yet/)) && b.count('GET', '/auth/v1/authorize') === n, 'Google not set up in Supabase: says so and stays on the page');
    check(await page.locator(GB).isEnabled(), 'the button can be pressed again after a problem');
    await page.route('**/auth/v1/settings', (r) => r.abort()); await page.click(GB);
    check(/couldn.t reach everyspace/i.test(await authText(page, /reach everyspace/)), 'offline: says the connection failed'); expected(/Failed to load resource|ERR_FAILED|auth\/v1\/settings/);
    // someone who joined with Google and types a password is pointed to the button; the email way still works
    await page.fill('#authForm input[name=email]', EMAIL); await page.fill('#authForm input[name=password]', 'not-the-one'); await page.click('#authForm button[type=submit]');
    check(/continue with google/i.test(await authText(page, /don.t match/)), 'a wrong password mentions Google as well'); expected(/status of 400/);
    await page.fill('#authForm input[name=password]', PASSWORD); await page.click('#authForm button[type=submit]');
    check(await dashboard(page) === 1, 'email and password still sign in with the switch on');
    await context.close();
  }

  // ---------------------------------------------------------------- 4. the return address on each production host
  {
    const ctx = {}; vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'host/auth-urls.js'), 'utf8'), { globalThis: ctx, window: ctx });
    for (const a of ['https://citypretty.github.io/everyspace/host/', 'https://everyspace-theta.vercel.app/host/', 'https://www.milessilverman.com/everyspace/host/']) {
      const got = ctx.EverySpaceAuthUrls.oauthReturn(new URL(a + '?x=1#y')); check(got === a, `return address on ${new URL(a).hostname}: ${got}`);
    }
  }
} catch (e) { failures.push(String(e)); console.error(e); }
finally { await browser.close(); server.close(); }

check(Backend.all.every((b) => !b.unmocked.length), 'every backend request was mocked');
check(!seen.other.length, `no request left for another site ${seen.other.join(', ')}`);
check(!errors.length, `no page errors ${errors.join(' | ')}`);
if (failures.length) { console.error(`\n${failures.length} failed`); process.exit(1); }
console.log('\nall passed');
