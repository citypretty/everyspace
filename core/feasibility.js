// @ts-check
// Feasibility before price (docs/revenue-method.md "Feasibility"). For every option the estimator ranks, say plainly whether it can
// actually run on THIS property: is it allowed by the rules on file, does the property physically have what it needs (from the county
// records and the measured outlines, never assumed), which other options it cannot run with, which running costs are on file and which
// are assumed or missing, and whether any demand evidence exists. Only options that are allowed by a verified rule, physically fit and
// have a figure go into the realistic net; everything else is shown with the reason it was left out. Gross and net stay separate.
//
// Pure: no I/O, no clock, inputs never mutated. Used only behind the estimator's `?feasible=1` switch (core/url-switches.js), so the
// default page is unchanged until this is reviewed.
//
// What this does NOT do: it does not invent a price, an occupancy, a cost or a demand figure. The two size thresholds below are
// Everyspace planning ASSUMPTIONS (not rules, not market data), shown to the owner as assumptions and adjustable by them.

/** @typedef {import('./types.js').Opportunity} Opportunity */
/** @typedef {import('./types.js').OpportunityEstimate} OpportunityEstimate */
/** @typedef {import('./types.js').PropertyProfile} PropertyProfile */
/** @typedef {'allowed'|'not_allowed'|'not_on_file'} LegalStatus */
/** @typedef {'fits'|'does_not_fit'|'not_known'} PhysicalStatus */

/** The planning assumptions this module uses, with their defaults. Each is shown to the owner as an assumption and can be changed. */
export const FEASIBILITY_ASSUMPTIONS = Object.freeze({
  minYardSqft: Object.freeze({ value: 200, label: 'Open back yard a yard rental needs', unit: 'sq ft',
    source: 'Everyspace planning assumption (not a rule and not market data): change it if your use needs more or less room' }),
  minParkingSqft: Object.freeze({ value: 153, label: 'Driveway area one parked car needs', unit: 'sq ft',
    source: 'Everyspace planning assumption (not a rule): one stall of about 8.5 ft by 18 ft; change it if your driveway is laid out differently' }),
});

/** Uses that need open ground behind the house. */
const YARD_KEYS = new Set(['backyard', 'yard_campsite', 'garden_plot', 'beehive_site', 'pasture', 'sport_court']);
/** Uses that need a place to park. */
const PARKING_KEYS = new Set(['parking_spot', 'rv_parking', 'ev_charging']);

/** @param {PropertyProfile} profile @param {string} key */
function read(profile, key) {
  const a = profile?.attributes?.[key];
  if (!a || a.tag === 'unavailable' || a.value === null || a.value === undefined) return null;
  return a;
}
const num = (/** @type {any} */ a) => (a && typeof a.value === 'number' && Number.isFinite(a.value) ? a.value : null);
const tagWords = (/** @type {any} */ a) => (a?.tag === 'owner-confirmed' ? 'you said' : a?.tag === 'measured' ? 'county record' : a?.tag === 'estimated' ? 'estimated from the outlines' : 'on file');
const sq = (/** @type {number} */ n) => `${Math.round(n).toLocaleString('en-US')} sq ft`;

/**
 * How many homes the county records (or the owner) say are on this lot; null when not known.
 * @param {PropertyProfile} profile
 */
export function unitCount(profile) {
  const u = num(read(profile, 'units'));
  // a house with a second home that is its ADU (the record's two improvement records, flagged by core/identity-profile.js, or the owner
  // said so): one main home on the lot; the second home is the ADU option, never a second "apartment"
  if (u !== null && isHouseWithAdu(profile)) return 1;
  if (u !== null) return Math.floor(u);
  const t = read(profile, 'property_type')?.value;
  return t === 'single_family' ? 1 : null;
}
/** Two homes on the record, the lot is a house (single-family use) and its second home is an ADU (possible or confirmed). @param {PropertyProfile} profile */
export function isHouseWithAdu(profile) {
  const u = num(read(profile, 'units'));
  return u === 2 && read(profile, 'property_type')?.value === 'single_family' && read(profile, 'adu_present')?.value === true;
}
/**
 * Bedrooms of the main home: on a house with its ADU the record's total includes the ADU's (when both come from the record, the ADU's are
 * taken off); otherwise the bedrooms on file. Null when not known.
 * @param {PropertyProfile} profile
 */
