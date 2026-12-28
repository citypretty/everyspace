// One call for the Host Console's "add a property": the estimator's own lookup (county-path.js, exactly as the estimator page runs it)
// and its own earnings glue (the same steps as compute() in estimate/app.js, with the default goal), returned as a
// small, stable result. Nothing is measured, estimated or priced here: every number comes from the lookup or from /core.
// No DOM, no storage. The only global used is `fetch`, and only when `deps.fetch` is not given.
import { runCountyPath, runOlderPath, sessionFetch, mergeProfile, settleProfile, BUILDINGS_MAX_MS, EXTRAS_CAP_MS } from './county-path.js';
import { createProfile } from '../core/profile.js';
import { legalIncomeView, RULE_PLACES } from '../core/legal-income.js';
import { carriedOverrides } from '../core/handover.js';
import * as CORE_PARCEL from '../core/parcel.js';
import * as PP from '../core/property-profile.js';
import * as UA from './unit-adapter.js';
import { parseUnit, queryOptions, viewOfType, withUnit, TYPE_OF_VIEW } from './unit-adapter.js';
import { resolveProperty, displayAddress, parseTyped } from '../core/property-identity.js';
import { resolveTyped } from '../core/loose-address.js';
import { agreedRulesFrom, SHARED_NOTE, unitOfBuildingRecord } from '../core/identity-profile.js';
import { cityConflict, outsideAreaText } from '../core/place-check.js';
import { addressMismatch, directionDiffers, unitsMatch } from '../core/parcel.js';
import { priceInputs } from '../core/price-inputs.js';
import { ownChoiceForScope, WHOLE_LOT_LABEL } from '../core/handoff-summary.js';
import { addressForPart, answerFrom, namesSeveralUnits, partInputs, partOf, unitNotFoundText, viewOfPart, whichPart } from '../core/lot-scope.js';
import { summarize } from '../core/revenue.js';
import { unavailable } from '../core/provenance.js';
export { oneUnit, typedUnitOf } from '../core/lot-scope.js'; // the Host Console's panel reads typed units with these
import { askingInputs, loadAskingLib } from '../core/asking-inputs.js';

// the estimator page hands the adapter the core's unit reader at load (estimate/app.js); the same reader is used here
UA.useCoreParser(CORE_PARCEL.stripUnit ?? PP.parseUnit ?? null);

/** Same limit as the estimator page: the older path gets what is left of this after the county path. */
const MAIN_MAX_MS = 10000;
const MAX_ADDRESS = 300;

/** @typedef {'address'|'lot'|'buildings'|'photo'|'ideas'} StepKey */
/** @type {Array<[StepKey, string]>} */
const STEPS = [
  ['address', 'Finding the address'],
  ['lot', 'Reading the lot'],
  ['buildings', 'Measuring the house and yard'],
  ['photo', 'Looking at the photo'],
  ['ideas', 'Working out what could earn'],
];

/** The facts listed, in this order, with the estimator's own labels. Side yard is never listed. */
const FACTS = [
  ['lot_area_sqft', 'Lot size'], ['living_area_sqft', 'Home size'], ['bedrooms', 'Bedrooms'], ['bathrooms', 'Bathrooms'], ['year_built', 'Year built'],
  ['driveway_area_sqft', 'Driveway'], ['front_yard_sqft', 'Front yard (with driveway)'], ['usable_front_yard_sqft', 'Usable front yard'],
  ['back_yard_sqft', 'Back yard'], ['usable_yard_sqft', 'Usable yard'],
  ['roof_area_sqft', 'Roof area'], ['pool_present', 'Pool'],
];
/** The estimator's "Ready now" basis: the thing is already there. */
// "Easy" = no permit and no building work: what is already there, and what needs only small setup (on real lots almost
// every idea is the second kind, so counting only the first left the easy list empty).
const EASY_BASES = new Set(['existing', 'setup']);
// The fact that supports an idea when its own evidence list names none of the facts shown.
const WHY_FALLBACK = { backyard: ['back_yard_sqft', 'usable_yard_sqft'], yard_campsite: ['back_yard_sqft', 'usable_yard_sqft'], garden_plot: ['back_yard_sqft', 'usable_yard_sqft'],
  parking_spot: ['driveway_area_sqft'], rv_parking: ['driveway_area_sqft'], private_room: ['bedrooms'], pool: ['pool_present'] };
/** The bases of the estimator's "Needs a permit or building work" group (core/optimizer.js prefilter). */
const PERMIT_BASES = new Set(['permit', 'construction']);

const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }); // the estimator's number format
const hasValue = (a) => Boolean(a) && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined;
const abortError = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
const reasonOf = (signal) => signal?.reason ?? abortError();

