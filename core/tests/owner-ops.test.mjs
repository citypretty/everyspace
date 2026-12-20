import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMoney, parseDay, parseCsv, toCsv, parseExpenseCsv, parsePayoutCsv, earningsSummary, earningsCsv, entriesCsv,
  marketsFor, currentPrice, priceHistory, datedPrices, latestBasePrices, askingKeyFor, inboxThreads, managerMessages, conflictWords,
} from '../owner-ops.js';
import { proposeActions } from '../ai-manager.js';

// made-up places only
const properties = [{ id: 'p1', title: 'Fictional house', address: '1 Example St' }, { id: 'p2', title: 'Sample flat', address: '2 Example St' }];
const spaces = [{ id: 's1', property_id: 'p1', title: 'Room', category: 'private_room' }, { id: 's2', property_id: 'p1', title: 'Yard', category: 'backyard' }, { id: 's3', property_id: 'p2', title: 'Room', category: 'private_room' }];

test('money and dates are read strictly; anything unclear is null, never 0', () => {
  assert.equal(parseMoney('$1,234.50'), 123450);
  assert.equal(parseMoney('85'), 8500);
  assert.equal(parseMoney('0'), 0);
  for (const bad of ['', '-5', 'abc', '1.234', '12,34', '$']) assert.equal(parseMoney(bad), null, bad);
  assert.equal(parseDay('2027-01-14'), '2027-01-14');
  assert.equal(parseDay('1/4/2027'), '2027-01-04');
  assert.equal(parseDay('01/04/27'), '2027-01-04');
  for (const bad of ['2027-02-30', '13/01/2027', 'Jan 4', '']) assert.equal(parseDay(bad), null, bad);
});