export function mainHomeBedrooms(profile) {
  const b = read(profile, 'bedrooms');
  const n = num(b);
  if (n === null) return null;
  if (!isHouseWithAdu(profile) || b?.tag === 'owner-confirmed') return { beds: n, from: b?.tag === 'owner-confirmed' ? 'you said' : 'county record' };
  const ab = num(read(profile, 'adu_bedrooms'));
  return ab === null || ab > n ? null : { beds: n - ab, from: `county record: ${n} in all, less the second home's ${ab}` };
}
/** Two or more homes on the lot (a duplex, a fourplex, an apartment building). @param {PropertyProfile} profile */
export const isMultiUnit = (profile) => { const n = unitCount(profile); return n !== null ? n >= 2 : read(profile, 'property_type')?.value === 'multi_family'; };

/** The merged assumptions: defaults, then the owner's own values (finite, not negative). @param {Record<string, any>} [given] */
export function assumptionsWith(given = {}) {
  /** @type {Record<string, {value:number, label:string, unit:string, source:string, owner:boolean}>} */
  const out = {};
  for (const [k, d] of Object.entries(FEASIBILITY_ASSUMPTIONS)) {
    const v = given?.[k];
    const ok = typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1_000_000;
    out[k] = { value: ok ? v : d.value, label: d.label, unit: d.unit, source: ok ? 'Your number' : d.source, owner: ok };
  }
  return out;
}

/**
 * Does the property physically have what this option needs? Reads only what is on file; a feature that is not on file is 'not_known',
 * never assumed to exist. Multi-unit buildings: shared spaces and other units are not assumed to be the owner's to rent.
 * @param {Opportunity} o @param {PropertyProfile} profile @param {ReturnType<typeof assumptionsWith>} A
 * @returns {{status:PhysicalStatus, text:string, facts:string[]}}
 */
