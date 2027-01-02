// Everyspace public income estimator. UI and glue only: every number shown comes from the /core modules.
// Nothing the visitor types is stored (no localStorage, cookies, analytics or account); everything lives in memory.
// Network: address suggestions while typing (address-suggest.js) and, only after an explicit submit, the property lookup
// (county-path.js): Los Angeles County's public services first, the older OpenStreetMap path only when those cannot answer.
// The property screen appears as soon as the address and the parcel records are in; building-derived values and the
// optional map extras fill in afterwards without moving focus or replacing anything the owner typed.
import { runCountyPath, runOlderPath, sessionFetch, mergeProfile } from './county-path.js';
import { attachAddressSuggest, getPickedLocation, setPickedLocation, getPickedDifference } from './address-suggest.js';
import { createProfile } from '../core/profile.js';
import { unavailable as unavailableValue } from '../core/provenance.js';
import { confidenceLabel, NOT_CHECKED, NO_POOL_PERMIT, POOL_ASKS } from '../core/provenance.js';
import { defaultInputs, withOverrides, estimateOpportunity, summarize, INPUT_KEYS } from '../core/revenue.js';
import { GOALS } from '../core/optimizer.js';
import { encodeAssumptions } from '../core/handover.js';
import { storageSummary } from '../core/commercial-prices.js';
import { legalIncomeView, RULE_PLACES, figureRulesApplied, uncheckedReason } from '../core/legal-income.js';
import { SCENARIO_NAMES } from '../core/data/scenarios.js';
import { NO_LOCAL_DATA } from '../core/asset-types.js';
import { DEFAULT_SOURCE } from '../core/data/assumptions.js';
import { initQuestions, REASSURE } from './questions.js'; // owner questions: the guided card lives in questions.js
import { initLotMap, photoUrl } from './lot-map.js';
import { initContextMap } from './context-map.js';
import * as OPP from '../core/opportunities.js';
import { countEstimate, noteSource } from '../core/site-counts.js';
import * as PP from '../core/property-profile.js';
import * as UA from './unit-adapter.js';
import { parseUnit, unitRequest, queryOptions, viewOfType, OWN_CHOICES, TYPE_OF_VIEW, CONDO_FACTS, BUILDING_FACTS, LAND_FACTS, BUILDING_TOTAL_LABELS, ROOF_TYPES, HOA_CHOICES, LINE_LABELS, quantityOf, quantityWords, perUnitYearCents, withUnit } from './unit-adapter.js';
import * as CORE_PARCEL from '../core/parcel.js';
import { listingStatus } from '../core/listing-status.js';
import { keptSearch, linkIdentity, switchOn } from '../core/url-switches.js';
import { cityConflict, outsideAreaText } from '../core/place-check.js';
import { assumptionsWith, FEASIBILITY_ASSUMPTIONS } from '../core/feasibility.js';
import { priceInputs } from '../core/price-inputs.js';
import { LA_COUNTY_FIPS, verifiedCountyFips } from '../core/price-coverage.js';
import { buildSummary, cityPrettyLink, encodeSummary, homesTotalLabel, ownChoiceForScope, scopeWord, WHOLE_LOT_LABEL } from '../core/handoff-summary.js';
import { addressForPart, answerFrom, namesSeveralUnits, oneUnit, partInputs, unitNotFoundText, viewOfPart, whichPart } from '../core/lot-scope.js';
import { resolveProperty, PARCEL_SERVICE, displayAddress, parseTyped, placeInCoverage } from '../core/property-identity.js';
import { resolveTyped, findLoose, withSuggestions } from '../core/loose-address.js';
import { agreedRulesFrom, SHARED_LOT_KEYS, SHARED_NOTE, unitOfBuildingRecord } from '../core/identity-profile.js';
const PARCEL_CREDIT = PARCEL_SERVICE.credit;

// ---------------------------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowIso = () => new Date().toISOString();
/** What the page says when the county property service did not answer (never "we couldn't find that address"). */
const SERVICE_DOWN = 'The county property service did not answer, so this address was not checked. This does not mean the address is wrong. Try again in a moment, or add the details yourself below.';
const safeId = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '_');
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const pct = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
/** Money from integer cents (formatting only). A value that is not a finite number is "not available", never "$0" or "$NaN". */
const money = (cents) => (typeof cents === 'number' && Number.isFinite(cents) ? usd0.format(cents / 100) : 'not available');
const money2 = (cents) => (typeof cents === 'number' && Number.isFinite(cents) ? usd2.format(cents / 100) : 'not available');
const dateText = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
};

// ---------------------------------------------------------------------------------------------------------------
// vocabulary
// ---------------------------------------------------------------------------------------------------------------
const TAG_WORDS = { measured: 'Measured', estimated: 'Estimated', 'owner-confirmed': 'You confirmed', unavailable: 'Not set' };
const TAG_CLASS = { measured: 'ok', estimated: 'warn', 'owner-confirmed': 'accent', unavailable: '' };
const TAG_HELP = {
  measured: 'Read from an official record or computed from a recorded outline.',
  estimated: 'Worked out by a rule of thumb. Change it if you know better.',
  'owner-confirmed': 'You entered or confirmed this value, so it is used instead of the planning default.',
  unavailable: 'Enter it to include it.',
};
const CONF_WORDS = { low: 'Low', medium: 'Medium', high: 'High' };
const GOAL_LABELS = {
  max_net_income: 'Most net income',
  min_upfront: 'Least money up front',
  min_effort: 'Least effort',
  privacy: 'Most privacy',
  fastest_payback: 'Fastest payback',
};
const GOAL_HELP = {
  max_net_income: 'The combination with the highest yearly net income.',
  min_upfront: 'The highest first-year cash after start-up costs.',
  min_effort: 'Only low-effort uses, then the highest net income.',
  privacy: 'Only uses that keep strangers out of your home, then the highest net income.',
  fastest_payback: 'The shortest time to earn back start-up costs.',
};
const BASIS_WORDS = { existing: 'Ready now', setup: 'Needs small setup', permit: 'Needs a permit first', construction: 'Needs building work first' };
const NOW_BASES = new Set(['existing', 'setup']);
const PROPERTY_TYPES = [
  ['single_family', 'Single-family home'], ['condo', 'Condo or apartment'], ['multi_family', 'Multi-family (2+ units)'],
  ['land', 'Vacant land'], ['commercial', 'Commercial'],
];

// ---- the owner's property list --------------------------------------------------------------------------------------
/** Always listed, in this order (an empty input when nothing was found). */
const FACT_ORDER = ['lot_area_sqft', 'living_area_sqft', 'bedrooms', 'bathrooms', 'floors', 'year_built', 'remodeled_year', 'roof_area_sqft', 'front_yard_sqft',
  'back_yard_sqft', 'yard_area_sqft', 'building_footprint_sqft', 'pool_present', 'parking_spaces', 'garage_present'];
/** Listed right after the yard lines, only when the lookup supplied a value (or the owner typed one). */
const AFTER_YARD = ['green_area_sqft', 'paved_area_sqft', 'pool_area_sqft', 'tree_cover_sqft'];
/** Listed after those when the profile has a value for them, in this order; any other owner-meaningful attribute follows. */
const MORE_ORDER = ['units', 'driveway_area_sqft', 'adu_present', 'adu_area_sqft', 'zoning', 'transit_distance_m'];
/** Never listed: map and record internals. Address and parcel number appear once in the heading. */
const HIDDEN = new Set(['property_type', 'unit_label', 'complex_lot_area_sqft', 'assigned_parking_spaces', 'storage_unit_present', 'balcony_present', 'hoa_allows_rentals', 'units_available_to_rent', 'laundry_room_present', 'roof_access_present', 'roof_type', 'side_yard_sqft', 'address', 'location', 'jurisdiction', 'parcel_id', 'parcel_boundary', 'use_code', 'use_type', 'buildings', 'place_id',
  'demand_generators', 'equipment_owned', 'lat', 'lng', 'apn']);
const HIDDEN_RE = /(^|_)(id|ids|code|codes|boundary|polygon|geometry|location|lat|lng|source|sources|url|count|counts|mapped|raw|fips|method)$/;
const LABELS = {
  lot_area_sqft: 'Lot size', living_area_sqft: 'Home size', bedrooms: 'Bedrooms', bathrooms: 'Bathrooms', floors: 'Floors', year_built: 'Year built', remodeled_year: 'Remodeled (year)',
  green_area_sqft: 'Lawn and planting', paved_area_sqft: 'Paved area (driveway, patio)', pool_area_sqft: 'Pool size', tree_cover_sqft: 'Tree cover',
  roof_area_sqft: 'Roof area', front_yard_sqft: 'Front yard (with driveway)', back_yard_sqft: 'Back yard', usable_yard_sqft: 'Usable yard', usable_front_yard_sqft: 'Usable front yard', usable_back_yard_sqft: 'Usable back yard', yard_area_sqft: 'Yard (total open ground)',
  building_footprint_sqft: 'Building footprint', pool_present: 'Pool', parking_spaces: 'Parking spaces', garage_present: 'Garage', property_type: 'Property type',
  units: 'Number of units', ...LINE_LABELS, driveway_area_sqft: 'Driveway', garage_area_sqft: 'Garage size', adu_area_sqft: 'ADU / guest house size', adu_present: 'Guest house or ADU', zoning: 'Zoning', transit_distance_m: 'Nearest bus or train stop',
  address: 'Address', parcel_id: 'Parcel number',
};
let curView = null; // which list is showing: 'house' | 'condo' | 'building' | 'land' | null
const factLabel = (k) => ((curView === 'building' && BUILDING_TOTAL_LABELS[k]) || LABELS[k]) ?? cap(k.replace(/_(sqft|present|available|m|ft)$/, '').replace(/_/g, ' '));
const INT_KEYS = new Set(['year_built', 'remodeled_year', 'bedrooms', 'units', 'parking_spaces', 'floors', 'assigned_parking_spaces', 'units_available_to_rent']);
const NUMBER_KEYS = new Set(['garage_area_sqft', 'adu_area_sqft', 'lot_area_sqft', 'year_built', 'remodeled_year', 'bedrooms', 'bathrooms', 'floors', 'front_yard_sqft', 'back_yard_sqft', 'side_yard_sqft', 'living_area_sqft', 'units',
  'building_footprint_sqft', 'roof_area_sqft', 'yard_area_sqft', 'driveway_area_sqft', 'parking_spaces', 'transit_distance_m', 'assigned_parking_spaces', 'units_available_to_rent']);
const CHOICES = { hoa_allows_rentals: HOA_CHOICES, roof_type: ROOF_TYPES };
const TEXT_KEYS = new Set(['unit_label', 'zoning']);
/** Unit shown next to a number, and the factor from the stored value to what is shown (metres are shown in feet). */
function unitOf(key) {
  if (/_sqft$/.test(key)) return { label: 'sq ft', store: 'sqft', factor: 1 };
  if (/_m$/.test(key)) return { label: 'ft', store: 'm', factor: 3.28084 };
  if (/_ft$/.test(key)) return { label: 'ft', store: 'ft', factor: 1 };
  return { label: '', store: undefined, factor: 1 };
}
const isBoolKey = (k) => /_(present|available)$/.test(k) || k === 'waterfront_access';
function kindOf(key, value) {
  if (key === 'property_type') return 'type';
  if (key in CHOICES) return 'choice';
  if (TEXT_KEYS.has(key)) return 'text';
  if (key === 'equipment_owned') return 'equipment';
  if (isBoolKey(key) || typeof value === 'boolean') return 'bool';
  if (NUMBER_KEYS.has(key) || typeof value === 'number' || /_(sqft|m|ft|spaces)$/.test(key)) return 'number';
  if (typeof value === 'string' || key === 'zoning') return 'text';
  return null; // objects and lists are not owner facts
}
/** The core's own question lists and unit parser when it has them; the adapter's copies otherwise. */
const OWNER_QUESTIONS = UA.questionsFrom({ CONDO_OWNER_KEYS: OPP.CONDO_OWNER_KEYS ?? PP.CONDO_OWNER_KEYS, BUILDING_OWNER_KEYS: OPP.BUILDING_OWNER_KEYS ?? PP.BUILDING_OWNER_KEYS });
UA.useCoreParser(CORE_PARCEL.stripUnit ?? PP.parseUnit ?? null); // the core's reader of a typed unit ({address, unit}) is the source of truth
const ESTIMATE_TIP = 'Estimated — change it if you know the exact figure';

// ---- earnings inputs ----------------------------------------------------------------------------------------------------
const INPUT_LABEL = (key, unit) => ({
  priceCents: `Price per ${unit}`, unitsPerMonth: `${cap(unit)}s rented per month`, capacityUnitsPerMonth: `${cap(unit)}s available per month`,
  bookingsPerMonth: 'Bookings per month', platformFeeRate: 'Listing-site fee', cleaningCentsPerBooking: 'Cleaning cost per booking',
  utilitiesCentsPerMonth: 'Extra utilities per month', insuranceCentsPerMonth: 'Extra insurance per month', taxRate: 'Occupancy or sales tax',
  permitCentsPerYear: 'Permit or registration fee per year', upfrontCents: 'Start-up cost (one time)', seasonality: 'Seasonality',
}[key] ?? key);
const CENTS_KEYS = new Set(['priceCents', 'cleaningCentsPerBooking', 'utilitiesCentsPerMonth', 'insuranceCentsPerMonth', 'permitCentsPerYear', 'upfrontCents']);
const RATE_KEYS = new Set(['platformFeeRate', 'taxRate']);
const NEEDED_KEYS = ['priceCents', 'unitsPerMonth', 'capacityUnitsPerMonth'];
const COST_LINES = [
  ['grossCentsPerMonth', 'Gross income', []],
  ['platformFeeCentsPerMonth', 'Listing-site fees', ['platformFeeRate']],
  ['cleaningCentsPerMonth', 'Cleaning', ['cleaningCentsPerBooking', 'bookingsPerMonth'], true], // needs both: a cost per booking and how many bookings
  ['utilitiesCentsPerMonth', 'Extra utilities', ['utilitiesCentsPerMonth']],
  ['insuranceCentsPerMonth', 'Extra insurance', ['insuranceCentsPerMonth']],
  ['taxAndPermitCentsPerMonth', 'Taxes and permits', ['taxRate', 'permitCentsPerYear']],
];
/** A price or bookings figure that is only the built-in default is "Default assumption", never "Estimated": it is not from local data and not an estimate of the market. */
const DEFAULT_ASSUMPTION_HELP = 'Not from local data and not an estimate of the market. It is a built-in starting number: replace it with your own.';
function badge(tag, source = '') {
  if (tag === 'estimated' && source === DEFAULT_SOURCE) return `<span class="chip warn" title="${esc(DEFAULT_ASSUMPTION_HELP)}">Default assumption</span>`;
  return `<span class="chip ${TAG_CLASS[tag] ?? ''}" title="${esc(TAG_HELP[tag] ?? '')}">${esc(TAG_WORDS[tag] ?? tag)}</span>`;
}
const confText = (label) => `${CONF_WORDS[label] ?? label} confidence`;
/** Earnings notes from core name attributes by key; show them as words. */
const humanKeys = (t) => t.replace(/\b[a-z]+(?:_[a-z]+)+\b/g, (k) => factLabel(k).toLowerCase());

// ---------------------------------------------------------------------------------------------------------------
// state (in memory only)
// ---------------------------------------------------------------------------------------------------------------
const S = {
  run: 0, busy: false, address: '', phase: 'address', // address | confirm | candidates | building | unit | results
  result: null, confirmed: false, path: '', countyMatched: '', // path: 'county' | 'fallback' (which lookup produced the profile)
  base: null, extra: {}, owner: {}, profile: null, loading: new Set(), latePool: 0, notFound: false, serviceDown: false, hints: {},
  includeInvestments: false, overrides: {}, editInput: null,
  goal: 'max_net_income', maxUpfront: '', noStrangers: false, onlyKnownRules: false,
  residence: null, rulePlace: '', // "Do you live here?": 'yes' | 'no' | null (not answered or skipped: both cases are shown); the place of rules an owner with no looked-up place chose
  open: new Set(), focusId: null, error: '', limiter: { lastAt: null }, keepStatus: false,
  page: 'property', // which of the two views is showing: 'property' | 'earn' (the same document; the History API links them)
  unit: null, wholeBuilding: false, ownerType: null, roofType: null, unitAsk: null, parcelApn: null, afterBack: null, // condo and building owners: the unit, "I own the whole building", what the owner says they own, the roof type, the open unit question
  autoNotes: [], // what automatic results changed on the earnings view (cause, old and new totals, options), until dismissed
  hostEdit: false, askedRun: -1, hostRun: -1, // the last profile change was the host's own; the lookup the asking prices were last loaded for; a lookup the host caused after that
  seen: null, away: [], awayEdit: false, // the totals as last seen on the earnings view; the automatic results (and whether the host edited) since
  autoRender: false, // the page is being redrawn for an automatic result, not for something the host did
  arriving: null, // automatic results that landed together on the earnings view, not yet in the notice
  dirty: false, discardOk: false, // dirty = the owner has typed a correction this session; discardOk = they were warned that searching again drops it
  feasAssume: {}, demand: null, demandFor: null, // feasibility switch: the owner's own planning assumptions; demand evidence (listed-prices switch) and the place it was read for
};

const MAX_ADDRESS = 300; // same cap as the input's maxlength; a street address is never longer
const MAIN_MAX_MS = 10000; // the property screen (or the "add your details" list) is shown within this long after a submit
const els = { form: $('#address-form'), input: $('#address'), listing: $('#listing-link'), listingStatus: $('#listing-status'), submit: $('#address-submit'), status: $('#status'), lookup: $('#lookup'), results: $('#results'), progress: $('#progress'),
  viewProperty: $('#view-property'), earn: $('#view-earn'), nextBar: $('#next-bar'), next: $('#next-earn') };
/** The satellite view of the lot (estimate/lot-map.js). It only reads the profile and pushes owner corrections back; it loads its own helpers lazily. */
const lotMap = initLotMap({ getProfile: () => S.profile, applyOwnerCorrections: (b) => applyOwnerCorrections(b), clearOwnerCorrections: (k) => clearOwnerCorrections(k), mount: document.getElementById('lot-map') });
/** The read-only picture a condo owner sees in the same spot (estimate/context-map.js). */
const ctxMap = initContextMap({ getProfile: () => S.profile, mount: document.getElementById('lot-map') });
/** The "which unit is yours?" step: what the owner typed to filter, and the highlighted unit. */
// "Your spaces": on unless ?spaces=0, and loaded only when on
let yourSpaces = null;
const spacesOn = switchOn(location.search, 'spaces');
if (spacesOn) {
  import('./your-spaces.js').then((m) => {
    yourSpaces = m.initYourSpaces({
      mount: document.getElementById('your-spaces'), fetch: lookupFetch,
      getAddress: () => S.address,
      isLoading: () => ['property_type', 'bedrooms', 'lot_area_sqft'].some((k) => S.loading.has(k)),
      isPoolPending: () => poolPending(),
      // outside Los Angeles County the area rent beside a lease follows the ZIP's rents and the bedroom count. Drawn again only where it shows, and
      // without a word: it is in no total. Opening the earnings view reads them anew
      onRentFacts: () => { const fips = verifiedCountyFips(S.profile); if (S.page === 'earn' && S.phase === 'results' && !S.notFound && fips && fips !== LA_COUNTY_FIPS) { S.keepStatus = true; renderAuto(); } },
      wholeLotNote: (homes, keepsOne) => homesTotalLabel({ homes, keepsOne, wholeSaid: partNow().scope === 'whole_said' }),
      getProfile: () => (S.phase === 'results' && !S.notFound ? S.profile : null),
      getZip: () => S.identity?.property?.jurisdiction?.zip ?? (/\b(\d{5})(?:-\d{4})?\s*$/.exec(String(hasValue(S.profile?.attributes?.address) ? S.profile.attributes.address.value : '')) ?? /\b(\d{5})(?:-\d{4})?\s*$/.exec(S.address) ?? [])[1] ?? null,
    });
    yourSpaces.update();
  }, () => { /* the rest of the page still works */ });
}
/** A California address outside Los Angeles County: its point from the address search, only when it names the same house number and city. */
async function placeOutsideLA(text) {
  try {
    const { photonAddress } = await import('../core/providers/photon-address.js');
    const r = await photonAddress.suggest(text, { fetch: lookupFetch });
    const same = (r.ok ? r.suggestions : []).filter((s) => !CORE_PARCEL.addressMismatch(text, s.text) && !cityConflict(text, s.text));
    const exact = same.find((s) => !CORE_PARCEL.directionDiffers(text, s.text)) ?? null;
    return { exact, near: exact ? null : same[0]?.text ?? null }; // near: only a direction (N/S/E/W) differs, to be confirmed
  } catch { return { exact: null, near: null }; }
}
let censusAsk = null; // the request under way: a newer lookup, or a cleared page, gives it up
/** The address search does not hold the address: the Census Bureau's match with the buildings to choose from, or null (core/census-address.js). */
async function askCensus(text) {
  if (!spacesOn || S.picked || S.handParcel || S.noCensus) return null;
  censusAsk = new AbortController();
  const { signal } = censusAsk;
  try { return await (await import('../core/census-address.js')).censusPlace(text, { fetch: lookupFetch, now: nowIso(), signal }); } catch { return null; }
}
/** Its point is only somewhere along the street, so no building is taken: the owner chooses, then the same lookup goes on from that building. */
function askBuilding(census) {
  S.busy = false; els.submit.disabled = false; els.submit.classList.remove('busy'); progress.done();
  S.census = census; S.picked = null; S.base = null; S.extra = {}; recompute();
  S.result = { kind: 'building' }; S.phase = 'building'; S.focusId = 'h-building';
  announce('We found the street address. Which building is yours?');
  renderAll();
}

const unitUi = { q: '', active: -1 };
// ---- owner questions (the guided card, estimate/questions.js) -- mount ----
const Q = initQuestions({
  getProfile: () => S.profile,
  apply: (key, value) => { if (key === 'roof_type') chooseFact(key, String(value), 'q-roof_type'); else applyOwnerCorrections({ [key]: value }); },
  undo: (keys) => clearOwnerCorrections(keys),
  parse: (key, raw) => parseFact(key, 'number', raw),
  label: (key) => factLabel(key),
  goProperty: () => { if (history.state && history.state.v === 'earn') history.back(); else showProperty(true); },
  rerender: () => renderAll(),
});
// ---- end owner questions mount ----
/** Every lookup request goes through one in-memory session cache: the same question is never asked twice. */
const lookupFetch = sessionFetch((url, init) => fetch(url, init));

function announce(msg, isError = false) {
  els.status.textContent = msg;
  els.status.classList.toggle('err', isError);
}
function recompute() {
  S.profile = S.base ? mergeProfile(S.base, S.extra, S.owner, nowIso()) : null;
  // One unit in a building whose record is the whole building (always, not only behind the feasibility switch; defect D6) (no record of its own). The record's home
  // size, bedrooms and bathrooms are the building's totals, never the unit's: they are shown as not known until the owner gives theirs.
  // The yards, parking and the rest of a lot with several homes are shared, so they are not the unit's either.
  if (S.profile) {
    const part = partNow();
    // a typed unit the record confirms is a condo to every rule, before the owner presses anything (as the Host Console's quick scan)
    if (part.scope === 'unit' && manyHomes() && !S.ownerType) S.profile = mergeProfile(S.base, S.extra, { ...S.owner, property_type: { value: 'condo', at: nowIso() } }, nowIso());
    S.profile = unitOfBuildingRecord(S.profile, S.base.attributes, part); // core/identity-profile.js
  }
  // the outlines the lookup measured (lot, buildings, street side, zones), for the satellite view; not an attribute, so it rides alongside
  if (S.profile && S.geometry) S.profile.geometry = S.geometry;
}

// ---------------------------------------------------------------------------------------------------------------
// progress bar: advances by finished stages, creeps slowly inside a stage, never goes back, never reaches 100 while busy
// ---------------------------------------------------------------------------------------------------------------
const STAGES = [['address', 'Finding your property…', 3, 25], ['records', 'Getting property records…', 25, 55], ['buildings', 'Measuring buildings and yard…', 55, 82], ['finishing', 'Finishing up…', 82, 96]];
const progress = {
  on: false, i: 0, value: 0, t0: 0, ts: 0, timer: null,
  start() {
    this.on = true; this.i = 0; this.value = STAGES[0][2]; this.t0 = performance.now(); this.ts = this.t0;
    clearInterval(this.timer); this.timer = setInterval(() => this.paint(), 250);
    els.progress.hidden = false; this.paint();
  },
  stage(name) {
    const j = STAGES.findIndex((s) => s[0] === name);
    if (!this.on || j <= this.i) return;
    this.i = j; this.ts = performance.now(); this.value = Math.max(this.value, STAGES[j][2]); this.paint();
  },
  paint() {
    if (!this.on) return;
    const [, label, from, to] = STAGES[this.i];
    const t = (performance.now() - this.ts) / 1000;
    this.value = Math.max(this.value, Math.round(from + (to - from) * 0.9 * (1 - Math.exp(-t / 2.5))));
    const secs = Math.floor((performance.now() - this.t0) / 1000);
    const bar = els.progress.querySelector('[role="progressbar"]');
    bar.setAttribute('aria-valuenow', String(this.value));
    bar.setAttribute('aria-valuetext', `${label} ${secs}s`);
    bar.querySelector('i').style.width = `${this.value}%`;
    els.progress.querySelector('.progress-label').textContent = `${label} ${secs}s`;
  },
  done() { this.on = false; clearInterval(this.timer); this.timer = null; els.progress.hidden = true; },
};

