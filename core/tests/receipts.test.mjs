import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RECEIPT_CATEGORIES, RECEIPT_CATEGORY_IDS, CHECK_BELOW, MAX_VENDOR, MAX_DOLLARS, RECEIPT_FIELDS, CSV_HEADER,
  isReceiptCategory, categoryLabel, cleanText, toIsoDate, toDollars, normalizeReceipt, checkReasons, applyEdits, isReceiptId, receiptPaths,
  makeRecord, parseRecord, needsCheck, yearOf, yearsOf, summarizeYear, csvCell, toCsv,
} from '../receipts.js';

const rec = (over = {}) => makeRecord({ id: over.id ?? 'abcd1234', fields: { vendor: 'Harbor Hardware', date: '2026-11-14', total: 70, tax: 6.07, category: 'supplies', ...over },
  read: over.read, place_id: over.place_id, place: over.place, checked: over.checked });

test('the categories are the expense lines of Schedule E Part I, in its order, each with a plain name and a one-line hint', () => {
  assert.deepEqual(RECEIPT_CATEGORY_IDS, ['advertising', 'auto_travel', 'cleaning_maintenance', 'commissions', 'insurance', 'legal_professional', 'management_fees',
    'mortgage_interest', 'other_interest', 'repairs', 'supplies', 'taxes', 'utilities', 'other']);
  assert.deepEqual(RECEIPT_CATEGORY_IDS.map((id) => RECEIPT_CATEGORIES[id].label), ['Advertising', 'Auto and travel', 'Cleaning and maintenance', 'Commissions', 'Insurance',
    'Legal and other professional fees', 'Management fees', 'Mortgage interest', 'Other interest', 'Repairs', 'Supplies', 'Taxes', 'Utilities', 'Other']);
  for (const id of RECEIPT_CATEGORY_IDS) {
    const { hint } = RECEIPT_CATEGORIES[id];
    assert.ok(hint.length > 10 && hint.length <= 90 && !hint.includes('\n'), `${id}: one line`);
  }
  assert.ok(Object.isFrozen(RECEIPT_CATEGORIES) && Object.isFrozen(RECEIPT_CATEGORY_IDS));
});

test('nothing in the category words reads as tax advice', () => {
  const words = RECEIPT_CATEGORY_IDS.map((id) => `${RECEIPT_CATEGORIES[id].label} ${RECEIPT_CATEGORIES[id].hint}`).join(' ');
  assert.doesNotMatch(words, /deduct|write[- ]?off|claim|you (can|may|should|must)|allowed|\birs\b|schedule e|saves? (you )?tax|!/i);
});

test('isReceiptCategory and categoryLabel accept only names on the list', () => {
  assert.equal(isReceiptCategory('repairs'), true);
  for (const v of ['Repairs', 'toString', '__proto__', 'constructor', '', null, undefined, 7, {}]) assert.equal(isReceiptCategory(v), false, String(v));
  assert.equal(categoryLabel('auto_travel'), 'Auto and travel');
  assert.equal(categoryLabel('nope'), 'No category');
});

test('vendor text is cleaned and capped', () => {
  assert.equal(cleanText('  Harbor\n\tHardware \u0000 &  Supply  ', 80), 'Harbor Hardware & Supply');
  assert.equal(cleanText('x'.repeat(200), MAX_VENDOR).length, MAX_VENDOR);
  assert.equal(cleanText('<img src=x onerror=alert(1)>', 80), '<img src=x onerror=alert(1)>', 'markup is kept as the text it is; the page shows it as text');
  for (const v of [null, undefined, 7, {}, ['a']]) assert.equal(cleanText(v, 80), '');
});

