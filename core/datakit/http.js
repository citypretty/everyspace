// @ts-check
// The one HTTP client of the data kit: per-host token bucket, retries (408, 429, 500, 502-504, network, timeout) with backoff and jitter,
// timeouts, cache with fetched_at, conditional requests (ETag / Last-Modified), and a failed-sources list. Never throws.
// Browser-safe (no node: imports). Node's on-disk cache lives in ./node.js.
// Secrets passed as query params (key, token, ...) are sent but never kept in cache keys, URLs returned, or messages.

/** Query params treated as secrets. */
export const SECRET_PARAMS = ['key', 'apikey', 'api_key', 'token', 'access_token', 'app_token', '$$app_token'];

/** Requests per second and burst, per host. `default` covers every other host. */
export const DEFAULT_LIMITS = {
  default: { ratePerSec: 4, burst: 4 },
  'nominatim.openstreetmap.org': { ratePerSec: 1, burst: 1 }, // published policy: max 1 request per second
  'overpass-api.de': { ratePerSec: 1, burst: 1 },
  'photon.komoot.io': { ratePerSec: 1, burst: 1 }, // "occasional searches" only
};

/** @param {number} [maxEntries] */
export function memoryCache(maxEntries = 200) {
  const m = new Map();
  return {
    async get(/** @type {string} */ k) { const v = m.get(k); if (v !== undefined) { m.delete(k); m.set(k, v); } return v ?? null; },
    async set(/** @type {string} */ k, /** @type {any} */ v) { m.delete(k); m.set(k, v); while (m.size > maxEntries) m.delete(m.keys().next().value); },
  };
}

/** Token bucket per host; a caller reserves a token and waits for it, so parallel callers queue in order. */
export function createRateLimiter({ limits = DEFAULT_LIMITS, now = Date.now, sleep = defaultSleep } = {}) {
  const buckets = new Map();
  const all = /** @type {Record<string,{ratePerSec:number,burst:number}>} */ ({ ...DEFAULT_LIMITS, ...limits });
  return {
    async take(/** @type {string} */ host) {
      const { ratePerSec, burst } = all[host] ?? all.default;
      const t = now();
      const b = buckets.get(host) ?? { tokens: burst, at: t };
      b.tokens = Math.min(burst, b.tokens + ((t - b.at) / 1000) * ratePerSec) - 1;
      b.at = t;
      buckets.set(host, b);
      if (b.tokens < 0) await sleep(Math.ceil((-b.tokens / ratePerSec) * 1000));
    },
  };
}

const defaultSleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Build the request URL (params sorted) and the public one (secrets removed; used for cache key, provenance and errors).
 * @param {string} url @param {Record<string,any>} [params] @param {string[]} [secretParams]
 */
export function buildUrl(url, params = {}, secretParams = SECRET_PARAMS) {
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new TypeError('only http(s) URLs');
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  u.searchParams.sort();
  const pub = new URL(u);
  const secrets = [];
  for (const k of [...pub.searchParams.keys()]) {
    if (secretParams.includes(k.toLowerCase())) { secrets.push(String(pub.searchParams.get(k))); pub.searchParams.delete(k); }
  }
  // %20 rather than "+" for spaces: ArcGIS reads "+" literally
  const enc = (/** @type {URL} */ x) => x.href.replace(/\+/g, '%20');
  return { url: enc(u), publicUrl: enc(pub), host: u.host, secrets };
}

/** Retry-After as milliseconds (seconds or HTTP date), or null. */
export function retryAfterMs(/** @type {string|null|undefined} */ h, /** @type {number} */ nowMs) {
  if (!h) return null;
  if (/^\d+$/.test(h.trim())) return Number(h) * 1000;
  const d = Date.parse(h);
  return Number.isNaN(d) ? null : Math.max(0, d - nowMs);
}

/**
 * @typedef {{code:string, message:string, retryable:boolean, status?:number}} KitError
 * @typedef {{ok:true, data:any, fetchedAt:string, fromCache:false|'fresh'|'revalidated', url:string, lastModified:string|null}
 *   |{ok:false, error:KitError, url:string, stale?:{data:any, fetchedAt:string}}} KitResponse
 */

/**
 * @param {{fetch?:typeof fetch, cache?:{get:Function,set:Function}|null, limits?:any, now?:()=>number, sleep?:(ms:number)=>Promise<void>,
 *   random?:()=>number, retries?:number, timeoutMs?:number, ttlMs?:number, baseDelayMs?:number, maxDelayMs?:number,
 *   userAgent?:string, conditional?:boolean}} [opts]
 */
