// @ts-check
// Source health monitor: asks each registry source a small question through the data kit and says whether the answer can
// be trusted. Read only. A source that needs a key is reported, never worked around. See docs/source-health.md.
import { createHash } from 'node:crypto';
import { arcgisError, checkCoordinate, dedupe, detectDrift, validateValues } from '../datakit/index.js';
import { PROFILES, READERS } from './profiles.js';

export const STATUSES = ['working', 'degraded', 'stale', 'restricted', 'unavailable'];

/** What the app should tell a user. Plain words; {name} is the source. */
export const USER_TEXT = {
  working: '{name}: this information is loading normally.',
  degraded: '{name}: some of this information may be wrong or missing right now. Please double-check it.',
  stale: '{name}: this information may be out of date.',
  restricted: '{name}: we cannot show this yet. It needs special access that we do not have.',
  unavailable: '{name}: we cannot get this information right now. Please try again later.',
};

/** Days after which data is old, by the registry's update_frequency. null = the source promises nothing to measure against. */
export function staleAfterDays(/** @type {string} */ frequency) {
  const f = String(frequency ?? '').toLowerCase();
  if (/business day|daily/.test(f)) return 10;
  if (/weekly|operational/.test(f)) return 30;
  if (/monthly/.test(f)) return 75;
  if (/every 2-3 years/.test(f)) return 4 * 365;
  if (/yearly|annual/.test(f)) return 800; // yearly releases describe the year before
  if (/irregular|periodic/.test(f)) return 400;
  return null; // static, rare, unknown
}

const DAY = 24 * 3600 * 1000;

/** A date from an epoch number, ISO text or a "2026-11-18.0" release name; null when unreadable. */
export function toMs(/** @type {any} */ v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}\.\d+$/.test(v) ? v.slice(0, 10) : v);
  return Number.isNaN(t) ? null : t;
}

/** Visible text of an HTML page, so that markup, scripts and nonces do not count as a change. */
export function termsText(/** @type {string} */ html) {
  const page = String(html);
  // the page's own content where it is marked: menus and footers change often and say nothing about the terms
  const body = page.match(/<main\b[\s\S]*<\/main\s*>/i)?.[0] ?? page;
  return body.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ').trim();
}
export const hashText = (/** @type {string} */ t) => createHash('sha256').update(t).digest('hex');
/** Below this, a page is an empty shell filled by scripts: hashing it would prove nothing. */
const MIN_TERMS_CHARS = 400;

/**
 * Compare a terms page with the stored hash. A first sighting is recorded; a change is a warning and the stored hash stays.
 * @param {any} client @param {any} source @param {Record<string,{sha256:string, first_seen:string}>} stored mutated only for new URLs
 */
export async function checkTerms(client, source, stored, /** @type {number} */ nowMs) {
  const url = source.license_url;
  if (!url) return { state: 'no_url', warning: null };
  // a code repository page changes with every commit: it is not a terms page
  if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/?$/.test(url)) return { state: 'not_a_terms_page', warning: 'terms: the registry links to a code repository, not a terms page; not watched' };
  const res = await client.fetchText(url, { sourceId: `terms:${source.id}`, headers: { 'Accept-Language': 'en' } });
  if (!res.ok) return { state: 'unreadable', warning: `terms page not read (${res.error.message})` };
  const text = termsText(res.data);
  if (text.length < MIN_TERMS_CHARS) return { state: 'unreadable', warning: 'terms page has no readable text without scripts; not watched' };
  const sha256 = hashText(text);
  const old = stored[url];
  if (!old) { stored[url] = { sha256, first_seen: new Date(nowMs).toISOString().slice(0, 10) }; return { state: 'recorded', warning: null }; }
  if (old.sha256 === sha256) return { state: 'unchanged', warning: null };
  return { state: 'changed', warning: `the licence/terms page changed since ${old.first_seen}: a person must read it (${url})` };
}

/** query_example as base URL plus params, so that params can be replaced. */
function splitExample(/** @type {string} */ example) {
  const u = new URL(example);
  return { url: `${u.origin}${u.pathname}`, params: Object.fromEntries(u.searchParams) };
}

