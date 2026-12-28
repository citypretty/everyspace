// @ts-check
// An address the identity rule (core/property-identity.js) could not read or find as typed ("100 Broadway Los Angeles": no street type and no
// comma, so where the street ends cannot be told). The county locator's single-line mode is asked once, and its answers are either exactly the
// words typed, or suggestions for the visitor to choose from. A house is never chosen for them: only an answer with every word typed, in the
// same order, and none added but a state or ZIP, is used without asking, and it still has to match one county parcel exactly afterwards.
// Never throws; the clock and fetch are injected.
import { parseStreet, normalizeWords } from './parcel.js';
import { resolveProperty, withCommas } from './property-identity.js';
import { addressesFor } from './providers/la-cams-address.js';

/** Most suggestions shown. */
export const MAX_SUGGESTIONS = 6;

/** The words of an address, spelt one way ("North Sample Avenue" = "N Sample Ave"), split from a final state and ZIP. @param {string} a */
function words(a) {
  const w = normalizeWords(a).filter((x) => !/^(USA|US)$/.test(x));
  const zip = w.length > 2 && /^\d{5}(-\d{4})?$/.test(w[w.length - 1]) ? /** @type {string} */ (w.pop()).slice(0, 5) : null;
  if (/^(CA|CALIFORNIA)$/.test(w[w.length - 1] ?? '')) w.pop();
  return { line: w.join(' '), zip };
}

/** Is `found` the address typed, word for word? A ZIP typed must agree; a ZIP not typed may be added. @param {string} typed @param {string} found */
export function sameWords(typed, found) {
  const t = words(typed), f = words(found);
  return t.line === f.line && (!t.zip || t.zip === f.zip);
}

/**
 * @param {string} typed the address without its unit
 * @param {any} deps {fetch, now, timeoutMs}
 * @returns {Promise<{exact:string|null, suggestions:string[]}>} `exact` only when one single answer is the address typed
 */
export async function findLoose(typed, deps) {
  const none = { exact: null, suggestions: [] };
  const line = String(typed ?? '').replace(/\s+/g, ' ').trim();
  // only what an address can hold is sent, and only with a house number and a street word
  if (line.length > 200 || !/^\d{1,6}[A-Za-z]? [\w .,#'&/-]*[A-Za-z]{2}/.test(line) || !/^[\w .,#'&/-]+$/.test(line)) return none;
  try {
    const r = await addressesFor(line, deps);
    if (!r.ok) return none;
    const same = r.addresses.filter((a) => sameWords(line, a));
    if (same.length === 1) return { exact: same[0], suggestions: [] };
    const no = parseStreet(line)?.num;
    const own = r.addresses.filter((a) => parseStreet(a.split(',')[0])?.num === no); // the number typed first, then the nearest others
    return { exact: null, suggestions: [...own, ...r.addresses.filter((a) => !own.includes(a))].slice(0, MAX_SUGGESTIONS) };
  } catch { return none; }
}

/** The identity codes that mean "this text was not found as an address", as opposed to "found, but ask" or "the service is down". */
const NOT_READ = new Set(['bad_query', 'no_such_address']);

/** An identity answer that offers addresses to choose from. None is assumed. @param {any} id @param {string[]} addresses */
export const withSuggestions = (id, addresses) => (addresses.length ? { ...id, status: 'needs_confirmation', code: 'address_suggestions', property: null,
  reason: `We could not find that exact address. ${addresses.length === 1 ? 'Is it this one' : 'Is it one of these'}?`,
  candidates: addresses.map((a) => ({ key: null, parcelId: null, address: a, siteAddress: a, unit: null, city: null, useDescription: null, lat: null, lng: null, differsBy: [] })), candidateCount: addresses.length } : id);

/**
 * resolveProperty for typed text: the commas are put in where the text leaves no doubt, and an address that still cannot be read or found is asked
 * of the county locator. `address` is the text every later step must use (the city check in core/place-check.js reads the city from its commas).
 * @param {any} input what resolveProperty takes, with an address @param {any} deps
 * @returns {Promise<{id:any, address:string}>}
 */
export async function resolveTyped(input, deps) {
  const address = withCommas(input.address) ?? input.address;
  const id = await resolveProperty({ ...input, address }, deps);
  if (input.parcel || !NOT_READ.has(id.code)) return { id, address };
  const { exact, suggestions } = await findLoose(input.address, { ...deps, timeoutMs: 5000 });
  if (exact) return { id: await resolveProperty({ ...input, address: exact }, deps), address: exact };
  return { id: withSuggestions(id, suggestions), address };
}
