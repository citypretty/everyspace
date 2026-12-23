import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createClient } from '../datakit/index.js';
import { checkSource, checkAll, countByStatus, toMarkdown, staleAfterDays, termsText, planRequests } from '../datakit-health/health.js';
import { PROFILES } from '../datakit-health/profiles.js';
import { mockFetch, fakeClock } from './datakit-helpers.mjs';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const now = () => NOW;

const make = (handler) => {
  const m = mockFetch(handler);
  const clock = fakeClock(NOW);
  return { ...m, client: createClient({ fetch: m.fetch, retries: 0, now: clock.now, sleep: clock.sleep }) };
};
const source = (extra = {}) => ({
  id: 'demo', name: 'Demo source', query_example: 'https://example.test/q?f=json', update_frequency: 'unknown',
  latest_data_date: null, attribution_text: 'Demo owner', license_url: null, status: 'active', fields: [], ...extra,
});
const arcProfile = (extra = {}) => ({ reader: 'arcgis', fieldList: true, ...extra });
const answer = (...rows) => ({ body: { features: rows.map((attributes) => ({ attributes })) } });
const run = async (handler, { src = {}, profile = arcProfile() } = {}) => {
  const m = make(handler);
  const r = await checkSource({ client: m.client, source: source(src), profile, now });
  return { r, calls: m.calls };
};
const twoPlaces = (extra = {}) => arcProfile({ places: [{ params: { geometry: 'a' } }, { params: { geometry: 'b' } }], ...extra });
const byPlace = (a, b) => (u) => (u.searchParams.get('geometry') === 'a' ? a : b);

// ---- one per status ----
test('working', async () => {
  const { r, calls } = await run(() => answer({ n: 1 }, { n: 2 }));
  assert.equal(r.status, 'working');
  assert.equal(calls.length, 1);
  assert.match(r.user_message, /Demo source: this information is loading normally/);
});

test('degraded: one of two queries fails', async () => {
  const { r, calls } = await run(byPlace(answer({ n: 1 }), { status: 500 }), { profile: twoPlaces() });
  assert.equal(r.status, 'degraded');
  assert.match(r.reason, /one of two queries failed/);
  assert.equal(calls.length, 2);
});

test('stale: newest record older than the update frequency allows', async () => {
  const { r } = await run(() => answer({ d: Date.parse('2026-10-01') }), { src: { update_frequency: 'weekly' }, profile: arcProfile({ date: { field: 'd' } }) });
  assert.equal(r.status, 'stale');
  assert.match(r.reason, /newest record in the sample is 83 days old, expected within 30/);
  assert.equal(r.latest_data, '2026-10-01');
});

test('restricted: a key-only source is not queried', async () => {
  const { r, calls } = await run(() => answer({ n: 1 }), { src: { status: 'requires_key' } });
  assert.equal(r.status, 'restricted');
  assert.equal(calls.length, 0);
});

test('restricted: a login answer is not retried or worked around', async () => {
  for (const reply of [{ status: 403 }, { body: { error: { code: 499, message: 'Token Required' } } }]) {
    const { r, calls } = await run(() => reply);
    assert.equal(r.status, 'restricted');
    assert.equal(calls.length, 1);
  }
});

test('unavailable: dead endpoint, at most two requests', async () => {
  const { r, calls } = await run(() => new Error('ENOTFOUND'));
  assert.equal(r.status, 'unavailable');
  assert.match(r.reason, /dead endpoint/);
  assert.equal(calls.length, 2);
});

// ---- one per check ----
test('changed format: unreadable shape', async () => {
  const { r } = await run(() => ({ body: '<html>moved</html>' }));
  assert.equal(r.status, 'unavailable');
  assert.match(r.reason, /changed format/);
});

test('changed format: a registry field is gone or changed type', async () => {
  const src = { fields: [{ name: 'a', type: 'string' }, { name: 'b', type: 'number' }] };
  const { r, calls } = await run(() => ({ body: { fields: [{ name: 'a', type: 'esriFieldTypeInteger' }], features: [{ attributes: { a: 1 } }] } }), { src });
  assert.equal(r.status, 'degraded');
  assert.match(r.reason, /field a is number, expected string/);
  assert.match(r.reason, /field b is missing/);
  assert.equal(calls[0].u.searchParams.get('outFields'), 'a,b');
});

test('changed format: the detailed query is rejected but the plain example works', async () => {
  const { r, calls } = await run((u) => (u.searchParams.has('outFields') ? { body: { error: { code: 400, message: 'bad field' } } } : answer({ n: 1 })),
    { src: { fields: [{ name: 'gone', type: 'string' }] } });
  assert.equal(r.status, 'degraded');
  assert.match(r.reason, /plain example works/);
  assert.equal(calls.length, 2);
});

test('empty dataset', async () => {
  const { r } = await run(() => answer(), { profile: twoPlaces() });
  assert.equal(r.status, 'unavailable');
  assert.match(r.reason, /empty dataset/);
});

test('impossible coordinates', async () => {
  const { r } = await run(() => answer({ lat: 0, lon: 0 }, { lat: -118, lon: 34 }, { lat: 34, lon: -118 }), { profile: arcProfile({ bbox: [-119, 32, -117, 35] }) });
  assert.equal(r.status, 'degraded');
  assert.match(r.reason, /impossible coordinates in 2 of 3/);
});