// ---------------------------------------------------------------------------------------------------------------
// lookups
// ---------------------------------------------------------------------------------------------------------------
async function lookup(extra = {}) {
  if (S.busy) return;
  const run = ++S.run; censusAsk?.abort();
  const t0 = Date.now();
  dropNotes(); // the totals are about to be another question's: nothing said or remembered about the old ones still holds
  S.hostRun = S.askedRun === -1 ? -1 : run;
  S.busy = true; els.submit.disabled = true; els.submit.classList.add('busy');
  announce('Finding your property…');
  if (S.phase === 'confirm' || S.phase === 'candidates' || S.phase === 'unit' || S.phase === 'identity' || S.phase === 'building') S.phase = 'address';
  progress.start();
  renderAll();
  const now = nowIso();
  const onStage = (s) => { if (run === S.run) progress.stage(s); };
  let out = null;
  // A candidate pick, or a confirmation that came from the older path, continues on the older path.
  const stayOld = Boolean(extra.parcelApn) || (extra.confirmMatchedAddress && S.path === 'fallback');
  // what the owner said about the unit, the building and the roof rides on the lookup; the unit typed in the address is read out of it
  const typed = parseUnit(S.address);
  if (namesSeveralUnits(S.address)) typed.unit = null; // "#1, 2" is not unit 1: which one is asked
  const asTyped = typed.base; // typed.base becomes the same address with its commas (core/loose-address.js)
  let queryOpts = queryOptions({ ...lookupAnswers(typed.unit) });
  // 1. Which property is this? The shared identity rule (core/property-identity.js): exactly one assessor parcel at the address (or the parcel
  // number handed over or picked), else the owner chooses, else the page says why. Never another city, never a default. "I own the whole
  // building" for a condominium complex keeps the address path below (the complex has no single parcel).
  let resolved = null;
  // "I own the whole building" still goes through the identity (review #8): a building on one parcel is that parcel, with the record's
  // rules city; only a condominium complex (several unit parcels) continues below, its rules city read from its unit records if they agree
  {
    const pick = extra.identityParcel ?? null;
    // every identifier the visitor gave rides on the one lookup, so they are checked together (review #5, #6): the address, a handed-over
    // parcel number, the coordinates of a chosen suggestion, and the unit (typed, answered, or carried by a reopen link)
    const unit = queryOpts.unit ?? (S.handScope === 'unit' && S.handUnit ? S.handUnit : null);
    const at = S.picked && Number.isFinite(S.picked.lat) && Number.isFinite(S.picked.lng) ? { lat: S.picked.lat, lng: S.picked.lng } : {};
    const input = pick ? { parcel: pick } : { address: typed.base, ...(S.handParcel ? { parcel: S.handParcel } : {}), ...(unit ? { unit } : {}), ...at };
    const idDeps = { fetch: lookupFetch, now, timeoutMs: 8000 };
    let id;
    if (pick) id = await resolveProperty(input, idDeps);
    else { const r = await resolveTyped(input, idDeps); id = r.id; typed.base = r.address; }
    if (run !== S.run) return;
    if (spacesOn && !pick && !S.picked && id.status === 'outside_coverage' && !otherState(typed.base)) {
      const place = await placeOutsideLA(typed.base); if (run !== S.run) return; // checked before S is written: another address may be on its way
      S.picked = place.exact;
      const census = await askCensus(typed.base); if (run !== S.run) return;
      if (census) { S.identity = id; askBuilding(census); return; }
      if (place.near) id = withSuggestions(id, [place.near]);
      // a city name the county record does not use (a neighbourhood, a misspelling): the locator's own addresses, to choose from
      else if (!S.picked && !S.handParcel && !/\d{5}\s*$/.test(asTyped)) { const l = await findLoose(asTyped, { ...idDeps, timeoutMs: 5000 }); if (run !== S.run) return; id = withSuggestions(id, l.exact ? [l.exact] : l.suggestions); }
    }
    // a match must be the parcel asked for: a handed-over or picked parcel number is never swapped for another one
    const wanted = pick ?? S.handParcel ?? null;
    if (id.status === 'matched' && wanted && id.property?.parcelId !== wanted) id = { ...id, status: 'needs_confirmation', code: 'inputs_disagree', reason: `The parcel opened (${id.property?.parcelId}) is not the parcel number given (${wanted}). Which property did you mean?`, candidates: [], candidateCount: 0, property: null };
    S.identity = id;
    if (id.status === 'matched') resolved = id.property;
    else if ((queryOpts.ownsWholeBuilding || (S.handScope === 'whole' && !S.ownerType)) && (id.code === 'several_units' || id.code === 'unit_not_found')) {
      // the whole complex: below. A link that said scope=whole is the owner's answer, not asked again
      if (!queryOpts.ownsWholeBuilding) { S.wholeBuilding = true; S.linkScopeApplied = true; queryOpts = queryOptions({ ...lookupAnswers(typed.unit) }); }
    }
    // the county parcel service did not answer at all: the earlier lookup runs instead, which never accepts another city silently either
    // (core/place-check.js) and asks before any different address (docs/HANDOFF.md); it is said on the page that the parcel was not confirmed
    else if (id.code === 'service_error' && !pick) { S.identity = { ...id, fellBack: true }; }
    // another STATE: the nationwide lookup answers (its own geocoder, never the LA County locator; it names its county and says local
    // rules are not on file). A California address outside Los Angeles County stops here with the reason: the LA County locator would
    // otherwise find a same-named street inside the county (the baseline's Santa Ana defect)
    else if (id.status === 'outside_coverage' && !pick && (otherState(typed.base) || (spacesOn && S.picked))) { S.identity = { ...id, fellBack: 'outside' }; }
    else {
      S.busy = false; els.submit.disabled = false; els.submit.classList.remove('busy'); progress.done();
      S.base = null; S.extra = {}; recompute();
      if (id.code === 'several_units' || id.code === 'unit_not_found') {
        S.result = { kind: 'unit' }; S.phase = 'unit'; S.unitCount = id.candidateCount;
        S.unitAsk = { units: id.candidates.filter((c) => c.unit).map((c) => ({ unit: c.unit, label: `Unit ${c.unit}` })), unitCount: id.candidateCount, missed: id.code === 'unit_not_found' && unit ? `Unit ${unit}` : null, unit: id.code === 'unit_not_found' ? unit : null };
        S.unit = null; unitUi.q = ''; unitUi.active = -1; S.focusId = 'unit-filter';
        announce(`This address has ${id.candidateCount} homes. Which one is yours?`);
      } else if (id.status === 'needs_confirmation') {
        S.result = { kind: 'identity', id }; S.phase = 'identity'; S.focusId = 'id-none';
        announce(id.reason, true);
      } else {
        S.result = { kind: 'none', id }; S.phase = 'results'; S.notFound = true; S.serviceDown = id.code === 'service_error'; S.base = createProfile(); recompute(); S.focusId = S.serviceDown ? 'retry-lookup' : 'h-profile';
        announce(S.serviceDown ? SERVICE_DOWN : `${id.reason} You can add your property's details yourself below.`, true);
      }
      renderAll();
      return;
    }
  }
  if (resolved) {
    try {
      const c = await runCountyPath(extra.identityParcel || S.handParcel ? displayAddress(resolved) : typed.base, { queryOpts, fetch: lookupFetch, now, onStage, resolved });
      if (run !== S.run) return;
      if (c.kind === 'ok' || c.kind === 'unit') { out = c; S.path = 'county'; }
    } catch { /* said below */ }
    if (!out) out = { kind: 'none', profile: createProfile(), pending: [], serviceDown: true };
  } else if (!stayOld) {
    // the owner owns the whole condominium complex: the rules city is read from one of its unit records (same lot, same city)
    let rulesFrom = null;
    const complex = queryOpts.ownsWholeBuilding && (S.identity?.code === 'several_units' || S.identity?.code === 'unit_not_found');
    // every unit record must name the same city; otherwise the rules stay not known (core/identity-profile.js agreedRulesFrom)
    const unitCand = complex ? agreedRulesFrom(S.identity.candidates ?? []) : null;
    const rulesDisagree = complex && !unitCand;
    if (unitCand) {
      try { const u = await resolveProperty({ parcel: unitCand }, { fetch: lookupFetch, now, timeoutMs: 8000 }); if (u.status === 'matched') rulesFrom = u.property; } catch { /* rules then stay not chosen */ }
      if (run !== S.run) return;
    }
    try {
      const c = await runCountyPath(typed.base, { rulesFrom, rulesDisagree, queryOpts, fetch: lookupFetch, now, onStage, nominatimLimiter: S.limiter, ...(S.handParcel ? { parcel: S.handParcel } : {}), ...(S.picked ? { picked: S.picked } : {}), ...(extra.confirmMatchedAddress && S.countyMatched ? { confirmedAddress: S.countyMatched } : {}) });
      if (run !== S.run) return;
      if (c.kind === 'ok') { out = c; S.path = 'county'; }
      else if (c.kind === 'confirm') { out = c; S.path = 'county'; S.countyMatched = c.matchedAddress; }
      else if (c.kind === 'unit') { out = c; S.path = 'county'; }
    } catch { /* the older path below answers instead */ }
  }
  if (!out && run === S.run && !resolved) {
    S.path = 'fallback';
    const query = extra.confirmMatchedAddress && S.countyMatched && !extra.parcelApn ? S.countyMatched : typed.base;
    out = await new Promise((resolve) => {
      const left = MAIN_MAX_MS - (Date.now() - t0);
      // no answer in time, or the lookup failed: a service failure, not "not found"
      const t = setTimeout(() => resolve({ kind: 'none', profile: createProfile(), pending: [], serviceDown: true }), Math.max(500, left));
      runOlderPath(query, { fetch: lookupFetch, now, onStage, nominatimLimiter: S.limiter, ...(extra.confirmMatchedAddress ? { confirmMatchedAddress: true } : {}), ...(extra.parcelApn ? { parcelApn: extra.parcelApn } : {}) })
        .then((r) => { clearTimeout(t); resolve(r); }, () => { clearTimeout(t); resolve({ kind: 'none', profile: createProfile(), pending: [], serviceDown: true }); });
    });
    if (run !== S.run) return;
    if (out.kind === 'confirm') S.countyMatched = out.matchedAddress;
  }
  if (run !== S.run) return;
  // another state, and the address search has no match or only another address
  if (S.identity?.fellBack === 'outside' && !S.placeOk && !extra.confirmMatchedAddress && !extra.parcelApn && (out.kind === 'none' || out.kind === 'confirm' || placeConflict(typed.base, out))) {
    const census = await askCensus(typed.base); if (run !== S.run) return;
    if (census) { askBuilding(census); return; }
  }
  S.busy = false; els.submit.disabled = false; els.submit.classList.remove('busy');
  // never accept a match in a different city from the one typed (core/place-check.js): say so instead of showing another property
  // never accept a match in another city, or a handed-over parcel at another address, without the owner saying so (core/place-check.js):
  // show what was found and ask; "Yes" uses exactly that answer, "No" goes back to the address
  const away = S.placeOk || resolved ? null : placeConflict(typed.base, out, Boolean(extra.confirmMatchedAddress || extra.parcelApn));
  if (away) {
    progress.done(); S.phase = 'confirm'; S.base = null; S.extra = {}; recompute();
    // a handed-over parcel at another address: "Yes" opens that parcel at its own address (the profile is never a mix of the two)
    S.result = { kind: 'confirm', matchedAddress: away.matched, outside: away.text, pendingOk: out.kind === 'ok' && !away.reopen ? out : null, reopen: away.reopen ? { address: away.reopen, parcel: S.handParcel } : null };
    S.focusId = 'confirm-yes';
    announce(away.text, true);
    renderAll();
    return;
  }
  S.result = out;
  if (out.kind === 'unit') {
    // the address is a building with several homes: ask which one is the owner's (a unit typed in the address that the building does not have is said plainly)
    progress.done(); S.phase = 'unit'; S.base = null; S.extra = {}; S.unitCount = out.unitCount; recompute();
    S.unitAsk = { units: out.units, unitCount: out.unitCount, missed: S.unit ? `Unit ${S.unit}` : typed.unit ? (typed.designator ?? `Unit ${typed.unit}`) : null, unit: S.unit ?? typed.unit ?? null };
    S.unit = null;
    unitUi.q = ''; unitUi.active = -1; S.focusId = 'unit-filter';
    announce(`This address has ${out.unitCount} homes. Which one is yours?`);
  } else if (out.kind === 'confirm') {
    progress.done(); S.phase = 'confirm'; S.base = null; recompute(); S.focusId = 'confirm-yes';
    announce(`We found ${out.matchedAddress}. Is this your property?`);
  } else if (out.kind === 'candidates') {
    progress.done(); S.phase = 'candidates'; S.base = null; recompute(); S.focusId = 'cand-none';
    announce('Several properties match. Pick yours from the list.');
  } else if (out.kind === 'ok') {
    acceptOk(out, run, extra, false);
  } else {
    // the county service did not answer (the parcel lookup, or the records of a parcel it did find): that is said as such, with a retry,
    // never as "we couldn't find that address" (baseline rerun item 5)
    S.serviceDown = Boolean(out.serviceDown) || (S.identity?.code === 'service_error' && S.identity?.fellBack === true);
    progress.done(); S.phase = 'results'; S.notFound = true; S.base = out.profile ?? createProfile(); S.extra = {}; recompute();
    announce(S.serviceDown ? SERVICE_DOWN : out.why ?? "We couldn't find that address automatically. Add your property details below.", S.serviceDown);
    S.focusId = S.serviceDown ? 'retry-lookup' : 'h-profile';
  }
  S.keepStatus = S.phase === 'results';
  renderAll();
}

/** The record found is another unit's own (core/lot-scope.js): nothing of it is opened; the unit is asked about instead. True when it is so. */
function askOtherUnit(out, extra) {
  const given = partInputs(out.profile, S.address ?? '');
  if (extra.identityParcel && !S.unit) S.unit = given.recordUnit; // the owner picked this very parcel from the list
  const part = whichPart({ ...given, answer: answerFrom(saidView(), S.unit ?? (S.handScope === 'unit' ? S.handUnit : null)) });
  if (part.scope !== 'unit_not_found') return false;
  progress.done(); S.result = { kind: 'unit' }; S.phase = 'unit'; S.base = null; S.extra = {}; S.unitCount = 1; recompute();
  S.unitAsk = { units: [{ unit: given.recordUnit, label: `Unit ${given.recordUnit}` }], unitCount: 1, missed: `Unit ${part.unit}`, unit: part.unit };
  S.unit = null; unitUi.q = ''; unitUi.active = -1; S.focusId = 'unit-filter';
  announce(unitNotFoundText(part.unit, given.recordUnit));
  return true;
}
/** Show a found property (the lookup's ok answer). */
function acceptOk(out, run, extra, render = true) {
  if (askOtherUnit(out, extra)) { if (render) renderAll(); return; }
  S.result = out;
  S.phase = 'results'; S.notFound = false; S.base = out.profile; S.extra = {}; S.unitDirty = false; recompute();
  announce('Here is your property. Type over anything that is not right.');
  S.focusId = extra.focusId ?? 'h-profile';
  follow(run, out.pending ?? []);
  // a reopen link said what the owner controls: applied once, only where the question is asked (a parcel with 2+ homes)
  const sc = S.handScope; S.handScope = null;
  if (sc && scopeNeeded()) {
    S.linkScopeApplied = true;
    if (sc === 'unit' && S.handUnit) S.unit = S.handUnit;
    S.handUnit = null;
    // "whole" on a house with its second home keeps the house, as the page's own button does (review #16)
    chooseOwn(ownChoiceForScope(sc, S.profile) ?? 'multi_family', S.focusId);
    return;
  }
  if (render) { S.keepStatus = true; renderAll(); }
}

/** The "outside the area on file" sentence when a lookup answer is in another city than the one typed; null when it is fine. */
function placeConflict(typed, out, chosen = false) {
  if (!out || !typed) return null;
  let matched = null, fips = null;
  if (out.kind === 'confirm' || out.kind === 'unit') matched = out.matchedAddress ?? null;
  else if (out.kind === 'ok') {
    const a = out.profile?.attributes?.address;
    matched = a && a.tag !== 'unavailable' && typeof a.value === 'string' ? a.value : null;
    const j = out.profile?.attributes?.jurisdiction;
    fips = j && j.tag !== 'unavailable' ? j.value?.countyFips ?? null : null;
  }
  if (!matched) return null;
  const sameStreet = out.kind === 'ok' && !CORE_PARCEL.addressMismatch(typed, matched);
  if (S.handParcel && out.kind === 'ok') {
    const pid = out.profile?.attributes?.parcel_id;
    const got = pid && pid.tag !== 'unavailable' ? String(pid.value).replace(/-/g, '') : null;
    if (got !== S.handParcel) return { matched, text: `The parcel number handed over (${S.handParcel}) was not found${got ? `: the lookup opened parcel ${got}` : ''}. Is ${matched} your property?` };
    const situs = out.parcelSitus ?? null;
    if (!situs) return { matched, text: `The parcel number handed over (${S.handParcel}) has no street address on file, so it cannot be checked against ${typed}. Is it your property?` };
    if (CORE_PARCEL.addressMismatch(typed, situs)) return { matched: situs, reopen: situs, text: `The parcel number handed over (${S.handParcel}) is at ${situs}, not at the address given (${typed}). Is ${situs} your property?` };
  }
  const c = cityConflict(typed, matched, { countyFips: fips, sameStreet });
  if (c) return { matched, text: outsideAreaText(c, matched) };
  // a direction added or changed is another house until the owner says so (unless they just chose this very address)
  return !chosen && out.kind === 'ok' && CORE_PARCEL.directionDiffers(typed, matched) ? { matched, text: `We found ${matched}: the direction (N, S, E or W) is not as you typed it. Is this your property?` } : null;
}

/** Fill in the values that arrive after the first screen. Each arrival re-renders without moving focus or typed text. */
function follow(run, pending) {
  const parts = pending.filter((p) => p && p.promise);
  if (!parts.length) { progress.done(); return; }
  for (const p of parts) for (const k of p.keys ?? []) S.loading.add(k);
  S.latePool = parts.filter((p) => p.late).length;
  const left = new Set(parts.filter((p) => p.part !== 'photo' && !p.late)); // the photo and a late map answer are the slowest and nothing waits for them, the progress line included
  const nextStage = () => {
    if (!left.size) { progress.done(); return; }
    progress.stage([...left].some((p) => p.part === 'buildings') ? 'buildings' : 'finishing');
  };
  nextStage();
  const take = (p) => {
    p.promise.then((v) => v, () => null).then((v) => {
      if (run !== S.run) return;
      if (v?.next) { S.latePool++; take({ part: p.part, late: true, promise: v.next }); } // the permits may still take a mapped pool back
      // "could not check" was held back until every pool source had answered; the earnings view does not show it, so it is not drawn again
      const said = p.late && --S.latePool === 0 && !v && S.page === 'property' && poolUnknown(S.profile?.attributes?.pool_present);
      const before = S.page === 'earn' ? earnShown() : null, was = S.profile?.attributes;
      if (v) S.hostEdit = false;
      if (v?.profile) S.base = v.profile;
      if (v?.attrs) Object.assign(S.extra, v.attrs);
      if (v?.geometry) S.geometry = v.geometry;
      const waited = (p.keys ?? []).filter((k) => S.loading.delete(k)).length;
      left.delete(p);
      const onlyWhy = p.late && S.page === 'earn' && !hasValue(was?.pool_present) && !hasValue(v?.attrs?.pool_present); // still no pool, only a better reason: the property view says it
      if (onlyWhy) recompute();
      else if (v || waited || said) { // nothing arrived and no line was waiting for it: the page stays as it is
        recompute(); S.keepStatus = S.page === 'property';
        renderAuto();
        // a tick later: new outlines can make the satellite view send its own figures (lot-map.js adoptBundle), part of this same result
        // (parts landing together share one note, with one old and one new total)
        if (before && v) {
          const a = (S.arriving ??= { causes: [], before });
          a.causes.push(causeOf(p.part, was, S.profile?.attributes));
          clearTimeout(a.timer);
          a.timer = setTimeout(() => { S.arriving = null; if (run === S.run) noteAuto(joinCauses(a.causes), a.before); }, 0);
        } else if (v && S.page !== 'earn' && S.seen) S.away.push(causeOf(p.part, was, S.profile?.attributes));
      }
      nextStage();
    });
  };
  for (const p of parts) take(p);
}

/** The totals on the earnings view as the host reads them, and the options behind them; null while it shows none. */
function earnShown() {
  if (S.page !== 'earn') return null;
  const totals = [['earn-feasible-net', 'Realistic net'], ['earn-feasible-net-other', 'Realistic net if you do not live here'], ['earn-headline', feasibleOn() ? 'Upper estimate' : 'Total'], ['earn-headline-other', `${feasibleOn() ? 'Upper estimate' : 'Total'} if you do not live here`]]
    .map(([id, label]) => ({ id, label, text: document.getElementById(id)?.textContent.trim() })).filter((t) => t.text);
  return totals.length ? { totals, options: new Map(S.view.opps.map((o) => [o.id, o.label ?? o.name ?? o.id])) } : null;
}
function renderAuto() {
  S.autoRender = true;
  try { renderAll(); } finally { S.autoRender = false; }
}
/** After a host edit: a total still shown that changed closes the open notices (the edit is the visible cause); a total no longer shown
    (the other "do you live here?" case, once answered) leaves them. Either way no notice states a total the page does not show. */
function settleNotes(before, after) {
  const now = new Map((after?.totals ?? []).map((t) => [t.id, t.text]));
  if (!now.size || before.totals.some((t) => now.has(t.id) && now.get(t.id) !== t.text)) S.autoNotes = [];
  else S.autoNotes = S.autoNotes.map((n) => ({ ...n, rows: n.rows.filter((r) => now.has(r.id)) })).filter((n, i) => n.rows.length || !S.autoNotes[i].rows.length);
  const slot = $('#late-pool', els.earn);
  if (slot) slot.innerHTML = autoNoteHtml();
}
const joinCauses = (causes) => [...new Set(causes)].join('; ');
function dropNotes() {
  clearTimeout(S.arriving?.timer);
  S.arriving = null; S.autoNotes = []; S.seen = null; S.away = []; S.awayEdit = false;
}
/** Back on the earnings view: what arrived while the host was away, against the totals they last saw there. */
function noteAway() {
  const shown = earnShown();
  if (!S.seen || !shown) return;
  if (S.awayEdit) settleNotes(S.seen, shown); // edited on the property view
  if (!S.away.length) return;
  noteAuto(`${joinCauses(S.away)}${S.awayEdit ? ', with your own changes' : ''}`, S.seen);
  S.away = [];
}
/** What an automatic result brought, in plain words, with its source. `was` and `now` are the profile's attributes around it. */
function causeOf(part, was = {}, now = {}) {
  const changed = Object.keys(now).filter((k) => hasValue(now[k]) && JSON.stringify(now[k].value) !== JSON.stringify(was[k]?.value));
  const from = (keys, fallback) => String(keys.map((k) => (changed.includes(k) ? now[k].source : null)).find(Boolean) ?? changed.map((k) => now[k].source).find(Boolean) ?? fallback);
  if (part === 'photo') return `Lot photo read (${from(['driveway_area_sqft', 'paved_area_sqft', 'green_area_sqft', 'tree_cover_sqft', 'pool_area_sqft'], 'USDA NAIP')})`;
  if (part === 'buildings') return `Building outline loaded (${from(['building_footprint_sqft', 'buildings', 'roof_area_sqft'], 'public building outlines')})`;
  if (part === 'lot') return `Lot records loaded (${from(['lot_area_sqft', 'yard_area_sqft', 'front_yard_sqft', 'back_yard_sqft'], 'public parcel records')})`;
  if (changed.includes('pool_present') && now.pool_present.value === true) {
    const source = String(now.pool_present.source ?? '');
    return /OpenStreetMap/i.test(source) ? 'Pool found on the map (OpenStreetMap)' : `Pool found (${source || 'public records'})`;
  }
  if (was.pool_present?.value === true && !hasValue(now.pool_present)) return 'City permits record later work, so the pool on the map is no longer counted';
  if (changed.includes('building_footprint_sqft')) return `Building outline loaded (${from(['building_footprint_sqft'], 'OpenStreetMap')})`;
  return `Map details loaded (${from(['transit_distance_m'], 'OpenStreetMap')})`;
}
/** An automatic result arrived while the host is on the earnings view: say what it changed there, in that view, until dismissed. */
function noteAuto(cause, before) {
  const after = earnShown();
  if (!after) return;
  const ids = [...new Set([...before.totals, ...after.totals].map((t) => t.id))];
  const rows = ids.map((id) => { const b = before.totals.find((t) => t.id === id), a = after.totals.find((t) => t.id === id); return { id, label: (a ?? b).label, was: b?.text ?? 'not shown', now: a?.text ?? 'not shown' }; }).filter((t) => t.was !== t.now);
  const added = [...after.options].filter(([id]) => !before.options.has(id)).map(([, l]) => l);
  const removed = [...before.options].filter(([id]) => !after.options.has(id)).map(([, l]) => l);
  if (!rows.length && !added.length && !removed.length) return;
  S.autoNotes.push({ cause, rows, added, removed });
  const slot = $('#late-pool', els.earn);
  if (slot) slot.innerHTML = autoNoteHtml();
}
const autoNoteHtml = () => (S.autoNotes.length ? `<div class="callout ok">${S.autoNotes.map((n) => `<p><strong>${esc(n.cause)} — estimate updated.</strong></p>
    ${n.rows.length ? `<ul class="plain small">${n.rows.map((t) => `<li>${esc(t.label)}: was ${esc(t.was)}; changed to <strong>${esc(t.now)}</strong></li>`).join('')}</ul>` : '<p class="small">The totals did not change.</p>'}
    ${n.added.length ? `<p class="small">Added to the list: ${esc(n.added.join(', '))}</p>` : ''}${n.removed.length ? `<p class="small">Removed from the list: ${esc(n.removed.join(', '))}</p>` : ''}`).join('')}
    <button class="btn sm" id="late-pool-dismiss" type="button" data-act="dismiss-auto">Dismiss</button></div>` : '');

function resetSession() {
  censusAsk?.abort();
  dropNotes(); S.hostEdit = false; S.askedRun = -1; S.hostRun = -1;
  S.result = null; S.confirmed = false; S.base = null; S.extra = {}; S.owner = {}; S.geometry = null; S.profile = null; S.loading = new Set(); S.latePool = 0; S.notFound = false; S.serviceDown = false; S.hints = {};
  S.overrides = {}; S.editInput = null; S.phase = 'address'; S.error = ''; S.dirty = false; S.discardOk = false;
  S.unit = null; S.typedUnit = null; S.askUnit = false; S.unitDirty = false; S.unitCount = null; S.wholeBuilding = false; S.ownerType = null; S.roofType = null; S.unitAsk = null; S.parcelApn = null; unitUi.q = ''; unitUi.active = -1;
  S.path = ''; S.countyMatched = ''; S.picked = null; S.census = null; S.noCensus = false; S.pickedDiff = null; S.identity = null; S.residence = null; S.rulePlace = ''; S.feasAssume = {}; S.demand = null; S.demandFor = null; S.asking = null; S.placeOk = false;
  Q.reset(); // owner questions: forget "I don't know" and skipped
  progress.done();
}

/** Start a new search or manual session only when nothing typed by the owner would be lost silently. */
function canRestart() {
  if (S.busy) { announce('Still finding your property. One moment.'); return false; }
  if (S.dirty && !S.discardOk) {
    S.discardOk = true;
    announce('You have changes on this page. Starting again clears them. Press the same button again to start over, or keep working below.', true);
    return false;
  }
  return true;
}

// "Already renting it out?": a pasted link tells us what searching an address cannot. Read in this page only; never opened.
const LISTING_SITE_NAMES = { airbnb: 'Airbnb', vrbo: 'Vrbo', booking_com: 'Booking.com', expedia: 'Expedia', furnished_finder: 'Furnished Finder', swimply: 'Swimply', peerspace: 'Peerspace', neighbor: 'Neighbor', spothero: 'SpotHero', sniffspot: 'Sniffspot', hipcamp: 'Hipcamp', getmyboat: 'GetMyBoat', outdoorsy: 'Outdoorsy', rvshare: 'RVshare', craigslist: 'Craigslist', facebook: 'Facebook Marketplace' };
const listingNow = () => listingStatus(els.listing.value, LISTING_SITE_NAMES);
function showListingStatus() {
  const s = listingNow();
  els.listingStatus.hidden = s.state === 'none';
  els.listingStatus.dataset.state = s.state;
  els.listingStatus.textContent = s.state === 'none' ? '' : `${s.headline}. ${s.detail}`;
}
els.listing.addEventListener('input', showListingStatus);
/** The first pasted listing page (or, failing that, calendar link), for the Host Console handoff. */
function listingForHandoff() {
  const s = listingNow();
  return s.found.find((f) => f.kind === 'listing')?.url ?? s.found[0]?.url ?? '';
}

