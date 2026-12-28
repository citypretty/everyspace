// @ts-check
// "Check this address again" on a saved place: whether the record that was found is this place's, the whole row the check would save, and every
// difference between that row and the saved one. The list the host confirms is that difference and nothing else (recheckPlan).
// The lookup is the one a new scan makes (estimate/quick-scan.js), and which part of the lot is the host's stays core/lot-scope.js's
// decision; nothing here works either out again. Pure: no I/O.

import { distanceM } from './geometry.js';
import { sameWords } from './loose-address.js';
import { stripUnit, unitsMatch } from './parcel.js';

/** How far the record found may be from where the place was saved. Further away it is another property's. */
export const NEAR_M = 30;
/** A place without a marker has no record of an address edit, so its saved values can be kept only when the record is at the very spot it was saved. */
export const SAME_SPOT_M = 5;

/** @param {any} p @returns {{lat:number, lng:number}|null} */
const point = (p) => (Number.isFinite(p?.lat) && Number.isFinite(p?.lng) ? { lat: p.lat, lng: p.lng } : null);

/**
 * Is the record that was found this place's? Only when the address is matched to exactly one parcel and that parcel is where the place was
 * saved. Two places have no position of their own to compare with, and the match alone answers: one whose address the host has changed
 * since (`addressChanged`: the saved position is the old address's), and one saved while its part was unsaid (kept without a position).
 * @param {any} saved what is kept with the place @param {{identity?:any, profile?:any}|null} scan
 * @returns {{ok:boolean, reason:string|null}}
 */
export function recordIsPlace(saved, scan) {
  const yes = { ok: true, reason: null }, no = (/** @type {string|null} */ reason) => ({ ok: false, reason });
  if (scan?.identity?.status !== 'matched') return no(scan?.identity?.reason ?? null);
  if (saved?.addressChanged === true) return yes;
  const was = point(saved), is = point(scan?.profile?.attributes?.location?.value);
  if (!was) return saved?.scope === 'whole_unsaid' ? yes : no('This place was saved without a map position, so the record found cannot be compared with it.');
  if (!is) return no('The record found has no map position to compare with this place.');
  return distanceM(was, is) <= NEAR_M ? yes : no('The record found is not where this place was saved.');
}

/**
 * The same address written another way: a ZIP or ZIP+4 added or left out, "North" for "N", "#4" for "Unit 4". Two different
 * ZIPs, or a unit only one of them has, are two addresses. @param {string} a @param {string} b
 */
export function sameAddress(a, b) {
  const x = stripUnit(a), y = stripUnit(b);
  return (x.unit === null && y.unit === null || unitsMatch(x.unit, y.unit)) && (sameWords(x.address, y.address) || sameWords(y.address, x.address));
}

/** Still at the address the marker is for (`at`). When the text now leaves out its ZIP, `at` is kept, so that another ZIP typed later is compared
 * with it and not with the blank. @param {any} about @param {string} at @param {string} now */
function stillAt(about, at, now) {
  const { at: _, ...rest } = about;
  return sameWords(stripUnit(at).address, stripUnit(now).address) ? rest : { ...rest, at };
}

/**
 * What is kept with a place once its address was edited. Only a place that carries a marker (`scope`) is touched: for another address the marker
 * is taken off and kept, with the address it was for, in `was`; back at that address everything is as it was before the edit.
 * @param {any} about @param {string} before @param {string} after whole addresses @returns {any}
 */
export function aboutAfterEdit(about, before, after) {
  if (about?.addressChanged === true) return about.was && sameAddress(about.was.address, after) ? stillAt(about.was.about, about.was.address, after) : about;
  if (!about?.scope || !before) return about ?? null;
  const at = about.at ?? before;
  if (sameAddress(at, after)) return stillAt(about, at, after);
  const { at: _, ...marked } = about, { scope, homes, ...kept } = marked;
  return { ...kept, addressChanged: true, was: { address: at, about: marked } };
}

// ---------------------------------------------------------------- the row the check would save, and what differs

