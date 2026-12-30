// @ts-check
// "Your spaces": from a looked-up property (public records and outlines) to the list of spaces it can rent, what each could make a month,
// the best set that can run at the same time, and what to add. Pure: no network, no clock. The owner answers nothing up front; every
// assumption is one of ANSWERS and can be changed with one tap. A use with no sourced price carries `monthly: null`, never a stand-in.
import { distanceM, localProjection } from './geometry.js';
import { NOT_CHECKED, NO_POOL_PERMIT, POOL_ASKS } from './provenance.js';
import { possibleSecondDwelling, secondDwellingOnRecord, SECOND_DWELLING_IS } from './identity-profile.js';
import { ASSUMED_BEDROOMS, houseBedrooms, buildingRecords, recordedHomes, BEDS_NOT_PER_HOME } from './house-bedrooms.js';
import { PARCEL_SERVICE } from './property-identity.js';
import { lotLayout, CAR_LENGTH_M, MAX_ADU_SQFT } from './space-layout.js';
import { PARKING_MONTHLY, PARKING_SOURCES, RENT_RULES, ADD_COSTS, ADU_LAW, BENCHMARKS, HOME_SHARING } from './data/space-prices.js';
import { PUBLIC_STORAGE_LA_2025, storageMarketOf } from './commercial-prices.js';

const HOMES = ['single_family', 'multi_family', 'condo'];
/**
 * The only recorded use codes that say "a home is here", by county FIPS and the first two characters of the code. Los Angeles County: the
 * Assessor's own table, read whole on 2026-12-27 as UseCode / UseType / UseDescription of the published parcel layer
 * (https://public.gis.lacounty.gov/public/rest/services/LACounty_Cache/LACounty_Parcel/MapServer/0). Its other "Residential" groups stay out:
 * 07 Mobile Homes (the record can be the home without the land), 08 Rooming Houses, 09 Mobile Home Parks. A code not listed here, a county
 * not listed here, or no code at all does not say it is a home, whatever else is on the record.
 */
export const HOME_USE_CODES = Object.freeze({ '06037': Object.freeze({ '01': 'Single', '02': 'Two Units', '03': 'Three Units (Any Combination)', '04': 'Four Units (Any Combination)', '05': 'Five or more apartments' }) });
export const APARTMENTS = '05';
/**
 * The one question every property goes through: does its record, or the owner, say it is a home? A code ending in V is vacant land. An owner's
 * property type is no answer here: the page also writes it when they only say "the whole property" or "one unit".
 * @param {any} at @param {boolean|null} [said] ANSWERS.isHome: the card's own "It is a home" answer, the only one that counts
 */
export function isHomeOnRecord(at, said = null) {
  if (said !== null) return said;
  if (!HOMES.includes(val(at, 'property_type'))) return false;
  const code = String(val(at, 'use_code') ?? '').trim().toUpperCase(), list = /** @type {Record<string, any>} */ (HOME_USE_CODES)[val(at, 'jurisdiction')?.countyFips];
  return Boolean(list && /^\d{2}[0-9A-Z]{1,2}$/.test(code) && !code.endsWith('V') && Object.hasOwn(list, code.slice(0, 2)));
}
export const NO_PRICE = 'Price not available yet';
/** Why furnished stays have no figure. */
export const NO_FURNISHED = 'no current public record of furnished rents was found';
/** What is assumed until the owner taps something else. null = decided from the property. */
export const ANSWERS = Object.freeze({ liveHere: null, bedrooms: null, bedroomsUsed: 1, garage: null, pool: null, driveway: null, basement: false, attic: false, backBuilding: 'garage', isHome: null, use: /** @type {Record<string,string>} */ ({}) });
export const ASSUMED_PER_UNIT = 1; // each home of a building with no bedroom count: the low end, tagged as assumed
export { ASSUMED_BEDROOMS };
export const MAX_HOMES = 4; // EverySpace covers homes and buildings up to this size; a bigger one gets one home's rent and no building total
export const PARKING_MAX_KM = 12;
export const STORAGE_UNIT_SQFT = 200; // one 10 x 20 ft unit: the operator's rent is an average over ordinary unit sizes, so a bigger garage is not scaled up
const BIG_SQFT = 700, MIN_ADU_SQFT = 220, STUDIO_MAX_SQFT = 450, SHED_SQFT = 120, STALL_SQFT = 162;
const round10 = (/** @type {number} */ n) => Math.round(n / 10) * 10;
const val = (/** @type {any} */ at, /** @type {string} */ k) => { const a = at?.[k]; return a && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined ? a.value : null; };
const num = (/** @type {any} */ at, /** @type {string} */ k) => { const v = val(at, k); return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null; };

/**
 * Which property the owner's answers belong to: the address asked about, and its parcel once known. Null when there is neither, and then no
 * answer is kept. `kept` is false for another address or another parcel; a parcel number that only arrives later is still the same property,
 * and so is the same address looked up again before its parcel is back: the parcel known before is kept to compare with.
 * @param {{address:string, parcel:string}|null} before @param {{address?:any, parcel?:any}} now
 * @returns {null|{address:string, parcel:string, kept:boolean}}
 */