/** The requests to make, at most two: [{url, params, bbox, kind:'sample'|'place'|'example'}]. */
export function planRequests(/** @type {any} */ source, /** @type {any} */ profile, /** @type {any[]} */ services = []) {
  if (profile.sampleServices) {
    const usable = services.filter((s) => s.fields?.apn && !s.caveat);
    const picked = [usable[0], usable[Math.floor(usable.length / 2)]].filter((s, i, a) => s && a.indexOf(s) === i);
    return { requests: picked.map((s) => ({ url: s.url, params: { where: '1=1', outFields: s.fields.apn, returnGeometry: false, resultRecordCount: 1, f: 'json' }, kind: 'place', label: s.id })), example: null };
  }
  const base = splitExample(source.query_example);
  const params = { ...base.params, ...profile.sample };
  // ask for the registry's fields only: never "*", some tables hold names and phone numbers
  const names = profile.fieldList ? (source.fields ?? []).map((/** @type {any} */ f) => f.name) : [];
  if (names.length) params[profile.reader === 'socrata' ? '$select' : 'outFields'] = names.join(',');
  const requests = (profile.places ?? [null]).map((/** @type {any} */ p) => {
    const q = { ...params, ...p?.params };
    if (p?.params?.where && profile.sample?.where) q.where = profile.sample.where;
    return { url: base.url, params: q, bbox: p?.bbox ?? profile.bbox ?? null, kind: p ? 'place' : 'sample', requested: names };
  });
  return { requests, example: { url: base.url, params: base.params, bbox: null, kind: 'example', requested: [] } };
}

/** Quality checks on one answer. @returns {{problems:string[], latest:number|null}} */
export function checkAnswer(/** @type {any} */ source, /** @type {any} */ profile, /** @type {any} */ req, /** @type {any} */ data, /** @type {any[]} */ rows, /** @type {number} */ nowMs) {
  /** @type {string[]} */ const problems = [];
  // format: compare with the registry, only for the fields asked for
  if (req.requested?.length && rows.length) {
    const fields = Array.isArray(data?.fields) ? data.fields : null;
    for (const w of detectDrift({ expected: source.fields, fields, rows, requested: req.requested, sourceId: source.id })) problems.push(`changed format: ${w.replace(/^schema drift in [^:]+: /, '')}`);
  }
  // coordinates, wherever the records carry a latitude / longitude pair
  let bad = 0;
  for (const r of rows) {
    const lat = r.lat ?? r.Lat ?? r.Latitude, lon = r.lon ?? r.Lon ?? r.Longitude;
    if (lat === undefined && lon === undefined) continue;
    if ((lat === null || lat === '') && (lon === null || lon === '')) continue;
    if (!checkCoordinate({ lat, lon }, req.bbox ?? null).ok) bad++;
  }
  if (bad) problems.push(`impossible coordinates in ${bad} of ${rows.length} sample rows`);
  // duplicates: the same record twice, or the same id twice
  const same = dedupe(rows, (r) => JSON.stringify(r)).removed;
  const sameId = profile.idField ? dedupe(rows, (r) => (r[profile.idField] ? String(r[profile.idField]) : null)).removed : 0;
  if (Math.max(same, sameId)) problems.push(`duplicates: ${Math.max(same, sameId)} repeated rows in a sample of ${rows.length}`);
  // units: values outside what is physically believable
  if (profile.ranges) {
    const cleaned = rows.map((r) => {
      const c = { ...r };
      for (const f of profile.zeroIsMissing ?? []) if (Number(c[f]) === 0) c[f] = null;
      for (const f of profile.textMeansMissing ?? []) if (typeof c[f] === 'string' && !/\d/.test(c[f])) c[f] = null;
      return c;
    });
    const count = new Map();
    for (const i of validateValues(cleaned, profile.ranges).issues) count.set(i.field, (count.get(i.field) ?? 0) + 1);
    for (const [f, n] of count) problems.push(`wrong units or values: ${n} of ${rows.length} rows have an unbelievable ${f}`);
  }
  // money: dollar amounts written as numbers or text such as "$1.00 - $3.00"
  for (const [f, { min, max }] of Object.entries(/** @type {Record<string,{min:number,max:number}>} */ (profile.money ?? {}))) {
    const n = rows.filter((r) => {
      const s = String(r[f] ?? '').replace(/,/g, '');
      // a minus sign before an amount, but not the dash of a range ("$1 - $3")
      if (/^\s*-\s*\$?\s*\.?\d|\$\s*-\s*\.?\d/.test(s)) return true;
      return (s.match(/\d*\.?\d+/g) ?? []).map(Number).some((v) => v < min || v > max);
    }).length;
    if (n) problems.push(`impossible money value in ${f}: ${n} of ${rows.length} rows`);
  }
  // newest date in the answer
  let latest = null;
  if (profile.date) {
    const values = profile.date.field ? rows.map((r) => r[profile.date.field]) : [profile.date.from(data)];
    const times = values.map(toMs).filter((t) => t !== null);
    const past = /** @type {number[]} */ (times).filter((t) => t <= nowMs + 2 * DAY);
    if (past.length < times.length) problems.push(`impossible date: ${times.length - past.length} dates in the future`);
    if (past.length) latest = Math.max(...past);
    else if (rows.length && !times.length) problems.push('changed format: no readable date in the answer');
  }
  return { problems, latest };
}

