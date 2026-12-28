// Property lookups for the estimator, built for speed: requests that do not depend on each other run together, the
// property screen can be shown as soon as the address and the parcel records are in, and the slower parts (building
// outlines, then the optional map extras) arrive later as `pending` promises the page fills in when they land.
//
// First choice: Los Angeles County's public services, called straight from the browser (county locator, assessor parcel
// layer, LARIAC building outlines), assembled by core/property-profile.js. Only when that path cannot answer does the
// older path in core/parcel.js run (OpenStreetMap Nominatim, then the county parcel service).
// The optional extras (pool, transit stop) prefer official sources: the stop from Caltrans' California Transit Stops
// layer, the pool from the LA County Assessor use code where it shows one. OpenStreetMap's Overpass service (often slow:
// one attempt per mirror, a hard cap of EXTRAS_CAP_MS) is asked at the same time and used for what those cannot answer,
// and on the older path also for building outlines. "Could not check" is shown when both fail. Nothing is stored outside memory.
//
// Everywhere else (an address the county locator does not know, a typed state other than CA, or a suggestion chosen with coordinates) the
// "nationwide path" runs through the same assembler: county from the map location (FCC, TIGERweb), building outline from Overture Maps,
// roof / floors / yard derived from it, and the lot size from the county's own parcel service if it answers (tried with a short timeout,
// in parallel; when it does not answer the lot-size line simply stays an empty input). The older path below is still the way an
// address is located when nothing better can place it.
//
// Condos and apartment buildings: `ctx.queryOpts` ({unit, ownsWholeBuilding, ownerPropertyType, roofType}) rides on the lookup's query; when the
// lookup answers {needsUnit, units, complex} the result is {kind:'unit', units, unitCount} and the page asks which unit is the owner's.
// runCountyPath -> {kind:'fallback', why} | {kind:'confirm', matchedAddress, reason} | {kind:'unit', units, unitCount, matchedAddress}
//                | {kind:'ok', profile, pending:[{keys, promise}], summary}
// runOlderPath  -> {kind:'ok'|'none', profile, pending} | {kind:'confirm', matchedAddress, profile} | {kind:'candidates', candidates, profile}
// Each pending promise resolves to {profile} (a fuller looked-up profile) or {attrs} (extra attributes) or null; it never rejects.
import { buildPropertyProfile, toSourcedProfile } from '../core/property-profile.js';
import { createBrowserRegistry, browserSplitYard, setSuggestionBias } from '../core/providers/browser.js';
import { splitYard } from '../core/yard.js';
import { OVERPASS, addressMismatch, overpassNear, poolNear, transitNear, buildingsNear, resolveAddress, geocode, BROWSER_GEOCODERS, CONFIDENCE } from '../core/parcel.js';
import { setAttribute, applyOwnerCorrection, createProfile } from '../core/profile.js';
import { sourced, unavailable, NOT_CHECKED } from '../core/provenance.js';
import { yardAreaSqft, distanceM, pointInPolygon } from '../core/geometry.js';
import { nearestStateStop, SOURCE_NAME as STOPS_NAME, URL_ as STOPS_URL, TIMEOUT_MS as STOPS_TIMEOUT_MS } from '../core/providers/caltrans-transit-stops.js';
import { unitRequest } from './unit-adapter.js';
import { withIdentity, withRulesJurisdiction } from '../core/identity-profile.js';

/** Per-request timeout for the county services and the older path. */
export const REQUEST_TIMEOUT_MS = 5000;
/** The county path gives up on the main screen after this long and lets the older path try. */
export const COUNTY_MAIN_MS = 7000;
/** Building outlines that have not arrived this long after the records are dropped silently. */
export const BUILDINGS_MAX_MS = 6000;
/**
 * The aerial photo reading (driveway, paving, planting) is a part of its own that nothing waits for: the photo service took 8 to 15 s in the
 * audit of 28 Dec 2026. Each photo request may take PHOTO_REQUEST_MS; the part is dropped PHOTO_MAX_MS after the records.
 */
export const PHOTO_REQUEST_MS = 20000;
export const PHOTO_MAX_MS = 25000;
/** Overpass: hard cap for the optional extras, and the delay before the second mirror is also asked. */
export const EXTRAS_CAP_MS = 6000;
export const MIRROR_STAGGER_MS = 1500;
export const OVERPASS_ENDPOINTS = OVERPASS;
/** A map server that says "too many requests" or refuses the connection is left alone this long, unless it names a time itself. */
export const MAP_REST_MS = 3600000;
/** Per page fetch: which map servers are resting (until when). In memory only. @type {WeakMap<object, Map<string,number>>} */
const mapRest = new WeakMap();
/** Attributes that come from building outlines (filled in after the first screen). */
export const BUILDING_KEYS = ['floors', 'roof_area_sqft', 'building_footprint_sqft', 'front_yard_sqft', 'back_yard_sqft', 'side_yard_sqft', 'yard_area_sqft'];
/** Attributes that come from the optional map extras. */
export const EXTRA_KEYS = ['pool_present', 'transit_distance_m'];

