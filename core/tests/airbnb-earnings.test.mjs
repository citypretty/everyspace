import test from 'node:test';
import assert from 'node:assert/strict';
import { readAirbnbBytes, summarizeAirbnb, airbnbTables, usd, cents, usDay, MAX_AIRBNB_ROWS, MAX_AIRBNB_CENTS } from '../airbnb-earnings.js';
import { GOOD, ROWS, HEADER, REFUSED, EXPECTED, csv, payout, payouts, reservation, BLANK_GROSS, BLANK_CLEANING, HUGE_PAYOUTS, HUGE_CANCELLING, many } from './fixtures/airbnb-earnings.mjs';

const read = (text) => readAirbnbBytes(new TextEncoder().encode(text));
const load = (text) => { const p = read(text); assert.equal(p.ok, true, p.reason); return p; };

test('totals equal the hand-computed fixture totals', () => {
  const s = summarizeAirbnb(load(GOOD));
  assert.deepEqual(s.total, EXPECTED.total);
  assert.deepEqual(s.byMonth, EXPECTED.byMonth);
  assert.deepEqual(s.byListing, EXPECTED.byListing);
  assert.deepEqual(s.payoutsByMonth, EXPECTED.payoutsByMonth);
  assert.equal(s.paidOut, EXPECTED.paidOut);
  assert.equal(s.difference, EXPECTED.difference);
  assert.deepEqual([s.payoutRows, s.earningRows, s.mismatches, s.rounding, s.repeats], [3, 7, 0, 0, 0]);
});

test('identical rows inside one file are all kept and reported', () => {
  const repeated = summarizeAirbnb(load(csv([...ROWS, ROWS[0]])));
  assert.equal(repeated.repeats, 1);
  assert.equal(repeated.paidOut, EXPECTED.paidOut + 9700);
});

test('unticked optional columns are "not in file", never zero', () => {
  const s = summarizeAirbnb(load(csv(ROWS, HEADER.filter((h) => !['Cleaning fee', 'Pet fee', 'Airbnb remitted tax'].includes(h)))));
  assert.deepEqual(s.total, { ...EXPECTED.total, cleaning: null, pet: null, tax: null });
  assert.deepEqual(airbnbTables(s).byMonth.at(-1).slice(4), Array(3).fill('Not included in this export'));
});

test('one cent of rounding is told apart from a real mismatch; writing 10 or 10.00 is the same row', () => {
  const s = summarizeAirbnb(load(csv([reservation('04/10/2027', 'ZZTEST0009', 'A', '96.99', '3.00', '100.00'), reservation('04/10/2027', 'ZZTEST0010', 'A', '90.00', '3.00', '100.00')])));
  assert.deepEqual([s.rounding, s.mismatches], [1, 1]);
  assert.equal(summarizeAirbnb(load(csv([payout('04/10/2027', '10.00', 'R'), payout('04/10/2027', '10', 'R')]))).repeats, 1);
});

test('every bad fixture is refused whole, quickly', () => {
  for (const [name, [text, reason]] of Object.entries(REFUSED)) {
    const t0 = performance.now();
    const result = read(text);
    const ms = performance.now() - t0;
    assert.equal(result.ok, false, name);
    assert.equal(result.rows, undefined, name);
    assert.match(result.reason, reason, name);
    assert.match(result.reason, /Nothing from this file was counted\.$/, name);
    assert.ok(ms < 1000, `${name} took ${Math.round(ms)} ms`);
  }
});

test('bytes that are not UTF-8 are refused', () => {
  const bytes = new TextEncoder().encode(GOOD);
  bytes[bytes.length - 5] = 0xff;
  assert.match(readAirbnbBytes(bytes).reason, /UTF-8/);
});

test('money and dates', () => {
  assert.deepEqual(['1', '-1.5', '0.07', '-0.00'].map(cents), [100, -150, 7, 0]);
  assert.deepEqual(['', '.5', '1.', '+1', '1e3', ' 1', '(1)', '1.234'].map(cents), Array(8).fill(null));
  assert.equal(usDay('02/29/2028'), '2028-02-29');
  assert.deepEqual(['02/29/2027', '13/01/2027', '00/10/2027', '1/2/2027', '02/29/28'].map(usDay), Array(5).fill(null));
});