export function propertyKey(before, now) {
  const address = String(now.address ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(), parcel = String(now.parcel ?? '').replace(/[^0-9a-z]/gi, '');
  if (!address && !parcel) return null;
  const same = Boolean(before) && before?.address === address, known = parcel || (same && address ? before?.parcel ?? '' : '');
  return { address, parcel: known, kept: same && (before?.parcel === known || !before?.parcel) };
}

/** Rent of a home with this many bedrooms (HUD, by ZIP). @param {any} rents @param {number} beds */
export function homeRent(rents, beds) {
  if (!rents?.ok || !(beds >= 0)) return null;
  const n = Math.round(beds), base = rents.byBeds[Math.min(n, 4)];
  const extra = Math.max(0, n - 4);
  return { monthly: Math.round(base * (1 + RENT_RULES.over4.factor * extra)), sources: [{ text: `${rents.source}, ${n === 0 ? 'studio' : `${n} bedroom${n > 1 ? 's' : ''}`}, utilities included`, url: rents.url }, ...(extra ? [RENT_RULES.over4] : [])] };
}
/** One bedroom of an n-bedroom home: the lower of its share of the home's rent and a one-bedroom's rent (24 CFR 982.617). @param {any} rents @param {number} beds */
export function roomRent(rents, beds) {
  const whole = homeRent(rents, beds), one = homeRent(rents, 1);
  if (!whole || !one || beds < 2) return null;
  return { monthly: Math.round(Math.min(whole.monthly / Math.round(beds), one.monthly)), sources: [...whole.sources, RENT_RULES.room] };
}
/**
 * The one parking price, for parking there today and for parking to add: published monthly rates of the three nearest public garages that are
 * open to the general public (none that is proposed or for businesses only). A rate whose effective date is not confirmed is used only
 * when no other such rate is in reach; otherwise the nearest one is listed and left out of the figure. `used`: how many sources, from the
 * first, make the figure. `from`: every publisher and date behind the figure. `unconfirmed`: the figure rests on a rate whose effective date is
 * not confirmed. Null when no usable rate is in reach.
 * @param {{lat:number,lng:number}|null} pt
 */
export function parkingRate(pt) {
  if (!pt) return null;
  const source = (/** @type {string} */ id) => /** @type {any} */ (PARKING_SOURCES)[id];
  const inReach = PARKING_MONTHLY.filter((r) => !source(r[0]).limited).map((r) => ({ r, s: source(r[0]), km: distanceM(pt, { lat: r[3], lng: r[4] }) / 1000 })).filter((x) => x.km <= PARKING_MAX_KM).sort((a, b) => a.km - b.km);
  const confirmed = inReach.filter((x) => !x.s.unconfirmed), near = (confirmed.length ? confirmed : inReach).slice(0, 3);
  if (!near.length) return null;
  const unused = confirmed.length ? inReach.filter((x) => x.s.unconfirmed).slice(0, 1) : [];
  const p = near.map((x) => x.r[5]).sort((a, b) => a - b), NOT_CONFIRMED = 'effective date not confirmed';
  const dated = (/** @type {any} */ x) => `${x.s.publisher}, ${x.s.dated}${x.s.unconfirmed ? `, ${NOT_CONFIRMED}` : ''}`;
  const line = (/** @type {any} */ x, /** @type {string} */ after = '') => ({ text: `${x.r[1]}, ${x.r[2]}: $${x.r[5]} a month, ${x.km.toFixed(1)} km away (${dated(x)})${after}`, url: x.s.url });
  return { monthly: p[p.length >> 1], low: p[0], high: p[p.length - 1], nearestKm: near[0].km, from: [...new Set(near.map(dated))].join('; '), unconfirmed: near.some((x) => Boolean(x.s.unconfirmed)), used: near.length, sources: [...near.map((x) => line(x)), ...unused.map((x) => line(x, '; not used in the figure'))] };
}
/** @param {number} sqft @param {boolean} inLa @param {ReturnType<typeof storageMarketOf>} [other] the operator's market for a parcel verified to be in a listed county elsewhere */
export function storageRate(sqft, inLa, other = null) {
  if (!(inLa || other) || !(sqft > 0)) return null;
  const S = inLa || !other ? PUBLIC_STORAGE_LA_2025 : other.row, whose = inLa || !other ? 'Public Storage, Los Angeles, 2025:' : `${other.about}.`, a = Math.min(Math.round(sqft), STORAGE_UNIT_SQFT);
  return { monthly: Math.round((S.realizedRentPerAvailableSqftYear / 12) * a), sources: [{ text: `${whose} $${S.realizedRentPerAvailableSqftYear} a year per sq ft, empty units counted, for ${a} sq ft. A staffed storage site; a home garage may bring less`, url: S.sourceUrl }] };
}
const times = (/** @type {any} */ p, /** @type {number} */ n) => (p && n > 0 ? { ...p, monthly: p.monthly * n, ...(p.low ? { low: p.low * n, high: p.high * n } : {}), each: p.monthly, count: n } : null);
const dollars = (/** @type {number} */ n) => `$${n.toLocaleString('en-US')}`;
/** What is said of a home priced without any bedroom count for its building. */
const BEDS_ASSUMED = 'bedrooms assumed \u2014 not on record for this building';
/**
 * Each home on the lot with its own rent: by its own count where its building holds one home, by that building's own average where it holds
 * more, and by ASSUMED_PER_UNIT where the building has no count. Never by another building's bedrooms. `name`: "3-bedroom", or the building
 * when the count is not that home's own (`beds` null). Null when no building has a bedroom count.
 * @param {any} at @param {any} rents
 */
function homesOnRecord(at, rents) {
  const homes = recordedHomes(at);
  if (!homes.some((h) => h.record.beds > 0)) return null;
  return homes.map(({ building, beds, record: r }) => {
    const average = beds === null && r.beds > 0, assumed = beds === null && !average;
    const p = homeRent(rents, beds ?? (average ? Math.min(4, Math.round(r.beds / r.units)) : ASSUMED_PER_UNIT)), n = (/** @type {number} */ v, /** @type {string} */ w) => `${v.toLocaleString('en-US')} ${w}${v === 1 ? '' : 's'}`;
    const line = `Assessor record of building ${building}: ${[n(r.units, 'home'), r.beds ? n(r.beds, 'bedroom') : 'no bedroom count', r.sqft ? `${r.sqft.toLocaleString('en-US')} sq ft` : '', r.year ? `built ${r.year}` : ''].filter(Boolean).join(', ')}${beds === null ? `; ${BEDS_NOT_PER_HOME}` : ''}`;
    const where = `Building ${building}${r.sqft ? ` \u2014 ${r.sqft.toLocaleString('en-US')} sq ft` : ''}`;
    return { building, beds, where, name: beds === null ? `home in ${where}` : `${beds}-bedroom`,
      said: average ? `this building's average (${n(r.beds, 'bedroom')} across ${n(r.units, 'home')} on record)` : assumed ? BEDS_ASSUMED : '',
      tag: assumed ? BEDS_ASSUMED : average && r.beds % r.units ? 'bedrooms averaged' : null,
      monthly: p?.monthly ?? null, sources: p ? [...p.sources, { text: `${line} (${PARCEL_SERVICE.credit})`, url: PARCEL_SERVICE.url }] : [] };
  });
}
/** The homes of one name together, in the order of the record. @param {any[]} homes @returns {Array<any & {count:number}>} */
const byName = (homes) => [...new Set(homes.map((h) => h.name))].map((name) => { const same = homes.filter((h) => h.name === name); return { ...same[0], count: same.length }; });
/** What each home rents for, in words. @param {any[]} homes */
const homesText = (homes) => byName(homes).map((h, _, all) => {
  const $ = h.monthly === null ? '' : ` ${dollars(h.monthly)}${h.count > 1 ? ' each' : ''}`;
  return h.beds === null ? `${h.count > 1 ? `${h.count} homes` : '1 home'} in ${h.where}${$}, ${h.said}` : `${h.count > 1 && all.length > 1 ? `${h.count} homes, ` : ''}${h.name}${$}`;
}).join('; ');
/** The rent of several homes together. @param {any[]} homes */
function rentOf(homes) {
  if (!homes.length || homes.some((h) => h.monthly === null)) return null;
  const same = homes.every((h) => h.monthly === homes[0].monthly), seen = new Set();
  return { monthly: homes.reduce((t, h) => t + h.monthly, 0), each: same ? homes[0].monthly : null, count: homes.length, sources: homes.flatMap((h) => h.sources).filter((s) => !seen.has(s.text) && seen.add(s.text)) };
}

/** @param {string} id @param {string} label @param {any} price @param {any} [more] */
const use = (id, label, price, more = {}) => ({ id, label, monthly: price?.monthly ?? null, low: price?.low ?? null, high: price?.high ?? null, each: price?.each ?? null, count: price?.count ?? null, from: price?.from ?? null, unconfirmed: Boolean(price?.unconfirmed), sources: price?.sources ?? [], ...more });

/** A space there today that adds nothing to the total because a rent for it is not on file; a published comparison (`bench`) is not a rent. One the host has only by moving out is not counted here. @param {any} s */
const isUnpriced = (s) => !s.onlyIfAway && !s.notCounted && !s.uses.some((/** @type {any} */ u) => u.monthly > 0) && s.uses.some((/** @type {any} */ u) => u.monthly === null && !u.barred);
/** What a total leaves out for want of a price, to stand wherever that total does. @param {string[]} names */
export const notIncluded = (names) => (names.length ? `Not included: ${names.join(', ')} — ${NO_PRICE.charAt(0).toLowerCase()}${NO_PRICE.slice(1)}` : '');

/** Does a mapped alley run along the lot, away from its street edge? Then a back garage does not need the driveway. @param {any} geo */
export function alleyBehind(geo) {
  const ring = geo?.parcel?.coordinates?.[0], fe = geo?.frontEdge?.coordinates;
  if (geo?.parcel?.type !== 'Polygon' || !ring || !fe) return false;
  const pr = localProjection({ lng: ring[0][0], lat: ring[0][1] }), front = [(fe[0][0] + fe[fe.length - 1][0]) / 2, (fe[0][1] + fe[fe.length - 1][1]) / 2];
  const F = pr.toXY(front), back = ring.map(pr.toXY).sort((/** @type {number[]} */ a, /** @type {number[]} */ b) => Math.hypot(b[0] - F[0], b[1] - F[1]) - Math.hypot(a[0] - F[0], a[1] - F[1])).slice(0, 2);
  const B = [(back[0][0] + back[1][0]) / 2, (back[0][1] + back[1][1]) / 2];
  return (geo.streets ?? []).filter((/** @type {any} */ s) => /^alley$/i.test(String(s.name ?? s.class ?? ''))).some((/** @type {any} */ s) => {
    const c = (s.geometry?.coordinates ?? []).map(pr.toXY);
    for (let i = 1; i < c.length; i++) {
      const dx = c[i][0] - c[i - 1][0], dy = c[i][1] - c[i - 1][1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((B[0] - c[i - 1][0]) * dx + (B[1] - c[i - 1][1]) * dy) / L)) : 0;
      if (Math.hypot(B[0] - c[i - 1][0] - t * dx, B[1] - c[i - 1][1] - t * dy) <= 8) return true;
    }
    return false;
  });
}