/** Nationwide path: facts that come with the building outline (first group), and those that wait for the parcel (second group). */
export const NATIONAL_BUILDING_KEYS = ['floors', 'roof_area_sqft', 'building_footprint_sqft'];
export const NATIONAL_LOT_KEYS = ['lot_area_sqft', 'front_yard_sqft', 'back_yard_sqft', 'side_yard_sqft', 'yard_area_sqft'];
/** The parcel part is dropped silently if it has not arrived this long after the screen (a county service that never answers). */
export const LOT_MAX_MS = 10000;

const US_STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));
const COUNTY_SOURCE = "Los Angeles County's public services";
const NATIONAL_SOURCE = "public map services (OpenStreetMap, Overture Maps and the county's own parcel data)";
const OSM_NAME = 'OpenStreetMap contributors via Overpass API';
const title = (s) => String(s ?? '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const cityOf = (addr) => { const p = String(addr ?? '').split(',').map((x) => x.trim()); return p.length >= 3 ? p[1] : null; };
const abortError = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };

/** Resolve with the promise's value, or with `fallback` after `ms`. Never rejects. */
export function within(promise, ms, fallback = null) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), Math.max(0, ms));
    Promise.resolve(promise).then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });
}

/** True when a response body is JSON with a top-level ArcGIS `error` object (the layers answer errors with HTTP 200). @param {ArrayBuffer} buf */
function arcgisError(buf) {
  try {
    if (!buf || buf.byteLength > 65536) return false; // error bodies are small; a large body is data
    const j = JSON.parse(new TextDecoder().decode(buf));
    return Boolean(j && typeof j === 'object' && !Array.isArray(j) && j.error && typeof j.error === 'object');
  } catch { return false; }
}

/**
 * A fetch that shares one network request between every caller asking for the same thing (same method, URL and body)
 * for the rest of the page session, in memory only. A failed or non-OK answer, or an ArcGIS error body, is forgotten so a later try asks again.
 * Each caller keeps its own abort signal (its own timeout); the shared request itself stops after `hardMs`, or after the
 * `maxMs` its first caller asks for when that is longer (the slow photo service).
 * @param {(url:string, init?:any)=>Promise<any>} base
 */
export function sessionFetch(base, { hardMs = 15000 } = {}) {
  if (base && base.shared) return base;
  const cache = new Map();
  const NO_BODY = new Set([101, 204, 205, 304]);
  const shared = (url, init = {}) => {
    const method = String(init.method ?? 'GET').toUpperCase();
    const hdrs = init.headers ? Object.entries(init.headers instanceof Headers ? Object.fromEntries(init.headers) : init.headers).map(([k, v]) => `${k.toLowerCase()}:${v}`).sort().join('|') : '';
    const key = `${method} ${url} ${hdrs} ${typeof init.body === 'string' ? init.body : ''}`;
    let p = cache.get(key);
    if (!p) {
      const ctl = new AbortController();
      const { signal: _ignored, maxMs = 0, ...rest } = init;
      const t = setTimeout(() => ctl.abort(), Math.max(hardMs, Number(maxMs) || 0));
      p = Promise.resolve().then(() => base(url, { ...rest, signal: ctl.signal }))
        .then(async (res) => ({ ok: Boolean(res?.ok), status: res?.status ?? 0, body: await res.arrayBuffer(), headers: res.headers ? [...res.headers] : [] }))
        .finally(() => clearTimeout(t));
      cache.set(key, p);
      // never kept: a failed answer, nor an HTTP 200 whose JSON body is an ArcGIS error object (review #12)
      p.then((r) => { if (!r.ok || arcgisError(r.body)) cache.delete(key); }, () => cache.delete(key));
    }
    const sig = init.signal;
    return new Promise((resolve, reject) => {
      if (sig?.aborted) { reject(abortError()); return; }
      const onAbort = () => reject(abortError());
      sig?.addEventListener('abort', onAbort, { once: true });
      p.then((r) => {
        sig?.removeEventListener('abort', onAbort);
        const status = r.status >= 200 && r.status <= 599 ? r.status : 502;
        resolve(new Response(NO_BODY.has(status) ? null : r.body.slice(0), { status, headers: r.headers }));
      }, (e) => { sig?.removeEventListener('abort', onAbort); reject(e); });
    });
  };
  shared.shared = true;
  return shared;
}

/** A fetch whose requests all stop when `stop` is aborted (used to drop a branch nobody waits for any more). */
function stoppable(fetchFn, stop) {
  return (url, init = {}) => {
    if (stop.aborted) return Promise.reject(abortError());
    const ctl = new AbortController();
    const kill = () => ctl.abort();
    stop.addEventListener('abort', kill, { once: true });
    init.signal?.addEventListener('abort', kill, { once: true });
    if (init.signal?.aborted) ctl.abort();
    return fetchFn(url, { ...init, signal: ctl.signal }).finally(() => stop.removeEventListener('abort', kill));
  };
}

/** The looked-up profile, the late extras, then the owner's own values on top (owner values always win). */
export function mergeProfile(base, extra = {}, owner = {}, now = new Date().toISOString()) {
  let p = base ?? createProfile();
  for (const [k, v] of Object.entries(extra)) {
    if (!v) continue;
    if (v.tag !== 'unavailable') p = setAttribute(p, k, v);
    else if ((p.attributes[k]?.value ?? null) === null) p = { ...p, attributes: { ...p.attributes, [k]: v } }; // why there is no value; never over a value
  }
  for (const [k, o] of Object.entries(owner)) p = applyOwnerCorrection(p, k, o.value, o.at ?? now, o.unit);
  return p;
}