/** What is kept in `about` for the check itself and says nothing of the home. Adding it is not a change to anything saved. */
export const MARKER_FIELDS = Object.freeze(['scope', 'homes', 'at', 'addressChanged', 'was']);
/** An idea's figure and what goes with it: they come from one scan and are replaced or taken off together. */
const FIGURE = ['lowCents', 'highCents', 'rulesApplied', 'rulesCoverage', 'fromScan'];

/** @param {any} o @param {readonly string[]} names */
const without = (o, names) => Object.fromEntries(Object.entries(o ?? {}).filter(([k]) => !names.includes(k)));
/** The part the host's place already had, also when a change of address took the marker off; null when none was said. @param {any} about */
function partSaid(about) {
  const had = about?.was?.about ?? about;
  return had?.scope === 'unit' || had?.scope === 'whole' ? { scope: had.scope, homes: had.homes ?? null } : null;
}

/** An array's entries by a name that stays the same: its `key` or `id`, else its place in the list. @param {any[]} list @returns {Map<string, any>} */
function byId(list) {
  const out = new Map();
  list.forEach((x, i) => { const id = String(x?.key ?? x?.id ?? `#${i}`); let name = id; for (let n = 2; out.has(name); n++) name = `${id}#${n}`; out.set(name, x); });
  return out;
}
/** Every value in `v` by its path. A null, a missing field and an empty list or object are all "no value". @param {any} v @param {string[]} [path] @param {Map<string, any>} [out] */
function leaves(v, path = [], out = new Map()) {
  if (v === null || v === undefined) return out;
  if (typeof v !== 'object') return out.set(JSON.stringify(path), v);
  for (const [k, x] of Array.isArray(v) ? byId(v) : Object.entries(v)) leaves(x, [...path, k], out);
  return out;
}

/**
 * Every value that differs between two rows. Of MARKER_FIELDS only a part the host already said, or its count of homes, is compared: replacing
 * that is a change like any other.
 * @param {any} before @param {any} after @returns {Array<{path:string[], was:any, now:any}>} null: no value
 */
export function rowDiff(before, after) {
  const said = partSaid(before.about);
  const seen = (/** @type {any} */ row, /** @type {any} */ part) => leaves({ ...row, about: { ...without(row.about, MARKER_FIELDS), ...(said ? part : null) } });
  const a = seen(before, said), b = seen(after, { scope: after.about?.scope, homes: after.about?.homes });
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).map((k) => ({ path: JSON.parse(k), was: a.get(k) ?? null, now: b.get(k) ?? null }));
}

const LABELS = /** @type {Record<string,string>} */ ({ address: 'Address', 'about.type': 'Kind of home', 'about.bedrooms': 'Bedrooms', 'about.scope': 'Your part', 'about.homes': 'Homes on the lot', 'about.position': 'Map position' });
const WORDS = /** @type {Record<string,Record<string,string>>} */ ({ 'about.type': { house: 'House', condo: 'Condo' }, 'about.scope': { unit: 'One home', whole: 'The whole lot' } });
const FIELD = /** @type {Record<string,string>} */ ({ lowCents: 'low figure in cents', highCents: 'high figure in cents', rulesApplied: 'local rules applied', rulesCoverage: 'local rules on file', fromScan: 'figure from a scan', label: 'name', key: 'idea', lat: 'latitude', lng: 'longitude' });
const word = (/** @type {any} */ v) => (v === null ? null : v === true ? 'yes' : v === false ? 'no' : String(v));
const line = (/** @type {string} */ label, /** @type {string|null} */ was, /** @type {string|null} */ now, more = '') => `${label}: ${was === null ? `${now}, added` : now === null ? `${was}, removed` : `${was}, becomes ${now}`}${more}`;
/** Whole dollars, as everywhere on the page; cents only where two figures would otherwise read the same. */
const dollars = (/** @type {any} */ c, /** @type {boolean} */ cents) => (Number.isFinite(c) ? `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 })}` : 'not said');
/** @param {any} x an idea @returns {string|null} its figure in words */
function figure(x, cents = false) {
  if (!Number.isFinite(x?.lowCents) && !Number.isFinite(x?.highCents)) return null;
  const rules = x.rulesApplied === true ? 'applied' : x.rulesCoverage === 'no_rule_on_file' ? 'none on file' : 'not applied';
  return `${dollars(x.lowCents, cents)} to ${dollars(x.highCents, cents)} a year (local rules ${rules}${x.fromScan === true ? '' : '; not from a scan, so not shown'})`;
}