export function createClient(opts = {}) {
  const {
    fetch: fetchImpl = globalThis.fetch, cache = memoryCache(), now = Date.now, sleep = defaultSleep, random = Math.random,
    retries = 3, timeoutMs = 12000, ttlMs = 24 * 3600 * 1000, baseDelayMs = 500, maxDelayMs = 30000, userAgent,
    // in a browser these headers can force a CORS preflight the server refuses, and the browser cache revalidates anyway
    conditional = typeof (/** @type {any} */ (globalThis).window) === 'undefined',
  } = opts;
  const limiter = createRateLimiter({ limits: opts.limits, now, sleep });
  const failed = new Map();

  /** One attempt. @returns {Promise<any>} */
  async function attempt(/** @type {string} */ url, /** @type {Record<string,string>} */ headers, /** @type {string} */ as, /** @type {number} */ limit) {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, limit);
    try {
      const res = await fetchImpl(url, { headers, signal: ctl.signal });
      if (res.status === 304) return { status: 304, res };
      if (!res.ok) {
        const s = res.status;
        const code = s === 401 || s === 403 ? 'auth' : s === 404 ? 'not_found' : s === 429 ? 'rate_limited' : s >= 500 ? 'server_error' : 'http_error';
        return { res, error: { code, message: `HTTP ${s}`, retryable: [408, 429, 500, 502, 503, 504].includes(s), status: s } };
      }
      const body = await res.text();
      if (as === 'text') return { status: res.status, res, data: body };
      try { return { status: res.status, res, data: JSON.parse(body) }; } catch {
        return { res, error: { code: 'malformed_json', message: 'response is not JSON', retryable: false, status: res.status } };
      }
    } catch (e) {
      return { error: timedOut ? { code: 'timeout', message: `no answer after ${limit} ms`, retryable: true }
        : { code: 'network', message: `network error: ${e instanceof Error ? e.message : String(e)}`, retryable: true } };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * @param {'json'|'text'} as @param {string} url
   * @param {{params?:Record<string,any>, headers?:Record<string,string>, ttlMs?:number, sourceId?:string, timeoutMs?:number,
   *   retries?:number, check?:(data:any)=>(KitError|null)}} [req] `check` turns a 200 body that is really an error into one (never cached).
   * @returns {Promise<KitResponse>}
   */
  async function request(as, url, req = {}) {
    let built;
    try { built = buildUrl(url, req.params); } catch (e) {
      return { ok: false, url: '', error: { code: 'bad_query', message: e instanceof Error ? e.message : 'bad URL', retryable: false } };
    }
    const { publicUrl, host, secrets } = built;
    const key = `${as} ${publicUrl}`;
    const clean = (/** @type {string} */ m) => secrets.reduce((s, x) => (x ? s.split(x).join('[redacted]').split(encodeURIComponent(x)).join('[redacted]') : s), m);
    let cached = null;
    try { cached = cache ? await cache.get(key) : null; } catch { /* a broken cache is no cache */ }
    const ttl = req.ttlMs ?? ttlMs;
    const hit = (/** @type {'fresh'|'revalidated'} */ how, /** @type {any} */ e) => /** @type {KitResponse} */ (
      { ok: true, data: e.data, fetchedAt: e.fetched_at, fromCache: how, url: publicUrl, lastModified: e.last_modified ?? null });
    if (cached && now() - Date.parse(cached.fetched_at) < ttl) return hit('fresh', cached);

    /** @type {Record<string,string>} */
    const headers = { Accept: as === 'json' ? 'application/json' : '*/*', ...(userAgent ? { 'User-Agent': userAgent } : {}), ...req.headers };
    if (cached && conditional) {
      if (cached.etag) headers['If-None-Match'] = cached.etag;
      if (cached.last_modified) headers['If-Modified-Since'] = cached.last_modified;
    }
    const max = req.retries ?? retries;
    /** @type {KitError} */
    let error = { code: 'network', message: 'not attempted', retryable: true };
    for (let i = 0; i <= max; i++) {
      await limiter.take(host);
      const r = await attempt(built.url, headers, as, req.timeoutMs ?? timeoutMs);
      const fetched_at = new Date(now()).toISOString();
      if (r.status === 304 && cached) {
        const e = { ...cached, fetched_at };
        try { await cache?.set(key, e); } catch { /* ignore */ }
        failed.delete(req.sourceId ?? host);
        return hit('revalidated', e);
      }
      const bodyError = !r.error && r.status !== 304 ? req.check?.(r.data) ?? null : null;
      if (!r.error && !bodyError && r.status !== 304) {
        const e = { data: r.data, fetched_at, etag: r.res.headers?.get('etag') ?? null, last_modified: r.res.headers?.get('last-modified') ?? null, url: publicUrl };
        try { await cache?.set(key, e); } catch { /* ignore */ }
        failed.delete(req.sourceId ?? host);
        return { ok: true, data: r.data, fetchedAt: fetched_at, fromCache: false, url: publicUrl, lastModified: e.last_modified };
      }
      error = r.error ?? bodyError ?? { code: 'http_error', message: 'unexpected HTTP 304', retryable: false, status: 304 };
      if (!error.retryable || i === max) break;
      const asked = retryAfterMs(r.res?.headers?.get('retry-after'), now());
      if (asked !== null && asked > maxDelayMs) break; // the server asks for longer than we will wait: stop, do not hammer it
      const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** i);
      await sleep(Math.max(asked ?? 0, Math.round(backoff / 2 + random() * (backoff / 2))));
    }
    error = { ...error, message: clean(error.message) };
    const id = req.sourceId ?? host;
    failed.set(id, { sourceId: id, host, url: publicUrl, code: error.code, message: error.message, at: new Date(now()).toISOString(), count: (failed.get(id)?.count ?? 0) + 1 });
    return { ok: false, error, url: publicUrl, ...(cached ? { stale: { data: cached.data, fetchedAt: cached.fetched_at } } : {}) };
  }

  return {
    fetchJson: (/** @type {string} */ url, /** @type {Parameters<typeof request>[2]} */ req) => request('json', url, req),
    fetchText: (/** @type {string} */ url, /** @type {Parameters<typeof request>[2]} */ req) => request('text', url, req),
    /** Sources whose last call failed (cleared by a later success). */
    failedSources: () => [...failed.values()],
  };
}
