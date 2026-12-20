// @ts-check
// The Host Console's owner screens (Inbox, Prices, Expenses and earnings, owner date holds), as pure functions. No I/O, no clock
// unless one is passed in. Every figure here comes from the owner's own entries; nothing is estimated or filled in.

// ---------------------------------------------------------------- money
/** "$1,234.50", "1234.5", "1,234" -> cents; anything else (empty, negative, letters, ",250", "1,23") -> null.
 * Thousands commas must group exactly three digits after a leading group of one to three. */
export function parseMoney(text) {
  const t = String(text ?? '').trim().replace(/^\$\s*/, '');
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(t)) return null;
  const plain = t.replace(/,/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(plain)) return null;
  return Math.round(Number(plain) * 100);
}
/** cents -> "1234.50" (for CSV: no symbol, no thousands separator) */
export const plainDollars = (cents) => (Number(cents) / 100).toFixed(2);

// ---------------------------------------------------------------- dates
/** "2027-01-14", "1/14/2027", "01/14/27" -> "2027-01-14"; anything else -> null. */
export function parseDay(text) {
  const t = String(text ?? '').trim();
  let y, m, d;
  let x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (x) [, y, m, d] = x.map(Number);
  else if ((x = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t))) { m = Number(x[1]); d = Number(x[2]); y = Number(x[3]); if (y < 100) y += 2000; }
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- CSV
/**
 * RFC 4180, strictly: commas or tabs (a paste from a spreadsheet), a quoted cell may hold commas, line breaks and "" for a quote.
 * Returns trimmed cells per row (blank lines dropped), the line each row starts on, and errors for a broken CSV: a quote that is
 * never closed, text after a closing quote, or a quote inside an unquoted cell. A caller refuses the paste when there are errors,
 * because a broken quote shifts every later row.
 * @returns {{rows: string[][], lines: number[], errors: string[]}}
 */