test('dates: only a real day as YYYY-MM-DD is kept', () => {
  assert.equal(toIsoDate('2026-11-14'), '2026-11-14');
  assert.equal(toIsoDate(' 2028-02-29 '), '2028-02-29', 'a leap day');
  for (const v of ['2026-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '11/14/2026', '2026-11-14T10:00:00Z', '26-11-14', '1999-12-31', '2101-01-01', '', null, 20261114, new Date(0)]) {
    assert.equal(toIsoDate(v), null, String(v));
  }
});

test('amounts: dollars with two decimals, never negative, never absurd, never a guess', () => {
  assert.equal(toDollars(70), 70);
  assert.equal(toDollars(6.066), 6.07);
  assert.equal(toDollars(0.1 + 0.2), 0.3);
  assert.equal(toDollars('$1,309.00'), 1309);
  assert.equal(toDollars(' 70.5 '), 70.5);
  assert.equal(toDollars('12'), 12);
  assert.equal(toDollars(MAX_DOLLARS), MAX_DOLLARS);
  for (const v of [-5, '-5', MAX_DOLLARS + 0.01, 1e12, NaN, Infinity, '', '  ', 'seventy', '70 dollars', '1.234,56', '1,23', '12.345', '1e3', '=70', null, undefined, true, [70], { total: 70 }]) {
    assert.equal(toDollars(v), null, String(v));
  }
  assert.equal(toDollars(0), null, 'a total of nothing is not an expense');
  assert.equal(toDollars(0.004), null);
  assert.equal(toDollars(0, { zero: true }), 0, 'a tax of 0 is a tax of 0');
  assert.equal(toDollars('0.00', { zero: true }), 0);
});

test('normalizeReceipt: a good read comes through unchanged', () => {
  assert.deepEqual(normalizeReceipt({ vendor: 'Harbor Hardware & Supply', date: '2026-11-14', total: 70, tax: 6.07, category: 'repairs', confidence: 0.93 }, 'reader'),
    { vendor: 'Harbor Hardware & Supply', date: '2026-11-14', total: 70, tax: 6.07, category: 'repairs', confidence: 0.93, source: 'reader' });
});

test('normalizeReceipt: anything unusable becomes empty, never a guess', () => {
  const empty = { vendor: '', date: null, total: null, tax: null, category: null, confidence: 0, source: 'reader' };
  for (const raw of [null, undefined, 5, 'receipt', [], [{ total: 5 }]]) assert.deepEqual(normalizeReceipt(raw, 'reader'), empty);
  const r = normalizeReceipt({ vendor: 42, date: '14 Nov', total: -70, tax: 'n/a', category: 'groceries', confidence: 'high' }, 'reader');
  assert.deepEqual(r, empty);
  assert.equal(normalizeReceipt({ total: 5e9, confidence: 0.99 }, 'reader').total, null, 'an absurd total is dropped');
  assert.equal(normalizeReceipt({ total: 20, tax: 25 }, 'reader').tax, null, 'a tax larger than the total is dropped');
  assert.equal(normalizeReceipt({ total: 20, tax: 0 }, 'reader').tax, 0);
  assert.equal(normalizeReceipt({ total: null, tax: 3 }, 'reader').tax, 3, 'a tax is kept when the total is not known');
  assert.equal(normalizeReceipt({ vendor: `A\n\u0000B ${'y'.repeat(300)}` }, 'reader').vendor.length, MAX_VENDOR);
});

test('normalizeReceipt: confidence is 0 to 1; the owner is always sure', () => {
  assert.equal(normalizeReceipt({ confidence: 7 }, 'reader').confidence, 1);
  assert.equal(normalizeReceipt({ confidence: -3 }, 'reader').confidence, 0);
  assert.equal(normalizeReceipt({ confidence: '0.8' }, 'reader').confidence, 0.8);
  for (const c of [null, undefined, true, '', 'sure', NaN, {}]) assert.equal(normalizeReceipt({ confidence: c }, 'reader').confidence, 0, String(c));
  const o = normalizeReceipt({ vendor: 'x', total: '12.50', confidence: 0.1 }, 'owner');
  assert.deepEqual([o.confidence, o.source, o.total], [1, 'owner', 12.5]);
});

test('normalizeReceipt does not change what it is given', () => {
  const raw = Object.freeze({ vendor: ' x ', date: '2026-01-02', total: '5', tax: null, category: 'other', confidence: 2 });
  normalizeReceipt(raw, 'reader');
  assert.deepEqual(raw, { vendor: ' x ', date: '2026-01-02', total: '5', tax: null, category: 'other', confidence: 2 });
});

test('the check-this rule: under 0.7, or no total, or no date', () => {
  assert.equal(CHECK_BELOW, 0.7);
  const ok = { confidence: 0.7, total: 70, date: '2026-11-14' };
  assert.deepEqual(checkReasons(ok), []);
  assert.deepEqual(checkReasons({ ...ok, confidence: 0.69 }), ['unsure']);
  // the two wrong totals an earlier test found came with confidence 0.3 and 0.5: both are caught
  assert.deepEqual(checkReasons({ ...ok, confidence: 0.5 }), ['unsure']);
  assert.deepEqual(checkReasons({ ...ok, confidence: 0.3 }), ['unsure']);
  assert.deepEqual(checkReasons({ ...ok, total: null }), ['no_total']);
  assert.deepEqual(checkReasons({ ...ok, date: null }), ['no_date']);
  assert.deepEqual(checkReasons({ confidence: 0.05, total: null, date: null }), ['unsure', 'no_total', 'no_date']);
  assert.deepEqual(checkReasons({ total: 70, date: '2026-11-14' }), ['unsure'], 'no confidence at all is not sure');
  assert.deepEqual(checkReasons(normalizeReceipt({ total: 70, date: '2026-11-14', confidence: 'very' }, 'reader')), ['unsure']);
  assert.deepEqual(checkReasons(null), [], 'nothing was read, so there is nothing of the reader to check');
});

test("the owner's edits always win, field by field; a field they cleared stays cleared", () => {
  const read = normalizeReceipt({ vendor: 'Shield Home Insurance', date: '2026-12-05', total: 1289, tax: 4, category: 'insurance', confidence: 0.5 }, 'reader');
  assert.deepEqual(applyEdits(read, {}), { vendor: 'Shield Home Insurance', date: '2026-12-05', total: 1289, tax: 4, category: 'insurance' });
  assert.deepEqual(applyEdits(read, { total: '1,309.00' }), { vendor: 'Shield Home Insurance', date: '2026-12-05', total: 1309, tax: 4, category: 'insurance' });
  assert.deepEqual(applyEdits(read, { tax: '', category: '', vendor: 'Shield' }), { vendor: 'Shield', date: '2026-12-05', total: 1289, tax: null, category: null });
  assert.deepEqual(applyEdits(null, { vendor: 'Mike', total: '85' }), { vendor: 'Mike', date: null, total: 85, tax: null, category: null });
  assert.deepEqual(applyEdits(read, { total: 'eighty' }).total, null, 'what the owner typed is not swapped back for the reader\'s figure');
  assert.deepEqual(applyEdits(read, { hacked: 1 }), applyEdits(read, {}), 'only the five fields exist');
  assert.deepEqual(RECEIPT_FIELDS, ['vendor', 'date', 'total', 'tax', 'category']);
});

test('ids and paths: two files per receipt, under the folder named after the user', () => {
  assert.equal(isReceiptId('k3j9x0ab12'), true);
  for (const v of ['short', 'Has-Caps1', '../../etc/passwd', 'a/b/c/d/e/f/g', 'abcd1234.json', '', null, 12345678, 'x'.repeat(41)]) assert.equal(isReceiptId(v), false, String(v));
  assert.deepEqual(receiptPaths('0d7c1f6e-aaaa-4bbb-8ccc-123456789abc', 'k3j9x0ab12'),
    { folder: '0d7c1f6e-aaaa-4bbb-8ccc-123456789abc', photo: '0d7c1f6e-aaaa-4bbb-8ccc-123456789abc/k3j9x0ab12.jpg', record: '0d7c1f6e-aaaa-4bbb-8ccc-123456789abc/k3j9x0ab12.json' });
  for (const [u, id] of [['', 'k3j9x0ab12'], ['a/b', 'k3j9x0ab12'], ['..', 'k3j9x0ab12'], [null, 'k3j9x0ab12'], ['u-1', '../x'], ['u-1', null]]) assert.equal(receiptPaths(u, id), null, `${u} ${id}`);
});

test('makeRecord: the form is the owner\'s word; what the reader said is kept beside it', () => {
  const read = { vendor: 'Shield Home Insurance', date: null, total: 1289, tax: null, category: 'insurance', confidence: 0.5, extra: 'x' };
  const r = makeRecord({ id: 'abcd1234', fields: { vendor: 'Shield Home Insurance', date: '2026-12-05', total: '1309', tax: '', category: 'insurance' }, read, place_id: 'p1', place: ' Maple\nHouse ', checked: true, added_at: '2026-12-06T10:00:00.000Z' });
  assert.deepEqual(r, { v: 1, id: 'abcd1234', vendor: 'Shield Home Insurance', date: '2026-12-05', total: 1309, tax: null, category: 'insurance', place_id: 'p1', place: 'Maple House', checked: true,
    read: { vendor: 'Shield Home Insurance', date: null, total: 1289, tax: null, category: 'insurance', confidence: 0.5 }, added_at: '2026-12-06T10:00:00.000Z' });
  assert.equal(makeRecord({ id: 'bad id', fields: {} }), null);
  const bare = makeRecord({ id: 'abcd1234', fields: {}, place_id: 'no such/place', place: 'x', checked: 'yes', added_at: 'yesterday' });
  assert.deepEqual([bare.read, bare.place_id, bare.place, bare.checked, bare.added_at], [null, null, '', false, null]);
});

test('parseRecord: a stored file is made safe again, and the file name decides the id', () => {
  const stored = JSON.parse(JSON.stringify(rec({ read: { vendor: 'x', total: 70, date: '2026-11-14', confidence: 0.9 }, place_id: 'p1', place: 'Maple House' })));
  assert.deepEqual(parseRecord(stored, 'abcd1234'), stored);
  assert.equal(parseRecord({ ...stored, id: 'zzzzzzzz99' }, 'abcd1234').id, 'abcd1234');
  const odd = parseRecord({ vendor: '<b>x</b>', date: 'soon', total: '-1', tax: {}, category: 'crypto', place_id: 5, checked: 1, read: 'hello' }, 'abcd1234');
  assert.deepEqual(odd, { v: 1, id: 'abcd1234', vendor: '<b>x</b>', date: null, total: null, tax: null, category: null, place_id: null, place: '', checked: false, read: null, added_at: null });
  for (const v of [null, 'text', 7, []]) assert.equal(parseRecord(v, 'abcd1234'), null);
  assert.equal(parseRecord(stored, '../x'), null);
});

test('needsCheck: until the owner says they checked it, and always while the total or the date is missing', () => {
  const sure = { vendor: 'x', total: 70, date: '2026-11-14', confidence: 0.9 }, unsure = { ...sure, confidence: 0.4 };
  assert.equal(needsCheck(rec()), false, 'typed by hand, with a total and a date');
  assert.equal(needsCheck(rec({ read: sure })), false);
  assert.equal(needsCheck(rec({ read: unsure })), true);
  assert.equal(needsCheck(rec({ read: unsure, checked: true })), false, 'the owner checked it');
  assert.equal(needsCheck(rec({ read: { ...sure, total: null } })), true, 'the reader gave no total; the owner typed one but has not said they checked');
  assert.equal(needsCheck(rec({ total: '', read: sure, checked: true })), true, 'no total: nothing to add up');
  assert.equal(needsCheck(rec({ date: '', checked: true })), true, 'no date: it is in no year');
  assert.equal(needsCheck(null), true);
});

test('yearOf and yearsOf', () => {
  assert.equal(yearOf({ date: '2026-11-14' }), 2026);
  assert.equal(yearOf({ date: null }), null);
  assert.deepEqual(yearsOf([{ date: '2025-01-01' }, { date: '2026-12-31' }, { date: null }, { date: '2025-06-01' }]), [2026, 2025]);
  assert.deepEqual(yearsOf(null), []);
});

test('summarizeYear: totals by category and by place, in cents, with what still needs a check', () => {
  const list = [
    rec({ id: 'aaaaaaa1', total: 70, tax: 6.07, category: 'supplies', place_id: 'p1', place: 'Maple House' }),
    rec({ id: 'aaaaaaa2', vendor: 'Sparkle', total: 460, tax: '', category: 'cleaning_maintenance', place_id: 'p1', place: 'Maple House' }),
    rec({ id: 'aaaaaaa3', vendor: 'Bulk Club', total: 310, tax: 23.6, category: 'supplies', place_id: 'p2', place: 'Pool house', read: { total: 310, date: '2026-11-08', confidence: 0.5 } }),
    rec({ id: 'aaaaaaa4', vendor: 'Unknown', total: 0.1, tax: '', category: '', date: '2026-01-01' }),
    rec({ id: 'aaaaaaa5', vendor: 'Unknown 2', total: 0.2, tax: '', category: '', date: '2026-12-31' }),
    rec({ id: 'aaaaaaa6', vendor: 'Last year', total: 999, date: '2025-12-31', category: 'repairs' }),
    rec({ id: 'aaaaaaa7', vendor: 'No date', total: 5, date: '' }),
    rec({ id: 'aaaaaaa8', vendor: 'No total', total: '', tax: '', category: 'repairs', date: '2026-03-03' }),
  ];
  const s = summarizeYear(list, 2026);
  assert.deepEqual({ year: s.year, count: s.count, total: s.total, tax: s.tax, toCheck: s.toCheck, undated: s.undated }, { year: 2026, count: 6, total: 840.3, tax: 29.67, toCheck: 2, undated: 1 });
  assert.deepEqual(s.byCategory, [
    { id: 'cleaning_maintenance', label: 'Cleaning and maintenance', count: 1, total: 460 },
    { id: 'repairs', label: 'Repairs', count: 1, total: 0 },
    { id: 'supplies', label: 'Supplies', count: 2, total: 380 },
    { id: null, label: 'No category', count: 2, total: 0.3 },
  ]);
  assert.deepEqual(s.byPlace, [
    { place_id: 'p1', place: 'Maple House', count: 2, total: 530 },
    { place_id: 'p2', place: 'Pool house', count: 1, total: 310 },
    { place_id: null, place: 'No place chosen', count: 3, total: 0.3 },
  ]);
  assert.equal(s.byCategory.reduce((a, c) => a + Math.round(c.total * 100), 0), Math.round(s.total * 100), 'the categories add up to the total');
  assert.equal(s.byPlace.reduce((a, c) => a + Math.round(c.total * 100), 0), Math.round(s.total * 100), 'the places add up to the total');
  assert.deepEqual(summarizeYear(list, 2025).byCategory, [{ id: 'repairs', label: 'Repairs', count: 1, total: 999 }]);
  const none = summarizeYear(list, 2024);
  assert.deepEqual([none.count, none.total, none.byCategory, none.byPlace, none.toCheck], [0, 0, [], [], 0]);
  assert.deepEqual(summarizeYear(null, 2026).count, 0);
});

test('summarizeYear: many small amounts add up exactly', () => {
  const list = Array.from({ length: 1000 }, (_, i) => rec({ id: `r${String(i).padStart(7, '0')}`, total: 0.1, tax: 0.01 }));
  const s = summarizeYear(list, 2026);
  assert.deepEqual([s.total, s.tax], [100, 10]);
});

test('csvCell: text that would run as a formula is shown as text; commas and quotes are quoted', () => {
  assert.equal(csvCell('Harbor Hardware'), 'Harbor Hardware');
  assert.equal(csvCell('=HYPERLINK("http://x","pay")'), `"'=HYPERLINK(""http://x"",""pay"")"`);
  assert.equal(csvCell('+1 555 0100'), "'+1 555 0100");
  assert.equal(csvCell('-10% Store'), "'-10% Store");
  assert.equal(csvCell('@home'), "'@home");
  assert.equal(csvCell('\tx'), "'\tx");
  assert.equal(csvCell('\rx'), `"'\rx"`);
  assert.equal(csvCell('Linen, Towel & "Co"'), '"Linen, Towel & ""Co"""');
  assert.equal(csvCell('a\nb'), '"a\nb"');
  assert.equal(csvCell(' padded '), '" padded "');
  assert.equal(csvCell(null), ''); assert.equal(csvCell(undefined), ''); assert.equal(csvCell(70), '70');
});

test('toCsv: one row a receipt, oldest first, amounts with two decimals, unknown amounts empty', () => {
  const csv = toCsv([
    rec({ id: 'aaaaaaa2', vendor: '=cmd|" /C calc"!A0', total: 460, tax: '', category: 'cleaning_maintenance', date: '2026-11-29', place_id: 'p1', place: 'Maple House, rear' }),
    rec({ id: 'aaaaaaa1', vendor: 'Harbor Hardware', total: 70, tax: 6.07, category: 'supplies', date: '2026-11-14', read: { total: 70, date: '2026-11-14', confidence: 0.4 } }),
    rec({ id: 'aaaaaaa3', vendor: '@SocialAds', total: '', tax: 0, category: '', date: '' }),
  ]);
  assert.deepEqual(csv.split('\r\n'), [
    'Date,Vendor,Category,Total,Tax,Place,Needs a check,Photo file',
    '2026-11-14,Harbor Hardware,Supplies,70.00,6.07,,yes,aaaaaaa1.jpg',
    `2026-11-29,"'=cmd|"" /C calc""!A0",Cleaning and maintenance,460.00,,"Maple House, rear",,aaaaaaa2.jpg`,
    ",'@SocialAds,,,0.00,,yes,aaaaaaa3.jpg",
    '',
  ]);
  assert.equal(toCsv([]), `${CSV_HEADER.join(',')}\r\n`);
  assert.equal(toCsv(null), `${CSV_HEADER.join(',')}\r\n`);
  for (const line of csv.split('\r\n').slice(1)) assert.doesNotMatch(line, /(^|,)"?[=+\-@]/, 'no cell starts a formula');
});
