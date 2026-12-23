// Similar properties: score candidates against a subject, then give a range for each of four figures that are never
// mixed. Pure: data in, { envelope, details } out; nothing is fetched. Interface: docs/comparables-module.md.

import { distanceM } from '../geometry.js';
import { envelope } from './envelope.js';

export { validateEnvelope, CONTRACT, STATUSES, CONFIDENCES, CALCULATION_VERSION } from './envelope.js';

export const KINDS = Object.freeze(['asking_price', 'booked_price', 'assumed_occupancy', 'real_income']);
export const STAY_TYPES = Object.freeze(['nightly', 'monthly']);
export const SOURCE_TYPES = Object.freeze(['owner_provided', 'host_booking', 'licensed', 'public_official', 'fixture']);
export const MIN_COMPARABLES = 3;
/** Search settings (not property data); each one used is written into `scope.description` and `details.settings`. */
export const DEFAULT_OPTIONS = Object.freeze({ maxDistanceM: 8000, maxAgeDays: 730, minScore: 0.35, maxComparables: 20 });
export const WEIGHTS = Object.freeze({
  distance: 0.24, neighborhood: 0.08, propertyType: 0.14, size: 0.1, bedrooms: 0.14,
  amenities: 0.08, season: 0.05, guests: 0.07, localRules: 0.05, dataQuality: 0.05,
});

const BLOCKED_SOURCE = /insideairbnb/; // switched off for this product; never used. Matched on letters only.
const TYPE_GROUPS = [['house', 'townhouse'], ['apartment', 'condo'], ['guesthouse', 'adu']];
const DAY_MS = 86400000;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const known = (x) => x !== undefined && x !== null && x !== '';
const hasLocation = (p) => isNum(p?.location?.lat) && isNum(p?.location?.lng)
  && Math.abs(p.location.lat) <= 90 && Math.abs(p.location.lng) <= 180;
const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniq = (list) => [...new Set(list)].sort(byText);
const isoDay = (text) => new Date(Date.parse(text)).toISOString().slice(0, 10);

function quantile(sorted, q) {
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo);
}
const median = (values) => quantile([...values].sort((a, b) => a - b), 0.5);

const idKey = (id) => String(id).trim().toLowerCase();

/** What makes two records the same home: the same address, or the same spot with the same size (and bedrooms). */
function homeKeys(p) {
  const keys = [];
  const address = typeof p?.address === 'string' ? p.address.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() : '';
  if (address) keys.push(`address:${address}`);
  if (hasLocation(p)) {
    keys.push(['spot', p.location.lat.toFixed(5), p.location.lng.toFixed(5), p.sizeSqft > 0 ? p.sizeSqft : '?', p.bedrooms ?? '?'].join(':'));
  }
  return keys;
}

/** Keeps the best-ranked record of each home. `ranked` is sorted best first; records linked by any key are one home. */
function distinctHomes(ranked, keysOf) {
  let groups = [];
  ranked.forEach((c, rank) => {
    const keys = keysOf.get(c);
    const hits = groups.filter((g) => keys.some((k) => g.keys.has(k)));
    const merged = {
      keys: new Set([...keys, ...hits.flatMap((g) => [...g.keys])]),
      members: [...hits.flatMap((g) => g.members), { c, rank }],
    };
    groups = [...groups.filter((g) => !hits.includes(g)), merged];
  });
  const kept = [];
  const repeats = [];
  for (const g of groups) {
    const [first, ...rest] = g.members.sort((a, b) => a.rank - b.rank);
    kept.push(first);
    repeats.push(...rest.map((m) => ({ id: m.c.id, sameAs: first.c.id })));
  }
  return { kept: kept.sort((a, b) => a.rank - b.rank).map((m) => m.c), repeats };
}

function isBlocked(source) {
  const text = [source.name, source.url, source.id, source.title].join(' ')
    .replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return BLOCKED_SOURCE.test(text.toLowerCase().replace(/[^a-z]/g, ''));
}

/** A setting that is not a sensible number is an error: silently it would switch its filter off. */
function settingsFrom(options) {
  const settings = Object.fromEntries(Object.entries(DEFAULT_OPTIONS).map(([k, v]) => [k, options[k] ?? v]));
  const rules = {
    maxDistanceM: [(x) => x > 0, 'a finite number above 0'],
    maxAgeDays: [(x) => x > 0, 'a finite number above 0'],
    minScore: [(x) => x >= 0 && x <= 1, 'a number from 0 to 1'],
    maxComparables: [(x) => Number.isInteger(x) && x >= 1, 'a whole number of 1 or more'],
  };
  for (const [k, [ok, wanted]] of Object.entries(rules)) {
    if (!isNum(settings[k]) || !ok(settings[k])) throw new TypeError(`findComparables: options.${k} must be ${wanted}`);
  }
  return settings;
}