/** Wait for every pending part of a lookup and return the merged profile (what the page shows once settled). */
export async function settleProfile(result) {
  let base = result.profile;
  const extra = {};
  for (const r of await Promise.all((result.pending ?? []).map((x) => x.promise))) {
    if (r?.profile) base = r.profile;
    if (r?.attrs) Object.assign(extra, r.attrs);
  }
  return mergeProfile(base, extra);
}

/** State and ZIP the owner typed, if any. */
function typedPlace(typed) {
  const m = /(?:^|[\s,])([A-Za-z]{2}|California)[\s,]*(\d{5})(?:-\d{4})?\s*$/.exec(typed);
  const s = m ?? /,\s*([A-Za-z]{2}|California)\s*$/.exec(typed);
  const st = s ? (/^california$/i.test(s[1]) ? 'CA' : s[1].toUpperCase()) : null;
  return { state: st, zip: m ? m[2] : (/\b(\d{5})(?:-\d{4})?\s*$/.exec(typed) ?? [])[1] ?? null };
}
/** Why the typed address is plainly not in the county locator's area, or null. */
function outsideCounty(typed, r) {
  const t = typedPlace(typed);
  if (t.state && t.state !== 'CA') return `the address says ${t.state}, outside Los Angeles County`;
  const mz = r.components?.zip;
  if (t.zip && mz && String(mz).slice(0, 5) !== t.zip) return `the typed ZIP ${t.zip} does not match the county's ${String(mz).slice(0, 5)}`;
  return null;
}

/** Outer-ring vertices of a Polygon or MultiPolygon. */
const outerRing = (b) => (b?.type === 'MultiPolygon' ? b.coordinates.flatMap((poly) => poly[0] ?? []) : (b?.coordinates?.[0] ?? []));
/** Overpass search radius that covers the whole lot. */
function lotRadius(point, boundary) {
  const far = Math.max(0, ...outerRing(boundary).map((c) => distanceM(point, { lat: c[1], lng: c[0] })).filter(Number.isFinite));
  return Math.min(400, Math.max(40, Math.ceil(far) + 15));
}

/**
 * Overpass with one attempt per mirror: the first mirror at once, the next after MIRROR_STAGGER_MS or as soon as the
 * previous one fails; the first good answer wins and the rest are cancelled. Gives up after `capMs` in total. Never rejects.
 * A server that answered 429 or 503, or could not be reached, is not asked again until its Retry-After (or MAP_REST_MS) has passed.
 */
export function overpassCapped(point, opts, deps, { capMs = EXTRAS_CAP_MS, staggerMs = MIRROR_STAGGER_MS, endpoints: all = OVERPASS_ENDPOINTS, nowMs = Date.now } = {}) {
  const rest = mapRest.get(deps.fetch) ?? new Map();
  mapRest.set(deps.fetch, rest);
  const endpoints = all.filter((ep) => !(rest.get(ep) > nowMs()));
  if (!endpoints.length) return Promise.resolve({ ok: false, reason: 'map server resting' });
  const stop = new AbortController();
  const live = stoppable(deps.fetch, stop.signal);
  const f = async (url, init) => {
    const ep = endpoints.find((e) => String(url).startsWith(e)) ?? '';
    try {
      const res = await live(url, init);
      const after = Number(res?.headers?.get?.('retry-after'));
      if (res?.status === 429 || res?.status === 503) rest.set(ep, nowMs() + (after > 0 ? Math.min(after * 1000, 86400000) : MAP_REST_MS));
      return res;
    } catch (e) {
      if (e?.name !== 'AbortError') rest.set(ep, nowMs() + MAP_REST_MS);
      throw e;
    }
  };
  return new Promise((resolve) => {
    let settled = false, failed = 0, next = 0, timer = null;
    const finish = (v) => { if (settled) return; settled = true; clearTimeout(timer); clearTimeout(cap); stop.abort(); resolve(v); };
    const cap = setTimeout(() => finish({ ok: false, reason: 'cap' }), capMs);
    const launch = () => {
      if (settled || next >= endpoints.length) return;
      const ep = endpoints[next++];
      clearTimeout(timer);
      if (next < endpoints.length) timer = setTimeout(launch, staggerMs);
      overpassNear(point, opts, { ...deps, fetch: f, overpassEndpoints: [ep], timeoutMs: capMs }).then((r) => {
        if (r.ok) finish(r);
        else if (++failed >= endpoints.length) finish(r);
        else launch();
      }, () => { if (++failed >= endpoints.length) finish({ ok: false, reason: 'error' }); else launch(); });
    };
    launch();
  });
}

const osmMeta = (osm, confidence, extra = {}) => ({ tag: 'estimated', source: OSM_NAME, sourceUrl: osm?.source?.url, license: 'ODbL 1.0', retrievedAt: osm?.retrievedAt, confidence, ...extra,
  note: `© OpenStreetMap contributors (ODbL 1.0). ${extra.note ?? ''}`.trim() });