test('CSV: quotes, commas inside quotes, tabs from a spreadsheet paste, blank lines', () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","say ""hi"""\n\n1,2'), [['a', 'b'], ['x, y', 'say "hi"'], ['1', '2']]);
  assert.deepEqual(parseCsv('date\tamount\n2027-01-01\t5'), [['date', 'amount'], ['2027-01-01', '5']]);
});

test('CSV out: a cell that looks like a formula is defused; plain and negative numbers are kept', () => {
  assert.equal(toCsv([['=SUM(A1)', '-12.50', 'a,b', '+cmd']]), `"'=SUM(A1)",-12.50,"a,b","'+cmd"\r\n`);
});

test('expenses from a CSV paste: each row booked to a space, a place, or the only place; bad rows named, not guessed', () => {
  const csv = 'Date,Amount,Category,Space,Place,Note\n2027-01-14,85,Cleaning,Fictional house / Room,,after stay\n2027-01-15,$23.00,supplies,,Sample flat,\n2027-01-16,10,cleaning,Room,,\n2027-02-30,5,cleaning,,Sample flat,\n2027-01-17,abc,cleaning,,Sample flat,\n2027-01-18,5,yachts,,Sample flat,';
  const { rows, errors } = parseExpenseCsv(csv, { spaces, properties });
  assert.deepEqual(rows, [
    { property_id: 'p1', space_id: 's1', category: 'cleaning', amount_cents: 8500, incurred_on: '2027-01-14', note: 'after stay' },
    { property_id: 'p2', space_id: null, category: 'supplies', amount_cents: 2300, incurred_on: '2027-01-15', note: null },
  ]);
  assert.equal(errors.length, 4);
  assert.match(errors[0], /Row 4: no single space is called "Room"/); // two spaces are called Room
  assert.match(errors[1], /Row 5: the date/);
  assert.match(errors[2], /Row 6: the amount/);
  assert.match(errors[3], /Row 7: "yachts"/);
  assert.match(parseExpenseCsv('2027-01-01,5', { spaces, properties }).errors[0], /name the columns/);
  // one place only: a row with neither space nor place goes to it
  assert.equal(parseExpenseCsv('date,amount\n2027-01-01,5', { spaces: spaces.slice(0, 2), properties: properties.slice(0, 1) }).rows[0].property_id, 'p1');
});

test('payouts from a CSV paste: gross, the site fee, cleaning and tax; the parts may not exceed the gross', () => {
  const csv = 'date,space,site,gross,fee,cleaning,tax\n2027-01-20,Fictional house / Room,Airbnb,500,15,60,40\n2027-01-21,Yard,,120,,,\n2027-01-22,Yard,Myspace,10,,,\n2027-01-23,Yard,,10,20,,';
  const { rows, errors } = parsePayoutCsv(csv, { spaces, properties, sites: { airbnb: 'Airbnb', vrbo: 'Vrbo' } });
  assert.deepEqual(rows.map((r) => [r.space_id, r.channel_key, r.gross_cents, r.platform_fee_cents, r.cleaning_cents, r.tax_cents, r.earned_on, r.source]), [
    ['s1', 'airbnb', 50000, 1500, 6000, 4000, '2027-01-20', 'csv'], ['s2', null, 12000, 0, 0, 0, '2027-01-21', 'csv']]);
  assert.equal(errors.length, 2); assert.match(errors[0], /Myspace/); assert.match(errors[1], /more than the gross/);
});

test('earnings: per month and space, from the owner\'s entries only; a whole-place expense is its own "Shared costs" row', () => {
  const payouts = [
    { space_id: 's1', property_id: 'p1', gross_cents: 50000, platform_fee_cents: 1500, cleaning_cents: 6000, tax_cents: 4000, earned_on: '2027-01-20' },
    { space_id: 's1', property_id: 'p1', gross_cents: 20000, platform_fee_cents: 600, cleaning_cents: 0, tax_cents: 0, earned_on: '2027-02-02' },
  ];
  const expenses = [{ space_id: 's1', property_id: 'p1', amount_cents: 8500, incurred_on: '2027-01-14' }, { space_id: null, property_id: 'p1', category: 'supplies', amount_cents: 2300, incurred_on: '2027-01-15' }];
  const s = earningsSummary({ payouts, expenses, spaces, properties });
  assert.deepEqual(s.map((m) => m.month), ['2027-02', '2027-01']);
  const jan = s[1];
  assert.deepEqual(jan.rows.map((r) => [r.label, r.gross, r.siteFees, r.passedOn, r.expenses, r.net]), [
    ['Fictional house / Room', 50000, 1500, 10000, 8500, 30000], ['Shared costs: Fictional house', 0, 0, 0, 2300, -2300]]);
  assert.deepEqual(jan.total, { gross: 50000, siteFees: 1500, passedOn: 10000, expenses: 10800, net: 27700 });
  assert.deepEqual(earningsSummary({ payouts: [], expenses: [], spaces, properties }), [], 'nothing entered: nothing shown, never zeros');
  const csv = earningsCsv(s);
  assert.match(csv, /^month,space,gross,site_fees,cleaning_and_tax_passed_on,expenses,net\r\n/);
  assert.match(csv, /2027-01,Shared costs: Fictional house,0\.00,0\.00,0\.00,23\.00,-23\.00/);
  assert.match(entriesCsv({ payouts, expenses, spaces, properties, sites: {} }), /expense,2027-01-15,Fictional house,,supplies,,,,,23\.00,\r\n/);
});

test('prices: markets per kind of space; the newest base price is current; history and date ranges kept apart', () => {
  assert.deepEqual(marketsFor('private_room'), ['night', 'month']);
  assert.deepEqual(marketsFor('pool'), ['hour']);
  assert.deepEqual(marketsFor('unknown-kind'), ['night', 'hour', 'month']);
  const rules = [
    { id: 'a', space_id: 's1', unit: 'night', rule_type: 'base', amount_cents: 12000, created_at: '2027-01-01T00:00Z' },
    { id: 'b', space_id: 's1', unit: 'night', rule_type: 'base', amount_cents: 13000, created_at: '2027-01-05T00:00Z' },
    { id: 'c', space_id: 's1', unit: 'night', rule_type: 'seasonal', amount_cents: 10800, starts_on: '2027-01-10', ends_on: '2027-01-12', created_at: '2027-01-06T00:00Z', set_by: 'manager' },
    { id: 'd', space_id: 's1', unit: 'month', rule_type: 'base', amount_cents: 250000, created_at: '2027-01-02T00:00Z' },
    { id: 'e', space_id: 's1', unit: 'night', rule_type: 'base', amount_cents: 99, channel_key: 'vrbo', created_at: '2027-01-09T00:00Z' },
  ];
  assert.equal(currentPrice(rules, 's1', 'night').id, 'b');
  assert.equal(currentPrice(rules, 's2', 'night'), null);
  assert.deepEqual(priceHistory(rules, 's1', 'night').map((r) => r.id), ['e', 'c', 'b', 'a']);
  assert.deepEqual(datedPrices(rules, 's1', 'night', '2027-01-11').map((r) => r.id), ['c']);
  assert.deepEqual(datedPrices(rules, 's1', 'night', '2027-01-13'), []);
  assert.deepEqual(latestBasePrices(rules).sort((x, y) => x.unit.localeCompare(y.unit)), [
    { space_id: 's1', unit: 'month', amount_cents: 250000, rule_type: 'base' }, { space_id: 's1', unit: 'night', amount_cents: 13000, rule_type: 'base' }]);
  assert.equal(askingKeyFor('adu'), 'adu'); assert.equal(askingKeyFor('pool'), null);
});

test('inbox: threads with their replies; needs a reply first; a draft is not an answer', () => {
  const msgs = [
    { id: 'm1', direction: 'inbound', sent_at: '2027-01-01T10:00Z', created_at: '2027-01-01T10:00Z', space_id: 's1' },
    { id: 'm2', direction: 'inbound', sent_at: '2027-01-02T10:00Z', created_at: '2027-01-02T10:00Z', space_id: 's1' },
    { id: 'm3', direction: 'inbound', sent_at: '2027-01-03T10:00Z', created_at: '2027-01-03T10:00Z', space_id: 's2' },
    { id: 'r1', direction: 'outbound', status: 'draft', reply_to: 'm1', created_at: '2027-01-01T11:00Z', space_id: 's1' },
    { id: 'r2', direction: 'outbound', status: 'sent_elsewhere', reply_to: 'm2', created_at: '2027-01-02T11:00Z', space_id: 's1' },
  ];
  assert.deepEqual(inboxThreads(msgs).map((t) => [t.message.id, t.state, t.replies.map((r) => r.id).join()]), [['m3', 'needs_reply', ''], ['m1', 'draft', 'r1'], ['m2', 'answered', 'r2']]);
  // the AI manager drafts a reply only where the guest's message is the newest in its thread
  const p = proposeActions({ now: '2027-01-04T00:00Z', spaces, messages: managerMessages(msgs) });
  assert.deepEqual(p.filter((x) => x.action === 'reply_draft').map((x) => x.payload.message_id), ['m3']);
});

test('owner holds: what the availability check found, in words', () => {
  const words = conflictWords([
    { kind: 'overlap', reservation_id: 'r1' }, { kind: 'hold', hold_id: 'h1' }, { kind: 'overlap', reservation_id: 'r2' }, { kind: 'capacity' },
  ], { reservations: [{ id: 'r1', kind: 'booking', channel: 'airbnb' }, { id: 'r2', kind: 'owner_block', channel: 'everyspace' }], holds: [{ id: 'h1', channel: 'vrbo' }],
    siteName: (c) => ({ airbnb: 'Airbnb', vrbo: 'Vrbo' })[c] ?? c, when: () => 'Jan 3 – Jan 5' });
  assert.deepEqual(words, ['Booked on Airbnb, Jan 3 – Jan 5.', 'A request from Vrbo is held for Jan 3 – Jan 5.', 'You already keep Jan 3 – Jan 5 for yourself.', 'Every unit of this space is taken then.']);
});
