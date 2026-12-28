// @ts-check
// The estimator's page switches: the only parts of its address (the ?query) that survive once the page has read the address out of it.
// A switch only turns on a reviewed, display-only feature; it never carries a number. Anything else in the query is dropped: the address
// itself (it is read once and cleared), and every money or rule value (price, fee, tax, nights): those come only from the owner typing
// them on the page or from the Host Console handover (core/handover.js), which checks them strictly. Pure: no I/O.

/** Switch name -> the one value that turns it on. Nothing else is kept. `feasible` and `spaces` are ON by default (OFF_VALUE turns them off); `listed` is OFF by default and is private-testing only (see ON_BY_DEFAULT). */
export const SWITCHES = Object.freeze({
  listed: 'insideairbnb', // listed Inside Airbnb asking prices (aggregated, CC BY 4.0): the reference card and, with feasibility, the estimates' prices. OFF unless named, and only works where the aggregate file is present
  spaces: '1', // "Your spaces": the address's rentable spaces, monthly prices and what to add (estimate/your-spaces.js). ON by default; ?spaces=0 turns it off
  feasible: '1', // feasibility before price: per-option rules, physical fit, conflicts, costs, and a realistic net from feasible options only
});
/** The one value that turns a switch off (the older page: ?feasible=0; ?listed=0 is accepted and is the same as leaving it out). */
export const OFF_VALUE = '0';
/**
 * Switches that are on when the address does not name them. `listed` is OFF: the derived Inside Airbnb aggregates are not published while
 * Inside Airbnb is asked whether publishing them fits its community guidelines (docs/listed-prices-private-testing.md).
 */
export const ON_BY_DEFAULT = Object.freeze({ listed: false, spaces: true, feasible: true });

/**
 * Settings that say what the owner controls, carried by a hand-off link (City Pretty, the summary's reopen link). Kept when the value is
 * exactly one of the allowed forms; they never carry a number used in a figure. scope: the whole property or one unit; unit: that unit's
 * label (only with scope=unit).
 */
export const SETTINGS = Object.freeze({
  scope: /^(whole|unit)$/,
  unit: /^[A-Za-z0-9][A-Za-z0-9-]{0,9}$/,
});

/** The ownership scope a link carries: {scope:'whole'|'unit', unit:string|null} or null. @param {string} search */
export function scopeFrom(search) {
  let q;
  try { q = new URLSearchParams(String(search ?? '').replace(/^\?/, '')); } catch { return null; }
  const one = (/** @type {string} */ k) => (q.getAll(k).length === 1 && SETTINGS[/** @type {keyof typeof SETTINGS} */ (k)].test(String(q.get(k))) ? String(q.get(k)) : null);
  const scope = one('scope');
  if (!scope) return null;
  return { scope: /** @type {'whole'|'unit'} */ (scope), unit: scope === 'unit' ? one('unit') : null };
}

/**
 * The query to keep in the address bar: only known switches with their exact "on" value, in a fixed order, then a valid ownership scope. '' when none.
 * @param {string} search location.search (with or without the leading "?")
 * @returns {string} "" or "?a=b&c=d"
 */
export function keptSearch(search) {
  let q;
  try { q = new URLSearchParams(String(search ?? '').replace(/^\?/, '')); } catch { return ''; }
  const keep = Object.entries(SWITCHES).filter(([k, v]) => q.getAll(k).length === 1 && (q.get(k) === v || q.get(k) === OFF_VALUE)).map(([k]) => [k, String(q.get(k))]);
  const sc = scopeFrom(search);
  if (sc) { keep.push(['scope', sc.scope]); if (sc.unit) keep.push(['unit', sc.unit]); }
  return keep.length ? `?${keep.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}` : '';
}

/** Is this switch on in the given query? Named with its on value: on; with '0': off; not named (or malformed): its default. @param {string} search @param {keyof typeof SWITCHES} name */
export function switchOn(search, name) {
  const kept = keptSearch(search).replace(/^\?/, '').split('&');
  if (kept.includes(`${name}=${SWITCHES[name]}`)) return true;
  if (kept.includes(`${name}=${OFF_VALUE}`)) return false;
  return ON_BY_DEFAULT[name] === true;
}

/** A parcel number as a link may carry it: 'lac-ain:<10 digits>', or 10 digits with or without dashes -> the 10 digits; else null. @param {string} v */
const parcelOf = (v) => { const m = /^(?:lac-ain:)?(\d{4})-?(\d{3})-?(\d{3})$/i.exec(String(v ?? '').trim()); return m ? `${m[1]}${m[2]}${m[3]}` : null; };

/**
 * Who the link says the property is, read from the query AND the fragment together (review #16): the parcel number, the ownership scope
 * and the unit. Strict: a malformed value, the same parameter more than once (even with the same value), or the query and the fragment
 * disagreeing is refused with a reason in `error`, and then nothing from the link is used. Never the first of several; never dropped silently.
 * @param {string} search location.search @param {string} hash location.hash
 * @returns {{parcel:string|null, scope:'whole'|'unit'|null, unit:string|null, error:string|null}}
 */
export function linkIdentity(search, hash) {
  const none = { parcel: null, scope: null, unit: null };
  /** @type {URLSearchParams[]} */ let parts;
  try { parts = [new URLSearchParams(String(search ?? '').replace(/^\?/, '')), new URLSearchParams(String(hash ?? '').replace(/^#/, ''))]; } catch { return { ...none, error: 'The link could not be read.' }; }
  const all = (/** @type {string} */ k) => parts.flatMap((p) => p.getAll(k));
  const fail = (/** @type {string} */ why) => ({ ...none, error: why });
  const shown = (/** @type {string} */ v) => String(v).slice(0, 40);
  const ps = all('parcel');
  if (ps.length > 1) return fail(`The link carries more than one parcel number (${ps.map(shown).join(', ')}), so none of them was opened.`);
  const parcel = ps.length ? parcelOf(ps[0]) : null;
  if (ps.length && !parcel) return fail(`The parcel number in the link (${shown(ps[0])}) is not a Los Angeles County parcel number, so nothing was opened from it.`);
  const sc = all('scope');
  if (sc.length > 1) return fail(`The link says more than one ownership scope (${sc.map(shown).join(', ')}), so it was not used.`);
  if (sc.length && !SETTINGS.scope.test(sc[0])) return fail(`The ownership scope in the link (${shown(sc[0])}) is not "whole" or "unit", so it was not used.`);
  const us = all('unit');
  if (us.length > 1) return fail(`The link names more than one unit (${us.map(shown).join(', ')}), so it was not used.`);
  if (us.length && (!SETTINGS.unit.test(us[0]) || sc[0] !== 'unit')) return fail(`The unit in the link (${shown(us[0])}) ${sc[0] !== 'unit' ? 'comes without scope=unit' : 'is not a unit label'}, so it was not used.`);
  return { parcel, scope: sc.length ? /** @type {'whole'|'unit'} */ (sc[0]) : null, unit: us.length ? us[0] : null, error: null };
}