/** Our own cut-offs for the words the contract asks for; the number stays in `details.confidence_score`. */
const confidenceWord = (score) => (score >= 0.6 ? 'high' : score >= 0.35 ? 'medium' : 'low');

/** The unit an observation of this kind must have for this stay type. */
export function unitFor(kind, stayType) {
  if (kind === 'assumed_occupancy') return 'fraction';
  if (kind === 'real_income') return 'per_month';
  return stayType === 'monthly' ? 'per_month' : 'per_night';
}

/** Why an observation cannot be used, or null when it can. */
function refusal(o, subject, nowMs, maxAgeDays, allowFixtures) {
  if (!KINDS.includes(o?.kind)) return 'unknown kind of figure';
  if (!o.source?.name || !SOURCE_TYPES.includes(o.source.type)) return 'no allowed source named';
  if (isBlocked(o.source)) return 'source not allowed';
  if (o.source.type === 'fixture' && !allowFixtures) return 'invented sample data (needs options.allowFixtures)';
  if (o.stayType !== subject.stayType) return 'different or unknown stay length (nightly / monthly)';
  if (o.unit !== unitFor(o.kind, subject.stayType)) return 'wrong or missing unit';
  if (!isNum(o.value) || o.value < 0) return 'no usable number';
  if (o.kind === 'assumed_occupancy' ? o.value > 1 : !/^[a-z]{3}$/i.test(o.currency ?? '')) return 'occupancy above 1 or price without currency';
  if ((o.kind === 'asking_price' || o.kind === 'booked_price') && o.value === 0) return 'a price of zero';
  if (known(subject.season) && known(o.season) && o.season !== subject.season) return 'different season';
  if (known(o.observedAt)) {
    const t = Date.parse(o.observedAt);
    if (Number.isNaN(t)) return 'unreadable date';
    if (t > nowMs) return 'dated in the future';
    if ((nowMs - t) / DAY_MS > maxAgeDays) return 'too old';
  }
  return null;
}

/** One entry per factor: score 0..1, or null when either side does not say (missing is never filled in). */
function factorsFor(subject, c, distance, observations, maxDistanceM) {
  const out = [];
  const add = (factor, score, note) => out.push({ factor, weight: WEIGHTS[factor], score: score === null ? null : round(score), note });
  const unknown = (factor) => add(factor, null, `${factor}: not known on both sides`);

  if (distance === null) unknown('distance');
  else add('distance', Math.max(0, 1 - distance / maxDistanceM), `${Math.round(distance)} m away`);

  if (known(subject.neighborhood) && known(c.neighborhood)) {
    const same = subject.neighborhood === c.neighborhood;
    add('neighborhood', same ? 1 : 0, same ? 'same neighborhood' : 'different neighborhood');
  } else unknown('neighborhood');

  if (known(c.propertyType)) {
    const same = subject.propertyType === c.propertyType;
    const near = TYPE_GROUPS.some((g) => g.includes(subject.propertyType) && g.includes(c.propertyType));
    add('propertyType', same ? 1 : near ? 0.6 : 0, same ? 'same property type' : `${near ? 'similar' : 'different'} type (${c.propertyType})`);
  } else unknown('propertyType');

  if (subject.sizeSqft > 0 && c.sizeSqft > 0) {
    add('size', Math.min(subject.sizeSqft, c.sizeSqft) / Math.max(subject.sizeSqft, c.sizeSqft), `${c.sizeSqft} sq ft against ${subject.sizeSqft}`);
  } else unknown('size');

  if (isNum(c.bedrooms)) add('bedrooms', Math.max(0, 1 - Math.abs(c.bedrooms - subject.bedrooms) / 2), `${c.bedrooms} bedrooms against ${subject.bedrooms}`);
  else unknown('bedrooms');

  if (Array.isArray(subject.amenities) && Array.isArray(c.amenities)) {
    const a = new Set(subject.amenities);
    const b = new Set(c.amenities);
    const shared = [...a].filter((x) => b.has(x)).length;
    const all = new Set([...a, ...b]).size;
    add('amenities', all ? shared / all : 1, `${shared} of ${all} amenities shared`);
  } else unknown('amenities');

  if (known(subject.season) && observations.some((o) => known(o.season))) {
    const n = observations.filter((o) => o.season === subject.season).length;
    add('season', n / observations.length, `${n} of ${observations.length} usable figures are from ${subject.season}`);
  } else unknown('season');

  if (isNum(subject.guests) && isNum(c.guests)) add('guests', Math.max(0, 1 - Math.abs(c.guests - subject.guests) / 4), `sleeps ${c.guests} against ${subject.guests}`);
  else unknown('guests');

  const mine = subject.rules?.shortTermRental;
  const theirs = c.rules?.shortTermRental;
  if (known(mine) && known(theirs)) add('localRules', mine === theirs ? 1 : 0, mine === theirs ? 'same short-term rental rule' : 'different short-term rental rule');
  else unknown('localRules');

  if (isNum(c.dataQuality) && c.dataQuality >= 0 && c.dataQuality <= 1) add('dataQuality', c.dataQuality, `data quality ${c.dataQuality}`);
  else unknown('dataQuality');
  return out;
}

