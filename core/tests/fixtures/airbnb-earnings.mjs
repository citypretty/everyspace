// Invented data only, in the structure of Airbnb's "Paid" transactions export. No real host, guest, code, listing or figure.
export const HEADER = ['Date', 'Arriving by date', 'Type', 'Confirmation code', 'Booking status', 'Booking date', 'Start date', 'End date', 'Nights', 'Guest', 'Contact', 'Adults', 'Children', 'Infants', 'Listing', 'Details', 'Reference code', 'Currency', 'Amount', 'Paid out', 'Service fee', 'Fast pay fee', 'Cleaning fee', 'Pet fee', 'Gross earnings', 'Airbnb remitted tax', 'Earnings year'];
export const COTTAGE = 'Invented Cottage, "Blue" room';
export const LOFT = 'Invented Loft';

const cell = (v) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
export const csv = (rows, header = HEADER) => '\uFEFF' + [header, ...rows.map((r) => header.map((name) => r[name] ?? ''))].map((line) => line.map(cell).join(',') + '\n').join('');

export const payout = (date, paid, ref) => ({ Date: date, 'Arriving by date': date, Type: 'Payout', Details: 'Transfer to an invented bank', 'Reference code': ref, Currency: 'USD', 'Paid out': paid });
const stay = (date, type, code, listing, amount) => ({ Date: date, Type: type, 'Confirmation code': code, 'Booking status': 'Past guest', 'Booking date': '01/02/2027', 'Start date': '03/01/2027', 'End date': '03/04/2027', Nights: '3', Guest: 'Pat Example', Adults: '2', Children: '0', Infants: '0', Listing: listing, Currency: 'USD', Amount: amount, 'Earnings year': '2027' });
export const reservation = (date, code, listing, amount, fee, gross, cleaning = '0.00', tax = '0.00', pet = '0.00') => ({ ...stay(date, 'Reservation', code, listing, amount), 'Service fee': fee, 'Cleaning fee': cleaning, 'Pet fee': pet, 'Gross earnings': gross, 'Airbnb remitted tax': tax });

// Interleaved payout and reservation rows, newest first. Includes a cancelled booking, a negative adjustment, a split payout
// sharing one confirmation code, and both resolution rows.
export const ROWS = [
  payout('04/10/2027', '97.00', 'REF-1'),
  reservation('04/10/2027', 'ZZTEST0001', COTTAGE, '97.00', '3.00', '100.00', '20.00', '12.00'),
  payout('04/02/2027', '48.50', 'REF-2'),
  { ...reservation('04/02/2027', 'ZZTEST0002', LOFT, '48.50', '1.50', '50.00', '10.00', '6.00', '5.00'), 'Booking status': 'Cancelled by guest' },
  { ...stay('03/20/2027', 'Adjustment', 'ZZTEST0001', COTTAGE, '-10.00'), 'Service fee': '-0.30', 'Cleaning fee': '0.00', 'Pet fee': '0.00', 'Airbnb remitted tax': '-1.20' },
  payout('03/15/2027', '155.20', 'REF-3'),
  reservation('03/15/2027', 'ZZTEST0003', COTTAGE, '116.40', '3.60', '120.00', '20.00', '14.40'),
  reservation('03/15/2027', 'ZZTEST0003', COTTAGE, '38.80', '1.20', '40'),
  { ...stay('03/05/2027', 'Resolution Payout', 'ZZTEST0002', LOFT, '25.00'), Details: 'Invented damage claim', 'Gross earnings': '25.00' },
  { ...stay('03/04/2027', 'Resolution Adjustment', 'ZZTEST0002', LOFT, '-5.00'), Details: 'Invented correction', 'Gross earnings': '-5.00' },
];

// Added up by hand from ROWS, in cents.
// April: reservations 97.00 + 48.50. March: -10.00 + 116.40 + 38.80 + 25.00 - 5.00.
export const EXPECTED = {
  total: { gross: 33000, serviceFee: 900, net: 31070, cleaning: 5000, pet: 500, tax: 3120 },
  byMonth: [['2027-04', { gross: 15000, serviceFee: 450, net: 14550, cleaning: 3000, pet: 500, tax: 1800 }], ['2027-03', { gross: 18000, serviceFee: 450, net: 16520, cleaning: 2000, pet: 0, tax: 1320 }]],
  byListing: [[COTTAGE, { gross: 26000, serviceFee: 750, net: 24220, cleaning: 4000, pet: 0, tax: 2520 }], [LOFT, { gross: 7000, serviceFee: 150, net: 6850, cleaning: 1000, pet: 500, tax: 600 }]],
  payoutsByMonth: [['2027-04', 14550], ['2027-03', 15520]],
  paidOut: 30070, difference: 1000,
};

export const GOOD = csv(ROWS);
const change = (index, patch) => csv(ROWS.map((r, i) => (i === index ? { ...r, ...patch } : r)));

