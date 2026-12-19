// Sign-in email links: the canonical return addresses (host/auth-urls.js) and the forwarder that the site root, the
// estimator and the 404 page run before anything else. Pure checks: each script runs in a sandbox with a fake location.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const PAGES = ['index.html', 'estimate/index.html', '404.html'];
const forwarder = (p) => {
  const m = /<meta charset="utf-8">\n<script>\n([\s\S]*?)<\/script>/.exec(read(p));
  assert.ok(m, `${p}: the forwarder is the first script, right after <meta charset>`);
  return m[1];
};

function run(script, href) {
  const u = new URL(href); let replaced = null;
  const location = { href: u.href, hostname: u.hostname, host: u.host, origin: u.origin, protocol: u.protocol, pathname: u.pathname, search: u.search, hash: u.hash,
    replace(to) { replaced = to; } };
  vm.runInNewContext(script, { location, URLSearchParams });
  return replaced === null ? null : new URL(replaced, u.href).href;
}

test('the three copies of the forwarder are identical apart from where the site root is', () => {
  const norm = (s) => s.replace(/var base = .*;\n/, 'var base = X;\n');
  const [a, ...rest] = PAGES.map(forwarder).map(norm);
  for (const r of rest) assert.equal(r, a);
});

const REC = '#access_token=AT&expires_at=1&expires_in=3600&refresh_token=RT&token_type=bearer&type=recovery';
const SIGNUP = '#access_token=AT&expires_in=3600&refresh_token=RT&token_type=bearer&type=signup';
const ERR = '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';
const CODE = '?code=0b7e5a2c-1d2e-4f3a-9b8c-7d6e5f4a3b2c';
const cases = [
  // [url suffix, expected destination path or null]
  [REC, 'host/reset/'], [SIGNUP, 'host/'], ['#access_token=AT&refresh_token=RT&type=magiclink', 'host/'],
  ['#access_token=AT&refresh_token=RT&type=email_change', 'host/'], ['#access_token=AT&refresh_token=RT&type=invite', 'host/reset/'],
  ['?token_hash=pkce_abc&type=recovery', 'host/reset/'], ['?token_hash=abc&type=signup', 'host/reset/'], [CODE, 'host/reset/'], [ERR, 'host/reset/'],
  ['?error=access_denied&error_code=otp_expired&error_description=x', 'host/reset/'],
  // not sign-in links: nothing happens
  ['', null], ['#earn', null], ['#address=123%20Main%20St', null], ['?listed=insideairbnb', null], ['?code=ABC123', null], ['?type=apartment', null],
  ['#redirect_to=https://evil.example/', null], ['?next=//evil.example', null],
];

test('the site root forwards sign-in links to the right Host Console page, keeping query and hash exactly', () => {
  for (const [suffix, dest] of cases) {
    for (const base of ['https://citypretty.github.io/everyspace/', 'https://everyspace-theta.vercel.app/', 'http://127.0.0.1:9991/everyspace/']) {
      const got = run(forwarder('index.html'), base + suffix);
      const u = new URL(base + suffix);
      assert.equal(got, dest === null ? null : new URL(base + dest).href.replace(/\/$/, '/') + u.search + u.hash, `${base}${suffix}`);
    }
  }
});

test('the estimator and the 404 page forward to the same site-root pages', () => {
  assert.equal(run(forwarder('estimate/index.html'), 'https://citypretty.github.io/everyspace/estimate/' + REC), 'https://citypretty.github.io/everyspace/host/reset/' + REC);
  assert.equal(run(forwarder('estimate/index.html'), 'https://everyspace-theta.vercel.app/estimate/' + SIGNUP), 'https://everyspace-theta.vercel.app/host/' + SIGNUP);
  assert.equal(run(forwarder('404.html'), 'https://citypretty.github.io/everyspace/no/such/page' + REC), 'https://citypretty.github.io/everyspace/host/reset/' + REC);
  assert.equal(run(forwarder('404.html'), 'https://everyspace-theta.vercel.app/no/such/page' + REC), 'https://everyspace-theta.vercel.app/host/reset/' + REC);
  assert.equal(run(forwarder('404.html'), 'https://everyspace-theta.vercel.app/no/such' + '#earn'), null);
});

test('never another origin, and never a loop on a missing Host Console page', () => {
  for (const p of PAGES) {
    for (const [suffix] of cases) {
      const got = run(forwarder(p), 'https://everyspace-theta.vercel.app/' + suffix);
      if (got) assert.equal(new URL(got).origin, 'https://everyspace-theta.vercel.app');
    }
    // a hostile address cannot change the destination: only the fixed path plus the original query and hash
    const got = run(forwarder(p), 'https://everyspace-theta.vercel.app/?type=recovery&redirect_to=https://evil.example/#//evil.example');
    assert.equal(new URL(got).origin, 'https://everyspace-theta.vercel.app');
    assert.ok(new URL(got).pathname.endsWith('/host/reset/'));
  }
  assert.equal(run(forwarder('404.html'), 'https://citypretty.github.io/everyspace/host/reset/' + REC), null);
  assert.equal(run(forwarder('404.html'), 'https://citypretty.github.io/everyspace/host/' + SIGNUP), null);
});

test('email links point at the canonical site from both production hosts, and at the local site elsewhere', () => {
  const ctx = {}; vm.runInNewContext(read('host/auth-urls.js'), { globalThis: ctx, window: ctx });
  const A = ctx.EverySpaceAuthUrls; const at = (href) => { const u = new URL(href); return A.authUrls({ hostname: u.hostname, origin: u.origin, protocol: u.protocol, host: u.host, pathname: u.pathname }); };
  assert.equal(A.CANONICAL_BASE, 'https://citypretty.github.io/everyspace/');
  for (const h of ['https://citypretty.github.io/everyspace/host/', 'https://everyspace-theta.vercel.app/host/', 'https://everyspace-theta.vercel.app/host/reset/', 'https://www.milessilverman.com/everyspace/host/']) {
    assert.deepEqual({ ...at(h) }, { base: A.CANONICAL_BASE, console: A.CANONICAL_BASE + 'host/', reset: A.CANONICAL_BASE + 'host/reset/' });
  }
  assert.equal(at('http://127.0.0.1:9991/everyspace/host/').reset, 'http://127.0.0.1:9991/everyspace/host/reset/');
  assert.equal(at('http://localhost:9992/host/').console, 'http://localhost:9992/host/');
  assert.equal(at('http://localhost:9992/host/reset/').console, 'http://localhost:9992/host/');
});

test('the reset page uses the same public connection values as the Host Console and never logs', () => {
  // The hosted value is the last quoted string on the line (the Host Console may put a localhost-only stand-in before it).
  const pick = (s, name) => { const line = new RegExp(`const ${name} = ([^\\n]+)`).exec(s)?.[1] ?? ''; return [...line.matchAll(/'([^']+)'/g)].pop()?.[1]; };
  const consoleHtml = read('host/index.html'); const reset = read('host/reset/index.html');
  for (const n of ['SUPABASE_URL', 'ANON_KEY']) assert.equal(pick(reset, n), pick(consoleHtml, n), n);
  assert.doesNotMatch(reset, /console\.(log|info|warn|error|debug)/);
  assert.match(reset, /history\.replaceState\(history\.state, '', location\.pathname\)/);
  assert.ok(reset.indexOf('history.replaceState') < reset.indexOf('supabase-js'), 'the address is cleaned before the sign-in library loads');
});
