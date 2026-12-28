// @ts-check
// One format only: the CSV from Airbnb's "Paid" transactions export. This is an allow-list. Anything this file does not
// recognise refuses the WHOLE file with a plain reason: no row is skipped, no date, currency or number is guessed.
// Money is kept in integer cents. Nothing here touches the network or storage.

export const MAX_AIRBNB_BYTES = 5 * 1024 * 1024;
export const MAX_AIRBNB_ROWS = 10000;
// With the row cap, every total (running ones too) stays within 10,000 × 999,999,999 cents, far inside exact integers.
export const MAX_AIRBNB_CENTS = 999999999;
export const MAX_LISTINGS_SHOWN = 50;
export const MAX_AIRBNB_CELL = 2000;
const NOTHING = 'Nothing from this file was counted.';
const AS_DOWNLOADED = 'Use the file exactly as Airbnb downloaded it, without opening and saving it in another program.';

const DATES = ['Date', 'Arriving by date', 'Booking date', 'Start date', 'End date'];
const MONEY = ['Amount', 'Paid out', 'Service fee', 'Fast pay fee', 'Cleaning fee', 'Pet fee', 'Gross earnings', 'Airbnb remitted tax'];
const COUNTS = ['Nights', 'Adults', 'Children', 'Infants', 'Earnings year'];
const TEXT = ['Type', 'Confirmation code', 'Booking status', 'Guest', 'Contact', 'Listing', 'Details', 'Reference code', 'Currency'];
export const AIRBNB_COLUMNS = [...DATES, ...MONEY, ...COUNTS, ...TEXT];
export const AIRBNB_REQUIRED = ['Date', 'Type', 'Confirmation code', 'Start date', 'End date', 'Listing', 'Currency', 'Amount', 'Paid out', 'Service fee', 'Gross earnings'];

export const PAYOUT = 'Payout';
export const EARNING_TYPES = ['Reservation', 'Adjustment', 'Resolution Adjustment', 'Resolution Payout'];
// What each type must fill (whenever the column is in the file), and what it must leave empty, or the row is not one we
// understand. A blank in a filled column is missing money, never zero.
const NOT_ON_PAYOUT = ['Confirmation code', 'Amount', 'Service fee', 'Gross earnings', 'Cleaning fee', 'Pet fee', 'Airbnb remitted tax'];
const CHARGES = ['Service fee', 'Cleaning fee', 'Pet fee', 'Airbnb remitted tax'];
const NEEDS = {
  Payout: ['Paid out'],
  Reservation: ['Confirmation code', 'Start date', 'End date', 'Listing', 'Amount', 'Gross earnings', ...CHARGES],
  Adjustment: ['Listing', 'Amount', ...CHARGES],
  'Resolution Adjustment': ['Listing', 'Amount', 'Gross earnings'],
  'Resolution Payout': ['Listing', 'Amount', 'Gross earnings'],
};

const refuse = (reason) => ({ ok: false, reason: `${reason} ${NOTHING}` });

// Strict comma-separated reader, LF only. Stops at the first fault, and at the first cell over the cap.
function tokenize(src) {
  const records = [];
  let cells = [], line = 1, start = 1, i = 0;
  const bad = (what) => ({ error: `Line ${start}: ${what}` });
  while (i < src.length) {
    let cell = '';
    if (src[i] === '"') {
      i++;
      for (;;) {
        if (i >= src.length) return bad('a quote is never closed. The file may be cut off.');
        const c = src[i];
        if (c === '"') {
          if (src[i + 1] !== '"') { i++; break; }
          i++;
        }
        if (c === '\n') line++;
        if (c === '\r') return bad(`it has Windows-style line endings. ${AS_DOWNLOADED}`);
        cell += c; i++;
        if (cell.length > MAX_AIRBNB_CELL) return bad('one cell is far longer than anything Airbnb writes.');
      }
      if (i < src.length && src[i] !== ',' && src[i] !== '\n') return bad('there is text after a closing quote.');
    } else {
      let end = i;
      while (end < src.length && src[end] !== ',' && src[end] !== '\n') {
        if (src[end] === '"') return bad('there is a quote inside an unquoted cell.');
        if (src[end] === '\r') return bad(`it has Windows-style line endings. ${AS_DOWNLOADED}`);
        if (++end - i > MAX_AIRBNB_CELL) return bad('one cell is far longer than anything Airbnb writes.');
      }
      cell = src.slice(i, end); i = end;
    }
    cells.push(cell);
    if (cells.length > AIRBNB_COLUMNS.length) return bad('there are more cells than this export has columns.');
    if (i >= src.length) return bad('the last line does not end properly. The file may be cut off.');
    if (src[i++] === '\n') {
      records.push({ cells, line: start });
      if (records.length > MAX_AIRBNB_ROWS + 1) return { error: 'This file has more than 10,000 rows. Export a shorter date range.' };
      cells = []; start = ++line;
    }
  }
  if (cells.length) return bad('the last line is incomplete. The file may be cut off.');
  return { records };
}

