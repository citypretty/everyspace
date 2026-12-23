import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, buildUrl } from '../datakit/http.js';
import { diskCache } from '../datakit/node.js';
import { mockFetch, fakeClock } from './datakit-helpers.mjs';

const URL1 = 'https://example.test/data';
const client = (handler, extra = {}) => {
  const m = mockFetch(handler), c = fakeClock();
  return { ...m, clock: c, client: createClient({ fetch: m.fetch, now: c.now, sleep: c.sleep, random: () => 0.5, ...extra }) };
};

test('retries 429 and 5xx and network errors with growing backoff, then succeeds', async () => {
  const t = client((u, n) => [new Error('reset'), { status: 503 }, { status: 429, headers: { 'retry-after': '7' } }, { body: { a: 1 } }][n - 1]);
  const r = await t.client.fetchJson(URL1);
  assert.equal(r.ok, true);
  assert.equal(t.calls.length, 4);
  assert.deepEqual(t.clock.slept, [375, 750, 7000]);
  assert.deepEqual(t.client.failedSources(), []);
});

test('does not retry a 404; gives up after the retry budget; lists failed sources until a success', async () => {
  let up = false;
  const t = client((u) => (up ? { body: {} } : u.pathname === '/gone' ? { status: 404 } : { status: 500 }), { retries: 2 });
  const gone = await t.client.fetchJson('https://example.test/gone', { sourceId: 'gone' });
  assert.equal(gone.error.code, 'not_found');
  assert.equal(t.calls.length, 1);
  const down = await t.client.fetchJson(URL1, { sourceId: 'down' });
  assert.deepEqual([down.ok, down.error.code, down.error.retryable, t.calls.length], [false, 'server_error', true, 4]);
  assert.deepEqual(t.client.failedSources().map((f) => f.sourceId), ['gone', 'down']);
  up = true;
  await t.client.fetchJson(URL1, { sourceId: 'down' });
  assert.deepEqual(t.client.failedSources().map((f) => f.sourceId), ['gone']);
});

test('stops at once when the server asks for a longer wait than we accept', async () => {
  const t = client(() => ({ status: 429, headers: { 'retry-after': '3600' } }));
  const r = await t.client.fetchJson(URL1);
  assert.equal(r.error.code, 'rate_limited');
  assert.equal(t.calls.length, 1);
});

test('times out a request that never answers', async () => {
  const fetch = (url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted'))));
  const r = await createClient({ fetch, retries: 0, timeoutMs: 5 }).fetchJson(URL1);
  assert.equal(r.error.code, 'timeout');
});

test('token bucket: burst goes through, then one request per interval, per host', async () => {
  const t = client(() => ({ body: {} }), { limits: { default: { ratePerSec: 2, burst: 2 } } });
  for (let i = 0; i < 4; i++) await t.client.fetchJson(URL1, { params: { i } });
  assert.deepEqual(t.clock.slept, [500, 500]);
  await t.client.fetchJson('https://other.test/x');
  assert.equal(t.clock.slept.length, 2);
});

test('cache hit inside the ttl (param order ignored); conditional revalidation after it', async () => {
  const t = client((u, n) => (n === 1 ? { body: { v: 1 }, headers: { etag: '"abc"', 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' } } : { status: 304 }), { ttlMs: 1000, conditional: true });
  const a = await t.client.fetchJson(URL1, { params: { b: 2, a: 1 } });
  const b = await t.client.fetchJson(URL1, { params: { a: 1, b: 2 } });
  assert.deepEqual([a.fromCache, b.fromCache, t.calls.length], [false, 'fresh', 1]);
  assert.equal(b.fetchedAt, '2026-01-01T00:00:00.000Z');
  t.clock.t += 5000;
  const c = await t.client.fetchJson(URL1, { params: { a: 1, b: 2 } });
  assert.deepEqual([c.fromCache, c.data.v], ['revalidated', 1]);
  assert.equal(t.calls[1].headers['If-None-Match'], '"abc"');
  assert.ok(c.fetchedAt > a.fetchedAt);
});

test('an error body with HTTP 200 and non-JSON are failures and are not cached', async () => {
  const t = client((u, n) => (n === 1 ? { body: { error: true } } : { body: '<html>' }));
  const check = (d) => (d.error ? { code: 'service_error', message: 'x', retryable: false } : null);
  assert.equal((await t.client.fetchJson(URL1, { check })).error.code, 'service_error');
  assert.equal((await t.client.fetchJson(URL1, { check })).error.code, 'malformed_json');
  assert.equal(t.calls.length, 2);
});

test('secrets are sent but kept out of URLs, cache keys and messages', async () => {
  const t = client(() => new Error('failed for https://example.test/data?key=SECRET123'), { retries: 0 });
  const r = await t.client.fetchJson(URL1, { params: { key: 'SECRET123', q: 'a b' } });
  assert.ok(t.calls[0].url.includes('SECRET123'));
  assert.ok(!JSON.stringify([r, t.client.failedSources()]).includes('SECRET123'));
  assert.equal(buildUrl(URL1, { q: 'a b+' }).publicUrl, `${URL1}?q=a%20b%2B`);
  assert.equal((await t.client.fetchJson('file:///etc/passwd')).error.code, 'bad_query');
});

test('disk cache keeps fetched_at between clients and ignores itself for git', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'es-datakit-'));
  try {
    const t = mockFetch(() => ({ body: { v: 7 } }));
    await createClient({ fetch: t.fetch, cache: diskCache(dir) }).fetchJson(URL1);
    const again = await createClient({ fetch: t.fetch, cache: diskCache(dir) }).fetchJson(URL1);
    assert.deepEqual([again.fromCache, again.data.v, t.calls.length], ['fresh', 7, 1]);
    const files = await readdir(dir);
    assert.equal(await readFile(join(dir, '.gitignore'), 'utf8'), '*\n');
    assert.ok(JSON.parse(await readFile(join(dir, files.find((f) => f.endsWith('.json'))), 'utf8')).fetched_at);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
