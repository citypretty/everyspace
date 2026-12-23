// Baseline: how often do different houses get the same estimate, and which facts are missing?
//   node scripts/facts-baseline.mjs            run (answers cached under .cache/facts-baseline/, so a second run makes no request)
//   node scripts/facts-baseline.mjs --refresh  ask the services again
// It runs the existing lookup and estimate code (estimate/quick-scan.js, core/legal-income.js) read-only and changes no price logic.
// Addresses are public records from the LA County Assessor parcel layer; no owner name or value is read or kept.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { scanProperty, summarizeScanProfile } from '../estimate/quick-scan.js';
import { legalIncomeView } from '../core/legal-income.js';
import { priceInputs } from '../core/price-inputs.js';
import { DEFAULT_SOURCE } from '../core/data/assumptions.js';
import { factsFromProfile, withAddedFacts, FACT_NAMES } from '../core/facts/index.js';

export const ADDRESSES = [
  ['LA small house', '8808 CHATLAKE DR, LOS ANGELES, CA 91304'],
  ['LA big lot', '8857 MOORCROFT AVE, LOS ANGELES, CA 91304'],
  ['LA house with pool', '8312 KENTLAND AVE, LOS ANGELES, CA 91304'],
  ['LA house, 2 buildings on record', '15016 KITTRIDGE ST, LOS ANGELES, CA 91405'],
  ['LA house, 2 buildings on record', '6637 TYRONE AVE, LOS ANGELES, CA 91405'],
  ['LA duplex', '2440 EXPOSITION PL, LOS ANGELES, CA 90018'],
  ['LA apartment building', '4100 ROSEWOOD AVE, LOS ANGELES, CA 90004'],
  ['LA condo', '8227 MASON AVE UNIT C, LOS ANGELES, CA 91306'],
  ['LA house', '1829 S COCHRAN AVE, LOS ANGELES, CA 90019'],
  ['Culver house', '10711 FLAXTON ST, CULVER CITY, CA 90230'],
  ['Culver house with pool', '10781 FLAXTON ST, CULVER CITY, CA 90230'],
  ['Culver duplex', '10788 GALVIN ST, CULVER CITY, CA 90230'],
  ['Culver apartment building', '6175 CANTERBURY DR, CULVER CITY, CA 90230'],
  ['Culver condo', '6250 BUCKINGHAM PKWY UNIT 107, CULVER CITY, CA 90230'],
  ['Santa Monica house', '3312 MONTANA AVE, SANTA MONICA, CA 90403'],
  ['Inglewood house', '501 W 64TH PL, INGLEWOOD, CA 90302'],
  ['West Hollywood house', '146 N LA PEER DR, WEST HOLLYWOOD, CA 90048'],
  ['Beverly Hills house with pool', '217 S LINDEN DR, BEVERLY HILLS, CA 90212'],
  ['Unincorporated house', '9304 FRANKLIN ST, LOS ANGELES, CA 91311'],
  ['LA small house', '3207 AMETHYST ST, LOS ANGELES, CA 90032'],
];

const CACHE = new URL('../.cache/facts-baseline/', import.meta.url);
const MAX_LIVE = 260;
const GAP_MS = 500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fetch with a disk cache, one request at a time per host with a pause, and a hard cap on live requests. */
export function cachedFetch({ refresh = false, stats = { live: 0, cached: 0, failed: {} } } = {}) {
  const queues = new Map();
  mkdirSync(CACHE, { recursive: true });
  const respond = (r) => new Response([101, 204, 205, 304].includes(r.status) ? null : Buffer.from(r.body, 'base64'), { status: r.status, headers: r.headers });
  const f = async (url, init = {}) => {
    const range = init.headers?.Range ?? '';
    const key = createHash('sha256').update(`${init.method ?? 'GET'} ${url} ${range} ${init.body ?? ''}`).digest('hex').slice(0, 32);
    const file = new URL(`${key}.json`, CACHE);
    const host = new URL(url).host;
    if (!refresh && existsSync(file)) { stats.cached++; return respond(JSON.parse(readFileSync(file, 'utf8'))); }
    // the second Overpass mirror answered 429 on the first try: it is left alone
    if (host === 'overpass.kumi.systems') return new Response('', { status: 503 });
    const run = async () => {
      if (stats.live >= MAX_LIVE) throw new Error(`request cap ${MAX_LIVE} reached`);
      stats.live++;
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000), headers: { ...(init.headers ?? {}), 'User-Agent': 'EverySpace-facts-baseline/1.0' } });
      const row = { status: res.status, headers: [...res.headers].filter(([k]) => ['content-type', 'content-range'].includes(k)), body: Buffer.from(await res.arrayBuffer()).toString('base64') };
      if (!res.ok) stats.failed[`${host} ${res.status}`] = (stats.failed[`${host} ${res.status}`] ?? 0) + 1;
      writeFileSync(file, JSON.stringify(row));
      await sleep(host === 'overpass-api.de' ? 1500 : GAP_MS);
      return row;
    };
    const p = (queues.get(host) ?? Promise.resolve()).then(run, run);
    queues.set(host, p.catch(() => {}));
    return respond(await p);
  };
  f.stats = stats;
  return f;
}

