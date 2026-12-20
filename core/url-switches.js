// @ts-check
// The estimator's page switches: the only parts of its address (the ?query) that survive once the page has read the address out of it.
// A switch only turns on a reviewed, display-only feature; it never carries a number. Anything else in the query is dropped: the address
// itself (it is read once and cleared), and every money or rule value (price, fee, tax, nights): those come only from the owner typing
// them on the page or from the Host Console handover (core/handover.js), which checks them strictly. Pure: no I/O.

/** Switch name -> the one value that turns it on. Nothing else is kept. */
export const SWITCHES = Object.freeze({
  listed: 'insideairbnb', // listed Inside Airbnb asking prices next to the accommodation options (estimate/app.js fillAskingPrices)
  feasible: '1', // feasibility before price: per-option rules, physical fit, conflicts, costs, and a realistic net from feasible options only
});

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
  const keep = Object.entries(SWITCHES).filter(([k, v]) => q.getAll(k).length === 1 && q.get(k) === v);
  const sc = scopeFrom(search);
  if (sc) { keep.push(['scope', sc.scope]); if (sc.unit) keep.push(['unit', sc.unit]); }
  return keep.length ? `?${keep.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}` : '';
}

/** Is this switch on in the given query? @param {string} search @param {keyof typeof SWITCHES} name */
export function switchOn(search, name) {
  return keptSearch(search).replace(/^\?/, '').split('&').includes(`${name}=${SWITCHES[name]}`);
}