export function physicalFit(o, profile, A, { oneUnit = false } = {}) {
  const key = o.categoryKey;
  const n = unitCount(profile);
  const multi = isMultiUnit(profile);
  const facts = /** @type {string[]} */ ([]);
  const fact = (/** @type {string} */ label, /** @type {any} */ a, /** @type {string} */ shown) => { facts.push(`${label}: ${shown} (${tagWords(a)})`); };
  const unitsA = read(profile, 'units');
  if (unitsA) fact('Homes on the lot', unitsA, String(unitsA.value));
  const fit = (/** @type {string} */ text) => ({ status: /** @type {PhysicalStatus} */ ('fits'), text, facts });
  const no = (/** @type {string} */ text) => ({ status: /** @type {PhysicalStatus} */ ('does_not_fit'), text, facts });
  const unk = (/** @type {string} */ text) => ({ status: /** @type {PhysicalStatus} */ ('not_known'), text, facts });

  // The owner said they own ONE unit in a building: the building's records (units, bedrooms, yard, roof) are not theirs. Only what they
  // said about their own unit counts; the grounds, roof, pool and garage are shared and are not assumed to be theirs to rent.
  if (oneUnit) {
    const mine = (/** @type {string} */ k) => { const a = read(profile, k); return a && a.tag === 'owner-confirmed' ? a : null; };
    if (key === 'entire_home') return fit('Your own unit, rented as a whole (not the building).');
    if (key === 'private_room') {
      const b = mine('bedrooms');
      if (!b) return unk('The bedrooms in your own unit are not on file: say how many.');
      fact('Bedrooms in your unit', b, String(b.value));
      const beds = /** @type {number} */ (num(b));
      return beds >= 2 ? fit(`You said your unit has ${beds} bedrooms: one can be rented while another stays yours.`) : no(`You said your unit has ${beds} bedroom: there is no spare room to rent.`);
    }
    if (PARKING_KEYS.has(key)) {
      const s = mine('assigned_parking_spaces') ?? mine('parking_spaces');
      if (s) { fact('Parking spaces of your unit', s, String(s.value)); return /** @type {number} */ (num(s)) >= 1 ? fit(`You said ${s.value} parking space${s.value === 1 ? ' is' : 's are'} assigned to your unit.`) : no('You said no parking space is assigned to your unit.'); }
      return unk('Parking in a building is assigned or shared: say how many spaces are assigned to your unit.');
    }
    if (key === 'garage_storage') { const st = mine('storage_unit_present'); return st?.value === true ? fit('You said your unit comes with a storage unit.') : unk('A garage or storage space of your own is not on file.'); }
    if (YARD_KEYS.has(key) || key === 'pool' || key === 'rooftop_solar' || key === 'telecom_site') return no('Shared with the rest of the building: not yours alone to rent out.');
  }

  if (key === 'entire_home') {
    if (multi) return no(`This lot has ${n ?? 'several'} homes on it. "Entire home" does not apply: each unit is rented on its own, and units with tenants are not yours to rent out.`);
    if (n === 1) return fit(isHouseWithAdu(profile) ? 'One main home on the lot (the second home is the ADU option).' : 'One home on the lot.');
    return unk('How many homes are on the lot is not on file.');
  }
  if (key === 'apartment_unit') {
    const free = read(profile, 'units_available_to_rent');
    if (free && free.tag === 'owner-confirmed' && num(free) !== null && /** @type {number} */ (num(free)) >= 1) { fact('Units you said are free to rent', free, String(free.value)); return fit(`You said ${free.value} of the ${n ?? '?'} units are empty or yours to use.`); }
    return unk(`Units with tenants are not yours to rent out. Say how many of the ${n ?? ''} units are empty or yours to use; until then no unit is counted.`.replace('  ', ' '));
  }
  if (key === 'private_room') {
    const b = read(profile, 'bedrooms');
    if (b) fact('Bedrooms', b, String(b.value));
    if (multi) return unk(`The ${b ? `${b.value} bedrooms on file are` : 'bedrooms on file are'} for the whole building; the bedrooms in your own unit are not on file.`);
    const mh = isHouseWithAdu(profile) ? mainHomeBedrooms(profile) : null;
    if (isHouseWithAdu(profile)) { if (!mh) return unk('The bedrooms of the main home are not on file.'); facts.push(`Bedrooms in the main home: ${mh.beds} (${mh.from})`); }
    const beds = mh ? mh.beds : num(b);
    if (beds === null) return unk('The number of bedrooms is not on file.');
    if (beds >= 2) return fit(`${beds} bedrooms on file: one can be rented while another stays yours.`);
    return no(`Only ${beds} bedroom on file: there is no spare room to rent.`);
  }
  if (key === 'adu') {
    const a = read(profile, 'adu_present');
    if (a?.value === true && a.tag === 'estimated') {
      const sz = num(read(profile, 'adu_area_sqft'));
      facts.push(`Possible second home: ${sz ? sq(sz) : 'size not on file'} (county record; not confirmed as an ADU)`);
      return unk(`The county record lists a possible second home${sz ? ` of ${sq(sz)}` : ''}, but not whether it is a permitted ADU you can rent. Say yes to "Guest house or ADU" on the property page to count it.`);
    }
    if (a?.value === true) { fact('Guest house or ADU', a, 'yes'); return fit('A guest house or ADU is on file.'); }
    return unk('No guest house or ADU is on file.');
  }
  if (YARD_KEYS.has(key)) {
    const back = read(profile, 'usable_back_yard_sqft') ?? read(profile, 'back_yard_sqft');
    const total = read(profile, 'yard_area_sqft');
    if (back) fact('Back yard', back, sq(/** @type {number} */ (num(back))));
    else if (total) fact('Open ground (includes driveway and front yard)', total, sq(/** @type {number} */ (num(total))));
    if (multi && back?.tag !== 'owner-confirmed') return unk(`The yard of a ${n ?? 'multi'}-unit building is usually shared with the tenants; whether you may rent it out is not known.`);
    const area = num(back);
    if (area === null) return unk(total ? 'Only the total open ground (which includes the driveway and the front yard) is on file, not the back yard.' : 'No yard size is on file.');
    if (area >= A.minYardSqft.value) return fit(`Back yard about ${sq(area)}, at least the ${sq(A.minYardSqft.value)} assumed.`);
    return no(`Back yard about ${sq(area)}, less than the ${sq(A.minYardSqft.value)} assumed.`);
  }
  if (PARKING_KEYS.has(key)) {
    const spaces = read(profile, 'parking_spaces'), garage = read(profile, 'garage_present'), drive = read(profile, 'driveway_area_sqft');
    if (spaces) fact('Parking spaces', spaces, String(spaces.value));
    if (garage) fact('Garage', garage, garage.value ? 'yes' : 'no');
    if (drive) fact('Driveway', drive, sq(/** @type {number} */ (num(drive))));
    if (multi && spaces?.tag !== 'owner-confirmed') return unk(`In a ${n ?? 'multi'}-unit building the parking is usually assigned to tenants; say how many spaces are yours to rent.`);
    if (spaces && (spaces.tag === 'owner-confirmed' || spaces.tag === 'measured') && num(spaces) !== null) return /** @type {number} */ (num(spaces)) >= 1 ? fit(`${spaces.value} parking space${spaces.value === 1 ? '' : 's'} on file.`) : no('No parking space on file.');
    if (garage?.value === true) return fit('A garage is on file.');
    const d = num(drive);
    if (d !== null) return d >= A.minParkingSqft.value ? fit(`Driveway about ${sq(d)}, at least the ${sq(A.minParkingSqft.value)} one car is assumed to need.`) : no(`Driveway about ${sq(d)}, less than the ${sq(A.minParkingSqft.value)} one car is assumed to need.`);
    return unk('No driveway, garage or parking space is on file.');
  }
  if (key === 'garage_storage') {
    const g = read(profile, 'garage_present');
    if (g) fact('Garage', g, g.value ? 'yes' : 'no');
    if (multi && g?.tag !== 'owner-confirmed') return unk('In a multi-unit building the garage is usually the tenants\'; whether you may rent it is not known.');
    return g?.value === true ? fit('A garage is on file.') : unk('No garage is on file.');
  }
  if (key === 'pool') {
    const p = read(profile, 'pool_present');
    if (p) fact('Pool', p, p.value ? 'yes' : 'no');
    if (multi && p?.tag !== 'owner-confirmed') return unk('The pool of a multi-unit building is usually shared with the tenants; whether you may rent it is not known.');
    return p?.value === true ? fit('A pool is on file.') : unk('No pool is on file.');
  }
  if (key === 'rooftop_solar' || key === 'telecom_site') {
    const r = read(profile, 'roof_area_sqft') ?? read(profile, 'building_footprint_sqft');
    if (r) fact('Roof (or building outline)', r, sq(/** @type {number} */ (num(r))));
    return r ? fit('A roof is on file.') : unk('No roof size is on file.');
  }
  // the owner told us this space exists (owner-only categories): it fits as far as anything on file can say
  const owned = (o.evidence ?? []).some((k) => read(profile, k)?.tag === 'owner-confirmed');
  return owned ? fit('You said this is there.') : unk('Nothing on file shows this is there.');
}