/** The map did not answer: pool and transit are said to be unchecked, never left out without a word. */
const extrasUnchecked = () => Object.fromEntries(EXTRA_KEYS.map((k) => [k, unavailable(NOT_CHECKED, OSM_NAME)]));

/** Pool and transit stop from one Overpass answer, as the older path records them. Only values that were found. */
async function poolAndTransit(osm, point, boundary, deps) {
  const attrs = {};
  const pl = await poolNear(point, deps, { osm, parcel: boundary });
  if (pl?.ok && boundary && pl.pools.length) attrs.pool_present = sourced(true, osmMeta(osm, CONFIDENCE.osmPool, { method: 'OSM swimming_pool feature on the parcel', note: 'A mapped pool; the owner should confirm.' }));
  const tr = await transitNear(point, deps, { osm });
  if (tr?.ok && tr.nearest) attrs.transit_distance_m = sourced(Math.round(tr.nearest.distanceM), osmMeta(osm, CONFIDENCE.transit, { unit: 'm', method: `straight-line distance to the nearest mapped ${tr.nearest.kind.replace('_', ' ')}${tr.nearest.name ? ' (' + tr.nearest.name + ')' : ''}`, note: 'Not walking distance; OSM may be incomplete.' }));
  return attrs;
}

/**
 * Pool from the LA County Assessor use code of a single-family home (01xx): a last digit of 1 or 3 is a home with a pool (the
 * rule core/spaces.js uses). Every other digit, 0 included, means the code does not say: never "no pool" from the code.
 */
export function poolFromRecord(profile, now) {
  const at = profile?.attributes ?? {};
  const code = String(at.use_code?.value ?? '');
  if (at.jurisdiction?.value?.countyFips !== '06037' || at.property_type?.value !== 'single_family' || !/^01.[13]$/.test(code)) return null;
  return sourced(true, { tag: 'estimated', source: 'LA County Assessor use code', confidence: 0.8, retrievedAt: at.use_code.retrievedAt ?? now,
    method: `assessor use code ${code}: a home with a pool`, note: 'From the county record, which can be out of date; change it if it is wrong.' });
}

/**
 * Pool and transit stop: the official sources, with Overpass (`askMap`) as the fallback for what they cannot answer. All
 * requests start at once and share one deadline; the map answer is waited for only when it is needed.
 * `recordsP` resolves to {profile, boundary} once the county record is in; no request waits for it.
 */
async function mapExtras({ point, state, recordsP, askMap, ctx }) {
  const timeoutMs = Math.min(ctx.stopsTimeoutMs ?? STOPS_TIMEOUT_MS, ctx.extrasCapMs ?? EXTRAS_CAP_MS);
  const stopP = state === 'CA' ? nearestStateStop(point, { fetch: ctx.fetch, now: ctx.now, timeoutMs }) : Promise.resolve({ ok: false });
  const mapP = askMap();
  const [{ profile, boundary }, stop] = await Promise.all([recordsP, stopP]);
  const pool = poolFromRecord(profile, ctx.now);
  let attrs = {};
  if (!pool || !stop.ok) {
    const osm = await mapP;
    attrs = osm.ok ? await poolAndTransit(osm, point, boundary, { fetch: ctx.fetch, now: ctx.now }) : extrasUnchecked();
  }
  if (pool) attrs.pool_present = pool;
  if (stop.ok) {
    const n = stop.nearest;
    attrs.transit_distance_m = n
      ? sourced(Math.round(n.distanceM), { tag: 'estimated', source: STOPS_NAME, sourceUrl: STOPS_URL, retrievedAt: stop.retrievedAt, confidence: 0.8, unit: 'm',
        method: `straight-line distance to the nearest published stop${n.name ? ` (${n.name}${n.agency ? ', ' + n.agency : ''})` : ''}`, note: 'Not walking distance. Service frequency is not considered.' })
      : unavailable(`no transit stop published within ${stop.radiusM} m`, STOPS_NAME);
  }
  return attrs;
}

/** The county assembler's output -> the estimator's profile (same additions as before: city, total open ground). */
export function countyProfile(pj, now) {
  let profile = toSourcedProfile(pj);
  const strip = (k) => { const { [k]: _a, ...attributes } = profile.attributes; const { [k]: _h, ...history } = profile.history; profile = { attributes, history }; };
  strip('place_id'); // only a Google Places key could fill it; it is not shown
  const city = cityOf(pj.address);
  const jur = profile.attributes.jurisdiction;
  if (city && jur?.value) profile = setAttribute(profile, 'jurisdiction', sourced({ ...jur.value, country: 'US', city: title(city) }, { tag: 'measured', source: jur.source, confidence: jur.confidence, retrievedAt: jur.retrievedAt,
    method: jur.value.countyFips === '06037' ? 'parcel in the LA County assessor layer; city from the county locator' : 'county of the map location; city from the address' }));
  const boundary = pj.details?.parcel_boundary;
  const buildings = pj.details?.buildings ?? [];
  const lot = profile.attributes.lot_area_sqft;
  const yardTotal = profile.attributes.yard_area_sqft;
  // never from outlines the lookup flagged as incomplete or failed (review #8): no "open ground" either, until the owner corrects them
  if (boundary && !pj.geometry?.outlinesWhy && (!yardTotal || yardTotal.value === null) && buildings.length && lot && lot.value !== null) {
    const y = yardAreaSqft(boundary, buildings, lot.value);
    profile = setAttribute(profile, 'yard_area_sqft', sourced(Math.round(y.yardSqft), { tag: 'estimated', source: 'Everyspace: lot area minus building outlines', confidence: CONFIDENCE.yard, retrievedAt: now, unit: 'sqft',
      method: 'lot area minus the LARIAC building outlines on the parcel, floored at 0', note: 'Includes driveways, pools and any structure the outlines lack.' }));
  }
  return profile;
}