// the address changed while the last one is still being found: that lookup is dropped, so its answer never appears under another address
els.input.addEventListener('input', () => {
  if (!S.busy || S.phase !== 'address' || els.input.value.trim() === S.address) return;
  S.run++; censusAsk?.abort(); S.busy = false; els.submit.disabled = false; els.submit.classList.remove('busy');
  progress.done(); announce('');
});
els.form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const q = els.input.value.trim().slice(0, MAX_ADDRESS);
  if (S.busy) { announce('Still finding your property. One moment.'); return; }
  if (!q) { announce('Please type an address first.', true); els.input.focus(); return; }
  if (!canRestart()) return;
  if (S.address && q.toLowerCase() !== String(S.address).toLowerCase()) { els.listing.value = ''; showListingStatus(); } // a link belongs to one property
  resetSession(); S.address = q; S.picked = getPickedLocation(q); S.pickedDiff = getPickedDifference(q); S.run++;
  // a handed-over parcel number belongs to the address it came with: it is used for that first lookup only
  S.handParcel = S.nextParcel && q === S.nextAddress ? S.nextParcel : null; S.nextParcel = null;
  S.linkScopeApplied = false; S.linkScope = q === S.nextAddress && S.nextScope ? { scope: S.nextScope, unit: S.nextUnit ?? null } : null;
  S.handScope = q === S.nextAddress ? S.nextScope ?? null : null; S.handUnit = S.handScope === 'unit' ? S.nextUnit ?? null : null; S.nextScope = null; S.nextUnit = null;
  renderAll();
  lookup();
});
$('#manual-start').addEventListener('click', () => {
  if (!canRestart()) return;
  resetSession(); S.run++; S.address = els.input.value.trim(); S.phase = 'results'; S.base = createProfile(); recompute();
  announce('Add what you know about your property below.');
  S.keepStatus = true; S.focusId = 'h-profile';
  renderAll();
});

// ---------------------------------------------------------------------------------------------------------------
// what the owner owns here: house, condo (one unit), whole apartment building, land
// ---------------------------------------------------------------------------------------------------------------
const VIEW_OF_OWN = Object.fromEntries(OWN_CHOICES.map(([t, v]) => [t, v]));
/** The list and the picture for this owner: what they said, else what the lookup says (guessed: shown with ≈ until they touch it), else none. */
function viewNow() {
  const a = S.profile?.attributes?.property_type;
  const record = hasValue(a) && !S.ownerType && a.tag !== 'owner-confirmed' ? viewOfType(a.value) : null;
  const view = viewOfPart(partNow(), { said: saidView(), record });
  // what the lookup says counts as "known" (shown with ≈) whenever the owner has not chosen and it agrees with the view
  return { view, guessed: !S.ownerType && view !== null && record === view };
}
/** The view of what the owner said they own; null while they have not. */
const saidView = () => (S.ownerType ? VIEW_OF_OWN[S.ownerType] : S.wholeBuilding ? 'building' : null);
/** Which part of the parcel is the owner's: core/lot-scope.js decides, from the record, the typed address and what they answered here. */
const partGiven = () => partInputs(S.profile, S.address ?? '');
const partNow = (answer = answerFrom(saidView(), S.unit)) => whichPart({ ...partGiven(), answer });
const manyHomes = () => Number(partGiven().homes) >= 2;
/** What the owner has said, as the lookup's query options. */
function lookupAnswers(typedUnit) {
  const kind = S.ownerType ? VIEW_OF_OWN[S.ownerType] : S.wholeBuilding ? 'building' : null;
  const o = {};
  if (S.ownerType) o.ownerPropertyType = S.ownerType;
  if (kind === 'building') { o.ownsWholeBuilding = true; if (S.roofType) o.roofType = S.roofType; }
  else if (kind !== 'house' && kind !== 'land') { const u = S.unit ?? typedUnit; if (u) o.unit = u; }
  return o;
}
/** Keys that stop applying when the owner says what they own; their typed values are dropped, everything else they typed stays. */
const CONDO_ONLY = ['unit_label', 'assigned_parking_spaces', 'storage_unit_present', 'balcony_present', 'hoa_allows_rentals'];
const BUILDING_ONLY = ['units_available_to_rent', 'laundry_room_present', 'roof_access_present', 'roof_type'];
const NOT_CONDO = SHARED_LOT_KEYS;
const NOT_LAND = ['living_area_sqft', 'bedrooms', 'bathrooms', 'floors', 'year_built', 'remodeled_year', 'roof_area_sqft', 'building_footprint_sqft', 'pool_present', 'garage_present', 'garage_area_sqft', 'driveway_area_sqft', 'adu_present', 'adu_area_sqft'];
const dropFor = { condo: [...NOT_CONDO, ...BUILDING_ONLY], building: CONDO_ONLY, house: [...CONDO_ONLY, ...BUILDING_ONLY], land: [...CONDO_ONLY, ...BUILDING_ONLY, ...NOT_LAND] };
let rerunTimer = null;
/** Ask the lookup again with what the owner now says (a short pause so arrow keys over the choices ask once). */
function scheduleRerun(extra = {}) {
  clearTimeout(rerunTimer);
  const go = () => {
    if (S.busy) { rerunTimer = setTimeout(go, 200); return; }
    lookup({ ...(S.confirmed ? { confirmMatchedAddress: true } : {}), ...(S.parcelApn ? { parcelApn: S.parcelApn } : {}), ...extra });
  };
  rerunTimer = setTimeout(go, 150);
}
/** The owner picked what they own. Their other typed answers stay unless they no longer apply. */
function chooseOwn(type, id) {
  if (!TYPE_OF_VIEW[VIEW_OF_OWN[type]] || !S.profile) return;
  const before = viewNow().view;
  const next = VIEW_OF_OWN[type];
  S.ownerType = type; S.wholeBuilding = next === 'building' && S.wholeBuilding;
  if (next !== 'condo') S.unit = null;
  if (next !== 'building') S.roofType = null;
  const gone = new Set(dropFor[next] ?? []);
  S.owner = Object.fromEntries(Object.entries(S.owner).filter(([k]) => !gone.has(k)));
  setOwner('property_type', type);
  S.focusId = id;
  renderAll();
  if (before !== next && S.path === 'county' && !S.notFound) scheduleRerun({ focusId: id });
}

// ---------------------------------------------------------------------------------------------------------------
// compute (all numbers come from /core)
// ---------------------------------------------------------------------------------------------------------------
noteSource();
let countedRun = -1; // one anonymous count per estimate shown, never per edit
function compute() {
  const now = nowIso();
  // an owner with no looked-up place (typed details themselves) may say which verified rules apply; a looked-up place always wins
  const view = viewNow().view;
  const mu = parseFloat(S.maxUpfront);
  // all numbers come from core/legal-income.js (the same call the Host Console quick scan makes): stay lengths, "Do you live here?",
  // the verified caps, taxes and fees, the ranking. Not answered: the "you live here" case in full and the "you do not live here" case beside it.
  const L = legalIncomeView(S.profile, { now, view, residence: S.residence === 'no' ? 'no' : S.residence === 'yes' ? 'yes' : null, rulePlace: S.rulePlace, overrides: S.overrides, goal: S.goal,
    includeInvestments: S.includeInvestments, onlyKnownRules: S.onlyKnownRules, noStrangers: S.noStrangers,
    maxUpfrontCents: S.maxUpfront !== '' && Number.isFinite(mu) && mu >= 0 ? Math.round(mu * 100) : null, // dollars typed by the owner -> cents
    feasibility: feasibleOn() ? { assumptions: S.feasAssume, demand: S.demand ?? {},
      // the sourced price inputs (core/price-inputs.js): listed asking prices for the nightly and 30+ day options, a commercial comparison
      // for garage storage; a 12-month lease has none: HUD's area gross rent is shown beside it as a benchmark only. Occupancy stays an assumption
      ...priceInputs({ profile: S.profile, now, view, asking: S.asking ?? null, spaces: yourSpaces?.rentFacts() ?? null }) } : null });
  if (countedRun !== S.run && S.phase === 'results' && !S.notFound) { countedRun = S.run; countEstimate(L.allOpps.map((o) => o.categoryKey)); }
  const main = L.main;
  // only the value that could not be used is dropped (and said so); the owner's other numbers for that option stay
  for (const { id, key } of main.badFields ?? []) {
    S.error = 'That value could not be used. Check it and try again.';
    if (key === 'result' || !S.overrides[id]) delete S.overrides[id];
    else { delete S.overrides[id][key]; if (!Object.keys(S.overrides[id]).length) delete S.overrides[id]; }
  }
  S.placeResolved = L.placeResolved;
  S.rulePlaces = L.places;
  const byId = Object.fromEntries(main.opps.map((o) => [o.id, o]));
  return { now, opps: main.opps, estimates: main.estimates, opt: main.opt, ranking: main.ranking, byId, view, hoa: L.hoa, hoaBlocked: L.hoaBlocked, hold: L.hold, other: L.other, residenceMatters: L.residenceMatters, places: L.places, placeKnown: L.placeKnown, placeResolved: L.placeResolved, coverage: main.coverage, groups: main.groups, assetTypes: main.assetTypes,
    feas: main.feasibility ?? null, removed: L.removed ?? [] };
}

// ---------------------------------------------------------------------------------------------------------------
// rendering. Every render keeps focus where it was and keeps text the owner is typing (late values never overwrite it).
// ---------------------------------------------------------------------------------------------------------------
function renderAll() {
  queueMicrotask(() => Q.afterRender()); // owner questions: move focus and (only if needed) the scroll once the page is drawn
  const explicit = S.focusId;
  S.focusId = null;
  const a = document.activeElement;
  const inPage = a && a !== document.body && a.id && (els.results.contains(a) || els.lookup.contains(a) || els.earn.contains(a));
  const keep = !explicit && inPage && a instanceof HTMLInputElement && a.type !== 'checkbox'
    ? { value: a.value, s: a.selectionStart, e: a.selectionEnd, invalid: a.getAttribute('aria-invalid') } : null;
  const target = explicit ?? (inPage ? a.id : null);
  curView = S.profile ? viewNow().view : null;
  const held = S.autoNotes.length && !S.autoRender ? earnShown() : null;
  if (S.page === 'earn') { renderEarn(); if (held) settleNotes(held, earnShown()); }
  else { renderLookup(); renderResults(); }
  try { yourSpaces?.update(); } catch (e) { console.error('your spaces', e); }
  // one picture spot, two pictures: the adjustable lot for a house, building or land; the read-only building view for one unit in a building
  try { if (curView === 'condo') { lotMap.hide(); ctxMap.update(); } else { ctxMap.hide(); lotMap.update(); } } catch { /* the picture is optional */ }
  if (!target) return;
  const el = document.getElementById(target);
  if (!el) return;
  if (keep && el instanceof HTMLInputElement) {
    el.value = keep.value;
    if (keep.invalid) el.setAttribute('aria-invalid', keep.invalid);
  }
  unfold(el); // a target inside a section folded on a phone opens it first
  if (document.activeElement !== el) el.focus({ preventScroll: !explicit });
  if (keep && el instanceof HTMLInputElement) { try { el.setSelectionRange(keep.s, keep.e); } catch { /* not a text field */ } }
}

function dKey(key, label, body, _unused = false, cls = 'panel') {
  const open = S.open.has(key);
  return `<details class="${cls}" data-dk="${esc(key)}"${open ? ' open' : ''}><summary>${label}</summary>${body}</details>`;
}

function renderLookup() {
  const found = S.phase === 'results' && S.result?.kind === 'ok' && !S.notFound;
  const heading = $('#h-address');
  const headingRow = heading.parentElement;
  let changeAddress = $('#change-address');
  if (found && !changeAddress) {
    changeAddress = document.createElement('button');
    changeAddress.type = 'button';
    changeAddress.id = 'change-address';
    changeAddress.className = 'linkbtn address-change';
    changeAddress.setAttribute('aria-controls', els.form.id);
    changeAddress.setAttribute('aria-expanded', 'false');
    headingRow.append(changeAddress);
    changeAddress.addEventListener('click', () => {
      const expand = els.form.hidden;
      changeAddress.setAttribute('aria-expanded', String(expand));
      renderLookup();
      if (expand) els.input.focus();
    });
    $('.skip').addEventListener('click', (event) => {
      if (!els.form.hidden || els.viewProperty.hidden) return;
      event.preventDefault();
      changeAddress.click();
    });
  }
  if (changeAddress) {
    if (!found) changeAddress.setAttribute('aria-expanded', 'false');
    const collapsed = found && changeAddress.getAttribute('aria-expanded') !== 'true';
    if (collapsed) {
      const address = S.profile?.attributes.address;
      const full = String(hasValue(address) ? address.value : S.address);
      const comma = full.indexOf(',');
      heading.textContent = comma < 0 ? full : full.slice(0, comma);
      if (comma >= 0) {
        const locality = document.createElement('span');
        locality.className = 'address-locality';
        locality.textContent = full.slice(comma);
        heading.append(locality);
      }
      heading.title = full;
    } else {
      heading.textContent = 'Your property';
      heading.removeAttribute('title');
    }
    changeAddress.hidden = !found;
    changeAddress.textContent = collapsed ? 'Change address' : 'Hide address form';
    els.form.hidden = collapsed;
    els.status.classList.toggle('sr-only', collapsed);
    headingRow.parentElement.classList.toggle('address-compact', collapsed);
  }

  const parts = [];
  if (S.phase === 'confirm' && S.result) {
    parts.push(`<section class="card" aria-labelledby="h-confirm"><h2 id="h-confirm">Is this your property?</h2>
      ${S.result.outside ? `<p class="callout warn" id="outside-area" role="alert" style="margin-top:8px">${esc(S.result.outside)}</p>` : ''}
      <p class="stack" style="margin-top:8px">We found <strong id="matched-address">${esc(S.result.matchedAddress)}</strong>. Is this your property?</p>
      <p class="small muted" style="margin-top:6px">You typed: ${esc(S.address)}</p>
      <div class="row" style="margin-top:12px"><button class="btn primary" id="confirm-yes" type="button" data-act="confirm-yes">Yes, that is my property</button>
      <button class="btn" id="confirm-no" type="button" data-act="confirm-no">No, edit the address</button></div></section>`);
  }
  if (S.phase === 'candidates' && S.result) {
    const list = S.result.candidates.map((c, i) => `<li class="row between" style="padding:8px 0;border-top:${i ? '1px solid var(--line)' : '0'}">
        <span>${c.address ? esc(c.address) : 'Property with no street address'}${c.apn ? ` <span class="muted small">(parcel ${esc(c.apn)})</span>` : ''}</span>
        <button class="btn sm" id="pick-${safeId(c.apn ?? i)}" type="button" data-act="pick" data-apn="${esc(c.apn ?? '')}"${c.apn ? '' : ' disabled'}>This is mine</button></li>`).join('');
    parts.push(`<section class="card" aria-labelledby="h-cands"><h2 id="h-cands">Which one is yours?</h2>
      <p class="small muted" style="margin-top:6px">Several properties match that address. Pick yours.</p>
      <ul class="plain" style="list-style:none;padding:0;margin-top:8px">${list}</ul>
      <div style="margin-top:10px"><button class="btn" id="cand-none" type="button" data-act="cand-none">None of these. I will add the details myself</button></div></section>`);
  }
  if (S.phase === 'identity' && S.result?.id) parts.push(identityHtml(S.result.id));
  if (S.phase === 'building' && S.census) parts.push(buildingStepHtml(S.census));
  if (S.phase === 'unit' && S.unitAsk) parts.push(unitStepHtml());
  els.lookup.innerHTML = parts.join('');
  if (S.phase === 'unit') paintUnitList();
}

// ---- which property did you mean? (core/property-identity.js needs_confirmation) ----------------------------------------
const DIFFERS = { city: 'another city', zip: 'another ZIP', number: 'another house number', direction: 'another direction (N/S/E/W)', 'street type': 'another street type', unit: 'another unit',
  'city not typed': 'no city was typed', 'given as parcel number': 'the parcel number handed over', 'given as address': 'the address typed', 'several at this address': 'same address, separate parcel', 'point not inside': 'near the point', 'under the point': 'under the point', point: 'not where the chosen suggestion points', 'given as point': 'where the chosen suggestion points' };
function identityHtml(id) {
  const list = id.candidates.map((c, i) => `<li class="row between" style="padding:8px 0;border-top:${i ? '1px solid var(--line)' : '0'}">
      <span><strong>${esc(c.siteAddress)}</strong><br><span class="small muted">${esc([c.city, c.useDescription, (c.differsBy ?? []).map((d) => DIFFERS[d] ?? d).join(', ')].filter(Boolean).join(' · '))}</span></span>
      <button class="btn sm" id="id-pick-${safeId(c.parcelId ?? i)}" type="button" ${c.address ? `data-act="id-address" data-address="${esc(c.address)}"` : `data-act="id-pick" data-parcel="${esc(c.parcelId ?? '')}"${c.parcelId ? '' : ' disabled'}`}>This is mine</button></li>`).join('');
  return `<section class="card" aria-labelledby="h-identity" id="identity-step"><h2 id="h-identity">Which property did you mean?</h2>
    <p class="callout warn" role="alert" style="margin-top:8px" id="identity-reason">${esc(id.reason)}</p>
    <p class="small muted" style="margin-top:6px">You typed: ${esc(S.address)}. Nothing is shown until you choose: we never pick a property for you.</p>
    ${list ? `<ul class="plain" style="list-style:none;padding:0;margin-top:8px">${list}</ul>` : ''}
    ${id.candidateCount > id.candidates.length ? `<p class="tiny muted">${esc(nf.format(id.candidateCount - id.candidates.length))} more not shown: add the city and ZIP to narrow it.</p>` : ''}
    <div class="row" style="margin-top:10px"><button class="btn" id="id-none" type="button" data-act="confirm-no">None of these. Edit the address</button>
    <button class="btn" id="id-manual" type="button" data-act="cand-none">Add the details myself</button></div>
    <p class="tiny muted" style="margin-top:8px">Parcels: ${esc(PARCEL_CREDIT)}.</p></section>`;
}

// ---- which building is yours? (core/census-address.js: the point is along the street, not on a roof) ----------------------
function buildingStepHtml({ match, buildings, label }) {
  const polys = (g) => (g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates]);
  const pts = [[match.lng, match.lat], ...buildings.flatMap((b) => polys(b.polygon).flatMap((p) => p[0]))];
  const kx = 111320 * Math.cos((match.lat * Math.PI) / 180), ky = 110540, pad = 8, xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const w = Math.min(...xs) - pad / kx, e = Math.max(...xs) + pad / kx, s = Math.min(...ys) - pad / ky, n = Math.max(...ys) + pad / ky;
  const W = (e - w) * kx, H = (n - s) * ky, u = Math.max(W, H) / 100;
  const xy = (lng, lat) => `${((lng - w) * kx).toFixed(2)},${((n - lat) * ky).toFixed(2)}`;
  const spot = (tag, lng, lat, a, b) => { const [x, y] = xy(lng, lat).split(','); return `<${tag} ${a}="${x}" ${b}="${y}"`; };
  const shapes = buildings.map((b, i) => `<g data-act="building-pick" data-i="${i}"><path fill-rule="evenodd" d="${polys(b.polygon).flat().map((r) => `M${r.map((p) => xy(p[0], p[1])).join('L')}Z`).join('')}"/>${spot('text', b.at.lng, b.at.lat, 'x', 'y')} font-size="${(5 * u).toFixed(2)}">${i + 1}</text></g>`).join('');
  const list = buildings.map((b, i) => `<li class="row between" style="padding:8px 0;border-top:${i ? '1px solid var(--line)' : '0'}">
      <span><strong>Building ${i + 1}</strong><br><span class="small muted">about ${esc(nf.format(b.areaSqft))} sq ft on the ground, ${esc(nf.format(Math.round(b.distanceM * 3.28084)))} ft from the point</span></span>
      <button class="btn sm" id="bld-pick-${i}" type="button" data-act="building-pick" data-i="${i}" aria-label="Building ${i + 1} is mine">This is mine</button></li>`).join('');
  return `<section class="card" aria-labelledby="h-building" id="building-step"><h2 id="h-building" tabindex="-1">Which building is yours?</h2>
    <p style="margin-top:8px"><strong id="matched-address">${esc(match.text)}</strong></p>
    <p class="callout" id="census-label" style="margin-top:8px">${esc(label)}</p>
    <svg class="bld-map" viewBox="0 0 ${W.toFixed(2)} ${H.toFixed(2)}" role="img" aria-label="The nearest buildings, numbered as in the list below, and the point along the street"><image href="${esc(photoUrl([w, s, e, n], 640))}" width="${W.toFixed(2)}" height="${H.toFixed(2)}" preserveAspectRatio="none"/>${shapes}${spot('circle', match.lng, match.lat, 'cx', 'cy')} r="${(1.4 * u).toFixed(2)}"/></svg>
    <p class="tiny muted">North is up. The dot is the point along the street. Aerial photo: USDA NAIP (US Government imagery). Buildings: Overture Maps Foundation (ODbL), © OpenStreetMap contributors.</p>
    <ul class="plain" style="list-style:none;padding:0;margin-top:8px">${list}</ul>
    <div class="row" style="margin-top:10px"><button class="btn" id="bld-edit" type="button" data-act="confirm-no">Edit the address</button>
    <button class="btn" id="bld-none" type="button" data-act="cand-none">None of these. I will add the details myself</button></div></section>`;
}

