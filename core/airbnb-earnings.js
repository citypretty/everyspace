// @ts-check
// One format only: the CSV from Airbnb's "Paid" transactions export. This is an allow-list. Anything this file does not
// recognise refuses the WHOLE file with a plain reason: no row is skipped, no date, currency or number is guessed.
// Money is kept in integer cents. Nothing here touches the network or storage.

export const MAX_AIRBNB_BYTES = 5 * 1024 * 1024;
export const MAX_AIRBNB_ROWS = 50000;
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
// What each type must fill, and what it must leave empty, or the row is not one we understand.
const NOT_ON_PAYOUT = ['Confirmation code', 'Amount', 'Service fee', 'Gross earnings', 'Cleaning fee', 'Pet fee', 'Airbnb remitted tax'];
const NEEDS = {
  Payout: ['Paid out'],
  Reservation: ['Confirmation code', 'Start date', 'End date', 'Listing', 'Amount', 'Service fee', 'Gross earnings'],
  Adjustment: ['Amount'],
  'Resolution Adjustment': ['Amount'],
  'Resolution Payout': ['Amount'],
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
      if (records.length > MAX_AIRBNB_ROWS + 1) return { error: 'This file has more than 50,000 rows. Export a shorter date range.' };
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
    for (const name of ['Date', ...NEEDS[type]]) if (get(name) === '') return refuse(`Line ${line}: a ${type} row has no "${name}".`);
    const empty = type === PAYOUT ? NOT_ON_PAYOUT : ['Paid out'];
    for (const name of empty) if (get(name) !== '') return refuse(`Line ${line}: a ${type} row has a value under "${name}", which this export leaves empty.`);
    const row = { type, listing: get('Listing'), month: '', date: '', money: /** @type {Record<string, number|null>} */ ({}), key: '', core: '' };
    for (const name of DATES) {
      const v = get(name);
      if (v !== '' && !usDay(v)) return refuse(`Line ${line}: "${name}" is not a date written as MM/DD/YYYY.`);
    }
    for (const name of MONEY) {
      const v = get(name);
      const n = v === '' ? null : cents(v);
      if (v !== '' && n === null) return refuse(`Line ${line}: "${name}" is not a plain number with a dot and at most two decimals.`);
      row.money[name] = n;
    }
    for (const name of COUNTS) if (!/^\d{0,4}$/.test(get(name))) return refuse(`Line ${line}: "${name}" is not a whole number.`);
    row.date = /** @type {string} */ (usDay(get('Date')));
    row.month = row.date.slice(0, 7);
    // Two writings of one amount (10, 10.00) are the same value, so the keys use cents.
    const norm = (name) => (MONEY.includes(name) ? row.money[name] : get(name));
    row.key = JSON.stringify(names.map(norm));
    row.core = JSON.stringify(['Date', 'Type', 'Confirmation code', 'Start date', 'End date', 'Currency', 'Amount', 'Paid out', 'Service fee', 'Gross earnings', 'Reference code'].map(norm));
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

// Add a parsed file to what is already loaded. A row that is wholly the same as one from an earlier file is counted once;
// rows repeated inside one file are all kept (Airbnb listed them separately). If two files describe the same transaction
// differently, the new file is refused: counting both could double the money, and picking one would be a guess.
export function addAirbnbFile(loaded, parsed) {
  if (!loaded) return { ok: true, columns: parsed.columns, rows: [...parsed.rows], added: parsed.rows.length, already: 0 };
  if (loaded.columns.join('|') !== parsed.columns.join('|')) return refuse('This file has different columns from the one already loaded, so repeated transactions cannot be matched. Clear the import, then choose files exported with the same columns.');
  const have = new Map();
  for (const r of loaded.rows) have.set(r.key, (have.get(r.key) ?? 0) + 1);
  const fresh = [];
  for (const r of parsed.rows) {
    const n = have.get(r.key);
    if (n) have.set(r.key, n - 1); else fresh.push(r);
  }
  // Rows of the loaded set that this file did not match exactly.
  const unmatched = new Set();
  for (const r of loaded.rows) if (have.get(r.key)) unmatched.add(r.core);
  if (fresh.some((r) => unmatched.has(r.core))) return refuse('This file and one already loaded describe the same transaction differently (for example a renamed listing or a changed status). Clear the import and choose only the newer export.');
  return { ok: true, columns: loaded.columns, rows: [...loaded.rows, ...fresh], added: fresh.length, already: parsed.rows.length - fresh.length };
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
  const safe = [paidOut, fastPayFee, ...[total, ...months.values(), ...listings.values()].flatMap((t) => Object.values(t))].every((n) => n === null || Number.isSafeInteger(n));
  return {
    safe, from, to, payoutRows, earningRows, mismatches, rounding, repeats, total, earned, paidOut, fastPayFee,
    difference: earned - paidOut,
    byMonth: [...months].sort((a, b) => b[0].localeCompare(a[0])),
    byListing: [...listings].sort((a, b) => a[0].localeCompare(b[0])),
    payoutsByMonth: [...payouts].sort((a, b) => b[0].localeCompare(a[0])),
  };
}
