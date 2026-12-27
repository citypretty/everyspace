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
  const holds = [], fails = new Set(); let current = db[localStorage.getItem(LOGIN)] ?? null, listener = null, made = 0;
  const session = () => (current ? { user: current.user, access_token: 't' } : null);
  const emit = (event, k) => { current = k ? db[k] : null; if (k) localStorage.setItem(LOGIN, k); else localStorage.removeItem(LOGIN); listener(event, session()); };
  window.__t = {
    db, fails, emit, signOut: 'ok',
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
  window.supabase = { createClient: () => ({
    from: query, rpc: async () => ({ data: null, error: null }),
    auth: {
      storageKey: LOGIN,
      getSession: async () => ({ data: { session: session() } }),
      onAuthStateChange(f) { listener = f; setTimeout(() => f('INITIAL_SESSION', session()), 0); return { data: { subscription: { unsubscribe() {} } } }; },
      async signInWithPassword({ email }) { emit('SIGNED_IN', email[0]); return { error: null }; },
      async signOut() {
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
    await fn(h);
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
  await h.page.click('[data-act=signout]'); await h.page.waitForSelector('#authForm');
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
    await h.page.click('[data-act=signout]'); await h.page.waitForSelector('#authForm');
    await h.release(slow); await h.none('Alice', 'after the failed sign-out');
    assert.deepEqual(await h.stored(), []);
    await h.page.reload(); await h.page.waitForSelector('#authForm'); // the old login is not restored
    await h.signIn('b', 'Bruno'); await h.none('Alice', 'for the next account');
  });
  await scenario(`failed sign-out (${how}): the same account can sign back in and sees its data`, async (h) => {
    await h.open(); await h.signIn('a', 'Alice');
    await h.page.evaluate((m) => { __t.signOut = m; }, mode);
    await h.page.click('[data-act=signout]'); await h.page.waitForSelector('#authForm');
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
    if (how === 'sign-out') { await h.page.click('[data-act=signout]'); await h.page.waitForSelector('#authForm'); await h.signIn('b', 'Bruno'); }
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

await browser.close(); server.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
