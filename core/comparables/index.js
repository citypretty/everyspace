// Similar properties: score candidates against a subject, then give a range for each of four figures that are never
// mixed. Pure: data in, envelopes out; nothing is fetched. Interface: docs/comparables-module.md.

import { distanceM } from '../geometry.js';
import { envelope } from './envelope.js';

export { validateEnvelope, CONTRACT, STATUSES, CALCULATION_VERSION } from './envelope.js';

export const KINDS = Object.freeze(['asking_price', 'booked_price', 'assumed_occupancy', 'real_income']);
export const STAY_TYPES = Object.freeze(['nightly', 'monthly']);
export const SOURCE_TYPES = Object.freeze(['owner_provided', 'host_booking', 'licensed', 'public_official', 'fixture']);
export const MIN_COMPARABLES = 3;
/** Search settings (not property data); each one used is written into `scope`. */
export const DEFAULT_OPTIONS = Object.freeze({ maxDistanceM: 8000, maxAgeDays: 730, minScore: 0.35, maxComparables: 20 });
export const WEIGHTS = Object.freeze({
  distance: 0.24, neighborhood: 0.08, propertyType: 0.14, size: 0.1, bedrooms: 0.14,
  amenities: 0.08, season: 0.05, guests: 0.07, localRules: 0.05, dataQuality: 0.05,
});

const BLOCKED_SOURCE = /inside[\s_-]*airbnb/i; // switched off for this product; never used
const TYPE_GROUPS = [['house', 'townhouse'], ['apartment', 'condo'], ['guesthouse', 'adu']];
const DAY_MS = 86400000;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const known = (x) => x !== undefined && x !== null && x !== '';
const hasLocation = (p) => isNum(p?.location?.lat) && isNum(p?.location?.lng);
const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniq = (list) => [...new Set(list)].sort(byText);

function quantile(sorted, q) {
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo);
}
const median = (values) => quantile([...values].sort((a, b) => a - b), 0.5);

/** The unit an observation of this kind must have for this stay type. */
export function unitFor(kind, stayType) {
  if (kind === 'assumed_occupancy') return 'fraction';
  if (kind === 'real_income') return 'per_month';
  return stayType === 'monthly' ? 'per_month' : 'per_night';
}