// Airbnb writes MM/DD/YYYY in this export. Only that shape, and only a real calendar day.
export function usDay(text) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!m) return null;
  const [mm, dd, yyyy] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (yyyy < 2000 || yyyy > 2100) return null;
  const d = new Date(Date.UTC(yyyy, mm - 1, dd));
  return d.getUTCFullYear() === yyyy && d.getUTCMonth() === mm - 1 && d.getUTCDate() === dd ? `${m[3]}-${m[1]}-${m[2]}` : null;
}

export function cents(text) {
  const m = /^(-?)(\d{1,11})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const n = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  return m[1] && n ? -n : n;
}

export function parseAirbnbCsv(input) {
  let src = String(input);
  if (src.length > MAX_AIRBNB_BYTES) return refuse('This file is larger than 5 MB. Export a shorter date range.');
  if (src[0] !== '\uFEFF') return refuse(`This is not an Airbnb transactions file as downloaded. ${AS_DOWNLOADED}`);
  src = src.slice(1);
  if (!src) return refuse('This file is empty.');
  const read = tokenize(src);
  if (read.error) return refuse(read.error);
  const [head, ...body] = read.records;
  const header = head.cells;
  const at = new Map();
  for (const [i, name] of header.entries()) {
    if (!AIRBNB_COLUMNS.includes(name)) return refuse(`Column ${i + 1} of the heading line is not one from Airbnb's "Paid" transactions export. Choose that export, in English and in USD.`);
    if (at.has(name)) return refuse(`The column "${name}" appears twice.`);
    at.set(name, i);
  }
  const missing = AIRBNB_REQUIRED.filter((name) => !at.has(name));
  if (missing.length) return refuse(`Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. In Airbnb, export again with all columns ticked.`);
  if (!body.length) return refuse('This file has headings but no transactions.');

  const names = [...at.keys()].sort();
  const rows = [];
  for (const { cells: raw, line } of body) {
    if (raw.length !== header.length) return refuse(`Line ${line} has ${raw.length} cells but the heading line has ${header.length}. The file may be cut off or edited.`);
    const get = (name) => (at.has(name) ? raw[at.get(name)] : '');
    const type = get('Type');
    if (!Object.hasOwn(NEEDS, type)) return refuse(`Line ${line} has a transaction type this page does not know.`);
    if (get('Currency') !== 'USD') return refuse(`Line ${line} is not in USD. Only USD files can be imported.`);
    for (const name of ['Date', ...NEEDS[type]]) if (at.has(name) && get(name) === '') return refuse(`Line ${line}: a ${type} row has no "${name}".`);
    const empty = type === PAYOUT ? NOT_ON_PAYOUT : ['Paid out'];
    for (const name of empty) if (get(name) !== '') return refuse(`Line ${line}: a ${type} row has a value under "${name}", which this export leaves empty.`);
    const row = { type, listing: get('Listing'), month: '', date: '', money: /** @type {Record<string, number|null>} */ ({}), key: '' };
    for (const name of DATES) {
      const v = get(name);
      if (v !== '' && !usDay(v)) return refuse(`Line ${line}: "${name}" is not a date written as MM/DD/YYYY.`);
    }
    for (const name of MONEY) {
      const v = get(name);
      const n = v === '' ? null : cents(v);
      if (v !== '' && n === null) return refuse(`Line ${line}: "${name}" is not a plain number with a dot and at most two decimals.`);
      if (n !== null && Math.abs(n) > MAX_AIRBNB_CENTS) return refuse(`Line ${line}: "${name}" is larger than 9,999,999.99, the most this page adds up.`);
      row.money[name] = n;
    }
    for (const name of COUNTS) if (!/^\d{0,4}$/.test(get(name))) return refuse(`Line ${line}: "${name}" is not a whole number.`);
    row.date = /** @type {string} */ (usDay(get('Date')));
    row.month = row.date.slice(0, 7);
    // Two writings of one amount (10, 10.00) are the same value, so the keys use cents.
    const norm = (name) => (MONEY.includes(name) ? row.money[name] : get(name));
    row.key = JSON.stringify(names.map(norm));
    rows.push(row);
  }
  return { ok: true, columns: names, rows };
}