function scoreOf(factors) {
  const seen = factors.filter((f) => f.score !== null);
  const coverage = seen.reduce((s, f) => s + f.weight, 0);
  const match = coverage ? seen.reduce((s, f) => s + f.weight * f.score, 0) / coverage : 0;
  // an unknown factor is not counted for or against the match, but a thinly described candidate ranks lower
  return { match: round(match), coverage: round(coverage), score: round(match * (0.5 + 0.5 * coverage)) };
}

/**
 * @param {any} subject the home being compared: location, propertyType, bedrooms, stayType are required
 * @param {any[]} candidates each with id, the same attributes, and observations[]
 * @param {{now: string, maxDistanceM?: number, maxAgeDays?: number, minScore?: number, maxComparables?: number, allowFixtures?: boolean}} options
 * @returns {{envelope: any, details: any}} details = { subject, settings, comparables, excluded, confidence_score }
 */
export function findComparables(subject, candidates, options) {
  if (!options || typeof options.now !== 'string' || Number.isNaN(Date.parse(options.now))) {
    throw new TypeError('findComparables: options.now (an ISO date) is required so results can be repeated');
  }
  if (!Array.isArray(candidates)) throw new TypeError('findComparables: candidates must be an array');
  const settings = settingsFrom(options);
  const nowMs = Date.parse(options.now);
  const description = `Similar homes, ${subject?.stayType ?? 'unknown stay length'}${known(subject?.season) ? `, ${subject.season}` : ''}; `
    + `within ${settings.maxDistanceM} m, figures up to ${settings.maxAgeDays} days old, `
    + `similarity at least ${settings.minScore}, at most ${settings.maxComparables} homes`;
  const base = { description, generatedAt: new Date(nowMs).toISOString() };
  const stop = (status, extra) => ({
    envelope: envelope({ ...base, status, ...extra }),
    details: { subject, settings, comparables: [], excluded: [], confidence_score: 0 },
  });

  const missing = [];
  if (!hasLocation(subject)) missing.push('subject.location');
  if (!known(subject?.propertyType)) missing.push('subject.propertyType');
  if (!isNum(subject?.bedrooms)) missing.push('subject.bedrooms');
  if (!STAY_TYPES.includes(subject?.stayType)) missing.push('subject.stayType');
  if (missing.length) return stop('unavailable', { missing, nextActions: missing.map((m) => `Provide ${m}`) });

  const nightly = subject.stayType === 'nightly';
  const rule = subject.rules?.shortTermRental;
  if (nightly && rule === 'not_allowed') {
    return stop('unsupported', { warnings: ['Short-term rentals are not allowed for this home, so no nightly figures are given.'], nextActions: ['Look at monthly stays instead'] });
  }
  if (nightly && rule === 'permit_required' && subject.rules.hasPermit !== true) {
    return stop('requires_authorization', { missing: ['subject.rules.hasPermit'], warnings: ['A permit is required before this home can be rented by the night.'], nextActions: ['Get the permit, or look at monthly stays'] });
  }

  const idCount = new Map();
  for (const c of candidates) if (known(c?.id)) idCount.set(idKey(c.id), (idCount.get(idKey(c.id)) ?? 0) + 1);

  const passing = [];
  const excluded = [];
  const keysOf = new Map();
  const subjectKeys = new Set(homeKeys(subject));
  for (const c of candidates) {
    const out = (reason, detail = []) => excluded.push({ id: c?.id ?? null, reason, observations: detail });
    if (!known(c?.id)) { out('no id'); continue; }
    if (idCount.get(idKey(c.id)) > 1) { out('id appears more than once'); continue; }
    const keys = homeKeys(c);
    if ((known(subject.id) && idKey(c.id) === idKey(subject.id)) || keys.some((k) => subjectKeys.has(k))) { out('this is the home itself'); continue; }
    if (nightly && c.rules?.shortTermRental === 'not_allowed') { out('short-term rental not allowed there'); continue; }
    if (known(c.location) && !hasLocation(c)) { out('impossible coordinates'); continue; }
    const distance = hasLocation(c) ? distanceM(subject.location, c.location) : null;
    if (distance !== null && distance > settings.maxDistanceM) { out('too far'); continue; }
    if (distance === null && !(known(c.neighborhood) && c.neighborhood === subject.neighborhood)) { out('no location'); continue; }
    const usable = [];
    const refused = [];
    for (const o of c.observations ?? []) {
      const why = refusal(o, subject, nowMs, settings.maxAgeDays, options.allowFixtures === true);
      if (why) refused.push({ kind: o?.kind ?? null, reason: why });
      else usable.push(o.kind === 'assumed_occupancy' ? { ...o } : { ...o, currency: o.currency.toUpperCase() });
    }
    if (!usable.length) { out('no usable figure', refused); continue; }
    const factors = factorsFor(subject, c, distance, usable, settings.maxDistanceM);
    const s = scoreOf(factors);
    if (s.score < settings.minScore) { out(`not similar enough (score ${s.score})`, refused); continue; }
    const entry = { id: c.id, ...s, distanceM: distance === null ? null : Math.round(distance), factors, observations: usable, refused };
    keysOf.set(entry, keys);
    passing.push(entry);
  }
  passing.sort((a, b) => b.score - a.score || (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity) || byText(String(a.id), String(b.id)));
  const { kept: comparables, repeats } = distinctHomes(passing, keysOf);
  for (const r of repeats) excluded.push({ id: r.id, reason: `same home as ${r.sameAs}`, observations: [] });
  for (const c of comparables.splice(settings.maxComparables)) excluded.push({ id: c.id, reason: 'below the top of the ranking', observations: [] });
  excluded.sort((a, b) => byText(String(a.id), String(b.id)) || byText(a.reason, b.reason));

  const enough = comparables.length >= MIN_COMPARABLES;
  const score = enough ? round(comparables.reduce((s, c) => s + c.score, 0) / comparables.length) : 0;
  const warnings = [];
  if (nightly && !known(rule)) warnings.push('Local short-term rental rules for this home were not checked.');
  return {
    envelope: envelope({
      ...base,
      status: enough ? 'estimated' : 'unavailable',
      result: { value: enough ? comparables.length : null, unit: 'comparables', currency: null },
      confidence: confidenceWord(score),
      sources: sourcesOf(comparables.flatMap((c) => c.observations)),
      missing: enough ? [] : [`at least ${MIN_COMPARABLES} usable comparables (have ${comparables.length})`],
      warnings,
      nextActions: enough ? [] : ['Add rates or bookings from more similar homes'],
    }),
    details: { subject, settings, comparables, excluded, confidence_score: score },
  };
}