/**
 * The legal status of one ranked row in three plain states. 'allowed' only when a verified local rule was applied to the figure and
 * allows it (with or without limits); a rule that does not reach this use, an unverified rule, or no rules for the place is 'not_on_file'.
 * @param {any} row a ranking row of core/legal-income.js (with rulesApplied) @returns {{status:LegalStatus, text:string}}
 */
export function legalStatus(row, place = null) {
  if (!row) return { status: 'not_on_file', text: 'Rules not on file' };
  if (row.status === 'not_permitted' || row.rules === 'not_permitted') return { status: 'not_allowed', text: row.notPermitted?.reason ?? 'Not permitted by the verified rules on file' };
  if (row.rulesApplied && (row.rules === 'allowed' || row.rules === 'allowed_with_limits')) return { status: 'allowed', text: row.rules === 'allowed_with_limits' ? 'Allowed with the verified limits shown' : 'Allowed under the verified rules on file' };
  const why = row.uncheckedReason === 'long_stay' ? 'Rules for stays over 30 days and leases are not on file'
    : row.uncheckedReason === 'no_rule_on_file' ? 'No local rule on file covers this use'
      : row.rules === 'not_verified' ? 'The local rule text is not verified yet'
        : place ? `Rules for ${place} are not on file` : 'No verified local rules for this place are on file';
  return { status: 'not_on_file', text: why };
}