/**
 * @param {string} address what the owner typed or picked
 * @param {{ fetch?: typeof fetch, now?: string, picked?: {lat:number,lng:number}|null, unit?: string|null, ownerType?: 'house'|'condo'|'building'|'land'|null, onProgress?: (step: {key: StepKey, label: string, done: boolean}) => void, signal?: AbortSignal, residence?: 'yes'|'no'|null, rulePlace?: string, assumptions?: import('../core/handover.js').Assumptions|null, listedPrices?: boolean, askingSource?: string, centresSource?: string }} [deps] listedPrices: the owner opted in to listed asking prices; askingSource: test seam, the module the tables come from
 * @returns {Promise<ScanResult>}
 */
export async function scanProperty(address, deps = {}) {
  const signal = deps.signal ?? null;
  if (signal?.aborted) throw reasonOf(signal);
  const work = run(address, deps, signal);
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(reasonOf(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then((v) => { signal.removeEventListener('abort', onAbort); if (signal.aborted) reject(reasonOf(signal)); else resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); });
  });
}

/** @typedef {ReturnType<typeof createProfile> & {geometry: object|null}} ScanProfile */
/** @typedef {{ ok: boolean, needsUnit: null | { units: Array<{unit: string, label: string}>, unitCount: number, missed?: {unit: string, address: string} }, address: string, parts: { street: string|null, city: string|null, state: string|null, zip: string|null }, type: 'house'|'condo'|'building'|'land'|null, facts: Array<any>, ideas: Array<any>, profile: ScanProfile|null, part?: import('../core/lot-scope.js').Part, lot?: {label: string, homes: number|null, typed: string|null, several: boolean, listed: string[], whole: 'house'|'building'}, shared?: {label: string, homes: number|null} }} ScanResult */

