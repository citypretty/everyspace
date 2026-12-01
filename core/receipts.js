// @ts-check
// Receipts: a host photographs a receipt, the details are read into an expense record, and the year's records are added up for
// their accountant. This file is the bookkeeping only: the fixed list of categories, how a read (from the receipt reader or from
// the host's own typing) is made safe, when a read must be checked by a person, the year's totals and the spreadsheet file.
// It is record keeping. It gives no tax advice, decides nothing about what may be claimed, and prepares no return.
// Pure and deterministic: nothing is fetched, the clock is not read, inputs are not mutated.

/**
 * The expense categories, in a fixed order. They are the expense lines of IRS Schedule E (Form 1040), Part I, lines 5 to 17 and 19,
 * so an accountant finds each total under a name they already use. Line 18 (depreciation) is left out: it is worked out, not read
 * from a receipt. Which line an expense belongs on is the host's and their accountant's call; the reader only suggests one.
 * The hints say what kind of receipt usually carries that name. They are plain descriptions, not rules.
 * @type {Readonly<Record<string, {label: string, hint: string}>>}
 */
export const RECEIPT_CATEGORIES = Object.freeze({
  advertising: { label: 'Advertising', hint: 'Paid promotion of the place: ads, a boosted listing, signs, listing photos' },
  auto_travel: { label: 'Auto and travel', hint: 'Getting to the place and back for the rental: fuel, parking, tolls, fares' },
  cleaning_maintenance: { label: 'Cleaning and maintenance', hint: 'Cleaners, laundry, pool care, yard care, pest control' },
  commissions: { label: 'Commissions', hint: 'A commission paid to an agent or a booking site' },
  insurance: { label: 'Insurance', hint: 'Insurance premiums for the place' },
  legal_professional: { label: 'Legal and other professional fees', hint: 'A lawyer, an accountant, a bookkeeper' },
  management_fees: { label: 'Management fees', hint: 'A property manager or a co-host' },
  mortgage_interest: { label: 'Mortgage interest', hint: "Interest on the loan for the place, from the lender's statement" },
  other_interest: { label: 'Other interest', hint: 'Interest on other borrowing for the rental' },
  repairs: { label: 'Repairs', hint: 'Fixing something that broke: a plumber, an appliance repair, parts for a fix' },
  supplies: { label: 'Supplies', hint: 'Things that get used up or replaced: soap, paper goods, linens, light bulbs' },
  taxes: { label: 'Taxes', hint: 'A tax bill for the place, such as property tax' },
  utilities: { label: 'Utilities', hint: 'Electricity, gas, water, trash, internet' },
  other: { label: 'Other', hint: 'Anything that fits none of the names above' },
});
export const RECEIPT_CATEGORY_IDS = Object.freeze(Object.keys(RECEIPT_CATEGORIES));

/**
 * A read whose confidence is under this is marked "check this", never shown as settled. Set from a trial on drawn receipts
 * (docs/receipts.md): the two wrong totals the reader gave came with confidence 0.3 to 0.5, and every right read was 0.8 or more.
 */
export const CHECK_BELOW = 0.7;
export const MAX_VENDOR = 80;
export const MAX_PLACE = 80;
/** A larger figure on a receipt is far more likely a misread than a real expense, so it is dropped and the host types it. */
export const MAX_DOLLARS = 1_000_000;
export const MIN_YEAR = 2000;
export const MAX_YEAR = 2100;
/** The fields a receipt carries, in the order the form shows them. */
export const RECEIPT_FIELDS = Object.freeze(['vendor', 'date', 'total', 'tax', 'category']);

/** @param {unknown} id @returns {id is string} */
export const isReceiptCategory = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(RECEIPT_CATEGORIES, id);
/** @param {unknown} id */
export const categoryLabel = (id) => (isReceiptCategory(id) ? RECEIPT_CATEGORIES[id].label : 'No category');

/** Plain text on one line: control characters out, runs of space collapsed, trimmed, capped. @param {unknown} v @param {number} max */
export const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '');

/**
 * A date as YYYY-MM-DD, or null. Only a real calendar day between MIN_YEAR and MAX_YEAR is kept.
 * @param {unknown} v @returns {string | null}
 */