/** The place whose rules apply, by name, from the looked-up jurisdiction; null when not known. @param {PropertyProfile} profile */
export function placeName(profile) {
  const j = read(profile, 'jurisdiction')?.value;
  if (!j) return null;
  if (j.unincorporated === true) return 'unincorporated Los Angeles County';
  return typeof j.city === 'string' && j.city ? `the City of ${j.city}` : null;
}

/**
 * Running costs: which are on file (a verified rule or the owner's own number), which are assumed (a planning default), and which
 * are not on file at all (and so are NOT taken off the net).
 * @param {OpportunityEstimate|undefined} e
 */
export function costsOf(e) {
  const out = { onFile: /** @type {string[]} */ ([]), assumed: /** @type {string[]} */ ([]), notIncluded: /** @type {string[]} */ ([]) };
  const inp = /** @type {any} */ (e?.inputs);
  if (!inp) return out;
  const pct = (/** @type {number} */ x) => `${Number((x * 100).toFixed(2))}%`;
  const fee = inp.platformFeeRate;
  if (fee?.tag === 'owner-confirmed') out.onFile.push(`Listing-site fee ${pct(fee.value)} (your number)`);
  else if (fee?.tag === 'measured') out.onFile.push(`Listing-site fee ${pct(fee.value)} (${fee.source})`);
  else if (fee?.tag === 'estimated') out.assumed.push(`Listing-site fee ${pct(fee.value)} (unverified planning default)`);
  else out.notIncluded.push('Listing-site fee: none on file, none taken off');
  for (const [k, w] of /** @type {const} */ ([['taxRate', 'Occupancy tax'], ['permitCentsPerYear', 'Permit or registration fee']])) {
    const s = inp[k];
    if (s && s.tag !== 'unavailable') out.onFile.push(`${w} (${s.tag === 'owner-confirmed' ? 'your number' : s.source ?? 'verified rule'})`);
  }
  for (const [k, w] of /** @type {const} */ ([['cleaningCentsPerBooking', 'Cleaning'], ['utilitiesCentsPerMonth', 'Extra utilities'], ['insuranceCentsPerMonth', 'Extra insurance'], ['upfrontCents', 'Start-up cost']])) {
    const s = inp[k];
    if (s?.tag === 'owner-confirmed') out.onFile.push(`${w} (your number)`);
    else if (s?.tag === 'estimated' || s?.tag === 'measured') out.assumed.push(k === 'upfrontCents' && s.value === 0 ? 'Start-up cost $0: the space is assumed usable as it is (planning default)' : `${w} (planning default)`);
    else out.notIncluded.push(`${w}: not on file, not taken off`);
  }
  return out;
}

/**
 * The assumptions behind one option's figure that the owner can change (price, how often it is rented, the listing-site fee).
 * @param {OpportunityEstimate|undefined} e
 * @returns {Array<{key:string, label:string, value:number, unit:string, assumed:boolean, source:string}>}
 */