// Every file here must be refused whole, and the reason must match.
export const REFUSED = {
  'missing column': [csv(ROWS, HEADER.filter((h) => h !== 'Gross earnings')), /Missing column: Gross earnings.*all columns ticked/],
  'unknown column': [csv(ROWS, [...HEADER.slice(0, -1), 'Loyalty bonus']), /not one from Airbnb/],
  'repeated column': [csv(ROWS, [...HEADER.slice(0, -1), 'Amount']), /appears twice/],
  'non-USD row': [change(3, { Currency: 'EUR' }), /not in USD/],
  'unknown Type': [change(3, { Type: 'Bonus' }), /type this page does not know/],
  'prototype-named Type': [change(3, { Type: '__proto__' }), /type this page does not know/],
  'ISO date': [change(1, { Date: '2027-04-10' }), /MM\/DD\/YYYY/],
  'day-first date': [change(1, { Date: '15/03/2027' }), /MM\/DD\/YYYY/],
  'impossible date': [change(1, { 'Start date': '02/30/2027' }), /MM\/DD\/YYYY/],
  'short date': [change(1, { 'End date': '3/4/2027' }), /MM\/DD\/YYYY/],
  'decimal comma': [change(1, { Amount: '97,00' }), /plain number/],
  'thousands comma': [change(1, { 'Gross earnings': '1,000.00' }), /plain number/],
  'three decimals': [change(1, { Amount: '97.000' }), /plain number/],
  'currency sign': [change(1, { Amount: '$97.00' }), /plain number/],
  'reservation without amount': [change(1, { Amount: '' }), /has no "Amount"/],
  'payout without paid out': [change(0, { 'Paid out': '' }), /has no "Paid out"/],
  'reservation with paid out': [change(1, { 'Paid out': '97.00' }), /leaves empty/],
  'truncated last line': [GOOD.slice(0, -30), /cut off/],
  'last newline missing': [GOOD.slice(0, -1), /cut off/],
  'short last line': [GOOD + '03/01/2027,,Payout\n', /3 cells but the heading line has 27/],
  'unclosed quote': [GOOD + '03/01/2027,"never closed\n', /never closed/],
  'quote inside a cell': [GOOD.replace('Pat Example', 'Pat "P" Example'), /quote inside/],
  'no byte order mark': [GOOD.slice(1), /exactly as Airbnb downloaded/],
  'Windows line endings': [GOOD.replaceAll('\n', '\r\n'), /Windows-style/],
  'semicolons': ['\uFEFF' + HEADER.join(';') + '\n', /not one from Airbnb/],
  'headings only': [csv([]), /no transactions/],
  'empty file': ['', /as downloaded/],
  'hostile 2 MB cell': [GOOD + 'x'.repeat(2 * 1024 * 1024), /far longer/],
  'hostile 2 MB quoted cell': [GOOD + '"' + '""'.repeat(1024 * 1024) + '"\n', /far longer/],
  'file over 5 MB': ['\uFEFF' + 'x'.repeat(5 * 1024 * 1024 + 1), /larger than 5 MB/],
};

// The review's minimal reproductions (r1), and worst-case files. All invented.
// The first payout and its reservation, then the same two transactions as a later export might correct them.
export const FIRST_EXPORT = csv(ROWS.slice(0, 2));
export const CORRECTED_EXPORT = csv([{ ...ROWS[0], 'Paid out': '96.99' }, { ...ROWS[1], Amount: '96.99', 'Service fee': '3.01' }]);
export const BLANK_GROSS = csv([{ ...ROWS[8], 'Gross earnings': '' }]);
export const BLANK_CLEANING = csv([{ ...ROWS[1], 'Cleaning fee': '' }]);
export const payouts = (n, amount, from = 0) => Array.from({ length: n }, (_, i) => payout('04/10/2027', amount, `R${from + i}`));
export const HUGE_PAYOUTS = csv(payouts(704, '99999999999.99'));
export const HUGE_CANCELLING = csv([...payouts(901, '99999999999.99'), ...payouts(901, '-99999999999.99', 901)]);
// The review's 50,000 short reservations with distinct listings, under only the columns it needs.
const SHORT = ['Date', 'Type', 'Confirmation code', 'Start date', 'End date', 'Listing', 'Currency', 'Amount', 'Paid out', 'Service fee', 'Cleaning fee', 'Pet fee', 'Gross earnings', 'Airbnb remitted tax'];
// A different listing and (cycling through 2000 to 2100) month on every row: the most table rows a file can ask for.
export const many = (n, amount = '9999999.99') => csv(Array.from({ length: n }, (_, i) => reservation(
  `${String((i % 12) + 1).padStart(2, '0')}/01/${2000 + (Math.floor(i / 12) % 101)}`, `Z${i}`, `L${i}`, amount, '0.00', amount, amount, amount, amount)), SHORT);