async function run(address, deps, signal) {
  const typedText = String(address ?? '').trim().slice(0, MAX_ADDRESS);
  const now = deps.now ?? new Date().toISOString();
  const progress = stepper(deps.onProgress, signal);
  const empty = (addr = typedText) => ({ ok: false, needsUnit: null, address: addr, parts: partsOf(addr), type: null, facts: [], ideas: [], profile: null });
  const ownerType = deps.ownerType && TYPE_OF_VIEW[deps.ownerType] ? deps.ownerType : null;
  const unit = ownerType === 'house' || ownerType === 'land' || ownerType === 'building' ? null : (deps.unit ? String(deps.unit) : null);
  try {
    progress.to(0);
    if (!typedText) { progress.end(); return empty(); }
    const fetchFn = sessionFetch(guard(deps.fetch ?? ((u, i) => fetch(u, i)), signal));
    // what the owner said rides on the lookup's query, as on the estimator page (lookupAnswers + queryOptions)
    const typed = parseUnit(typedText);
    if (namesSeveralUnits(typedText)) typed.unit = null; // "#1, 2" is not unit 1
    // a unit handed over by the estimator rides along only when the address names no other unit (review #3): when they differ, ask
    const handUnit = typeof deps.handUnit === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,9}$/.test(deps.handUnit) ? deps.handUnit : null;
    const sameUnit = (/** @type {any} */ a, /** @type {any} */ b) => String(a).replace(/^0+/, '').toUpperCase() === String(b).replace(/^0+/, '').toUpperCase();
    if (handUnit && !unit && typed.unit && !sameUnit(handUnit, typed.unit)) {
      progress.end();
      return { ...empty(), identity: { status: 'needs_confirmation', code: 'inputs_disagree', key: null, scope: 'unit', candidates: [],
        reason: `The unit handed over (Unit ${handUnit}) is not the unit in the address (Unit ${typed.unit}). Which one is yours? Check the address and scan again.` } };
    }
    const answers = {};
    if (ownerType) answers.ownerPropertyType = TYPE_OF_VIEW[ownerType];
    if (ownerType === 'building') answers.ownsWholeBuilding = true;
    else if (ownerType !== 'house' && ownerType !== 'land') { const u = unit ?? typed.unit ?? handUnit; if (u) answers.unit = u; }
    let queryOpts = queryOptions(answers);
    const limiter = { lastAt: null };
    const onStage = (s) => { if (s === 'records') progress.to(1); };
    const t0 = Date.now();

    // 1. Which property is this? The same shared identity rule as the estimator page (core/property-identity.js): exactly one assessor
    // parcel at the address, else the owner chooses, else the reason. Never another city, never a default.
    /** @type {{status:string, code:string|null, key:string|null, reason:string|null, scope:'whole'|'unit'|null, candidates:Array<{address:string, key:string|null}>}} */
    const handScope = deps.scope === 'whole' || deps.scope === 'unit' ? deps.scope : null;
    // what the host answered: here (a kind, or a unit picked from the list), else on the estimator page (its scope and unit). Which part of
    // the parcel is theirs is decided from it, the record and the typed address in core/lot-scope.js, below
    const answer = answerFrom(ownerType, unit) ?? (handScope === 'whole' ? { scope: 'whole' } : handScope === 'unit' || handUnit ? { scope: 'unit', unit: handUnit } : null);
    const handParcel = typeof deps.parcel === 'string' && /^lac-ain:\d{10}$/.test(deps.parcel) ? deps.parcel : null;
    // a unit given that is not on file here: said, with the address as given so the host can go on with facts they enter themselves
    const missedUnit = (/** @type {string} */ u) => ({ missed: { unit: u, address: withUnit(typed.base, `Unit ${u}`) } });
    const identity = { status: 'not_checked', code: null, key: null, reason: null, scope: answer?.scope ?? null, candidates: [] };
    let resolved = null, rulesFrom = null, rulesDisagree = false;
    const at = deps.picked && Number.isFinite(deps.picked.lat) && Number.isFinite(deps.picked.lng) ? { lat: deps.picked.lat, lng: deps.picked.lng } : {};
    try {
      // a parcel key handed over by the estimator is checked together with the address (both must agree, or the owner is asked)
      const { id, address } = await resolveTyped({ address: typed.base, ...(handParcel ? { parcel: handParcel } : {}), ...(answers.unit ? { unit: answers.unit } : {}), ...at }, { fetch: fetchFn, now, timeoutMs: 8000 });
      if (signal?.aborted) throw reasonOf(signal);
      typed.base = address; // the same address with its commas
      // this result has words only, no list to press: the addresses suggested go in the sentence
      if (id.code === 'address_suggestions') id.reason = `We could not find that exact address. Did you mean ${id.candidates.slice(0, 3).map((c) => c.siteAddress).join(' or ')}? Type yours that way and scan again.`;
      Object.assign(identity, { status: id.status, code: id.code, reason: id.reason, candidates: (id.candidates ?? []).slice(0, 5).map((c) => ({ address: String(c.siteAddress ?? ''), key: c.key ?? null })) });
      const units = id.code === 'several_units' || id.code === 'unit_not_found';
      if (id.status === 'matched') { resolved = id.property; identity.key = id.property.key; }
      else if (units && !answers.ownsWholeBuilding && handScope !== 'whole') {
        progress.to(1); progress.end();
        const us = (id.candidates ?? []).filter((c) => c.unit).map((c) => ({ unit: String(c.unit), label: `Unit ${c.unit}` }));
        return { ...empty(), ok: true, identity, needsUnit: { units: us, unitCount: id.candidateCount, ...(id.code === 'unit_not_found' && answers.unit ? missedUnit(String(answers.unit)) : {}) } };
      } else if (units) {
        // the whole complex (the owner said so here, or the estimator's scope said so): the county lookup reads it as a whole building
        if (!answers.ownsWholeBuilding) { answers.ownsWholeBuilding = true; queryOpts = queryOptions(answers); }
        // the whole of a condominium complex: its rules city from its unit records when they all agree (as the estimator page)
        const unitCand = agreedRulesFrom(id.candidates ?? []);
        rulesDisagree = !unitCand;
        if (unitCand) { const u = await resolveProperty({ parcel: unitCand }, { fetch: fetchFn, now, timeoutMs: 8000 }); if (u.status === 'matched') rulesFrom = u.property; }
      } else if (id.code === 'service_error') identity.status = 'not_checked'; // the county parcel service did not answer: the older lookup, said so
      else if (!(id.status === 'outside_coverage' && (() => { const t = parseTyped(typed.base); return t.ok && t.state && t.state !== 'CA'; })())) {
        // asked or not found: nothing is opened for the owner here; the reason and any candidates go back with the result
        progress.end();
        return { ...empty(), identity };
      }
    } catch (e) { if (signal?.aborted) throw e; identity.status = 'not_checked'; }

    let out = null;
    try {
      const c = resolved
        ? await runCountyPath(displayAddress(resolved), { photoMs: BUILDINGS_MAX_MS, mapMs: EXTRAS_CAP_MS, queryOpts, fetch: fetchFn, now, onStage, resolved })
        : await runCountyPath(typed.base, { photoMs: BUILDINGS_MAX_MS, mapMs: EXTRAS_CAP_MS, rulesFrom, rulesDisagree, queryOpts, fetch: fetchFn, now, onStage, nominatimLimiter: limiter, ...(deps.picked ? { picked: deps.picked } : {}) });
      if (c.kind === 'ok' || c.kind === 'confirm' || c.kind === 'unit') out = c;
    } catch (e) { if (signal?.aborted) throw e; /* the older path answers instead */ }
    // the parcel matched but its records could not be read: not an exact match on screen (review #13); the reason says try again
    if (resolved && !out) { progress.end(); return { ...empty(), identity: { ...identity, status: 'not_checked', code: 'records_unread', reason: 'The county records for this parcel could not be read just now, so it was not opened. Try again.' } }; }
    if (signal?.aborted) throw reasonOf(signal);
    if (!out) {
      out = await new Promise((resolve) => {
        const none = () => resolve({ kind: 'none', profile: createProfile(), pending: [] });
        const t = setTimeout(none, Math.max(500, MAIN_MAX_MS - (Date.now() - t0)));
        runOlderPath(typed.base, { fetch: fetchFn, now, onStage, nominatimLimiter: limiter })
          .then((r) => { clearTimeout(t); resolve(r); }, () => { clearTimeout(t); none(); });
      });
    }
    if (signal?.aborted) throw reasonOf(signal);

    if (out.kind === 'unit') {
      progress.to(1); progress.end();
      const matched = String(out.matchedAddress ?? typedText);
      return { ...empty(matched), ok: true, identity, needsUnit: { units: out.units.map((u) => ({ unit: String(u.unit), label: String(u.label) })), unitCount: out.unitCount } };
    }
    // a near match ("is this your property?") or several parcels: nothing is taken as the owner's without them saying so.
    // The matched address is given back; calling again with it exactly is the owner's "yes".
    if (out.kind === 'confirm') { progress.end(); return { ...empty(String(out.matchedAddress ?? typedText)), identity }; }
    if (out.kind !== 'ok') { progress.end(); return { ...empty(), identity }; }
    // the identity did not open it (the parcel service did not answer): the estimator's checks apply (review #2). Never another city than
    // the one typed, and never another parcel than the one handed over.
    if (!resolved) {
      const at2 = out.profile?.attributes ?? {};
      const matched = hasValue(at2.address) && typeof at2.address.value === 'string' ? at2.address.value : null;
      const pid = hasValue(at2.parcel_id) ? String(at2.parcel_id.value).replace(/-/g, '') : null;
      if (handParcel && pid !== handParcel.slice('lac-ain:'.length)) {
        progress.end();
        return { ...empty(), identity: { ...identity, status: 'not_checked', reason: `The parcel number handed over (${handParcel.slice('lac-ain:'.length)}) could not be confirmed${pid ? `: the lookup found parcel ${pid}` : ''}, so nothing was opened. Try again.` } };
      }
      const fips = hasValue(at2.jurisdiction) ? at2.jurisdiction.value?.countyFips ?? null : null;
      const c = matched ? cityConflict(typed.base, matched, { countyFips: fips, sameStreet: !addressMismatch(typed.base, matched) }) : null;
      if (!c && matched && directionDiffers(typed.base, matched)) { progress.end(); return { ...empty(), identity: { ...identity, status: 'not_checked', reason: `We found ${matched}: the direction (N, S, E or W) is not as typed, so nothing was opened. Type it that way if it is yours.` } }; }
      if (c) { progress.end(); return { ...empty(), identity: { ...identity, status: 'not_checked', reason: outsideAreaText(c, /** @type {string} */ (matched)) } }; }
    }

    // the record found is another unit's own (the parcel check did not answer, so it was not caught there): never opened, never its figures
    const given = partInputs(out.profile, typedText), found = whichPart({ ...given, answer });
    if (found.scope === 'unit_not_found') {
      progress.end();
      const u = String(found.unit), rec = String(given.recordUnit);
      return { ...empty(), ok: true, identity: { ...identity, status: 'needs_confirmation', code: 'unit_not_found', scope: 'unit', reason: unitNotFoundText(u, rec) },
        needsUnit: { units: [{ unit: rec, label: `Unit ${rec}` }], unitCount: 1, ...missedUnit(u) } };
    }

    progress.to(2);
    const pending = out.pending ?? [];
    const outlines = await Promise.all(pending.filter((p) => p && p.promise && p.part !== 'extras').map((p) => p.promise));
    if (signal?.aborted) throw reasonOf(signal);
    progress.to(3);
    await Promise.all(pending.filter((p) => p && p.promise && p.part === 'extras').map((p) => p.promise));
    if (signal?.aborted) throw reasonOf(signal);
    // every part applied in the lookup's own order (settleProfile), then what the owner said they own on top (as the page's chooseOwn does)
    const settled = await settleProfile(out);
    const owner = ownerType ? { property_type: { value: TYPE_OF_VIEW[ownerType], at: now } } : {};
    const geometry = outlines.reduce((last, part) => part?.geometry ?? last, null);

    progress.to(4);
    // whole property or one unit: core/lot-scope.js decides, for this scan and for the estimator page alike
    const inputs = partInputs(settled, typedText), { homes } = inputs, part = whichPart({ ...inputs, answer });
    identity.scope = part.scope === 'unit' ? 'unit' : part.source === 'host' ? 'whole' : null;
    const pt = settled.attributes.property_type;
    const type = viewOfPart(part, { said: ownerType, record: hasValue(pt) ? viewOfType(pt.value) : null });
    const lot = part.scope === 'whole_unsaid' ? { label: WHOLE_LOT_LABEL, homes, typed: inputs.typedUnit, several: inputs.several, listed: inputs.listedUnits, whole: ownChoiceForScope('whole', settled) === 'single_family' ? 'house' : 'building' } : null;
    const shared = part.scope === 'unit' && Number(homes) >= 2 ? { label: SHARED_NOTE, homes } : null;
    // one unit of a parcel with several homes is a condo to every rule below, as when the owner says so on the estimator page
    if (shared && !owner.property_type) owner.property_type = { value: TYPE_OF_VIEW.condo, at: now };
    // the listed asking prices, by the same rule as the estimator page (core/asking-inputs.js): only when the caller opted in
    // (deps.listedPrices === true, from ?listed=insideairbnb) and the aggregate file is present; otherwise none, and the file is never requested
    let asking = null;
    if (deps.listedPrices === true) {
      try { const lib = await loadAskingLib(deps.askingSource ?? undefined, deps.centresSource ?? undefined); asking = lib ? askingInputs({ ...settled, attributes: { ...settled.attributes } }, { view: type }, lib).asking : null; } catch { asking = null; }
    }
    if (signal?.aborted) throw reasonOf(signal);
    const findings = summarizeScanProfile({ ...settled, geometry }, { type, part, owner, now, residence: deps.residence ?? null, rulePlace: deps.rulePlace ?? '', assumptions: deps.assumptions ?? null, asking });
    progress.end();
    const a = findings.profile.attributes.address;
    const addr = addressForPart(part, homes, hasValue(a) ? String(a.value) : typedText);
    return { ok: true, needsUnit: null, address: addr, parts: partsOf(addr), type, part, identity, ...findings, ...(lot ? { lot } : {}), ...(shared ? { shared } : {}) };
  } catch (e) {
    if (signal?.aborted) throw reasonOf(signal);
    progress.end();
    return empty();
  }
}

