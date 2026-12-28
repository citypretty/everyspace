// @ts-check
// The estimator's hand-off out (docs/HANDOFF.md): one small JSON summary of what this property could earn, option by option, that
// another app (City Pretty first) can read. It carries the property's address and parcel number, and per option: feasible or not and
// why, the legal status, the gross and net yearly ranges, the assumptions behind them, their sources and a confidence label.
// It carries NO personal data: no name, no e-mail, no account, no listing link, no guest or host data. Pure: no I/O, no clock.

import { cleanUnit, stripUnit, unitsMatch } from './parcel.js';

export const SUMMARY_SCHEMA = 'everyspace.property-summary/1';
/** Longest summary a link may carry (characters of the encoded text). */
export const MAX_SUMMARY_CHARS = 16000; // the #es= link limit both apps apply; a link carries the compact form (compactSummary)

/** @param {any} a */
const val = (a) => (a && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined ? a.value : null);
/** @param {any} a */
const fact = (a) => (val(a) === null ? null : { value: a.value, tag: a.tag, source: a.source ?? null });
const range = (/** @type {number|null|undefined} */ lo, /** @type {number|null|undefined} */ hi) => (typeof lo === 'number' && typeof hi === 'number' ? { low: lo, high: hi } : null);

/** Where an option's price came from, in one word set. @param {any} a an assessment */
function priceBasisOf(a) {
  const p = (a.assumptions ?? []).find((/** @type {any} */ x) => x.key === 'priceCents');
  if (p && !p.assumed) return 'owner';
  const k = a.figure?.priceRange?.kind;
  if (k === 'area-rent') return 'area rent';
  if (k === 'commercial') return 'commercial comparison';
  if (k === 'listed') return 'listed asking price';
  return p ? 'default assumption' : null;
}

/**
 * @param {{profile:any, address:string, residence:'yes'|'no', feasibility:any, ranking:any[], opps:any[], now:string, netLo?:number|null, netHi?:number|null,
 *   grossLo?:number|null, grossHi?:number|null}} input
 */
/** Where the estimator lives; the summary's reopen link points here. */
export const ESTIMATOR_URL = 'https://citypretty.github.io/everyspace/estimate/';
/** 'whole' (the owner controls the whole property) or 'unit' (one home in it), from what the owner said they own; null when not said. */
export const scopeOf = (/** @type {string|null} */ ownership) => (ownership === 'condo' ? 'unit' : ownership === 'house' || ownership === 'building' || ownership === 'land' ? 'whole' : null);

/** Said beside every figure worked out for a parcel with several homes before the owner has said which part is theirs. */
export const WHOLE_LOT_LABEL = 'For the whole lot \u2014 tell us which part is yours to narrow it';

/**
 * The label for a monthly total that counts 2+ homes while the owner has not said the whole lot is theirs; null when it needs none.
 * With `keepsOne` one home is left out of the total as the owner's own, so the label says that instead of plain "whole lot".
 * @param {{homes:unknown, keepsOne:boolean, wholeSaid:boolean}} p
 */
export function homesTotalLabel({ homes, keepsOne, wholeSaid }) {
  if (wholeSaid || !(Number(homes) >= 2)) return null;
  return keepsOne ? 'For the whole lot except one home, left out as the one you live in \u2014 tell us which part is yours to narrow it' : WHOLE_LOT_LABEL;
}