/**
 * Check one source. Never throws. At most 2 data requests (the terms page is separate, see checkTerms).
 * @param {{client:any, source:any, now?:()=>number, services?:any[], profile?:any, termsHashes?:Record<string,any>}} a
 */
export async function checkSource({ client, source, now = Date.now, services = [], profile = PROFILES[source.id], termsHashes }) {
  const nowMs = now();
  const out = (/** @type {string} */ status, /** @type {string[]} */ reasons, /** @type {any} */ extra = {}) => ({
    id: source.id, name: source.name ?? source.id, status, checked_at: new Date(nowMs).toISOString(), reason: reasons.join('; '),
    user_message: USER_TEXT[/** @type {keyof typeof USER_TEXT} */ (status)].replace('{name}', source.name ?? source.id),
    attribution: source.attribution_text || null, latest_data: null, requests: 0, warnings: [], terms: 'not_checked', ...extra,
  });
  try {
    const attribution = String(source.attribution_text ?? '').trim() ? [] : ['missing attribution text in the registry'];
    const terms = termsHashes ? await checkTerms(client, source, termsHashes, nowMs) : { state: 'not_checked', warning: null };
    const extra = { terms: terms.state, warnings: terms.warning ? [terms.warning] : [] };
    if (source.status === 'requires_key') return out('restricted', ['needs a key; not queried', ...attribution], extra);

    const used = profile ?? { reader: null };
    const plan = used.sampleServices || /^https?:/.test(source.query_example ?? '') ? planRequests(source, used, services) : { requests: [], example: null };
    if (!plan.requests.length) return out('unavailable', ['no runnable query for this source; not checked'], extra);
    const read = used.reader ? READERS[/** @type {keyof typeof READERS} */ (used.reader)] : (/** @type {any} */ j) => (Array.isArray(j) ? j : j ? [j] : null);
    const ask = async (/** @type {any} */ req) => {
      const res = await client.fetchJson(req.url, { params: req.params, sourceId: source.id, check: arcgisError });
      if (!res.ok) return { req, error: res.error };
      const rows = read(res.data);
      if (!rows) return { req, error: { code: 'changed_format', message: 'the answer no longer has the expected shape' } };
      return { req, res, rows };
    };
    /** @type {any[]} */ const answers = [await ask(plan.requests[0])];
    // a rejected detailed query (a renamed field, a changed filter): spend the second request on the registry's plain example
    const rejected = ['service_error', 'http_error', 'not_found'].includes(answers[0].error?.code);
    const second = answers[0].error && plan.example && (rejected || plan.requests.length === 1) ? plan.example : plan.requests[1];
    if (second && !['auth', 'rate_limited'].includes(answers[0].error?.code)) answers.push(await ask(second));
    extra.requests = answers.length;

    const good = answers.filter((a) => !a.error);
    const failed = answers.filter((a) => a.error);
    if (failed.some((a) => a.error.code === 'auth')) return out('restricted', ['the service refused access (login, key or block); not worked around', ...attribution], extra);
    const say = (/** @type {any} */ a) => `${a.req.label ? `${a.req.label}: ` : ''}${a.error.code === 'changed_format' || a.error.code === 'malformed_json' ? 'changed format' : 'dead endpoint'} (${a.error.message})`;
    if (!good.length) {
      if (failed.some((a) => a.error.code === 'rate_limited')) return out('degraded', ['the service asked us to slow down (HTTP 429)', ...attribution], extra);
      return out('unavailable', [...new Set(failed.map(say)), ...attribution], extra);
    }
    if (good.every((a) => !a.rows.length)) return out('unavailable', ['empty dataset: the query returned no records', ...attribution], extra);

    /** @type {string[]} */ const problems = [...attribution];
    const onlyExample = good.every((a) => a.req.kind === 'example');
    for (const a of failed) problems.push(onlyExample ? `our detailed query failed (${a.error.message}); the plain example works` : `one of two queries failed: ${say(a)}`);
    let latest = null;
    for (const a of good) {
      const c = checkAnswer(source, used, a.req, a.res.data, a.rows, nowMs);
      problems.push(...c.problems);
      if (c.latest !== null) latest = Math.max(latest ?? 0, c.latest);
    }
    const places = good.filter((a) => a.req.kind === 'place' && a.rows.length);
    if (!used.sampleServices && places.length === 2 && JSON.stringify(places[0].rows) === JSON.stringify(places[1].rows)) problems.push('the same answer for two different places');

    // age: the data's own dates, else what the server says, else the date noted in the registry
    let basis = 'newest record in the sample';
    if (latest === null) { latest = toMs(good.map((a) => a.res.lastModified).find(Boolean)); basis = 'server Last-Modified'; }
    if (latest === null) { latest = toMs(source.latest_data_date); basis = 'date noted in the registry'; }
    const limit = staleAfterDays(source.update_frequency);
    const age = latest === null ? null : Math.floor((nowMs - latest) / DAY);
    const stale = limit !== null && age !== null && age > limit
      ? `stale: ${basis} is ${age} days old, expected within ${limit} (${source.update_frequency})` : null;
    extra.latest_data = latest === null ? null : new Date(latest).toISOString().slice(0, 10);

    const status = problems.length ? 'degraded' : stale ? 'stale' : 'working';
    const reasons = [...new Set(problems), ...(stale ? [stale] : [])];
    if (!reasons.length) reasons.push(used.sampleServices ? `2 of the services answered; the others were not checked` : 'answered and passed the checks');
    return out(status, reasons, extra);
  } catch (e) {
    return out('unavailable', [`the check itself failed: ${e instanceof Error ? e.message : String(e)}`]);
  }
}