/** The estimates behind a scan: the same call estimate/quick-scan.js incomeOf makes, to see the inputs of each option. */
export function estimatesOf(profile, view, now) {
  const L = legalIncomeView(profile, { now, view, residence: null, rulePlace: '', overrides: {}, goal: 'max_net_income', includeInvestments: false,
    onlyKnownRules: false, noStrangers: false, maxUpfrontCents: null, feasibility: { assumptions: {}, demand: {}, ...priceInputs({ profile, now, view, asking: null }) } });
  return L.main.estimates;
}

/** Where one estimate input came from. */
export function inputOrigin(s) {
  if (!s || s.tag === 'unavailable' || s.value === null) return 'missing';
  if (s.source === DEFAULT_SOURCE || /^flat 1\.0/.test(s.method ?? '') || /^basis 'existing'/.test(s.method ?? '')) return 'default';
  if (/PLATFORMS fee table|^Calendar arithmetic/.test(s.source ?? '')) return 'fixed table';
  return 'sourced';
}

/** For each space type, the addresses whose yearly net is within `tol` of another address's. rows: [{id, ideas:{key:cents}}] */
export function sameness(rows, tol = 0.05) {
  const types = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.ideas)) (types[k] ??= []).push({ id: r.id, v });
  const byType = {};
  const any = new Set();
  for (const [k, list] of Object.entries(types)) {
    const same = list.filter((a) => list.some((b) => b.id !== a.id && Math.abs(a.v - b.v) <= tol * Math.max(Math.abs(a.v), Math.abs(b.v))));
    same.forEach((a) => any.add(a.id));
    byType[k] = { n: list.length, same: same.length, distinct: new Set(list.map((a) => a.v)).size };
  }
  const withIdeas = rows.filter((r) => Object.keys(r.ideas).length);
  // every figure an address shows is also shown, within tol, by another address
  const allSame = withIdeas.filter((a) => Object.entries(a.ideas).every(([k, v]) => types[k].some((b) => b.id !== a.id && Math.abs(v - b.v) <= tol * Math.max(Math.abs(v), Math.abs(b.v)))));
  return { byType, anySame: any.size, allSame: allSame.length, withIdeas: withIdeas.length };
}

const ideaCents = (ideas) => Object.fromEntries(ideas.filter((i) => i.net?.status === 'estimated' && typeof i.net.netCents === 'number').map((i) => [i.key, i.net.netCents]));
const usd = (c) => (typeof c === 'number' ? `$${Math.round(c / 100).toLocaleString('en-US')}` : '-');
const show = (f) => (f.status === 'unavailable' ? '-' : `${f.value === true ? 'yes' : typeof f.value === 'number' && /sqft/.test(f.unit ?? '') ? Math.round(f.value) : f.value}${f.status === 'estimated' ? '~' : ''}`);