// ---- which unit is yours? ---------------------------------------------------------------------------------------------
const norm = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '');
/** The units matching what the owner typed (the label or the unit, any part of it, spaces and signs ignored). */
function unitMatches() {
  const q = norm(unitUi.q);
  const all = S.unitAsk?.units ?? [];
  return q ? all.filter((u) => norm(u.label).includes(q) || norm(u.unit).includes(q)) : all;
}
function unitStepHtml() {
  const a = S.unitAsk, n = a.unitCount, only = a.missed && a.units.length === 1 ? a.units[0].unit : null; // the one record here is another unit's
  return `<section class="card" aria-labelledby="h-unit" id="unit-step"><h2 id="h-unit" tabindex="-1">${only ? 'Which unit is yours?' : `This address has ${esc(nf.format(n))} home${n === 1 ? '' : 's'}. Which one is yours?`}</h2>
    ${only ? `<p class="callout warn" id="unit-missed">${esc(unitNotFoundText(a.unit, only))} Pick it if it is yours, or correct your unit below.</p>` : a.missed ? `<p class="small muted" id="unit-missed">We did not see ${esc(a.missed)} in this building. Pick yours from the list.</p>` : ''}
    <label class="f" for="unit-filter" style="margin-top:10px">Find your home</label>
    <input id="unit-filter" type="text" role="combobox" aria-expanded="true" aria-controls="unit-list" aria-autocomplete="list" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="Type your unit number" value="${esc(unitUi.q)}">
    <p class="tiny muted" id="unit-count" role="status" aria-live="polite"></p>
    <ul id="unit-list" class="unit-list" role="listbox" tabindex="-1" aria-label="Homes in this building"></ul>
    ${a.unit ? `<div class="row" style="margin-top:12px"><label class="f" for="unit-typed">Correct your unit number<input id="unit-typed" type="text" maxlength="12" autocomplete="off" spellcheck="false" value="${esc(a.unit)}"></label>
    <button class="btn" id="unit-typed-ok" type="button" data-act="unit-typed">Look again</button></div>
    <p style="margin-top:10px"><button class="btn" id="unit-manual" type="button" data-act="unit-manual">Continue with Unit ${esc(a.unit)}: I will enter its details</button></p>` : ''}
    ${only ? '' : `<p class="unit-or small muted" aria-hidden="true">or</p>
    <button class="btn" id="unit-whole" type="button" data-act="unit-whole">I own the whole building</button>`}</section>`;
}
/** Fill the list for the current filter without rebuilding the field the owner is typing in. */
function paintUnitList() {
  const list = document.getElementById('unit-list'), input = document.getElementById('unit-filter'), count = document.getElementById('unit-count');
  if (!list || !input) return;
  const m = unitMatches();
  if (unitUi.active >= m.length) unitUi.active = m.length - 1;
  list.innerHTML = m.map((u, i) => `<li id="unit-opt-${i}" role="option" data-unit="${esc(u.unit)}" aria-selected="${i === unitUi.active ? 'true' : 'false'}" class="${i === unitUi.active ? 'active' : ''}">${esc(u.label)}</li>`).join('');
  const total = S.unitAsk.units.length;
  count.textContent = !total ? '' : m.length === total ? `${nf.format(total)} homes` : m.length ? `${nf.format(m.length)} of ${nf.format(total)} homes` : 'No home matches that. Check the number, or pick from the full list.';
  if (unitUi.active >= 0) { input.setAttribute('aria-activedescendant', `unit-opt-${unitUi.active}`); list.children[unitUi.active]?.scrollIntoView?.({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
}
function chooseUnit(unit) {
  S.unit = String(unit); S.wholeBuilding = false; S.ownerType = null; S.unitAsk = null;
  lookup({ ...(S.confirmed ? { confirmMatchedAddress: true } : {}), ...(S.parcelApn ? { parcelApn: S.parcelApn } : {}) });
}
/** No record for the unit given: go on with that unit and only what the owner types. Nothing of another unit's record comes along. */
function unitByHand(unit) {
  S.address = withUnit(parseUnit(S.address).base, `Unit ${unit}`); els.input.value = S.address;
  S.unit = String(unit); S.unitAsk = null; S.wholeBuilding = false; S.ownerType = null; S.result = null; S.phase = 'results'; S.notFound = true; S.base = createProfile(); S.extra = {};
  S.identity = { status: 'needs_confirmation', code: 'unit_not_found', reason: unitNotFoundText(unit, null), candidates: [], property: null };
  recompute(); chooseOwn('condo', 'h-profile');
  announce(`Add what you know about Unit ${unit} below.`); S.keepStatus = true;
}
function chooseWhole() {
  S.wholeBuilding = true; S.unit = null; S.ownerType = null; S.unitAsk = null;
  lookup({ ...(S.confirmed ? { confirmMatchedAddress: true } : {}), ...(S.parcelApn ? { parcelApn: S.parcelApn } : {}) });
}

/** Page 1: the property list and the questions. No earnings content at all; nothing is computed here. */
function renderResults() {
  const ready = S.phase === 'results' && Boolean(S.profile);
  els.nextBar.hidden = !(ready || S.busy);
  els.next.disabled = !ready;
  const holder = document.getElementById('lot-map-holder'), mnt = document.getElementById('lot-map');
  if (holder && mnt && !holder.contains(mnt)) holder.append(mnt); // keep the mount point alive across the re-render
  if (!ready) { els.results.innerHTML = ''; return; }
  els.results.innerHTML = `<div class="stack">
    ${profileHtml()}
    <p class="small muted" id="session-note">Your address and answers are not saved (Everyspace keeps only an anonymous count of estimates shown and the kinds of space on them). If you reload or leave this page, everything you entered here is cleared and you start again.</p>
  </div>`;
  // the map agent's mount point lives in index.html (#lot-map); put it back between the heading and the list after each render
  const slot = document.getElementById('lot-map-slot'), mount = document.getElementById('lot-map');
  if (slot && mount) slot.append(mount);
  S.keepStatus = false;
}

// ---- profile -------------------------------------------------------------------------------------------------

/** A pool source other than a map already past the page's cap has yet to answer. */
const poolPending = () => S.latePool > 0 && !S.profile?.attributes?.pool_present?.mapOnly;
/** A fact whose source did not answer. */
const unchecked = (a) => a?.tag === 'unavailable' && a.note === NOT_CHECKED;
/** A pool line without a value whose source gave a reason: it could not be checked, or the permits ask. */
const poolUnknown = (a) => unchecked(a) || a?.note === NO_POOL_PERMIT;
const hasValue = (a) => Boolean(a) && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined;
/** The keys listed, in order: the fixed list, then the extras that have something, then any other owner fact. */
function factKeys() {
  const attrs = S.profile.attributes;
  const view = viewNow().view;
  const present = (k) => (hasValue(attrs[k]) || k in S.owner) && !attrs[k]?.hidden;
  if (view === 'condo') return [...CONDO_FACTS];
  let keys = view === 'land' ? [...LAND_FACTS] : [...FACT_ORDER];
  // usable lines sit right after the line they refine; only when the lookup (or the owner) supplied them
  const put = (after, ...ks) => { const w = ks.filter(present); keys.splice(keys.indexOf(after) + 1, 0, ...w); };
  if (view !== 'land') { put('yard_area_sqft', 'driveway_area_sqft'); put('garage_present', 'garage_area_sqft'); }
  put('yard_area_sqft', ...(view === 'land' ? ['green_area_sqft', 'tree_cover_sqft'] : AFTER_YARD)); put('yard_area_sqft', 'usable_yard_sqft'); put('back_yard_sqft', 'usable_back_yard_sqft'); put('front_yard_sqft', 'usable_front_yard_sqft');
  if (view !== 'land') {
    const extra = (k) => !keys.includes(k) && !HIDDEN.has(k) && !HIDDEN_RE.test(k) && !attrs[k]?.hidden && (hasValue(attrs[k]) || k in S.owner) && kindOf(k, attrs[k]?.value) !== null && kindOf(k, attrs[k]?.value) !== 'equipment';
    for (const k of MORE_ORDER) if (extra(k) || (unchecked(attrs[k]) && !keys.includes(k))) keys.push(k);
    for (const k of Object.keys(attrs)) if (extra(k)) keys.push(k);
  }
  keys = keys.filter((k) => !attrs[k]?.hidden);
  // an apartment building: its own lines first, then everything a house gets
  return view === 'building' ? [...BUILDING_FACTS, ...keys.filter((k) => !BUILDING_FACTS.includes(k))] : keys;
}

/** What the input shows for a stored value. */
function shownText(key, a) {
  if (key === 'unit_label' && S.unit && (!hasValue(a) || S.unitDirty)) return `Unit ${S.unit}`;
  if (!hasValue(a)) return '';
  const v = a.value;
  if (typeof v !== 'number') return String(v);
  if (key === 'year_built' || key === 'remodeled_year') return String(v);
  const u = unitOf(key);
  const shown = v * u.factor;
  return u.factor === 1 ? nf.format(shown) : new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(shown);
}

/** Where an assessor value is from; a count read from the record's words (la-assessor.js, its method) says which words. */
const assessorNote = (a) => { const said = /^UseDescription "([^"]+)"/.exec(String(a.method ?? ''))?.[1]; return `From the county assessor record${said ? `'s description (“${said}”)` : ''}`; };
const fromAssessor = (a) => a?.tag !== 'owner-confirmed' && /\bassessor\b/i.test(String(a?.source ?? ''));
function factRow(key) {
  const a = S.profile.attributes[key];
  const kind = kindOf(key, a?.value) ?? 'number';
  const has = hasValue(a) || (key === 'unit_label' && Boolean(S.unit));
  const mine = key in S.owner;
  const loading = !has && !mine && S.loading.has(key);
  // the unit line can be shown from the unit chosen on the page before the profile has a unit_label attribute (the identity path): no tag then
  const est = has && !mine && a?.tag === 'estimated';
  const id = `f-${safeId(key)}`;
  const label = factLabel(key);
  const approx = `<span class="approx"${est ? ` title="${esc(ESTIMATE_TIP)}"` : ' aria-hidden="true"'}>${est ? `<span aria-hidden="true">≈</span><span class="sr-only">Estimated:</span>` : ''}</span>`;
  const hint = S.hints[key] ? `<p class="fact-hint" id="hint-${safeId(key)}" role="alert">${esc(S.hints[key])}</p>` : '';
  const describe = S.hints[key] ? ` aria-describedby="hint-${safeId(key)}" aria-invalid="true"` : '';
  let labelHtml, ctl;
  const qTitle = OWNER_QUESTIONS[key] && curView && (curView === 'condo' || curView === 'building') ? ` title="${esc(OWNER_QUESTIONS[key].question)}"` : '';
  if (kind === 'bool') {
    labelHtml = `<span class="flabel" id="${id}-l"${qTitle}>${esc(label)}</span>`;
    ctl = `${approx}<span class="yn${loading ? ' loading' : ''}" role="group" aria-labelledby="${id}-l"${loading ? ' aria-busy="true"' : ''}>${['yes', 'no'].map((v) => `<button type="button" class="yn-b" id="${id}-${v}" data-act="fact-bool" data-key="${esc(key)}" data-v="${v}" aria-pressed="${has && a?.value === (v === 'yes') ? 'true' : 'false'}"${est ? ` title="${esc(ESTIMATE_TIP)}"` : ''}>${v === 'yes' ? 'Yes' : 'No'}</button>`).join('')}</span>`;
  } else if (kind === 'choice') {
    labelHtml = `<span class="flabel" id="${id}-l"${qTitle}>${esc(label)}</span>`;
    ctl = `${approx}<span class="yn choice" role="group" aria-labelledby="${id}-l">${CHOICES[key].map(([v, l]) => `<button type="button" class="yn-b" id="${id}-${v}" data-act="fact-choice" data-key="${esc(key)}" data-v="${v}" aria-pressed="${has && a?.value === v ? 'true' : 'false'}">${l}</button>`).join('')}</span>`;
  } else if (kind === 'type') {
    labelHtml = `<label class="flabel" for="${id}">${esc(label)}</label>`;
    ctl = `${approx}<select id="${id}" data-fact="${esc(key)}"${est ? ` title="${esc(ESTIMATE_TIP)}"` : ''}><option value="">Add</option>${PROPERTY_TYPES.map(([k, l]) => `<option value="${k}"${has && a?.value === k ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  } else {
    const u = kind === 'number' ? unitOf(key) : { label: '' };
    labelHtml = `<label class="flabel" for="${id}"${qTitle}>${esc(label)}</label>`;
    ctl = `${approx}<input id="${id}" type="text" ${kind === 'number' ? 'inputmode="decimal" ' : ''}autocomplete="off" spellcheck="false" data-fact="${esc(key)}" data-kind="${kind}" value="${esc(shownText(key, a))}" placeholder="Add"${loading ? ' class="loading" aria-busy="true"' : ''}${est ? ` title="${esc(ESTIMATE_TIP)}"` : ''}${describe}>${kind === 'number' ? `<span class="unit"${u.label ? '' : ' aria-hidden="true"'}>${esc(u.label)}</span>` : ''}`;
  }
  const meta = mine ? `<span class="edited">Edited by you</span><button type="button" class="linkbtn" id="undo-${safeId(key)}" data-act="undo" data-key="${esc(key)}" aria-label="Undo your change to ${esc(label)}">Undo</button>` : has && fromAssessor(a) ? `<span class="small muted">${esc(assessorNote(a))}</span>` : !has && !loading && key === 'pool_present' && (Object.values(POOL_ASKS).includes(a?.note) || (a?.note === NO_POOL_PERMIT && !S.latePool)) ? `<span class="small muted">${esc(a.note)}</span>` : !has && !loading && unchecked(a) && !(key === 'pool_present' && poolPending()) ? `<span class="small muted">${NOT_CHECKED}</span>` : '';
  return `<div class="fact${kind === 'number' ? ' num' : ''}" data-key="${esc(key)}" data-state="${mine ? 'edited' : loading ? 'loading' : has ? (est ? 'estimated' : 'value') : 'empty'}">
    ${labelHtml}<div class="fact-ctl">${ctl}</div><div class="fact-meta">${meta}</div>${hint}</div>`;
}

function sourcesHtml(keys) {
  const rows = [];
  const attrs = S.profile.attributes;
  for (const k of ['address', 'parcel_id', ...keys]) {
    const a = attrs[k];
    if (!hasValue(a) && !(k in S.owner)) continue;
    const src = a.tag === 'owner-confirmed' ? 'You' : a.source;
    rows.push(`<tr data-src="${esc(k)}"><th scope="row">${esc(factLabel(k))}</th><td>${esc(src)}</td><td>${esc(dateText(a.retrievedAt))}</td></tr>`);
  }
  if (!rows.length) return '';
  return dKey('sources', 'Where these numbers come from', `<div class="tablewrap"><table class="sources" id="sources-table"><caption class="sr-only">Where each number came from</caption>
    <thead><tr><th scope="col">Fact</th><th scope="col">Source</th><th scope="col">Date</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`, false, 'panel sources');
}

const YARD_GROUP = ['front_yard_sqft', 'usable_front_yard_sqft', 'back_yard_sqft', 'usable_back_yard_sqft', 'yard_area_sqft', 'usable_yard_sqft'];
/** The fact lines; one short helper line closes the yard group when usable-yard lines are shown. */
function factRowsHtml(keys) {
  const usable = keys.some((k) => k.startsWith('usable_'));
  const last = usable ? keys.filter((k) => YARD_GROUP.includes(k)).pop() : null;
  return keys.map((k) => factRow(k) + (k === last ? '<p class="yard-note small muted" id="yard-note">Usable yard leaves out strips too narrow to use.</p>' : '')).join('');
}

/** "What do you own here?": four plain choices, the one the lookup knows pre-selected with ≈ until the owner touches it. */
function ownHtml() {
  const { view, guessed } = viewNow();
  const opts = OWN_CHOICES.map(([type, v, label]) => `<label class="own-opt" for="own-${v}"><input type="radio" name="own" id="own-${v}" value="${type}" data-act="own"${view === v ? ' checked' : ''}><span>${esc(label)}${view === v && guessed ? ` <span class="approx" title="${esc(ESTIMATE_TIP)}"><span aria-hidden="true">≈</span><span class="sr-only">Estimated:</span></span>` : ''}</span></label>`).join('');
  return `<fieldset class="own" id="own"><legend id="own-l">What do you own here?</legend><div class="own-opts">${opts}</div>${view ? '' : '<p class="small muted" id="type-hint">Choose what you own to see more ideas. We will show the lines that fit.</p>'}</fieldset>`;
}

/** Which parcel this is and why, from the shared identity: the rules city, and any note (a community name, a unit that is not its own parcel, a possible ADU). */
/** The two-letter state typed, when it is not California; null otherwise. @param {string} text */
function otherState(text) { const t = parseTyped(String(text ?? '')); return t.ok && t.state && t.state !== 'CA' ? t.state : null; }
function identityLineHtml() {
  const id = S.identity;
  if (id?.fellBack === true && !S.notFound) return '<p class="small muted" id="identity-line" data-identity="unconfirmed">This property was found by the address search; its parcel was not checked against the county parcel record this time. Check the address and parcel number.</p>';
  if (S.census && S.picked) return `<div class="small muted" id="identity-line" data-identity="census"><p>${esc(S.census.label)}</p><p><button class="btn sm" id="building-again" type="button" data-act="building-again">Not mine: pick another building</button></p></div>`;
  if (!id || id.status !== 'matched' || !id.property) return '';
  const j = id.property.jurisdiction;
  const rulesOf = j.unincorporated ? 'unincorporated Los Angeles County' : j.city ? `the City of ${j.city}` : 'not known';
  const pd = S.pickedDiff;
  const chosen = pd ? `<p class="identity-note" id="picked-differs" role="note"><strong>This is not the address you typed.</strong> You chose a suggested address (another ${esc(pd.differsBy.join(', '))}); you typed “${esc(pd.typed)}”. Check that this is your property.</p>` : '';
  return `<div class="small muted" id="identity-line" data-parcel-key="${esc(id.property.key)}">${chosen}<p>One county parcel matches this address exactly. Local rules: ${esc(rulesOf)}${j.postalCity && j.city && j.postalCity !== j.city ? ` (the mailing city is ${esc(j.postalCity)})` : ''}, from the assessor record.</p>
    ${id.notes.map((n) => `<p class="identity-note">${esc(n)}</p>`).join('')}</div>`;
}
function profileHtml() {
  const attrs = S.profile.attributes;
  const addr = hasValue(attrs.address) ? String(attrs.address.value) : S.address;
  const apn = hasValue(attrs.parcel_id) ? String(attrs.parcel_id.value) : '';
  const keys = factKeys();
  const { view } = viewNow();
  const total = hasValue(attrs.complex_unit_count) && typeof attrs.complex_unit_count.value === 'number' ? attrs.complex_unit_count.value : (S.unitCount ?? null);
  const condoLine = view === 'condo' ? `<p class="small muted" id="condo-context">${total ? `One of ${esc(nf.format(total))} homes in this building.` : 'One of the homes in this building.'} The grounds, roof and driveway are shared, so they are not counted as yours.</p>` : '';
  return `<section class="card" aria-labelledby="h-profile" id="property">
    <div class="prop-head"><h2 id="h-profile" tabindex="-1">${addr ? esc(addr) : 'Your property'}</h2>
      ${apn ? `<p class="small muted" id="prop-parcel">Parcel ${esc(apn)}</p>` : ''}
      <button class="btn primary sm next-top" id="next-earn-top" type="button" data-act="next-earn">Next: see what it could earn</button></div>
    ${S.notFound && S.serviceDown ? `<div class="callout warn" id="service-down" role="alert"><p>${esc(SERVICE_DOWN)}</p><p><button class="btn primary sm" id="retry-lookup" type="button" data-act="retry-lookup">Try again</button></p></div>` : ''}
    ${S.notFound && !S.serviceDown ? `<p class="callout" id="not-found">${esc(S.identity && S.identity.status !== 'matched' && !S.identity.fellBack ? `${S.identity.reason} Add your property details below if you want an estimate anyway.` : "We couldn't find that address automatically. Add your property details below.")}</p>` : ''}
    ${identityLineHtml()}
    ${ownHtml()}
    ${condoLine}
    <p class="small muted" id="facts-help">Type over any number that is not right. Everything below updates at once. ${esc(REASSURE)}</p>
    <div id="lot-map-slot"></div>
    <div class="facts" id="facts" data-view="${esc(view ?? '')}">${factRowsHtml(keys)}</div>
    <div style="margin-top:12px">${Q.html()}</div>
    <div style="margin-top:12px">${sourcesHtml(keys)}</div>
  </section>`;
}

// ---- opportunities ---------------------------------------------------------------------------------------------

const RULE_WORDS = {
  feasible: ['ok', 'Allowed under the rules we have on file'],
  restricted: ['warn', 'Allowed with conditions'],
  prohibited: ['bad', 'Not allowed under the rules we have on file'],
  unknown: ['warn', 'Local rules not checked — confirm with your city'],
};
const EFFECT_WORDS = { allow: 'allowed', restrict: 'restricted', prohibit: 'not allowed', require: 'requirement' };

function whyConfidence(o, e) {
  const price = e.inputs.priceCents.tag === 'owner-confirmed', units = e.inputs.unitsPerMonth.tag === 'owner-confirmed';
  const reasons = [];
  if (!price && !units) reasons.push('price and bookings are default assumptions, not from local data');
  else if (!price) reasons.push('the price is a default assumption, not from local data');
  else if (!units) reasons.push('the bookings are a default assumption, not from local data');
  const f = o.feasibility;
  if (f.status === 'unknown') reasons.push('local rules were not checked');
  else if (f.rules.some((r) => !r.verified)) reasons.push('the local rule text is not yet verified');
  const costMissing = e.missing.filter((k) => !NEEDED_KEYS.includes(k) && k !== 'seasonality');
  if (costMissing.length) reasons.push('some costs are not included');
  for (const n of e.notIncluded ?? []) reasons.push(n.reason);
  const fee = e.inputs.platformFeeRate;
  if (fee.tag === 'estimated') reasons.push('the listing-site fee is an unverified estimate');
  if ((o.unit === 'night' || o.unit === 'hour') && e.inputs.seasonality.tag === 'estimated') reasons.push('busy and quiet months are not set (flat year assumed)');
  if (o.evidenceConfidence < 0.4) reasons.push('the property details behind it are estimated');
  const reason = reasons.length ? reasons.join(', and ') : 'you entered your own price and bookings and the local rules are on file';
  return `How sure we are: ${e.confidenceLabel}. ${cap(reason)}.`;
}

function scenarioTable(o, e) {
  const head = SCENARIO_NAMES.map((s) => `<th scope="col">${cap(s)}</th>`).join('');
  const cells = (period, field, cls = '') => SCENARIO_NAMES.map((s) => {
    const c = e.scenarios[s][field];
    return `<td class="${cls}" data-opp="${esc(o.id)}" data-scenario="${s}" data-period="${period}" data-cents="${c}">${money(c)}</td>`;
  }).join('');
  const breakdownRows = COST_LINES.map(([field, label, keys, needsAll]) => {
    const missing = keys.filter((k) => e.inputs[k].tag === 'unavailable');
    const allMissing = keys.length && missing.length === keys.length;
    // a line that needs every one of its inputs and lacks one is not included, and says which: never a silent "−$0"
    const partMissing = needsAll && missing.length && !allMissing ? `Not included: ${missing.map((k) => (k === 'bookingsPerMonth' ? 'bookings' : 'cleaning cost')).join(' and ')} unknown` : '';
    const cs = SCENARIO_NAMES.map((s) => (allMissing ? '<td class="muted">Not included</td>' : partMissing ? `<td class="muted" data-not-included="${esc(field)}">${esc(partMissing)}</td>` : `<td>${field === 'grossCentsPerMonth' ? '' : '−'}${money(e.scenarios[s][field])}</td>`)).join('');
    return `<tr><th scope="row">${label}</th>${cs}</tr>`;
  }).join('');
  const net = SCENARIO_NAMES.map((s) => `<td><strong>${money(e.scenarios[s].noiCentsPerMonth)}</strong></td>`).join('');
  const upfront = SCENARIO_NAMES.map((s) => `<td>${e.inputs.upfrontCents.tag === 'unavailable' ? '<span class="muted">Unknown</span>' : money(e.scenarios[s].upfrontCents)}</td>`).join('');
  const gy = SCENARIO_NAMES.map((s) => `<td>${money(e.scenarios[s].grossCentsPerYear)}</td>`).join('');
  return `<div class="tablewrap"><table class="scen" data-scen-table="${esc(o.id)}"><caption class="sr-only">Estimated net income for ${esc(o.label)}</caption>
    <thead><tr><th scope="col">Net income</th>${head}</tr></thead>
    <tbody><tr><th scope="row">Per month</th>${cells('month', 'noiCentsPerMonth')}</tr>
    <tr><th scope="row">Per year</th>${cells('year', 'noiCentsPerYear', 'big')}</tr></tbody></table></div>
    ${dKey(`bd-${o.id}`, 'Where the money goes (per month)', `<div class="tablewrap"><table class="scen"><caption class="sr-only">Monthly breakdown for ${esc(o.label)}</caption>
      <thead><tr><th scope="col">Line</th>${head}</tr></thead><tbody>${breakdownRows}
      <tr><th scope="row">Net income</th>${net}</tr>
      <tr><th scope="row">Gross income per year</th>${gy}</tr>
      <tr><th scope="row">Start-up cost</th>${upfront}</tr></tbody></table></div>`, false, 'panel')}`;
}

function inputValueText(key, s) {
  if (s.tag === 'unavailable') return 'Not set';
  if (key === 'seasonality') return s.value.every((x) => x === s.value[0]) ? 'Flat across the year (no seasonal data)' : 'Varies by month';
  if (CENTS_KEYS.has(key)) return money2(s.value);
  if (RATE_KEYS.has(key)) return pct.format(s.value);
  return nf.format(s.value);
}
function inputEditor(o, key, idp, { prompt = '', showLabel = false } = {}) {
  const id = `${idp}-${safeId(o.id)}-${key}`;
  const unit = CENTS_KEYS.has(key) ? '$' : RATE_KEYS.has(key) ? '%' : '';
  const promptAttrs = prompt ? ` placeholder="Add" aria-describedby="${esc(prompt)}"` : '';
  return `<div class="edit-inline"><label class="${showLabel ? 'f earn-field-label' : 'sr-only'}" for="${id}">${esc(INPUT_LABEL(key, o.unit))}</label>${unit === '$' ? '<span aria-hidden="true">$</span>' : ''}<input id="${id}" type="number" min="0" step="any" inputmode="decimal"${promptAttrs} data-input-edit="${esc(o.id)}|${key}">${unit === '%' ? '<span aria-hidden="true">%</span>' : ''}
    <button class="btn sm primary" id="${idp}-save-${safeId(o.id)}-${key}" type="button" data-act="save-input" data-oid="${esc(o.id)}" data-key="${key}" data-field="${id}">Apply</button>
    ${idp === 'ei' ? `<button class="btn sm" id="ei-cancel-${safeId(o.id)}-${key}" type="button" data-act="cancel-input">Cancel</button>` : ''}</div>`;
}

function seasonalityEditor(o, values) {
  const id = `ei-${safeId(o.id)}-seasonality`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `<form class="earn-seasonality" data-seasonality-edit="${esc(o.id)}" aria-describedby="${id}-help">
    <p class="small muted" id="${id}-help">Use higher values for busier months and lower values for quieter months. Keep the yearly average at 1.</p>
    <div class="earn-months">${values.map((value, month) => `<label class="f">${months[month]}
      <input id="${month === 0 ? id : `${id}-${month}`}" type="number" min="0" step="any" inputmode="decimal" value="${esc(value)}" required></label>`).join('')}</div>
    <p class="inline-err" role="alert"></p>
    <div class="row"><button type="submit" class="btn sm primary" id="${id}-apply">Apply</button>
      <button type="button" class="btn sm" id="ei-cancel-${safeId(o.id)}-seasonality" data-act="cancel-input">Cancel</button></div>
  </form>`;
}

function applySeasonality(form, view) {
  const id = form.dataset.seasonalityEdit;
  const seasonality = [...form.querySelectorAll('input')].map((input) => input.valueAsNumber);
  try {
    withOverrides(view.estimates[id].inputs, { seasonality }, view.now);
  } catch {
    form.querySelector('[role="alert"]').textContent = 'Enter a value for each month so the average across the year is 1.';
    return;
  }
  S.dirty = true;
  S.overrides[id] = { ...S.overrides[id], seasonality };
  S.editInput = null;
  S.focusId = `ei-edit-${safeId(id)}-seasonality`;
  renderAll();
}

function assumptionsHtml(o, e) {
  const rows = INPUT_KEYS.map((key) => {
    const s = e.inputs[key];
    const editing = S.editInput && S.editInput.oppId === o.id && S.editInput.key === key;
    const overridden = S.overrides[o.id] && key in S.overrides[o.id];
    const actions = editing
      ? (key === 'seasonality' ? seasonalityEditor(o, s.value) : inputEditor(o, key, 'ei'))
        : `<button class="btn sm" id="ei-edit-${safeId(o.id)}-${key}" type="button" data-act="edit-input" data-oid="${esc(o.id)}" data-key="${key}" aria-label="${s.tag === 'unavailable' ? 'Fill in' : 'Edit'} ${esc(INPUT_LABEL(key, o.unit))}">${s.tag === 'unavailable' ? 'Fill in' : 'Edit'}</button>`
        + (overridden ? ` <button class="btn sm ghost" id="ei-reset-${safeId(o.id)}-${key}" type="button" data-act="reset-input" data-oid="${esc(o.id)}" data-key="${key}" aria-label="Reset ${esc(INPUT_LABEL(key, o.unit))} to the planning default">Reset</button>` : '');
    return `<tr data-input="${key}"><th scope="row">${esc(INPUT_LABEL(key, o.unit))}</th>
      <td data-label="Value" class="num">${esc(inputValueText(key, s))}</td>
      <td data-label="Where it came from">${badge(s.tag, s.source)}</td>
      <td data-label="Source">${s.tag === 'unavailable' ? '<span class="muted">—</span>' : esc(s.source)}${s.note ? `<div class="tiny muted">${esc(s.note)}</div>` : ''}</td>
      <td data-label="Confidence">${s.tag === 'unavailable' ? '<span class="muted">—</span>' : esc(confText(confidenceLabel(s.confidence)))}</td>
      <td data-label="Change">${actions}</td></tr>`;
  }).join('');
  const assumptions = e.assumptions.filter((a) => !a.text.startsWith('Not included')).map((a) => `<li>${esc(a.text)} <span class="muted">(${esc(a.source)})</span></li>`).join('');
  const notIncluded = e.missing.filter((k) => !NEEDED_KEYS.includes(k) && k !== 'seasonality');
  const notInc = notIncluded.length ? `<h4 style="margin-top:12px">Not included</h4><ul class="plain">${notIncluded.map((k) => `<li>${esc(INPUT_LABEL(k, o.unit))}: not set.${k === 'upfrontCents' ? '' : ' Not subtracted from the estimate; enter it to include it.'}</li>`).join('')}</ul>` : '';
  return dKey(`as-${o.id}`, 'Assumptions and sources', `<div class="tablewrap"><table class="stack-sm" data-assumptions="${esc(o.id)}"><caption class="sr-only">Inputs for ${esc(o.label)}</caption>
    <thead><tr><th scope="col">Input</th><th scope="col">Value</th><th scope="col">Where it came from</th><th scope="col">Source</th><th scope="col">Confidence</th><th scope="col">Change</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${assumptions ? `<h4 style="margin-top:12px">Assumptions</h4><ul class="plain">${assumptions}</ul>` : ''}${notInc}`);
}

function ruleHtml(o) {
  const f = o.feasibility;
  const [cls, words] = RULE_WORDS[f.status] ?? RULE_WORDS.unknown;
  const unverified = f.status !== 'unknown' && f.rules.some((r) => !r.verified) ? ' (rule text not yet verified)' : '';
  const reqs = f.requirements.length ? `<div class="small" style="margin-top:6px"><strong>What you would need:</strong><ul class="plain">${f.requirements.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>` : '';
  const rules = f.rules.filter((r) => r.effect !== 'require').map((r) => `<li>${esc(r.summary)} <span class="muted">(${EFFECT_WORDS[r.effect] ?? r.effect}, ${r.verified ? 'verified' : 'not verified'}${r.sourceUrl && /^https?:\/\//.test(r.sourceUrl) ? `, <a href="${esc(r.sourceUrl)}" rel="noopener noreferrer">source</a>` : ''})</span></li>`).join('');
  return `<span class="chip ${cls}" data-rule-status="${esc(f.status)}">${esc(words)}${unverified}</span>
    ${f.note && f.status !== 'unknown' ? `<p class="small muted" style="margin-top:6px">${esc(f.note)}</p>` : ''}
    ${f.status === 'unknown' ? `<p class="small muted" style="margin-top:6px">${esc(f.note ?? '')}</p>` : ''}
    ${rules ? `<ul class="plain small" style="margin-top:6px">${rules}</ul>` : ''}${reqs}`;
}

function needQuestion(keys, unit) {
  if (keys.length > 1) return 'What would you charge, and how often could you rent it?';
  if (keys[0] === 'priceCents') return `What would you charge per ${unit}?`;
  if (keys[0] === 'capacityUnitsPerMonth') return `How many ${unit}s a month is it available?`;
  return unit === 'month' ? 'How much of each month could you rent it?' : `How many ${unit}s a month could you rent it?`;
}

function needHtml(o, e) {
  const keys = e.missing.filter((k) => NEEDED_KEYS.includes(k));
  if (!keys.length) return '';
  const question = needQuestion(keys, o.unit);
  const id = `need-label-${safeId(o.id)}`;
  return `<div class="earn-need" data-unavailable="${esc(o.id)}">
    <p class="earn-question" id="${id}">${esc(question)}</p>
    ${keys.map((k) => `<div class="earn-answer">${inputEditor(o, k, 'need', { prompt: id, showLabel: keys.length > 1 })}</div>`).join('')}
  </div>`;
}

/** One way to earn, with its full breakdown and editable assumptions under "Details". */
function earnCard(o, e, { suffix = '', reason = '' } = {}) {
  const q = quantityOf(o);
  const view = viewNow().view;
  const hoaCheck = view === 'condo' && !(hasValue(S.profile.attributes.hoa_allows_rentals) && S.profile.attributes.hoa_allows_rentals.value === 'yes')
    ? '<p class="small hoa-check" data-hoa-check>Check your HOA\'s rental rules first</p>' : '';
  const perLo = q > 1 && e?.available ? perUnitYearCents(e, o, 'conservative') : null, perHi = q > 1 && e?.available ? perUnitYearCents(e, o, 'optimistic') : null;
  const perUnit = perLo !== null && perHi !== null ? `<p class="small muted per-unit" data-per-unit="${esc(o.id)}">about ${money(perLo)} to ${money(perHi)} a year each</p>` : '';
  const notes = o.notes.length ? `<ul class="plain small muted">${o.notes.map((n) => `<li>${esc(humanKeys(n))}</li>`).join('')}</ul>` : '';
  const basis = esc(BASIS_WORDS[o.basis] ?? o.basis);
  const unchecked = e.available && !(S.placeResolved && figureRulesApplied(o));
  // a use the place's verified rules do not reach (a pool, a backyard) is amber "no rule on file", not the red "NOT applied"
  const noRule = unchecked && uncheckedReason(o, S.placeResolved, S.rulePlaces ?? []) === 'no_rule_on_file';
  const cardNote = !unchecked ? '' : noRule
    ? `<p class="small card-no-rule" data-no-rule="${esc(o.id)}"><strong>No local rule is on file for this use: check before renting.</strong></p>`
    : `<p class="small card-unchecked" data-unchecked="${esc(o.id)}"><strong>Local rules were NOT applied to this figure.</strong></p>`;
  const range = e.available ? `<p class="range" data-range="${esc(o.id)}"${unchecked ? ' data-rules-applied="false"' : ''}>About <strong>${money(e.scenarios.conservative.noiCentsPerYear)} to ${money(e.scenarios.optimistic.noiCentsPerYear)}</strong> a year${suffix}</p>${cardNote}` : '';
  const row = e.available ? S.view?.ranking.find((r) => r.id === o.id) : null;
  const basisNote = row?.occupancy ? `<p class="small muted" data-basis="${esc(o.id)}">${esc(row.occupancy)} ${esc(row.expenses)}</p>` : '';
  const inner = `<div class="earn-details-body">
    <div class="chips"><span class="chip">${basis}</span> ${ruleHtml(o)}</div>
    ${limitsHtml(o, e)}
    ${e.available ? `${scenarioTable(o, e)}<p class="why small" data-confidence="${esc(e.confidenceLabel)}">${esc(whyConfidence(o, e))}</p>` : ''}
    ${notes}
    ${assumptionsHtml(o, e)}
  </div>`;
  return `<article class="opp earn-idea" id="idea-${safeId(o.id)}" data-opp-card="${esc(o.id)}" aria-labelledby="oh-${safeId(o.id)}">
    <div class="earn-idea-copy">
      <h3 id="oh-${safeId(o.id)}">${esc(o.label)}</h3>
      ${q > 1 ? `<p class="qty" data-qty="${esc(o.id)}">${esc(quantityWords(o))}</p>` : ''}
      ${range}${perUnit}${basisNote}${hoaCheck}
      ${suffix ? `<p class="small muted">${basis}</p>` : ''}
      ${e.prohibited ? `<p class="small reason not-permitted" data-not-permitted="${esc(o.id)}">${/^Not permitted/.test(e.prohibited.reason) ? `<strong>${esc(e.prohibited.reason.split(':')[0])}:</strong>${esc(e.prohibited.reason.slice(e.prohibited.reason.indexOf(':') + 1))}` : `<strong>Not permitted.</strong> ${esc(e.prohibited.reason)}`} ${sourceLink(e.prohibited)}</p>`
        : reason ? `<p class="small muted reason" data-rejected="${esc(o.id)}">${esc(reason)}</p>` : ''}
    </div>
    ${e.available ? '' : needHtml(o, e)}
    ${dKey(`det-${o.id}`, 'Details', inner, false, 'opp-details')}
  </article>`;
}


/** "(source)" with a link when the source has an official web address. */
function sourceLink(x) {
  if (!x) return '';
  const url = x.sourceUrl && /^https?:\/\//.test(x.sourceUrl) ? x.sourceUrl : null;
  const name = esc(x.source ?? 'source');
  // a rule with an official page: a short "source" link (the full citation is its title and is read out); otherwise the citation itself
  return `<span class="muted">(${url ? `<a href="${esc(url)}" rel="noopener noreferrer" title="${name}" aria-label="Source: ${name}">source</a>` : name})</span>`;
}
/** The verified local limits this estimate applied (night cap, occupancy tax, registration, per-night fee), each with its source. */
function limitsHtml(o, e) {
  const list = (e.appliedLimits ?? []).filter((l) => l.kind !== 'prohibition');
  if (!list.length) return '';
  const cap = list.find((l) => l.kind === 'annual_cap');
  const b = e.scenarios?.baseline;
  const capLine = cap && b && b.uncappedUnitsPerYear > b.unitsPerYear ? ` In the baseline that is ${nf.format(b.unitsPerYear)} of the ${nf.format(b.uncappedUnitsPerYear)} nights the planning default would sell.` : '';
  return `<div class="limits small" data-limits="${esc(o.id)}"><strong>Local limits applied (verified rules):</strong><ul class="plain">${list.map((l) => `<li data-limit="${esc(l.kind)}">${esc(l.label)}.${l.kind === 'annual_cap' ? esc(capLine) : ''} ${sourceLink(l)}${l.quote ? ` <span class="muted tiny">Rule text: “${esc(l.quote)}”</span>` : ''}</li>`).join('')}</ul></div>`;
}

// ---- "Do you live here?" and the ranking of every option by net income ---------------------------------------------
const RESIDENCE_CHOICES = [['yes', 'Yes, it is my primary residence'], ['no', 'No, it is an investment or a second home'], ['skip', 'Skip: show both']];
function residenceHtml(view) {
  const cur = S.residence ?? 'skip';
  const radios = RESIDENCE_CHOICES.map(([v, label]) => `<label class="check" for="residence-${v}"><input type="radio" name="residence" id="residence-${v}" value="${v}" data-change="residence"${cur === v ? ' checked' : ''}>${esc(label)}</label>`).join('');
  const place = view.placeKnown ? '' : `<label class="f" for="rules-place" style="margin-top:10px">Which local rules apply?
      <select id="rules-place" data-change="rulePlace" aria-describedby="rules-place-help">
        <option value=""${S.rulePlace === '' ? ' selected' : ''}>Not chosen (rules not checked)</option>
        ${RULE_PLACES.map((p) => `<option value="${esc(p.id)}"${S.rulePlace === p.id ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}
        <option value="other"${S.rulePlace === 'other' ? ' selected' : ''}>Somewhere else (rules not on file)</option>
      </select></label>
      <p class="tiny muted" id="rules-place-help">We did not look up an address, so we do not know the place. Only these places have verified rules on file.</p>`;
  return `<section class="card earn-residence" id="residence" aria-labelledby="h-residence">
    <fieldset><legend id="h-residence"><strong>Do you live here?</strong></legend>
      <p class="small muted" id="residence-help">This decides what is legal. Where the verified rules on file apply (City of Los Angeles: more than 6 months a year; unincorporated Los Angeles County: 275 days or more), stays of 30 days or less are allowed only in the host's own primary residence.${view.residenceMatters ? '' : ' No verified rule on file for this place depends on your answer.'}</p>
      <div class="stack" role="radiogroup" aria-describedby="residence-help">${radios}</div>
    </fieldset>${place}
  </section>`;
}
const RULE_CHIPS = { allowed_with_limits: ['ok', 'Allowed with limits'], allowed: ['ok', 'Allowed'], not_verified: ['warn', 'Rules not verified'], unknown: ['warn', 'Rules not on file'], not_permitted: ['bad', 'Not permitted'] };
function rankTable(rows, id, caption) {
  const body = rows.map((r, i) => {
    const chip = RULE_CHIPS[r.rules] ?? RULE_CHIPS.unknown;
    // a use the place's rules do not cover: one amber "No rule on file" chip in place of the rule chip (never two saying the same)
    const noRule = r.status === 'estimated' && !r.rulesApplied && r.uncheckedReason === 'no_rule_on_file';
    const rule = `${noRule ? '<span class="chip warn" data-no-rule-row>No rule on file</span>' : `<span class="chip ${chip[0]}">${esc(chip[1])}</span>`}${r.status === 'estimated' && !r.rulesApplied && !noRule ? (r.uncheckedReason === 'long_stay' ? ' <span class="chip bad" data-unchecked-row>Lease rules not on file</span>' : ' <span class="chip bad" data-unchecked-row>Local rules NOT applied</span>') : ''}${r.rules === 'unknown' || r.rules === 'not_verified' ? `<div class="tiny muted">${esc(r.rulesText)}</div>` : ''}`;
    let net, gross, off;
    if (r.status === 'estimated') {
      net = `<strong>${money(r.netCentsPerYear)}</strong><div class="tiny muted">range ${money(r.netLowCentsPerYear)} to ${money(r.netHighCentsPerYear)}</div>${r.netIfTaxOnTopCentsPerYear !== null ? `<div class="tiny" data-tax-on-top="${r.netIfTaxOnTopCentsPerYear}">or ${money(r.netIfTaxOnTopCentsPerYear)} if the occupancy tax is added on top of your price (to verify)</div>` : ''}`;
      gross = money(r.grossCentsPerYear);
      const items = r.deductions.map((d) => `<li data-deduction="${esc(d.kind)}">${d.subtracted ? `−${money(d.cents)}` : `<span class="muted">${money(d.cents)} paid by the guest</span>`} ${esc(d.label)}${d.planningDefault ? ' <span class="muted">(unverified planning default from the Everyspace fee table)</span>' : ` ${sourceLink(d)}`}</li>`);
      if (r.cap) items.unshift(`<li data-deduction="cap">${esc(r.cap.label)}: ${r.cap.quantity ? `${nf.format(r.cap.perUnitNights)} of ${nf.format(r.cap.perUnitUncapped)} nights for each unit, ${nf.format(r.cap.nights)} of ${nf.format(r.cap.uncapped)} in all` : `${nf.format(r.cap.nights)} of ${nf.format(r.cap.uncapped)} nights`} ${sourceLink(r.cap)}</li>`);
      // a cost the owner entered that could not be used is said here; costs never entered are covered by the note above the table
      for (const t of (r.notIncluded ?? []).filter((x) => !/\(not entered\)$/.test(x))) items.push(`<li class="muted" data-not-included>${esc(t)}</li>`);
      off = items.length ? `<ul class="plain">${items.join('')}</ul>` : '<span class="muted">Nothing counted</span>';
    } else if (r.status === 'needs_input' && r.notAvailable) {
      net = '<span class="muted">Not available</span>';
      gross = '<span class="muted">—</span>';
      off = `<span class="muted">${esc(r.notAvailable)}</span>`;
    } else if (r.status === 'needs_input') {
      net = '<span class="muted">No figure yet</span>';
      gross = '<span class="muted">—</span>';
      off = `<span class="muted">${r.needs.includes('priceCents') ? 'No sourced price is on file: enter what you would charge' : 'Needs your numbers'} (see What to do next)</span>`;
    } else {
      net = '<strong>Not permitted</strong>';
      gross = '<span class="muted">—</span>';
      off = `${esc(r.notPermitted?.reason ?? 'Not permitted by the local rules on file')} ${sourceLink(r.notPermitted)}`;
    }
    // inputs with a source of their own are named with it (a listed asking price is never earnings); only the built-in numbers are defaults (review #10)
    const srcd = r.status !== 'not_permitted' ? (r.sourced ?? []).map((x) => `<div class="tiny" data-sourced-input="${esc(x.what)}">${esc(x.what.charAt(0).toUpperCase() + x.what.slice(1))} from ${esc(x.source)}.${x.note ? ` ${esc(x.note)}` : ''}</div>`).join('') : '';
    const sure = `${esc(CONF_WORDS[r.confidenceLabel] ?? r.confidenceLabel)}${srcd}${r.defaults.length && r.status !== 'not_permitted' ? `<div class="tiny muted">Default assumptions (not from local data): ${esc(r.defaults.join(', '))}</div>` : ''}`;
    return `<tr data-rank-row="${esc(r.id)}" data-status="${esc(r.status)}"${r.netCentsPerYear !== null ? ` data-net-cents="${r.netCentsPerYear}"` : ''}>
      <th scope="row">${r.status === 'estimated' ? `${i + 1}. ` : ''}${esc(r.label)}<div>${rule}</div></th>
      <td data-label="Net a year">${net}</td><td data-label="Gross a year">${gross}</td><td data-label="Taken off, and why">${off}</td><td data-label="How sure">${sure}</td></tr>`;
  }).join('');
  return `<div class="tablewrap"><table class="rank stack-sm" id="${id}"><caption class="rank-caption">${esc(caption)}</caption>
    <colgroup><col style="width:22%"><col style="width:19%"><col style="width:10%"><col style="width:33%"><col style="width:16%"></colgroup>
    <thead><tr><th scope="col">Option</th><th scope="col">Net a year</th><th scope="col">Gross a year</th><th scope="col">Taken off, and why</th><th scope="col">How sure</th></tr></thead>
    <tbody>${body}</tbody></table></div>`;
}
function rankingHtml(view) {
  if (!view.ranking.length) return '';
  const main = S.residence === 'no' ? 'If you do not live here (an investment or second home)' : view.residenceMatters ? 'If you live here (your primary residence)' : 'All options';
  const tables = view.other
    ? rankTable(view.ranking, 'rank-main', main) + rankTable(view.other.ranking, 'rank-other', 'If you do not live here (an investment or second home)')
    : rankTable(view.ranking, 'rank-main', main);
  return `<section class="card earn-rank" id="ranking" aria-labelledby="h-rank">
    <h2 id="h-rank">Every option, ranked by net income</h2>
    ${rankUncheckedHtml(view)}
    <p class="small muted">Baseline scenario, a year, one option at a time (some cannot run together: the best combination is above). Each row lists what was taken off and where it comes from. Costs not listed (cleaning, utilities, insurance) are not included.</p>
    ${view.opps.some((o) => o.stay === 'mid' || o.stay === 'lease') ? `<p class="small muted" id="long-stay-note">30+ day stays and leases are outside the short-term rental rules, so no night cap, occupancy tax or registration is taken off them. Rules for them (rent control, eviction protection, the state rent cap) are not on file here: check them before renting. No sourced rent for this home is on file, so they show a figure only once you enter your rent.${view.feas?.assessments?.some((x) => x.benchmark) ? ' Beside each 12-month lease the feasibility list shows HUD\'s area Fair Market Rent as a benchmark only: a gross rent (utilities a tenant pays included) for ' + esc(view.feas.assessments.find((x) => x.benchmark).benchmark.place ?? 'the whole metro area') + ', not this home\'s rent and not your net income.' : ''}</p>` : ''}
    ${tables}
  </section>`;
}

/** All ten ways to earn, whether or not this property has a figure for them. */
function assetTypesHtml(view) {
  const words = { estimated: ['ok', 'Estimate'], needs_input: ['warn', 'Needs your price'], not_permitted: ['bad', 'Not permitted'], not_identified: ['warn', 'Not assessed here'] };
  const body = (t) => t.status === 'estimated'
    ? `<p class="small">${esc(t.optionLabel)}: gross ${money(t.grossCentsPerYear)}, net ${money(t.netCentsPerYear)} a year (range ${money(t.netLowCentsPerYear)} to ${money(t.netHighCentsPerYear)}). ${esc(CONF_WORDS[t.confidenceLabel])} confidence. Price source: ${esc(t.priceSource)}.</p>
      <p class="tiny muted">${esc(t.eligibility.replace(/\.$/, ''))}. ${esc(t.occupancy)} ${esc(t.expenses)}</p>`
    : `<p class="small">${NO_LOCAL_DATA}.</p><p class="tiny muted">${t.status === 'not_identified' ? '' : `${esc(t.eligibility.replace(/\.$/, ''))}. `}Depends on ${esc(t.dependsOn)}.</p>`;
  return `<section class="card earn-group" id="asset-types" aria-labelledby="h-types">
    <h2 id="h-types">Ten ways a property can earn</h2>
    <p class="small muted">Each is shown on its own. Do not add them up: many use the same space. Figures are the baseline for one year.${view.residenceMatters && S.residence !== 'no' ? ' They assume you live here.' : ''}</p>
    <ul class="plain">${view.assetTypes.map((t) => `<li data-asset-type="${t.id}" data-status="${t.status}"><h3 class="small">${esc(t.label)} ${chipOf(words[t.status])}</h3>${body(t)}</li>`).join('')}</ul>
  </section>`;
}

// ---- page 2: what it could earn -------------------------------------------------------------------------------------

function nameize(text, byId) {
  if (text === 'Conflicts with backyard, which scores better for this goal') return 'Uses the same space as the backyard.';
  let t = text.replace(/(\d+) cents/g, (_, n) => money(Number(n)));
  for (const id of Object.keys(byId).sort((a, b) => b.length - a.length)) t = t.replace(new RegExp(`\\b${id}\\b`, 'g'), byId[id].label.toLowerCase());
  return t;
}

const BACK_LINK = '<a href="./" class="back" id="back-property" data-act="back-property">&larr; Back to my property</a>';

function combinationDetails(opt, estimates) {
  if (!opt.selected.length) return '';
  const sameSet = opt.eligibleIds.length === opt.selected.length && opt.eligibleIds.every((id) => opt.selected.includes(id));
  const totals = SCENARIO_NAMES.map((s) => ({ s, t: summarize(estimates, opt.selected, s) }));
  const th = SCENARIO_NAMES.map((s) => `<th scope="col">${cap(s)}</th>`).join('');
  const shown = (f, t) => (f === 'upfrontCents' && t.upfrontUnknownIds.length ? (t[f] === 0 ? 'Unknown' : `${money(t[f])} + unknown`) : money(t[f]));
  const row = (title, f, cls = '', attr = '') => `<tr><th scope="row">${title}</th>${totals.map(({ s, t }) => `<td class="${cls}" ${attr ? `data-scenario="${s}" data-period="${attr}" data-cents="${t[f]}"` : ''}>${shown(f, t)}</td>`).join('')}</tr>`;
  return dKey('combo-details', 'How the total adds up', `<div class="tablewrap"><table class="scen" id="combo-totals"><caption class="sr-only">Combined net income of the best combination</caption>
      <thead><tr><th scope="col">Combined</th>${th}</tr></thead><tbody>
      ${row('Net income per month', 'noiCentsPerMonth', '', 'month')}${row('Net income per year', 'noiCentsPerYear', 'big', 'year')}
      ${row('Gross income per year', 'grossCentsPerYear')}${row('Start-up cost', 'upfrontCents')}</tbody></table></div>
    ${sameSet ? '' : `<p class="why" id="combo-naive" style="margin-top:10px">Not every option is added: some cannot run together (they share the same space or resources, or would go over your start-up budget), so the realistic total is <strong data-real-cents="${opt.totals.noiCentsPerYear}">${money(opt.totals.noiCentsPerYear)}</strong>.
      <span class="muted small">Baseline net income per year.</span></p>`}
    <p class="small muted">Confidence: ${esc(CONF_WORDS[totals[1].t.confidenceLabel])}. ${totals[1].t.upfrontUnknownIds.length ? 'Start-up cost is unknown for some of these.' : ''}</p>`, false, 'panel');
}

function controlsHtml() {
  const goalOpts = GOALS.map((g) => `<option value="${g}"${S.goal === g ? ' selected' : ''}>${GOAL_LABELS[g] ?? g}</option>`).join('');
  return `<details class="card earn-settings" data-dk="earn-settings"${S.open.has('earn-settings') ? ' open' : ''}>
    <summary><h2 id="h-goal">What matters to you <span>${esc(GOAL_LABELS[S.goal] ?? S.goal)}</span></h2></summary>
    <div class="earn-settings-body stack">
      <label class="f" for="goal">What matters most to you?<select id="goal" data-change="goal" aria-describedby="goal-help">${goalOpts}</select></label>
      <p class="small muted" id="goal-help">${esc(GOAL_HELP[S.goal] ?? '')}</p>
      <label class="f" for="max-upfront">Most you would spend up front (optional)<input id="max-upfront" type="number" min="0" step="any" inputmode="decimal" data-change="maxUpfront" value="${esc(S.maxUpfront)}" placeholder="No limit"></label>
      <div class="stack">
        <label class="check" for="no-strangers"><input type="checkbox" id="no-strangers" data-change="noStrangers"${S.noStrangers ? ' checked' : ''}>No strangers inside my home</label>
        <label class="check" for="only-known"><input type="checkbox" id="only-known" data-change="onlyKnown"${S.onlyKnownRules ? ' checked' : ''}>Only include uses whose local rules are on file</label>
        <label class="check" for="include-investments"><input type="checkbox" id="include-investments" data-change="investments"${S.includeInvestments ? ' checked' : ''}>Also show ideas that need building work or permits</label>
      </div>
    </div>
  </details>`;
}

const CASE_WORDS = { yes: 'You live here (your primary residence)', no: 'You do not live here (an investment or second home)', both: 'If you live here (your primary residence)' };
function rangeOf(c) {
  if (!c.opt.selected.length) return null;
  const lo = summarize(c.estimates, c.opt.selected, 'conservative').noiCentsPerYear;
  const hi = summarize(c.estimates, c.opt.selected, 'optimistic').noiCentsPerYear;
  return hi > 0 ? { lo, hi } : null;
}
/** True while no place of rules is known (nothing looked up, none chosen): the figures carry NO local rules. */
const placeUnchosen = (view) => !view.placeKnown && S.rulePlace === '';
/**
 * Three states for a figure made of several options (core: coverageOf). 'none' (NOT CHECKED): no place known, no verified rules for the
 * place, or no option in it had a local rule applied: the red callout and the struck-through figure. 'partial' (PARTLY CHECKED): the
 * place's verified rules were applied to the parts they cover; the parts with no rule on file are named in an amber note, not struck.
 * 'full': no warning.
 */
const coverageState = (view, c = view.coverage) => (placeUnchosen(view) ? 'none' : c?.rulesCoverage ?? 'none');
const listWords = (xs) => xs.map((u) => u.label).join(', ');
const LEASE_WORDS = 'Rules for 30+ day stays and leases (rent control, eviction protection, the state rent cap) are not on file.';
/** The place whose rules apply, by name, from the looked-up jurisdiction ("the City of Pasadena", "unincorporated Los Angeles County"); null when not known. */
function rulesPlaceName() {
  const j = S.profile?.attributes?.jurisdiction;
  if (!hasValue(j)) return null;
  if (j.value.unincorporated) return 'unincorporated Los Angeles County';
  return j.value.city ? `the City of ${j.value.city}` : null;
}
function notAppliedWarning(view) {
  const unc = view.coverage?.uncovered ?? [];
  const why = placeUnchosen(view)
    ? 'In a place with short-term rental rules (the City of Los Angeles, for example) the real figure may be much lower, or not permitted at all. Choose the place under “Which local rules apply?” to check it; until then treat this number as an upper bound that may not be legal.'
    : !view.places.length
      ? `${esc(rulesPlaceName() ? `Rules for ${rulesPlaceName()} are not on file here.` : 'No verified rules for this place are on file here.')} In a place with short-term rental rules the real figure may be much lower, or not permitted at all. Check your local rules before you rely on it; until then treat this number as an upper bound that may not be legal.`
      : `No local rule is on file for any part of it: ${esc(listWords(unc))}.${unc.some((u) => u.reason === 'long_stay') ? ` ${LEASE_WORDS}` : ''} Check those rules before you rely on this figure.`;
  return `<div class="callout bad" role="alert" id="rules-not-applied"><p><strong>Local rules were NOT applied to this figure.</strong> ${why}</p>${placeUnchosen(view) ? '<p><a href="#rules-place" data-act="focus-rules-place">Choose a place</a></p>' : ''}</div>`;
}
/** The amber note directly under a partly checked figure. */
function partlyCheckedNote(view, c, id) {
  const unc = c?.uncovered ?? [];
  const place = (c?.places?.length ? c.places : view.places).join(' and ');
  return `<p class="small rules-partial" id="${id}" data-coverage="partial">Short-term rental rules for ${esc(place)} are applied. No local rule is on file for: ${esc(listWords(unc))} — check before renting.${unc.some((u) => u.reason === 'long_stay') ? ` ${LEASE_WORDS}` : ''}</p>`;
}
function rankUncheckedHtml(view) {
  const rows = view.ranking.filter((r) => r.status === 'estimated' && !r.rulesApplied);
  if (!rows.length) return '';
  const all = rows.length === view.ranking.filter((r) => r.status === 'estimated').length;
  if (!placeUnchosen(view) && view.places.length && !all) {
    return `<p class="small rules-partial" id="rank-rules-not-applied" data-coverage="partial">Short-term rental rules for ${esc(view.places.join(' and '))} are applied to the other rows. Rows marked ${[rows.some((r) => r.uncheckedReason === 'no_rule_on_file') ? '“No rule on file”' : '', rows.some((r) => r.uncheckedReason === 'long_stay') ? '“Lease rules not on file”' : '', rows.some((r) => !['no_rule_on_file', 'long_stay'].includes(r.uncheckedReason)) ? '“Local rules NOT applied”' : ''].filter(Boolean).join(' or ')} have no local rule on file here: check before renting.</p>`;
  }
  return `<p class="small" id="rank-rules-not-applied"><strong>${all ? 'Local rules were NOT applied to any figure in this list.' : 'Local rules were NOT applied to the figures marked “Local rules NOT applied”.'}</strong> ${placeUnchosen(view) ? 'Choose the place under “Which local rules apply?” first: the order and the figures can change a lot, and some options may not be permitted.' : 'Check the rules for those before you rely on them.'}</p>`;
}
function groupsHtml(groups, byId, id) {
  if (!groups?.length) return '';
  return `<div class="small muted" id="${id}">Only one of each of these can run at a time, so at most one is counted:<ul class="plain">${groups.map((g) => `<li data-group="${esc(g.id)}" data-used="${esc(g.used ?? '')}">${esc(g.label)}. Counted: <strong>${esc(g.used ? byId[g.used].label : 'none of them')}</strong></li>`).join('')}</ul></div>`;
}
function earnHeadline(view, hasNextSteps) {
  const { opps, hoaBlocked } = view;
  const caseLine = view.residenceMatters ? `<p class="small headline-case" id="earn-case">${esc(CASE_WORDS[S.residence ?? 'both'])}</p>` : '';
  const other = view.other ? (() => {
    const r = rangeOf(view.other);
    // the "do not live here" total carries its own NOT-applied line when any option in it has no local rule applied
    const oc = view.other.coverage, st = coverageState(view, oc);
    const off = oc?.uncovered ?? [];
    const offLine = !r || st === 'full' ? '' : st === 'partial' ? partlyCheckedNote(view, oc, 'earn-other-partial')
      : `<p class="small card-unchecked" id="earn-other-unchecked"><strong>Local rules were NOT applied to this figure${!placeUnchosen(view) && off.length ? ` (no local rules on file here for ${esc(listWords(off))})` : ''}.</strong></p>`;
    return `<p class="small headline-case" id="earn-case-other">If you do not live here (an investment or second home)</p>
      ${r ? `<p class="headline sub${st === 'none' ? ' unchecked' : ''}" id="earn-headline-other" data-low-cents="${r.lo}" data-high-cents="${r.hi}"${offLine ? ` data-rules-applied="false" data-coverage="${st}"` : ''}><strong>${money(r.lo)} to ${money(r.hi)}</strong> a year</p>${offLine}`
        : '<p class="headline sub none" id="earn-headline-other" data-empty="true">No legal estimate yet</p>'}`;
  })() : '';
  const r = rangeOf(view);
  if (r) {
    const st = coverageState(view), unchecked = st === 'none';
    return `<p class="earn-goal">Best combination · ${esc(GOAL_LABELS[S.goal] ?? S.goal)}</p>${caseLine}${unchecked ? notAppliedWarning(view) : ''}
        <p class="headline${unchecked ? ' unchecked' : ''}" id="earn-headline" data-low-cents="${r.lo}" data-high-cents="${r.hi}" data-coverage="${st}"${st !== 'full' ? ' data-rules-applied="false"' : ''}><strong>${money(r.lo)} to ${money(r.hi)}</strong> a year</p>
        ${st === 'partial' ? partlyCheckedNote(view, view.coverage, 'earn-rules-partial') : ''}
        ${groupsHtml(view.groups, view.byId, 'earn-groups')}
        ${other}
        <p class="small muted">${unchecked && placeUnchosen(view) ? 'After listing-site fees only. No local night cap, tax, fee or residence rule is included.' : 'After the costs and local rules we could count.'}</p>`;
  }
  if (hoaBlocked) {
    return `<p class="headline none" id="earn-headline" data-empty="true">No options fit your HOA's rules yet.</p>
      <p id="hoa-rule" class="small muted">The HOA rule you reported rules these options out; if the rule changes, or you learn it allows rentals, change your answer on your property page.</p>`;
  }
  const message = hasNextSteps ? 'Answer a question below or add more property details.'
    : opps.length ? 'Review what matters to you below or add more property details.'
      : 'Add a few details on your property page to check for ideas.';
  return `${caseLine}<p class="headline none" id="earn-headline" data-empty="true">No estimate yet</p><p class="small muted">${message}</p>${other}`;
}

// ---- feasibility before price (the default; ?feasible=0 shows the older page: core/feasibility.js) ----------------------------
const feasibleOn = () => switchOn(location.search, 'feasible');
const LEGAL_CHIPS = { allowed: ['ok', 'Allowed'], not_allowed: ['bad', 'Not allowed'], not_on_file: ['warn', 'Rules not on file'] };
const FIT_CHIPS = { fits: ['ok', 'Fits'], does_not_fit: ['bad', 'Does not fit'], not_known: ['warn', 'Not known'] };
const IN_WORDS = { yes: ['ok', 'In the net'], yesOut: ['warn', 'Feasible, not in this total'], no: ['bad', 'Left out: not feasible'], unknown: ['warn', 'Left out: not known'] };
const chipOf = (pair, attr = '') => `<span class="chip ${pair[0]}"${attr}>${esc(pair[1])}</span>`;
/** Net and gross ranges (conservative to optimistic) of a set of options, or null. */
function rangesOf(estimates, ids) {
  if (!ids.length) return null;
  const lo = summarize(estimates, ids, 'conservative'), hi = summarize(estimates, ids, 'optimistic');
  return { netLo: lo.noiCentsPerYear, netHi: hi.noiCentsPerYear, grossLo: lo.grossCentsPerYear, grossHi: hi.grossCentsPerYear };
}
function feasNetBlock(f, id, title) {
  const r = f ? rangesOf(f.estimates, f.selected) : null;
  const labels = f ? f.selected.map((x) => f.assessments.find((a) => a.id === x)?.label ?? x) : [];
  const head = title ? `<p class="small headline-case" id="${id}-case">${esc(title)}</p>` : '';
  if (!r) {
    return `${head}<p class="headline none" id="${id}" data-empty="true">No option is confirmed feasible yet</p>
      <p class="small muted">Every option is left out of this figure until its local rules are on file, the property is known to fit it, and it has a figure. Each one is listed under “Can each option run here?” with the reason.</p>`;
  }
  return `${head}<p class="headline" id="${id}" data-low-cents="${r.netLo}" data-high-cents="${r.netHi}"><strong>${money(r.netLo)} to ${money(r.netHi)}</strong> a year, net</p>
    <p class="small" id="${id}-from">From: ${esc(labels.join(', '))}. Before any cost not on file: cleaning, utilities and insurance are not taken off until you enter them.</p>
    <p class="small muted" id="${id}-gross" data-low-cents="${r.grossLo}" data-high-cents="${r.grossHi}">Gross of these options (before any cost): ${money(r.grossLo)} to ${money(r.grossHi)} a year.</p>`;
}
/**
 * When most of a figure (baseline gross) comes from options priced from an AREA-WIDE listing cell (no nearby neighbourhood has enough
 * listings like this home), one sentence says so, with those options named (baseline rerun item 4). '' otherwise.
 * @param {any} estimates @param {string[]} ids @param {any[]} rows assessments
 */
function areaWideNote(estimates, ids, rows, id) {
  let all = 0, area = 0; const names = [];
  for (const x of ids) {
    const g = estimates?.[x]?.scenarios?.baseline?.grossCentsPerYear;
    if (!Number.isFinite(g) || g <= 0) continue;
    all += g;
    const r = rows.find((a) => a.id === x);
    if (r?.figure?.priceRange?.level === 'area') { area += g; names.push(r.label); }
  }
  if (!all || area / all < 0.5) return '';
  return `<p class="small warn-line" id="${id}" data-area-share="${Math.round((100 * area) / all)}">Most of this figure (about ${Math.round((100 * area) / all)}%) comes from ${esc(names.join(', '))}, priced from listings across all of Los Angeles, not this neighbourhood: no nearby neighbourhood has 10 or more listings like this home. Its range is wider and its confidence lower.</p>`;
}
function feasHeadlineHtml(view) {
  const f = view.feas;
  const caseTitle = view.residenceMatters ? CASE_WORDS[S.residence ?? 'both'] : '';
  const other = view.other?.feasibility ? feasNetBlock(view.other.feasibility, 'earn-feasible-net-other', CASE_WORDS.no) : '';
  const g = rangesOf(view.estimates, view.opt.selected);
  const gross = g ? `<p class="small" id="earn-gross-potential" data-low-cents="${g.grossLo}" data-high-cents="${g.grossHi}"><strong>Gross potential:</strong> ${money(g.grossLo)} to ${money(g.grossHi)} a year before any cost, from every option with a figure whether or not it is confirmed feasible (the upper estimate below). Not income to count on.</p>` : '';
  return `<div class="feas-head" id="feas-headline-block">
    <p class="earn-goal">Realistic net · feasible options only</p>
    ${feasNetBlock(f, 'earn-feasible-net', caseTitle)}
    ${f ? groupsHtml(f.groups, view.byId, 'earn-feasible-groups') : ''}
    ${other}
    ${f ? areaWideNote(f.estimates, f.selected, f.assessments, 'earn-area-wide-net') : ''}
    ${gross}
    ${g ? areaWideNote(view.estimates, view.opt.selected, f?.assessments ?? [], 'earn-area-wide-gross') : ''}
    <p class="small"><a href="#feasibility">Why each option is in or out</a></p>
  </div>
  <h3 class="small muted" id="h-upper" data-upper-options="${esc(view.opt.selected.join(' '))}" style="margin-top:14px">Upper estimate before the feasibility checks (net after the listing-site fee and verified local taxes)</h3>`;
}
function feasAssumptionsHtml() {
  const A = assumptionsWith(S.feasAssume);
  return `<div class="stack" id="feas-assumptions"><h3 class="small">Assumptions used to check the fit (change them if they do not suit you)</h3>
    ${Object.entries(A).map(([k, a]) => `<label class="f" for="feas-${k}">${esc(a.label)} (${esc(a.unit)})<input id="feas-${k}" type="number" min="0" step="1" inputmode="numeric" data-change="feasAssume" data-key="${k}" value="${esc(String(a.value))}" aria-describedby="feas-${k}-src"></label>
      <p class="tiny muted" id="feas-${k}-src" data-assumption="${k}">${a.owner ? 'Your number.' : `Assumption: ${esc(FEASIBILITY_ASSUMPTIONS[k].source)}.`}</p>`).join('')}
  </div>`;
}
const PRICE_KIND = { listed: 'median listed asking price, Inside Airbnb; not earnings', 'area-rent': 'HUD Fair Market Rent for the area; not a prediction for this home', commercial: 'commercial comparison; not residential earnings' };
function feasRowHtml(a, cards, view) {
  const conflicts = a.conflicts.length ? `Cannot run with: ${esc(a.conflicts.map((c) => c.label).join(', '))}` : '<span class="muted">No conflict on file</span>';
  const pr = a.figure?.priceRange ?? null;
  const ceiling = pr && typeof pr.benchmarkGrossCentsPerYear === 'number' ? ` Ceiling: no figure here is above ${money(pr.benchmarkGrossCentsPerYear)} a year, the ${esc(pr.benchmarkLabel ?? 'source benchmark')}.` : '';
  const rangeWords = !pr ? '' : pr.loCents === null ? `Price uncertainty: the source publishes one figure, not a spread (${esc(PRICE_KIND[pr.kind] ?? pr.kind)}).${pr.grossAtPrice ? ` At exactly that figure the gross is ${money(pr.grossAtPrice)} a year; the wider range above is the estimator's own planning spread, not the source's.` : ''}${ceiling}`
    : `Price uncertainty: ${esc(pr.rangeLabel ?? 'middle half of listed asking prices')} ${money(pr.loCents)} to ${money(pr.hiCents)} a ${esc(pr.unit)}, so gross about ${money(pr.grossAtLowPrice)} to ${money(pr.grossAtHighPrice)} a year at the baseline number of bookings.`;
  // a benchmark the option is NOT priced from (HUD's area gross rent beside a lease): labelled, never a figure (review #15)
  const bm = a.benchmark ?? null;
  const bmHtml = bm ? `<div class="sourced-price" data-benchmark="${esc(a.id)}" data-price-kind="${esc(bm.kind)}"><div>Benchmark: ${money(bm.monthlyCents)} a ${esc(bm.per)} (${esc(PRICE_KIND[bm.kind] ?? bm.kind)}). ${esc(bm.label)}</div>
    <details><summary>Where the benchmark comes from</summary><ul class="plain">${bm.adjustments.map((t) => `<li>${esc(t)}</li>`).join('')}${bm.caveats.map((t) => `<li class="muted">${esc(t)}</li>`).join('')}</ul></details></div>` : '';
  const prHtml = pr ? `<div class="sourced-price" data-sourced-price="${esc(a.id)}" data-price-kind="${esc(pr.kind ?? 'listed')}"><div>${rangeWords}</div>
    <details><summary>How the price was made</summary><ul class="plain">${pr.adjustments.map((t) => `<li>${esc(t)}</li>`).join('')}${pr.caveats.map((t) => `<li class="muted">${esc(t)}</li>`).join('')}</ul></details></div>` : '';
  const fig = a.figure ? `<div>Gross ${money(a.figure.grossLo)} to ${money(a.figure.grossHi)}</div><div>Net ${money(a.figure.netLo)} to ${money(a.figure.netHi)}</div>${prHtml}${bmHtml}` : `<span class="muted">No figure</span>${bmHtml}`;
  const ass = a.assumptions.map((x) => {
    const shown = x.key === 'priceCents' ? money(x.value) : x.key === 'platformFeeRate' ? `${Number((x.value * 100).toFixed(2))}%` : `${nf.format(x.value)} ${esc(x.unit)}${x.value === 1 ? '' : 's'}`;
    const btn = cards.has(a.id) && x.key !== 'platformFeeRate' ? ` <button class="btn sm" type="button" data-act="edit-input" data-oid="${esc(a.id)}" data-key="${esc(x.key)}">Change it</button>` : '';
    const kind = x.key === 'priceCents' && pr ? PRICE_KIND[pr.kind ?? 'listed'] : x.assumed ? (x.key === 'priceCents' ? 'default assumption: no reusable local price source found' : 'assumption') : 'your number';
    return `<li data-assume="${esc(x.key)}">${esc(x.label)}: ${shown} <span class="muted">(${kind})</span>${btn}</li>`;
  }).join('');
  const costs = [...a.costs.onFile.map((t) => `<li>On file: ${esc(t)}</li>`), ...a.costs.assumed.map((t) => `<li>Assumed: ${esc(t)}</li>`), ...a.costs.notIncluded.map((t) => `<li class="muted">${esc(t)}</li>`)].join('');
  const why = a.excludedBecause.length ? `<ul class="plain tiny">${a.excludedBecause.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '';
  return `<li class="feas-item" data-feas-row="${esc(a.id)}" data-in-net="${view.feas?.selected?.includes(a.id) ? 'true' : 'false'}" data-feasible="${esc(a.feasible)}" data-legal="${esc(a.legal.status)}" data-physical="${esc(a.physical.status)}">
    <h3>${esc(a.label)} ${chipOf(IN_WORDS[a.feasible === 'yes' && !a.inNet ? 'yesOut' : a.feasible])}</h3>${why}${a.notInNet ? `<div class="tiny muted" data-not-in-net>${esc(nameize(a.notInNet, view.byId))}</div>` : ''}
    <div class="feas-grid">
      <div><h4>Rules</h4>${chipOf(LEGAL_CHIPS[a.legal.status])}<div class="tiny muted">${esc(a.legal.text)}</div></div>
      <div><h4>Fits the property</h4>${chipOf(FIT_CHIPS[a.physical.status])}<div class="tiny">${esc(a.physical.text)}</div>${a.physical.facts.length ? `<div class="tiny muted">${esc(a.physical.facts.join('; '))}</div>` : ''}</div>
      <div class="tiny"><h4>Figure and assumptions</h4>${fig}${ass ? `<ul class="plain">${ass}</ul>` : ''}<div class="muted">${esc(CONF_WORDS[a.confidence] ?? a.confidence)} confidence</div></div>
      <div class="tiny"><h4>Costs</h4><ul class="plain">${costs}</ul></div>
      <div class="tiny"><h4>Runs with others</h4>${conflicts}</div>
      <div class="tiny" data-demand="${esc(a.demand.status)}"><h4>Demand</h4>${esc(a.demand.text)}</div>
    </div></li>`;
}
function feasibilityHtml(view) {
  const f = view.feas;
  if (!f) return '';
  const cards = new Set(view.opps.map((o) => o.id));
  const rank = (a) => (a.inNet ? 0 : a.feasible === 'yes' ? 1 : a.feasible === 'unknown' ? 2 : 3);
  const rows = [...f.assessments].sort((x, y) => rank(x) - rank(y) || (x.label < y.label ? -1 : 1));
  const removed = view.removed.length ? `<ul class="plain small" id="feas-removed">${view.removed.map((r) => `<li data-removed="${esc(r.id)}"><strong>${esc(r.label)}: not offered.</strong> ${esc(r.reason)}</li>`).join('')}</ul>` : '';
  return `<section class="card earn-feasibility" id="feasibility" aria-labelledby="h-feas">
    <h2 id="h-feas">Can each option run here?</h2>
    <p class="small muted">Feasibility first, price second. An option counts in the realistic net only when a verified local rule allows it, the property is known to have what it needs, and it has a figure. Options that cannot run together are never added up. ${view.residenceMatters ? `This table is for the case: ${esc(CASE_WORDS[S.residence ?? 'both'])}.` : ''}</p>
    ${removed}
    <ul class="feas-list" id="feas-table" aria-label="Feasibility of every option">${rows.map((a) => feasRowHtml(a, cards, view)).join('')}</ul>
    ${feasAssumptionsHtml()}
    ${summaryHtml(view)}
  </section>`;
}
/** The copyable hand-off summary for City Pretty and other apps (docs/HANDOFF.md). No personal data. */
function summaryHtml(view) {
  const part = partNow();
  if (part.scope === 'whole_unsaid' || part.scope === 'unit_not_found') { S.summaryText = ''; return ''; } // whole-lot figures are never handed over as the owner's
  const a = S.profile.attributes.address;
  const address = String(hasValue(a) ? a.value : S.address ?? '').trim();
  const r = rangesOf(view.feas.estimates, view.feas.selected), g = rangesOf(view.estimates, view.opt.selected);
  const summary = buildSummary({ profile: S.profile, address, residence: S.residence === 'no' ? 'no' : 'yes', feasibility: view.feas, ranking: view.ranking, opps: view.opps, now: view.now, ownership: view.view ?? null, part, linkScope: S.linkScope ?? null,
    netLo: r?.netLo ?? null, netHi: r?.netHi ?? null, grossLo: g?.grossLo ?? null, grossHi: g?.grossHi ?? null });
  if (!summary) { S.summaryText = ''; return ''; }
  const text = JSON.stringify(summary, null, 1);
  S.summaryText = text;
  const cpLink = cityPrettyLink(summary);
  return dKey('feas-summary', 'Summary for other apps (JSON, no personal data)', `<p class="small muted">The same figures as above, in the shape documented in docs/HANDOFF.md, for City Pretty or any other app. It holds the address, the parcel number and the options; nothing about you.</p>
    <p><button class="btn sm" type="button" data-act="copy-summary" id="copy-summary">Copy the summary</button>
      <button class="btn sm" type="button" data-act="download-summary" id="download-summary">Download summary (.json)</button>
      ${cpLink ? `<a class="btn sm" id="open-city-pretty" href="${esc(cpLink)}" target="_blank" rel="noopener">Open in City Pretty</a>` : ''}
      <span class="small muted" id="copy-summary-status" role="status"></span></p>
    <p class="small muted">"Open in City Pretty" carries the compact form of this summary in the link's # part (not sent to any server): feasible options, figures, legal status and sources; the full summary is the copied or downloaded one.</p>
    ${summary.reopenLink ? `<p class="small">Link that reopens exactly this parcel${summary.ownershipScope ? ` (${summary.ownershipScope === 'unit' ? 'one unit' : 'the whole property'})` : ''}: <a id="reopen-link" href="${esc(summary.reopenLink)}">${esc(summary.reopenLink)}</a></p>` : ''}
    <pre class="tiny" id="feas-summary-json" data-encoded-length="${encodeSummary(summary).length}" style="max-height:320px;overflow:auto;white-space:pre-wrap">${esc(text)}</pre>`, false, 'panel');
}
/** Demand evidence from the listed-prices table (only when that switch is on too): a count of similar listings and their review activity, never occupancy. */
async function loadDemand() {
  // listed asking prices feed the feasibility estimates only on explicit opt-in (?listed=insideairbnb with feasibility on; OFF by default)
  if (!(listedPricesOn() && feasibleOn()) || S.path !== 'county' || !S.profile) return;
  const view = viewNow().view, run = S.run;
  // everything the asking inputs read, the ADU on file included (review #11): core/asking-inputs.js askingKey
  let ai;
  try { ai = await import('../core/asking-inputs.js'); } catch { return; }
  if (run !== S.run || !S.profile) return; // another address since
  const key = ai.askingKey(S.profile, view);
  if (S.demandFor === key) return;
  S.demandFor = key;
  try {
    // the same rule as the Host Console quick scan (core/asking-inputs.js)
    const lib = await ai.loadAskingLib();
    if (run !== S.run || !S.profile) return;
    if (!lib) return; // the aggregate file is not in this build: no listed prices, the page keeps its own labelled planning defaults
    const { asking, demand } = ai.askingInputs(S.profile, { view }, lib);
    if (S.demandFor !== key) return;
    // listed prices change the totals by themselves: on their first arrival, and when a later automatic result changes what is asked for.
    // Asked again because of the host's own change, they are part of that change
    const own = S.askedRun !== -1 && (S.hostEdit || S.hostRun === run);
    const before = own ? null : earnShown();
    S.askedRun = run;
    S.demand = demand;
    S.asking = asking;
    S.keepStatus = true;
    if (own) renderAll(); else renderAuto();
    const cause = 'Listed asking prices loaded (Inside Airbnb)';
    if (before) noteAuto(cause, before);
    else if (!own && S.page !== 'earn' && S.seen) S.away.push(cause);
  } catch { /* no demand evidence: the table says so */ }
}
const viewIsMulti = () => { const u = S.profile?.attributes?.units; return hasValue(u) && Number(u.value) >= 2; };

/** What the prices on the page come from, said from the price sources actually in use (review #15). */
function planNote(view) {
  const rows = view.feas?.assessments ?? [];
  const kinds = new Set(rows.filter((a) => a.figure?.priceRange).map((a) => a.figure.priceRange.kind ?? 'listed'));
  const parts = [];
  if (kinds.has('listed')) parts.push('Prices of the stay options marked "listed asking price" are what similar Inside Airbnb listings nearby ask (not earnings).');
  if (kinds.has('commercial')) parts.push(storageSummary(S.profile));
  if (rows.some((a) => a.benchmark)) parts.push("HUD's area rent shown beside a 12-month lease is a benchmark only, not used in any figure.");
  return parts.length ? `${parts.join(' ')} How often anything is booked, and every other price, are default assumptions unless you enter your own.`
    : 'Prices and bookings are default assumptions, not from local data, unless you enter your own.';
}

function earnHtml(view) {
  const { opt, estimates, byId, opps, hold } = view;
  const unsaid = partNow().scope === 'whole_unsaid';
  const err = S.error ? `<div class="callout bad" role="alert" id="input-error">${esc(S.error)}</div>` : '';
  S.error = '';
  const verifiedLine = view.places.length ? `Verified ${view.places.join(' and ')} rules (checked Nov 29, 2026) are applied where an option shows them: night caps, occupancy tax and fees, and who may rent short stays. ` : '';
  const caution = verifiedLine + (S.onlyKnownRules ? 'Confirm the rules for any use with your city before you start.'
    : `${!view.places.length && rulesPlaceName() ? `Rules for ${esc(rulesPlaceName())} are not on file here, so no local rule was applied. ` : ''}${view.places.length ? 'Other local rules (and rules for stays over 30 days and leases)' : 'Local rules'} were not checked for the uses listed here. Confirm each one with your city before you start.`);
  const notice = `<div class="callout warn notice" id="notice"><p id="plan-note"><strong>These are planning estimates, not promises.</strong> ${planNote(view)}</p><p id="rules-caution"><strong>Caution:</strong> ${caution}</p></div>`;
  // behind the feasibility switch the cards follow the realistic net (feasible options only); otherwise the best combination of every option
  const sel = view.feas ? view.feas.selected : opt.selected;
  const includedIds = new Set(sel), investmentIds = new Set(opt.investments);
  const otherIdeas = opps.filter((o) => !includedIds.has(o.id) && !investmentIds.has(o.id));
  const notPermitted = otherIdeas.filter((o) => estimates[o.id].prohibited);
  const waiting = otherIdeas.filter((o) => !estimates[o.id].available && !estimates[o.id].prohibited);
  const ready = otherIdeas.filter((o) => estimates[o.id].available);
  const rejected = new Map(opt.rejected.map(({ id, reason }) => [id, reason]));
  if (view.feas) for (const a of view.feas.assessments) if (!includedIds.has(a.id)) rejected.set(a.id, a.excludedBecause.length ? `Not in the realistic net. ${a.excludedBecause.join(' ')}` : a.notInNet ?? '');
  const heldQuestions = Q.heldHtml();
  const waitingForUnits = holdHtml(hold);
  const nextSteps = waitingForUnits + heldQuestions + waiting.map((o) => earnCard(o, estimates[o.id])).join('');
  const justParking = waiting.length === 1 && waiting[0].id === 'parking_spot' && !waitingForUnits && !heldQuestions;
  const nextLink = nextSteps ? `<a class="earn-next-link" href="#earn-next">${justParking ? 'Add parking hours' : 'See what’s needed'}</a>` : '';
  const totalsBlock = view.feas ? combinationDetails(view.feas.opt, view.feas.estimates) : combinationDetails(opt, estimates);
  const included = sel.length ? `<section class="earn-included" aria-labelledby="h-incl">
    <h2 id="h-incl">${view.feas ? 'Included in the realistic net' : 'Included in this total'}</h2>
    <div id="combo-selected">${sel.map((id) => earnCard(byId[id], estimates[id])).join('')}</div>
    <div class="earn-summary-links">${totalsBlock}${nextLink}</div>
  </section>` : '';
  const other = ready.length ? `<section class="card earn-group" aria-labelledby="h-left" id="combo-rejected">
    <h2 id="h-left">Other ideas</h2>
    ${ready.map((o) => earnCard(o, estimates[o.id], { reason: nameize(rejected.get(o.id) ?? '', byId) })).join('')}
  </section>` : '';
  const permits = opt.investments.length ? `<section class="card earn-group earn-permits" aria-labelledby="h-inv" id="combo-investments">
    <h2 id="h-inv">Needs a permit or building work</h2>
    <p class="small muted">Outside this total</p>
    ${opt.investments.map((id) => earnCard(byId[id], estimates[id], { suffix: ' before start-up costs' })).join('')}
  </section>` : '';
  const banned = notPermitted.length ? `<section class="card earn-group" aria-labelledby="h-banned" id="not-permitted">
    <h2 id="h-banned">Not permitted here</h2>
    <p class="small muted">No figure is shown for these: a verified local rule does not allow them${S.residence === 'no' ? ' for a home you do not live in' : ''}.</p>
    ${notPermitted.map((o) => earnCard(o, estimates[o.id])).join('')}
  </section>` : '';
  const address = S.profile.attributes.address;
  const street = hasValue(address) ? String(address.value).split(',')[0] : S.address;
  return `<div class="earn-page">
    <div id="late-pool" role="status">${autoNoteHtml()}</div>
    <p>${BACK_LINK}</p>
    <div class="earn-title"><h1 id="h-earn" tabindex="-1">${esc(earnTitle())}</h1>
      ${street ? `<p class="muted">${esc(street)}</p>` : ''}</div>
    ${residenceHtml(view)}
    <section class="card earn-overview" aria-label="Summary">
      <div class="earn-total">${unsaid ? scopeHtml(view) : typedUnitHtml() + sharedHtml()}${view.feas ? feasHeadlineHtml(view) : ''}${earnHeadline(view, Boolean(nextSteps))}</div>
      ${included}
    </section>
    ${notice}
    ${view.feas ? feasibilityHtml(view) : ''}
    ${err}
    ${rankingHtml(view)}
    ${assetTypesHtml(view)}
    <div class="earn-columns">
      ${nextSteps ? `<section class="card earn-next" id="earn-next" aria-labelledby="h-next"><h2 id="h-next" tabindex="-1">What to do next</h2>${nextSteps}</section>` : ''}
      ${other || permits || banned ? `<div class="earn-ideas">${other}${permits}${banned}</div>` : ''}
      <section class="card earn-group" id="worth-adding" aria-labelledby="h-worth" hidden></section>
      <section class="card earn-group" id="asking-prices" aria-labelledby="h-asking" hidden></section>
      ${controlsHtml()}
    </div>
    ${unsaid ? '' : hostHandoffHtml(view)}
  </div>`;
}

/** The spaces picked under "Your spaces" (their names and the owner's answers, no figure), so each becomes a draft listing. Read again at the press: rents can arrive after the link is drawn. */
const picksPart = () => { const t = yourSpaces?.picks() ?? ''; return t ? `&picks=${encodeURIComponent(t)}` : ''; };
for (const ev of ['pointerdown', 'focusin', 'click']) document.addEventListener(ev, (e) => {
  const a = e.target.closest?.('#add-to-host'); if (!a) return;
  a.setAttribute('href', a.getAttribute('href').replace(/&picks=[^&]*/, '') + picksPart());
}, true);

/**
 * The button that carries this property to the Host Console's "Add a place" form: the address and the ideas in the total,
 * in the link's fragment (the part after #, which browsers do not send to a server). It is only a link: nothing is added
 * until the owner confirms on that page.
 */
function hostHandoffHtml(view) {
  const a = S.profile.attributes.address;
  const part = partNow(), address = addressForPart(part, partGiven().homes, String(hasValue(a) ? a.value : S.address ?? '').trim());
  if (!address) return '';
  // the full option id ("entire_home--30plus" for a 30+ day stay, "--lease" for a lease), so the Host Console shows the same stay length
  // the options in the figure shown: the realistic net's feasible options on the default page, else the best combination
  // When no option is confirmed feasible (rules not on file, say), the upper estimate's options are carried instead and the link says
  // so (feas=unconfirmed), so the Host Console never presents them as checked.
  const chosen = view.feas?.selected?.length ? view.feas.selected : view.opt.selected;
  const feasFlag = view.feas ? (view.feas.selected.length ? 'net' : 'unconfirmed') : '';
  const labelOf = (id) => String(view.byId[id]?.label ?? view.feas?.assessments?.find((x) => x.id === id)?.label ?? '').replace(/[|:]/g, ' ');
  const spaces = chosen.map((id) => `${id}:${labelOf(id)}`).join('|');
  // every idea that has a range and needs no permit or building work, with its yearly range in cents, so the Host Console
  // can point at the ones not added yet (the figures are the ones shown on this page, from core)
  const invest = new Set(view.opt.investments);
  // names only: the Host Console works every figure out again itself (with the place's rules) and never shows one from a link
  const ideas = view.opps.filter((o) => !invest.has(o.id) && view.estimates[o.id]?.available)
    .map((o) => `${o.id}:${String(o.label ?? '').replace(/[|:]/g, ' ')}`).join('|');
  const mu = parseFloat(S.maxUpfront);
  // what else the figures on this page depend on: the place of rules, numbers typed over the defaults, and the "What matters to you" settings
  const hoaNo = view.view === 'condo' && hasValue(S.profile.attributes.hoa_allows_rentals) && S.profile.attributes.hoa_allows_rentals.value === 'no';
  const assume = encodeAssumptions({ rulePlace: S.rulePlace, overrides: S.overrides, goal: S.goal, noStrangers: S.noStrangers, onlyKnownRules: S.onlyKnownRules, includeInvestments: S.includeInvestments,
    maxUpfrontCents: S.maxUpfront !== '' && Number.isFinite(mu) && mu >= 0 ? Math.round(mu * 100) : null, hoaNo });
  const listing = listingForHandoff();
  const status = listingNow();
  // the property key from the shared identity and the ownership scope, so the Host Console opens the same parcel for the same owner
  const key = S.identity?.status === 'matched' ? S.identity.property?.key ?? null : null;
  const scope = scopeWord(part, view.view ?? null), unit = part.unit;
  const idPart = `${key ? `&parcel=${encodeURIComponent(key)}` : ''}${scope ? `&scope=${scope}` : ''}${unit ? `&unit=${encodeURIComponent(String(unit))}` : ''}${feasFlag ? `&feas=${feasFlag}` : ''}`;
  const href = `../host/#add=1&address=${encodeURIComponent(address)}${idPart}${spaces ? `&spaces=${encodeURIComponent(spaces)}` : ''}${ideas ? `&ideas=${encodeURIComponent(ideas)}` : ''}${listing ? `&listing=${encodeURIComponent(listing)}` : ''}${S.residence === 'yes' || S.residence === 'no' ? `&live=${S.residence}` : ''}${assume ? `&assume=${encodeURIComponent(assume)}` : ''}${picksPart()}`;
  return `<section class="card earn-handoff" id="earn-handoff" aria-labelledby="h-handoff">
    <div><h2 id="h-handoff">Ready to rent some of this out?</h2>
      <p class="small" id="listing-line" data-state="${esc(status.state)}"><strong>${esc(status.headline)}.</strong> <span class="muted">${esc(status.detail)}</span></p>
      <p class="small muted">Add this property to your Host Console to keep track of what you rent here and the sites it is listed on. It needs an account. Nothing is added until you confirm it there.</p></div>
    <a class="btn primary" id="add-to-host" href="${esc(href)}">Add this property to my Host Console</a>
  </section>`;
}

/** Options that wait for one answer from the owner: no number, one question, a link back to the line. */
function holdHtml(hold) {
  if (!hold?.length) return '';
  return `<section aria-labelledby="h-hold" id="needs-answer"><h3 class="sr-only" id="h-hold">Units available to rent</h3>
    ${hold.map((o) => `<article class="opp earn-idea" data-opp-card="${esc(o.id)}" data-needs-units="true" aria-labelledby="oh-${safeId(o.id)}"><header><h3 id="oh-${safeId(o.id)}">${esc(o.label)}</h3></header>
      <p class="earn-question">How many units could you offer this way?</p>
      <p style="margin-top:8px"><a href="./" class="back" id="back-units" data-act="back-units">Add the number of units</a></p></article>`).join('')}</section>`;
}

/** Page 2. Computed here, on demand: the page-1 list never pays for it. */
/**
 * Whole property or one unit (partNow, core/lot-scope.js). Until it is said, the figures are shown for the whole lot and labelled as
 * that, and nothing that would carry them as the owner's own (the Host Console link, the summary for other apps) is made.
 */
const earnTitle = () => `What ${partNow().scope === 'whole_unsaid' ? 'the whole lot' : 'your property'} could earn`;
/** The typed unit the record confirms, on a parcel with several homes, before the owner pressed anything: pre-selected for them. */
const preselected = () => { const p = partNow(); return p.source === 'typed' && manyHomes() ? p.unit : null; };
const scopeNeeded = () => partNow().scope === 'whole_unsaid' || Boolean(preselected());
function scopeHtml(view) {
  const n = Number(S.profile.attributes.units.value);
  const at = S.profile.attributes;
  // a house with a possible second home on the record (core/identity-profile.js): the whole property is the house view with an ADU
  const aduLot = n === 2 && hasValue(at.adu_area_sqft) && hasValue(at.property_type) && at.property_type.value === 'single_family';
  const { typedUnit: typed, listedUnits: listed, several } = partGiven();
  const typedLine = several ? '<p class="small" id="scope-typed-ask">You typed more than one unit, so these figures are still for the whole lot.</p>' : typed ? `<p class="small" id="scope-typed-ask">You typed Unit ${esc(typed)}. ${listed.length ? `The county record lists Unit ${esc(listed.join(', '))} here` : 'The county record does not list the units here'}, so these figures are still for the whole lot.</p>` : '';
  // what the label would otherwise overstate: homes are priced only once the owner says how many could be rented
  const left = view.hold?.length ? '<p class="small" id="scope-left-out">Not in these figures: rent from whole homes on the lot. How many you could rent is not known yet.</p>' : '';
  return `<div id="scope-ask" role="group" aria-labelledby="h-scope">
      <p class="callout warn" id="h-scope"><strong>${esc(WHOLE_LOT_LABEL)}.</strong></p>
      ${left}${typedLine}
      <p class="small stack" style="margin-top:8px">The county record shows <strong>${esc(nf.format(n))} homes</strong> on this parcel (${esc(PARCEL_CREDIT)}). Do you own or control the whole property, or one unit?</p>
      ${aduLot ? `<p class="small" id="scope-adu">The record reads as a house with a possible second home (${esc(nf.format(Number(at.adu_area_sqft.value)))} sq ft): not an apartment building. Confirm it on the property page.</p>` : ''}
      <div class="row" style="margin-top:12px"><button class="btn primary" id="scope-whole" type="button" data-act="scope" value="${esc(ownChoiceForScope('whole', S.profile))}">${aduLot ? 'The whole property (the house and the second home)' : `The whole property (all ${esc(nf.format(n))} homes)`}</button>
      <button class="btn" id="scope-unit" type="button" data-act="scope" value="condo">${typed ? `One unit (Unit ${esc(typed)}, as you typed)` : 'One unit'}</button></div>
      ${S.askUnit ? `<div class="row" style="margin-top:12px"><label class="f" for="scope-which">Which unit is yours?<input id="scope-which" type="text" maxlength="12" autocomplete="off" spellcheck="false"></label>
      <button class="btn" id="scope-which-ok" type="button" data-act="scope-which">Use this unit</button></div>` : ''}
      <p class="small muted" style="margin-top:8px">One unit: the building's totals (bedrooms, yard, parking) are not counted as yours; you add your own unit's facts.</p></div>`;
}
/** The unit was taken from the typed address: said beside the figures, with the way to change it. */
function typedUnitHtml() {
  if (!S.typedUnit || S.ownerType !== 'condo' || S.unit !== S.typedUnit) return '';
  return `<p class="small" id="scope-typed">Figures are for Unit ${esc(S.unit)}, from the address you typed. <button class="linkbtn" id="scope-change" type="button" data-act="scope" value="${esc(ownChoiceForScope('whole', S.profile))}">I own the whole property</button></p>`;
}
/** One unit of a lot with several homes: the rest of the lot is named as shared, never counted. */
function sharedHtml() {
  return partNow().scope === 'unit' && manyHomes() ? `<p class="small muted" id="scope-shared">Yard, driveway, garage and the rest of the lot: ${esc(SHARED_NOTE.replace(/^S/, 's'))}.</p>` : '';
}

function renderEarn() {
  if (!(S.phase === 'results' && S.profile)) { showProperty(false); return; }
  // the link's scope (scope=whole|unit) answers this question once, even when the homes on the parcel became known only after the
  // property opened (coordinator check: a 4-unit building link with scope=whole was asked again)
  if (scopeNeeded() && S.linkScope && !S.linkScopeApplied) {
    S.linkScopeApplied = true;
    if (S.linkScope.scope === 'unit' && S.linkScope.unit) S.unit = S.linkScope.unit;
    chooseOwn(ownChoiceForScope(S.linkScope.scope, S.profile) ?? 'multi_family', S.focusId);
    return;
  }
  // a typed unit the lookup lists answers it; said on the page, and changeable there
  const typedUnit = preselected();
  if (typedUnit) {
    S.unit = S.typedUnit = typedUnit;
    chooseOwn('condo', S.focusId);
    return;
  }
  document.title = `${earnTitle()} - Everyspace`;
  let view;
  try { view = compute(); } catch (e) {
    els.earn.innerHTML = `<div class="stack"><p>${BACK_LINK}</p><h1 id="h-earn" tabindex="-1">${esc(earnTitle())}</h1><div class="callout bad" role="alert">Something went wrong while working out the estimates. Go back, change a value and try again.</div></div>`;
    return;
  }
  const activeIdea = document.activeElement?.closest('.earn-need')?.closest('.earn-idea');
  const activeId = document.activeElement?.id;
  const drafts = [...els.earn.querySelectorAll('.earn-need input, .earn-seasonality input')].map((input) => [input.id, input.value]);
  S.view = view;
  els.earn.innerHTML = earnHtml(view);
  foldOnPhone();
  fillWorthAdding(view);
  fillAskingPrices(view);
  if (view.feas) loadDemand();
  for (const [id, value] of drafts) {
    const input = document.getElementById(id);
    if (input) input.value = value;
  }
  if (activeIdea && activeId && !document.getElementById(activeId)) {
    const idea = document.getElementById(activeIdea.id);
    (idea?.querySelector('.earn-need input, .opp-details > summary') ?? $('#h-next', els.earn))?.focus();
  }
  $('[data-seasonality-edit]', els.earn)?.addEventListener('submit', (event) => {
    event.preventDefault();
    applySeasonality(event.currentTarget, view);
  });
  $('.earn-next-link', els.earn)?.addEventListener('click', (event) => {
    event.preventDefault();
    $('#earn-next', els.earn).scrollIntoView({ block: 'start' });
    $('#h-next', els.earn).focus({ preventScroll: true });
  });
  if (S.keepStatus) { S.keepStatus = false; return; }
  const n = view.opps.length;
  announce(`Estimates updated: ${n} way${n === 1 ? '' : 's'} to earn found.`);
}

// ---- the two views: one document, linked by the History API (#earn) ---------------------------------------------------
const canEarn = () => S.phase === 'results' && Boolean(S.profile);
const TITLE_PROPERTY = document.title;
// "What comparable listings ask": how much more Airbnb listings with an amenity ask a night than matching ones without it, from
// Inside Airbnb's free Los Angeles data (core/value-cards.js, docs/feature-values.md). Loaded only when this page is shown.
// Los Angeles County addresses only, houses and condos with a known number of bedrooms; anything else shows nothing rather than a
// guess. A card is a percentage; dollars appear only with a typical asking rate from a neighbourhood near the address. There is no
// yearly figure here: that needs the host's own booked nights, which this page does not have. Nothing is sent anywhere.
// "Listed asking prices": for the accommodation options only (entire home, apartment, ADU, private room), the median and middle half of
// what Los Angeles Airbnb listings ASK a night, from the aggregate table (core/asking-prices.js, Inside Airbnb, CC BY 4.0). Behind a
// switch that is OFF by default (private testing only while Inside Airbnb is asked whether publishing the derived statistics fits its
// community guidelines): ?listed=insideairbnb turns it on, and then only if the aggregate file is present. A listed price is not earnings;
// occupancy is not known and stays the owner's own assumption. Options a verified rule does not allow get nothing here.
const listedPricesOn = () => switchOn(location.search, 'listed');
// The Inside Airbnb attribution is added to the page only when its derived statistics are in use (opt-in, file present); the default page never carries it.
if (listedPricesOn()) { const a = document.getElementById('attribution'); if (a) a.append(' Listed Airbnb prices and amenity comparisons: summaries made by Everyspace from Inside Airbnb data (insideairbnb.com/get-the-data), licensed CC BY 4.0 (creativecommons.org/licenses/by/4.0); Inside Airbnb does not endorse them.'); }

// ---- phones: the long secondary sections start folded (baseline rerun item 6: the earnings page was about 23,000 px tall at 390 px) ----
// The headline, the realistic net, the options in it, the notice and the hand-off stay open. Each folded section keeps its heading as
// the summary; what the owner opens stays open while the page re-renders; a link to a folded section opens it.
const PHONE_FOLD = ['feasibility', 'ranking', 'combo-rejected', 'worth-adding', 'asking-prices'];
const phoneNow = () => { try { return window.matchMedia('(max-width: 680px)').matches; } catch { return false; } };
/** @type {Record<string, boolean>} */ const foldOpen = {};
function foldOnPhone() {
  if (!phoneNow()) return;
  for (const id of PHONE_FOLD) {
    const sec = document.getElementById(id);
    if (!sec || sec.hidden || sec.querySelector(':scope > details.phone-fold')) continue;
    const headId = sec.getAttribute('aria-labelledby');
    const head = headId ? document.getElementById(headId) : null;
    const d = document.createElement('details');
    d.className = 'phone-fold'; d.open = foldOpen[id] === true; d.dataset.fold = id;
    const sum = document.createElement('summary');
    sum.id = `fold-${id}`;
    // the section's own heading becomes the summary (a heading inside <summary> is allowed), so it is read once
    const keep = head && head.parentElement === sec ? head : null;
    if (keep) sum.append(keep); else sum.textContent = 'Details';
    d.append(sum);
    for (const ch of [...sec.childNodes]) if (ch !== keep) d.append(ch);
    sec.append(d);
    d.addEventListener('toggle', () => { foldOpen[id] = d.open; });
  }
}
/** Open the folded section that holds an element (a link to it, or focus moved into it). */
function unfold(el) {
  const d = el?.closest?.('details.phone-fold') ?? el?.querySelector?.(':scope > details.phone-fold');
  if (d && !d.open) { d.open = true; foldOpen[d.dataset.fold] = true; }
}
// An in-page link ("Why each option is in or out", "See what's needed") moves to its section without changing the address bar: a new
// fragment fires popstate, which would leave the earnings page for the property page. A folded section on a phone opens first.
document.addEventListener('click', (ev) => {
  const a = ev.target.closest?.('a[href^="#"]');
  if (!a || a.dataset.act || ev.defaultPrevented) return;
  const t = document.getElementById(a.getAttribute('href').slice(1));
  if (!t || !els.earn.contains(t)) return;
  ev.preventDefault();
  unfold(t);
  t.scrollIntoView({ block: 'start' });
  if (!t.hasAttribute('tabindex') && !/^(A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(t.tagName)) t.setAttribute('tabindex', '-1');
  t.focus({ preventScroll: true });
}, true);
async function fillAskingPrices(view) {
  const slot = $('#asking-prices', els.earn);
  if (!slot || !listedPricesOn() || S.path !== 'county') return;
  const rows = view.ranking.filter((r) => r.status !== 'not_permitted' && !String(r.id).includes('--'));
  try {
    // the same matching as the figures (core/asking-inputs.js): one unit uses only the owner's own bedrooms, an ADU its own (review #7),
    // a lot with two or more homes matches no unit size to the building's total, and "entire home" is not an option there at all
    const ai = await import('../core/asking-inputs.js');
    const lib = await ai.loadAskingLib();
    if (!lib) {
      if (S.view !== view || !slot.isConnected) return;
      slot.innerHTML = '<h2 id="h-asking">Listed asking prices nearby</h2><p class="small muted" id="asking-unavailable">Listed prices are not available in this build. The prices above are the page\'s own planning defaults.</p>';
      slot.hidden = false; foldOnPhone();
      return;
    }
    if (S.view !== view || !slot.isConnected) return;
    const short = ai.askingInputs(S.profile, { view: viewNow().view }, lib).asking.short;
    const multi = viewIsMulti();
    const found = rows.filter((r) => !(multi && r.id === 'entire_home')).map((r) => ({ r, a: short[r.id] ?? null })).filter((x) => x.a);
    if (!found.length || S.view !== view || !slot.isConnected) return;
    const d$ = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
    const items = found.map(({ r, a }) => {
      const est = view.estimates[r.id];
      const u = est?.inputs?.unitsPerMonth, cap = est?.inputs?.capacityUnitsPerMonth;
      const nights = u && u.tag !== 'unavailable' && Number.isFinite(u.value) ? Math.round(u.value) : null;
      const own = u?.tag === 'owner-confirmed';
      const occ = nights !== null ? `Occupancy is your assumption, not known from this data: the estimate uses ${nights} nights booked a month${cap?.value ? ` of about ${Math.round(cap.value)}` : ''} (${own ? 'your number' : 'default assumption, not from local data'}). <button class="btn sm" type="button" data-act="edit-input" data-oid="${esc(r.id)}" data-key="unitsPerMonth">Change it</button>` : 'Occupancy is not known: enter your own nights booked a month.';
      const proxy = Number.isFinite(a.reviewsLast12Months) ? `Activity proxy (not occupancy): listings like these have a median of ${a.reviewsLast12Months} reviews in the last 12 months${a.daysOpenPerYear != null ? ` and ${a.daysOpenPerYear} days a year still open on their calendar` : ''}.` : '';
      return `<li class="worth-item" data-asking="${esc(r.id)}" data-level="${esc(a.level)}">
        <div><strong>${esc(r.label)}</strong></div>
        <div data-asking-headline>${esc(a.label)}: median ${d$(a.median)} a night, middle half ${d$(a.p25)} to ${d$(a.p75)}</div>
        <div class="tiny muted">${esc(a.place)}${a.level === 'area' ? ' (area-wide: no nearby neighbourhood has 10 or more listings like this)' : ''}; ${esc(a.group)}; ${a.listings.toLocaleString('en-US')} listings.</div>
        ${r.rules === 'allowed' || r.rules === 'allowed_with_limits' ? '' : `<div class="tiny" data-asking-rules>Local rules for this option: ${esc((RULE_CHIPS[r.rules] ?? RULE_CHIPS.unknown)[1].toLowerCase())}. Confirm with your city before relying on it.</div>`}
        <div class="tiny" data-asking-proxy>${esc(proxy)}</div>
        <div class="tiny" data-asking-occupancy>${occ}</div></li>`;
    }).join('');
    const a0 = found[0].a;
    slot.innerHTML = `<h2 id="h-asking">Listed asking prices nearby</h2>
      <p class="small muted">What Los Angeles Airbnb hosts ask a night for similar places. The figures above still use your price and bookings.</p>
      <ul class="worth-list">${items}</ul>
      ${multi ? `<p class="small" id="asking-multi">This lot has ${esc(String(S.profile.attributes.units.value))} homes. The bedrooms on file are the building's total, not one unit's, so no whole-unit asking price is matched to them.</p>` : ''}
      <p class="tiny" id="asking-caveat"><strong>${esc(a0.caveat)}</strong> Only listings with a stay of 29 nights or fewer and a review in the last year are counted. The local rules for each option are checked above first.</p>
      <p class="tiny muted" id="asking-source">${esc(a0.attribution)} <a href="https://insideairbnb.com/get-the-data/" rel="noopener noreferrer" target="_blank">insideairbnb.com</a>.</p>`;
    slot.hidden = false; foldOnPhone();
  } catch { /* the table could not be loaded: the page is complete without it */ }
}
const WORTH_KIND = { house: 'house', single_family: 'house', condo: 'unit' }; // the owner's words and the lookup's
async function fillWorthAdding(view) {
  const slot = $('#worth-adding', els.earn);
  if (!slot || !listedPricesOn() || S.path !== 'county') return; // derived Inside Airbnb statistics: private-testing opt-in only (docs/listed-prices-private-testing.md)
  const at = S.profile?.attributes ?? {};
  if (partNow().scope === 'whole_unsaid') return; // the bedrooms on file are the whole lot's
  const type = S.ownerType ?? (hasValue(at.property_type) ? at.property_type.value : null);
  const kind = WORTH_KIND[type];
  const beds = hasValue(at.bedrooms) ? Number(at.bedrooms.value) : NaN;
  if (!kind || !Number.isFinite(beds) || beds < 0) return;
  const here = hasValue(at.location) ? at.location.value : null;
  let vc, res, data;
  try {
    const [m, d] = await Promise.all([import('../core/value-cards.js'), import('../core/data/feature-values-la.js')]);
    vc = m; data = d.FEATURE_VALUES_LA;
    res = vc.valueCards({ kind, bedrooms: beds, lat: Number.isFinite(here?.lat) ? here.lat : null, lng: Number.isFinite(here?.lng) ? here.lng : null,
      has: hasValue(at.pool_present) && at.pool_present.value === true ? ['private_pool'] : [] }, data);
  } catch { return; } // the table could not be loaded: the page is complete without it
  if (!res?.ok || (!res.cards.length && !res.notClear.length) || S.view !== view || !slot.isConnected) return;
  const src = res.source, n = (x) => Number(x).toLocaleString('en-US');
  const size = (Array.isArray(data.bands) ? data.bands : []).find((b) => b.key === res.band)?.label ?? `${beds} bedrooms`;
  const what = kind === 'house' ? 'houses' : 'condos and apartments';
  const unclear = vc.notClearText(res);
  slot.innerHTML = `<h2 id="h-worth">${esc(vc.HEADING)}</h2>
    <p class="small muted">How much more Airbnb listings with each amenity ask a night than ones without it, among ${what} with ${esc(size)} in the same ${esc(src.area)} neighbourhood.</p>
    ${res.cards.length ? `<ul class="worth-list">${res.cards.slice(0, 5).map((c) => { const t = vc.cardText(res, c); return `<li class="worth-item" data-feature="${esc(c.key)}">
      <div><strong>${esc(c.label)}</strong></div>
      <div data-worth-headline>${esc(t.headline)}</div>
      ${t.dollars ? `<div data-worth-dollars>${esc(t.dollars)}</div>` : ''}
      <div class="tiny muted">${n(c.comparedWith.with)} listings with it, ${n(c.comparedWith.without)} without.</div></li>`; }).join('')}</ul>` : ''}
    ${unclear ? `<p class="small" data-worth-notclear>${esc(unclear)}</p>` : ''}
    <p class="tiny muted" id="worth-source">${esc(vc.CAVEAT)} Rates are Airbnb asking prices, not what guests paid. Source: ${esc(src.name)}, ${esc(src.area)}, ${esc(src.snapshot)} (${esc(src.licence)}), <a href="https://insideairbnb.com/get-the-data/" rel="noopener noreferrer" target="_blank">insideairbnb.com</a>.</p>`;
  slot.hidden = false; foldOnPhone();
}

function showEarn(push) {
  if (!canEarn()) return false;
  S.page = 'earn';
  if (push) { try { history.pushState({ v: 'earn' }, '', '#earn'); } catch { /* ignore */ } }
  els.viewProperty.hidden = true; els.earn.hidden = false;
  document.title = `${earnTitle()} - Everyspace`;
  announce(`Showing ${earnTitle().replace(/^W/, 'w')}.`);
  S.keepStatus = true; S.focusId = 'h-earn';
  renderAll();
  noteAway();
  window.scrollTo(0, 0);
  return true;
}
function showProperty(fix) {
  const was = S.page, shown = earnShown();
  if (shown) { S.seen = shown; S.away = []; S.awayEdit = false; }
  S.page = 'property';
  els.earn.hidden = true; els.viewProperty.hidden = false; els.earn.innerHTML = '';
  document.title = TITLE_PROPERTY;
  if (fix) { try { if (location.hash === '#earn') history.replaceState(null, '', location.pathname + keptSearch(location.search)); } catch { /* ignore */ } }
  if (was === 'earn') {
    announce('Back to your property. Everything you entered is still here.');
    S.keepStatus = true;
    S.focusId = S.afterBack ?? ($('#h-address').getClientRects().length ? 'h-address' : 'h-profile');
    S.afterBack = null;
  }
  renderAll();
  if (was === 'earn') window.scrollTo(0, 0);
}
window.addEventListener('popstate', () => {
  if (location.hash === '#earn' && canEarn()) showEarn(false);
  else if (S.page === 'earn' || location.hash === '#earn') showProperty(true);
});

// ---------------------------------------------------------------------------------------------------------------
// events
// ---------------------------------------------------------------------------------------------------------------
/** One place that decides whether a number typed for a property fact is acceptable. Short, plain hints. */
function checkNumber(key, n) {
  if (!Number.isFinite(n) || n < 0) return { error: 'Enter a number, like 6,500.' };
  if (n > 1e9) return { error: 'That number looks too large.' };
  if (INT_KEYS.has(key) && !Number.isInteger(n)) return { error: 'Enter a whole number.' };
  if (key === 'remodeled_year') {
    const now = new Date().getUTCFullYear();
    if (!Number.isInteger(n) || n < 1800 || n > now) return { error: `Enter a 4-digit year from 1800 to ${now}.` };
    const built = S.profile?.attributes.year_built;
    if (hasValue(built) && typeof built.value === 'number' && n < built.value) return { error: `That is before the year built (${built.value}). Enter a later year.` };
    return { value: n };
  }
  if (key === 'year_built' && (n < 1600 || n > new Date().getUTCFullYear() + 2)) return { error: `Enter a year between 1600 and ${new Date().getUTCFullYear() + 2}.` };
  if (key === 'units' && n < 1) return { error: 'Enter at least 1.' };
  if (key === 'units_available_to_rent') {
    const u = S.profile?.attributes.units;
    if (hasValue(u) && typeof u.value === 'number' && n > u.value) return { error: `That is more than the ${u.value} units in the building. Enter ${u.value} or fewer.` };
    return { value: n };
  }
  if (key === 'floors' && n < 1) return { error: 'Enter at least 1.' };
  return { value: n };
}
/** Typed text -> stored value, or {error}. Commas and spaces are fine; feet are converted back to metres where stored so. */
function parseFact(key, kind, raw) {
  if (kind === 'text') return { value: raw };
  const cleaned = raw.replace(/[,\s]/g, '').replace(/^[≈~]/, '');
  if (!/^\d*\.?\d+$|^\d+\.$/.test(cleaned)) return { error: key === 'year_built' ? 'Enter a year, like 1962.' : key === 'remodeled_year' ? 'Enter a 4-digit year, like 2015.' : 'Enter a number, like 6,500.' };
  const u = unitOf(key);
  const r = checkNumber(key, Number(cleaned));
  if (r.error) return r;
  return { value: u.factor === 1 ? r.value : Math.round((r.value / u.factor) * 100) / 100 };
}

function setOwner(key, value) {
  S.dirty = true; S.hostEdit = true; S.awayEdit = true;
  S.owner = { ...S.owner, [key]: { value, at: nowIso(), unit: unitOf(key).store } };
  delete S.hints[key];
  recompute();
}

function showHint(input, key, msg) {
  S.hints[key] = msg;
  const row = input.closest('.fact, .q');
  row?.querySelectorAll('.fact-hint').forEach((n) => n.remove());
  const p = document.createElement('p');
  p.className = 'fact-hint'; p.id = `hint-${safeId(key)}`; p.setAttribute('role', 'alert'); p.textContent = msg;
  const fact = input.closest('.fact');
  if (fact) fact.append(p); else (input.closest('.fact-ctl') ?? input).after(p);
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', p.id);
}
function clearHint(input, key) {
  if (!S.hints[key]) return;
  delete S.hints[key];
  input.closest('.fact, .q')?.querySelectorAll('.fact-hint').forEach((n) => n.remove());
  input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby');
}

/** The owner typed a different unit: ask the lookup again for that one. */
function changeUnit(raw, id) {
  const cleaned = CORE_PARCEL.cleanUnit ? CORE_PARCEL.cleanUnit(raw) : parseUnit(`1 Main St ${raw}`).unit; // "Unit 19", "#19" and "19" are all unit 19
  const u = String(cleaned ?? raw).trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
  if (!u || u === S.unit) { S.focusId = id; renderAll(); return; }
  S.dirty = true; S.unit = u; S.unitDirty = true; S.wholeBuilding = false; S.focusId = id;
  renderAll();
  if (S.path === 'county' && !S.notFound) scheduleRerun({ focusId: id });
  else if (S.result?.profile && askOtherUnit(S.result, {})) renderAll();
}
/** A choice between a few words (HOA rules, roof type). The roof type also goes to the lookup, which sizes the roof from it. */
function chooseFact(key, v, id) {
  const cur = S.profile?.attributes[key];
  if (!(key in S.owner) && hasValue(cur) && cur.value === v && cur.tag !== 'estimated') return;
  const wasEmpty = !document.querySelector(`.fact[data-key="${key}"] [aria-pressed="true"]`);
  setOwner(key, v);
  Q.factAnswered(key, wasEmpty); // owner questions: the next empty line takes focus
  S.focusId = id;
  if (key === 'roof_type') { S.roofType = v === 'unsure' ? null : v; renderAll(); if (S.path === 'county' && !S.notFound) scheduleRerun({ focusId: id }); return; }
  renderAll();
}

/** Apply what the owner typed into a fact input (Enter or leaving the field). Returns true when something changed. */
function applyFact(input, { keepFocus }) {
  const key = input.dataset.fact;
  const kind = input.dataset.kind ?? 'number';
  if (!key || !S.profile) return false;
  const cur = S.profile.attributes[key];
  const before = shownText(key, cur);
  const raw = input.value.trim();
  if (raw === before) { clearHint(input, key); return false; }
  if (raw === '') { input.value = before; clearHint(input, key); return false; }
  if (key === 'unit_label') { changeUnit(raw, input.id); return true; }
  const r = parseFact(key, kind, raw);
  if (r.error) { input.value = before; showHint(input, key, r.error); announce(r.error, true); return false; }
  if (hasValue(cur) && cur.value === r.value) { input.value = before; clearHint(input, key); return false; }
  setOwner(key, r.value);
  if (keepFocus) S.focusId = input.id;
  renderAll();
  return true;
}

document.addEventListener('click', (ev) => {
  const opt = ev.target.closest('#unit-list [data-unit]');
  if (opt) { chooseUnit(opt.dataset.unit); return; }
  const b = ev.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'focus-rules-place') { ev.preventDefault(); const sel = document.getElementById('rules-place'); if (sel) { sel.scrollIntoView({ block: 'center' }); sel.focus(); } return; }
  if (act === 'next-earn') { if (!els.next.disabled) showEarn(true); return; }
  if (act === 'retry-lookup') {
    // the same address again, with the parcel number and scope it came with (if any)
    if (S.busy || !S.address) return;
    const a = S.address;
    S.nextParcel = S.handParcel ?? null; S.nextAddress = a; S.nextScope = S.handScope ?? null; S.nextUnit = S.handUnit ?? null;
    els.input.value = a; els.form.requestSubmit(); return;
  }
  if (act === 'dismiss-auto') { S.autoNotes = []; $('#late-pool', els.earn).innerHTML = ''; $('#h-earn', els.earn)?.focus({ preventScroll: true }); return; }
  if (act === 'back-property') {
    ev.preventDefault();
    if (history.state && history.state.v === 'earn') history.back(); else showProperty(true);
    return;
  }
  if (act === 'confirm-yes') {
    S.confirmed = true;
    if (S.result?.outside) {
      // the owner says the place found is theirs: use exactly that answer (an ok answer as it came back; a confirm answer is looked up again)
      const re = S.result.reopen;
      if (re) { els.input.value = re.address; S.nextParcel = re.parcel; S.nextAddress = re.address; S.busy = false; els.form.requestSubmit(); return; }
      S.placeOk = true;
      const ok = S.result.pendingOk;
      if (ok) { acceptOk(ok, S.run, {}); return; }
    }
    lookup({ confirmMatchedAddress: true });
    return;
  }
  if (act === 'confirm-no') { S.phase = 'address'; S.result = null; announce('Edit the address and search again.'); renderAll(); els.input.focus(); els.input.select(); return; }
  if (act === 'building-pick') {
    const c = S.census, at = c?.buildings[Number(b.dataset.i)]?.at;
    if (S.busy || !at) return;
    S.picked = { text: c.match.text, ...at, precision: 'rooftop', pointSource: 'the building you chose (Overture Maps outline); address matched by the US Census Bureau geocoder', pointMethod: 'a point inside the building you chose' };
    lookup(); return;
  }
  if (act === 'building-again') {
    if (!canRestart()) return;
    const c = S.census, a = S.address;
    resetSession(); S.run++; S.address = a; askBuilding(c); return;
  }
  if (act === 'id-pick') { const pa = b.dataset.parcel; if (/^\d{10}$/.test(pa)) lookup({ identityParcel: pa }); return; }
  if (act === 'id-address') {
    // an address suggested for text that could not be found as typed: looked up as if it had been typed, with the unit and the scope kept
    const a = withUnit(b.dataset.address, parseUnit(S.address).designator);
    S.nextAddress = a; S.nextScope = S.handScope ?? null; S.nextUnit = S.handUnit ?? null;
    els.input.value = a; els.form.requestSubmit(); return;
  }
  if (act === 'pick') { S.parcelApn = b.dataset.apn || null; lookup({ confirmMatchedAddress: S.confirmed, parcelApn: b.dataset.apn }); return; }
  if (act === 'unit-whole') { chooseWhole(); return; }
  if (act === 'unit-typed') {
    const u = oneUnit(document.getElementById('unit-typed')?.value);
    if (!u) { announce('Type one unit number.', true); document.getElementById('unit-typed')?.focus(); return; }
    chooseUnit(u); return;
  }
  if (act === 'unit-manual') { if (S.unitAsk?.unit) unitByHand(S.unitAsk.unit); return; }
  if (act === 'own') { chooseOwn(b.value, b.id); return; }
  if (act === 'scope') {
    if (b.value === 'condo' && !S.unit) {
      // several typed: none of them is "the" unit, so which one is asked
      if (partGiven().several) { S.askUnit = true; S.focusId = 'scope-which'; renderAll(); return; }
      const { unit } = partNow({ scope: 'unit' }); // "One unit" after typing one: that is the unit
      if (unit) S.unit = S.typedUnit = unit;
    }
    chooseOwn(b.value, 'h-earn'); return;
  }
  if (act === 'scope-which') {
    const u = oneUnit(document.getElementById('scope-which')?.value);
    if (!u) { announce('Type one unit number.', true); document.getElementById('scope-which')?.focus(); return; }
    S.unit = u; S.askUnit = false; chooseOwn('condo', 'h-earn'); return;
  }
  if (act === 'back-units') { ev.preventDefault(); S.afterBack = 'f-units_available_to_rent'; if (history.state && history.state.v === 'earn') history.back(); else showProperty(true); return; }
  if (act === 'fact-choice') { chooseFact(b.dataset.key, b.dataset.v, b.id); return; }
  if (act === 'cand-none') {
    if (S.phase === 'building') S.noCensus = true; // answered: not asked again for this address
    S.phase = 'results'; S.notFound = false; S.base = S.result?.profile ?? createProfile(); S.extra = {}; recompute();
    announce('Add what you know about your property below.'); S.keepStatus = true; S.focusId = 'h-profile'; renderAll(); return;
  }
  if (act === 'fact-bool') {
    const key = b.dataset.key, v = b.dataset.v === 'yes';
    const cur = S.profile?.attributes[key];
    if (!(key in S.owner) && hasValue(cur) && cur.value === v && cur.tag !== 'estimated') return; // already says so
    const wasEmpty = !b.closest('.yn')?.querySelector('[aria-pressed="true"]');
    setOwner(key, v);
    Q.factAnswered(key, wasEmpty); // owner questions: the next empty line takes focus
    const rowId = `f-${safeId(key)}-${b.dataset.v}`;
    S.focusId = document.getElementById(rowId) || b.id === rowId ? rowId : b.id;
    renderAll();
    return;
  }
  if (act === 'undo') {
    const key = b.dataset.key;
    const { [key]: _gone, ...rest } = S.owner;
    S.owner = rest; delete S.hints[key];
    recompute();
    const k = kindOf(key, S.profile.attributes[key]?.value);
    S.focusId = k === 'bool' ? `f-${safeId(key)}-yes` : `f-${safeId(key)}`;
    renderAll();
    announce(`${factLabel(key)} is back to the looked-up value.`);
    return;
  }
  if (act === 'download-summary') {
    const st = document.getElementById('copy-summary-status');
    try {
      const url = URL.createObjectURL(new Blob([S.summaryText ?? ''], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = 'everyspace-summary.json'; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (st) st.textContent = 'Downloaded.';
    } catch { if (st) st.textContent = 'Could not download: select the text below instead.'; }
    return;
  }
  if (act === 'copy-summary') {
    const st = document.getElementById('copy-summary-status');
    navigator.clipboard?.writeText(S.summaryText ?? '').then(() => { if (st) st.textContent = 'Copied.'; }, () => { if (st) st.textContent = 'Could not copy: select the text below instead.'; });
    return;
  }
  if (act === 'edit-input') { S.editInput = { oppId: b.dataset.oid, key: b.dataset.key }; S.open.add(`as-${b.dataset.oid}`); S.open.add(`det-${b.dataset.oid}`); S.focusId = `ei-${safeId(b.dataset.oid)}-${b.dataset.key}`; renderAll(); return; }
  if (act === 'cancel-input') { const e = S.editInput; S.editInput = null; if (e) S.focusId = `ei-edit-${safeId(e.oppId)}-${e.key}`; renderAll(); return; }
  if (act === 'save-input') { saveInput(b.dataset.oid, b.dataset.key, b.dataset.field); return; }
  if (act === 'reset-input') {
    const ov = S.overrides[b.dataset.oid]; if (ov) { delete ov[b.dataset.key]; if (!Object.keys(ov).length) delete S.overrides[b.dataset.oid]; }
    S.focusId = `ei-edit-${safeId(b.dataset.oid)}-${b.dataset.key}`; renderAll();
  }
});

function parseInputRaw(key, raw) {
  const n = Number(String(raw).replace(/[,\s$%]/g, ''));
  if (String(raw).trim() === '' || !Number.isFinite(n) || n < 0) return { error: 'Enter a number that is zero or more.' };
  if (CENTS_KEYS.has(key)) return { value: Math.round(n * 100) }; // dollars typed by the owner -> integer cents
  if (RATE_KEYS.has(key)) return n > 100 ? { error: 'A percentage cannot be more than 100.' } : { value: n / 100 };
  return { value: n };
}
/** Show a rejected value next to the control as well as in the status line, so it is seen where the person is looking. */
function inlineError(el, msg) {
  if (!el) return;
  const host = el.closest('.edit-inline') ?? el.parentElement;
  host?.querySelector(':scope > .inline-err')?.remove();
  const p = document.createElement('p');
  p.className = 'inline-err'; p.setAttribute('role', 'alert'); p.textContent = msg;
  host?.append(p);
  el.setAttribute('aria-invalid', 'true');
}
function saveInput(oppId, key, fieldId) {
  const el = document.getElementById(fieldId);
  const r = parseInputRaw(key, el?.value ?? '');
  if (r.error) { announce(r.error, true); inlineError(el, r.error); el?.focus(); return; }
  S.dirty = true; S.overrides[oppId] = { ...(S.overrides[oppId] ?? {}), [key]: r.value };
  S.editInput = null; S.focusId = `ei-edit-${safeId(oppId)}-${key}`;
  renderAll();
}

document.addEventListener('keydown', (ev) => {
  const t = ev.target;
  if (!(t instanceof HTMLInputElement) || t.type === 'checkbox') return;
  if (t.id === 'unit-filter') { unitKey(ev); return; }
  if (t.dataset.fact) {
    if (ev.key === 'Enter') { ev.preventDefault(); applyFact(t, { keepFocus: true }); }
    else if (ev.key === 'Escape') {
      ev.preventDefault();
      t.value = shownText(t.dataset.fact, S.profile?.attributes[t.dataset.fact]);
      clearHint(t, t.dataset.fact);
      t.select();
    }
    return;
  }
  if (ev.key !== 'Enter') return;
  if (t.dataset.inputEdit) { ev.preventDefault(); const [oppId, key] = t.dataset.inputEdit.split('|'); saveInput(oppId, key, t.id); }
});
/** Keys in the unit filter: arrows move through the matches, Enter picks the highlighted one (or the only one), Escape clears. */
function unitKey(ev) {
  const m = unitMatches();
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    if (!m.length) return;
    unitUi.active = ev.key === 'ArrowDown' ? (unitUi.active + 1) % m.length : unitUi.active <= 0 ? m.length - 1 : unitUi.active - 1;
    paintUnitList();
  } else if (ev.key === 'Enter') {
    ev.preventDefault();
    const exact = m.filter((u) => norm(u.label) === norm(unitUi.q) || norm(u.unit) === norm(unitUi.q));
    if (unitUi.active >= 0 && m[unitUi.active]) chooseUnit(m[unitUi.active].unit);
    else if (m.length === 1) chooseUnit(m[0].unit);
    else if (exact.length === 1) chooseUnit(exact[0].unit);
    else if (m.length) { unitUi.active = 0; paintUnitList(); announce('Press Enter again to pick the highlighted home, or keep typing.'); }
  } else if (ev.key === 'Escape' && unitUi.q) { ev.preventDefault(); unitUi.q = ''; unitUi.active = -1; ev.target.value = ''; paintUnitList(); }
}
// Leaving a fact input applies it; wait one tick so the next focused control is known and keeps its focus.
document.addEventListener('focusout', (ev) => {
  const t = ev.target;
  if (!(t instanceof HTMLInputElement) || !t.dataset.fact) return;
  setTimeout(() => { if (document.body.contains(t)) applyFact(t, { keepFocus: false }); }, 0);
});
document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t instanceof HTMLInputElement && t.id === 'unit-filter') { unitUi.q = t.value; unitUi.active = -1; paintUnitList(); return; }
  if (t instanceof HTMLInputElement && t.dataset.fact && S.hints[t.dataset.fact]) clearHint(t, t.dataset.fact);
});

document.addEventListener('change', (ev) => {
  const t = ev.target;
  if (!(t instanceof HTMLElement)) return;
  if (t instanceof HTMLSelectElement && t.dataset.fact) {
    const key = t.dataset.fact;
    setTimeout(() => {
      if (t.value) { setOwner(key, t.value); if (document.activeElement === t || document.activeElement === document.body) S.focusId = t.id; renderAll(); }
    }, 0);
    return;
  }
  if (!t.dataset.change) return;
  const kind = t.dataset.change;
  // let focus settle on the next control (Tab) before the view is rebuilt
  setTimeout(() => {
    if (kind === 'investments') S.includeInvestments = t.checked;
    else if (kind === 'goal') S.goal = t.value;
    else if (kind === 'maxUpfront') {
      S.maxUpfront = t.value.trim().replace(/[,$\s]/g, '');
      const mu = Number(S.maxUpfront);
      if (S.maxUpfront !== '' && (!Number.isFinite(mu) || mu < 0)) { S.maxUpfront = ''; S.error = 'Enter the most you would spend as a number that is zero or more, or leave it empty for no limit. No limit is applied for now.'; }
    }
    else if (kind === 'noStrangers') S.noStrangers = t.checked;
    else if (kind === 'onlyKnown') S.onlyKnownRules = t.checked;
    else if (kind === 'residence') { S.residence = t.value === 'yes' || t.value === 'no' ? t.value : null; S.focusId = t.id; }
    else if (kind === 'rulePlace') { S.rulePlace = t.value; S.focusId = t.id; }
    else if (kind === 'feasAssume') {
      const v = Number(String(t.value).replace(/[,\s]/g, ''));
      if (String(t.value).trim() === '' || !Number.isFinite(v) || v < 0) { const { [t.dataset.key]: _x, ...rest } = S.feasAssume; S.feasAssume = rest; }
      else S.feasAssume = { ...S.feasAssume, [t.dataset.key]: v };
      S.focusId = t.id;
    }
    renderAll();
  }, 0);
});

// remember which <details> are open across re-renders
document.addEventListener('toggle', (ev) => {
  const d = ev.target;
  if (!(d instanceof HTMLDetailsElement) || !d.dataset.dk) return;
  if (d.open) S.open.add(d.dataset.dk); else S.open.delete(d.dataset.dk);
}, true);

// The property is not saved, so arriving at #earn (a reload, a bookmark) has no property to show: start on page 1.
try { if (location.hash === '#earn') history.replaceState(null, '', location.pathname + keptSearch(location.search)); } catch { /* ignore */ }
renderAll();
attachAddressSuggest(els.input, { coverage: (place) => placeInCoverage(place, { fetch: lookupFetch, now: nowIso(), timeoutMs: 4000 }) });

// Firefox can restore the previous address on reload even though the estimate has been cleared.
if (performance.getEntriesByType('navigation')[0]?.type === 'reload') {
  window.addEventListener('pageshow', () => {
    if (!S.address && S.phase === 'address') els.input.value = '';
  }, { once: true });
}

// An address submitted on the homepage arrives in the URL fragment (#address=...) or, without JavaScript there,
// the query (?address=...). Start the lookup once, as if the button had been pressed, then clear it from the address bar.
(function startFromUrl() {
  let addr = '', handParcel = null, linkError = null;
  /** @type {URLSearchParams|null} */
  let frag = null;
  try {
    frag = new URLSearchParams(location.hash.replace(/^#/, ''));
    addr = frag.get('address') || new URLSearchParams(location.search).get('address') || '';
    // who the link says the property is (core/url-switches.js linkIdentity, review #16): a Los Angeles County parcel number (10 digits,
    // dashes allowed, or the summary's property key lac-ain:<AIN>), the ownership scope and the unit, read from the query and the fragment
    // together. A malformed, repeated or contradictory value is refused with its reason and nothing from the link is used.
    const li = linkIdentity(location.search, location.hash);
    linkError = li.error;
    handParcel = li.parcel;
    S.nextScope = li.scope;
    S.nextUnit = li.unit ? CORE_PARCEL.cleanUnit(li.unit) : null;
  } catch { addr = ''; }
  addr = addr.trim().slice(0, MAX_ADDRESS);
  if (linkError) {
    // the address (if any) is put in the box, but nothing is looked up until the owner presses the button: never another property silently
    try { history.replaceState(null, '', location.pathname + keptSearch(location.search)); } catch { /* ignore */ }
    if (addr) els.input.value = addr;
    announce(`${linkError} Check the link, or type the address and press the button.`, true);
    els.input.focus();
    return;
  }
  if (!addr && handParcel) {
    // a parcel with no address: the parcel's own site address from the assessor record is shown and used; nothing else is assumed
    try { history.replaceState(null, '', location.pathname + keptSearch(location.search)); } catch { /* ignore */ }
    const run = S.run, boxed = els.input.value;
    resolveProperty({ parcel: handParcel }, { fetch: lookupFetch, now: nowIso(), timeoutMs: 8000 }).then((id) => {
      if (run !== S.run || els.input.value !== boxed) return; // the visitor typed an address meanwhile
      if (id.status !== 'matched') { announce(`${id.reason}`, true); els.input.focus(); return; }
      const a = displayAddress(id.property);
      els.input.value = a; S.nextParcel = handParcel; S.nextAddress = a;
      els.form.requestSubmit();
    }, () => announce('The parcel could not be opened just now. Type the address instead.', true));
    return;
  }
  if (!addr) return;
  // the address is read once and cleared; only the page switches stay (core/url-switches.js): never a number, never the address
  try { history.replaceState(null, '', location.pathname + keptSearch(location.search)); } catch { /* ignore */ }
  els.input.value = addr;
  S.nextParcel = handParcel; S.nextAddress = addr;
  // A suggestion chosen on the homepage carries its coordinates in the fragment, so this lookup need not find the address again.
  if (frag && frag.get('lat') !== null && frag.get('lng') !== null) {
    setPickedLocation({ text: addr, lat: Number(frag.get('lat')), lng: Number(frag.get('lng')), precision: frag.get('precision') ?? undefined, source: frag.get('source') ?? undefined });
  }
  els.form.requestSubmit();
})();

// ---------------------------------------------------------------------------------------------------------------
// What the satellite-map view (mounted in #lot-map, see index.html) needs from this page.
// ---------------------------------------------------------------------------------------------------------------
/** The current property profile (looked-up values with the owner's corrections applied), including `profile.geometry` when present; null before a property is shown. */
export function getProfile() { return S.profile; }
/**
 * Apply a batch of owner corrections `{[attributeKey]: value}` through the same path as typing into the list: the lines show
 * "Edited by you" (with Undo), page 2 recomputes, and nothing is stored. Values are stored as given (square feet for `_sqft`).
 * @param {Record<string, any>} batch
 */
export function applyOwnerCorrections(batch) {
  if (!S.profile || !batch || typeof batch !== 'object') return false;
  for (const [k, v] of Object.entries(batch)) if (v !== undefined && v !== null) setOwner(k, v);
  renderAll();
  return true;
}

/** Take owner corrections back off the list (as Undo does), for the map's "Reset outlines" and for lines its outlines produced. */
export function clearOwnerCorrections(keys) {
  let changed = false;
  for (const k of keys ?? []) if (k in S.owner) { const { [k]: _g, ...rest } = S.owner; S.owner = rest; delete S.hints[k]; changed = true; }
  if (changed) { S.hostEdit = true; S.awayEdit = true; recompute(); renderAll(); }
  return changed;
}