/**
 * Rebuild findings from a profile in memory. As in the estimator, map corrections
 * overlay the looked-up attributes while the original outlines stay available for Reset.
 * @param {ScanProfile} base
 * @param {{type?: ScanResult['type'], part?: ScanResult['part'], owner?: Record<string, {value:any, unit?:string, at?:string}>, now?: string}} [opts]
 */
export function summarizeScanProfile(base, { type = undefined, part = undefined, owner = {}, now = new Date().toISOString(), residence = null, rulePlace = '', assumptions = null, asking = base?.asking ?? null } = {}) {
  part ??= partOf(base, { answer: answerFrom(type) }); // the scan hands its own scope over; without it the same function (core/lot-scope.js) reads it
  if (type === undefined) { const a = base.attributes.property_type; type = viewOfPart(part, { record: hasValue(a) ? viewOfType(a.value) : null }); }
  // the estimate's "my HOA does not allow rentals" answer, handed over: only that restrictive answer travels, and only for a condo
  const hoa = assumptions?.hoaNo === true && type === 'condo' && !owner.hoa_allows_rentals ? { hoa_allows_rentals: { value: 'no', at: now } } : {};
  // the listed asking prices found by the scan ride with the profile, so a later recount (an owner edit) keeps the same prices
  const merged = mergeProfile(base, {}, { ...owner, ...hoa }, now);
  // one unit: a whole-building record's totals and the shared lot are not the unit's (the estimator's rule, core/identity-profile.js; review #1)
  const own = unitOfBuildingRecord(merged, base.attributes, part);
  const profile = { ...own, geometry: base.geometry ?? null, ...(asking ? { asking } : {}) };
  const facts = factsOf(profile);
  const { ideas, income } = incomeOf(profile, type, facts, now, residence === 'yes' || residence === 'no' ? residence : null, rulePlace || '', assumptions, asking);
  return { profile, facts, ideas, income };
}