/**
 * @param {{profile:any, geometry:any, rents:any, city?:any, answers?:any, askHome?:boolean}} input
 *   profile: attribute map of core/profile.js; geometry: the lookup's outlines; rents: zipRents(); city: laCityFacts() or null ({permitsFailed:true} = they could not be read)
 *   askHome: ask "is it a home?" even when the map says house. The result's `takenAs` is there only when the map answered it
 */
export function buildSpaces(input) {
  const map = houseByMap(input);
  return map ? { ...workOut({ ...input, answers: { ...input.answers, isHome: true } }), takenAs: map } : workOut(input);
}

/**
 * The map's own word that the main building is a house (`houseOnMap` in core/building-kind.js, kept on the lookup's outlines), read as a yes to
 * "is it a home?" until the owner answers. Outside Los Angeles County only, where no list of use codes is read; never against a record that
 * says something else, and never read as a no. @param {any} input
 */
function houseByMap({ profile, geometry, answers, askHome }) {
  const at = profile?.attributes ?? {}, fips = val(at, 'jurisdiction')?.countyFips, rec = val(at, 'property_type'), map = geometry?.mapHouse;
  if (askHome || (answers?.isHome ?? null) !== null || !fips || fips === '06037' || geometry?.shared || (rec && rec !== 'single_family')) return null;
  return map?.kind === 'house' && map.source ? { source: String(map.source) } : null;
}

