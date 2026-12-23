// Three bugs found by the stranger test: ST-01 (early press put the address in the URL), ST-02 (Back showed sign-in tokens again),
// ST-04 (Back and reload inside the Host Console). The backend is mocked; nothing here reaches the internet.
// Run: node tests/st-fixes.e2e.mjs
// ES_ROOT=<folder> tests another copy of the site.
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';

const ROOT = path.resolve(process.env.ES_ROOT ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const USER = { id: 'u-1', aud: 'authenticated', email: 'host@example.test' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const EXP = Math.floor(Date.now() / 1000) + 3600;
const TOKEN = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER.id, exp: EXP })}.c2ln`; // made up; only its shape matters
const REFRESH = 'made-up-refresh';
const hashFor = (type, token = TOKEN) => `#access_token=${token}&expires_at=${EXP}&expires_in=3600&refresh_token=${REFRESH}&token_type=bearer&type=${type}`;
const leaks = (s) => /access_token|refresh_token/.test(s) || s.includes(TOKEN) || s.includes(REFRESH);

// Stand-in for supabase-js. Like the real one, unless told detectSessionInUrl:false it reads the address itself and then sets
// location.hash = '', which leaves the token address behind as a history entry.
const STUB = `window.supabase = { createClient(url, key, o) {
  const KEY = 'mock-session', on = []; const read = () => JSON.parse(localStorage.getItem(KEY)); const emit = (e, s) => on.forEach((f) => f(e, s));
  const save = (s) => { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); };
  const who = async (t) => { const r = await fetch(url + '/auth/v1/user', { headers: { authorization: 'Bearer ' + t } }); return r.ok ? r.json() : null; };
  const setSession = async ({ access_token, refresh_token }) => { const user = await who(access_token); if (!user) return { data: { session: null }, error: { name: 'AuthApiError', message: 'invalid JWT' } };
    const s = { access_token, refresh_token, user }; save(s); emit('SIGNED_IN', s); return { data: { session: s }, error: null }; };
  let first = Promise.resolve(); const h = new URLSearchParams(location.hash.slice(1));
  if (o?.auth?.detectSessionInUrl !== false && h.get('access_token')) first = setSession({ access_token: h.get('access_token'), refresh_token: h.get('refresh_token') }).then(() => { location.hash = ''; if (h.get('type') === 'recovery') setTimeout(() => emit('PASSWORD_RECOVERY', read()), 0); });
  const query = (table) => { let one = false; const q = new Proxy({}, { get: (_, k) => k === 'then'
    ? (res, rej) => Promise.resolve({ data: one ? (table === 'profiles' ? { id: 'u-1', full_name: 'Test Host' } : null) : [], error: null }).then(res, rej)
    : () => { if (/single/i.test(k)) one = true; return q; } }); return q; };
  return { from: query, rpc: async () => ({ data: null, error: null }), auth: { setSession,
    getSession: async () => ({ data: { session: read() } }),
    signOut: async () => { save(null); emit('SIGNED_OUT', null); return { error: null }; },
    onAuthStateChange(f) { on.push(f); first.then(() => f('INITIAL_SESSION', read())); return { data: { subscription: { unsubscribe() {} } } }; } } };
} };`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
let holdPage = null; const hits = []; // holdPage: the page whose connection stops right after its address form
const server = http.createServer((req, res) => {
  hits.push(req.url);
  let f = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/everyspace(?=\/)/, '')); // at the root, and under /everyspace/ like GitHub Pages
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'text/plain' });
  const body = fs.readFileSync(f);
  if (holdPage && f === path.join(ROOT, holdPage)) { const s = body.toString(); res.write(s.slice(0, s.indexOf('</form>') + 7)); return; } // a slow connection: the rest never arrives
  res.end(body);
});
await new Promise((r) => server.listen(Number(process.env.ES_PORT ?? 0), '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`; const HOST = `${base}/host/`;

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const browser = await launchBrowser();
const failures = []; const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures.push(msg); };
async function open(opts = {}) { // { realSignIn: true }: the vendored library itself, not the stand-in
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts }); const seen = { logs: [], requests: [], errors: [] };
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => {
    const req = route.request(); const u = new URL(req.url());
    const json = (status, body) => route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (u.pathname.includes('@supabase/supabase-js')) return route.fulfill({ contentType: 'text/javascript', body: STUB });
    if (!u.hostname.endsWith('.supabase.co')) return route.abort();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (u.pathname === '/auth/v1/user') return req.headers().authorization === `Bearer ${TOKEN}` ? json(200, USER) : json(403, { error_code: 'bad_jwt', msg: 'invalid JWT' });
    if (u.pathname === '/auth/v1/token') return json(200, { access_token: TOKEN, refresh_token: REFRESH, token_type: 'bearer', expires_in: 3600, expires_at: EXP, user: USER });
    if (u.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: CORS });
    if (/vnd\.pgrst\.object/.test(req.headers().accept ?? '')) return json(200, { id: USER.id, full_name: 'Test Host' });
    return json(200, u.pathname.endsWith('/profiles') ? [{ id: USER.id, full_name: 'Test Host' }] : []);
  });
  const page = await context.newPage();
  page.on('console', (m) => seen.logs.push(m.text())); page.on('pageerror', (e) => seen.errors.push(String(e)));
  page.on('request', (r) => seen.requests.push(`${r.url()} referer=${r.headers().referer ?? ''}`));
  return { context, page, seen };
}
const current = (page) => page.locator('.tabs [aria-current=page]').getAttribute('data-tab', { timeout: 3000 }).catch(() => null);
const goTab = async (page, k) => { await page.click(`.tabs [data-tab=${k}]`); await page.waitForSelector(`.tabs [data-tab=${k}][aria-current=page]`); };
const back = async (page) => { await page.evaluate(() => history.back()); await page.waitForTimeout(500); };
const forward = async (page) => { await page.evaluate(() => history.forward()); await page.waitForTimeout(500); };
const step = async (name, fn) => { try { await fn(); } catch (e) { check(false, `${name}: ${String(e).split('\n')[0]}`); } };
const signedIn = async () => { const o = await open(); await o.page.goto(`${base}/404.html`); await o.page.goto(HOST + hashFor('signup')); await o.page.waitForSelector('.tabs'); return o; };