/** The five source fields of the contract. An unstated licence is 'unclear', never guessed. */
function toSource(source) {
  return {
    id: String(source.id ?? `${source.type}:${String(source.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`),
    title: String(source.title ?? source.name),
    url: String(source.url ?? ''),
    license: String(source.license ?? 'unclear'),
    fetched_at: typeof source.fetched_at === 'string' ? source.fetched_at : null,
  };
}

function sourcesOf(observations) {
  const seen = new Map();
  for (const { source } of observations) {
    const out = toSource(source);
    seen.set(JSON.stringify(out), out);
  }
  return [...seen.keys()].sort(byText).map((k) => seen.get(k));
}

function summarizeKind(found, kind) {
  const whole = found.envelope;
  const { subject, settings, comparables } = found.details;
  const base = { description: `${kind}: ${whole.scope.description}`, generatedAt: whole.generated_at };
  const nowMs = Date.parse(whole.generated_at);
  const unit = unitFor(kind, subject?.stayType);
  const empty = (status, extra) => ({
    envelope: envelope({ ...base, status, result: { value: null, unit, currency: null }, warnings: [...whole.warnings], ...extra }),
    details: { kind },
  });

  if (whole.status === 'unsupported' || whole.status === 'requires_authorization'
      || (whole.status === 'unavailable' && comparables.length === 0 && whole.missing_inputs.some((m) => m.startsWith('subject.')))) {
    return empty(whole.status, { missing: [...whole.missing_inputs], nextActions: [...whole.next_actions] });
  }

  // one figure per comparable, so a home with many records does not outweigh the others
  const rows = [];
  for (const c of comparables) {
    const obs = c.observations.filter((o) => o.kind === kind);
    if (obs.length) rows.push({ c, obs, value: median(obs.map((o) => o.value)) });
  }
  const all = rows.flatMap((r) => r.obs);
  const currencies = kind === 'assumed_occupancy' ? [] : uniq(all.map((o) => o.currency));

  if (rows.length < MIN_COMPARABLES) {
    return empty('unavailable', {
      missing: [`at least ${MIN_COMPARABLES} comparables with ${kind} (have ${rows.length})`],
      nextActions: [`Add ${kind} figures for more similar homes`],
    });
  }
  if (currencies.length > 1) {
    return empty('unsupported', {
      error: { code: 'MIXED_CURRENCY', message: `Figures are in different currencies (${currencies.join(', ')}); nothing is converted.`, retryable: false },
      nextActions: ['Provide figures in one currency'],
    });
  }

  const values = rows.map((r) => r.value).sort((a, b) => a - b);
  const digits = kind === 'assumed_occupancy' ? 3 : 2;
  const warnings = [...whole.warnings];

  const dates = all.filter((o) => known(o.observedAt)).map((o) => o.observedAt).sort((a, b) => Date.parse(a) - Date.parse(b));
  const undated = all.length - dates.length;
  if (undated) warnings.push(`${undated} figure(s) have no date and are treated as old.`);
  if (known(subject.season) && all.some((o) => !known(o.season))) warnings.push('Some figures do not say which season they are from.');
  if (all.some((o) => o.source.type === 'fixture')) warnings.push('Includes invented sample data. Not real prices.');
  if (kind === 'real_income') warnings.push('This is what other homes earned, not a promise for this one.');
  if (kind === 'asking_price') warnings.push('Asking prices are what hosts ask, not what guests paid.');
  if (rows.length < 5) warnings.push('Very few comparables.');

  const ages = all.map((o) => (known(o.observedAt) ? (nowMs - Date.parse(o.observedAt)) / DAY_MS : settings.maxAgeDays));
  const far = median(rows.map((r) => (r.c.distanceM === null ? 1 : r.c.distanceM / settings.maxDistanceM)));
  const mean = (f) => rows.reduce((s, r) => s + f(r), 0) / rows.length;
  const quality = mean((r) => r.c.factors.find((f) => f.factor === 'dataQuality').score ?? 0);
  const confidence = Math.min(0.9,
    (rows.length / (rows.length + MIN_COMPARABLES))
    * (1 - 0.5 * far)
    * (1 - 0.5 * Math.min(1, median(ages) / settings.maxAgeDays))
    * (0.5 + 0.5 * quality)
    * mean((r) => r.c.score));

  return {
    envelope: envelope({
      ...base,
      status: kind === 'assumed_occupancy' ? 'assumed' : 'estimated',
      result: { value: round(quantile(values, 0.5), digits), unit, currency: currencies[0] ?? null },
      dataAsOf: undated ? null : isoDay(dates[0]),
      sources: sourcesOf(all),
      assumptions: [
        'Each comparable counts once (the median of its own figures).',
        'No adjustment is made for differences between the comparables and this home.',
        ...(kind === 'assumed_occupancy' ? ['Occupancy figures are assumptions supplied with the data, not measured bookings.'] : []),
      ],
      confidence: confidenceWord(confidence),
      uncertainty: {
        low: round(quantile(values, 0.25), digits),
        high: round(quantile(values, 0.75), digits),
        method: 'middle half (25th to 75th percentile) across comparables; median is result.value',
      },
      warnings,
    }),
    details: {
      kind, comparable_ids: rows.map((r) => r.c.id), count: rows.length, min: values[0], max: values.at(-1),
      newest_data: dates.at(-1) ?? null, confidence_score: round(confidence),
    },
  };
}

/**
 * Four separate { envelope, details }, one per kind of figure. Nothing is ever combined across kinds (no price x occupancy here).
 * @param {ReturnType<typeof findComparables>} found
 */
export function summarize(found) {
  return Object.fromEntries(KINDS.map((k) => [k, summarizeKind(found, k)]));
}