export function figureAssumptions(e) {
  const inp = /** @type {any} */ (e?.inputs);
  if (!inp) return [];
  const rows = [];
  for (const [key, label] of /** @type {const} */ ([['priceCents', 'Price'], ['unitsPerMonth', 'Rented per month (occupancy)'], ['platformFeeRate', 'Listing-site fee']])) {
    const s = inp[key];
    if (!s || s.tag === 'unavailable' || typeof s.value !== 'number') continue;
    rows.push({ key, label, value: s.value, unit: s.unit ?? '', assumed: s.tag !== 'owner-confirmed' && s.tag !== 'measured', source: s.tag === 'owner-confirmed' ? 'Your number' : String(s.method ?? s.source ?? 'planning default') });
  }
  return rows;
}

/**
 * One assessment per option of a legal case (core/legal-income.js legalCase + its ranking).
 * @param {{opps:Opportunity[], estimates:Record<string, OpportunityEstimate>, ranking:any[]}} c
 * @param {PropertyProfile} profile
 * @param {{assumptions?:Record<string, any>, demand?:Record<string, {text:string}>, held?:Opportunity[]}} [opts] demand: evidence per category key, when
 *   the caller has any (a 30+ day stay reads key '<category>:mid'); priceFor: the sourced price of an option, if any; held: options waiting for one owner answer (a building's units), listed as not known with that reason
 */
