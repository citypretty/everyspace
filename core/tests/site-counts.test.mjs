import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countEstimate, noteSource, takeSource, isLiveSite } from '../site-counts.js';

const live = { protocol: 'https:', hostname: 'everyspace.example', pathname: '/estimate/', search: '' };
const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), size: () => m.size }; };

test('countEstimate sends space-type keys only, once, and nothing else', () => {
  const calls = [];
  const fetchImpl = (url, init) => { calls.push({ url, init }); return Promise.resolve({ ok: true }); };
  const sent = countEstimate(['entire_home', 'pool', 'pool', '1829 South Cochran Avenue', 'Has Spaces', '', null, 42, 'x'], fetchImpl, live);
  assert.deepEqual(sent, ['entire_home', 'pool']);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/rest\/v1\/rpc\/record_estimate$/);
  assert.equal(calls[0].url.includes('?'), false, 'nothing in the address of the request');
  assert.deepEqual(JSON.parse(calls[0].init.body), { p_types: ['entire_home', 'pool'] });
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.referrerPolicy, 'no-referrer');
  assert.deepEqual(Object.keys(calls[0].init.headers).sort(), ['Content-Type', 'apikey']);
});

test('countEstimate never counts from a local copy or a test, and never throws', () => {
  let n = 0; const f = () => { n++; return Promise.reject(new Error('offline')); };
  for (const loc of [{ protocol: 'http:', hostname: 'localhost' }, { protocol: 'http:', hostname: '127.0.0.1' }, { protocol: 'file:', hostname: '' }, { protocol: 'https:', hostname: 'app.localhost' }, undefined]) {
    assert.deepEqual(countEstimate(['pool'], f, loc), []);
    assert.equal(isLiveSite(loc), false);
  }
  assert.equal(n, 0);
  assert.deepEqual(countEstimate(['pool'], f, live), ['pool']); // a rejected request is swallowed
  assert.deepEqual(countEstimate(['pool'], () => { throw new Error('blocked'); }, live), []);
  assert.equal(countEstimate(Array.from({ length: 50 }, (_, i) => `type_${i}`), () => Promise.resolve(), live).length, 20);
});

test('noteSource keeps the referring host and utm tags in the tab; the first note wins; takeSource hands it over once', () => {
  const s = store();
  assert.equal(noteSource({ ...live, search: '' }, '', s), null);
  assert.equal(noteSource({ ...live, search: '' }, 'https://everyspace.example/', s), null, 'our own pages are not a source');
  assert.equal(s.size(), 0, 'nothing is stored when there is nothing to note');
  const note = noteSource({ ...live, search: '?utm_source=newsletter&utm_medium=email&utm_campaign=december&address=1+Secret+Street' }, 'https://www.google.com/search?q=1+Secret+Street', s);
  assert.deepEqual(note, { referrer: 'www.google.com', utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'december', landing: '/estimate/' });
  assert.equal(JSON.stringify(note).includes('Secret'), false, 'no search words, no page address, no query string');
  assert.deepEqual(noteSource({ ...live, search: '?utm_source=other' }, 'https://later.example/', s), note);
  assert.deepEqual(takeSource(s), note);
  assert.equal(takeSource(s), null);
  assert.equal(noteSource(live, 'https://x.example/', { getItem() { throw new Error('blocked'); } }), null, 'a browser that blocks storage is fine');
  assert.equal(noteSource({ ...live, search: `?utm_source=${'x'.repeat(500)}` }, '', store()).utm_source.length, 80);
});