/** An address with this unit in it: unchanged when it already names it, else with it in place of any other. @param {string} address @param {string} unit */
export function addressWithUnit(address, unit) {
  const at = parseUnit(address);
  return at.unit && unitsMatch(at.unit, unit) ? address : withUnit(at.base, `Unit ${unit}`);
}

/**
 * A scan left open ("which part is yours?") with the host's answer, from what the scan already found: the same part, view and figures as
 * scanning again with that answer, with nothing to wait for. A scan that is not open comes back as it is.
 * @param {any} scan a ScanResult @param {'whole'|'unit'} said @param {{now?: string, residence?: any, rulePlace?: string, assumptions?: any}} [opts]
 */
export function answerScan(scan, said, opts = {}) {
  const { lot, ...rest } = scan ?? {};
  if (!lot || !scan.profile) return scan;
  const part = whichPart({ homes: lot.homes, typedUnit: lot.typed, answer: said === 'whole' ? { scope: 'whole' } : { scope: 'unit', unit: lot.typed } });
  const own = said === 'whole' ? lot.whole : 'condo', type = viewOfPart(part, { said: own });
  const owner = { property_type: { value: TYPE_OF_VIEW[own], at: opts.now ?? new Date().toISOString() } };
  // a building's roof is not estimated until its roof type is known (core/property-profile.js), so a house's estimate does not carry over
  const roof = scan.profile.attributes.roof_area_sqft;
  const base = own === 'building' && roof?.tag === 'estimated' ? { ...scan.profile, attributes: { ...scan.profile.attributes, roof_area_sqft: unavailable('a building\'s roof area needs its roof type', roof.source) } } : scan.profile;
  return { ...rest, type, part, identity: { ...scan.identity, scope: said }, ...summarizeScanProfile(base, { ...opts, type, part, owner }), ...(said === 'unit' ? { shared: { label: SHARED_NOTE, homes: lot.homes } } : {}) };
}

