// Regressions from the data kit review: honest truncation, safe page sizes, strict envelopes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, queryArcgis, querySocrata, queryCkan, envelope, validateEnvelope } from '../datakit/index.js';
import { memoryCache } from '../datakit/http.js';
import { mockFetch } from './datakit-helpers.mjs';

// No cache and a hard stop after 20 calls, so a paging loop fails the test instead of hanging it.
const client = (handler) => {
  const m = mockFetch((u, n) => (n > 20 ? new Error('runaway paging') : handler(u, n)));
  return { ...m, client: createClient({ fetch: m.fetch, cache: null, retries: 0, limits: { default: { ratePerSec: 1e6, burst: 1e6 } } }) };
};
const slice = (u, key, size) => [1, 2, 3].slice(Number(u.searchParams.get(key)), Number(u.searchParams.get(key)) + Number(u.searchParams.get(size))).map((ID) => ({ ID }));
const ckan = (extra = {}) => client((u) => ({ body: { success: true, result: { records: slice(u, 'offset', 'limit'), ...extra } } }));
const ask = (t, o = {}) => queryCkan(t.client, { baseUrl: 'https://ckan.test', resourceId: 'a', ...o });
const src = { id: 's', name: 'S', endpoint: 'https://s.test', license: 'CC0', fetched_at: '2026-01-01T00:00:00Z' };

test('CKAN without a total: a result cut at maxRows is truncated, a finished one is not', async () => {
  const cut = await ask(ckan(), { pageSize: 2, maxRows: 2 });
  assert.deepEqual([cut.rows.length, cut.truncated], [2, true]);
  const all = await ask(ckan(), { pageSize: 2 });
  assert.deepEqual([all.rows.length, all.truncated], [3, false]);
});

test('CKAN does not trust an estimated total', async () => {
  const low = { total: 2, total_was_estimated: true };
  const all = await ask(ckan(low), { pageSize: 2 });
  assert.deepEqual([all.rows.length, all.truncated], [3, false]);
  const cut = await ask(ckan(low), { pageSize: 2, maxRows: 2 });
  assert.equal(cut.truncated, true);
});

test('a zero, negative or non-number pageSize falls back to the default in every adapter', async () => {
  for (const pageSize of [0, -5, NaN, 'abc', Infinity, 0.5, null]) {
    const a = client((u) => ({ body: { features: slice(u, 'resultOffset', 'resultRecordCount').map((attributes) => ({ attributes })) } }));
    const s = client((u) => ({ body: slice(u, '$offset', '$limit') }));
    const c = ckan();
    const results = [
      await queryArcgis(a.client, { layerUrl: 'https://x.test/FeatureServer/0', pageSize }),
      await querySocrata(s.client, { url: 'https://x.test/resource/a.json', pageSize }),
      await ask(c, { pageSize }),
    ];
    for (const r of results) assert.deepEqual([r.ok, r.rows.length, r.truncated], [true, 3, false], `pageSize ${String(pageSize)}`);
    assert.deepEqual([a.calls[0].u.searchParams.get('resultRecordCount'), s.calls[0].u.searchParams.get('$limit'), c.calls[0].u.searchParams.get('limit')], ['1000', '1000', '100']);
  }
});

test('Socrata says when it stopped at maxRows', async () => {
  const t = client((u) => ({ body: slice(u, '$offset', '$limit') }));
  const r = await querySocrata(t.client, { url: 'https://x.test/resource/a.json', pageSize: 2, maxRows: 2 });
  assert.equal(r.truncated, true);
});

test('envelope() downgrades verified without a fetched source or with assumptions, and says so', () => {
  const cases = [{}, { sources: [] }, { sources: [{ ...src, fetched_at: null }] }, { sources: [src, { ...src, fetched_at: null }] }, { sources: [src], assumptions: ['x'] }];
  for (const c of cases) {
    const e = envelope({ value: 5, status: 'verified', ...c });
    assert.equal(e.status, 'assumed', JSON.stringify(c));
    assert.match(e.warnings.join(' '), /not verified/);
    assert.ok(validateEnvelope(e).ok);
  }
  const good = envelope({ value: 5, status: 'verified', sources: [src] });
  assert.deepEqual([good.status, good.warnings], ['verified', []]);
});

test('validateEnvelope rejects what the schema rejects', () => {
  const good = envelope({ value: { a: [1] }, status: 'verified', sources: [src], error: { code: 'x', message: 'y' } });
  assert.deepEqual(validateEnvelope(good), { ok: true, errors: [] });
  const bad = {
    'extra result key': { result: { ...good.result, x: 1 } },
    'extra scope key': { scope: { ...good.scope, x: 1 } },
    'extra uncertainty key': { uncertainty: { ...good.uncertainty, x: 1 } },
    'extra error key': { error: { ...good.error, x: 1 } },
    'source id number': { sources: [{ ...good.sources[0], id: 1 }] },
    'source title null': { sources: [{ ...good.sources[0], title: null }] },
    'source fetched_at number': { sources: [{ ...good.sources[0], fetched_at: 1 }] },
    'date-only generated_at': { generated_at: '2026-01-01' },
    'text low': { uncertainty: { low: '1', high: null, method: null } },
    'NaN high': { uncertainty: { low: null, high: NaN, method: null } },
    'numeric method': { uncertainty: { low: null, high: null, method: 1 } },
    'nested NaN': { result: { ...good.result, value: { a: [NaN] } } },
  };
  for (const [name, patch] of Object.entries(bad)) assert.equal(validateEnvelope({ ...good, ...patch }).ok, false, name);
});

test('408 and passing 5xx are retried; 501 and 505 are not', async () => {
  for (const [status, calls] of [[408, 2], [500, 2], [502, 2], [501, 1], [505, 1]]) {
    const m = mockFetch(() => ({ status }));
    await createClient({ fetch: m.fetch, retries: 1, sleep: async () => {} }).fetchJson('https://x.test/a');
    assert.equal(m.calls.length, calls, `HTTP ${status}`);
  }
});

test('the memory cache drops the least recently used entry', async () => {
  const c = memoryCache(2);
  await c.set('a', 1);
  await c.set('b', 2);
  await c.get('a');
  await c.set('c', 3);
  assert.deepEqual([await c.get('a'), await c.get('b'), await c.get('c')], [1, null, 3]);
});
