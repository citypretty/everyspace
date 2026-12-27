import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../../host/connected/index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

test('the connect return page strips the query, says connections are off, and reaches nothing else', () => {
  const replaced = [];
  const status = { textContent: 'Connecting your account…' };
  const later = [];
  // Only these globals exist: fetch, storage, console or a redirect would throw.
  const page = vm.createContext({
    location: Object.freeze({ pathname: '/host/connected/' }),
    history: { replaceState: (...args) => replaced.push(args[2]) },
    document: { getElementById: (id) => (id === 'status' ? status : null) },
    setTimeout: (fn) => later.push(fn),
  });
  for (const script of scripts) vm.runInContext(script, page);
  assert.deepEqual(replaced, ['/host/connected/']);
  later.forEach((fn) => fn());
  assert.equal(status.textContent, 'Connections aren’t switched on yet');
  assert.doesNotMatch(html, /<(script|img|link|iframe|form)\b[^>]*\b(src|href|action)=/i);
  assert.match(html, /<a href="\.\.\/">Back to the Host Console<\/a>/);
});

test('the logo the provider forms link to is a PNG in the site', () => {
  const logo = new URL('../../assets/everyspace-logo-square.png', import.meta.url);
  assert.ok(existsSync(logo));
  assert.equal(readFileSync(logo).subarray(1, 4).toString(), 'PNG');
});
