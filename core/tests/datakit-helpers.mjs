// Offline helpers for the data kit tests: a scripted fetch and a fake clock.
export function mockFetch(handler) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, headers: init?.headers ?? {}, u: new URL(url) });
    const r = await handler(new URL(url), calls.length, init);
    if (r instanceof Error) throw r;
    const { status = 200, body = {}, headers = {} } = r;
    const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return { status, ok: status >= 200 && status < 300, headers: { get: (k) => h.get(k.toLowerCase()) ?? null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
  };
  return { fetch, calls };
}

export function fakeClock(start = Date.parse('2026-01-01T00:00:00Z')) {
  const clock = { t: start, slept: [], now: () => clock.t, sleep: async (ms) => { clock.slept.push(ms); clock.t += ms; } };
  return clock;
}