/**
 * The differences in plain words. Values that are read together (a position, an idea's figure) share a line; each line carries the paths it
 * stands for, and every path is on exactly one line.
 * @param {ReturnType<typeof rowDiff>} diff @param {any} before @param {any} after @returns {Array<{text:string, paths:string[][]}>}
 */
function inWords(diff, before, after) {
  const old = byId(before.ideas ?? []), next = byId(after.ideas ?? []);
  /** @type {Map<string, typeof diff>} */
  const groups = new Map();
  for (const d of diff) {
    const [top, id, field] = d.path;
    const whole = top === 'ideas' && (FIGURE.includes(field) || (['key', 'label'].includes(field) && !(old.has(id) && next.has(id))));
    const name = top === 'about' && ['lat', 'lng'].includes(id) ? ['about', 'position'] : whole ? ['ideas', id] : d.path;
    const k = JSON.stringify(name); groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  return [...groups].flatMap(([k, ds]) => {
    const name = JSON.parse(k), key = name.join('.'), one = (/** @type {string} */ text) => [{ text, paths: ds.map((d) => d.path) }];
    const apart = () => ds.map((d) => { // no words of its own: said field by field, never left out
      const idea = d.path[0] === 'ideas' ? old.get(d.path[1]) ?? next.get(d.path[1]) : null, field = d.path[d.path.length - 1];
      return { text: line(LABELS[d.path.join('.')] ?? `${idea?.label ?? idea?.key ?? d.path.slice(0, -1).join(' ')}, ${FIELD[field] ?? field}`, word(d.was), word(d.now)), paths: [d.path] };
    });
    if (key === 'about.position') {
      const p = point(before.about), q = point(after.about), at = (/** @type {any} */ x) => (x ? `${x.lat}, ${x.lng}` : null);
      return p || q ? one(line(LABELS[key], at(p), at(q))) : apart();
    }
    if (name.length === 2 && name[0] === 'ideas') {
      const x = old.get(name[1]), y = next.get(name[1]), label = String((x ?? y)?.label ?? (x ?? y)?.key ?? 'Idea'), f = figure(x), g = figure(y);
      if (!x) return one(`${label}: ${g ?? 'no figure'}, added as an idea`);
      if (!y) return one(`${label}: ${f ?? 'no figure'}, removed`);
      if (f === g) return figure(x, true) === figure(y, true) ? apart() : one(line(label, figure(x, true), figure(y, true)));
      return one(f === null ? `${label}: no figure, becomes ${g}` : line(label, f, g, g === null ? ' (the idea stays, without a figure)' : ''));
    }
    const say = (/** @type {any} */ v) => WORDS[key]?.[v] ?? word(v);
    return ds.length === 1 && LABELS[key] ? one(line(LABELS[key], say(ds[0].was), say(ds[0].now))) : apart();
  });
}

/**
 * Whether "Keep my saved values" can be offered, and what is said about it. It cannot when the saved values may not be this home's: after a change
 * of address; for one home, when they were not saved for one and the record is not one home's own; and for a place without a marker, when the
 * record is not at the spot where it was saved.
 * @param {{address:string|null, about:any}} before @param {{address?:string|null, about:any, source:string|null}} found as for recheckPlan
 * @returns {{ok:boolean, note:string, earlier:string|null}} `note`: what keeping does, or why it is not offered; `earlier`: one more line to show
 */
export function keepOffer(before, found) {
  const no = (/** @type {string} */ note) => ({ ok: false, note, earlier: null }), unmarked = !before.about?.scope;
  if (before.about?.addressChanged === true) return no('The address was changed after these values were saved. They belong to the earlier address, so they cannot be kept for this one.');
  if (found.about?.scope === 'unit' && partSaid(before.about)?.scope !== 'unit' && found.source !== 'record') return no('The saved values may be the whole lot’s, so they cannot be kept for one home on it.');
  if (unmarked) {
    const was = point(before.about), is = point(found.about);
    if (!was || !is || distanceM(was, is) > SAME_SPOT_M) return no('The record found is not at the exact spot where this place was saved. The saved values may be an earlier address’s, so they cannot be kept for this one.');
  }
  return { ok: true, earlier: unmarked ? 'If you changed the address since saving, these are the earlier address’s.' : null,
    note: (found.address ?? before.address) !== before.address ? 'Keeps your saved values; the unit you just chose is not saved.'
      : '“Keep my saved values” only notes which part of the lot is yours. Every other value stays as you saved it.' };
}

/**
 * The saved row with only the host's answer noted (MARKER_FIELDS), every saved value as it was; null when that cannot be offered (keepOffer).
 * The part they had already said is no new answer, so nothing at all is written over it, its count of homes included.
 * @param {{address:string|null, about:any, ideas:any[]}} before @param {any} about the marked `about` the check would save
 * @param {{address?:string|null, about:any, source:string|null}} found
 */
function keepRow(before, about, found) {
  if (!keepOffer(before, found).ok) return null;
  if (partSaid(before.about)?.scope === about?.scope) return before;
  return { ...before, about: { ...before.about, ...Object.fromEntries(Object.entries(about ?? {}).filter(([k]) => MARKER_FIELDS.includes(k))) } };
}

/**
 * The complete row the check would save (`after`), and every difference from the saved one in words (`changes`). Nothing else says what changes:
 * no changes means only MARKER_FIELDS are added, and any change is written only once the host has confirmed the list. `keep` is the row written
 * instead when they keep their saved values; null when that cannot be offered (keepOffer says why).
 * Whatever the lookup found takes the saved value's place in that row, also at the same address, so that a difference is listed and never dropped;
 * an idea without a figure now stays by name. Only a lookup that says nothing of the home leaves the saved values as they are. At the same address
 * and part, a count of homes this record does not give takes nothing away.
 * @param {{address:string|null, about:any, ideas:any[]}} before the row as the store has it
 * @param {{address?:string|null, about:any, ideas:any[], source:string|null}} found as a new scan would save it; `address` only with a unit the host
 *   named just now; `source`: core/lot-scope.js Part
 * @returns {{after:{address:string|null, about:any, ideas:any[]}, keep:{address:string|null, about:any, ideas:any[]}|null, changes:Array<{text:string, paths:string[][]}>}}
 */
export function recheckPlan(before, found) {
  const { scope, homes = null } = found.about ?? {}, said = partSaid(before.about), ideas = before.ideas ?? [];
  const none = { type: null, bedrooms: null, lat: null, lng: null }, own = without(before.about ?? none, MARKER_FIELDS);
  const after = { address: found.address ?? before.address, about: before.about, ideas };
  const kept = !found.about;
  if (!kept) {
    const same = before.about?.addressChanged !== true && said && (!scope || said.scope === scope), at = before.about?.at;
    after.about = { ...own, ...none, ...found.about, ...(same ? { scope: said.scope, homes: homes ?? said.homes } : {}), ...(at ? { at } : {}) };
    const next = new Map(found.ideas.map((x) => [x.key, x])), had = new Set(ideas.map((x) => x?.key));
    after.ideas = [...ideas.map((x) => {
      const n = next.get(x?.key);
      if (figure(n) !== null) return { ...x, ...n, label: x.label ?? n.label };
      return figure(x) === null ? x : without(x, FIGURE);
    }), ...found.ideas.filter((x) => !had.has(x.key))];
  }
  return { after, keep: keepRow(before, after.about, found), changes: inWords(rowDiff(before, after), before, after) };
}

/** Both stores (place id -> about, place id -> ideas) with this place's row put in exactly as it is, and every other place's untouched.
 * @param {{about:Record<string,any>, ideas:Record<string,any>}} stores @param {string} id @param {{about:any, ideas:any[]}} row */
export function putRow(stores, id, row) {
  const put = (/** @type {Record<string,any>} */ o, /** @type {any} */ v) => (v ? { ...o, [id]: v } : without(o, [id]));
  return { about: put(stores.about, row.about), ideas: put(stores.ideas, row.ideas?.length ? row.ideas : null) };
}
