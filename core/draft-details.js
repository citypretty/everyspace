// @ts-check
// A draft listing made from the estimate (core/space-drafts.js): the details it starts with, where they came from, and which spaces a place
// already has, so that nothing is added twice. Pure: no imports, no I/O, no clock, no storage.

export const DRAFT_NOTE = 'Draft from your estimate \u2014 review before publishing';

/** A draft's size as the estimate's card says it, an inferred one marked so; '' when no size is known. @param {any} d */
export const sizeText = (d) => (d.sqft ? `About ${d.sqft.toLocaleString('en-US')} sq ft${d.sizeNote ? ` (${d.sizeNote})` : ''}` : '');
/** The listing details a draft starts with. `estimate` says where they came from and which space of which place it is. @param {any} d @param {string} placeId */
export const detailsFrom = (d, placeId) => ({ headline: d.title, description: d.sqft ? `${sizeText(d)}.` : '', price: String(d.price), unit: d.unit, rules: '', availability: '',
  estimate: { place: placeId, space: d.space, price: String(d.price), mark: d.mark, basis: d.basis, sources: d.sources, notWith: d.notWith } });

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

const plain = (/** @type {any} */ v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** The saved place at this address, unit included; null when there is none. @param {any[]} places saved rows @param {{address?:any, city?:any, postal_code?:any}} row */
export function savedPlace(places, row) {
  const street = plain(row.address), zip = String(row.postal_code ?? '').slice(0, 5), city = plain(row.city);
  if (!street) return null;
  return places.find((p) => { const z = String(p.postal_code ?? '').slice(0, 5); return plain(p.address) === street && (z && zip ? z === zip : plain(p.city) === city); }) ?? null;
}

/**
 * Is a space there already that cannot run together with this draft (the whole home beside rooms that stand on their own, say)? Then the draft is
 * not offered. Rooms where the whole home is already listed are offered: they are saved inside that home, so a booking of either blocks the other.
 * @param {any} d a draft @param {Array<{category:string, from?:string|null, notWith?:string[]}>} existing
 */
export const rivalThere = (d, existing) => existing.some((e) => !(d.space === 'rooms' && e.category === 'entire_home') && (d.notWith.includes(e.from) || (e.notWith ?? []).includes(d.space)
  || (d.space === 'home' && e.category === 'private_room')));

/** The listing of the whole home a place already has, for rooms to be saved inside; null when there is none. @param {any[]} spaces saved rows, oldest first @param {string} placeId */
export const homeAt = (spaces, placeId) => spaces.find((s) => s.property_id === placeId && s.category === 'entire_home')?.id ?? null;

/**
 * Which wanted spaces the place already has: the same space of the estimate, else one of the same kind that no other wanted space has taken
 * (on another device the estimate's own mark is not there, and the host may have renamed it).
 * @param {Array<{ref:string, type:string, title:string, draft?:any}>} wanted @param {Array<{id:string, category:string, title:string, from?:string|null}>} existing
 * @returns {Map<string,string>} ref -> the id of the space that is there
 */
export function alreadyThere(wanted, existing) {
  /** @type {Map<string,string>} */ const out = new Map(); const free = new Set(existing);
  const take = (/** @type {any} */ w, /** @type {(e:any)=>boolean} */ is) => { if (out.has(w.ref)) return; const e = [...free].find(is); if (e) { out.set(w.ref, e.id); free.delete(e); } };
  for (const w of wanted) if (w.draft) take(w, (e) => e.from === w.draft.space);
  for (const w of wanted) take(w, (e) => !e.from && e.category === w.type && plain(e.title) === plain(w.title));
  for (const w of wanted) if (w.type !== 'other') take(w, (e) => !(w.draft && e.from) && e.category === w.type);
  return out;
}