/** Steps in order: each one started (done:false) and ended (done:true) once; moving on ends the open one first. */
function stepper(onProgress, signal) {
  let open = -1, reached = -1;
  const say = (i, done) => { if (signal?.aborted || typeof onProgress !== 'function') return; try { onProgress({ key: STEPS[i][0], label: STEPS[i][1], done }); } catch { /* display only */ } };
  return {
    to(i) {
      if (i <= reached) return;
      if (open >= 0) { say(open, true); open = -1; }
      for (let j = reached + 1; j <= i; j++) { say(j, false); if (j < i) say(j, true); }
      open = i; reached = i;
    },
    end() { if (open >= 0) { say(open, true); open = -1; } },
  };
}

/** A fetch that stops every request once `signal` is aborted. */
function guard(base, signal) {
  if (!signal) return base;
  return (url, init = {}) => {
    if (signal.aborted) return Promise.reject(reasonOf(signal));
    const ctl = new AbortController();
    const kill = () => ctl.abort();
    signal.addEventListener('abort', kill, { once: true });
    init.signal?.addEventListener('abort', kill, { once: true });
    if (init.signal?.aborted) ctl.abort();
    return Promise.resolve().then(() => base(url, { ...init, signal: ctl.signal })).finally(() => signal.removeEventListener('abort', kill));
  };
}