/** "Unit 1 and 2", "Apt 1 & Apt 2", "#1, 2": more than one unit typed, so no single one is the owner's answer. @param {string} text */
export const namesSeveralUnits = (text) => /(?:\b(?:units?|apts?|apartments?|suites?|ste|no|rooms?|rm|spc|space)\b\.?\s*#?|#)\s*[a-z0-9-]*\s*(?:\band\b|\bor\b|&|\+|\/|,(?=\s*(?:unit|apt|#|\d{1,4}[a-z]?\s*(?:,|$))))\s*\S/i.test(String(text ?? ''));

/**
 * The unit the owner typed and the units the lookup itself lists for the parcel. The profile keeps both under `unit_label`: tagged
 * owner-confirmed it is only the typed text (core/property-profile.js), otherwise it is the county record's own. `viewUnit` is the one that
 * makes this a single unit: a typed one does not on a parcel with 2+ homes, where nothing on record confirms it.
 * @param {any} profile @param {string} [address] what the owner typed
 * @returns {{typed:string|null, listed:string[], viewUnit:string|null}}
 */
export function unitClaims(profile, address = '') {
  const a = profile?.attributes?.unit_label;
  const label = val(a) === null ? null : cleanUnit(val(a));
  const own = a?.tag === 'owner-confirmed';
  const typed = namesSeveralUnits(address) ? null : (own ? label : null) ?? stripUnit(String(address ?? '')).unit ?? null;
  return { typed, listed: label && !own ? [label] : [], viewUnit: own && Number(val(profile?.attributes?.units)) >= 2 ? null : label };
}

/**
 * Whole property or one unit, on a parcel with 2+ homes: `unsaid` while nothing says which (the figures are then the whole lot's, labelled,
 * never the owner's own). A unit typed in the address answers it only when it is one the lookup lists for the parcel.
 * @param {{units:unknown, view:string|null, ownership?:string|null, wholeBuilding?:boolean, unit?:string|null, typedUnit?:string|null, listedUnits?:string[]}} p
 * @returns {{unsaid:boolean, unit:string|null}} `unit`: the typed unit to pre-select, else null
 */
export function lotScope({ units, view, ownership = null, wholeBuilding = false, unit = null, typedUnit = null, listedUnits = [] }) {
  const open = !ownership && !wholeBuilding && !unit && Number(units) >= 2;
  const pick = open && typedUnit ? listedUnits.find((u) => unitsMatch(u, typedUnit)) ?? null : null;
  return { unsaid: open && !pick && view !== 'condo', unit: pick };
}

/**
 * A link that reopens the estimator on exactly this parcel with the same scope: the property key in the query, the address in the
 * fragment (never sent to a server). Null without a Los Angeles County property key.
 * @param {{propertyKey:string|null, address:string, scope:string|null, unit?:string|null}} p
 */
export function reopenLink({ propertyKey, address, scope, unit = null }) {
  if (!propertyKey || !/^lac-ain:\d{10}$/.test(propertyKey)) return null;
  const q = new URLSearchParams({ feasible: '1', parcel: propertyKey, ...(scope ? { scope } : {}), ...(scope === 'unit' && unit ? { unit: String(unit) } : {}) });
  return `${ESTIMATOR_URL}?${q.toString()}#${new URLSearchParams({ address: String(address ?? '').slice(0, 300) }).toString()}`;
}

/**
 * What a reopen link's scope means for this property, as the page's own scope buttons say it (review #16): 'unit' -> one unit ('condo');
 * 'whole' -> the house with its second home ('single_family') when the record reads as a house with a possible ADU, else the whole
 * building ('multi_family'). Null for anything else. The building's classification is never changed by the scope.
 * @param {string|null} scope @param {any} profile
 */
export function ownChoiceForScope(scope, profile) {
  if (scope === 'unit') return 'condo';
  if (scope !== 'whole') return null;
  const at = profile?.attributes ?? {};
  const units = val(at.units);
  const houseAdu = Number(units) === 2 && val(at.property_type) === 'single_family' && (val(at.adu_area_sqft) !== null || val(at.adu_present) === true);
  return houseAdu ? 'single_family' : 'multi_family';
}

/**
 * Null, so nothing can be handed over, when the parcel has 2+ homes and `ownership` is not said: the totals would be the whole lot's, and
 * the reader prints them as the owner's.
 */
export function buildSummary({ profile, address, residence, feasibility, ranking, opps, now, netLo = null, netHi = null, grossLo = null, grossHi = null, ownership = null, unit = null, linkScope = null }) {
  const at = profile?.attributes ?? {};
  if (!ownership && Number(val(at.units)) >= 2) return null;
  // the unit: what the page holds, else the label the owner typed on the property list (review #16)
  if (ownership === 'condo' && !unit && typeof val(at.unit_label) === 'string') unit = cleanUnit(val(at.unit_label));
  const rows = new Map((ranking ?? []).map((r) => [r.id, r]));
  const byId = new Map((opps ?? []).map((o) => [o.id, o]));
  /** @type {Set<string>} */
  const all = new Set();
  const options = (feasibility?.assessments ?? []).map((/** @type {any} */ a) => {
    const r = rows.get(a.id);
    const o = byId.get(a.id);
    const sources = [...new Set([
      ...((o?.feasibility?.rules ?? []).filter((/** @type {any} */ x) => x.verified && x.sourceUrl).map((/** @type {any} */ x) => x.sourceUrl)),
      ...((r?.deductions ?? []).filter((/** @type {any} */ d) => d.sourceUrl).map((/** @type {any} */ d) => d.sourceUrl)),
      ...(r?.cap?.sourceUrl ? [r.cap.sourceUrl] : []),
      ...(r?.notPermitted?.sourceUrl ? [r.notPermitted.sourceUrl] : []),
    ])].sort();
    sources.forEach((s) => all.add(s));
    const priceSource = a.figure?.priceRange ? (a.figure.priceRange.sourceUrl ?? 'https://insideairbnb.com/get-the-data/') : null;
    if (priceSource) all.add(priceSource);
    if (a.benchmark?.sourceUrl) all.add(a.benchmark.sourceUrl);
    return {
      id: a.id, label: a.label, feasible: a.feasible, excludedBecause: a.excludedBecause,
      legal: { status: a.legal.status, text: a.legal.text },
      physical: { status: a.physical.status, text: a.physical.text },
      grossCentsPerYear: a.figure ? range(a.figure.grossLo, a.figure.grossHi) : null,
      netCentsPerYear: a.figure ? range(a.figure.netLo, a.figure.netHi) : null,
      assumptions: a.assumptions.map((/** @type {any} */ x) => ({ key: x.key, label: x.label, value: x.value, unit: x.unit, assumed: x.assumed, source: x.source })),
      costsNotIncluded: a.costs.notIncluded,
      conflictsWith: a.conflicts.map((/** @type {any} */ c) => c.id),
      // the stay market the option belongs to: 'short' (under 30 nights), 'mid' (30+ day stay), 'lease' (12-month lease), null otherwise
      stay: a.stay ?? null,
      // when the price came from listed asking prices (Inside Airbnb): the middle half of those prices and the gross at its two ends
      priceRange: a.figure?.priceRange ? { kind: a.figure.priceRange.kind ?? 'listed', source: a.figure.priceRange.source ?? null, sourceUrl: priceSource, lowCents: a.figure.priceRange.loCents, highCents: a.figure.priceRange.hiCents, per: a.figure.priceRange.unit,
        grossCentsPerYear: range(a.figure.priceRange.grossAtLowPrice, a.figure.priceRange.grossAtHighPrice), adjustments: a.figure.priceRange.adjustments, caveats: a.figure.priceRange.caveats } : null,
      // where the price itself came from: 'default assumption' (no reusable local price source), 'listed asking price', 'area rent' or 'commercial comparison', or the owner's own
      priceBasis: priceBasisOf(a),
      // a benchmark shown beside the option and NOT used as its price (HUD's area gross rent for a lease): kind, source, monthly cents, label
      benchmark: a.benchmark ? { kind: a.benchmark.kind, source: a.benchmark.source, sourceUrl: a.benchmark.sourceUrl, monthlyCents: a.benchmark.monthlyCents, per: a.benchmark.per, label: a.benchmark.label } : null,
      sources: [...sources, ...(priceSource ? [priceSource] : []), ...(a.benchmark?.sourceUrl ? [a.benchmark.sourceUrl] : [])], confidence: a.confidence,
    };
  });
  return {
    schema: SUMMARY_SCHEMA,
    generatedAt: now,
    address: String(address ?? '').slice(0, 300),
    parcelId: val(at.apn) ?? val(at.parcel_id) ?? null,
    // the shared property identity key (lac-ain:<AIN>) when the assessor record matched; null otherwise
    propertyKey: typeof val(at.property_key) === 'string' ? val(at.property_key) : null,
    // the local rules the estimator applied: from the assessor record's city, not the mailing city
    rulesPlace: val(at.jurisdiction) ? { city: val(at.jurisdiction).city ?? null, unincorporated: Boolean(val(at.jurisdiction).unincorporated), county: val(at.jurisdiction).county ?? null } : null,
    ownershipScope: scopeOf(ownership),
    // what the link that opened the estimator said the owner controls ({scope, unit}), echoed as received; null when none
    ownershipScopeFromLink: linkScope && (linkScope.scope === 'whole' || linkScope.scope === 'unit') ? { scope: linkScope.scope, unit: linkScope.unit ?? null } : null,
    unit: ownership === 'condo' && unit ? String(unit) : null,
    reopenLink: reopenLink({ propertyKey: typeof val(at.property_key) === 'string' ? val(at.property_key) : null, address: String(address ?? ''), scope: scopeOf(ownership), unit: ownership === 'condo' ? unit : null }),
    property: {
      useType: fact(at.property_type), units: fact(at.units), bedrooms: fact(at.bedrooms), livingAreaSqft: fact(at.living_area_sqft), lotAreaSqft: fact(at.lot_area_sqft),
      backYardSqft: fact(at.usable_back_yard_sqft) ?? fact(at.back_yard_sqft), drivewaySqft: fact(at.driveway_area_sqft), garage: fact(at.garage_present), pool: fact(at.pool_present),
    },
    // what the owner said they own here: 'house', 'condo' (one unit in a building), 'building' (the whole building), 'land', or null (not said)
    ownership: ownership ?? null,
    case: residence === 'no' ? 'owner_does_not_live_here' : 'owner_lives_here',
    realisticNet: { centsPerYear: range(netLo, netHi), optionIds: feasibility?.selected ?? [], note: 'Feasible options only: allowed by a verified local rule, physically fits, has a figure. Costs not on file are not taken off.' },
    grossPotential: { centsPerYear: range(grossLo, grossHi), note: 'Before costs, every option with a figure, feasible or not. Not income to count on.' },
    options,
    sources: [...all].sort(),
    // listed asking prices are named only when an option really carries one (they are off by default; docs/listed-prices-private-testing.md)
    caveats: [`Occupancy is a planning assumption unless the owner entered their own. Prices are planning defaults unless an option has a priceRange (${options.some((o) => o.priceRange?.kind === 'listed') ? 'listed asking prices, or ' : ''}a commercial comparison) or the owner entered their own.`,
      ...(options.some((o) => o.priceRange?.kind === 'listed') ? ['Listed asking prices (Inside Airbnb, CC BY 4.0) are what hosts ask, not earnings or occupancy.'] : []),
      'A benchmark (HUD Fair Market Rent beside a 12-month lease) is an area-level gross rent including tenant-paid utilities; it is not used in any figure and is not net income.'],
  };
}

/** Form version of the compact summary (docs/HANDOFF.md section 2b). */
export const COMPACT_FORM_VERSION = 2;

/**
 * The compact form of a summary, for a link (#es=): the same schema id, so a reader of the full form reads it too, with `form: "compact"`.
 * Kept: identity (address, parcel, key, scope, rules place), the realistic net and gross potential, and per option its id, label, stay,
 * feasible, legal and physical status, gross and net, price basis and price range, conflicts, confidence and its sources BY ID into one
 * `sourceTable`. Dropped: assumption prose, adjustments, caveats and cost lists (the full summary, copied or downloaded, has them). If it is
 * still over the link limit, options that are not feasible are dropped (counted in `optionsLeftOut`), then the text of the legal status.
 * @param {any} full a buildSummary result @returns {any}
 */
export function compactSummary(full) {
  /** @type {string[]} */ const table = [];
  const idOf = (/** @type {string} */ url) => { let i = table.indexOf(url); if (i < 0) { table.push(url); i = table.length - 1; } return `s${i + 1}`; };
  const opt = (/** @type {any} */ o, /** @type {boolean} */ withText) => ({
    id: o.id, label: o.label, stay: o.stay, feasible: o.feasible,
    legal: withText ? { status: o.legal.status, text: String(o.legal.text ?? '').slice(0, 140) } : { status: o.legal.status },
    physical: { status: o.physical.status },
    grossCentsPerYear: o.grossCentsPerYear, netCentsPerYear: o.netCentsPerYear,
    priceBasis: o.priceBasis ?? null,
    priceRange: o.priceRange ? { kind: o.priceRange.kind, lowCents: o.priceRange.lowCents, highCents: o.priceRange.highCents, per: o.priceRange.per } : null,
    benchmark: o.benchmark ? { kind: o.benchmark.kind, monthlyCents: o.benchmark.monthlyCents, per: o.benchmark.per } : null,
    conflictsWith: o.conflictsWith, confidence: o.confidence,
    sources: [], sourceIds: (o.sources ?? []).map(idOf),
  });
  const build = (/** @type {any[]} */ options, /** @type {boolean} */ withText, /** @type {number} */ left) => {
    table.length = 0;
    const out = {
      schema: full.schema, form: 'compact', formVersion: COMPACT_FORM_VERSION, generatedAt: full.generatedAt, address: full.address, parcelId: full.parcelId,
      propertyKey: full.propertyKey ?? null, rulesPlace: full.rulesPlace ?? null, ownership: full.ownership, ownershipScope: full.ownershipScope ?? null, unit: full.unit ?? null,
      ownershipScopeFromLink: full.ownershipScopeFromLink ?? null, case: full.case,
      realisticNet: { centsPerYear: full.realisticNet.centsPerYear, optionIds: full.realisticNet.optionIds, note: 'Feasible options only.' },
      grossPotential: { centsPerYear: full.grossPotential.centsPerYear, note: 'Before costs; not income to count on.' },
      options: options.map((o) => opt(o, withText)), optionsLeftOut: left,
      sourceTable: /** @type {Record<string,string>} */ ({}), sources: /** @type {string[]} */ ([]),
      caveats: [`Compact form: assumptions, adjustments and caveats are in the full summary. ${(full.options ?? []).some((/** @type {any} */ o) => o.priceRange?.kind === 'listed') ? 'Listed asking prices are not earnings; ' : ''}Occupancy is an assumption.`],
    };
    out.sourceTable = Object.fromEntries(table.map((u, i) => [`s${i + 1}`, u]));
    out.sources = [...table];
    return out;
  };
  const all = full.options ?? [];
  const fits = (/** @type {any} */ c) => encodeSummary(c).length <= MAX_SUMMARY_CHARS;
  let c = build(all, true, 0);
  if (fits(c)) return c;
  const keep = all.filter((/** @type {any} */ o) => o.feasible === 'yes' || (full.realisticNet.optionIds ?? []).includes(o.id));
  c = build(keep, true, all.length - keep.length);
  if (fits(c)) return c;
  return build(keep, false, all.length - keep.length);
}

/** Where City Pretty reads a summary: its page with #es=<encoded summary>. */
export const CITY_PRETTY_URL = 'https://city-pretty-phi.vercel.app/';
/** A link that opens City Pretty with the compact summary in the fragment; null when even the compact form is over the limit, or there is no summary. @param {any} full */
export function cityPrettyLink(full) {
  if (!full) return null;
  const enc = encodeSummary(compactSummary(full));
  return enc.length <= MAX_SUMMARY_CHARS ? `${CITY_PRETTY_URL}#es=${enc}` : null;
}

/** The summary as URL-safe text (base64url of UTF-8 JSON), for a link fragment. @param {any} summary */
export function encodeSummary(summary) {
  const bytes = new TextEncoder().encode(JSON.stringify(summary));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Read a summary back from encodeSummary's text, strictly: wrong schema, too long or not JSON gives null.
 * @param {string} text
 */
export function decodeSummary(text) {
  if (typeof text !== 'string' || !text || text.length > MAX_SUMMARY_CHARS || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4));
    const obj = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    return obj && obj.schema === SUMMARY_SCHEMA && Array.isArray(obj.options) ? obj : null;
  } catch { return null; }
}