/**
 * The photo part: the finished result once the photo has been read, or null when there is no photo or nothing new. `shownP` is the result
 * already handed to the page. It starts only after that one is in, so a page never gets the older of the two last.
 * @param {Promise<any>} shownP @param {Promise<any>} finalP @param {(pj:any)=>any} asPart @param {any} ctx
 */
function photoPart(shownP, finalP, asPart, ctx) {
  const got = within(finalP, ctx.photoMs ?? PHOTO_MAX_MS, null);
  return Promise.all([shownP, got]).then(([shown, full]) => (full && full !== shown && full.geometry?.image ? asPart(full) : null)).catch(() => null);
}

/** The lookup query with the owner's answers (unit, what they own, roof type) on it. A bare address stays a bare string when there are none. */
const withOpts = (q, opts) => (opts && Object.keys(opts).length ? { ...(typeof q === 'string' ? { address: q } : q), ...opts } : q);

/** A registry view without building-outline and street providers: the records-only first pass. */
function recordsOnly(registry) {
  return { ...registry, providersFor: (kind, opts) => (kind === 'footprint' || kind === 'street' ? { providers: [], skipped: [] } : registry.providersFor(kind, opts)) };
}

/**
 * @param {string} typed what the owner typed
 * @param {{fetch:(u:string,i?:any)=>Promise<any>, now:string, confirmedAddress?:string, onStage?:(s:string)=>void,
 *   mainMs?:number, buildingsMs?:number, extrasCapMs?:number, timeoutMs?:number}} ctx
 */