test('duplicates', async () => {
  const { r } = await run(() => answer({ id: 'x', v: 1 }, { id: 'x', v: 2 }), { profile: arcProfile({ idField: 'id' }) });
  assert.match(r.reason, /duplicates: 1 repeated/);
});

test('wrong units', async () => {
  const { r } = await run(() => answer({ HEIGHT: 30 }, { HEIGHT: 9000 }), { profile: arcProfile({ ranges: { HEIGHT: { min: 0, max: 1500 } } }) });
  assert.equal(r.status, 'degraded');
  assert.match(r.reason, /1 of 2 rows have an unbelievable HEIGHT/);
});

test('impossible money values; a price range is fine', async () => {
  const money = arcProfile({ money: { rate: { min: 0, max: 100 } } });
  const ok = await run(() => answer({ rate: '$1.00 - $3.00' }, { rate: '$.50' }), { profile: money });
  assert.equal(ok.r.status, 'working');
  const bad = await run(() => answer({ rate: '-$2.00' }, { rate: '$5,000' }, { rate: -4 }), { profile: money });
  assert.match(bad.r.reason, /impossible money value in rate: 3 of 3/);
});

test('the same answer for two different places', async () => {
  const same = await run(() => answer({ n: 1 }), { profile: twoPlaces() });
  assert.equal(same.r.status, 'degraded');
  assert.match(same.r.reason, /same answer for two different places/);
  const differ = await run(byPlace(answer({ n: 1 }), answer({ n: 2 })), { profile: twoPlaces() });
  assert.equal(differ.r.status, 'working');
});

test('missing attribution text', async () => {
  const { r } = await run(() => answer({ n: 1 }), { src: { attribution_text: ' ' } });
  assert.equal(r.status, 'degraded');
  assert.match(r.reason, /missing attribution/);
});

test('terms page: recorded, unchanged, changed (warning only, hash kept)', async () => {
  let words = 'You may reuse this data. ';
  const hashes = {};
  const go = async () => {
    const m = make((u) => (u.pathname === '/terms' ? { body: `<html><script>n=${Math.random()}</script><p>${words.repeat(30)}</p></html>` } : answer({ n: 1 })));
    return checkSource({ client: m.client, source: source({ license_url: 'https://example.test/terms' }), profile: arcProfile(), now, termsHashes: hashes });
  };
  assert.equal((await go()).terms, 'recorded');
  const first = hashes['https://example.test/terms'].sha256;
  assert.equal((await go()).terms, 'unchanged');
  words = 'No reuse allowed. ';
  const r = await go();
  assert.equal(r.terms, 'changed');
  assert.equal(r.status, 'working');
  assert.match(r.warnings[0], /a person must read it/);
  assert.equal(hashes['https://example.test/terms'].sha256, first);
});

test('terms page: an empty script shell is not hashed', async () => {
  const hashes = {};
  const m = make(() => ({ body: '<div id="app"></div>' }));
  const r = await checkSource({ client: m.client, source: source({ license_url: 'https://example.test/t', status: 'requires_key' }), now, termsHashes: hashes });
  assert.equal(r.terms, 'unreadable');
  assert.deepEqual(hashes, {});
  assert.equal(termsText('<style>a{}</style><b>hi</b>'), 'hi');
  assert.equal(termsText('<nav>menu</nav><main><p>the terms</p></main><footer>x</footer>'), 'the terms');
  assert.equal(m.calls[0].headers['Accept-Language'], 'en');
});

test('one dead source does not stop the run; report has no row values', async () => {
  const m = make((u) => (u.host === 'dead.test' ? new Error('down') : answer({ secretName: 'Jane Roe' })));
  const sources = [source({ id: 'a', query_example: 'https://dead.test/q' }), source({ id: 'b', name: 'B | two' })];
  const results = await checkAll({ client: m.client, sources, now });
  assert.deepEqual(results.map((r) => r.status), ['unavailable', 'working']);
  const md = toMarkdown({ generated_at: 'x', requests: m.calls.length, counts: countByStatus(results), sources: results });
  assert.match(md, /working: 1/);
  assert.match(md, /B \\\| two/);
  assert.doesNotMatch(md + JSON.stringify(results), /Jane Roe/);
});

test('every registry source has a profile or needs a key; frequencies map', async () => {
  const { sources } = JSON.parse(await readFile(new URL('../../docs/sources/registry.json', import.meta.url), 'utf8'));
  for (const s of sources) assert.ok(PROFILES[s.id] || s.status === 'requires_key', s.id);
  assert.equal(staleAfterDays('each business day'), 10);
  assert.equal(staleAfterDays('static (flight programme)'), null);
});

test('plan: at most two requests per source, ArcGIS geometry never asked for', async () => {
  const { sources } = JSON.parse(await readFile(new URL('../../docs/sources/registry.json', import.meta.url), 'utf8'));
  const services = [1, 2, 3].map((n) => ({ id: `s${n}`, url: `https://example.test/${n}/query`, fields: { apn: 'APN' } }));
  for (const s of sources.filter((x) => x.status !== 'requires_key')) {
    const profile = PROFILES[s.id];
    const { requests } = planRequests(s, profile, services);
    assert.ok(requests.length >= 1 && requests.length <= 2, s.id);
    if (profile.reader === 'arcgis') for (const q of requests) assert.equal(String(q.params.returnGeometry), 'false', s.id);
  }
});
