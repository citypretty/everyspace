// Which times are offered, and how they are labelled: pure functions, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidateStarts, groupForVisitor, openSlots } from '../supabase/functions/_shared/booking/slots.ts';
import type { Settings } from '../supabase/functions/_shared/booking/slots.ts';
import { dateIn, isTimeZone, iso, timeLabel, wallToUtc } from '../supabase/functions/_shared/booking/time.ts';
import { compose, toHtml } from '../supabase/functions/_shared/booking/emails.ts';
import { email, instant, oneLine, settingsPatch, text } from '../supabase/functions/_shared/booking/validate.ts';

const LA = 'America/Los_Angeles';
const S: Settings = { slot_minutes: 15, days: [1, 2, 3, 4, 5], window_working_days: 10, min_notice_hours: 12, max_per_day: 6, hours: [{ start: '12:00', end: '15:00' }],
  tz: LA, days_off: [], paused: false, email_texts: {}, owner_emails: [], contact_email: null, mail_cap_reached: false };
const at = (s: string) => Date.parse(s);
const days = (s: Settings, now: string, tz = LA) => groupForVisitor(openSlots(s, at(now), [], []), at(now), tz);

test('slots: 12 starts a day from 12:00 to 2:45 PM in Los Angeles, Monday to Friday, for 10 working days', () => {
  const d = days(S, '2026-12-28T05:00:00Z'); // Sunday 9 PM in Los Angeles: Monday noon is 15 hours away
  assert.deepEqual(d.map((x) => x.date), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08']);
  assert.deepEqual(d[0].times.map((t) => t.label), ['12:00 PM', '12:15 PM', '12:30 PM', '12:45 PM', '1:00 PM', '1:15 PM', '1:30 PM', '1:45 PM', '2:00 PM', '2:15 PM', '2:30 PM', '2:45 PM']);
  assert.equal(d[0].label, 'Monday, December 28');
  assert.deepEqual(d[0].times[0], { start_utc: '2026-12-28T20:00:00.000Z', label: '12:00 PM', taken: false });
});

test('slots: at least 12 hours notice, to the minute, and a day with nothing left does not use up a working day', () => {
  const start = at('2026-12-29T20:00:00Z');
  assert.equal(candidateStarts(S, start - 12 * 3_600_000)[0], start);
  assert.equal(candidateStarts(S, start - 12 * 3_600_000 + 1)[0], start + 900_000);
  assert.equal(days(S, '2026-12-29T18:00:00Z').length, 10);
  assert.equal(days(S, '2026-12-29T18:00:00Z')[0].date, '2026-12-30');
});

test('slots: days off, other days and other hours come from the settings', () => {
  const d = days({ ...S, days_off: ['2026-12-28', '2027-01-01'], window_working_days: 4 }, '2026-12-28T05:00:00Z');
  assert.deepEqual(d.map((x) => x.date), ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-04']);
  assert.equal(days({ ...S, days: [6], hours: [{ start: '09:00', end: '09:30' }, { start: '20:00', end: '20:15' }], window_working_days: 1 }, '2026-12-28T05:00:00Z')[0].times.length, 3);
  assert.deepEqual(days({ ...S, days: [] }, '2026-12-28T05:00:00Z'), []);
});

test('daylight saving: noon in Los Angeles stays noon when the US and Europe change on different dates', () => {
  // US changes 14 March 2027, Europe 28 March 2027. In between, Paris is 8 hours ahead instead of 9.
  const label = (date: string, tz: string) => timeLabel(wallToUtc(date, '12:00', LA)!, tz);
  assert.deepEqual(['2027-03-12', '2027-03-15', '2027-03-29'].map((d) => iso(wallToUtc(d, '12:00', LA)!).slice(11, 16)), ['20:00', '19:00', '19:00']);
  assert.deepEqual(['2027-03-12', '2027-03-15', '2027-03-29'].map((d) => label(d, 'Europe/Paris')), ['9:00 PM', '8:00 PM', '9:00 PM']);
  assert.deepEqual(['2027-03-12', '2027-03-15', '2027-03-29'].map((d) => label(d, 'America/New_York')), ['3:00 PM', '3:00 PM', '3:00 PM']);
  assert.deepEqual(['2027-03-12', '2027-03-15', '2027-03-29'].map((d) => label(d, 'Asia/Tokyo')), ['5:00 AM', '4:00 AM', '4:00 AM']);
  // Autumn 2026: Europe changes 25 October, the US 1 November.
  assert.deepEqual(['2026-10-23', '2026-10-26', '2026-11-02'].map((d) => label(d, 'Europe/Paris')), ['9:00 PM', '8:00 PM', '9:00 PM']);
  // A window across the change keeps the same Los Angeles labels every day.
  for (const d of days(S, '2027-03-11T05:00:00Z')) assert.deepEqual([d.times.length, d.times[0].label], [12, '12:00 PM']);
});

test('daylight saving: a skipped hour gives no time, a repeated hour gives the first one', () => {
  assert.equal(wallToUtc('2027-03-14', '02:30', LA), null);
  assert.equal(iso(wallToUtc('2026-11-01', '01:30', LA)!), '2026-11-01T08:30:00.000Z');
});

test('visitors in Paris, New York and Tokyo see their own dates, labels and weeks', () => {
  const now = '2026-12-30T04:00:00Z'; // Tuesday evening in Los Angeles, Wednesday in Paris and Tokyo
  const paris = days(S, now, 'Europe/Paris');
  assert.deepEqual([paris[0].label, paris[0].times[0].label], ['Wednesday, December 30', '9:00 PM']);
  assert.equal(days(S, now, 'America/New_York')[0].times[0].label, '3:00 PM');
  const tokyo = days(S, now, 'Asia/Tokyo');
  assert.deepEqual([tokyo[0].date, tokyo[0].label, tokyo[0].times[0].label], ['2026-12-31', 'Thursday, December 31', '5:00 AM']);
  // Friday in Los Angeles is Saturday in Tokyo.
  assert.equal(tokyo[2].label, 'Saturday, January 2');
  assert.deepEqual(tokyo.map((d) => d.week), ['this', 'this', 'this', ...Array(5).fill('next'), 'later', 'later']);
});

test('"this week" follows the visitor\'s Monday, not the owner\'s', () => {
  const now = '2027-01-04T01:00:00Z'; // still Sunday in Los Angeles, already Monday in Tokyo
  assert.equal(days(S, now)[0].week, 'next');
  assert.equal(days(S, now, 'Asia/Tokyo')[0].week, 'this');
  // Midnight split: a 7-10 AM window in Los Angeles is one day in Paris but two days in Tokyo.
  const early = { ...S, hours: [{ start: '06:00', end: '08:00' }], window_working_days: 1 };
  assert.equal(days(early, now, 'Asia/Tokyo').length, 2);
  assert.equal(dateIn(at('2027-01-04T15:00:00Z'), 'Asia/Tokyo'), '2027-01-05');
});

test('busy times are left out, taken times are marked, and a full day is all taken', () => {
  const now = at('2026-12-28T05:00:00Z');
  const open = openSlots(S, now, [{ start: '2026-12-28T20:10:00Z', end: '2026-12-28T20:20:00Z' }], ['2026-12-28T21:00:00+00:00']);
  const monday = groupForVisitor(open, now, LA)[0].times;
  assert.deepEqual(monday.slice(0, 3).map((t) => [t.label, t.taken]), [['12:30 PM', false], ['12:45 PM', false], ['1:00 PM', true]]); // an overlap of 5 minutes removes both
  const six = Array.from({ length: 6 }, (_, i) => iso(at('2026-12-28T20:00:00Z') + i * 900_000));
  const full = groupForVisitor(openSlots(S, now, [], six), now, LA);
  assert.ok(full[0].times.every((t) => t.taken)); assert.ok(full[1].times.every((t) => !t.taken));
});

// ---------------------------------------------------------------- words and input
const LINK = `https://site.test/call/#manage=${'a'.repeat(101)}`;
const LINKS = { manage_url: LINK, rebook_url: `${LINK}&rebook=1` };
const PERSON = { start_utc: '2026-12-29T20:15:00Z', visitor_tz: 'Europe/Paris', first_name: 'Ana', last_name: 'Test', email: 'ana@example.com', role: 'host', note: null, estimate_address: null, estimate_summary: null };

test('emails: visitor text stays plain, is escaped in HTML, and is never read as a placeholder', () => {
  const m = compose('new_request', { ...PERSON, first_name: '{code}<b>', note: '<script>alert(1)</script> {manage_url} https://evil.test/#manage=x' }, S, LINKS, { code: '123456' });
  assert.ok(m.text.includes('<script>alert(1)</script> {manage_url}')); assert.ok(!m.text.includes('123456'));
  assert.ok(m.html.includes('&lt;script&gt;')); assert.ok(!/<script|<b>|<a /.test(m.html));
  assert.equal(compose('new_request', { ...PERSON, first_name: 'A\r\nBcc: x@example.com' }, S, LINKS).subject, 'New call request: A Bcc: x@example.com Test');
});

test('emails: every visitor email except the code has the link, also when the owner writes their own words', () => {
  for (const kind of ['request_received', 'accepted', 'another_time', 'declined', 'expired', 'cancelled'] as const) {
    for (const opts of [{ code: '123456' }, { code: '123456', written: 'Short.' }]) {
      const m = compose(kind, PERSON, { ...S, email_texts: { [kind]: { body: 'Own words' } } }, LINKS, opts);
      assert.equal(m.text.split(`Change or cancel: ${LINK}`).length, 2, kind);
      assert.equal(m.text.includes(LINKS.rebook_url), kind === 'another_time' || kind === 'expired', kind);
      assert.ok(m.html.includes(`<a href="${LINK}">`), kind);
    }
  }
  assert.ok(compose('code', PERSON, { ...S, email_texts: { code: { subject: 'Hello', body: 'No number' } } }, LINKS, { code: '123456' }).text.includes('123456'));
  for (const texts of [{}, { code: { body: '{code} {manage_url} {rebook_url}' } }]) {
    const m = compose('code', PERSON, { ...S, email_texts: texts }, LINKS, { code: '123456' });
    assert.ok(!/Ana|manage=/.test(m.subject + m.text + m.html), 'nothing typed and no link goes to an unproven address');
  }
  assert.ok(compose('request_received', PERSON, S, LINKS).text.includes('Tuesday, December 29 at 9:15 PM (Europe/Paris time)'));
  assert.ok(!toHtml('https://evil.test/', 'https://site.test/call/').includes('<a'));
});

test('input: line breaks, bad emails, dates, zones and settings are refused or cleaned', () => {
  assert.equal(oneLine(' A\r\nB\u202e\u0000 C '), 'A B C');
  assert.equal(text('a\r\nb', 'note', 10, { lines: true }), 'a\nb');
  assert.throws(() => text('A\ud800', 'first_name', 10), { code: 'VALIDATION' }); assert.equal(text('Zo\u00eb \ud83d\ude00', 'first_name', 10), 'Zo\u00eb \ud83d\ude00');
  assert.equal(email(' Ana@Example.com '), 'ana@example.com');
  for (const bad of ['a@b', 'a b@example.com', 'a@example.com\r\nBcc: b@example.com', '<a@example.com>', 'a@example.com,b@example.com', `${'a'.repeat(250)}@example.com`, 5, null]) assert.throws(() => email(bad), { code: 'VALIDATION' }, String(bad));
  assert.equal(instant('2026-12-29T21:15:00+01:00'), '2026-12-29T20:15:00.000Z');
  for (const bad of ['2026-12-29', '2026-02-31T10:00:00Z', 'tomorrow', '2026-12-29T25:00:00Z', 1, '2026-12-29T20:15:00']) assert.throws(() => instant(bad), { code: 'VALIDATION' }, String(bad));
  assert.ok(isTimeZone('Europe/Paris')); for (const bad of ['Mars/Base', '', '../etc', 'x'.repeat(70), 3]) assert.ok(!isTimeZone(bad));
  assert.deepEqual(settingsPatch({ slot_minutes: 15, days: [5, 1, 1], paused: true }, []), { days: [1, 5], paused: true });
  for (const bad of [{ slot_minutes: 30 }, { days: [8] }, { hours: [{ start: '12:10', end: '15:00' }] }, { hours: [{ start: '15:00', end: '12:00' }] }, { tz: 'Mars' }, { days_off: ['2026-02-31'] }, { paused: 'yes' }, { typo: 1 }, { max_per_day: 0 }, { min_notice_hours: 2 }, { email_texts: { nope: {} } }]) {
    assert.throws(() => settingsPatch(bad, ['code']), { code: 'VALIDATION' }, JSON.stringify(bad));
  }
});