export function toIsoDate(v) {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (y < MIN_YEAR || y > MAX_YEAR || mo < 1 || mo > 12 || d < 1) return null;
  const days = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return d <= days ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/**
 * An amount of dollars with two decimals, or null. Takes a number, or text as a person types it ("$1,309.00", "70", "6.5").
 * Never negative, never above MAX_DOLLARS, never a guess: text that is not plainly one amount is null.
 * @param {unknown} v @param {{zero?: boolean}} [opts] zero: whether 0 is an amount (a tax of 0 is; a total of 0 is not)
 * @returns {number | null}
 */
export function toDollars(v, opts = {}) {
  let n;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string') {
    const s = v.trim().replace(/^\$\s*/, '');
    if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(s)) return null;
    n = Number(s.replace(/,/g, ''));
  } else return null;
  if (!Number.isFinite(n) || n < 0 || n > MAX_DOLLARS) return null;
  const cents = Math.round(n * 100);
  if (cents === 0 && !opts.zero) return null;
  return cents / 100;
}

/**
 * @typedef {{vendor: string, date: string | null, total: number | null, tax: number | null, category: string | null}} ReceiptFields
 * @typedef {ReceiptFields & {confidence: number, source: 'reader' | 'owner'}} ReceiptRead
 * @typedef {ReceiptFields & {v: 1, id: string, place_id: string | null, place: string, checked: boolean,
 *   read: (ReceiptFields & {confidence: number}) | null, added_at: string | null}} ReceiptRecord
 */

/**
 * Make anything the reader (or a form, or a stored file) hands back safe: vendor as short plain text, the date as YYYY-MM-DD or
 * null, total and tax as dollars with two decimals or null, a category from the list or null, confidence from 0 to 1.
 * A tax larger than the total is dropped. The owner is always sure; the reader is only as sure as it said, and not at all when it
 * gave no usable number.
 * @param {unknown} raw
 * @param {'reader' | 'owner'} source
 * @returns {ReceiptRead}
 */
export function normalizeReceipt(raw, source) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? /** @type {Record<string, unknown>} */ (raw) : {};
  const total = toDollars(r.total);
  let tax = toDollars(r.tax, { zero: true });
  if (tax != null && total != null && tax > total) tax = null;
  const c = typeof r.confidence === 'number' ? r.confidence : typeof r.confidence === 'string' && r.confidence.trim() !== '' ? Number(r.confidence) : NaN;
  return {
    vendor: cleanText(r.vendor, MAX_VENDOR), date: toIsoDate(r.date), total, tax,
    category: isReceiptCategory(r.category) ? /** @type {string} */ (r.category) : null,
    confidence: source === 'owner' ? 1 : Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0,
    source: source === 'owner' ? 'owner' : 'reader',
  };
}

/**
 * Why a read must be looked at by a person before it is trusted: the reader was not sure (under CHECK_BELOW), or it gave no total,
 * or no date. An empty list means the read can be shown as a plain suggestion.
 * @param {{confidence?: number, total?: number | null, date?: string | null} | null | undefined} read
 * @returns {Array<'unsure' | 'no_total' | 'no_date'>}
 */
export function checkReasons(read) {
  if (!read || typeof read !== 'object') return [];
  /** @type {Array<'unsure' | 'no_total' | 'no_date'>} */ const out = [];
  if (!(Number(read.confidence) >= CHECK_BELOW)) out.push('unsure');
  if (read.total == null) out.push('no_total');
  if (read.date == null) out.push('no_date');
  return out;
}

/**
 * The owner's edits always win. `edits` holds only the fields the owner has typed or chosen (a field they cleared counts, as empty);
 * every other field keeps what the reader said. With no read, the fields the owner has not filled are empty.
 * @param {Partial<ReceiptFields> | null | undefined} read
 * @param {Record<string, unknown> | null | undefined} edits
 * @returns {ReceiptFields}
 */
export function applyEdits(read, edits) {
  const base = normalizeReceipt(read, 'reader');
  const e = edits && typeof edits === 'object' ? edits : {};
  /** @type {Record<string, unknown>} */ const merged = {};
  for (const f of RECEIPT_FIELDS) merged[f] = Object.prototype.hasOwnProperty.call(e, f) ? e[f] : base[f];
  const out = normalizeReceipt(merged, 'owner');
  return { vendor: out.vendor, date: out.date, total: out.total, tax: out.tax, category: out.category };
}