try {
  await step('ST-01', async () => {
    const { context, page } = await open(); holdPage = 'index.html'; hits.length = 0;
    await page.goto(`${base}/`, { waitUntil: 'commit' }); await page.waitForSelector('#home-form button');
    await page.fill('#address', '1 Example Way'); await page.click('#home-form button', { noWaitAfter: true });
    await page.waitForURL(/\/estimate\//, { waitUntil: 'commit', timeout: 5000 });
    check(!hits.some((u) => /address=|Example/i.test(u)), `ST-01: pressing the button before the page has finished loading sends no address to the server (${hits.filter((u) => u.startsWith('/estimate/?')).join(' ') || 'none'})`);
    check(!/[?&]address=/.test(page.url().split('#')[0]), 'ST-01: the address is not in the query');
    holdPage = null; await context.close();
  });
  holdPage = null;
  await step('ST-01 estimate, page cut short', async () => {
    const { context, page } = await open(); holdPage = 'estimate/index.html'; hits.length = 0;
    await page.goto(`${base}/estimate/`, { waitUntil: 'commit' }); await page.waitForSelector('#address-submit');
    await page.fill('#address', '1 Example Way'); await page.click('#address-submit', { noWaitAfter: true }); await page.waitForTimeout(700);
    check(!hits.some((u) => /address=|Example/i.test(u)), `ST-01 estimate: pressing before the page has finished loading sends no address to the server (${hits.filter((u) => u.startsWith('/estimate/?')).join(' ') || 'none'})`);
    check(!/address=/.test(new URL(page.url()).search), 'ST-01 estimate: the address is not in the query');
    holdPage = null; await context.close();
  });
  holdPage = null;
  await step('ST-01 estimate, slow script', async () => {
    const early = async (after) => {
      const { context, page, seen } = await open(); let release; const gate = new Promise((r) => { release = r; }); hits.length = 0;
      await page.route('**/estimate/app.js', async (r) => { await gate; await r.continue(); });
      await page.goto(`${base}/estimate/`, { waitUntil: 'commit' }); await page.waitForSelector('footer', { state: 'attached' });
      await page.fill('#address', '1 Example Way'); await page.fill('#listing-link', 'https://www.airbnb.com/rooms/1'); await page.click('#address-submit', { noWaitAfter: true });
      await after?.(page); await page.waitForTimeout(300); release();
      await page.waitForFunction(() => document.readyState === 'complete'); await page.waitForTimeout(1000);
      const asked = seen.requests.filter((r) => !r.startsWith(base) && /Example/i.test(r)).length;
      return { context, page, asked };
    };
    const a = await early();
    check(!hits.some((u) => /Example/i.test(u)) && !/Example/i.test(a.page.url()), 'ST-01 estimate: with a slow script the address reaches neither our server nor the address bar');
    check(a.asked > 0, `ST-01 estimate: the early press is not lost: the lookup starts by itself (${a.asked} requests)`);
    check(await a.page.inputValue('#listing-link') === 'https://www.airbnb.com/rooms/1', 'ST-01 estimate: the listing link typed early is kept');
    await a.context.close();
    const b = await early((page) => page.fill('#address', '2 Sample Road'));
    check(b.asked === 0 && await b.page.inputValue('#address') === '2 Sample Road', 'ST-01 estimate: an address changed after the early press is kept, and the old one is not looked up');
    await b.context.close();
  });
  await step('ST-01 loaded', async () => {
    const { context, page } = await open(); hits.length = 0; await page.goto(`${base}/`);
    await page.click('#home-form button'); check(page.url() === `${base}/`, 'ST-01: an empty box still stays on the page');
    await page.fill('#address', '1 Example Way'); await page.keyboard.press('Enter'); await page.waitForURL(/\/estimate\//);
    check(!hits.some((u) => /Example/i.test(u)), 'ST-01: once loaded, Enter still opens the estimate with no address sent');
    await context.close();
  });

  await step('ST-02', async () => {
    const { context, page, seen } = await signedIn();
    check(!leaks(page.url()), 'ST-02: the address is clean once signed in');
    await goTab(page, 'earnings');
    const entries = await page.evaluate(() => window.navigation?.entries?.().map((e) => e.url) ?? []);
    check(!entries.some(leaks), `ST-02: no history entry holds a token (${entries.length} entries)`);
    await back(page); check(!leaks(page.url()), 'ST-02: Back does not show the tokens again');
    await back(page); check(!leaks(page.url()), 'ST-02: Back twice does not either');
    check(!seen.logs.some(leaks), 'ST-02: no token in the console'); check(!seen.requests.some(leaks), 'ST-02: no token in a requested address or a referrer');
    check(!seen.errors.length, `ST-02: no page errors ${seen.errors.join(' | ')}`);
    await context.close();
  });
  await step('ST-02 recovery', async () => {
    const { context, page } = await open(); await page.goto(HOST + hashFor('recovery')); await page.waitForSelector('#newPwForm');
    check(!leaks(page.url()) && await page.locator('.tabs').count() === 0, 'ST-02: a password link still opens the new password form'); await context.close();
  });
  await step('ST-02 bad link', async () => {
    const { context, page } = await open(); await page.goto(HOST + hashFor('signup', TOKEN.replace('c2ln', 'YmFk'))); await page.waitForSelector('#authForm');
    check(!leaks(page.url()) && /link couldn.t be used/i.test(await page.locator('#authMsg').innerText()), 'ST-02: a link that is refused says so on the sign-in screen'); await context.close();
  });

  await step('ST-04 tabs', async () => {
    const { context, page } = await signedIn();
    await goTab(page, 'earnings'); await goTab(page, 'calendar'); await goTab(page, 'calendar');
    await back(page); check(await current(page) === 'earnings', 'ST-04: Back returns to the previous tab');
    await back(page); check(await current(page) === 'today', 'ST-04: Back again returns to the first tab');
    await forward(page); check(await current(page) === 'earnings', 'ST-04: Forward goes on again');
    await goTab(page, 'calendar'); await page.reload(); await page.waitForSelector('.tabs'); check(await current(page) === 'calendar', 'ST-04: a reload stays on the same tab');
    await back(page); check(await current(page) === 'earnings', 'ST-04: Back still works after a reload');
    await back(page); await back(page); check(page.url() === `${base}/404.html`, 'ST-04: Back from the first tab leaves the console: nobody is trapped');
    await context.close();
  });
  await step('ST-04 sign-in screens', async () => {
    const { context, page } = await open(); await page.goto(`${base}/404.html`); await page.goto(HOST); await page.waitForSelector('#authForm');
    await page.click('a[data-act=authmode]:not([data-mode])'); await page.waitForSelector('#authForm input[name=name]');
    await back(page); check(page.url() === HOST && await page.locator('#authForm').count() === 1 && await page.locator('#authForm input[name=name]').count() === 0, 'ST-04: Back on Create account returns to Sign in');
    await context.close();
  });
  await step('ST-04 sign out', async () => {
    const { context, page } = await signedIn(); await goTab(page, 'earnings'); await page.click('[data-act=signout]'); await page.waitForSelector('#authForm');
    await back(page); check(await page.locator('.tabs').count() === 0 && await page.locator('#authForm').count() === 1, 'ST-04: after signing out, Back shows no console');
    await context.close();
  });

  // SEC-4: the sign-in library comes from our own site, with an integrity hash.
  await step('SEC-4 files', async () => {
    const pages = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('.') || e.name === 'node_modules') continue; const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (f.endsWith('.html')) pages.push(f); } };
    walk(ROOT); const doc = fs.readFileSync(path.join(ROOT, 'docs/vendor.md'), 'utf8'); let used = 0;
    for (const f of pages) for (const [tag, src] of fs.readFileSync(f, 'utf8').matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)) {
      const name = path.relative(ROOT, f); if (/^(https?:)?\/\//.test(src)) { check(false, `SEC-4: ${name} loads a script from another site: ${src}`); continue; }
      if (!src.includes('vendor/')) continue; used++;
      const sri = 'sha384-' + crypto.createHash('sha384').update(fs.readFileSync(path.join(path.dirname(f), src))).digest('base64');
      check(tag.includes(`integrity="${sri}"`) && doc.includes(sri), `SEC-4: ${name}: integrity matches the vendored file and docs/vendor.md`);
    }
    check(used === 2, `SEC-4: both sign-in pages use the vendored library (${used})`);
  });
  for (const at of ['', '/everyspace']) await step(`SEC-4 real library at ${at || '/'}`, async () => {
    const { context, page, seen } = await open({ realSignIn: true }); let cdn = 0;
    await page.route('**://cdn.jsdelivr.net/**', (r) => { cdn++; return r.abort(); });
    await page.goto(`${base}${at}/host/`); await page.fill('#authForm input[name=email]', USER.email); await page.fill('#authForm input[name=password]', 'made-up-pass-1'); await page.click('#authForm button[type=submit]');
    await page.waitForSelector('.tabs'); check(true, `SEC-4: ${at || ''}/host/ signs in with the real library while cdn.jsdelivr.net is blocked`);
    await goTab(page, 'earnings'); await page.reload(); await page.waitForSelector('.tabs'); check(await current(page) === 'earnings', 'SEC-4: the session survives a reload with the real library');
    await page.click('[data-act=signout]'); await page.waitForSelector('#authForm'); check(true, 'SEC-4: signing out works with the real library');
    await page.goto(`${base}/404.html`); await page.goto(`${base}${at}/host/${hashFor('signup')}`); await page.waitForSelector('.tabs'); check(!leaks(page.url()), 'SEC-4: an email link signs in with the real library and leaves a clean address');
    await page.goto(`${base}/404.html`); await page.goto(`${base}${at}/host/reset/${hashFor('recovery')}`); await page.waitForSelector('#newPwForm'); check(true, `SEC-4: ${at || ''}/host/reset/ opens the new password form with the real library`);
    check(cdn === 0 && !seen.errors.length, `SEC-4: nothing asked the CDN, no page errors ${seen.errors.join(' | ')}`);
    await context.close();
  });

  // Speed fixes 1 and 2 of docs/speed.md.
  await step('speed, home preloads', async () => {
    const STATIC = /^\s*(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|^\s*import\s*['"](\.[^'"]+)['"]/gm; const home = path.join(ROOT, 'index.html'); const graph = new Set();
    const walk = (f) => { if (graph.has(f)) return; graph.add(f); for (const m of fs.readFileSync(f, 'utf8').matchAll(STATIC)) walk(path.join(path.dirname(f), m[1] ?? m[2])); };
    walk(home); graph.delete(home);
    const listed = [...fs.readFileSync(home, 'utf8').matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => path.join(ROOT, m[1]));
    const names = (a) => a.map((f) => path.relative(ROOT, f)).sort().join(' ');
    check(graph.size > 0 && names(listed) === names([...graph]), `speed: the home page preloads exactly the ${graph.size} modules behind the address box`);
  });
  await step('speed, console paints first', async () => {
    const { context, page } = await open(); let release; const gate = new Promise((r) => { release = r; });
    await page.route(/supabase\.min\.js$/, async (r) => { await gate; await r.fallback(); });
    await page.goto(HOST, { waitUntil: 'commit' });
    const painted = await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0, null, { timeout: 5000 }).then(() => true, () => false);
    check(painted && await page.locator('.auth-status').count() === 1, 'speed: the console paints its loading screen while the sign-in library is still on its way');
    release(); await page.waitForSelector('#authForm'); check(true, 'speed: the sign-in form appears once the library has arrived');
    await context.close();
  });
} finally { await browser.close(); server.closeAllConnections(); server.close(); }
if (failures.length) { console.error(`\n${failures.length} failed`); process.exit(1); }
console.log('\nall passed');
