// Leaving an account in the Host Console reloads the page, so nothing started for one account can be shown to the next.
// The real page script runs against an in-page stand-in for the sign-in library whose answers can be held or released; the signed-in
// account is kept in localStorage, as the real library does, so it survives the reload. Nothing leaves this computer.
// Run: node tests/host-account-reload.e2e.mjs      (HOST_ROOT=<another checkout> serves that tree's page instead)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';

const ROOT = path.resolve(process.env.HOST_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));

// Runs in the page. Each account has its own rows; a request is answered with the rows as they were when it was made.
function standIn() {
  const LOGIN = 'standin-login';
  const account = (k, name) => ({
    user: { id: `u-${k}`, email: `${k}@example.test` },
    rows: {
      profiles: [{ id: `u-${k}`, full_name: name }],
      properties: [{ id: `p-${k}`, title: `${name} house`, address: `1 ${name} Street`, city: 'LA', timezone: 'America/Los_Angeles' }],
      spaces: [{ id: `s-${k}`, property_id: `p-${k}`, parent_space_id: null, category: 'private_room', title: `${name} room`, quantity: 1 }],
    },
  });
  const db = { a: account('a', 'Alice'), b: account('b', 'Bruno') };
  const saved = (k) => JSON.stringify({ user: { id: `u-${k}` } }), savedAs = (t) => { const v = JSON.parse(t ?? 'null'); return v && !v.offline ? v.user.id.slice(2) : null; };
  const holds = [], fails = new Set(); let current = db[savedAs(localStorage.getItem(LOGIN))] ?? null, listener = null, made = 0;
  const session = () => (current ? { user: current.user, access_token: 't' } : null);
  const emit = (event, k) => { current = k ? db[k] : null; if (k) localStorage.setItem(LOGIN, saved(k)); else localStorage.removeItem(LOGIN); listener(event, session()); };
  window.__t = {
    db, fails, emit, signOut: 'ok', staleSignOut: () => listener('SIGNED_OUT', null),
    hold: (what) => { let go; const gate = new Promise((r) => { go = r; }); holds.push({ what, gate, go, hit: false }); return holds.length - 1; },
    hit: (i) => holds[i].hit, release: (i) => holds[i]?.go(), // after a reload the old request no longer exists
  };
  async function answer(what, value) {
    const h = holds.find((x) => !x.hit && x.what === what);
    if (h) { h.hit = true; await h.gate; }
    return value();
  }
  const query = (table) => {
    let op = 'select', row = null, one = false; const eq = [];
    const run = () => {
      const me = current, what = `${me?.user.id.slice(2)}:${table}:${op}`;
      const rows = (me?.rows[table] ?? []).filter((r) => eq.every(([c, v]) => !(c in r) || r[c] === v));
      let data;
      if (op === 'insert') { const added = [row].flat().map((r) => ({ id: `new-${++made}`, ...r })); if (me) (me.rows[table] ??= []).push(...added); data = one ? added[0] : added; }
      else if (op === 'select') data = structuredClone(one ? rows[0] ?? null : rows);
      else data = null;
      return answer(what, () => (fails.has(`${table}:${op}`) ? { data: null, error: { message: 'stand-in failure' } } : { data, error: null }));
    };
    const b = {
      select: () => b, order: () => b, limit: () => b, range: () => b, gte: () => b, is: () => b,
      eq: (c, v) => { eq.push([c, v]); return b; },
      insert: (r) => { op = 'insert'; row = r; return b; }, upsert: (r) => { op = 'insert'; row = r; return b; }, update: () => { op = 'update'; return b; }, delete: () => { op = 'delete'; return b; },
      single: () => { one = true; return b; }, maybeSingle: () => { one = true; return b; },
      then: (res, rej) => run().then(res, rej),
    };
    return b;
  };
  window.supabase = { createClient: (url, key, options) => ({
    from: query, rpc: async () => ({ data: null, error: null }),
    auth: {
      storageKey: LOGIN,
      getSession: async () => ({ data: { session: session() } }),
      onAuthStateChange(f) { listener = f; setTimeout(() => f('INITIAL_SESSION', session()), 0); return { data: { subscription: { unsubscribe() {} } } }; },
      async signUp({ email }) { emit('SIGNED_IN', email[0]); return { data: { session: session() }, error: null }; },
      async signInWithPassword({ email }) { emit('SIGNED_IN', email[0]); return { error: null }; },
      async signOut() {
        // the real library removes whatever login is saved by the time its turn comes, without looking whose it is
        if (window.__t.signOut === 'late') { await new Promise((r) => { window.addEventListener('storage', (e) => { if (e.key === 'test-go-late') r(); }); }); (options?.auth?.storage ?? localStorage).removeItem(LOGIN); return { error: null }; }
        if (window.__t.signOut === 'hang') return new Promise(() => {});
        if (window.__t.signOut === 'reject') throw new Error('sign-out rejected');
        if (window.__t.signOut === 'error') return { error: { message: 'sign-out failed' } };
        emit('SIGNED_OUT', null); return { error: null };
      },
    },
  }) };
}