async function main() {
  const now = '2026-12-23T00:00:00.000Z';
  const fetchFn = cachedFetch({ refresh: process.argv.includes('--refresh') });
  const rows = [];
  for (const [i, [label, address]] of ADDRESSES.entries()) {
    const unit = / UNIT (\w+),/.exec(address)?.[1];
    let r = await scanProperty(address, { fetch: fetchFn, now, ...(unit ? { unit } : {}) });
    const base = { id: i + 1, label, address, ok: r.ok && Boolean(r.profile), reason: r.ok ? null : r.needsUnit ? 'asks which unit' : r.identity?.reason ?? 'not opened' };
    if (!base.ok) { rows.push({ ...base, facts: factsFromProfile({ attributes: {} }), factsAfter: factsFromProfile({ attributes: {} }), ideas: {}, after: {}, inputs: {} }); console.error(i + 1, address, base.reason); continue; }
    const profile = r.profile;
    const facts = factsFromProfile(profile, { useCodePool: false });
    const factsAfter = factsFromProfile(profile);
    const estimates = estimatesOf(profile, r.type, now);
    const after = summarizeScanProfile(withAddedFacts(profile, now), { type: r.type, now });
    const inputs = {};
    for (const [id, ideaNet] of Object.entries(ideaCents(r.ideas))) {
      void ideaNet;
      for (const [k, s] of Object.entries(estimates[id]?.inputs ?? {})) (inputs[k] ??= new Set()).add(inputOrigin(s));
    }
    rows.push({ ...base, type: r.type, facts, factsAfter, ideas: ideaCents(r.ideas), after: ideaCents(after.ideas),
      optionsBefore: r.ideas.map((x) => x.key).sort(), optionsAfter: after.ideas.map((x) => x.key).sort(), inputs: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, [...v]])) });
    console.error(i + 1, address, r.type, Object.keys(ideaCents(r.ideas)).length, `live=${fetchFn.stats.live}`);
    await sleep(fetchFn.stats.live ? 300 : 0);
  }
  report(rows, fetchFn.stats);
}

function report(rows, stats) {
  const before = sameness(rows.map((r) => ({ id: r.id, ideas: r.ideas })));
  const after = sameness(rows.map((r) => ({ id: r.id, ideas: r.after })));
  const have = (key, name) => rows.filter((r) => r[key][name].status !== 'unavailable').length;
  const out = [];
  out.push(`requests: ${stats.live} live, ${stats.cached} from cache; non-OK: ${JSON.stringify(stats.failed)}`);
  out.push(`opened ${rows.filter((r) => r.ok).length}/${rows.length}; with at least one money figure ${before.withIdeas}`);
  out.push(`BEFORE: ${before.anySame}/${rows.length} have a figure within 5% of another address; ${before.allSame}/${before.withIdeas} have EVERY figure within 5% of another`);
  out.push(`AFTER:  ${after.anySame}/${rows.length}; ${after.allSame}/${after.withIdeas}`);
  out.push('', '| space type | addresses | within 5% of another | different values | after: addresses / within 5% |', '|---|---|---|---|---|');
  for (const k of [...new Set([...Object.keys(before.byType), ...Object.keys(after.byType)])].sort()) {
    const b = before.byType[k] ?? { n: 0, same: 0, distinct: 0 }, a = after.byType[k] ?? { n: 0, same: 0 };
    out.push(`| ${k} | ${b.n} | ${b.same} | ${b.distinct} | ${a.n} / ${a.same} |`);
  }
  out.push('', '| # | type | ' + FACT_NAMES.join(' | ') + ' |', '|---|---|' + FACT_NAMES.map(() => '---').join('|') + '|');
  for (const r of rows) out.push(`| ${r.id} | ${r.label}${r.ok ? '' : ' (not opened)'} | ${FACT_NAMES.map((n) => show(r.factsAfter[n])).join(' | ')} |`);
  out.push('', '| fact | known before | known after | unavailable after |', '|---|---|---|---|');
  for (const n of FACT_NAMES) out.push(`| ${n} | ${have('facts', n)} | ${have('factsAfter', n)} | ${rows.length - have('factsAfter', n)} |`);
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.inputs)))];
  out.push('', '| estimate input | addresses using a default | fixed table | sourced | missing (left out) |', '|---|---|---|---|---|');
  for (const k of keys) { const n = (o) => rows.filter((r) => r.inputs[k]?.includes(o)).length; out.push(`| ${k} | ${n('default')} | ${n('fixed table')} | ${n('sourced')} | ${n('missing')} |`); }
  out.push('', '| # | address | yearly net per option (before) | change with the pool fact |', '|---|---|---|---|');
  for (const r of rows) {
    const added = (r.optionsAfter ?? []).filter((k) => !r.optionsBefore.includes(k));
    out.push(`| ${r.id} | ${r.address} | ${r.ok ? Object.entries(r.ideas).map(([k, v]) => `${k} ${usd(v)}`).join(', ') || 'none' : r.reason} | ${added.length ? added.map((k) => `+${k} ${usd(r.after[k])} (assessor code records a pool)`).join(', ') : ''} |`);
  }
  console.log(out.join('\n'));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