// The entry point for a chosen file's bytes. Bad UTF-8 is refused, never repaired.
export function readAirbnbBytes(bytes) {
  if (bytes.byteLength > MAX_AIRBNB_BYTES) return refuse('This file is larger than 5 MB. Export a shorter date range.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return refuse(`This file is not valid UTF-8. ${AS_DOWNLOADED}`); }
  return parseAirbnbCsv(text);
}

// Totals in cents. A column the file does not have stays null, never zero.
export const TOTALS = [['gross', 'Gross earnings'], ['serviceFee', 'Service fee'], ['net', 'Amount'], ['cleaning', 'Cleaning fee'], ['pet', 'Pet fee'], ['tax', 'Airbnb remitted tax']];

export function summarizeAirbnb({ columns, rows }) {
  const has = new Set(columns);
  const blank = () => Object.fromEntries(TOTALS.map(([k, column]) => [k, has.has(column) ? 0 : null]));
  const add = (totals, row) => { for (const [k, column] of TOTALS) if (totals[k] !== null) totals[k] += row.money[column] ?? 0; };
  const months = new Map(), listings = new Map(), payouts = new Map(), seen = new Map();
  const total = blank();
  let paidOut = 0, fastPayFee = 0, payoutRows = 0, earningRows = 0, mismatches = 0, rounding = 0, repeats = 0, from = '', to = '';
  for (const r of rows) {
    if (seen.has(r.key)) repeats++; else seen.set(r.key, true);
    if (!from || r.date < from) from = r.date;
    if (r.date > to) to = r.date;
    fastPayFee += r.money['Fast pay fee'] ?? 0;
    if (r.type === PAYOUT) {
      payoutRows++;
      paidOut += r.money['Paid out'] ?? 0;
      payouts.set(r.month, (payouts.get(r.month) ?? 0) + (r.money['Paid out'] ?? 0));
      continue;
    }
    earningRows++;
    if (r.type === 'Reservation') {
      const off = Math.abs(Number(r.money.Amount) - (Number(r.money['Gross earnings']) - Number(r.money['Service fee'])));
      if (off === 1) rounding++; else if (off) mismatches++;
    }
    add(total, r);
    for (const [map, key] of [[months, r.month], [listings, r.listing]]) {
      if (!map.has(key)) map.set(key, blank());
      add(map.get(key), r);
    }
  }
  const earned = total.net ?? 0;
  return {
    from, to, payoutRows, earningRows, mismatches, rounding, repeats, total, earned, paidOut, fastPayFee,
    difference: earned - paidOut,
    byMonth: [...months].sort((a, b) => b[0].localeCompare(a[0])),
    byListing: [...listings].sort((a, b) => a[0].localeCompare(b[0])),
    payoutsByMonth: [...payouts].sort((a, b) => b[0].localeCompare(a[0])),
  };
}

const dollars = new Intl.NumberFormat('en-US');
const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
// Cents to text by slicing the digits: no division, so nothing is rounded.
export function usd(value) {
  if (value == null) return 'Not included in this export';
  const digits = String(Math.abs(value)).padStart(3, '0');
  return `${value < 0 ? '-' : ''}$${dollars.format(Number(digits.slice(0, -2)))}.${digits.slice(-2)}`;
}
const monthName = (m) => monthFormat.format(new Date(`${m}-01T12:00:00Z`));
const cells = (label, totals) => [label, ...TOTALS.map(([k]) => usd(totals[k]))];

// Every table row the panel draws, as text. Listings: the most by net earnings, then one row adding up the rest.
export function airbnbTables(s) {
  const ranked = [...s.byListing].sort((a, b) => b[1].net - a[1].net);
  const rest = ranked.slice(MAX_LISTINGS_SHOWN);
  const listings = ranked.slice(0, MAX_LISTINGS_SHOWN).map(([name, t]) => cells(name || 'No listing named', t));
  if (rest.length) {
    const sum = Object.fromEntries(TOTALS.map(([k]) => [k, s.total[k] === null ? null : rest.reduce((n, [, t]) => n + t[k], 0)]));
    listings.push(cells(`${rest.length} more listing${rest.length > 1 ? 's' : ''}`, sum));
  }
  return {
    byMonth: [...s.byMonth.map(([m, t]) => cells(monthName(m), t)), cells('All months', s.total)],
    byListing: listings,
    payouts: [...s.payoutsByMonth.map(([m, v]) => [monthName(m), usd(v)]), ['All months', usd(s.paidOut)]],
  };
}