/** All sources, one after the other. */
export async function checkAll(/** @type {{client:any, sources:any[], now?:()=>number, services?:any[], termsHashes?:Record<string,any>}} */ a) {
  const results = [];
  for (const source of a.sources) results.push(await checkSource({ ...a, source }));
  return results;
}

export const countByStatus = (/** @type {any[]} */ results) => Object.fromEntries(STATUSES.map((s) => [s, results.filter((r) => r.status === s).length]));

/** The Markdown report. No row values ever reach it. */
export function toMarkdown(/** @type {{generated_at:string, requests:number, counts:Record<string,number>, sources:any[]}} */ report) {
  const cell = (/** @type {any} */ v) => String(v ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').slice(0, 400);
  const rows = report.sources.map((r) => `| ${cell(r.name)} | ${r.status} | ${r.checked_at.slice(0, 16).replace('T', ' ')} | ${cell(r.reason)} | ${cell(r.user_message)} |`);
  const warnings = report.sources.flatMap((r) => r.warnings.map((/** @type {string} */ w) => `- ${r.name}: ${w}`));
  return `# Source health

Generated by \`node scripts/source-health.mjs\` on ${report.generated_at} (UTC). ${report.requests} requests. Do not edit by hand. How it works: [source-health.md](source-health.md).

${STATUSES.map((s) => `${s}: ${report.counts[s]}`).join(' · ')}

"working" means the small sample passed the checks. It does not mean every record is right.

| Source | Status | Checked at | Reason | What the app should say |
|---|---|---|---|---|
${rows.join('\n')}

## Warnings

${warnings.length ? warnings.join('\n') : 'None.'}
`;
}