export function assessOptions(c, profile, { assumptions = {}, demand = {}, held = [], priceFor = null, benchmarkFor = null, oneUnit = false } = {}) {
  const A = assumptionsWith(assumptions);
  const byRow = new Map(c.ranking.map((r) => [r.id, r]));
  const labels = new Map(c.opps.map((o) => [o.id, o.label]));
  const baseOf = (/** @type {Opportunity} */ o) => c.opps.find((x) => x.id === (o.baseId ?? o.id)) ?? o;
  const heldRows = held.filter((o) => !c.opps.some((x) => x.id === o.id)).map((o) => {
    const physical = physicalFit(o, profile, A, { oneUnit });
    return { id: o.id, label: o.label, categoryKey: o.categoryKey, stay: null, feasible: 'unknown', excludedBecause: [`Not known: ${physical.text}`],
      legal: legalStatus(null), physical, conflicts: [], costs: costsOf(undefined), demand: { status: 'none', text: 'No demand or occupancy data on file.' }, figure: null, confidence: 'low', assumptions: [] };
  });
  return [...heldRows, ...c.opps.map((o) => {
    const e = c.estimates[o.id];
    const row = byRow.get(o.id);
    const legal = legalStatus(row, placeName(profile));
    const physical = physicalFit(baseOf(o), profile, A, { oneUnit });
    const sc = e?.available ? e.scenarios : null;
    const figure = sc ? { grossLo: sc.conservative.grossCentsPerYear, grossHi: sc.optimistic.grossCentsPerYear, netLo: sc.conservative.noiCentsPerYear, netHi: sc.optimistic.noiCentsPerYear } : null;
    // two markets: short-stay listings are evidence only for the nightly option, monthly-stay listings (30+ night minimum) only for the
    // 30+ day stay; nothing on file speaks for a 12-month lease
    const d = o.stay === 'lease' ? null : o.stay === 'mid' ? demand[`${o.categoryKey}:mid`] ?? null : demand[o.categoryKey] ?? demand[o.id];
    // a sourced price in use (not replaced by the owner's own number): its middle half is the price uncertainty, and gross scales with price
    const sp = priceFor ? priceFor(o) : null;
    const priceIn = /** @type {any} */ (e?.inputs)?.priceCents;
    const sourced = sp && priceIn && priceIn.tag !== 'owner-confirmed' && priceIn.value === sp.priceCents.value ? sp : null;
    if (figure && sourced && sourced.priceCents.value > 0) {
      const k = (/** @type {number} */ c) => c / sourced.priceCents.value;
      // kind: 'listed' (listed asking prices), 'area-rent' (an area-level rent such as HUD's), 'commercial' (a commercial comparison);
      // a source that publishes no spread has no range (never made up)
      const base = { kind: sourced.kind ?? 'listed', sourceUrl: sourced.sourceUrl ?? 'https://insideairbnb.com/get-the-data/', source: sourced.priceCents.source, priceCents: sourced.priceCents.value,
        adjustments: sourced.adjustments, caveats: sourced.caveats, ...(sourced.rangeLabel ? { rangeLabel: sourced.rangeLabel } : {}),
        // 'neighbourhood' or 'area' (an area-wide LISTING cell, never another source): the page says when an area-wide listing price
        // carries most of a figure
        ...(sourced.level && !sourced.kind ? { level: sourced.level } : {}) };
      // price uncertainty is shown at the BASELINE volume, scaled by price alone: the scenario price and volume multipliers are not applied
      // on top (review #14). grossAtPrice is the gross at exactly the source's figure.
      const atPrice = sc?.baseline?.grossCentsPerYear ?? null;
      figure.priceRange = sourced.range && atPrice !== null
        ? { ...base, ...sourced.range, grossAtPrice: atPrice, grossAtLowPrice: Math.round(atPrice * k(sourced.range.loCents)), grossAtHighPrice: Math.round(atPrice * k(sourced.range.hiCents)) }
        : { ...base, loCents: null, hiCents: null, unit: o.unit, grossAtLowPrice: null, grossAtHighPrice: null, grossAtPrice: atPrice,
          // a ceiling the source sets (a commercial benchmark): every gross shown is at or below it
          ...(typeof sourced.maxGrossCentsPerYear === 'number' ? { benchmarkGrossCentsPerYear: sourced.maxGrossCentsPerYear, benchmarkLabel: sourced.benchmarkLabel ?? null } : {}) };
    }
    // a benchmark the option is NOT priced from (HUD's area gross rent for a lease, review #15): shown beside it, labelled, never a figure
    const bm = !sourced && benchmarkFor ? benchmarkFor(o) : null;
    const benchmark = bm && bm.priceCents ? { kind: bm.kind ?? 'area-rent', source: bm.priceCents.source, sourceUrl: bm.sourceUrl, monthlyCents: bm.priceCents.value, per: o.unit,
      label: `Benchmark only, not used as this option's price: an area-level gross rent (rent plus utilities a tenant pays), not a prediction for this home and not your net income.${bm.about ? ` ${bm.about}` : ''}`,
      adjustments: bm.adjustments ?? [], caveats: bm.caveats ?? [], ...(bm.place ? { place: bm.place } : {}) } : null;
    const reasons = [];
    if (legal.status !== 'allowed') reasons.push(legal.status === 'not_allowed' ? `Not allowed: ${legal.text}` : `Rules not on file: ${legal.text}`);
    if (physical.status !== 'fits') reasons.push(physical.status === 'does_not_fit' ? `Does not fit: ${physical.text}` : `Not known: ${physical.text}`);
    if (!figure && legal.status !== 'not_allowed') reasons.push(row?.notAvailable ? `No figure: ${row.notAvailable}` : benchmark ? 'No figure yet: needs your rent (the area rent beside it is a benchmark only)' : 'No figure yet: needs your price or rent');
    const feasible = legal.status === 'allowed' && physical.status === 'fits' && figure ? 'yes'
      : legal.status === 'not_allowed' || physical.status === 'does_not_fit' ? 'no' : 'unknown';
    return {
      id: o.id, label: o.label, categoryKey: o.categoryKey, stay: o.stay ?? null, feasible, excludedBecause: feasible === 'yes' ? [] : reasons,
      legal, physical,
      conflicts: (o.conflictsWith ?? []).filter((x) => labels.has(x)).map((x) => ({ id: x, label: /** @type {string} */ (labels.get(x)) })),
      costs: costsOf(e),
      demand: d ? { status: 'proxy', text: d.text } : { status: 'none', text: 'No demand or occupancy data on file: how often it is rented is an assumption.' },
      figure, ...(benchmark ? { benchmark } : {}), confidence: e?.confidenceLabel ?? 'low', assumptions: figureAssumptions(e),
    };
  })];
}

/** The ids that may go into the realistic net: feasible 'yes'. @param {ReturnType<typeof assessOptions>} list */
export const feasibleIds = (list) => list.filter((a) => a.feasible === 'yes').map((a) => a.id);
