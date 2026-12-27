// The optional map lookup leaves a server alone after "too many requests" or a refused connection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overpassCapped, OVERPASS_ENDPOINTS, MAP_REST_MS } from '../../estimate/county-path.js';

const PT = { lat: 34.05, lng: -118.24 }, EP = ['https://map.example/api'];
const world = (answer) => { const calls = []; return { calls, fetch: async (u) => { calls.push(u); return answer(); } }; };
const ask = (w, nowMs) => overpassCapped(PT, {}, { fetch: w.fetch, now: '2026-12-27T00:00:00Z' }, { endpoints: EP, nowMs: () => nowMs });

test('one public map server, whose operator allows apps', () => {
  assert.deepEqual([...OVERPASS_ENDPOINTS], ['https://overpass.private.coffee/api/interpreter']);
});

test('429: not asked again until the time the server gave', async () => {
  const w = world(() => new Response('', { status: 429, headers: { 'retry-after': '18000' } }));
  assert.equal((await ask(w, 0)).ok, false);
  assert.equal((await ask(w, 17999000)).ok, false);
  assert.equal(w.calls.length, 1);
  await ask(w, 18000001);
  assert.equal(w.calls.length, 2);
});

test('a refused connection rests for an hour; another page starts fresh; a good answer never rests', async () => {
  const w = world(() => { throw new TypeError('Failed to fetch'); });
  await ask(w, 0); await ask(w, MAP_REST_MS - 1);
  assert.equal(w.calls.length, 1);
  const ok = world(() => new Response(JSON.stringify({ elements: [] }), { status: 200 }));
  assert.equal((await ask(ok, 0)).ok, true);
  assert.equal((await ask(ok, 1)).ok, true);
  assert.equal(ok.calls.length, 2);
});
