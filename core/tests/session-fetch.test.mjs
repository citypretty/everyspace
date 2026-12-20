// The browser's shared request cache (estimate/county-path.js sessionFetch): an answer that is an error is never kept (review #12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionFetch } from '../../estimate/county-path.js';

test('review #12: an HTTP 200 whose body is an ArcGIS error object is not cached: the next lookup asks again', async () => {
  let calls = 0;
  const base = async () => {
    calls++;
    const body = calls === 1 ? { error: { code: 500, message: 'Unable to complete operation.' } } : { features: [{ attributes: { AIN: '9990001001' } }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const f = sessionFetch(base);
  const url = 'https://layer.example/query?where=1%3D1&f=json';
  const first = await (await f(url)).json();
  assert.ok(first.error, 'the first answer is the error, passed on as it came');
  const second = await (await f(url)).json();
  assert.equal(calls, 2, 'asked again');
  assert.equal(second.features.length, 1);
  const third = await (await f(url)).json();
  assert.equal(calls, 2, 'a good answer is kept');
  assert.equal(third.features.length, 1);
});
