// @ts-check
// From "Your spaces" to draft listings. The estimator's link carries which spaces were picked and the owner's own answers behind them, never a
// figure: anyone can write a link. The Host Console works the same spaces out again from its own lookup (core/spaces.js) and drafts only what
// comes out of that, so a price here always has its source. Pure: no I/O, no clock, no storage.
import { ANSWERS, buildSpaces, MAX_HOMES, pickBest } from './spaces.js';

export const MAX_PICKS_CHARS = 1500;
/** How long picks wait for the host to sign in. */
export const PICKS_KEPT_MS = 2 * 60 * 60 * 1000;
/**
 * Are picks held in this tab still for what is being added? Not when they have no arrival time, are over two hours old, or came with another
 * address or another parcel. @param {any} held {at, address, parcel} @param {{address:any, parcel?:any}} here @param {number} now
 */
export function picksHold(held, here, now) {
  const id = (/** @type {any} */ v) => String(v ?? '').replace(/^lac-ain:/, '').replace(/[^0-9a-z]/gi, ''), a = id(held?.parcel), b = id(here.parcel), age = now - held?.at;
  return typeof held?.at === 'number' && age >= 0 && age <= PICKS_KEPT_MS && held.address === here.address && (!a || !b || a === b);
}
/** Kinds of space "Your spaces" speaks for: with drafts at hand, the estimate's other list does not tick these too, so nothing is there twice. */
export const COVERED_TYPES = Object.freeze(['entire_home', 'private_room', 'adu', 'garage', 'parking_spot', 'storage', 'studio']);