export async function runCountyPath(typed, ctx) {
  const fetchShared = sessionFetch(ctx.fetch);
  const stage = (s) => { try { ctx.onStage?.(s); } catch { /* display only */ } };
  const timeoutMs = ctx.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const started = Date.now();
  const mainLeft = () => (ctx.mainMs ?? COUNTY_MAIN_MS) - (Date.now() - started);
  const stopAll = new AbortController();
  const f = stoppable(fetchShared, stopAll.signal);
  const deps = { fetch: f, now: ctx.now, timeoutMs };
  const registry = createBrowserRegistry();
  const giveUp = (why) => { stopAll.abort(); return { kind: 'fallback', why }; };

  stage('address');
  let query = typed;
  /** The nationwide path (see the header); null when it cannot place the address, so the caller falls back as before. */
  const nationwide = (how) => runNationwide(typed, ctx, { how, f, deps, stopAll, stage, timeoutMs, mainLeft, giveUp });
  if (!ctx.resolved && !ctx.confirmedAddress && ctx.picked && Number.isFinite(ctx.picked.lat) && Number.isFinite(ctx.picked.lng)) return (await nationwide({ picked: ctx.picked })) ?? giveUp('the suggestion could not be used');
  const typedSt = typedPlace(typed).state;
  if (!ctx.resolved && !ctx.confirmedAddress && typedSt && typedSt !== 'CA' && US_STATES.has(typedSt)) return (await nationwide({ geocode: true })) ?? giveUp(`the address says ${typedSt}, outside Los Angeles County`);
  // a property already resolved by the shared identity (core/property-identity.js): no locator, no guessing. The point is inside the parcel
  // and the parcel number opens exactly that parcel in the assessor layer.
  const R = ctx.resolved ?? null;
  if (R) query = { address: typed, lat: R.lat, lng: R.lng, pointPrecision: 'rooftop', pointSource: 'LA County assessor parcel outline', pointMethod: 'a point inside the parcel outline (property identity)',
    jurisdiction: { state: 'CA', countyFips: '06037', county: 'Los Angeles County' } };
  else if (ctx.confirmedAddress) query = ctx.confirmedAddress;
  else {
    const loc = registry.get('la-cams-address');
    if (!loc) return giveUp('no county locator');
    const r = await within(loc.resolve(typed, deps), mainLeft(), { ok: false, code: 'timeout', reason: 'timeout' });
    if (!r.ok) {
      // not in the county's address list: a place elsewhere in California (or an address without a state) may still be located by OpenStreetMap
      const elsewhere = r.code === 'no_match' && (!typedSt || US_STATES.has(typedSt)) ? await nationwide({ geocode: true, onlyOutsideLA: true }) : null;
      return elsewhere ?? giveUp(`the county address locator ${r.code === 'no_match' ? 'found no match' : 'could not answer'} (${r.reason})`);
    }
    const out = outsideCounty(typed, r);
    if (out) return ((!typedSt || US_STATES.has(typedSt)) ? await nationwide({ geocode: true, onlyOutsideLA: true }) : null) ?? giveUp(out);
    const mm = addressMismatch(typed, r.address);
    if (mm || r.note) { stopAll.abort(); return { kind: 'confirm', matchedAddress: r.address, reason: mm ?? r.note }; }
  }

  // Records and building outlines start together; both share the same requests (the locator answer is reused, the parcel
  // request is made once), so the records-only pass returns as soon as the parcel is in and the full pass continues to
  // the building outlines.
  stage('records');
  const pctx = (reg) => ({ registry: reg, fetch: f, now: ctx.now, keys: {}, splitYard: browserSplitYard(splitYard), timeoutMs, aerialTimeoutMs: PHOTO_REQUEST_MS });
  // a parcel number handed over with the address (?parcel=): the assessor opens exactly that parcel (core/providers/la-assessor.js)
  const qo = R ? { ...(ctx.queryOpts ?? {}), apn: R.parcelId } : ctx.parcel ? { ...(ctx.queryOpts ?? {}), apn: ctx.parcel } : ctx.queryOpts;
  // the whole of a condominium complex: the rules city comes from one of its own unit records (they share the lot and the city); no key
  // without the identity: the tax-rate city of the record read here, else the local rules are not known (never the postal city; review #8).
  // Unit records of a complex that disagree on their city (ctx.rulesDisagree): not known either.
  const rulesOnly = (/** @type {any} */ p, /** @type {any} */ pj) => withRulesJurisdiction(p, { rulesFrom: ctx.rulesFrom ?? null, record: ctx.rulesDisagree ? null : pj?.details?.parcel?.raw ?? null, now: ctx.now });
  const asProfile = (pj) => (R ? withIdentity(countyProfile(pj, ctx.now), R, ctx.now) : rulesOnly(countyProfile(pj, ctx.now), pj));
  const pRecords = buildPropertyProfile(withOpts(query, qo), pctx(recordsOnly(registry)));
  // the outlines and the yard are handed over as soon as they are measured ('measured'); the photo follows on its own
  /** @type {(pj:any)=>void} */ let onMeasured = () => {};
  const measuredP = new Promise((res) => { onMeasured = res; });
  const pFull = buildPropertyProfile(withOpts(query, qo), { ...pctx(registry), onPartial: (r, { stage: st }) => { if (st === 'measured') onMeasured(r); } });
  pFull.then(onMeasured, () => onMeasured(null));
  const pj = await within(pRecords, mainLeft(), null);
  if (!pj) return giveUp('the county lookup took too long');
  const ask = unitRequest(pj);
  if (ask) { stopAll.abort(); return { kind: 'unit', ...ask, matchedAddress: pj.fields?.address?.value ?? query }; }
  const fl = pj.fields ?? {};
  if (!fl.address || fl.address.value === null) return giveUp('the county address locator gave no result');
  // the whole of a condominium complex (the owner said they own the whole building) has no single parcel number: each unit has its own;
  // its record is the unit records added up (core/providers/la-assessor.js wholeBuildingFields), on the shared lot (defect D7: this used to
  // give up and fall to the older lookup, which opened one unit as if it were the building)
  const wholeComplex = ctx.queryOpts?.ownsWholeBuilding === true && pj.details?.parcel_boundary && typeof fl.units?.value === 'number' && fl.units.value >= 2;
  if (!pj.details?.parcel_boundary || ((!fl.apn || fl.apn.value === null) && !wholeComplex)) return giveUp('the county assessor has no matching parcel');

  const profile = asProfile(pj);
  const boundary = pj.details.parcel_boundary;
  const point = profile.attributes.location?.value ?? null;

  stage('buildings');
  const buildingKeys = BUILDING_KEYS.filter((k) => !(profile.attributes[k] && profile.attributes[k].value !== null));
  const asPart = (full) => ({ profile: asProfile(full), geometry: full?.geometry ?? null });
  const shownP = within(measuredP, ctx.buildingsMs ?? BUILDINGS_MAX_MS, null);
  const buildingsDone = within(shownP.then((full) => (full ? asPart(full) : null)), (ctx.buildingsMs ?? BUILDINGS_MAX_MS) + 50, null)
    .then((v) => { if (!v) stopAll.abort(); return v; });
  const photoDone = photoPart(shownP, pFull, asPart, ctx).then((v) => { stopAll.abort(); return v; });
  const extrasDone = point
    ? mapExtras({ point, state: profile.attributes.jurisdiction?.value?.state, recordsP: Promise.resolve({ profile, boundary }), ctx,
      askMap: () => overpassCapped(point, { buildingRadiusM: lotRadius(point, boundary) }, { fetch: ctx.fetch, now: ctx.now }, { capMs: ctx.extrasCapMs ?? EXTRAS_CAP_MS }) })
      .then((attrs) => ({ attrs })).catch(() => ({ attrs: extrasUnchecked() }))
    : Promise.resolve(null);
  return {
    kind: 'ok', profile, summary: `used ${COUNTY_SOURCE}`,
    // the assessor's own situs address of the parcel opened (checked against the typed address when a parcel number was handed over)
    parcelSitus: pj.details?.parcel?.situs ?? null,
    pending: [{ keys: buildingKeys, part: 'buildings', promise: buildingsDone }, { keys: EXTRA_KEYS, part: 'extras', promise: extrasDone }, { keys: [], part: 'photo', promise: photoDone }],
  };
}