/** Why an observation cannot be used, or null when it can. */
function refusal(o, subject, nowMs, maxAgeDays) {
  if (!KINDS.includes(o?.kind)) return 'unknown kind of figure';
  if (!o.source?.name || !SOURCE_TYPES.includes(o.source.type)) return 'no allowed source named';
  if (BLOCKED_SOURCE.test(`${o.source.name} ${o.source.url ?? ''}`)) return 'source not allowed';
  if (o.stayType !== subject.stayType) return 'different or unknown stay length (nightly / monthly)';
  if (o.unit !== unitFor(o.kind, subject.stayType)) return 'wrong or missing unit';
  if (!isNum(o.value) || o.value < 0) return 'no usable number';
  if (o.kind === 'assumed_occupancy' ? o.value > 1 : !known(o.currency)) return 'occupancy above 1 or price without currency';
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
 * @param {{now: string, maxDistanceM?: number, maxAgeDays?: number, minScore?: number, maxComparables?: number}} options
 * @returns an envelope; details = { subject, settings, comparables, excluded }
 */
export function findComparables(subject, candidates, options) {
  if (!options || typeof options.now !== 'string' || Number.isNaN(Date.parse(options.now))) {
    throw new TypeError('findComparables: options.now (an ISO date) is required so results can be repeated');
  }
  if (!Array.isArray(candidates)) throw new TypeError('findComparables: candidates must be an array');
  const settings = Object.fromEntries(Object.entries(DEFAULT_OPTIONS).map(([k, v]) => [k, options[k] ?? v]));
  const nowMs = Date.parse(options.now);
  const scope = { kind: 'comparable_set', stay_type: subject?.stayType ?? null, season: subject?.season ?? null, ...settings };
  const base = { scope, generatedAt: options.now };
  const stop = (status, extra) => envelope({ ...base, status, ...extra, details: { subject, settings, comparables: [], excluded: [] } });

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
  for (const c of candidates) if (known(c?.id)) idCount.set(c.id, (idCount.get(c.id) ?? 0) + 1);

  const comparables = [];
  const excluded = [];
  for (const c of candidates) {
    const out = (reason, detail = []) => excluded.push({ id: c?.id ?? null, reason, observations: detail });
    if (!known(c?.id)) { out('no id'); continue; }
    if (idCount.get(c.id) > 1) { out('id appears more than once'); continue; }
    if (c.id === subject.id) { out('this is the home itself'); continue; }
    if (nightly && c.rules?.shortTermRental === 'not_allowed') { out('short-term rental not allowed there'); continue; }
    const distance = hasLocation(c) ? distanceM(subject.location, c.location) : null;
    if (distance !== null && distance > settings.maxDistanceM) { out('too far'); continue; }
    if (distance === null && !(known(c.neighborhood) && c.neighborhood === subject.neighborhood)) { out('no location'); continue; }
    const usable = [];
    const refused = [];
    for (const o of c.observations ?? []) {
      const why = refusal(o, subject, nowMs, settings.maxAgeDays);
      if (why) refused.push({ kind: o?.kind ?? null, reason: why });
      else usable.push({ ...o });
    }
    if (!usable.length) { out('no usable figure', refused); continue; }
    const factors = factorsFor(subject, c, distance, usable, settings.maxDistanceM);
    const s = scoreOf(factors);
    if (s.score < settings.minScore) { out(`not similar enough (score ${s.score})`, refused); continue; }
    comparables.push({ id: c.id, ...s, distanceM: distance === null ? null : Math.round(distance), factors, observations: usable, refused });
  }
  comparables.sort((a, b) => b.score - a.score || (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity) || byText(String(a.id), String(b.id)));
  for (const c of comparables.splice(settings.maxComparables)) excluded.push({ id: c.id, reason: 'below the top of the ranking', observations: [] });
  excluded.sort((a, b) => byText(String(a.id), String(b.id)) || byText(a.reason, b.reason));

  const enough = comparables.length >= MIN_COMPARABLES;
  const warnings = [];
  if (nightly && !known(rule)) warnings.push('Local short-term rental rules for this home were not checked.');
  return envelope({
    ...base,
    status: enough ? 'estimated' : 'unavailable',
    result: { value: enough ? comparables.length : null, unit: 'comparables', currency: null },
    confidence: enough ? round(comparables.reduce((s, c) => s + c.score, 0) / comparables.length) : 0,
    sources: sourcesOf(comparables.flatMap((c) => c.observations)),
    missing: enough ? [] : [`at least ${MIN_COMPARABLES} usable comparables (have ${comparables.length})`],
    warnings,
    nextActions: enough ? [] : ['Add rates or bookings from more similar homes'],
    details: { subject, settings, comparables, excluded },
  });
}

function sourcesOf(observations) {
  const seen = new Map();
  for (const { source } of observations) {
    seen.set(`${source.type}|${source.name}|${source.url ?? ''}`, { name: source.name, type: source.type, ...(source.url ? { url: source.url } : {}) });
  }
  return [...seen.keys()].sort(byText).map((k) => seen.get(k));
}

function summarizeKind(found, kind) {
  const { subject, settings, comparables } = found.details;
  const scope = { ...found.scope, kind };
  const base = { scope, generatedAt: found.generated_at };
  const nowMs = Date.parse(found.generated_at);
  const unit = unitFor(kind, subject?.stayType);

  if (found.status === 'unsupported' || found.status === 'requires_authorization'
      || (found.status === 'unavailable' && found.details.comparables.length === 0 && found.missing_inputs.some((m) => m.startsWith('subject.')))) {
    return envelope({ ...base, status: found.status, result: { value: null, unit, currency: null }, missing: [...found.missing_inputs], warnings: [...found.warnings], nextActions: [...found.next_actions] });
  }

  // one figure per comparable, so a home with many records does not outweigh the others
  const rows = [];
  for (const c of comparables) {
    const obs = c.observations.filter((o) => o.kind === kind);
    if (obs.length) rows.push({ c, obs, value: median(obs.map((o) => o.value)) });
  }
  const all = rows.flatMap((r) => r.obs);
  const currencies = kind === 'assumed_occupancy' ? [] : uniq(all.map((o) => o.currency));
  const fail = (status, extra) => envelope({ ...base, status, result: { value: null, unit, currency: null }, warnings: [...found.warnings], ...extra });

  if (rows.length < MIN_COMPARABLES) {
    return fail('unavailable', {
      missing: [`at least ${MIN_COMPARABLES} comparables with ${kind} (have ${rows.length})`],
      nextActions: [`Add ${kind} figures for more similar homes`],
    });
  }
  if (currencies.length > 1) {
    return fail('unsupported', { error: `figures are in different currencies (${currencies.join(', ')}); nothing is converted`, nextActions: ['Provide figures in one currency'] });
  }

  const values = rows.map((r) => r.value).sort((a, b) => a - b);
  const digits = kind === 'assumed_occupancy' ? 3 : 2;
  const warnings = [...found.warnings];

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

  return envelope({
    ...base,
    status: kind === 'assumed_occupancy' ? 'assumed' : 'estimated',
    result: { value: round(quantile(values, 0.5), digits), unit, currency: currencies[0] ?? null },
    dataAsOf: undated ? null : dates[0],
    sources: sourcesOf(all),
    assumptions: [
      'Each comparable counts once (the median of its own figures).',
      'No adjustment is made for differences between the comparables and this home.',
      ...(kind === 'assumed_occupancy' ? ['Occupancy figures are assumptions supplied with the data, not measured bookings.'] : []),
    ],
    confidence: round(confidence),
    uncertainty: {
      low: round(quantile(values, 0.25), digits),
      high: round(quantile(values, 0.75), digits),
      method: 'middle half (25th to 75th percentile) across comparables; median is result.value',
    },
    warnings,
    details: { comparable_ids: rows.map((r) => r.c.id), count: rows.length, min: values[0], max: values.at(-1), newest_data: dates.at(-1) ?? null },
  });
}

/**
 * Four separate envelopes, one per kind of figure. Nothing is ever combined across kinds (no price x occupancy here).
 * @param {ReturnType<typeof findComparables>} found
 */
export function summarize(found) {
  return Object.fromEntries(KINDS.map((k) => [k, summarizeKind(found, k)]));
}