export function readCsv(text) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const first = src.split('\n')[0];
  const sep = !first.includes(',') && first.includes('\t') ? '\t' : ',';
  const rows = [], lines = [], errors = [];
  let row = [], cell = '', quoted = false, closed = false, line = 1, rowLine = 1, quoteLine = 1;
  const endCell = () => { row.push(cell.trim()); cell = ''; closed = false; };
  const endRow = () => { endCell(); if (row.some((x) => x !== '')) { rows.push(row); lines.push(rowLine); } row = []; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else { cell += c; if (c === '\n') line++; }
    } else if (c === sep) endCell();
    else if (c === '\n') { endRow(); line++; rowLine = line; }
    else if (closed) { if (c.trim()) { errors.push(`Line ${line}: there is text after a closing quote. Put the whole cell in quotes.`); break; } }
    else if (c === '"') {
      if (cell.trim() !== '') { errors.push(`Line ${line}: there is a quote inside a cell. Put the whole cell in quotes and double the quote ("").`); break; }
      quoted = true; cell = ''; quoteLine = line;
    } else cell += c;
  }
  if (quoted) errors.push(`Line ${quoteLine}: a quote is opened but not closed, so the rows after it cannot be read.`);
  if (!errors.length) endRow();
  return errors.length ? { rows: [], lines: [], errors } : { rows, lines, errors };
}
/** The rows of readCsv (empty when the CSV is broken). */
export const parseCsv = (text) => readCsv(text).rows;

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  if (/^-?\d+(\.\d+)?$/.test(s)) return s; // a plain number, negative ones included
  // a formula may hide behind spaces, tabs, line breaks or other control characters
  const risky = /^[\s\u0000-\u001f]*[=+\-@]/.test(s) || /^[\t\r]/.test(s);
  return risky || /[",\n\r]/.test(s) ? `"${(risky ? `'${s}` : s).replace(/"/g, '""')}"` : s;
};
/** rows of cells -> CSV text. A cell whose first visible character is = + - @ is quoted and prefixed with ' so a spreadsheet never runs it. */
export const toCsv = (rows) => `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const HEAD = {
  date: ['date', 'day', 'paid on', 'paid', 'incurred on', 'earned on', 'payout date'],
  amount: ['amount', 'cost', 'total', 'expense'],
  category: ['category', 'type', 'what'],
  space: ['space', 'listing', 'room'],
  place: ['place', 'property', 'address'],
  note: ['note', 'notes', 'description', 'memo'],
  site: ['site', 'channel', 'platform'],
  gross: ['gross', 'guest paid', 'gross earnings', 'gross amount'],
  net: ['net', 'net payout', 'net amount', 'paid to me', 'paid out to me'],
  vague: ['payout', 'amount', 'total', 'paid out', 'earnings'],
  fee: ['fee', 'site fee', 'host fee', 'service fee', 'platform fee'],
  cleaning: ['cleaning', 'cleaning fee'],
  tax: ['tax', 'taxes', 'occupancy tax'],
};
function columns(header, want) {
  const h = header.map(norm); const out = {}, twice = [];
  for (const k of want) {
    const hits = h.flatMap((x, i) => (HEAD[k].includes(x) ? [i] : []));
    if (hits.length) out[k] = hits[0];
    if (hits.length > 1) twice.push(hits.map((i) => `"${header[i]}"`).join(' and '));
  }
  return { col: out, twice };
}
/** The data rows of a pasted CSV with their row numbers, after the checks every paste shares. */
function body(text, what) {
  const { rows: all, lines, errors } = readCsv(text);
  if (errors.length) return { errors: [`${errors[0]} Nothing was read.`] };
  if (!all.length) return { errors: [`Nothing to read: paste a header row and at least one ${what}.`] };
  const width = all[0].length;
  const data = [], bad = [];
  all.slice(1).forEach((r, i) => {
    const n = i + 2; // row number as the owner counts them (header = row 1)
    if (r.length !== width) bad.push(`Row ${n}: it has ${r.length} cells but the header has ${width}. A comma inside an amount or a note needs quotes ("1,234.56").`);
    else data.push({ r, n, line: lines[i + 1] });
  });
  return { header: all[0], data, bad, errors: [] };
}
/** A space named in a CSV row, by its title (or "<place> / <title>"); null when none or more than one match. */
function findSpace(name, spaces, properties) {
  const n = norm(name); if (!n) return null;
  const hits = spaces.filter((s) => norm(s.title) === n || norm(`${properties.find((p) => p.id === s.property_id)?.title ?? ''} / ${s.title}`) === n);
  return hits.length === 1 ? hits[0] : null;
}
function findPlace(name, properties) {
  const n = norm(name); if (!n) return null;
  const hits = properties.filter((p) => norm(p.title) === n || norm(p.address) === n);
  return hits.length === 1 ? hits[0] : null;
}

export const EXPENSE_CATEGORIES = Object.freeze([
  ['cleaning', 'Cleaning'], ['supplies', 'Supplies'], ['repairs', 'Repairs and upkeep'], ['utilities', 'Utilities'],
  ['insurance', 'Insurance'], ['furnishing', 'Furniture and equipment'], ['fees', 'Fees and permits'], ['taxes', 'Taxes'], ['other', 'Other'],
]);
const CATEGORY_KEYS = new Set(EXPENSE_CATEGORIES.map(([k]) => k));
const categoryOf = (text) => {
  const n = norm(text); if (!n) return 'other';
  const hit = EXPENSE_CATEGORIES.find(([k, label]) => n === k || n === norm(label));
  return hit ? hit[0] : (CATEGORY_KEYS.has(n) ? n : null);
};

/**
 * Expenses pasted as CSV. Header row required: date, amount, and any of category, space, place, note.
 * A row with a space is booked to that space (and its place); a row with only a place to the whole place; with neither, to the
 * only place when there is exactly one. Returns the rows ready to store and a sentence per row that could not be read.
 * @param {string} text @param {{spaces: any[], properties: any[]}} ctx
 */
export function parseExpenseCsv(text, { spaces = [], properties = [] } = {}) {
  const rows = [];
  const b = body(text, 'expense');
  if (b.errors.length) return { rows, errors: b.errors, totals: { rows: 0, amount_cents: 0 } };
  const { col, twice } = columns(b.header, ['date', 'amount', 'category', 'space', 'place', 'note']);
  if (col.date == null || col.amount == null) return { rows, errors: ['The first row must name the columns, with at least "date" and "amount".'], totals: { rows: 0, amount_cents: 0 } };
  if (twice.length) return { rows, errors: [`More than one column means the same thing (${twice[0]}). Keep one.`], totals: { rows: 0, amount_cents: 0 } };
  const errors = [...b.bad];
  b.data.forEach(({ r, n: line }) => {
    const get = (k) => (col[k] == null ? '' : r[col[k]] ?? '');
    const day = parseDay(get('date')); const cents = parseMoney(get('amount')); const category = categoryOf(get('category'));
    if (!day) return errors.push(`Row ${line}: the date "${get('date')}" is not a date (use 2027-01-14).`);
    if (cents == null) return errors.push(`Row ${line}: the amount "${get('amount')}" is not an amount.`);
    if (!category) return errors.push(`Row ${line}: "${get('category')}" is not one of the categories.`);
    let space = null, place = null;
    if (get('space')) { space = findSpace(get('space'), spaces, properties); if (!space) return errors.push(`Row ${line}: no single space is called "${get('space')}".`); place = properties.find((p) => p.id === space.property_id) ?? null; }
    else if (get('place')) { place = findPlace(get('place'), properties); if (!place) return errors.push(`Row ${line}: no single place is called "${get('place')}".`); }
    else if (properties.length === 1) place = properties[0];
    else return errors.push(`Row ${line}: say which place or space it is for.`);
    rows.push({ property_id: place?.id ?? null, space_id: space?.id ?? null, category, amount_cents: cents, incurred_on: day, note: get('note').slice(0, 200) || null });
  });
  errors.sort((a, b2) => Number(/\d+/.exec(a)?.[0]) - Number(/\d+/.exec(b2)?.[0]));
  return { rows, errors, totals: { rows: rows.length, amount_cents: rows.reduce((t, x) => t + x.amount_cents, 0) } };
}

/**
 * Payouts pasted as CSV (what a site paid out, entered by the owner). Header row required: date, space, and "gross" (what the
 * guest paid) or "net" (what reached the owner), or both; optional site, fee, cleaning, tax. A column called only "payout",
 * "amount" or "total" is refused: it could be either. net = gross - fee - cleaning - tax (the database works it out the same
 * way); with only net, gross = net + fee + cleaning + tax; with both, they must agree.
 */
export function parsePayoutCsv(text, { spaces = [], properties = [], sites = {} } = {}) {
  const rows = []; const none = { rows: 0, gross_cents: 0, net_cents: 0 };
  const b = body(text, 'payout');
  if (b.errors.length) return { rows, errors: b.errors, totals: none };
  const { col, twice } = columns(b.header, ['date', 'space', 'site', 'gross', 'net', 'vague', 'fee', 'cleaning', 'tax']);
  if (col.vague != null) return { rows, errors: [`The column "${b.header[col.vague]}" could be what guests paid (gross) or what the site paid you (net). Rename it "gross" or "net".`], totals: none };
  if (col.date == null || col.space == null || (col.gross == null && col.net == null)) return { rows, errors: ['The first row must name the columns, with at least "date", "space" and "gross" or "net".'], totals: none };
  if (twice.length) return { rows, errors: [`More than one column means the same thing (${twice[0]}). Keep one.`], totals: none };
  const errors = [...b.bad];
  const siteKey = (t) => { const n = norm(t); if (!n) return null; const hit = Object.entries(sites).find(([k, name]) => n === k || n === norm(name)); return hit ? hit[0] : undefined; };
  b.data.forEach(({ r, n: line }) => {
    const get = (k) => (col[k] == null ? '' : r[col[k]] ?? '');
    const day = parseDay(get('date'));
    const part = (k) => (get(k) === '' ? 0 : parseMoney(get(k)));
    const fee = part('fee'), cleaning = part('cleaning'), tax = part('tax');
    const given = col.gross != null ? parseMoney(get('gross')) : null, net = col.net != null ? parseMoney(get('net')) : null;
    if (!day) return errors.push(`Row ${line}: the date "${get('date')}" is not a date (use 2027-01-14).`);
    if (col.gross != null && given == null) return errors.push(`Row ${line}: the gross "${get('gross')}" is not an amount.`);
    if (col.net != null && net == null) return errors.push(`Row ${line}: the net "${get('net')}" is not an amount.`);
    if (fee == null || cleaning == null || tax == null) return errors.push(`Row ${line}: a fee, cleaning or tax amount is not an amount.`);
    const gross = given ?? /** @type {number} */ (net) + fee + cleaning + tax;
    if (given != null && net != null && given - fee - cleaning - tax !== net) return errors.push(`Row ${line}: gross minus fees, cleaning and tax does not add up to the net.`);
    if (fee + cleaning + tax > gross) return errors.push(`Row ${line}: the fees, cleaning and tax add up to more than the gross.`);
    const space = findSpace(get('space'), spaces, properties); if (!space) return errors.push(`Row ${line}: no single space is called "${get('space')}".`);
    const site = siteKey(get('site')); if (site === undefined) return errors.push(`Row ${line}: "${get('site')}" is not a site Everyspace knows.`);
    rows.push({ property_id: space.property_id, space_id: space.id, channel_key: site, gross_cents: gross, platform_fee_cents: fee, cleaning_cents: cleaning, tax_cents: tax, earned_on: day, source: 'csv' });
  });
  errors.sort((a, b2) => Number(/\d+/.exec(a)?.[0]) - Number(/\d+/.exec(b2)?.[0]));
  return { rows, errors, totals: { rows: rows.length, gross_cents: rows.reduce((t, x) => t + x.gross_cents, 0),
    net_cents: rows.reduce((t, x) => t + x.gross_cents - x.platform_fee_cents - x.cleaning_cents - x.tax_cents, 0) } };
}

// ---------------------------------------------------------------- loading every row
/**
 * Reads a table page by page until a page comes back empty, so a server that returns fewer rows than asked for (a row cap)
 * never cuts the list short. The caller orders the query by a unique key. Stops at `max` rows (complete: false) or at the
 * first error (complete: false, error kept); the rows read so far are returned either way.
 * @param {(from: number, to: number) => Promise<{data: any[]|null, error: any}>} page
 * @param {{pageSize?: number, max?: number}} [o]
 */
export async function fetchAllPages(page, { pageSize = 1000, max = 50000 } = {}) {
  const rows = [];
  for (;;) {
    if (rows.length > max) return { rows: rows.slice(0, max), complete: false, error: null }; // one row past max was asked for, to tell
    const { data, error } = await page(rows.length, rows.length + Math.min(pageSize, max - rows.length + 1) - 1);
    if (error) return { rows, complete: false, error };
    if (!data?.length) return { rows, complete: true, error: null };
    rows.push(...data);
  }
}

// ---------------------------------------------------------------- earnings from the owner's own entries
/**
 * Per month and per space: gross, the site's fees, cleaning and tax passed on, the owner's expenses, and net.
 * An expense booked to a whole place (no space) is its own row, "Shared costs". Months newest first.
 * @param {{payouts: any[], expenses: any[], spaces: any[], properties: any[]}} d
 */
export function earningsSummary({ payouts = [], expenses = [], spaces = [], properties = [], incompleteFrom = null }) {
  const months = new Map();
  const cell = (month, key, label, placeId) => {
    if (!months.has(month)) months.set(month, new Map());
    const m = months.get(month);
    if (!m.has(key)) m.set(key, { key, label, placeId, gross: 0, siteFees: 0, passedOn: 0, expenses: 0, net: 0, payouts: 0 });
    return m.get(key);
  };
  const spaceLabel = (id) => { const s = spaces.find((x) => x.id === id); if (!s) return { label: 'A removed space', placeId: null }; const p = properties.find((x) => x.id === s.property_id); return { label: properties.length > 1 && p ? `${p.title} / ${s.title}` : s.title, placeId: s.property_id }; };
  const placeLabel = (id) => `Shared costs: ${properties.find((x) => x.id === id)?.title ?? 'a removed place'}`;
  for (const r of payouts) {
    const month = String(r.earned_on ?? '').slice(0, 7); if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const key = r.space_id ? `s:${r.space_id}` : `p:${r.property_id}`;
    const { label, placeId } = r.space_id ? spaceLabel(r.space_id) : { label: placeLabel(r.property_id), placeId: r.property_id };
    const c = cell(month, key, label, placeId);
    c.gross += Number(r.gross_cents) || 0; c.siteFees += Number(r.platform_fee_cents) || 0; c.passedOn += (Number(r.cleaning_cents) || 0) + (Number(r.tax_cents) || 0); c.payouts++;
  }
  for (const e of expenses) {
    const month = String(e.incurred_on ?? '').slice(0, 7); if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const key = e.space_id ? `s:${e.space_id}` : `p:${e.property_id}`;
    const { label, placeId } = e.space_id ? spaceLabel(e.space_id) : { label: placeLabel(e.property_id), placeId: e.property_id };
    cell(month, key, label, placeId).expenses += Number(e.amount_cents) || 0;
  }
  return [...months].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([month, m]) => {
    const rows = [...m.values()].map((c) => ({ ...c, net: c.gross - c.siteFees - c.passedOn - c.expenses }))
      .sort((a, b) => (a.key[0] === b.key[0] ? a.label.localeCompare(b.label) : a.key[0] === 's' ? -1 : 1));
    const total = rows.reduce((t, r) => ({ gross: t.gross + r.gross, siteFees: t.siteFees + r.siteFees, passedOn: t.passedOn + r.passedOn, expenses: t.expenses + r.expenses, net: t.net + r.net }), { gross: 0, siteFees: 0, passedOn: 0, expenses: 0, net: 0 });
    // incompleteFrom (YYYY-MM): not every entry of this month and the ones before it could be loaded
    return { month, rows, total, incomplete: Boolean(incompleteFrom && month <= incompleteFrom) };
  });
}
/** The summary as CSV, one line per month and space. Refused while any month is incomplete: an export is never silently short. */
export function earningsCsv(summary) {
  if (summary.some((m) => m.incomplete)) throw new Error('Some months are incomplete (not every entry could be loaded), so nothing was exported.');
  const rows = [['month', 'space', 'gross', 'site_fees', 'cleaning_and_tax_passed_on', 'expenses', 'net']];
  for (const m of summary) for (const r of m.rows) rows.push([m.month, r.label, plainDollars(r.gross), plainDollars(r.siteFees), plainDollars(r.passedOn), plainDollars(r.expenses), plainDollars(r.net)]);
  return toCsv(rows);
}
/** Every entry the owner made, as CSV (payouts and expenses together). */
export function entriesCsv({ payouts = [], expenses = [], spaces = [], properties = [], sites = {}, complete = true }) {
  if (!complete) throw new Error('Not every entry could be loaded (the list is incomplete), so nothing was exported.');
  const sp = (id) => spaces.find((s) => s.id === id)?.title ?? '';
  const pl = (id) => properties.find((p) => p.id === id)?.title ?? '';
  const rows = [['kind', 'date', 'place', 'space', 'site_or_category', 'gross', 'site_fee', 'cleaning', 'tax', 'expense', 'note']];
  for (const r of [...payouts].sort((a, b) => String(a.earned_on).localeCompare(String(b.earned_on)))) rows.push(['payout', r.earned_on, pl(r.property_id), sp(r.space_id), r.channel_key ? (sites[r.channel_key] ?? r.channel_key) : '', plainDollars(r.gross_cents), plainDollars(r.platform_fee_cents ?? 0), plainDollars(r.cleaning_cents ?? 0), plainDollars(r.tax_cents ?? 0), '', '']);
  for (const e of [...expenses].sort((a, b) => String(a.incurred_on).localeCompare(String(b.incurred_on)))) rows.push(['expense', e.incurred_on, pl(e.property_id), sp(e.space_id), e.category, '', '', '', '', plainDollars(e.amount_cents), e.note ?? '']);
  return toCsv(rows);
}

// ---------------------------------------------------------------- prices
/** Which stay markets a kind of space is priced in. Short stays and 30+ night stays are separate markets and never mixed. */
const MARKET_SETS = {
  entire_home: ['night', 'month'], private_room: ['night', 'month'], adu: ['night', 'month'],
  pool: ['hour'], backyard: ['hour', 'day'], studio: ['hour', 'day'],
  parking_spot: ['month', 'day'], garage: ['month'], storage: ['month'], other: ['night', 'hour', 'month'],
};
export const MARKET_LABELS = Object.freeze({ night: 'Short stays, per night', month: '30+ night stays and monthly, per month', hour: 'By the hour', day: 'By the day', week: 'By the week' });
export const marketsFor = (category) => MARKET_SETS[category] ?? MARKET_SETS.other;

/** The current base price per space and unit (the newest 'base' row for every site), or nothing. */
export function currentPrice(rules, spaceId, unit) {
  return rules.filter((r) => r.space_id === spaceId && r.unit === unit && r.rule_type === 'base' && !r.channel_key)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0] ?? null;
}
/** Every price row of a space and unit, newest first: base changes and date-range prices. */
export const priceHistory = (rules, spaceId, unit) => rules.filter((r) => r.space_id === spaceId && r.unit === unit).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
/** Date-range prices that still apply on or after `today` ('YYYY-MM-DD'). */
export const datedPrices = (rules, spaceId, unit, today) => rules.filter((r) => r.space_id === spaceId && r.unit === unit && r.rule_type !== 'base' && r.starts_on && (!r.ends_on || r.ends_on >= today))
  .sort((a, b) => (a.starts_on < b.starts_on ? -1 : 1));
/** The newest base price per space and unit, in the shape core/ai-manager.js reads (one row each, so it is not suggested twice). */
export function latestBasePrices(rules) {
  const out = new Map();
  for (const r of rules) {
    if (r.rule_type !== 'base' || r.channel_key) continue;
    const k = `${r.space_id}|${r.unit}`; const cur = out.get(k);
    if (!cur || cur.created_at < r.created_at) out.set(k, r);
  }
  return [...out.values()].map((r) => ({ space_id: r.space_id, unit: r.unit, amount_cents: r.amount_cents, rule_type: 'base' }));
}
/** Which listed-asking-price group a kind of space is compared with (core/asking-prices.js ACCOMMODATION keys), or null. */
export const askingKeyFor = (category) => (['entire_home', 'private_room', 'adu'].includes(category) ? category : null);

// ---------------------------------------------------------------- inbox
/**
 * Guest messages with their replies. Each thread: the guest's message, its replies oldest first, and where it stands:
 * 'needs_reply' (no reply yet), 'draft' (only drafts), 'answered' (the host sent a reply themselves on the site).
 * Threads needing a reply come first, then newest first.
 */
export function inboxThreads(messages) {
  const inbound = messages.filter((m) => m.direction === 'inbound');
  const ORDER = { needs_reply: 0, draft: 1, answered: 2 };
  return inbound.map((m) => {
    const replies = messages.filter((r) => r.reply_to === m.id).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    const state = replies.some((r) => r.status === 'sent_elsewhere') ? 'answered' : replies.some((r) => r.status === 'draft') ? 'draft' : 'needs_reply';
    return { message: m, replies, state };
  }).sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.message.sent_at < b.message.sent_at ? 1 : -1));
}
/** The messages as core/ai-manager.js reads them: a reply counts in its guest message's thread. */
export const managerMessages = (messages) => messages.map((m) => ({ id: m.id, space_id: m.space_id, direction: m.direction, created_at: m.created_at, thread: m.reply_to ?? m.id }));

// ---------------------------------------------------------------- owner date holds
/**
 * What the database's availability check found for some dates (rows of public.availability_conflicts), in words.
 * @param {any[]} rows @param {{reservations: any[], holds: any[], siteName: (c: string) => string, when: (r: any) => string}} ctx
 */
export function conflictWords(rows, { reservations = [], holds = [], siteName = (c) => c, when = () => '' }) {
  return rows.map((c) => {
    const r = reservations.find((x) => x.id === c.reservation_id); const h = holds.find((x) => x.id === c.hold_id);
    if (h) return `A request from ${siteName(h.channel)} is held for ${when(h)}.`;
    if (r && r.kind === 'owner_block') return `You already keep ${when(r)} for yourself.`;
    if (r && r.kind === 'block') return `Closed on ${siteName(r.channel)}, ${when(r)}.`;
    if (r) return `Booked on ${siteName(r.channel)}, ${when(r)}.`;
    if (c.kind === 'capacity') return 'Every unit of this space is taken then.';
    if (c.kind === 'buffer') return 'Inside the setup or cleaning time of a booking.';
    return 'Something is booked then on this space or one that shares its dates.';
  });
}