/**
 * The nationwide path: one assembler run (core/property-profile.js) whose partial results feed the page group by group.
 * First screen: as soon as the address is located and the county is known (a few hundred ms). Then the building outline group (floors, roof,
 * footprint) and, last, the parcel group (lot size and the yard split). Returns null when the address cannot be located or is in Los Angeles
 * County (the classic path above serves that), so the caller falls back as before.
 * @param {string} typed @param {any} ctx @param {any} env
 */
async function runNationwide(typed, ctx, env) {
  const { how, f, stopAll, stage, timeoutMs, mainLeft } = env;
  /** @type {any} */ let query;
  if (how.picked) {
    // a suggestion the owner chose already carries its point: no geocoder is asked
    query = { address: how.picked.text, lat: how.picked.lat, lng: how.picked.lng, pointPrecision: how.picked.precision ?? 'rooftop', pointSource: 'Photon address search (OpenStreetMap contributors)', pointMethod: 'coordinates of the address suggestion you chose' };
  } else {
    const prev = ctx.nominatimLimiter?.lastAt ?? null;
    const g = await within(geocode(typed, { fetch: f, now: ctx.now, geocoders: BROWSER_GEOCODERS, nominatimLimiter: ctx.nominatimLimiter, timeoutMs }), mainLeft(), { ok: false, reason: 'timeout' });
    if (!g.ok || g.mismatch) return null; // a different place or no answer: the older path asks the owner or tries again
    if (how.onlyOutsideLA && (!g.jurisdiction?.county || /los angeles/i.test(g.jurisdiction.county))) {
      if (ctx.nominatimLimiter) ctx.nominatimLimiter.lastAt = prev; // the older path repeats this very request; it is answered from memory, so it need not wait a second
      return null;
    }
    query = { address: g.matchedAddress, lat: g.lat, lng: g.lng, pointPrecision: /^\d/.test(g.matchedAddress) ? 'rooftop' : 'street', pointSource: 'OpenStreetMap Nominatim', pointMethod: 'geocoded from the typed address' };
  }
  // a parcel number handed over (?parcel=) rides on the query here too: the LA County assessor opens exactly that parcel
  query = withOpts(query, ctx.parcel ? { ...(ctx.queryOpts ?? {}), apn: ctx.parcel } : ctx.queryOpts);
  const point = { lat: query.lat, lng: query.lng };
  setSuggestionBias(point);
  stage('address');
  const gate = () => { let ok; const p = new Promise((r) => { ok = r; }); return [p, ok]; };
  const [firstP, onFirst] = gate(), [buildingsP, onBuildings] = gate(), [finalP, onFinal] = gate();
  const registry = createBrowserRegistry({ tryUnverifiedParcelServices: true });
  const build = buildPropertyProfile(query, { registry, fetch: f, now: ctx.now, keys: {}, splitYard: browserSplitYard(splitYard), timeoutMs, aerialTimeoutMs: PHOTO_REQUEST_MS, countyCache: ctx.countyCache ?? new Map(),
    onPartial: (r, { stage: st }) => {
      if (st === 'address') stage('records'); else if (st === 'records') stage('buildings');
      onFirst(r);
      if (st !== 'address' && st !== 'records') onBuildings(r);
      if (st === 'measured' || st === 'final') onFinal(r); // all but the photo is in
    } });
  build.then((r) => { onFirst(r); onBuildings(r); onFinal(r); }, () => { onFirst(null); onBuildings(null); onFinal(null); });
  const first = await within(firstP, mainLeft(), null);
  const ask = unitRequest(first);
  if (ask) { stopAll.abort(); return { kind: 'unit', ...ask, matchedAddress: query.address }; }
  if (!first || !first.fields?.address || first.fields.address.value === null) { stopAll.abort(); return null; }
  // the rules place: the tax-rate city of the record read here, when there is one; else not known (never the postal city; review #8)
  const profile = withRulesJurisdiction(countyProfile(first, ctx.now), { record: first.details?.parcel?.raw ?? null, now: ctx.now });
  if (first.details?.county?.countyFips === '06037' && !how.picked) { stopAll.abort(); return null; } // Los Angeles County: the classic path has the richer records
  const unfilled = (keys) => keys.filter((k) => !(profile.attributes[k] && profile.attributes[k].value !== null));
  const asProfile = (pj) => (pj ? { profile: withRulesJurisdiction(countyProfile(pj, ctx.now), { record: pj.details?.parcel?.raw ?? null, now: ctx.now }), geometry: pj.geometry ?? null } : null); // geometry: the measured outlines, for the satellite view
  const buildingsDone = within(buildingsP.then(asProfile), ctx.buildingsMs ?? BUILDINGS_MAX_MS, null);
  const lotDone = within(finalP.then(asProfile), ctx.lotMs ?? LOT_MAX_MS, null).then((v) => { if (!v) stopAll.abort(); return v; });
  const photoDone = photoPart(within(finalP, ctx.lotMs ?? LOT_MAX_MS, null), build, asProfile, ctx).then((v) => { stopAll.abort(); return v; });
  const recordsP = within(finalP, ctx.lotMs ?? LOT_MAX_MS, null).then((pj) => ({ profile: pj ? countyProfile(pj, ctx.now) : profile, boundary: pj?.details?.parcel_boundary ?? null }));
  const extrasDone = mapExtras({ point, state: first.details?.county?.state ?? profile.attributes.jurisdiction?.value?.state, recordsP, ctx,
    askMap: () => overpassCapped(point, { buildingRadiusM: 60 }, { fetch: ctx.fetch, now: ctx.now }, { capMs: ctx.extrasCapMs ?? EXTRAS_CAP_MS }) })
    .then((attrs) => ({ attrs })).catch(() => ({ attrs: extrasUnchecked() }));
  return {
    kind: 'ok', profile, summary: `used ${NATIONAL_SOURCE}`,
    parcelSitus: first.details?.parcel?.situs ?? null,
    pending: [{ keys: unfilled(NATIONAL_BUILDING_KEYS), part: 'buildings', promise: buildingsDone }, { keys: unfilled(NATIONAL_LOT_KEYS), part: 'lot', promise: lotDone }, { keys: EXTRA_KEYS, part: 'extras', promise: extrasDone }, { keys: [], part: 'photo', promise: photoDone }],
  };
}