/** Street, city, state and ZIP read from the address text; null for any part it does not have. */
function partsOf(addr) {
  const segs = String(addr ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const out = { street: null, city: null, state: null, zip: null };
  if (!segs.length) return out;
  const rest = [];
  for (const s of segs.slice(1)) {
    const m = /^([A-Za-z]{2})(?:\s+(\d{5})(?:-\d{4})?)?$/.exec(s);
    const z = /^(\d{5})(?:-\d{4})?$/.exec(s);
    if (m && !out.state) { out.state = m[1].toUpperCase(); if (m[2]) out.zip = m[2]; } else if (z && !out.zip) out.zip = z[1]; else if (!/^(usa|us|united states)$/i.test(s)) rest.push(s);
  }
  out.street = segs[0];
  out.city = rest[0] ?? null;
  return out;
}

function factText(key, a) {
  const v = a.value;
  const about = a.tag === 'estimated' ? 'about ' : '';
  if (typeof v === 'boolean') return a.tag === 'estimated' ? (v ? 'Probably yes' : 'Probably no') : (v ? 'Yes' : 'No');
  if (key === 'year_built') return `${about}${String(v)}`;
  if (typeof v === 'number') return `${about}${nf.format(v)}${/_sqft$/.test(key) ? ' sq ft' : ''}`;
  return `${about}${String(v)}`;
}

/** Only values the lookup returned, in the stated order. Zero can describe a measured usable front yard. */
function factsOf(profile) {
  const out = [];
  for (const [key, label] of FACTS) {
    const a = profile.attributes[key];
    if (!hasValue(a) || a.hidden) continue;
    const v = a.value;
    if (typeof v === 'number' && !(Number.isFinite(v) && (v > 0 || (key === 'usable_front_yard_sqft' && v === 0)))) continue;
    if (typeof v !== 'number' && typeof v !== 'boolean' && !(typeof v === 'string' && v.trim())) continue;
    out.push({ key, label, value: v, unit: /_sqft$/.test(key) ? 'sqft' : null, text: factText(key, a), tag: a.tag, source: String(a.source ?? '') });
  }
  return out;
}

/** One plain sentence from a fact. */
function whyOf(f) {
  const n = f.value === 1 ? '' : 's';
  const est = f.tag === 'estimated';
  switch (f.key) {
    case 'lot_area_sqft': return `Your lot is ${f.text}.`;
    case 'living_area_sqft': return `Your home is ${f.text}.`;
    case 'bedrooms': return est ? `There are ${f.text} bedroom${n}.` : `The records show ${f.text} bedroom${n}.`;
    case 'bathrooms': return est ? `There are ${f.text} bathroom${n}.` : `The records show ${f.text} bathroom${n}.`;
    case 'year_built': return `The home was built in ${f.text}.`;
    case 'driveway_area_sqft': return `Your driveway is ${f.text}.`;
    case 'front_yard_sqft': return `Your front yard is ${f.text}.`;
    case 'back_yard_sqft': return `Your back yard is ${f.text}.`;
    case 'usable_yard_sqft': return `Your usable yard is ${f.text}.`;
    case 'roof_area_sqft': return `Your roof is ${f.text}.`;
    case 'pool_present': return f.value === true ? (est ? 'There seems to be a pool.' : 'There is a pool.') : '';
    default: return '';
  }
}

/**
 * What the page shows for each way to earn: the same pipeline as the estimator page (core/legal-income.js legalIncomeView, with its
 * defaults unless the estimate's own settings were handed over: goal "most net income", no investment ideas, no owner changes, unknown local rules allowed), then every idea it shows
 * outside the "needs a permit or building work" group. `residence` is the owner's answer to "Do you live here?" (null = not answered:
 * the "you live here" figure is shown with the "you do not live here" figure beside it). `rulePlace` is a place the owner chose when
 * the lookup found none.
 */
function incomeOf(profile, view, facts, now, residence, rulePlace, assumptions = null, asking = null) {
  const income = { residence, rulePlace, placeKnown: false, askPlace: false, rulesApplied: false, anyUnchecked: false, rulesCoverage: 'none', uncovered: [], residenceMatters: false, places: [], placeChoices: RULE_PLACES.map((p) => ({ id: p.id, label: p.label })), error: false };
  try {
    // `assumptions` = what the owner set on the estimator page and handed over (core/handover.js): typed numbers and the "What matters to you"
    // settings. Without it these are the page's defaults. The place of rules is `rulePlace` (the owner's answer here, first set from the estimate).
    const A = assumptions ?? {};
    // typed numbers are checked again here: only what a link may carry (price, volume, the owner's own costs), never a tax or fee
    const L = legalIncomeView(profile, { now, view, residence, rulePlace, overrides: carriedOverrides(A.overrides), goal: A.goal ?? 'max_net_income', includeInvestments: A.includeInvestments === true,
      onlyKnownRules: A.onlyKnownRules === true, noStrangers: A.noStrangers === true, maxUpfrontCents: typeof A.maxUpfrontCents === 'number' ? A.maxUpfrontCents : null,
      // the same feasibility selection as the estimator's default page: each option checked for rules and fit before its figure counts,
      // with the same sourced prices (listed asking prices when the table loaded; a commercial comparison for garage storage)
      feasibility: { assumptions: {}, demand: {}, ...priceInputs({ profile, now, view, asking }) } });
    const feasRows = new Map((L.main.feasibility?.assessments ?? []).map((a) => [a.id, a]));
    const invest = new Set(L.main.opt.investments);
    const byKey = new Map(facts.map((f) => [f.key, f]));
    const otherRows = L.other ? new Map(L.other.ranking.map((r) => [r.id, r])) : null;
    const rowById = new Map(L.main.ranking.map((r) => [r.id, r]));
    const idea = (o) => {
      const r = rowById.get(o.id);
      const f = facts.find((x) => (o.evidence ?? []).includes(x.key) && whyOf(x))
        ?? (WHY_FALLBACK[o.baseId ?? o.id] ?? []).map((k) => byKey.get(k)).find((x) => x && whyOf(x));
      return { key: o.id, label: String(o.label), basis: o.basis, easy: EASY_BASES.has(o.basis), stay: o.stay ?? null,
        lowCents: r?.status === 'estimated' ? r.netLowCentsPerYear : null, highCents: r?.status === 'estimated' ? r.netHighCentsPerYear : null,
        why: f ? whyOf(byKey.get(f.key)) : '', net: r ? netOf(r, otherRows?.get(o.id) ?? null) : null,
        // false: no verified local rule was applied to this figure, and the page says so next to it
        rulesApplied: r ? r.rulesApplied === true : false,
        // 'full' | 'none' for this one figure, and why none: 'not_checked' | 'long_stay' | 'no_rule_on_file' (core: uncheckedReason)
        rulesCoverage: r?.rulesApplied === true ? 'full' : 'none', uncheckedReason: r && r.rulesApplied !== true ? (r.uncheckedReason ?? 'not_checked') : null,
        ...feasOf(feasRows.get(o.id)) };
    };
    const held = L.hold.filter((o) => !PERMIT_BASES.has(o.basis));
    const out = [...L.main.opps.filter((o) => !invest.has(o.id)).map(idea),
      // the options a building owner sees waiting for "how many units could you offer" are shown without a number
      ...held.map((o) => ({ key: o.id, label: String(o.label), basis: o.basis, easy: EASY_BASES.has(o.basis), stay: o.stay ?? null, lowCents: null, highCents: null, why: '', net: null, rulesApplied: false, rulesCoverage: 'none', uncheckedReason: 'not_checked' }))];
    const rank = (i) => (i.net?.status === 'not_permitted' ? 1 : 0);
    out.sort((a, b) => (a.easy !== b.easy ? (a.easy ? -1 : 1)
      : rank(a) !== rank(b) ? rank(a) - rank(b)
        : (a.highCents ?? -Infinity) !== (b.highCents ?? -Infinity) ? ((b.highCents ?? -Infinity) > (a.highCents ?? -Infinity) ? 1 : -1)
          : a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    const shown = out.filter((i) => i.net?.status === 'estimated');
    Object.assign(income, { placeKnown: L.placeKnown, askPlace: !L.placeKnown, rulesApplied: L.places.length > 0,
      anyUnchecked: shown.some((i) => !i.rulesApplied),
      // over every figure on show: 'full' (rules applied to all), 'partial' (a known place's rules applied to some; the others named),
      // 'none' (to none of them, or no place known)
      rulesCoverage: !shown.length ? 'none' : shown.every((i) => i.rulesApplied) ? 'full' : shown.some((i) => i.rulesApplied) ? 'partial' : 'none',
      uncovered: shown.filter((i) => !i.rulesApplied).map((i) => ({ key: i.key, label: i.label, reason: i.uncheckedReason })),
      residenceMatters: L.residenceMatters, places: L.places,
      // the realistic net over the options confirmed feasible (the estimator's default headline); null when none is confirmed yet
      feasibleNet: feasibleNetOf(L.main.feasibility), pricesSourced: (L.main.feasibility?.assessments ?? []).some((x) => x.figure?.priceRange?.kind === 'listed'), /* a listed price actually used (review #15) */ removed: (L.main.feasibility?.removed ?? []).map((x) => ({ label: x.label, reason: x.reason })) });
    return { ideas: out, income };
  } catch {
    income.error = true;
    return { ideas: [], income };
  }
}

/** An option's feasibility as the estimator shows it: feasible yes/no/unknown, in the realistic net or not, and why it is left out. */
function feasOf(a) {
  if (!a) return { feasible: 'unknown', inNet: false, feasibleWhy: 'Not checked' };
  return { feasible: a.feasible, inNet: a.inNet === true, feasibleWhy: a.feasible === 'yes' ? (a.inNet ? 'In the realistic net' : String(a.notInNet ?? 'Feasible, not in this total')) : String((a.excludedBecause ?? [])[0] ?? 'Not known') };
}
/** The realistic net (feasible options only), baseline year, as the estimator's default headline. */
function feasibleNetOf(f) {
  if (!f || !f.selected?.length) return null;
  // the same sum as the estimator page's headline (estimate/app.js rangesOf)
  return { lowCents: summarize(f.estimates, f.selected, 'conservative').noiCentsPerYear, highCents: summarize(f.estimates, f.selected, 'optimistic').noiCentsPerYear, options: [...f.selected] };
}

/** One option's money story, as plain data for the page: net, what was taken off (with sources), the cap, or why it is not permitted. */
function netOf(r, other) {
  const side = (x) => (!x ? null : x.status === 'estimated' ? { status: 'estimated', netCents: x.netCentsPerYear, lowCents: x.netLowCentsPerYear, highCents: x.netHighCentsPerYear }
    : x.status === 'not_permitted' ? { status: 'not_permitted', reason: x.notPermitted?.reason ?? '', source: x.notPermitted?.source ?? '', sourceUrl: x.notPermitted?.sourceUrl ?? null }
      : { status: x.status });
  return {
    status: r.status, rules: r.rules, rulesText: r.rulesText, confidence: r.confidenceLabel, defaults: r.defaults, sourced: (r.sourced ?? []).map((x) => ({ ...x })),
    grossCents: r.grossCentsPerYear, netCents: r.netCentsPerYear, netIfTaxOnTopCents: r.netIfTaxOnTopCentsPerYear,
    deductions: r.deductions.map((d) => ({ kind: d.kind, label: d.label, cents: d.cents, subtracted: d.subtracted, source: d.source ?? '', sourceUrl: d.sourceUrl ?? null, toVerify: d.toVerify === true, planningDefault: d.planningDefault === true })),
    cap: r.cap ? { nights: r.cap.nights, uncapped: r.cap.uncapped, value: r.cap.value, label: r.cap.label, source: r.cap.source, sourceUrl: r.cap.sourceUrl ?? null,
      ...(r.cap.quantity ? { quantity: r.cap.quantity, perUnitNights: r.cap.perUnitNights, perUnitUncapped: r.cap.perUnitUncapped } : {}) } : null,
    notIncluded: [...(r.notIncluded ?? [])], notAvailable: r.notAvailable ?? null,
    notPermitted: r.notPermitted ? { reason: r.notPermitted.reason, source: r.notPermitted.source, sourceUrl: r.notPermitted.sourceUrl ?? null } : null,
    ifNotLiving: side(other),
  };
}