test('a blank in a column its type always fills refuses the file, naming the line and column', () => {
  assert.match(read(BLANK_GROSS).reason, /^Line 2: a Resolution Payout row has no "Gross earnings"\./);
  assert.match(read(BLANK_CLEANING).reason, /^Line 2: a Reservation row has no "Cleaning fee"\./);
  const filled = { Reservation: [1, ['Amount', 'Service fee', 'Cleaning fee', 'Pet fee', 'Gross earnings', 'Airbnb remitted tax']], Adjustment: [4, ['Amount', 'Service fee', 'Cleaning fee', 'Pet fee', 'Airbnb remitted tax']], 'Resolution Payout': [8, ['Amount', 'Gross earnings']], 'Resolution Adjustment': [9, ['Amount', 'Gross earnings']], Payout: [0, ['Paid out']] };
  for (const [type, [i, columns]] of Object.entries(filled)) for (const column of columns) {
    assert.ok(read(csv([{ ...ROWS[i], [column]: '' }])).reason?.startsWith(`Line 2: a ${type} row has no "${column}".`), `${type} ${column}`);
  }
});

test('an amount over 9,999,999.99 refuses the file; the largest accepted totals are exact', () => {
  for (const text of [HUGE_PAYOUTS, HUGE_CANCELLING, csv(payouts(1, '10000000.00')), csv(payouts(1, '-10000000.00'))]) assert.match(read(text).reason, /"Paid out" is larger than 9,999,999\.99/);
  assert.ok(MAX_AIRBNB_ROWS * MAX_AIRBNB_CENTS < Number.MAX_SAFE_INTEGER / 100);
  const s = summarizeAirbnb(load(csv([...payouts(MAX_AIRBNB_ROWS - 1, '9999999.99'), payouts(1, '-0.07', MAX_AIRBNB_ROWS)[0]])));
  assert.equal(s.paidOut, (MAX_AIRBNB_ROWS - 1) * MAX_AIRBNB_CENTS - 7);
  assert.deepEqual([usd(s.paidOut), usd(s.difference)], ['$99,989,999,899.94', '-$99,989,999,899.94']);
  assert.deepEqual(airbnbTables(s).payouts.map((r) => r[1]), ['$99,989,999,899.94', '$99,989,999,899.94']);
  assert.deepEqual([0, 7, -7, -150, 100000001, null].map(usd), ['$0.00', '$0.07', '-$0.07', '-$1.50', '$1,000,000.01', 'Not included in this export']);
});

test('over 10,000 rows is refused; the worst accepted file is read, summed and rendered in under a second', () => {
  assert.match(read(many(MAX_AIRBNB_ROWS + 1, '10.00')).reason, /more than 10,000 rows/);
  const bytes = new TextEncoder().encode(many(MAX_AIRBNB_ROWS));
  // Best of three: the other test files run at the same time, and their load is not this code's time.
  let parsed, tables, text, ms = Infinity;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    parsed = readAirbnbBytes(bytes);
    tables = airbnbTables(summarizeAirbnb(parsed));
    text = JSON.stringify(tables);
    ms = Math.min(ms, performance.now() - t0);
  }
  console.log(`worst accepted file: ${bytes.length} bytes, ${Math.round(ms)} ms, ${text.length} characters drawn`);
  assert.equal(parsed.rows.length, MAX_AIRBNB_ROWS);
  assert.equal(tables.byListing.length, 51);
  assert.equal(tables.byListing.at(-1)[0], '9950 more listings');
  assert.ok(ms < 1000, `${Math.round(ms)} ms`);
});

test('listings are the top 50 by net, and the rest are added up', () => {
  const rows = Array.from({ length: 52 }, (_, i) => reservation('04/10/2027', `ZZ${i}`, `L${i}`, `${i + 1}.00`, '0.00', `${i + 1}.00`));
  const { byListing } = airbnbTables(summarizeAirbnb(load(csv(rows))));
  assert.deepEqual([byListing[0][0], byListing[49][0]], ['L51', 'L2']);
  assert.deepEqual(byListing[50].slice(0, 4), ['2 more listings', '$3.00', '$0.00', '$3.00']);
});

test('an adjustment or resolution row with no listing refuses the file, so no listing total is overstated', () => {
  for (const i of [4, 8, 9]) {
    const row = ROWS[i];
    if (!row || row.Type === 'Payout' || row.Type === 'Reservation') continue;
    assert.ok(read(csv([{ ...row, Listing: '' }])).reason?.startsWith(`Line 2: a ${row.Type} row has no "Listing".`), row.Type);
  }
  const types = new Set([4, 8, 9].map((i) => ROWS[i]?.Type));
  for (const t of ['Adjustment', 'Resolution Adjustment', 'Resolution Payout']) assert.ok(types.has(t), `fixture covers ${t}`);
});