/** A receipt's id is also its file name in storage, so it is kept to lower-case letters and digits. @param {unknown} id @returns {id is string} */
export const isReceiptId = (id) => typeof id === 'string' && /^[a-z0-9]{8,40}$/.test(id);

/**
 * Where a receipt's two files live: `<user id>/<receipt id>.jpg` (the shrunk photo) and `<user id>/<receipt id>.json` (the record).
 * Null when either id could not be a single safe folder or file name.
 * @param {unknown} userId @param {unknown} id
 * @returns {{folder: string, photo: string, record: string} | null}
 */
export function receiptPaths(userId, id) {
  if (typeof userId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(userId) || !isReceiptId(id)) return null;
  return { folder: userId, photo: `${userId}/${id}.jpg`, record: `${userId}/${id}.json` };
}

/**
 * The record that is saved as the receipt's .json file. `fields` is what the form held when the owner pressed Save, so every
 * field in it is the owner's word. What the reader said is kept beside it, unchanged, for reference.
 * @param {{id: string, fields: unknown, read?: unknown, place_id?: unknown, place?: unknown, checked?: unknown, added_at?: unknown}} input
 * @returns {ReceiptRecord | null} null when the id is not usable
 */
export function makeRecord(input) {
  if (!input || !isReceiptId(input.id)) return null;
  const f = normalizeReceipt(input.fields, 'owner');
  const hasRead = input.read && typeof input.read === 'object' && !Array.isArray(input.read);
  const rd = hasRead ? normalizeReceipt(input.read, 'reader') : null;
  const placeId = typeof input.place_id === 'string' && /^[\w-]{1,64}$/.test(input.place_id) ? input.place_id : null;
  return {
    v: 1, id: input.id, vendor: f.vendor, date: f.date, total: f.total, tax: f.tax, category: f.category,
    place_id: placeId, place: placeId ? cleanText(input.place, MAX_PLACE) : '',
    checked: input.checked === true,
    read: rd ? { vendor: rd.vendor, date: rd.date, total: rd.total, tax: rd.tax, category: rd.category, confidence: rd.confidence } : null,
    added_at: typeof input.added_at === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]{5,12}Z$/.test(input.added_at) ? input.added_at : null,
  };
}

/**
 * A stored .json file read back into a record, with every field made safe again (a file is data, never trusted as it stands).
 * @param {unknown} value the parsed JSON @param {string} id the id from the file's name, which wins over any id inside the file
 * @returns {ReceiptRecord | null}
 */
export function parseRecord(value, id) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = /** @type {Record<string, unknown>} */ (value);
  return makeRecord({ id, fields: r, read: r.read, place_id: r.place_id, place: r.place, checked: r.checked, added_at: r.added_at });
}

/**
 * True while a saved receipt still wants a person's eye: it has no total or no date, or the reader's answer was one to check
 * (see checkReasons) and the owner has not yet said they checked it. A receipt typed by hand with a total and a date never does.
 * @param {Partial<ReceiptRecord> | null | undefined} rec
 */
export function needsCheck(rec) {
  if (!rec || typeof rec !== 'object') return true;
  if (toDollars(rec.total) == null || toIsoDate(rec.date) == null) return true;
  if (rec.checked === true) return false;
  return rec.read ? checkReasons(rec.read).length > 0 : false;
}

/** The year a receipt belongs to, from its date, or null when it has none. @param {{date?: string | null} | null | undefined} rec */
export const yearOf = (rec) => { const d = toIsoDate(rec?.date); return d ? Number(d.slice(0, 4)) : null; };

/** The years that have receipts, newest first. @param {Array<{date?: string | null}>} receipts @returns {number[]} */
export function yearsOf(receipts) {
  const ys = new Set();
  for (const r of Array.isArray(receipts) ? receipts : []) { const y = yearOf(r); if (y != null) ys.add(y); }
  return [...ys].sort((a, b) => b - a);
}

const cents = (v) => { const d = toDollars(v, { zero: true }); return d == null ? 0 : Math.round(d * 100); };

