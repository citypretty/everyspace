import test from 'node:test';
import assert from 'node:assert/strict';
import { readAirbnbBytes, addAirbnbFile, summarizeAirbnb, cents, usDay } from '../airbnb-earnings.js';
import { GOOD, ROWS, HEADER, REFUSED, EXPECTED, COTTAGE, csv, payout, reservation } from './fixtures/airbnb-earnings.mjs';

const read = (text) => readAirbnbBytes(new TextEncoder().encode(text));
const load = (text, loaded = null) => { const p = read(text); assert.equal(p.ok, true, p.reason); return addAirbnbFile(loaded, p); };

test('totals equal the hand-computed fixture totals', () => {
  const s = summarizeAirbnb(load(GOOD));
  assert.deepEqual(s.total, EXPECTED.total);
  assert.deepEqual(s.byMonth, EXPECTED.byMonth);
  assert.deepEqual(s.byListing, EXPECTED.byListing);
  assert.deepEqual(s.payoutsByMonth, EXPECTED.payoutsByMonth);
  assert.equal(s.paidOut, EXPECTED.paidOut);
  assert.equal(s.difference, EXPECTED.difference);
  assert.deepEqual([s.payoutRows, s.earningRows, s.mismatches, s.rounding, s.repeats, s.safe], [3, 7, 0, 0, 0, true]);
});

test('the same file twice counts once', () => {
  const once = load(GOOD), twice = load(GOOD, once);
  assert.deepEqual([twice.added, twice.already], [0, ROWS.length]);
  assert.deepEqual(summarizeAirbnb(twice), summarizeAirbnb(once));
});

test('overlapping files add only what is new; identical rows inside one file are all kept and reported', () => {
  const first = load(csv(ROWS.slice(2)));
  const both = load(GOOD, first);
  assert.deepEqual([both.added, both.already], [2, ROWS.length - 2]);
  assert.deepEqual(summarizeAirbnb(both).total, EXPECTED.total);
  const repeated = load(csv([...ROWS, ROWS[0]]));
  assert.equal(summarizeAirbnb(repeated).repeats, 1);
  assert.equal(summarizeAirbnb(repeated).paidOut, EXPECTED.paidOut + 9700);
  assert.equal(summarizeAirbnb(load(GOOD, repeated)).paidOut, EXPECTED.paidOut + 9700);
});

test('a second file that describes a transaction differently, or has other columns, is refused', () => {
  const first = load(GOOD);
  const renamed = read(csv(ROWS.map((r) => (r.Listing === COTTAGE ? { ...r, Listing: 'Invented new name' } : r))));
  assert.match(addAirbnbFile(first, renamed).reason, /differently/);
  const fewer = read(csv(ROWS, HEADER.filter((h) => h !== 'Guest')));
  assert.match(addAirbnbFile(first, fewer).reason, /different columns/);
});

test('unticked optional columns are "not in file", never zero', () => {
  const s = summarizeAirbnb(load(csv(ROWS, HEADER.filter((h) => !['Cleaning fee', 'Pet fee', 'Airbnb remitted tax'].includes(h)))));
  assert.deepEqual(s.total, { ...EXPECTED.total, cleaning: null, pet: null, tax: null });
});

test('one cent of rounding is told apart from a real mismatch; writing 10 or 10.00 is the same row', () => {
  const s = summarizeAirbnb(load(csv([reservation('04/10/2027', 'ZZTEST0009', 'A', '96.99', '3.00', '100.00'), reservation('04/10/2027', 'ZZTEST0010', 'A', '90.00', '3.00', '100.00')])));
  assert.deepEqual([s.rounding, s.mismatches], [1, 1]);
  const a = load(csv([payout('04/10/2027', '10.00', 'R')]));
  assert.equal(load(csv([payout('04/10/2027', '10', 'R')]), a).added, 0);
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