/** @param {any} input what buildSpaces takes */
function workOut(input) {
  const at = input.profile?.attributes ?? {}, ans = { ...ANSWERS, ...(input.answers ?? {}) }, rents = input.rents, city = input.city ?? null;
  const jur = val(at, 'jurisdiction') ?? {}, inLa = jur.countyFips === '06037', inCa = jur.state === 'CA', market = inLa ? null : storageMarketOf(input.profile);
  const loc = val(at, 'location');
  const rec = val(at, 'property_type'), kind = ans.isHome === true && !HOMES.includes(rec) ? 'single_family' : rec, condo = kind === 'condo', land = kind === 'land';
  const recUnits = num(at, 'units'), apartments = kind === 'multi_family' && !recUnits && inLa && String(val(at, 'use_code') ?? '').startsWith(APARTMENTS);
  const onLot = condo ? 1 : Math.max(1, Math.round(recUnits ?? (apartments ? MAX_HOMES + 1 : kind === 'multi_family' ? 2 : 1)));
  const geo = condo ? null : input.geometry;
  const lay = geo?.shared ? null : lotLayout(geo ?? {});
  const main = lay && lay.mainIndex >= 0 ? lay.buildings[lay.mainIndex] : null;
  const filed = condo || land ? null : city?.aduPermit ?? null;
  const permit = filed?.built ? filed : null; // only a finished one is a home today; an issued permit changes nothing but the note
  // the possible second home of the county's figures is an estimate. Unconfirmed it is shown, and nothing else changes: the total does not count
  // it. A finished ADU permit is priced from its own facts and the outlines, never from the estimate. With no such permit, once the owner says
  // there is one and a building of about its size (or none at all) is on the map, it is a space of its own, and the main home's figures are the
  // record's totals less its own; a house whose two homes are the house and it is one house here, still two on the lot (`facts.units`). When no
  // building is of about its size, the homes stay as the record lists them
  const maybe = condo || land || onLot > 2 ? null : possibleSecondDwelling(at), possible = maybe && maybe.sqft >= MIN_ADU_SQFT ? maybe : null;
  const backs = main ? lay.buildings.filter((/** @type {any} */ b, /** @type {number} */ i) => i !== lay.mainIndex && b.areaSqft >= 160) : [];
  const near = (/** @type {number} */ a, /** @type {number} */ b) => Math.max(a, b) <= 2 * Math.min(a, b);
  const sizeFits = Boolean(possible && (possible.sqftSaid || !backs.length || backs.some((/** @type {any} */ b) => near(b.areaSqft, possible.sqft)))); // no building of about its size: which is right is not known
  const saidGuest = ans.backBuilding === 'guest' && ans.garage !== false && backs.some((/** @type {any} */ b) => b.areaSqft >= BIG_SQFT);
  const ownerSays = Boolean(possible?.confirmed || saidGuest), second = ownerSays && sizeFits && !permit ? possible : null;
  const units = second && kind === 'single_family' ? 1 : onLot, multi = units > 1, counted = second ? 1 : units; // counted: homes priced from those figures
  const unitsAssumed = kind === 'multi_family' && !recUnits;
  const home = isHomeOnRecord(at, ans.isHome);
  const who = String(at.property_type?.source ?? 'The property record').replace(/ \(via.*$/, '');
  const notice = ans.isHome === false ? 'You said this is not a home. EverySpace covers homes.'
    : home ? null
    : kind === 'commercial' ? `${who} lists this as commercial property. EverySpace covers homes.`
    : land ? `${who} lists this as vacant land, so there is no home to rent yet. EverySpace covers homes.`
    : 'The public record does not say this is a home. EverySpace covers homes.';
  if (notice) return { notice, undecided: ans.isHome === null && kind !== 'commercial' && !land, perHome: null, facts: { units: onLot, bedrooms: 0, bedroomsOnRecord: false, liveHere: false, bedroomsUsed: 0, aduPermit: null, garage: false, driveway: false, pool: false, condo: false, land, multi: false, kindKnown: Boolean(rec) }, spaces: [], best: pickBest([]), additions: [], withAdditions: bestAdditions([], 0), aduSite: null };
  // bedrooms: the owner's answer (per home in a building with several), else the record, else an assumption that is always tagged
  const allBeds = num(at, 'bedrooms'), lessBeds = second?.beds && allBeds && at.bedrooms.tag !== 'owner-confirmed' ? second.beds : 0;
  const ofHouse = houseBedrooms(at, ans.bedrooms, lessBeds), recBeds = ofHouse.onFile, bedSource = `${String(at.bedrooms?.source ?? 'the property record')}${lessBeds ? `, ${allBeds} in all less the second home's ${lessBeds}` : ''}`;
  const beds = !multi && !land ? ofHouse.beds : ans.bedrooms !== null ? ans.bedrooms * counted : recBeds ?? (land ? 0 : ASSUMED_PER_UNIT * counted);
  const bedsAssumed = ans.bedrooms === null && !recBeds;
  const liveHere = ans.liveHere ?? true;
  const avg = Math.min(4, Math.round(beds / counted)), bedNote = bedsAssumed ? 'bedrooms assumed' : multi && ans.bedrooms === null && beds % counted ? 'bedrooms averaged' : null;
  if (units > MAX_HOMES) {
    const one = { id: 'one_home', type: 'home', tag: bedNote, label: 'One home', detail: `about ${avg} bedroom${avg === 1 ? '' : 's'}; ${apartments ? `${units} or more` : units} homes on record`, basis: `${apartments ? `${units} or more` : units} homes: ${apartments ? who : String(at.units?.source ?? 'the property record')}. ${ans.bedrooms !== null ? 'You set the bedroom count' : recBeds ? `${recBeds} bedrooms in all: ${bedSource}, averaged over the homes` : `No bedroom count on record: ${ASSUMED_PER_UNIT} each assumed`}`, where: [], uses: [use('lease', 'Monthly rent', homeRent(rents, avg))] };
    return { notice: null, undecided: false, perHome: one.uses[0].monthly, facts: { units, unitsAtLeast: apartments, bedrooms: beds, bedroomsEach: ans.bedrooms ?? avg, bedroomsOnRecord: recBeds !== null, liveHere: false, bedroomsUsed: 0, aduPermit: null, garage: false, driveway: false, pool: false, condo: false, land: false, multi: true, kindKnown: Boolean(rec) }, spaces: [one], best: { ...pickBest([]), unconfirmed: false }, additions: [], withAdditions: bestAdditions([], 0), aduSite: null };
  }
  // several homes, each with its building's own record: each is priced by that building's bedrooms, never by the lot's (see homesOnRecord).
  // Which one the host lives in is not known and not asked: the total keeps the one with the highest rent out, and `livesIn` gives the others
  const perRecord = multi && !second && ans.bedrooms === null ? homesOnRecord(at, rents) : null, keepsHome = perRecord && liveHere ? perRecord.reduce((a, h) => (h.monthly > a.monthly ? h : a)) : null;
  const notPerHome = multi && !perRecord && !second && ans.bedrooms === null ? new Set(recordedHomes(at).map((h) => h.building)).size : 0;
  const allLiving = num(at, 'living_area_sqft'), living = second && allLiving && allLiving > second.sqft && at.living_area_sqft.tag !== 'owner-confirmed' ? allLiving - second.sqft : allLiving, floors = num(at, 'floors') ?? 1;
  const code = String(val(at, 'use_code') ?? '');
  const park = parkingRate(loc && Number.isFinite(loc.lat) ? loc : null);

  // ---- other buildings on the lot: homes first (recorded living area the main building cannot hold), then garages and sheds
  /** @type {any} */ let garage = null; /** @type {any[]} */ const sheds = [];
  /** @type {any} */ let secondAt = null; let unsure = false; // the second home's outline; unsure: another building could be it
  /** @type {any} */ let adu = null; // the permitted ADU, when it is not already among the homes on record
  if (lay && main) {
    let missing = living ? living - main.areaSqft * floors : 0;
    const others = lay.buildings.map((b, i) => ({ ...b, i })).filter((b) => b.i !== lay.mainIndex && b.areaSqft >= 60).sort((a, b) => b.areaSqft - a.areaSqft);
    // which back building the ADU permit is for: the one nearest its permitted size, else the biggest
    const back = others.filter((b) => b.areaSqft >= 160);
    const fit = permit ? [...back].sort((a, b) => (permit.sqft ? Math.abs(a.areaSqft - permit.sqft) - Math.abs(b.areaSqft - permit.sqft) : 0))[0] : null;
    // the second home is the one other building, when the sizes agree; else any could be it. A building the
    // owner calls a guest house keeps its own line, so the tap can be undone; only one of the two is counted
    const its = !second || saidGuest ? null : back.length === 1 && near(back[0].areaSqft, second.sqft) ? back[0] : null;
    if (its) secondAt = geo.buildings[its.i].polygon;
    unsure = Boolean(second && !its && back.length);
    others.forEach((b) => {
      if (b === its) return;
      if (b === fit && !(multi && missing > b.areaSqft * 0.4)) { adu = { guessed: !permit.sqft, sqft: permit.sqft ?? Math.round(b.areaSqft * 0.9), polygon: geo.buildings[b.i].polygon }; if (missing > b.areaSqft * 0.4) missing -= b.areaSqft; return; }
      if (units > 1 && b.areaSqft >= main.areaSqft * 0.6) return; // a second building of homes
      if (missing > b.areaSqft * 0.4 || (multi && !living)) { missing -= b.areaSqft * floors; return; }
      if (b.areaSqft >= 160 && !garage) garage = { maybeSecond: unsure, sqft: Math.round(b.areaSqft * 0.9), cars: b.areaSqft < 320 ? 1 : 2, polygon: geo.buildings[b.i].polygon, detached: true, front: b.front, big: b.areaSqft >= BIG_SQFT, basis: 'A separate building in the outlines that no record counts as living area' };
      else if (b.areaSqft >= 60) sheds.push({ maybeSecond: unsure && b.areaSqft >= 160, sqft: Math.round(b.areaSqft * 0.9), polygon: geo.buildings[b.i].polygon });
    });
    // garage under the same roof: outline (less eaves) clearly bigger than the recorded living area of a one-floor building
    if (!garage && living && floors === 1) {
      const extra = Math.round(main.areaSqft / 1.08 - (second && !secondAt ? allLiving ?? living : living)); // with no building of its own, the second dwelling may be under this roof
      if (extra >= 240) garage = { sqft: Math.min(extra, 400 * units), cars: Math.min(extra >= 360 ? 2 : 1, 2) * (extra >= 700 ? units : 1), polygon: null, detached: false, front: main.front, big: false, basis: `The building is about ${extra.toLocaleString('en-US')} sq ft bigger than its recorded living area` };
    }
  }
  if (permit && !adu && !multi) adu = { sqft: permit.sqft, polygon: null };
  if (permit?.fromGarage && garage && !garage.detached) garage = null;
  if (ans.garage === false) garage = null;
  else if (ans.garage === true && !garage) garage = { sqft: STORAGE_UNIT_SQFT, sizeAssumed: true, cars: 1, polygon: null, detached: false, front: 0, big: false, basis: 'You said there is a garage' };
  if (garage?.maybeSecond && ans.garage === true && ans.backBuilding !== 'guest') garage.maybeSecond = false; // the owner says it is a garage, not a guest house
  const garageSaid = ans.garage === true ? 'You said there is a garage' : city?.garagePermit ? `A City of Los Angeles building permit (${city.garagePermit.date}) names a garage` : null;
  const alley = Boolean(garage?.detached && alleyBehind(geo));
  const unchecked = Boolean(city?.permitsFailed && garage?.detached); // it may be a permitted home; the permits could not be read
  const guest = Boolean(garage && ans.backBuilding === 'guest' && garage.big);
  const hasAdu = Boolean(permit) || guest || Boolean(second && !multi);

  // ---- driveway
  const measured = num(at, 'driveway_area_sqft');
  let spots = 0, dwBasis = '', dwPoly = geo?.driveway?.polygon ?? null;
  if (!condo && !land) {
    if (measured) { spots = Math.max(1, Math.min(4, Math.floor(measured / STALL_SQFT))); dwBasis = `Paved strip of about ${measured} sq ft read from the aerial photo`; }
    else if (garage?.detached && lay?.driveway && lay.driveway.spots && lay.driveway.reaches + 2 >= garage.front) { spots = lay.driveway.spots; dwPoly = lay.driveway.polygon; dwBasis = `Clear strip of about ${Math.round(lay.driveway.lengthM * 3.281)} ft beside the house, up to the back building`; }
    else if (garage && !garage.detached && main && main.front >= CAR_LENGTH_M) { spots = garage.cars > 1 && units === 1 ? 2 : 1; dwBasis = `About ${Math.round(main.front * 3.281)} ft between the street edge and the garage`; }
    else if (ans.driveway === true) { spots = Math.max(1, Math.min(2, lay?.driveway?.spots ?? 1)); dwBasis = 'You said there is a driveway'; dwPoly = lay?.driveway?.polygon ?? null; }
    if (ans.driveway === false) spots = 0;
  }
  const perHome = multi || Boolean(second), homes = second ? 2 : units;
  const kept = !perHome && spots > 0 ? 1 : 0; // the household's (or the tenant's) own car
  const freeSpots = Math.max(0, perHome ? spots - homes : spots - kept);

  // ---- the spaces (`sqft`: the size of the space itself, only where a record or an outline gives one; `sizeNote`: how that size is inferred, null when
  // it is on record or said by the owner; `pricedAs`: what the price assumes)
  const OUTLINE = 'inferred from the outline', bySize = (/** @type {boolean} */ small) => `priced as a ${small ? 'studio' : 'one-bedroom'}`;
  /** @type {any[]} */ const spaces = [];
  // a use with no rent on file may carry a published figure (`bench`), shown as what it is and never added up, and a rule that decides it
  const na = (/** @type {string} */ id, /** @type {string} */ label, /** @type {any} */ bench = null, /** @type {any} */ more = {}) => use(id, label, null, { bench, ...more });
  const local = (/** @type {any} */ b) => (inLa ? b : null), inCity = inLa && jur.city === 'Los Angeles';
  /** @param {'main'|'other'|'adu'} who main: the home the host lives in; other: a home they do not; adu: the guest house */
  const nightly = (who) => {
    if (inCity) return na('nightly', 'Nightly stays', who === 'main' ? BENCHMARKS.nightLaCity : null, { barred: who !== 'main', rule: HOME_SHARING[who], ruleSource: HOME_SHARING.source });
    const sm = inLa && jur.city === 'Santa Monica', known = inLa ? Boolean(jur.city || jur.unincorporated) : jur.state === 'CA' && ['06059', '06111'].includes(jur.countyFips);
    return na('nightly', 'Nightly stays', sm ? BENCHMARKS.nightSantaMonica : known ? BENCHMARKS.nightLaArea : null, { rule: HOME_SHARING.elsewhere });
  };
  const avgBeds = avg;
  const bedTag = [unitsAssumed ? 'homes assumed' : '', bedNote].filter(Boolean).join(', ') || null;
  if (multi && !land) {
    const n = Math.max(0, liveHere ? counted - 1 : counted);
    if (perRecord) {
      const free = perRecord.filter((h) => h !== keepsHome), price = rentOf(free), all = rentOf(perRecord), mixed = byName(perRecord).length > 1;
      const most = keepsHome && all ? all.monthly - Math.min(...perRecord.map((h) => h.monthly)) : null; // living in the one with the lowest rent
      spaces.push({ id: 'units', type: 'home', tag: [...new Set(perRecord.map((h) => h.tag).filter(Boolean))].join(', ') || null, label: `${n} home${n === 1 ? '' : 's'} to rent`, detail: `${units} homes on record: ${homesText(perRecord)}${liveHere ? '; you keep one' : ''}`,
        basis: `${units} homes: ${String(at.units?.source ?? 'the property record')}. Each home priced by the bedrooms on its own building's record${perRecord.some((h) => h.tag === BEDS_ASSUMED) ? `, ${ASSUMED_PER_UNIT} assumed where that record gives none` : ''}`, where: main ? [geo.buildings[lay?.mainIndex ?? 0].polygon] : [],
        ...(mixed ? { homes: perRecord.map(({ name, beds, tag, monthly, sources }, i) => ({ name, beds, tag, monthly, sources, kept: perRecord[i] === keepsHome })) } : {}),
        uses: [use('lease', 'Monthly rent', price && all ? { ...price, sources: all.sources } : null, most && price && most > price.monthly ? { most } : {}), na('mid', 'Furnished, 1 to 12 months', null, { why: NO_FURNISHED }), nightly('other')] });
    } else if (n || !second) spaces.push({ id: 'units', type: 'home', tag: bedTag, label: `${n} home${n === 1 ? '' : 's'} to rent`, detail: `${units} homes${unitsAssumed ? '' : ' on record'}, about ${avgBeds} bedroom${avgBeds === 1 ? '' : 's'} each${second ? '; the second home is listed on its own' : ''}${liveHere ? '; you keep one' : ''}${notPerHome ? `; ${notPerHome > 1 ? BEDS_NOT_PER_HOME.replace('this building', 'these buildings') : BEDS_NOT_PER_HOME}` : ''}`, basis: `${unitsAssumed ? 'No count of homes on record: 2 assumed' : `${units} homes: ${String(at.units?.source ?? 'the property record')}`}. ${ans.bedrooms !== null ? 'You set the bedroom count' : recBeds ? `${recBeds} bedrooms in all: ${bedSource}, averaged over the homes` : `No bedroom count on record: ${ASSUMED_PER_UNIT} each assumed`}`, where: main ? [geo.buildings[lay?.mainIndex ?? 0].polygon] : [],
      uses: [use('lease', 'Monthly rent', times(homeRent(rents, avgBeds), n)), na('mid', 'Furnished, 1 to 12 months', null, { why: NO_FURNISHED }), nightly('other')] });
  } else if (!land) {
    const spare = Math.max(0, beds - Math.min(beds, ans.bedroomsUsed)), where = main ? [geo.buildings[lay?.mainIndex ?? 0].polygon] : [];
    const basis = ans.bedrooms !== null ? 'You set the bedroom count' : recBeds ? `${recBeds} bedrooms: ${bedSource}` : `No bedroom count on record: ${ASSUMED_BEDROOMS} assumed, tap to change`;
    if (liveHere) {
      if (spare > 0) spaces.push({ id: 'rooms', type: 'rooms', tag: bedTag, label: `${spare} spare bedroom${spare === 1 ? '' : 's'}`, detail: `${beds} bedrooms, you use ${beds - spare}`, basis, where, uses: [use('lease', 'Monthly room rent', times(roomRent(rents, beds), spare)), na('office', 'Home office or desk', local(BENCHMARKS.office)), nightly('main')] });
    }
    spaces.push({ id: 'home', type: 'home', tag: bedTag, label: 'Whole home', detail: `${beds} bedroom${beds === 1 ? '' : 's'}${living ? `, ${living.toLocaleString('en-US')} sq ft` : ''}`, basis, where, onlyIfAway: liveHere, sqft: living ?? null, sizeNote: living !== allLiving && !second?.sqftSaid ? `inferred from ${second?.source} figures` : null, uses: [use('lease', 'Monthly rent', homeRent(rents, beds)), na('mid', 'Furnished, 1 to 12 months', null, { why: NO_FURNISHED }), nightly(liveHere ? 'main' : 'other')] });
  }
  const yearOf = (/** @type {any} */ p) => /^\d{4}/.exec(String(p?.date ?? ''))?.[0] ?? 'year not given';
  const asAdu = (/** @type {any} */ p) => (!p ? '' : p.built ? `permitted as an ADU, ${yearOf(p)} (City of Los Angeles permit)` : `ADU permit issued ${yearOf(p)}, not finalled`);
  const older = condo || land ? null : city?.aduOlder ?? null; // issued before 2020: a label on what is there, never a home of its own and no confirmation
  const label = asAdu(permit) || asAdu(older?.built ? older : filed ?? older);
  // a later permit's count or text casts doubt on the labelled ADU: a note and the inferred mark, never a price. The owner's own word that it is there settles it
  const labelled = permit ?? (older?.built ? older : null), aduSaid = ownerSays || guest || (at.adu_present?.tag === 'owner-confirmed' && at.adu_present.value === true);
  const doubted = Boolean(labelled?.maybeGone && !aduSaid), doubtNote = doubted ? `. A ${yearOf({ date: labelled.maybeGone })} permit ${labelled.byCount ? 'records an ADU removed (City unit count)' : 'may have removed or changed it'} \u2014 confirm it is still there` : '';
  const sizeOf = (/** @type {number} */ n) => n.toLocaleString('en-US'), bedsOf = (/** @type {number} */ b) => (b === 0 ? 'studio' : `${b} bedroom${b === 1 ? '' : 's'}`);
  // the permitted ADU's own line already is this home, unless the two sizes differ too much to tell
  const sameHome = Boolean(possible && adu && near(permit.sqft ?? possible.sqft, possible.sqft));
  // a building the county counts a home in is one of the homes above, never a possible one as well
  const amongHomes = Boolean(possible && !second && multi && secondDwellingOnRecord(at, buildingRecords(at))), listed = Boolean(possible && !sameHome && !amongHomes);
  if (possible && listed) {
    const said = [possible.bedsSaid || (second && multi && ans.bedrooms !== null) ? 'bedrooms' : '', possible.sqftSaid ? 'size' : ''].filter(Boolean);
    const permitSize = !adu && !possible.sqftSaid ? permit?.sqft ?? null : null, sqft = permitSize ?? possible.sqft; // a size on the permit beats the estimate
    const guessed = [permitSize ? '' : 'size', possible.beds === null ? '' : 'bedrooms'].filter((k) => k && !said.includes(k)).join(' and ');
    const b = second && multi && ans.bedrooms !== null ? ans.bedrooms : possible.beds, small = sqft < STUDIO_MAX_SQFT; // no count: priced by size, as a permitted ADU is
    const saidTo = `${ownerSays ? 'you said there is one' : ''}${ownerSays && said.length ? '; ' : ''}${said.length ? `${said.join(' and ')} set by you` : ''}`;
    spaces.push({ id: 'second_home', type: 'home', label: `${second ? 'Second home on the lot' : 'Possible second home'} \u2014 ${sizeOf(sqft)} sq ft, ${b === null ? 'bedrooms not known' : bedsOf(b)}${saidTo ? ` (${saidTo})` : ''}`,
      tag: !second ? 'inferred' : [guessed && `${guessed} inferred`, b === null ? 'bedrooms not known' : ''].filter(Boolean).join(', ') || null,
      ...(second ? {} : { notCounted: permit ? 'Not in the total: the ADU on the permit may be this home' : sizeFits ? 'Not in the total until you confirm "Guest house or ADU"' : 'Not in the total: no building on the map is about this size' }),
      detail: [label, permitSize ? 'size from the permit' : '', secondAt ? 'the back building on the map' : backs.length ? 'which building it is, is not known' : 'no building of its own in the outlines', b === null && sizeFits ? `priced as a ${small ? 'studio' : 'one-bedroom'}` : ''].filter(Boolean).join('; ') + doubtNote,
      basis: [ownerSays ? 'You said there is a second home' : '', permit ? `City of Los Angeles building permit for an ADU, ${permit.date}` : '', `${SECOND_DWELLING_IS}: ${guessed ? `${guessed} estimated` : 'estimated'} from ${possible.source} figures${ownerSays ? '' : '. Confirm it'}`].filter(Boolean).join('. '), where: secondAt ? [secondAt] : [], sqft, sizeNote: permitSize || possible.sqftSaid ? null : `inferred from ${possible.source} figures`, pricedAs: b === null && sizeFits ? bySize(small) : null,
      uses: sizeFits ? [use('lease', 'Monthly rent', homeRent(rents, b ?? (small ? 0 : 1))), nightly('other')] : [] });
  }
  if (adu) {
    // priced from the permit and the outlines; what neither gives is filled in from the estimate, said as inferred and not priced
    const small = !adu.sqft || adu.sqft < STUDIO_MAX_SQFT, fills = sameHome ? [adu.sqft ? '' : `about ${sizeOf(possible.sqft)} sq ft`, possible.beds === null ? '' : bedsOf(possible.beds)].filter(Boolean).join(', ') : '';
    spaces.push({ id: 'guest_house', type: 'home', tag: [doubted ? 'inferred' : '', adu.sqft ? '' : 'size not on record'].filter(Boolean).join(', ') || null, label: 'Guest house (ADU)', detail: `${adu.sqft ? `about ${sizeOf(adu.sqft)} sq ft${adu.guessed ? ' (inferred from the outline)' : ''}, ` : ''}priced as a ${small ? 'studio' : 'one-bedroom'}; ${label}${fills ? `; ${fills} (inferred from ${possible.source} figures)` : ''}${doubtNote}`, basis: `City of Los Angeles building permit for an ADU, ${permit.date}`, where: adu.polygon ? [adu.polygon] : [], sqft: adu.sqft ?? null, sizeNote: adu.guessed ? OUTLINE : null, pricedAs: bySize(small), uses: [use('lease', 'Monthly rent', homeRent(rents, small ? 0 : 1)), nightly('adu')] });
  }
  const lone = doubted && permit && !adu && !listed ? spaces.find((s) => s.id === 'units') : null; // the permitted ADU is one of the homes on record
  if (lone) { lone.detail += `; one ${label}${doubtNote}`; lone.tag = [lone.tag, 'inferred'].filter(Boolean).join(', '); }
  if (garage) {
    const named = Boolean(label && !permit && garage.detached && backs.length === 1 && !second); // the ADU permit can only be for this building
    const uses = guest ? [use('lease', 'Monthly rent', homeRent(rents, garage.sqft >= STUDIO_MAX_SQFT ? 1 : 0)), nightly('adu')]
      : [use('storage', 'Storage', storageRate(garage.sqft, inLa, market)), use('parking', `Parking, ${garage.cars} car${garage.cars > 1 ? 's' : ''}`, times(park, garage.cars), { needsDriveway: garage.detached && !alley })];
    spaces.push({ id: 'garage', type: 'garage', tag: [(garageSaid && !(named && doubted && ans.garage !== true)) || guest ? '' : unchecked ? 'inferred, could not check permits' : 'inferred', garage.maybeSecond ? 'may be the second home' : ''].filter(Boolean).join(', ') || null, ...(garage.maybeSecond ? { notWith: 'second_home' } : {}), label: guest ? 'Guest house' : garage.big ? 'Back building (garage or workshop)' : garage.detached ? 'Detached garage' : 'Garage', detail: `about ${garage.sqft.toLocaleString('en-US')} sq ft${named ? `; ${label}${doubtNote}` : ''}`, basis: garageSaid ?? garage.basis, where: garage.polygon ? [garage.polygon] : [], canBeGuest: garage.big, sqft: garage.sizeAssumed ? null : garage.sqft, sizeNote: garage.sizeAssumed ? null : OUTLINE, pricedAs: garage.sizeAssumed ? 'size assumed' : null, uses });
  }
  const homesLine = amongHomes && label && !adu ? spaces.find((s) => s.id === 'units') : null; // the permit the possible second home's line would have named
  if (homesLine && !spaces.some((s) => s.detail.includes(label))) homesLine.detail += `; one ${label}`;
  sheds.slice(0, 1).forEach((s, i) => spaces.push({ id: `shed${i || ''}`, type: 'garage', tag: s.maybeSecond ? 'inferred, may be the second home' : 'inferred', ...(s.maybeSecond ? { notWith: 'second_home' } : {}), label: 'Shed', detail: `about ${s.sqft} sq ft`, basis: 'A small building in the outlines', where: [s.polygon], sqft: s.sqft, sizeNote: OUTLINE, uses: [use('storage', 'Storage', storageRate(s.sqft, inLa, market))] }));
  if (spots > 0) spaces.push({ id: 'driveway', type: 'parking', tag: ans.driveway === true ? null : 'inferred', label: freeSpots ? `${freeSpots} driveway parking spot${freeSpots === 1 ? '' : 's'}` : 'Driveway', detail: `room for ${spots} car${spots === 1 ? '' : 's'}${kept ? ', one kept for the home' : perHome ? ', one kept per home' : ''}`, basis: ans.driveway === true ? 'You said there is a driveway' : dwBasis, where: dwPoly ? [dwPoly] : [], uses: freeSpots ? [use('parking', 'Monthly parking', times(park, freeSpots))] : [] });
  const yard = condo ? null : num(at, 'usable_back_yard_sqft');
  if (yard && yard >= 200) spaces.push({ id: 'yard', type: 'yard', label: 'Backyard', detail: `about ${round10(yard).toLocaleString('en-US')} sq ft of usable ground`, basis: 'Lot outline minus buildings', where: [], uses: [na('events', 'Small events', jur.countyFips === '06059' ? BENCHMARKS.eventsOrange : local(BENCHMARKS.events)), na('garden', 'Garden plot', local(BENCHMARKS.garden)), ...(freeSpots || (lay?.driveway?.spots ?? 0) > 1 ? [na('boat', 'Boat storage', local(BENCHMARKS.boatStorage)), na('rv', 'RV or other trailer storage')] : [])] });
  const poolRecord = inLa && /^01.[13]$/.test(code), pool = ans.pool ?? (poolRecord || Boolean(num(at, 'pool_area_sqft')) || val(at, 'pool_present') === true);
  const poolNote = !condo && !pool && ans.pool === null && (at.pool_present?.value ?? null) === null ? at.pool_present?.note ?? null : null; // why it is not known
  if (pool && !condo) spaces.push({ id: 'pool', type: 'pool', tag: ans.pool ? null : 'inferred', label: 'Pool', detail: 'by the hour', basis: ans.pool ? 'You said there is a pool' : poolRecord ? 'The county use code is one that homes with a pool carry'  : /building permit/.test(String(at.pool_present?.source ?? '')) ? `${at.pool_present.source}` : 'Seen on the map or photo', where: [], uses: [na('hourly', 'Hourly pool rental', local(BENCHMARKS.pool))] });
  for (const k of ['basement', 'attic']) if (ans[k]) spaces.push({ id: k, type: 'storage', label: k === 'basement' ? 'Basement' : 'Attic', detail: 'priced as 100 sq ft', basis: 'You added it', where: [], pricedAs: 'priced as 100 sq ft', uses: [use('storage', 'Storage', storageRate(100, inLa, market))] });

  // ---- the best set that can run together
  const chosen = { ...pickBest(spaces, ans.use), unconfirmed: false, unpriced: spaces.filter(isUnpriced).map((s) => s.id === 'driveway' ? 'driveway parking' : s.label.charAt(0).toLowerCase() + s.label.slice(1)), rangeFrom: '' };
  chosen.rangeFrom = [...new Set(Object.values(chosen.picks).filter((u) => u.high > u.low).map((u) => u.from))].join('; ');
  chosen.unconfirmed = spaces.some((s) => s.tag && chosen.picks[s.id]);

  // the same total for each home the host may live in, when it is not the same: [{home, total}], the lowest total first
  const livesIn = liveHere && !land ? livingIn() : [];
  function livingIn() {
    const kept = perRecord && chosen.picks.units ? { homes: perRecord, rent: keepsHome?.monthly ?? 0, less: 0 } : null;
    // a second home the owner confirmed: the total has them in the main home, using one bedroom of a house
    const two = !kept && second && ans.bedrooms === null && !second.bedsSaid && chosen.picks.second_home ? homesOnRecord(at, rents) : null, own = two?.length === 2 && two.every((h) => h.beds !== null) ? two.find((h) => h.beds === beds) : null;
    const from = kept ?? (own && two ? { homes: two, rent: own.monthly, less: chosen.picks.rooms?.monthly ?? 0 } : null);
    if (!from || from.homes.some((h) => h.monthly === null)) return [];
    const out = byName(from.homes).map((h) => ({ home: `${h.count > 1 ? 'a' : 'the'} ${h.name}`, total: h.name === own?.name ? chosen.total : chosen.total - from.less + from.rent - h.monthly })).sort((a, b) => a.total - b.total);
    return new Set(out.map((x) => x.total)).size > 1 ? out : [];
  }
  if (livesIn.length) /** @type {any} */ (chosen).livesIn = livesIn;

  // ---- what to add
  // a new parking space is offered only when nothing on file could need that ground: no garage (counted, or named on a permit), no driveway,
  // and no other counted space beyond the home and its rooms. A kind of space added later blocks it too, until it is listed here.
  const garageOnFile = Boolean(garage || (city?.garagePermit && ans.garage !== false)), driveOnFile = spots > 0 || Boolean(dwPoly && ans.driveway !== false);
  const taken = multi || garageOnFile || driveOnFile || hasAdu || spaces.some((s) => !['home', 'rooms', 'attic', 'yard', 'pool'].includes(s.id));
  const additions = condo || land ? [] : addOptions({ rents, inLa, inCa, inUs: jur.country === undefined || jur.country === 'US', fips: jur.countyFips ?? null, bedTag: bedsAssumed ? 'bedrooms assumed' : null, garageTag: garage && !garageSaid ? 'garage inferred' : null, beds, units, multi, liveHere, spare: spaces.find((s) => s.id === 'rooms')?.uses[0] ?? null, garage: guest || garage?.maybeSecond ? null : garage, hasAdu, site: lay?.aduSite ?? null, spots, yard, storage: storageRate(SHED_SQFT, inLa, market), garageNow: chosen.picks.garage?.monthly ?? 0, driveSpots: lay?.driveway?.spots ?? 0, pool: Boolean(pool), park, newParking: newParking(lay, { taken, alley: alleyBehind(geo) }) });
  return {
    notice, undecided: false, perHome: null,
    facts: { permitsFailed: Boolean(city?.permitsFailed), units: onLot, bedrooms: beds, bedroomsEach: ans.bedrooms ?? (multi && liveHere ? second?.beds : null) ?? avgBeds, kindKnown: Boolean(rec), bedroomsOnRecord: recBeds !== null, liveHere, bedroomsUsed: ans.bedroomsUsed, aduPermit: permit, aduPending: filed && !filed.built ? filed.date : null, garage: Boolean(garage), driveway: spots > 0, pool: Boolean(pool), poolUnchecked: poolNote === NOT_CHECKED || poolNote === NO_POOL_PERMIT, poolNote: poolNote === NOT_CHECKED ? 'Could not check the map for a pool' : poolNote === NO_POOL_PERMIT ? poolNote : null, poolAsk: Object.values(POOL_ASKS).includes(poolNote) ? poolNote : null, condo, land, multi },
    spaces, best: chosen, additions, withAdditions: bestAdditions(additions, chosen.total), aduSite: lay?.aduSite ?? null,
  };
}

/**
 * One use per space, whole home and rooms never together, a building that may be another space (`notWith`) never beside it, and a back garage is not rented for cars behind a driveway that is rented too.
 * @param {any[]} spaces @param {Record<string,string>} [wanted] the use the owner tapped for a space ('none' = leave it out)
 */
export function pickBest(spaces, wanted = {}) {
  const options = spaces.filter((s) => !s.onlyIfAway && !s.notCounted).map((s) => {
    const w = wanted?.[s.id];
    if (w === 'none') return { s, uses: [null] };
    const priced = s.uses.filter((/** @type {any} */ u) => u.monthly > 0 && (!w || u.id === w));
    return { s, uses: priced.length ? priced : [null] };
  });
  /** @type {{total:number, picks:Record<string,any>}} */ let best = { total: -1, picks: {} };
  const go = (/** @type {number} */ i, /** @type {number} */ total, /** @type {Record<string,any>} */ picks) => {
    if (i === options.length) { if (total > best.total) best = { total, picks: { ...picks } }; return; }
    const { s, uses } = options[i];
    for (const u of [...uses, null]) {
      if (u) {
        if (s.id === 'driveway' && picks.garage?.needsDriveway) continue;
        if (u.needsDriveway && picks.driveway) continue;
        if (s.id === 'home' && picks.rooms) continue;
        if (s.notWith && picks[s.notWith]) continue;
        go(i + 1, total + u.monthly, { ...picks, [s.id]: u });
      } else go(i + 1, total, picks);
    }
  };
  go(0, 0, {});
  const pick = Object.values(best.picks);
  return { total: Math.max(0, best.total), low: pick.reduce((t, u) => t + (u.low ?? u.monthly), 0), high: pick.reduce((t, u) => t + (u.high ?? u.monthly), 0), picks: best.picks };
}

/**
 * Where a parking space could be added: along the rear lot line off a mapped alley, else beside the house. Null when anything counted or on
 * file could need the ground (`taken`), when any building stands behind the house on an alley lot, or when the outlines show no room.
 * @param {any} lay @param {{taken:boolean, alley:boolean}} now
 * @returns {null|{from:'alley'|'street', cars:number, polygon:any}}
 */
export function newParking(lay, now) {
  const P = lay?.newParking;
  if (!P || now.taken || (now.alley && P.rearBuilt)) return null;
  if (now.alley && P.rear) return { from: 'alley', cars: P.rear.cars, polygon: P.rear.polygon };
  if (P.side) return { from: 'street', cars: 1, polygon: P.side.polygon };
  return null;
}

/** How far from the published size a cost is still used: a small unit costs more per sq ft, a large one less, so a rate says little beyond it. */
const SIZE_BAND = 0.25;
/**
 * What an addition of this size costs, only where the source covers the place and the size is near the one it prices.
 * short: said right after the figure; basis: what kind of figure it is; gap: said instead of a cost when only the size is out of reach.
 * @param {string} kind @param {number} sqft @param {{inUs:boolean, inCa:boolean, fips:string|null}} place
 * @returns {{cost:any, gap?:string}}
 */
export function buildCost(kind, sqft, place) {
  const d = /** @type {any} */ (ADD_COSTS)[kind], r = (/** @type {number} */ n) => Math.round(n / 100) * 100;
  if (!d) return { cost: null };
  if (d.covers === 'us') return { cost: place.inUs ? { low: d.low, high: d.high, note: d.note, sources: d.sources } : null };
  const local = place.inCa && d.counties.includes(place.fips), state = place.inCa && !local ? d.state : null;
  if (!local && !state) return { cost: null };
  if (Math.abs(sqft - d.sqft) > d.sqft * SIZE_BAND) return { cost: null, gap: `Cost not on file for this size${local ? ` (the source prices ${d.sqft === 800 ? 'an' : 'a'} ${d.sqft} sq ft unit)` : ''}` }; // the survey names no size
  if (state) return { cost: { low: r(state.perSqft * sqft), high: r(state.perSqft * sqft), year: state.year, note: state.note, short: state.short, sources: state.sources } };
  const by = d.fixed ? 1 : sqft / d.sqft;
  return { cost: { low: r(d.low * by), high: r(d.high * by), note: `${d.note}${by === 1 ? '' : `. Here ${sqft} sq ft, scaled from the published ${d.sqft} sq ft figure${by < 1 ? '; a smaller one can cost more per sq ft' : ''}`}`, short: d.short, basis: d.basis, sources: d.sources } };
}

/** @param {any} c */
function addOptions(c) {
  /** @type {any[]} */ const out = [];
  /** group: only one of a group is ever counted. bench: a published figure that is not this income, shown under benchLabel and never added up. @param {any} o */
  const add = (o) => {
    const { cost, gap } = o.cost ?? { cost: null }, a = o.monthly;
    // a cost in an earlier year's dollars against today's rent would make the payback look short, so none is worked out
    out.push({ ...o, cost, ...(gap ? { costGap: gap } : {}), addedMonthly: a, payback: a > 0 && cost && !cost.year ? { low: cost.low / a / 12, high: cost.high / a / 12 } : null });
  };
  const cost = (/** @type {string} */ k, /** @type {number} */ sqft) => buildCost(k, sqft, c);
  const law = c.inCa ? [ADU_LAW] : [];
  const pool = c.pool ? ". A pool is on this lot; its position isn't checked" : ''; // no source gives the pool's outline
  {
    if (c.site && c.site.sqft >= MIN_ADU_SQFT && !c.hasAdu) {
      const sqft = Math.min(MAX_ADU_SQFT, round10(c.site.sqft)), r = homeRent(c.rents, sqft >= STUDIO_MAX_SQFT ? 1 : 0);
      add({ id: 'adu', group: 'backyard', label: 'Backyard home (ADU)', detail: `Room for about ${sqft} sq ft with 4 ft setbacks${pool}`, allowed: 'check', where: c.site.polygon, sqft, monthly: r?.monthly ?? null, cost: cost('adu', sqft), sources: [...(r?.sources ?? []), ...law] });
    }
    if (c.garage && c.garage.sqft >= MIN_ADU_SQFT) {
      const sqft = Math.min(MAX_ADU_SQFT, round10(c.garage.sqft)), r = homeRent(c.rents, sqft >= STUDIO_MAX_SQFT ? 1 : 0);
      add({ id: 'garage_home', tag: c.garageTag, group: 'garage', label: 'Turn the garage into a home', detail: `About ${sqft} sq ft${c.garageNow ? `. Replaces $${c.garageNow.toLocaleString('en-US')} a month from the garage today` : ''}`, allowed: 'check', where: c.garage.polygon, sqft, monthly: r ? Math.max(0, r.monthly - c.garageNow) : null, gross: r?.monthly ?? null, cost: cost('garage_conversion', sqft), sources: [...(r?.sources ?? []), ...law] });
    }
    if (c.inCa && !c.multi && c.beds >= 2 && c.liveHere && c.spare?.each) {
      const r = homeRent(c.rents, 0);
      add({ id: 'jadu', group: 'inside', label: 'Junior unit inside the house', detail: `One bedroom gets its own entrance and small kitchen, up to 500 sq ft. Replaces that room's $${c.spare.each.toLocaleString('en-US')} a month`, tag: c.bedTag, allowed: 'check', where: null, sqft: 300, monthly: r ? Math.max(0, r.monthly - c.spare.each) : null, gross: r?.monthly ?? null, cost: cost('jadu', 300), sources: [...(r?.sources ?? []), ...law] });
    }
  }
  if (!c.multi && c.beds >= 1 && c.yard >= 400) {
    const now = homeRent(c.rents, c.beds), then = homeRent(c.rents, c.beds + 1), room = roomRent(c.rents, c.beds + 1);
    const rented = c.liveHere && c.spare?.count ? c.spare : null;
    const gain = c.liveHere ? (room ? room.monthly * ((rented?.count ?? 0) + 1) - (rented?.monthly ?? 0) : null) : now && then ? then.monthly - now.monthly : null;
    add({ id: 'bedroom', tag: c.bedTag, group: 'backyard', label: 'Add a bedroom', detail: 'About 200 sq ft at the back of the house', allowed: 'check', where: null, sqft: 200, monthly: gain === null ? null : Math.max(0, gain), cost: cost('bedroom', 200), sources: then?.sources ? [...then.sources, ...(c.liveHere ? [RENT_RULES.room] : [])] : [] });
  }
  if (c.yard >= 300) add({ id: 'shed', group: 'backyard', label: 'Storage shed', detail: `${SHED_SQFT} sq ft`, allowed: 'check', where: null, sqft: SHED_SQFT, monthly: c.storage?.monthly ?? null, cost: cost('shed', SHED_SQFT), sources: c.storage?.sources ?? [] });
  if (c.newParking) {
    // shown as low to high (monthly, the middle rate, only sorts the cards); no paving cost is on file, so there is no payback and it stays out of the total; one group with the other uses of the open ground
    const { from, cars, polygon } = c.newParking, p = times(c.park, cars), $ = (/** @type {number} */ n) => `$${n.toLocaleString('en-US')}`;
    const near = c.park ? `. The nearest public garage${c.park.used > 1 ? 's charge' : ' charges'} ${c.park.low === c.park.high ? $(c.park.low) : `${$(c.park.low)} to ${$(c.park.high)}`} a month per car (${c.park.from}; nearest ${c.park.nearestKm.toFixed(1)} km away). What a home space earns is not known` : '';
    add({ id: 'parking', tag: 'inferred', group: 'backyard', label: cars > 1 ? `${cars} parking spaces` : 'Parking space', detail: `${from === 'alley' ? `Room for ${cars} car${cars > 1 ? 's' : ''} off the alley, if none park there today` : 'Room for 1 car beside the house, if none parks there today. May need a curb cut'}${pool}${near}`, allowed: 'check', where: polygon, sqft: null, monthly: p?.monthly ?? null, low: p?.low ?? null, high: p?.high ?? null, unconfirmed: Boolean(p?.unconfirmed), cost: null, sources: p?.sources ?? [] });
  }
  if (c.yard >= 500 && c.driveSpots >= 2) add({ id: 'rv_pad', group: 'backyard', label: 'Fenced RV or boat pad', detail: 'A fenced space for one RV or boat', allowed: 'check', where: null, sqft: null, monthly: null, benchLabel: 'Boat storage', bench: c.inLa ? BENCHMARKS.boatStorage : null, unpriced: 'RV storage', cost: cost('rv_pad', 0), sources: [] });
  if (c.spots > 0) add({ id: 'ev', group: 'driveway', label: 'Driveway EV charger', detail: 'Before labor and permits', allowed: 'yes', where: null, sqft: null, monthly: null, benchLabel: 'Public charging', bench: c.inLa ? BENCHMARKS.evCharging : null, cost: cost('ev_charger', 0), sources: [] });
  const rank = (/** @type {any} */ a) => (a.payback ? a.payback.high : a.monthly > 0 ? 500 : 1000);
  return out.sort((a, b) => rank(a) - rank(b));
}

/** @type {Record<string, string>} */
const ADD_NAMES = { adu: 'backyard home (ADU)', garage_home: 'garage conversion', jadu: 'junior unit', bedroom: 'bedroom addition', shed: 'shed' };
/** Names of the additions that earn something but are in no total only because no cost is on file. @param {any[]} adds @param {{against:Record<string,string>}} w @returns {string[]} */
export const uncounted = (adds, w) => adds.filter((a) => a.addedMonthly > 0 && !a.cost && !w.against[a.id]).map((a) => ADD_NAMES[a.id] ?? a.label.charAt(0).toLowerCase() + a.label.slice(1));

/** The most each group can add, one option per group. `against`: for each earning option left out for another, the one that won. @param {any[]} adds @param {number} now */
export function bestAdditions(adds, now) {
  /** @type {Record<string, any>} */ const by = {};
  for (const a of adds) if (a.addedMonthly > 0 && a.cost && !(by[a.group]?.addedMonthly >= a.addedMonthly)) by[a.group] = a;
  // the junior unit is priced against the rooms as they are today, so it is not stacked on an added bedroom
  const noInside = by.backyard?.id === 'bedroom';
  if (noInside) delete by.inside;
  const picks = Object.values(by);
  /** @type {Record<string, string>} */ const against = {};
  for (const a of adds) { const won = a.group === 'inside' && noInside ? by.backyard : by[a.group]; if (a.addedMonthly > 0 && won && won.id !== a.id) against[a.id] = won.id; }
  return { ids: picks.map((p) => p.id), against, added: picks.reduce((t, p) => t + p.addedMonthly, 0), total: now + picks.reduce((t, p) => t + p.addedMonthly, 0), costLow: picks.reduce((t, p) => t + p.cost.low, 0), costHigh: picks.reduce((t, p) => t + p.cost.high, 0), costShort: [...new Set(picks.map((p) => p.cost.short).filter(Boolean))].join('; ') };
}