const server = http.createServer((req, res) => {
  const f = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : /\.m?js$/.test(f) ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/plain', 'cache-control': 'no-store' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${server.address().port}/host/index.html`;
const browser = await launchBrowser();
let passed = 0; const failures = [];

const ACCOUNT_STORE = { 'everyspace.ideas': '{"p-a":[]}', 'everyspace.about': '{"p-a":{}}', 'everyspace.phototags': '{"h":{"caption":"Alice sofa"}}', 'everyspace.listing.s-a': '{"headline":"Alice draft"}' };

async function scenario(name, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  const pageErrors = []; const held = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await ctx.addInitScript(() => { localStorage.setItem('everyspace.assistant', 'on'); });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === 'cdn.jsdelivr.net') return route.fulfill({ contentType: 'application/javascript', body: `(${standIn})();` });
    if (u.hostname.endsWith('.supabase.co') && u.pathname.startsWith('/functions/')) { held.push(route); return; } // waits until the scenario answers it
    return route.fulfill({ status: 200, body: '' });
  });
  const h = {
    page,
    open: async (hash = '') => { await page.goto(URL_ + hash); await page.waitForSelector('#authForm'); },
    // signs in and marks this document; the mark is gone once the page has reloaded
    signIn: async (k, who) => {
      await page.fill('#authForm input[name=email]', `${k}@example.test`); await page.fill('#authForm input[name=password]', 'stand-in-only');
      await page.click('#authForm button[type=submit]'); await h.loaded(who);
      await page.evaluate(() => { window.__sameDocument = true; });
    },
    // presses Sign out, and says yes when asked about unsaved work
    signOut: async () => { await h.page.click('[data-act=signout]'); const yes = h.page.locator('dialog[open] [data-act=signoutnow]'); if (await yes.count()) await yes.click(); await h.page.waitForSelector('#authForm'); },
    // the account ends (or another one's login takes its place, as an email link does) while no page is open
    whileClosed: async (login) => { await page.goto(`${URL_.replace('host/index.html', 'package.json')}`); await page.evaluate((k) => { if (k) localStorage.setItem('standin-login', k.startsWith('{') ? k : JSON.stringify({ user: { id: `u-${k}` } })); else localStorage.removeItem('standin-login'); }, login); await page.goto(URL_); },
    text: () => page.evaluate(() => document.body.innerText),
    loaded: (who) => page.waitForFunction((w) => typeof S !== 'undefined' && S.ready && S.profile?.full_name === w, who),
    hold: (what) => page.evaluate((w) => __t.hold(w), what),
    hit: (i) => page.waitForFunction((n) => __t.hit(n), i),
    // the account changes and the old answer arrives at once, before a reload could have finished; then again afterwards
    switchTo: async (k, i = -1) => { await page.evaluate(([to, n]) => { __t.emit('SIGNED_IN', to); __t.release(n); }, [k, i]); await h.loaded('Bruno'); await h.release(i); },
    release: async (i) => { await page.evaluate((n) => __t.release(n), i); await page.waitForTimeout(200); },
    fn: async (body, status = 200) => { for (let i = 0; i < 60 && !held.length; i++) await page.waitForTimeout(50); const r = held.shift(); assert.ok(r, 'a server function was asked'); return () => r.fulfill({ status, json: body, headers: { 'access-control-allow-origin': '*' } }).catch(() => {}); }, // the asking page may be gone
    keep: () => page.evaluate((all) => { for (const [k, v] of Object.entries(all)) localStorage.setItem(k, v); }, ACCOUNT_STORE),
    stored: () => page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((k) => /^everyspace\.(ideas|about|phototags|listing\.|pendingPlace)/.test(k))),
    reloaded: () => page.evaluate(() => window.__sameDocument !== true),
    none: async (word, where) => {
      const all = await page.evaluate(() => `${JSON.stringify(S, (k, v) => (v instanceof Set ? [...v] : v))}\n${document.querySelector('#app').innerHTML}\n${document.querySelector('#dlg').innerHTML}\n${document.querySelector('.toast')?.textContent ?? ''}`);
      const i = all.indexOf(word); assert.equal(i, -1, `${where}: "${word}" is still here: …${all.slice(Math.max(0, i - 60), i + 50)}…`);
    },
  };
  try {
    let timer; const limit = new Promise((_, no) => { timer = setTimeout(() => no(new Error('no result within 60 s')), 60000); });
    try { await Promise.race([fn(h), limit]); } finally { clearTimeout(timer); }
    assert.deepEqual(pageErrors, [], 'uncaught page errors');
    passed++; console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(name); console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0].slice(0, 220)}`);
  } finally { await ctx.close(); }
}

console.log('host account reload e2e');

await scenario('sign-out: what the browser kept for the account is removed, other settings stay, and a late answer changes nothing', async (h) => {
  await h.open(); await h.signIn('a', 'Alice'); await h.keep();
  await h.page.evaluate(() => { localStorage.setItem('everyspace.ai-manager', 'off'); });
  const slow = await h.hold('a:properties:select');
  await h.page.evaluate(() => { refresh(); }); await h.hit(slow);
  await h.signOut();
  await h.release(slow);
  await h.none('Alice', 'after sign-out');
  assert.deepEqual(await h.stored(), []);
  assert.deepEqual(await h.page.evaluate(() => [localStorage.getItem('everyspace.assistant'), localStorage.getItem('everyspace.ai-manager')]), ['on', 'off']);
  assert.equal(await h.reloaded(), true, 'the page was reloaded');
  assert.equal((await h.page.locator('#authMsg').innerText()).trim(), '');
});

await scenario('direct switch: a refresh of the previous account answered late does not reach the next', async (h) => {
  await h.open(); await h.signIn('a', 'Alice'); await h.keep();
  const slow = await h.hold('a:properties:select');
  await h.page.evaluate(() => { refresh(); }); await h.hit(slow);
  await h.switchTo('b', slow);
  await h.none('Alice', 'after the old answer');
  assert.deepEqual(await h.stored(), []);
  assert.equal(await h.reloaded(), true, 'the page was reloaded');
});

await scenario("direct switch: a property still being saved for the previous account never appears in the next one's Listings", async (h) => {
  await h.open(); await h.signIn('a', 'Alice');
  const slow = await h.hold('a:properties:insert');
  await h.page.evaluate(() => { saveProperty({ place: { address: '99 Private Way' }, spaces: [], ideas: [{ key: 'pool', label: 'Pool' }] }).catch(() => {}); }); await h.hit(slow);
  await h.page.evaluate(() => __t.emit('SIGNED_IN', 'b')); await h.loaded('Bruno');
  await h.page.evaluate(() => { __t.fails.add('properties:select'); }); // the list cannot be read again, so the page would add the saved row itself
  await h.release(slow);
  await h.page.evaluate(() => { S.tab = 'places'; render(); });
  await h.none('99 Private Way', "the next account's Listings");
  assert.deepEqual(await h.stored(), []);
  assert.equal(await h.reloaded(), true, 'the page was reloaded');
});

for (const mode of ['reject', 'error']) {
  const how = mode === 'reject' ? 'the call rejects' : 'the call returns an error';
  await scenario(`failed sign-out (${how}): the account is gone from the page, a late answer changes nothing, and the next account sees only its own`, async (h) => {
    await h.open(); await h.signIn('a', 'Alice'); await h.keep();
    const slow = await h.hold('a:properties:select');
    await h.page.evaluate((m) => { __t.signOut = m; refresh(); }, mode); await h.hit(slow);
    await h.signOut();
    await h.release(slow); await h.none('Alice', 'after the failed sign-out');
    assert.deepEqual(await h.stored(), []);
    await h.page.reload(); await h.page.waitForSelector('#authForm'); // the old login is not restored
    await h.signIn('b', 'Bruno'); await h.none('Alice', 'for the next account');
  });
  await scenario(`failed sign-out (${how}): the same account can sign back in and sees its data`, async (h) => {
    await h.open(); await h.signIn('a', 'Alice');
    await h.page.evaluate((m) => { __t.signOut = m; }, mode);
    await h.signOut();
    await h.signIn('a', 'Alice');
    assert.deepEqual(await h.page.evaluate(() => S.properties.map((p) => p.title)), ['Alice house']);
  });
}

await scenario("the previous account's expired request does not sign the next one out", async (h) => {
  await h.open(); await h.signIn('a', 'Alice');
  await h.page.evaluate(() => { callFn('calendar-sync', {}).then((r) => (r.expired ? endSession() : null)).catch(() => {}); });
  const answer = await h.fn({ error: 'expired' }, 401);
  await h.switchTo('b'); await answer(); await h.page.waitForTimeout(300);
  assert.equal(await h.page.evaluate(() => S.user?.id), 'u-b');
});

await scenario("the previous account's assistant answer does not reach the next one", async (h) => {
  await h.open(); await h.signIn('a', 'Alice');
  await h.page.fill('#ask input[name=question]', 'Who is at Alice Street?'); await h.page.click('#ask button[type=submit]');
  const answer = await h.fn({ answer: 'Alice has a guest called Pat.' });
  await h.switchTo('b'); await answer(); await h.page.waitForTimeout(300);
  await h.none('Alice', 'after the old answer');
});

for (const how of ['sign-out', 'direct switch']) {
  await scenario(`an estimate waiting for the previous account is not offered to the next (${how})`, async (h) => {
    await h.open('#add=1&address=99%20Private%20Way%2C%20Los%20Angeles%2C%20CA%2090019&spaces=pool:Pool');
    await h.page.evaluate(() => { __t.db.a.rows.properties = []; __t.db.a.rows.spaces = []; }); // an empty account shows the estimate in the page, not in a dialog
    await h.signIn('a', 'Alice'); await h.page.waitForFunction(() => S.pending?.offered && document.querySelector('#app .ap'));
    if (how === 'sign-out') { await h.signOut(); await h.signIn('b', 'Bruno'); }
    else await h.switchTo('b');
    await h.page.waitForTimeout(300);
    await h.none('99 Private Way', 'for the next account');
    assert.deepEqual(await h.stored(), []);
  });
}

await scenario('the server ending the session says so after the reload', async (h) => {
  await h.open(); await h.signIn('a', 'Alice');
  await h.page.evaluate(() => __t.emit('SIGNED_OUT', null)); await h.page.waitForSelector('#authForm');
  assert.match(await h.page.locator('#authMsg').innerText(), /session ended/i);
  await h.page.reload(); await h.page.waitForSelector('#authForm');
  assert.equal((await h.page.locator('#authMsg').innerText()).trim(), '', 'said once');
});

await scenario('(control) a token refresh for the same account does not reload or lose anything', async (h) => {
  await h.open(); await h.signIn('a', 'Alice'); await h.keep();
  await h.page.evaluate(() => { __t.emit('TOKEN_REFRESHED', 'a'); __t.emit('SIGNED_IN', 'a'); }); await h.page.waitForTimeout(400);
  assert.equal(await h.reloaded(), false, 'the page was not reloaded');
  assert.equal(await h.page.evaluate(() => S.profile.full_name), 'Alice');
  assert.equal((await h.stored()).length, 4);
});

await scenario('(control) signing in keeps a waiting estimate and does not reload', async (h) => {
  await h.open('#add=1&address=99%20Private%20Way%2C%20Los%20Angeles%2C%20CA%2090019&spaces=pool:Pool');
  await h.page.evaluate(() => { window.__before = true; }); await h.signIn('a', 'Alice');
  await h.page.waitForSelector('dialog[open]');
  assert.equal(await h.page.evaluate(() => window.__before), true, 'the page was not reloaded');
  assert.match(await h.page.evaluate(() => S.pending?.address), /99 Private Way/);
});

const ESTIMATE = '#add=1&address=99%20Private%20Way%2C%20Los%20Angeles%2C%20CA%2090019&spaces=pool:Pool';
const DRAFT = { 'everyspace.listing.s-a': '{"headline":"Alice draft"}' };
const asking = (h) => h.page.locator('dialog[open] [data-act=signoutnow]').count();

await scenario('a sign-out the server never answers still leaves, within seconds, with nothing of the account kept', async (h) => {
  await h.open(); await h.signIn('a', 'Alice'); await h.keep();
  await h.page.evaluate(() => { __t.signOut = 'hang'; });
  await h.signOut();
  await h.none('Alice', 'after the unanswered sign-out');
  assert.deepEqual(await h.stored(), []);
  assert.deepEqual(await h.page.evaluate(() => [localStorage.getItem('standin-login'), localStorage.getItem('everyspace.owner')]), [null, null]);
  await h.page.reload(); await h.page.waitForSelector('#authForm'); // the old login is not restored
});

await scenario('(control) an answered sign-out leaves once: the wait running out later does nothing to the next account', async (h) => {
  await h.open(); await h.signIn('a', 'Alice'); await h.signOut(); await h.signIn('b', 'Bruno');
  await h.page.waitForTimeout(3500);
  assert.equal(await h.reloaded(), false, 'no second reload');
  assert.equal(await h.page.evaluate(() => S.user?.id), 'u-b');
});

await scenario('an account that ended while no page was open: its estimate and drafts are gone from the sign-in screen and for the next account', async (h) => {
  await h.open(ESTIMATE); await h.page.evaluate(() => { __t.db.a.rows.properties = []; __t.db.a.rows.spaces = []; });
  await h.signIn('a', 'Alice'); await h.page.waitForFunction(() => S.pending?.offered); await h.keep();
  await h.whileClosed(null); await h.page.waitForSelector('#authForm');
  assert.ok(!(await h.text()).includes('99 Private Way'), 'the sign-in screen does not show the address');
  assert.deepEqual(await h.stored(), []);
  await h.signIn('b', 'Bruno'); await h.page.waitForTimeout(300);
  await h.none('99 Private Way', 'for the next account');
});

await scenario("another account's login arriving while no page was open (an email link) finds nothing of the previous account", async (h) => {
  await h.open(); await h.signIn('a', 'Alice'); await h.keep();
  await h.whileClosed('b'); await h.loaded('Bruno');
  assert.deepEqual(await h.stored(), []);
  assert.equal(await h.page.evaluate(() => localStorage.getItem('everyspace.owner')), 'u-b');
  assert.equal(await h.page.evaluate(() => performance.getEntriesByType('navigation')[0].type), 'navigate', 'no reload was needed');
});

await scenario('(control) a visitor who was never signed in keeps their own estimate through a reload and signing up', async (h) => {
  await h.open(ESTIMATE); await h.page.reload(); await h.page.waitForSelector('#authForm');
  assert.match(await h.text(), /99 Private Way/);
  await h.page.click('[data-act=authmode][data-mode=signup], [data-act=authmode]:not([data-mode])');
  await h.page.fill('#authForm input[name=name]', 'Alice'); await h.page.fill('#authForm input[name=email]', 'a@example.test'); await h.page.fill('#authForm input[name=password]', 'stand-in-only');
  await h.page.click('#authForm button[type=submit]'); await h.loaded('Alice');
  await h.page.waitForSelector('dialog[open]');
  assert.match(await h.page.evaluate(() => S.pending?.address), /99 Private Way/);
});

await scenario('(control) the same account opening the page again keeps its ideas and drafts', async (h) => {
  await h.open(); await h.signIn('a', 'Alice'); await h.keep();
  await h.page.reload(); await h.loaded('Alice');
  assert.equal((await h.stored()).length, 4);
});

await scenario('a saved login that could not be renewed (offline): drafts wait for the same account, and go before another one sees anything', async (h) => {
  const offline = JSON.stringify({ user: { id: 'u-a' }, offline: true }); // still saved, but the library gives no session
  await h.open(); await h.signIn('a', 'Alice'); await h.keep();
  await h.page.evaluate(() => { sessionStorage.setItem('everyspace.pendingPlace', JSON.stringify({ address: '99 Private Way' })); });
  await h.whileClosed(offline); await h.page.waitForSelector('#authForm');
  assert.ok(!(await h.text()).includes('99 Private Way'), 'the sign-in screen does not show the address');
  await h.signIn('a', 'Alice'); assert.equal((await h.stored()).length, 5); assert.match(await h.page.evaluate(() => S.pending?.address), /99 Private Way/);
  await h.whileClosed(offline); await h.page.waitForSelector('#authForm');
  await h.signIn('b', 'Bruno'); assert.deepEqual(await h.stored(), []); await h.none('99 Private Way', 'for the next account');
});

await scenario('signing out with a listing draft kept only in this browser asks first; staying keeps everything, going on signs out', async (h) => {
  await h.open(); await h.signIn('a', 'Alice');
  await h.page.evaluate((all) => { for (const [k, v] of Object.entries(all)) localStorage.setItem(k, v); }, DRAFT);
  for (const stay of ['button', 'Escape']) {
    await h.page.click('[data-act=signout]'); assert.equal(await asking(h), 1, 'asked');
    if (stay === 'button') await h.page.click('dialog[open] [data-act=close]'); else await h.page.keyboard.press('Escape');
    await h.page.waitForTimeout(200);
    assert.equal(await h.page.locator('dialog[open]').count(), 0); assert.equal(await h.reloaded(), false);
    assert.deepEqual(await h.page.evaluate(() => [S.user?.id, localStorage.getItem('standin-login'), localStorage.getItem('everyspace.listing.s-a')]), ['u-a', '{"user":{"id":"u-a"}}', DRAFT['everyspace.listing.s-a']]);
  }
  await h.page.click('[data-act=signout]'); await h.page.click('dialog[open] [data-act=signoutnow]'); await h.page.waitForSelector('#authForm');
  assert.deepEqual(await h.stored(), []);
});

await scenario('signing out with a form edited but not saved asks first, and staying keeps what was typed', async (h) => {
  await h.open(); await h.signIn('a', 'Alice');
  await h.page.fill('#ask input[name=question]', 'half a question');
  await h.page.click('[data-act=signout]'); assert.equal(await asking(h), 1, 'asked');
  await h.page.click('dialog[open] [data-act=close]');
  assert.equal(await h.page.inputValue('#ask input[name=question]'), 'half a question');
});

await scenario('an address typed in the "Add a property" panel counts as unsaved from another tab too; the untouched panel does not', async (h) => {
  await h.open(); await h.page.evaluate(() => { __t.db.a.rows.properties = []; __t.db.a.rows.spaces = []; }); await h.signIn('a', 'Alice');
  await h.page.click('nav.tabs [data-tab=places]'); const box = h.page.locator('#app form[data-ap="ask"] input').first(); await box.waitFor();
  assert.equal(await h.page.evaluate(() => unsavedWork()), false, 'untouched');
  await box.fill('5 Typed Street'); await h.page.click('nav.tabs [data-tab=today]');
  await h.page.click('[data-act=signout]'); assert.equal(await asking(h), 1, 'asked');
});

await scenario('(control) nothing unsaved, or only an emptied draft: signing out does not ask', async (h) => {
  await h.open(); await h.signIn('a', 'Alice');
  await h.page.evaluate(() => { localStorage.setItem('everyspace.listing.s-a', '{"headline":"","description":"","price":"","unit":"night","channels":["airbnb"]}'); });
  await h.page.click('[data-act=signout]'); await h.page.waitForSelector('#authForm');
});

for (const how of ['another account signs in', 'the session ends']) {
  await scenario(`${how} while there is unsaved work: cleaned up at once, without asking`, async (h) => {
    await h.open(); await h.signIn('a', 'Alice'); await h.keep(); await h.page.fill('#ask input[name=question]', 'half a question');
    if (how === 'the session ends') { await h.page.evaluate(() => __t.emit('SIGNED_OUT', null)); await h.page.waitForSelector('#authForm'); } else await h.switchTo('b');
    assert.equal(await h.page.locator('dialog[open]').count(), 0); assert.deepEqual(await h.stored(), []);
  });
}

await scenario('a page brought back by Back after the account changed elsewhere reloads; with the same account it stays', async (h) => {
  const back = () => h.page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
  await h.open(); await h.signIn('a', 'Alice'); await back(); await h.page.waitForTimeout(400);
  assert.equal(await h.reloaded(), false, 'same account');
  await h.page.evaluate(() => { localStorage.setItem('standin-login', '{"user":{"id":"u-b"}}'); localStorage.setItem('everyspace.owner', 'u-b'); });
  await back(); await h.loaded('Bruno'); await h.none('Alice', 'after Back');
});

await scenario("a tab slow to leave does not erase the login and drafts of the account signed in meanwhile in another tab", async (h) => {
  await h.open(); await h.signIn('a', 'Alice'); await h.keep();
  let go; const gate = new Promise((r) => { go = r; });
  await h.page.route(/host\/index\.html/, async (route) => { await gate; await route.continue(); }); // the reload stalls
  // from here until go(), the stalled tab is not asked anything: the test tool would wait for its reload
  await h.page.evaluate(() => { __t.signOut = 'late'; setTimeout(endSession, 0); });
  const other = await h.page.context().newPage(); await other.goto(URL_); await other.waitForSelector('#authForm');
  assert.deepEqual(await other.evaluate(() => Object.keys(localStorage).filter((k) => /^everyspace\.(owner|ideas|listing)/.test(k))), [], 'the account left is cleared');
  await other.fill('#authForm input[name=email]', 'b@example.test'); await other.fill('#authForm input[name=password]', 'stand-in-only'); await other.click('#authForm button[type=submit]');
  await other.waitForFunction(() => S.ready && S.profile?.full_name === 'Bruno');
  await other.evaluate(() => { window.__sameDocument = true; localStorage.setItem('everyspace.listing.s-b', '{"headline":"Bruno draft"}'); });
  const kept = () => other.evaluate(() => ['standin-login', 'everyspace.owner', 'everyspace.listing.s-b'].map((k) => localStorage.getItem(k)));
  const all = ['{"user":{"id":"u-b"}}', 'u-b', '{"headline":"Bruno draft"}'];
  await other.evaluate(() => { localStorage.setItem('test-go-late', '1'); }); await other.waitForTimeout(300);
  assert.deepEqual(await kept(), all, "after the library's late sign-out");
  await other.evaluate(() => __t.staleSignOut()); await other.waitForTimeout(300);
  assert.deepEqual(await other.evaluate(() => [window.__sameDocument, S.user?.id]), [true, 'u-b'], 'a late "signed out" does not end the new account');
  go(); await h.loaded('Bruno');
  assert.deepEqual(await kept(), all, 'after the slow tab has gone');
  await h.none('Alice', 'in the slow tab');
});

await browser.close(); server.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