const SPACE_ID = /^(rooms|home|units|second_home|guest_house|garage|shed|driveway|basement|attic)$/, USE_ID = /^(lease|storage|parking)$/;
/** What living here or not decides: these are picked afresh when that answer changes. */
const LIVED_IN = ['rooms', 'home', 'units'];
const COUNTS = Object.freeze({ bedrooms: 9, bedroomsUsed: 9 }), EACH_MAX = 5 /* the card's own steppers: a house, and each home of several */, YES_NO = ['liveHere', 'garage', 'pool', 'driveway', 'basement', 'attic', 'isHome'];
/** Facts the owner typed over the record that the spaces are worked out from, with the largest value taken. */
const OWNER_FACTS = Object.freeze({ bedrooms: 60, living_area_sqft: 100000, floors: 10, units: 4, driveway_area_sqft: 20000, adu_area_sqft: 5000, adu_bedrooms: 10 });
const whole = (/** @type {any} */ v, /** @type {number} */ max) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
const record = (/** @type {any} */ v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/**
 * The picks as text for the link; '' when there is nothing to draft.
 * @param {any} result a buildSpaces result @param {any} answers the card's own answers @param {any} profile
 */
export function encodePicks(result, answers, profile) {
  const picks = Object.entries(result?.best?.picks ?? {}).filter(([id, u]) => SPACE_ID.test(id) && USE_ID.test(u.id) && u.monthly > 0).map(([id, u]) => [id, u.id]);
  if (result?.notice || !picks.length) return '';
  const said = Object.fromEntries(Object.keys(ANSWERS).filter((k) => k !== 'use' && answers?.[k] !== undefined && answers[k] !== /** @type {any} */ (ANSWERS)[k]).map((k) => [k, answers[k]]));
  if (result.takenAs) said.isHome = true; // the map's yes, carried as a tapped one: the lookup there may come back without outlines
  const owner = Object.fromEntries([...Object.keys(OWNER_FACTS), 'adu_present'].map((k) => [k, profile?.attributes?.[k]]).filter(([, a]) => a?.tag === 'owner-confirmed').map(([k, a]) => [k, typeof a.value === 'number' ? Math.round(a.value) : a.value]));
  return JSON.stringify({ v: 1, picks: Object.fromEntries(picks), said, owner });
}

/** Read the link's text strictly: anything that is not exactly a known space, use or answer is dropped; null when no pick is left. @param {any} text */
export function readPicks(text) {
  if (typeof text !== 'string' || !text || text.length > MAX_PICKS_CHARS) return null;
  /** @type {any} */ let o; try { o = JSON.parse(text); } catch { return null; }
  if (record(o).v !== 1) return null;
  const picks = Object.fromEntries(Object.entries(record(o.picks)).filter(([id, u]) => SPACE_ID.test(id) && typeof u === 'string' && USE_ID.test(u)));
  if (!Object.keys(picks).length) return null;
  const s = record(o.said), f = record(o.owner), /** @type {any} */ said = {}, /** @type {any} */ owner = {};
  for (const k of YES_NO) if (typeof s[k] === 'boolean') said[k] = s[k];
  for (const [k, max] of Object.entries(COUNTS)) if (whole(s[k], max)) said[k] = s[k];
  if (s.backBuilding === 'guest') said.backBuilding = 'guest';
  for (const [k, max] of Object.entries(OWNER_FACTS)) if (whole(f[k], max)) owner[k] = f[k];
  if (typeof f.adu_present === 'boolean') owner.adu_present = f.adu_present;
  return { picks, said, owner };
}

const homes = (/** @type {number} */ n) => `${n} home${n === 1 ? '' : 's'}`;
/**
 * Why the estimate cannot have come from this place; '' when it can. The number of homes is the lookup's own: a link never brings a bigger
 * building into range or changes a count on record. An answer the card does not offer here (a condo's garage, say) did not come from it either.
 * @param {any} attributes the lookup's own @param {any} picks readPicks() @param {any} own buildSpaces() from the lookup alone
 */
function mismatch(attributes, picks, own) {
  const n = attributes.units?.tag === 'unavailable' ? null : attributes.units?.value ?? null, { said, owner } = picks;
  if (n !== null && owner.units !== undefined && owner.units !== n) return `your estimate counted ${homes(owner.units)} and the property record here shows ${n}`;
  if (own.facts.units > MAX_HOMES) return `the property record here shows more than ${MAX_HOMES} homes`;
  if (own.facts.multi && said.bedrooms > EACH_MAX) return `your estimate has more than ${EACH_MAX} bedrooms in each home`;
  return own.facts.condo && ['garage', 'driveway', 'pool', 'basement', 'attic'].some((k) => said[k]) ? 'the property record here shows a condo, and your estimate has spaces outside it' : '';
}

/** The kind of listing and its plain name, or null for a space that is not drafted. @param {any} s @param {any} u */
function named(s, u) {
  if (s.id === 'rooms') return { type: 'private_room', title: 'Spare bedroom' };
  if (s.id === 'home') return { type: 'entire_home', title: 'Whole home' };
  if (s.id === 'units') return { type: 'entire_home', title: 'Home to rent' };
  if (s.id === 'second_home') return { type: 'adu', title: 'Second home' };
  if (s.id === 'guest_house' || (s.id === 'garage' && u.id === 'lease')) return { type: 'adu', title: 'Guest house' };
  if (s.id === 'driveway') return { type: 'parking_spot', title: 'Driveway parking' };
  if (s.id === 'garage' && u.id === 'parking') return { type: 'parking_spot', title: 'Garage parking' };
  if (s.id === 'garage') return { type: 'garage', title: s.canBeGuest ? 'Back building' : 'Garage storage' };
  const storage = /** @type {Record<string,string>} */ ({ shed: 'Shed storage', basement: 'Basement storage', attic: 'Attic storage' })[s.id];
  return storage ? { type: 'storage', title: storage } : null;
}

const geometryOf = (/** @type {any} */ p) => (p.geometry === undefined ? p.profile?.geometry ?? null : p.geometry);
const mismatchAt = (/** @type {any} */ p) => mismatch(p.profile?.attributes ?? {}, p.picks, buildSpaces({ profile: p.profile, geometry: geometryOf(p), rents: p.rents, city: p.city ?? null }));
/** The card worked out again here, with the picks and answers that still hold. @param {any} p what draftsFrom takes */
function rebuilt(p) {
  const { profile, rents, city = null, picks, liveHere = null } = p, geometry = geometryOf(p);
  const was = picks.said.liveHere ?? true, now = liveHere ?? was;
  const use = Object.fromEntries(Object.entries(picks.picks).filter(([id]) => now === was || !LIVED_IN.includes(id)));
  const attributes = { ...(profile?.attributes ?? {}) };
  for (const [k, v] of Object.entries(picks.owner)) attributes[k] = { ...attributes[k], value: v, tag: 'owner-confirmed', source: 'Owner' };
  return { use, now, was, r: buildSpaces({ profile: { attributes }, geometry, rents, city, answers: { ...picks.said, liveHere: now, use } }) };
}
/** Why draftsFrom gives no draft for these picks, to finish "Your estimate's spaces were not carried over: ". @param {any} p what draftsFrom takes */
export function whyNone(p) {
  const why = mismatchAt(p); if (why) return why;
  const { r, use } = rebuilt(p);
  if (r.notice) return 'the property record here does not show a home';
  return r.spaces.some((/** @type {any} */ s) => use[s.id]) ? 'the lookup here has no price to count for them' : 'the lookup here did not find those spaces';
}

/**
 * The drafts for a place: one per picked space that has a sourced price here too. Left out, never given a made-up price: a space with no price on
 * file, one the estimate does not count (an unconfirmed second home, a home only free if the owner moves out), and the other half of a pair
 * that cannot run together (pickBest's own rules).
 * @param {{profile:any, geometry?:any, rents:any, city?:any, picks:any, liveHere?:boolean|null}} p picks: readPicks(); liveHere: the owner's present answer, null when not given
 * @returns {Array<{space:string, type:string, title:string, quantity:number, sqft:number|null, sizeNote:string|null, price:number, unit:'month', mark:string|null, basis:string, sources:Array<{text:string,url:string}>}>}
 */
export function draftsFrom(p) {
  if (!p.picks || mismatchAt(p)) return [];
  const { r, use, now, was } = rebuilt(p);
  if (r.notice) return [];
  const mine = r.spaces.filter((/** @type {any} */ s) => use[s.id] || (now !== was && LIVED_IN.includes(s.id))), best = pickBest(mine, /** @type {any} */ (use)).picks;
  return mine.flatMap((/** @type {any} */ s) => {
    const u = best[s.id], n = u && named(s, u);
    if (!n) return [];
    // homes of different sizes: one draft for each size, at its own rent
    if (s.homes) return [...new Set(s.homes.filter((/** @type {any} */ h) => !h.kept).map((/** @type {any} */ h) => h.name))].map((name, i) => {
      const free = s.homes.filter((/** @type {any} */ h) => h.name === name && !h.kept), h = free[0], kept = r.best.livesIn && s.homes.find((/** @type {any} */ x) => x.kept);
      return { space: `units-${i + 1}`, type: n.type, title: h.beds === null ? n.title : `${name} home to rent`, quantity: free.length, sqft: null, sizeNote: null, price: h.monthly, unit: 'month',
        mark: [h.beds === null ? s.tag : '', kept ? `if you live in ${s.homes.filter((/** @type {any} */ x) => x.name === kept.name).length > 1 ? 'a' : 'the'} ${kept.name}` : ''].filter(Boolean).join(', ') || null, basis: String(s.basis ?? ''), sources: h.sources };
    });
    const sqft = s.sqft > 0 ? Math.round(s.sqft) : null, sizeNote = sqft ? s.sizeNote ?? null : null;
    const sized = sizeNote && s.id !== 'home' && u.id !== 'parking' && !/inferred/.test(s.tag ?? '') ? `size ${sizeNote}` : ''; // the price rests on that size
    return [{ space: s.id, ...n, quantity: u.count > 1 ? u.count : 1, sqft, sizeNote, price: u.each ?? u.monthly, unit: 'month',
      mark: [s.tag, sized, u.id === 'parking' ? '' : s.pricedAs, u.unconfirmed ? "rate's effective date not confirmed" : ''].filter(Boolean).join(', ') || null, basis: String(s.basis ?? ''), sources: u.sources.map((/** @type {any} */ x) => ({ text: String(x.text ?? x.publisher ?? ''), url: String(x.url ?? '') })) }];
  });
}