/**
 * The older path: OpenStreetMap Nominatim, then the county's parcel service (core/parcel.js resolveAddress), without its
 * built-in Overpass step; building outlines, pool and transit then come from one capped Overpass request as `pending`.
 * @param {string} address
 * @param {{fetch:Function, now:string, nominatimLimiter?:any, confirmMatchedAddress?:boolean, parcelApn?:string, timeoutMs?:number, extrasCapMs?:number, onStage?:(s:string)=>void}} ctx
 */
export async function runOlderPath(address, ctx) {
  const f = sessionFetch(ctx.fetch);
  const stage = (s) => { try { ctx.onStage?.(s); } catch { /* display only */ } };
  const res = await resolveAddress(address, {
    fetch: f, now: ctx.now, geocoders: BROWSER_GEOCODERS, nowMs: () => Date.now(), nominatimLimiter: ctx.nominatimLimiter, overpassEndpoints: [],
    timeoutMs: ctx.timeoutMs ?? REQUEST_TIMEOUT_MS, ...(ctx.confirmMatchedAddress ? { confirmMatchedAddress: true } : {}), ...(ctx.parcelApn ? { parcelApn: ctx.parcelApn } : {}),
  });
  if (res.needsConfirmation) return { kind: 'confirm', matchedAddress: res.matchedAddress, profile: res.profile };
  if (!res.ok && res.candidates?.length) return { kind: 'candidates', candidates: res.candidates, profile: res.profile };
  if (!res.ok) return { kind: 'none', profile: res.profile ?? createProfile(), pending: [] };
  stage('buildings');
  // the rules place is the assessor record's tax-rate city, never the geocoder's postal city (core/parcel.js resolveAddress; review #8)
  const profile = res.profile;
  const point = profile.attributes.location?.value ?? null;
  const boundary = profile.attributes.parcel_boundary?.value ?? null;
  const deps = { fetch: ctx.fetch, now: ctx.now };
  const keys = ['building_footprint_sqft', 'yard_area_sqft', ...EXTRA_KEYS];
  // the map is also needed here for the building outlines, so it is asked once, whatever the official sources answer
  const mapP = point ? overpassCapped(point, { buildingRadiusM: boundary ? lotRadius(point, boundary) : 60 }, deps, { capMs: ctx.extrasCapMs ?? EXTRAS_CAP_MS }) : null;
  const later = point ? mapExtras({ point, state: profile.attributes.jurisdiction?.value?.state, recordsP: Promise.resolve({ profile, boundary }), ctx, askMap: () => mapP }).then(async (attrs) => {
    const osm = await mapP;
    if (!osm.ok) return { attrs };
    const b = await buildingsNear(point, deps, { osm });
    const onParcel = b?.ok && boundary ? b.buildings.filter((x) => pointInPolygon(x.centroid, boundary)) : [];
    if (onParcel.length) {
      const rows = onParcel.map((x) => ({ footprintSqft: Math.round(x.footprintSqft), polygon: x.polygon }));
      attrs.buildings = sourced(rows, osmMeta(osm, CONFIDENCE.osmBuildings, { method: 'OSM building outlines whose centroid lies on the parcel', note: 'OSM may be incomplete.' }));
      attrs.building_footprint_sqft = sourced(rows.reduce((s, r) => s + r.footprintSqft, 0), osmMeta(osm, CONFIDENCE.osmBuildings, { unit: 'sqft', method: 'sum of OSM building polygon areas on the parcel', note: 'OSM may be incomplete.' }));
      const lot = profile.attributes.lot_area_sqft;
      if (lot && lot.value !== null) {
        const y = yardAreaSqft(boundary, onParcel, lot.value);
        attrs.yard_area_sqft = sourced(Math.round(y.yardSqft), osmMeta(osm, CONFIDENCE.yard, { unit: 'sqft', method: 'lot area minus OSM building footprints on the parcel, floored at 0', note: 'Includes driveways, pools and any structure OSM lacks.' }));
      }
    }
    return { attrs };
  }).catch(() => null) : Promise.resolve(null);
  return { kind: 'ok', profile, pending: [{ keys, part: 'extras', promise: later }] };
}
