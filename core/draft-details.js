// @ts-check
// A draft listing made from the estimate (core/space-drafts.js): the details it starts with, where they came from, and whether the account
// already has the place (drafts are only made for a new one). Pure: no I/O, no clock, no storage.
import { sameAddress } from './recheck.js';

export const DRAFT_NOTE = 'Draft from your estimate \u2014 review before publishing';

/** A draft's size as the estimate's card says it, an inferred one marked so; '' when no size is known. @param {any} d */
export const sizeText = (d) => (d.sqft ? `About ${d.sqft.toLocaleString('en-US')} sq ft${d.sizeNote ? ` (${d.sizeNote})` : ''}` : '');
/** The listing details a draft starts with. `estimate` says where they came from and which space of which place it is. @param {any} d @param {string} placeId */
export const detailsFrom = (d, placeId) => ({ headline: d.title, description: d.sqft ? `${sizeText(d)}.` : '', price: String(d.price), unit: d.unit, rules: '', availability: '',
  estimate: { place: placeId, space: d.space, price: String(d.price), mark: d.mark, basis: d.basis, sources: d.sources } });

const FIELDS = ['headline', 'description', 'price', 'unit', 'rules', 'availability'];
/** A saved set of details, keeping where they came from; `reviewed` once the host changes anything. @param {any} before @param {any} after */
export function keepOrigin(before, after) {
  if (!before?.estimate) return after;
  const changed = FIELDS.some((k) => String(before[k] ?? '') !== String(after[k] ?? ''));
  return { ...after, estimate: { ...before.estimate, ...(changed ? { reviewed: true } : {}) } };
}

/** What to say under an unreviewed draft's price: where the figure is from and how sure it is; '' once reviewed. @param {any} details */
export function priceNote(details) {
  const e = details?.estimate;
  if (!e || e.reviewed || !e.price || e.price !== details.price) return '';
  const from = (Array.isArray(e.sources) ? e.sources : []).map((/** @type {any} */ x) => String(x?.text ?? '')).filter(Boolean).join('; ');
  return `Suggested price from your estimate${e.mark ? ` (${e.mark})` : ''}.${from ? ` Source: ${from}.` : ''}`;
}

const zip = (/** @type {any} */ p) => String(p.postal_code ?? '').slice(0, 5);
const whole = (/** @type {any} */ p) => [p.address, p.city, [p.state, p.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
/**
 * Does the account have this place already? The same address (core/recheck.js sameAddress), unit included; with the same ZIP the street is enough.
 * @param {any[]} places saved rows @param {{address?:any, city?:any, state?:any, postal_code?:any}} row
 */
export const isSaved = (places, row) => Boolean(row.address) && places.some((p) => Boolean(p.address)
  && (sameAddress(whole(p), whole(row)) || (zip(p) !== '' && zip(p) === zip(row) && sameAddress(String(p.address), String(row.address)))));