/**
 * One year's receipts added up: by category (in the fixed order, only categories that have a receipt, receipts with no category
 * last) and by place (largest first, receipts with no place last). A receipt with no total counts as a receipt and adds nothing.
 * Sums are done in whole cents. `toCheck` counts the year's receipts that still want a check; `undated` counts receipts in the
 * whole list that have no date and so are in no year at all.
 * @param {Array<Partial<ReceiptRecord>>} receipts
 * @param {number} year
 * @returns {{year: number, count: number, total: number, tax: number, toCheck: number, undated: number,
 *   byCategory: Array<{id: string | null, label: string, count: number, total: number}>,
 *   byPlace: Array<{place_id: string | null, place: string, count: number, total: number}>}}
 */
export function summarizeYear(receipts, year) {
  const all = (Array.isArray(receipts) ? receipts : []).filter((r) => r && typeof r === 'object');
  const mine = all.filter((r) => yearOf(r) === year);
  /** @type {Map<string | null, {count: number, cents: number}>} */ const cat = new Map();
  /** @type {Map<string | null, {place: string, count: number, cents: number}>} */ const place = new Map();
  let total = 0, tax = 0, toCheck = 0;
  for (const r of mine) {
    const c = cents(r.total);
    total += c; tax += cents(r.tax);
    if (needsCheck(r)) toCheck++;
    const k = isReceiptCategory(r.category) ? /** @type {string} */ (r.category) : null;
    const a = cat.get(k) ?? { count: 0, cents: 0 }; a.count++; a.cents += c; cat.set(k, a);
    const pk = typeof r.place_id === 'string' && r.place_id ? r.place_id : null;
    const b = place.get(pk) ?? { place: '', count: 0, cents: 0 }; b.count++; b.cents += c;
    if (pk && !b.place) b.place = cleanText(r.place, MAX_PLACE);
    place.set(pk, b);
  }
  const byCategory = [...RECEIPT_CATEGORY_IDS, null].filter((id) => cat.has(id))
    .map((id) => ({ id, label: categoryLabel(id), count: cat.get(id).count, total: cat.get(id).cents / 100 }));
  const byPlace = [...place].map(([place_id, v]) => ({ place_id, place: place_id ? v.place || 'A place' : 'No place chosen', count: v.count, total: v.cents / 100 }))
    .sort((a, b) => (a.place_id === null ? 1 : 0) - (b.place_id === null ? 1 : 0) || b.total - a.total || a.place.localeCompare(b.place, 'en'));
  return { year, count: mine.length, total: total / 100, tax: tax / 100, toCheck, undated: all.filter((r) => yearOf(r) == null).length, byCategory, byPlace };
}

/**
 * One spreadsheet cell. Text that a spreadsheet would run as a formula (it starts with = + - or @, or with a tab or a return)
 * gets a leading apostrophe, so it is shown as the text it is. A cell with a comma, a quote, a line break or outer spaces is quoted.
 * @param {unknown} v
 */
export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_HEADER = Object.freeze(['Date', 'Vendor', 'Category', 'Total', 'Tax', 'Place', 'Needs a check', 'Photo file']);

/**
 * The receipts as a spreadsheet file (CSV, one row each, oldest first, receipts with no date last). Amounts are plain numbers
 * with two decimals; an amount that is not known is an empty cell, never 0.
 * @param {Array<Partial<ReceiptRecord>>} receipts
 * @returns {string}
 */
export function toCsv(receipts) {
  const amount = (v, zero) => { const d = toDollars(v, { zero }); return d == null ? '' : d.toFixed(2); };
  const rows = (Array.isArray(receipts) ? receipts : []).filter((r) => r && typeof r === 'object')
    .map((r, i) => ({ r, i, d: toIsoDate(r.date) }))
    .sort((a, b) => (a.d == null ? 1 : 0) - (b.d == null ? 1 : 0) || (a.d ?? '').localeCompare(b.d ?? '') || a.i - b.i)
    .map(({ r, d }) => [d ?? '', cleanText(r.vendor, MAX_VENDOR), isReceiptCategory(r.category) ? categoryLabel(r.category) : '', amount(r.total, false), amount(r.tax, true),
      r.place_id ? cleanText(r.place, MAX_PLACE) : '', needsCheck(r) ? 'yes' : '', isReceiptId(r.id) ? `${r.id}.jpg` : '']);
  return [[...CSV_HEADER], ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
