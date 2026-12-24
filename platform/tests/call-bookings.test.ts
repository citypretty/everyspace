// The two booking functions end to end: real handlers, real SQL (PGlite, in memory), pretend calendar and mailbox. No network.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshDb, as } from './helpers/db.mjs';
import * as pub from '../supabase/functions/booking/index.ts';
import * as adm from '../supabase/functions/booking-admin/index.ts';
import { NO_ADDRESS, visitorKey } from '../supabase/functions/_shared/booking/core.ts';
import type { Deps } from '../supabase/functions/_shared/booking/core.ts';
import { fakeCalendar, fakeMail } from '../supabase/functions/_shared/booking/ports.ts';
import { STATUSES, canChange } from '../supabase/functions/_shared/booking/state.ts';

type Any = any; // deno-lint-ignore-line no-explicit-any
const SERVICE = 'service-key-for-tests-only';
const PAGE = 'https://site.test/call/';
const ORIGIN = 'http://localhost:4210';
const SUNDAY = Date.parse('2026-12-28T05:00:00Z'); // Sunday 9 PM in Los Angeles
const MONDAY_NOON = '2026-12-28T20:00:00.000Z';
const slot = (n: number, day = 0) => new Date(Date.parse(MONDAY_NOON) + day * 86_400_000 + n * 900_000).toISOString();
const MINUTE = 60_000; const HOUR = 60 * MINUTE;

let pg: Any; let now = SUNDAY; let logs: string[] = []; let d: Deps; let ip = 0;
const q = async (sql: string, args: unknown[] = []): Promise<Any[]> => (await pg.query(sql, args)).rows;
const outbox = (kind: string) => q(`select * from call_booking.booking_outbox where kind = $1 order by created_at, id`, [kind]);
const statusOf = async (id: string) => (await q(`select status from call_booking.bookings where id = $1`, [id]))[0].status;

// Every database call runs as the service role, as in production.
const db = (op: string, args: Any = {}) => pg.transaction(async (tx: Any) => {
  await tx.exec('set local role service_role');
  return (await tx.query('select public.call_booking_rpc($1, $2) as r', [op, args])).rows[0].r;
});
const known = (h: Any) => Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined)) as Any; // undefined = leave the header out
const send = async (action: string, body: Any = {}, headers: Any = {}) => {
  const res = await pub.handle(new Request('https://fn.test/booking', { method: 'POST', headers: known({ origin: ORIGIN, 'cf-connecting-ip': `10.0.0.${ip}`, ...headers }), body: JSON.stringify({ action, ...body }) }), d);
  return { status: res.status, body: JSON.parse(await res.text()) as Any, headers: res.headers };
};
// A new idempotency key each time unless the test gives one.
let keys = 0; const K = () => `key-${String(++keys).padStart(8, '0')}`;
const admin = async (action: string, body: Any = {}, headers: Any = {}) => {
  const res = await adm.handle(new Request('https://fn.test/booking-admin', { method: 'POST', headers: { authorization: `Bearer ${SERVICE}`, ...headers }, body: JSON.stringify({ action, admin_email: 'owner@example.com', idempotency_key: K(), ...body }) }), d);
  return { status: res.status, body: JSON.parse(await res.text()) as Any, headers: res.headers };
};
const code = (r: { body: Any }) => r.body.error?.code;
const PERSON = { first_name: 'Ana', last_name: 'Test', email: 'ana@example.com', role: 'host', website: '' };
const hold = async (start = MONDAY_NOON) => { ip++; const r = await send('hold', { start_utc: start, tz: 'Europe/Paris' }); assert.equal(r.status, 200, JSON.stringify(r.body)); return { hold_id: r.body.hold_id, hold_token: r.body.hold_token }; };
const lastCode = async () => /code is (\d{6})/.exec((await q(`select body from call_booking.booking_outbox where kind = 'code' order by ctid desc limit 1`))[0].body)![1];
const request = async (start = MONDAY_NOON, person: Any = {}) => {
  const h = await hold(start);
  assert.deepEqual((await send('request_code', { ...h, ...PERSON, ...person })).body, { code_sent: true, resend_after_s: 30 });
  const r = await send('verify_code', { ...h, code: await lastCode() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { ...h, id: h.hold_id, manage_token: r.body.manage_url.split('#manage=')[1] as string };
};

before(async () => {
  ({ db: pg } = await freshDb());
  await pg.exec('alter table auth.users add column email text'); // the real one has it; the shared test stub does not
});
beforeEach(async () => {
  now = SUNDAY; logs = []; ip = 0;
  await pg.exec(`truncate call_booking.bookings, call_booking.booking_email_codes, call_booking.booking_outbox, call_booking.booking_events,
    call_booking.booking_rate_limits, call_booking.booking_admin_log, call_booking.booking_admin_replies, call_booking.fake_calendar_events;
    delete from call_booking.booking_settings; insert into call_booking.booking_settings (owner_emails, contact_email) values ('{owner@example.com}', 'contact@example.com')`);
  d = { db, now: () => now, log: (c) => { logs.push(c); }, calendar: fakeCalendar(db, () => now), mail: fakeMail(), secret: 's'.repeat(40), serviceKey: SERVICE, managePage: PAGE };
});

// ---------------------------------------------------------------- the whole road
test('from picking a time to a finished call', async () => {
  const s = await send('slots', { tz: 'Europe/Paris' });
  assert.equal(s.body.paused, false); assert.equal(s.body.days.length, 10);
  assert.deepEqual(s.body.days[0].times[0], { start_utc: MONDAY_NOON, label: '9:00 PM', taken: false });

  const b = await request(MONDAY_NOON, { note: 'Hello', share_estimate: { address: '1 Test St', summary: 'Pool' } });
  assert.equal(await statusOf(b.id), 'requested');
  assert.equal((await send('slots', { tz: 'Europe/Paris' })).body.days[0].times[0].taken, true);
  assert.equal((await outbox('request_received'))[0].to_email, 'ana@example.com');
  assert.ok((await outbox('new_request'))[0].body.includes('1 Test St'));

  const list = (await admin('list', { tab: 'new' })).body.bookings;
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].booking_id, list[0].has_account, list[0].account_id, list[0].start_utc, list[0].note], [b.id, false, null, MONDAY_NOON, 'Hello']);
  await pg.query(`insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111', 'Ana@Example.com')`);
  const known = (await admin('list', { tab: 'new' })).body.bookings[0];
  assert.deepEqual([known.has_account, known.account_id], [true, '11111111-1111-1111-1111-111111111111']);

  const preview = (await admin('preview_email', { booking_id: b.id, kind: 'accept' })).body;
  assert.equal(preview.subject, 'EverySpace call: Ana');
  const a = await admin('accept', { booking_id: b.id, email_text: 'See you!' });
  assert.equal(a.body.status, 'accepted'); assert.match(a.body.meet_url, /^https:\/\/meet\.example\.test\//);
  const [event] = await q('select * from call_booking.fake_calendar_events');
  assert.deepEqual([event.title, event.attendee, event.status], ['EverySpace call: Ana', 'ana@example.com', 'confirmed']);
  assert.ok(event.description.startsWith('See you!\n\nChange or cancel: https://site.test/call/#manage='));
  assert.equal((await outbox('calendar_create')).length, 1);
  assert.equal((await admin('list', { tab: 'upcoming' })).body.bookings.length, 1);

  now = Date.parse(slot(1));
  assert.equal((await admin('mark', { booking_id: b.id, outcome: 'done', private_note: 'Nice' })).body.status, 'done');
  assert.equal((await admin('list', { tab: 'past' })).body.bookings[0].private_note, 'Nice');
  await send('track', { event: 'button_click' }); assert.deepEqual((await send('track', { event: 'time_picked' })).body, {});
  assert.deepEqual((await admin('counts')).body.days, [
    { date: '2026-12-28', button_clicks: 1, times_picked: 1, requests: 0, accepted: 0, done: 1 }, { date: '2026-12-27', button_clicks: 0, times_picked: 0, requests: 1, accepted: 1, done: 0 }]);
  const log = await q('select action, outcome, admin_email from call_booking.booking_admin_log order by id');
  assert.ok(log.some((l) => l.action === 'accept' && l.outcome === 'ok' && l.admin_email === 'owner@example.com'));
});

// ---------------------------------------------------------------- holds
// PGlite has one connection, so its 20 calls interleave but their SQL runs one after the other. The second half shows that the index
// refuses on its own, which is what decides between truly simultaneous connections.
test('20 people pick the same time at once: 1 gets it, 19 are told it is taken', async () => {
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => send('hold', { start_utc: MONDAY_NOON, tz: 'Asia/Tokyo' }, { 'cf-connecting-ip': `10.1.0.${i}` })));
  assert.equal(all.filter((r) => r.status === 200).length, 1);
  assert.equal(all.filter((r) => code(r) === 'SLOT_TAKEN').length, 19);
  await assert.rejects(q(`insert into call_booking.bookings (status, start_utc, visitor_tz, hold_expires_at) values ('held', $1, 'UTC', now())`, [MONDAY_NOON]), /bookings_one_active_per_start/);
  // op_hold has no "is it free?" check of its own: it inserts, and turns the index's refusal into SLOT_TAKEN.
  const [{ prosrc }] = await q(`select prosrc from pg_proc where proname = 'op_hold'`);
  assert.ok(!/exists/.test(prosrc)); assert.match(prosrc, /exception when unique_violation/);
});

test('a hold ends after 10 minutes and frees the time, with or without the job', async () => {
  const h = await hold(); ip++;
  assert.equal(code(await send('hold', { start_utc: MONDAY_NOON, tz: 'UTC' })), 'SLOT_TAKEN');
  now += 10 * MINUTE;
  assert.equal(code(await send('request_code', { ...h, ...PERSON })), 'HOLD_EXPIRED');
  assert.equal((await send('slots', { tz: 'UTC' })).body.days[0].times[0].taken, false);
  await hold();
  assert.equal(await statusOf(h.hold_id), 'expired');
  now += 10 * MINUTE;
  assert.equal((await admin('run_jobs')).body.holds_freed, 1);
});

test('release frees a hold at once and always answers {}', async () => {
  const h = await hold();
  for (const bad of [{ ...h, hold_token: 'f'.repeat(64) }, { hold_id: '33333333-3333-3333-3333-333333333333', hold_token: h.hold_token }, { hold_id: 'nope', hold_token: 5 }, {}]) {
    const r = await send('release', bad); assert.deepEqual([r.status, r.body], [200, {}]);
  }
  assert.equal(await statusOf(h.hold_id), 'held', 'only the right key frees it');
  for (let i = 0; i < 2; i++) assert.deepEqual((await send('release', h)).body, {});
  const again = await hold();
  now += 10 * MINUTE; assert.deepEqual((await send('release', again)).body, {}, 'expired');
  const b = await request(slot(1));
  assert.deepEqual((await send('release', b)).body, {}); assert.equal(await statusOf(b.id), 'requested', 'a sent request is not a hold');
});

test('at most 6 calls a day; times outside the rules, busy times and paused booking are refused', async () => {
  for (let i = 0; i < 6; i++) await hold(slot(i));
  ip++;
  assert.equal(code(await send('hold', { start_utc: slot(6), tz: 'UTC' })), 'SLOT_TAKEN');
  assert.equal((await db('hold', { now: new Date(now).toISOString(), start_utc: slot(6), tz: 'UTC', token_hash: 'x' })).error, 'SLOT_TAKEN', 'the database counts too');
  for (const bad of [slot(12, 1), slot(0, 5), '2026-12-29T20:05:00Z', slot(0, -7), slot(0, 90)]) assert.equal(code(await send('hold', { start_utc: bad, tz: 'UTC' })), 'SLOT_TAKEN', bad);
  await q(`insert into call_booking.fake_calendar_events (event_id, kind, start_utc, end_utc) values ('busy1', 'busy', $1, $2)`, [slot(0, 1), slot(2, 1)]);
  assert.equal(code(await send('hold', { start_utc: slot(1, 1), tz: 'UTC' })), 'SLOT_TAKEN');
  assert.equal((await send('slots', { tz: 'America/Los_Angeles' })).body.days[1].times[0].label, '12:30 PM');
  await admin('settings_set', { paused: true });
  const r = await send('hold', { start_utc: slot(3, 1), tz: 'UTC' });
  assert.deepEqual([code(r), r.body.error.contact_email], ['PAUSED', 'contact@example.com']);
});

test('slots gives the contact address when paused, when the calendar is down and when nothing is free, and not otherwise', async () => {
  const slots = async () => (await send('slots', { tz: 'UTC' })).body;
  assert.ok(!('contact_email' in await slots()));
  await admin('settings_set', { days: [] });
  assert.deepEqual(await slots(), { tz: 'UTC', paused: false, days: [], contact_email: 'contact@example.com' });
  await admin('settings_set', { days: [1], window_working_days: 1 });
  for (let i = 0; i < 6; i++) await hold(slot(i));
  const full = await slots(); assert.ok(full.days[0].times.every((t: Any) => t.taken)); assert.equal(full.contact_email, 'contact@example.com');
  await admin('settings_set', { paused: true });
  assert.deepEqual(await slots(), { tz: 'UTC', paused: true, days: [], contact_email: 'contact@example.com' });
  await admin('settings_set', { paused: false });
  d.calendar = { ...d.calendar, freeBusy: async () => { throw new Error('secret detail'); } };
  assert.deepEqual(await slots(), { tz: 'UTC', paused: false, unavailable: true, days: [], contact_email: 'contact@example.com' });
  const r = await send('hold', { start_utc: MONDAY_NOON, tz: 'UTC' });
  assert.deepEqual([code(r), r.body.error.contact_email], ['UNAVAILABLE', 'contact@example.com']); assert.ok(!JSON.stringify(r.body).includes('secret detail'));
  await admin('settings_set', { contact_email: null }); d.contactEmail = 'spare@example.com';
  assert.equal((await slots()).contact_email, 'spare@example.com');
});

// ---------------------------------------------------------------- codes
test('the code is stored hashed, works 5 tries and 10 minutes, and a new code replaces the old', async () => {
  const h = await hold();
  await send('request_code', { ...h, ...PERSON });
  const first = await lastCode();
  const [row] = await q('select * from call_booking.booking_email_codes');
  assert.match(row.code_hash, /^[0-9a-f]{64}$/); assert.ok(!Object.values(row).includes(first));
  const wrong = first === '000000' ? '111111' : '000000';
  for (const left of [4, 3, 2, 1, 0]) {
    const r = await send('verify_code', { ...h, code: wrong });
    assert.deepEqual(r.body, { error: { code: 'CODE_WRONG', message: 'That code is not right.', retryable: true, tries_left: left } }); // details inside error
  }
  assert.equal(code(await send('verify_code', { ...h, code: first })), 'CODE_EXPIRED', 'the right code after 5 wrong ones');
  now += MINUTE;
  await send('request_code', { ...h, ...PERSON });
  const second = await lastCode();
  if (second !== first) assert.equal(code(await send('verify_code', { ...h, code: first })), 'CODE_WRONG');
  assert.equal((await send('verify_code', { ...h, code: second })).body.status, 'requested');
  const again = await send('verify_code', { ...h, code: second }); // a double click
  assert.equal(again.body.status, 'requested');
  assert.deepEqual([(await outbox('request_received')).length, (await outbox('new_request')).length], [1, 1]);
});

test('many guesses at once still get 5 tries in total', async () => {
  const h = await hold(); await send('request_code', { ...h, ...PERSON });
  const right = await lastCode(); const wrong = right === '000000' ? '111111' : '000000';
  const all = await Promise.all(Array.from({ length: 20 }, () => send('verify_code', { ...h, code: wrong })));
  assert.deepEqual([all.filter((r) => code(r) === 'CODE_WRONG').length, all.filter((r) => code(r) === 'CODE_EXPIRED').length], [5, 15]);
});

test('an old code is refused, and so is a stranger with the hold id but not its key', async () => {
  const h = await hold(); await send('request_code', { ...h, ...PERSON });
  const c = await lastCode();
  assert.equal(code(await send('verify_code', { ...h, hold_token: 'a'.repeat(64), code: c })), 'HOLD_EXPIRED');
  await q(`update call_booking.booking_email_codes set expires_at = $1`, [new Date(now).toISOString()]);
  assert.equal(code(await send('verify_code', { ...h, code: c })), 'CODE_EXPIRED');
});

test('at most 3 codes per email per hour', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await send('request_code', { ...await hold(slot(i)), ...PERSON })).status, 200);
  assert.equal(code(await send('request_code', { ...await hold(slot(3)), ...PERSON, email: 'ANA@example.com' })), 'TOO_MANY_CODES');
  now += HOUR + 1;
  assert.equal((await send('request_code', { ...await hold(), ...PERSON })).status, 200);
});

test('at most 2 open requests per email; a cancelled one makes room', async () => {
  const a = await request(slot(0)); await request(slot(1));
  now += HOUR + 1; // the 3-codes limit is another rule
  const h = await hold(slot(6));
  assert.equal((await send('request_code', { ...h, ...PERSON })).status, 200, 'says nothing before the email is proven');
  const c = await lastCode();
  assert.equal(code(await send('verify_code', { ...h, code: c })), 'TOO_MANY_REQUESTS');
  await send('manage_cancel', { manage_token: a.manage_token });
  assert.equal((await send('verify_code', { ...h, code: c })).body.status, 'requested');
});

test('the hidden field: a robot is told yes and nothing happens', async () => {
  const h = await hold();
  assert.deepEqual((await send('request_code', { ...h, ...PERSON, website: 'http://spam.example' })).body, { code_sent: true, resend_after_s: 30 });
  assert.equal((await outbox('code')).length, 0);
  assert.equal((await q('select email from call_booking.bookings'))[0].email, null);
});

test('limits per network address', async () => {
  const from = { 'cf-connecting-ip': '10.9.9.9' };
  const h = await hold();
  for (let i = 0; i < 10; i++) await send('request_code', { ...h, ...PERSON, email: `p${i}@example.com` }, from);
  const r = await send('request_code', { ...h, ...PERSON }, from);
  assert.deepEqual([r.status, code(r)], [429, 'RATE_LIMITED']);
  const rows = JSON.stringify(await q('select * from call_booking.booking_rate_limits'));
  assert.ok(!rows.includes('10.9.9.9'), 'the address itself is never stored');
});

// ---------------------------------------------------------------- emails
test('100 emails a day: then nothing leaves, the owner sees a flag, and waiting emails go the next day', async () => {
  const b = await request();
  const used = Number((await q(`select count(*) as n from call_booking.booking_outbox where channel = 'mail'`))[0].n);
  for (let i = used; i < 100; i++) await db('mail_reserve', { now: new Date(now).toISOString(), kind: 'reminder', to: 'owner@example.com', subject: 's', body: 'b' });
  const sent: string[] = []; d.mail = { fake: true, send: async (m) => { sent.push(m.to); } };
  assert.equal((await admin('settings_get')).body.mail_cap_reached, false);
  assert.equal(code(await send('request_code', { ...await hold(slot(1)), ...PERSON })), 'UNAVAILABLE');
  assert.equal((await admin('settings_get')).body.mail_cap_reached, true);
  assert.match((await admin('google_status')).body.problem, /daily email limit/);
  const r = await admin('decline', { booking_id: b.id });
  assert.deepEqual([r.body.status, r.body.email_sent, sent.length], ['declined', false, 0]);
  assert.equal((await outbox('declined'))[0].status, 'blocked');
  assert.equal((await admin('run_jobs')).body.emails_retried, 0);
  now += 24 * HOUR;
  await admin('run_jobs');
  assert.deepEqual([(await outbox('declined'))[0].status, sent.includes('ana@example.com')], ['sent', true]);
  assert.deepEqual((await outbox('code')).map((m) => m.status).sort(), ['blocked', 'sent'], 'an old code is not sent late');
  assert.equal((await admin('settings_get')).body.mail_cap_reached, false);
});

test('a mailbox that fails: the request still counts, the email is tried again, and a real mailbox never leaves a code readable', async () => {
  const mails: Any[] = []; let down = false;
  d.mail = { fake: false, send: async (m) => { if (down) throw new Error('smtp password'); mails.push(m); } };
  const h = await hold(); await send('request_code', { ...h, ...PERSON });
  const c = /code is (\d{6})/.exec(mails[0].text)![1];
  const [kept] = await outbox('code'); assert.deepEqual([kept.subject, kept.body], ['(code)', '(code)']);
  down = true;
  assert.equal((await send('verify_code', { ...h, code: c })).body.status, 'requested');
  assert.equal((await outbox('request_received'))[0].status, 'failed');
  down = false;
  assert.equal((await admin('run_jobs')).body.emails_retried, 0, 'not at once');
  now += 5 * MINUTE;
  assert.equal((await admin('run_jobs')).body.emails_retried, 2);
  assert.ok(mails.at(-1).html.includes('<br>')); assert.ok(!logs.join().includes('smtp'));
});

test('visitor text is stored and mailed as plain text, with no way into a header', async () => {
  const b = await request(MONDAY_NOON, { first_name: 'Eve\r\nBcc: all@example.com', note: '<img src=x onerror=alert(1)>\nline two' });
  const [mail] = await outbox('new_request');
  assert.ok(!/[\r\n]/.test(mail.subject)); assert.ok(mail.body.includes('<img src=x onerror=alert(1)>\nline two'));
  await admin('accept', { booking_id: b.id });
  assert.equal((await q('select title from call_booking.fake_calendar_events'))[0].title, 'EverySpace call: Eve Bcc: all@example.com');
  const h = await hold(slot(1));
  for (const [field, value] of Object.entries({ email: 'a@example.com\r\nBcc: b@example.com', role: 'king', first_name: '', last_name: 'x'.repeat(81), note: 'x'.repeat(501), share_estimate: 'x' })) {
    const r = await send('request_code', { ...h, ...PERSON, [field]: value });
    assert.deepEqual([r.status, code(r), r.body.error.field], [400, 'VALIDATION', field]);
  }
});

// ---------------------------------------------------------------- status machine
test('every status change: the allowed ones pass, all others are refused by the database', async () => {
  const [{ names }] = await q(`select array_agg(a.s || '>' || b.s) as names from unnest($1::text[]) a(s), unnest($1::text[]) b(s) where call_booking.status_allowed(a.s, b.s)`, [[...STATUSES]]);
  const ours = STATUSES.flatMap((a) => STATUSES.filter((b) => canChange(a, b)).map((b) => `${a}>${b}`));
  assert.deepEqual([...names].sort(), [...ours].sort());
  assert.deepEqual([...ours].sort(), ['accepted>cancelled', 'accepted>done', 'accepted>no_show', 'held>cancelled', 'held>expired', 'held>requested', 'requested>accepted', 'requested>cancelled', 'requested>declined', 'requested>expired']);
  const PATH: Record<string, string[]> = { held: [], requested: ['requested'], accepted: ['requested', 'accepted'], done: ['requested', 'accepted', 'done'], no_show: ['requested', 'accepted', 'no_show'], declined: ['requested', 'declined'], expired: ['expired'], cancelled: ['cancelled'] };
  for (const from of STATUSES) for (const to of STATUSES) {
    if (from === to) continue;
    await pg.exec('begin');
    try {
      await q(`insert into call_booking.bookings (id, status, start_utc, visitor_tz, hold_expires_at, first_name, last_name, email, role, requested_at, event_id, meet_url)
        values ('22222222-2222-2222-2222-222222222222', 'held', $1, 'UTC', now(), 'A', 'B', 'a@example.com', 'host', now(), 'e', 'https://m')`, [MONDAY_NOON]);
      for (const s of PATH[from]) await q('update call_booking.bookings set status = $1', [s]);
      const change = q('update call_booking.bookings set status = $1', [to]);
      if (canChange(from, to)) await change; else await assert.rejects(change, /illegal status change/, `${from} -> ${to}`);
    } finally { await pg.exec('rollback'); }
  }
  await assert.rejects(q(`insert into call_booking.bookings (status, start_utc, visitor_tz) values ('accepted', $1, 'UTC')`, [MONDAY_NOON]), /illegal first status/);
});

test('illegal admin actions are refused and change nothing', async () => {
  const b = await request();
  assert.equal((await admin('mark', { booking_id: b.id, outcome: 'done' })).status, 409);
  assert.equal((await admin('decline', { booking_id: b.id })).body.status, 'declined');
  for (const [action, body] of [['accept', {}], ['another_time', {}], ['decline', {}], ['mark', { outcome: 'done' }], ['cancel', {}], ['move', { start_utc: slot(3) }]] as const) {
    const r = await admin(action, { booking_id: b.id, ...body });
    assert.deepEqual([action, r.status, code(r), r.body.error.field], [action, 409, 'VALIDATION', 'status']);
  }
  assert.equal(await statusOf(b.id), 'declined');
  assert.equal((await outbox('declined')).length, 1);
});

test('an unknown booking id is NOT_FOUND for every action that takes one', async () => {
  for (const booking_id of ['33333333-3333-3333-3333-333333333333', 'nope']) {
    for (const [action, body] of [['preview_email', { kind: 'accept' }], ['accept', {}], ['another_time', {}], ['decline', {}], ['mark', { outcome: 'done' }], ['cancel', {}], ['move', { start_utc: slot(3) }]] as const) {
      const r = await admin(action, { booking_id, ...body });
      assert.deepEqual([action, r.status, code(r)], [action, 404, 'NOT_FOUND']);
    }
  }
  assert.equal((await admin('accept')).body.error.field, 'booking_id');
});

// ---------------------------------------------------------------- the same key, the same answer
test('every admin write needs an idempotency key and replays its answer without doing anything twice', async () => {
  for (const action of ['accept', 'another_time', 'decline', 'move', 'cancel', 'mark', 'settings_set']) {
    assert.equal((await admin(action, { idempotency_key: undefined })).body.error.field, 'idempotency_key', action);
  }
  const twice = async (action: string, body: Any, between: () => Promise<unknown> = async () => {}) => {
    const idempotency_key = K();
    const first = await admin(action, { ...body, idempotency_key }); assert.equal(first.status, 200, JSON.stringify(first.body));
    await between();
    const second = await admin(action, { ...body, idempotency_key });
    assert.deepEqual([second.status, second.body], [200, first.body], action);
    return idempotency_key;
  };
  const people = ['a', 'b', 'c', 'e'].map((x) => ({ email: `${x}@example.com` }));
  const [a, b, c, e] = [await request(slot(0), people[0]), await request(slot(1), people[1]), await request(slot(2), people[2]), await request(slot(3), people[3])];
  const used = await twice('accept', { booking_id: a.id });
  await twice('decline', { booking_id: b.id }); await twice('another_time', { booking_id: c.id });
  // Between the two calls the call moved again: the replay repeats the old answer and moves nothing.
  await twice('move', { booking_id: a.id, start_utc: slot(5) }, () => admin('move', { booking_id: a.id, start_utc: slot(6) }));
  assert.equal((await admin('list', { tab: 'upcoming' })).body.bookings[0].start_utc, slot(6));
  now = Date.parse(slot(7));
  await twice('mark', { booking_id: a.id, outcome: 'no_show' });
  await twice('cancel', { booking_id: e.id });
  await twice('settings_set', { max_per_day: 4 }, () => admin('settings_set', { max_per_day: 5 }));
  assert.equal((await admin('settings_get')).body.max_per_day, 5);
  assert.deepEqual(await Promise.all(['calendar_create', 'calendar_update', 'declined', 'another_time', 'cancelled'].map(async (k) => (await outbox(k)).length)), [1, 2, 1, 1, 1]);
  const other = await admin('decline', { booking_id: a.id, idempotency_key: used });
  assert.deepEqual([other.status, other.body.error.field], [409, 'idempotency_key'], 'a key cannot be used for something else');
});

test('a refused write frees its key, one still going on is not started twice, and a lost one can be taken over', async () => {
  const b = await request(); const idempotency_key = K(); const body = { booking_id: b.id, start_utc: slot(4), idempotency_key };
  const other = await hold(slot(4));
  assert.equal(code(await admin('move', body)), 'SLOT_TAKEN');
  await send('release', other);
  const real = d.calendar; let inside: Any;
  d.calendar = { ...real, freeBusy: async (...x) => { inside ??= await admin('move', body); return real.freeBusy(...x); } };
  assert.equal((await admin('move', body)).body.start_utc, slot(4));
  assert.deepEqual([inside.status, code(inside), inside.body.error.retryable], [409, 'UNAVAILABLE', true]);
  await q(`update call_booking.booking_admin_replies set answer = null`); // as if the server had died before keeping the answer
  now += 2 * MINUTE;
  assert.deepEqual((await admin('move', body)).body, { status: 'requested', start_utc: slot(4) });
  assert.equal((await outbox('moved')).length, 1);
});

test('previews exist for all five emails, send nothing, and match what is sent', async () => {
  const b = await request(); const before = (await q('select 1 from call_booking.booking_outbox')).length;
  const see = async (kind: string, extra: Any = {}) => (await admin('preview_email', { booking_id: b.id, kind, ...extra })).body;
  for (const kind of ['accept', 'another_time', 'decline', 'cancel', 'move']) { const m = await see(kind); assert.ok(m.subject && m.text.includes('Hi Ana') && m.text.includes('Change or cancel: '), kind); }
  assert.match((await see('move', { start_utc: slot(4) })).text, /at 10:00 PM \(Europe\/Paris time\)/);
  assert.equal((await admin('preview_email', { booking_id: b.id, kind: 'nope' })).body.error.field, 'kind');
  assert.equal((await q('select 1 from call_booking.booking_outbox')).length, before);
  const cancel = await see('cancel');
  await admin('cancel', { booking_id: b.id });
  const [mail] = await outbox('cancelled'); assert.deepEqual([mail.subject, mail.body], [cancel.subject, cancel.text]);
});

// ---------------------------------------------------------------- accept
test('accepting twice with the same key sends one invitation, also at the same moment', async () => {
  const b = await request(); const idempotency_key = K();
  const both = await Promise.all([1, 2].map(() => admin('accept', { booking_id: b.id, idempotency_key })));
  assert.ok(both.some((r) => r.body.status === 'accepted'));
  const third = await admin('accept', { booking_id: b.id, idempotency_key });
  assert.equal(third.body.status, 'accepted'); assert.ok(third.body.meet_url);
  await q('delete from call_booking.booking_admin_replies'); // even without the kept answer, the booking remembers its key
  assert.deepEqual((await admin('accept', { booking_id: b.id, idempotency_key })).body, third.body);
  assert.deepEqual([(await outbox('calendar_create')).length, (await q('select 1 from call_booking.fake_calendar_events')).length], [1, 1]);
  assert.equal((await admin('accept', { booking_id: b.id })).status, 409, 'another key is a new accept');
});

test('if the calendar fails, the request keeps waiting; a retry invites once', async () => {
  const b = await request(); const real = d.calendar; const idempotency_key = K();
  // The event was made but the answer got lost: the worst case.
  d.calendar = { ...real, createEvent: async (e) => { await real.createEvent(e); throw new Error('timeout token=abc'); } };
  const r = await admin('accept', { booking_id: b.id, idempotency_key });
  assert.deepEqual([r.status, code(r), r.body.error.retryable], [502, 'GOOGLE_FAILED', true]); assert.ok(!JSON.stringify(r.body).includes('abc'));
  assert.equal(await statusOf(b.id), 'requested');
  d.calendar = { ...real, createEvent: async () => ({ event_id: 'x', meet_url: '' }) };
  assert.equal(code(await admin('accept', { booking_id: b.id, idempotency_key })), 'GOOGLE_FAILED', 'no video link is no invitation');
  d.calendar = real;
  assert.equal((await admin('accept', { booking_id: b.id, idempotency_key })).body.status, 'accepted');
  assert.equal((await outbox('calendar_create')).length, 1);
  await assert.rejects(q(`update call_booking.bookings set meet_url = null`), /bookings_accepted_has_invitation/);
});

test('declining after a lost answer takes the stray invitation back', async () => {
  const b = await request(); const real = d.calendar;
  d.calendar = { ...real, createEvent: async (e) => { await real.createEvent(e); throw new Error('timeout'); } };
  await admin('accept', { booking_id: b.id });
  d.calendar = real;
  assert.equal((await admin('decline', { booking_id: b.id })).body.status, 'declined');
  assert.equal((await q('select status from call_booking.fake_calendar_events'))[0].status, 'cancelled');
});

test('the calendar is looked at again when accepting', async () => {
  const b = await request();
  await q(`insert into call_booking.fake_calendar_events (event_id, kind, start_utc, end_utc) values ('dentist', 'busy', $1, $2)`, [slot(-1), slot(1)]);
  assert.equal(code(await admin('accept', { booking_id: b.id })), 'SLOT_NOW_BUSY');
  assert.equal(await statusOf(b.id), 'requested');
  d.calendar = { ...d.calendar, freeBusy: async () => { throw new Error('down'); } };
  assert.equal(code(await admin('accept', { booking_id: b.id })), 'GOOGLE_FAILED');
});

test('a visitor who cancels while the owner accepts does not keep an invitation', async () => {
  const b = await request(); const real = d.calendar;
  d.calendar = { ...real, createEvent: async (e) => { await send('manage_cancel', { manage_token: b.manage_token }); return real.createEvent(e); } };
  assert.equal((await admin('accept', { booking_id: b.id })).status, 409);
  assert.equal(await statusOf(b.id), 'cancelled');
  assert.equal((await q('select status from call_booking.fake_calendar_events'))[0].status, 'cancelled');
});

// ---------------------------------------------------------------- change or cancel, move, jobs
test('the link in the email: look, cancel (twice is fine), and no way in with a made-up key', async () => {
  const b = await request(); await admin('accept', { booking_id: b.id });
  assert.deepEqual((await send('manage_get', { manage_token: b.manage_token })).body, { status: 'accepted', start_utc: MONDAY_NOON, tz: 'Europe/Paris', first_name: 'Ana', can_cancel: true, can_rebook: true });
  const forged = b.manage_token.slice(0, -1) + (b.manage_token.endsWith('0') ? '1' : '0');
  for (const t of [forged, b.id, '', null, 'x'.repeat(101)]) assert.equal((await send('manage_get', { manage_token: t })).body.error.field, 'manage_token');
  for (let i = 0; i < 2; i++) assert.deepEqual((await send('manage_cancel', { manage_token: b.manage_token })).body, { status: 'cancelled' });
  assert.equal((await outbox('calendar_cancel')).length, 1);
  assert.equal((await send('slots', { tz: 'UTC' })).body.days[0].times[0].taken, false);
  assert.equal((await send('manage_rebook', { manage_token: b.manage_token, start_utc: slot(4), tz: 'UTC' })).status, 409);
  await q('delete from call_booking.bookings');
  const gone = await send('manage_get', { manage_token: b.manage_token }); assert.deepEqual([gone.status, gone.body.error.field], [404, 'manage_token']);
});

test('rebooking an accepted call: new request first, then the old one and its event go; a taken time changes nothing', async () => {
  const b = await request(); await admin('accept', { booking_id: b.id });
  await hold(slot(5));
  assert.equal(code(await send('manage_rebook', { manage_token: b.manage_token, start_utc: slot(5), tz: 'UTC' })), 'SLOT_TAKEN');
  assert.equal(await statusOf(b.id), 'accepted');
  const r = await send('manage_rebook', { manage_token: b.manage_token, start_utc: slot(6), tz: 'Asia/Tokyo' });
  assert.deepEqual([r.body.status, r.body.start_utc], ['requested', slot(6)]);
  assert.equal(await statusOf(b.id), 'cancelled');
  assert.equal((await q('select status from call_booking.fake_calendar_events'))[0].status, 'cancelled');
  assert.equal((await send('manage_get', { manage_token: r.body.manage_url.split('#manage=')[1] })).body.start_utc, slot(6));
  assert.equal((await send('manage_rebook', { manage_token: b.manage_token, start_utc: slot(7), tz: 'UTC' })).status, 409, 'an old link works once');
});

test('"another time" can pick again from the email; a plain decline cannot', async () => {
  const b = await request();
  assert.deepEqual((await admin('another_time', { booking_id: b.id, email_text: 'Sorry, how about later?' })).body, { status: 'declined', reason: 'reschedule_offered', email_sent: true });
  const [mail] = await outbox('another_time');
  assert.ok(mail.body.startsWith('Sorry, how about later?')); assert.match(mail.body, /Pick another time: \S+&rebook=1/);
  assert.equal((await send('manage_rebook', { manage_token: b.manage_token, start_utc: slot(3), tz: 'UTC' })).body.status, 'requested');
  const c = await request(slot(8), { email: 'bo@example.com' });
  await admin('decline', { booking_id: c.id });
  assert.equal((await send('manage_rebook', { manage_token: c.manage_token, start_utc: slot(9), tz: 'UTC' })).status, 409);
});

test('the owner moves a call; if the calendar fails or the time is taken, nothing moves', async () => {
  const b = await request(); await admin('accept', { booking_id: b.id });
  const real = d.calendar;
  d.calendar = { ...real, updateEvent: async () => { throw new Error('down'); } };
  assert.equal(code(await admin('move', { booking_id: b.id, start_utc: slot(4) })), 'GOOGLE_FAILED');
  d.calendar = real;
  await hold(slot(5));
  assert.equal(code(await admin('move', { booking_id: b.id, start_utc: slot(5) })), 'SLOT_TAKEN');
  assert.deepEqual((await admin('move', { booking_id: b.id, start_utc: slot(4) })).body, { status: 'accepted', start_utc: slot(4) }, 'the failed try left slot 4 free');
  assert.equal((await q('select start_utc from call_booking.fake_calendar_events'))[0].start_utc.toISOString(), slot(4));
  assert.equal((await q(`select 1 from call_booking.bookings where moving_for is not null`)).length, 0);
  assert.equal((await admin('move', { booking_id: b.id, start_utc: '2026-12-29T20:07:00Z' })).status, 400);
});

test('the owner cancels: an accepted call through the calendar, a request with our own email', async () => {
  const a = await request(slot(0)); const b = await request(slot(1));
  await admin('accept', { booking_id: a.id });
  const real = d.calendar;
  d.calendar = { ...real, cancelEvent: async () => { throw new Error('down'); } };
  assert.equal((await admin('cancel', { booking_id: a.id })).body.status, 'cancelled');
  assert.equal((await outbox('cancelled')).length, 0);
  d.calendar = real; await admin('run_jobs');
  assert.equal((await q('select status from call_booking.fake_calendar_events'))[0].status, 'cancelled', 'the job finished it');
  await admin('cancel', { booking_id: b.id });
  assert.equal((await outbox('cancelled')).length, 1);
});

test('jobs: one reminder after 12 hours, a kind end 2 hours before the call, old data deleted after 12 months', async () => {
  const b = await request(slot(0, 1)); // Tuesday noon, 39 hours away
  now += 12 * HOUR - 1; assert.equal((await admin('run_jobs')).body.reminders, 0);
  now += 1; assert.equal((await admin('run_jobs')).body.reminders, 1); await admin('run_jobs');
  assert.deepEqual((await outbox('reminder')).map((m) => m.to_email), ['owner@example.com']);
  now = Date.parse(slot(0, 1)) - 2 * HOUR - 1; assert.equal((await admin('run_jobs')).body.expired, 0);
  now += 1; assert.equal((await admin('run_jobs')).body.expired, 1); await admin('run_jobs');
  assert.equal(await statusOf(b.id), 'expired');
  const mails = await outbox('expired'); assert.equal(mails.length, 1); assert.match(mails[0].body, /&rebook=1/);
  assert.equal((await send('manage_rebook', { manage_token: b.manage_token, start_utc: slot(0, 2), tz: 'UTC' })).body.status, 'requested');
  const purge = async (at: string) => { await db('purge', { now: at }); return (await q('select 1 from call_booking.bookings')).length; };
  assert.equal(await purge('2027-12-28T00:00:00Z'), 2); assert.equal(await purge('2028-01-01T00:00:00Z'), 0);
  assert.equal((await q('select 1 from call_booking.booking_outbox where booking_id is not null')).length, 0);
});

test('settings: read, change one thing, refuse nonsense', async () => {
  const s = (await admin('settings_get')).body;
  assert.deepEqual([s.slot_minutes, s.days, s.window_working_days, s.min_notice_hours, s.max_per_day, s.hours, s.tz, s.paused], [15, [1, 2, 3, 4, 5], 10, 12, 6, [{ start: '12:00', end: '15:00' }], 'America/Los_Angeles', false]);
  const n = (await admin('settings_set', { days_off: ['2026-12-28'], email_texts: { declined: { subject: 'No', body: 'Hi {first_name}' } } })).body;
  assert.deepEqual([n.days_off, n.max_per_day], [['2026-12-28'], 6]);
  assert.equal((await send('slots', { tz: 'America/Los_Angeles' })).body.days[0].date, '2026-12-29');
  const b = await request(slot(0, 1));
  assert.match((await admin('preview_email', { booking_id: b.id, kind: 'decline' })).body.text, /^Hi Ana\n/);
  assert.equal((await admin('settings_set', { max_per_day: 'many' })).body.error.field, 'max_per_day');
  assert.deepEqual((await admin('google_status')).body, { connected: true, checked_at: new Date(now).toISOString() });
});

// ---------------------------------------------------------------- who may call
test('CORS: only our own sites, and a site that is not listed changes nothing', async () => {
  const pre = (origin: string) => pub.handle(new Request('https://fn.test/booking', { method: 'OPTIONS', headers: { origin } }), d);
  for (const ok of ['https://citypretty.github.io', 'http://localhost:4200', 'http://localhost:4299']) {
    const r = await pre(ok); assert.deepEqual([r.status, r.headers.get('access-control-allow-origin')], [204, ok]);
  }
  for (const bad of ['https://evil.example', 'http://localhost:3000', 'https://citypretty.github.io.evil.example', 'http://localhost:42000', 'null']) {
    const r = await pre(bad); assert.deepEqual([r.status, r.headers.get('access-control-allow-origin')], [403, null], bad);
  }
  assert.equal((await send('track', { event: 'button_click' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await q('select 1 from call_booking.booking_events')).length, 0);
  d.extraOrigin = 'https://site.example'; assert.equal((await pre('https://site.example')).status, 204);
});

test('booking-admin opens only with Authorization: Bearer <service role key>', async () => {
  assert.equal((await admin('list', { tab: 'new' })).status, 200);
  for (const authorization of ['', 'Bearer ', 'Bearer anon-key', `Bearer ${SERVICE}x`, `Basic ${SERVICE}`, SERVICE]) assert.equal((await admin('list', { tab: 'new' }, { authorization, apikey: SERVICE })).status, 401, authorization);
  const opt = await adm.handle(new Request('https://fn.test/booking-admin', { method: 'OPTIONS', headers: { origin: ORIGIN } }), d);
  assert.deepEqual([opt.status, opt.headers.get('access-control-allow-origin')], [401, null]);
  d.serviceKey = ''; assert.equal((await admin('list', { tab: 'new' }, { authorization: 'Bearer ' })).status, 401, 'a missing key opens nothing');
  d.serviceKey = SERVICE; assert.equal((await admin('list', { tab: 'new', admin_email: 'nobody' })).body.error.field, 'admin_email');
});

test('bad requests and inside problems get short answers with no detail', async () => {
  const r0 = await send('constructor');
  assert.deepEqual(r0.body, { error: { code: 'VALIDATION', message: 'We do not know this action.', retryable: false, field: 'action' } });
  assert.equal((await pub.handle(new Request('https://fn.test/booking'), d)).status, 405);
  assert.equal((await pub.handle(new Request('https://fn.test/booking', { method: 'POST', body: '{' }), d)).status, 400);
  assert.equal((await send('slots', { tz: 'UTC', pad: 'x'.repeat(20_000) })).status, 413);
  assert.equal((await pub.handle(new Request('https://fn.test/booking', { method: 'POST', body: '{}' }), null)).status, 503, 'not set up');
  d.db = async () => { throw new Error('relation "secret_table" at line 5'); };
  const r = await send('slots', { tz: 'UTC' });
  assert.deepEqual([r.status, code(r)], [503, 'UNAVAILABLE']); assert.ok(!JSON.stringify(r.body).includes('secret_table'));
});

test('visitors and signed-in users cannot reach the tables or the database door', async () => {
  const tables = await q(`select relname, relrowsecurity from pg_class where relnamespace = 'call_booking'::regnamespace and relkind = 'r'`);
  assert.equal(tables.length, 11); assert.ok(tables.every((t) => t.relrowsecurity));
  assert.equal((await q(`select 1 from pg_policy p join pg_class c on c.oid = p.polrelid where c.relnamespace = 'call_booking'::regnamespace`)).length, 0);
  for (const user of [null, '44444444-4444-4444-4444-444444444444']) await as(pg, user, async () => {
    for (const { relname } of tables) await assert.rejects(q(`select * from call_booking.${relname}`), /permission denied/);
    await assert.rejects(q(`select public.call_booking_rpc('settings_get')`), /permission denied/);
    await assert.rejects(q(`select call_booking.op_settings_get('{}')`), /permission denied/);
  });
  await assert.rejects(db('nope'), /unknown booking operation/); await assert.rejects(db('get(null); drop table x; --'), /unknown booking operation/);
});

// ---------------------------------------------------------------- one person cannot take everything
const T0 = (at = now) => new Date(at).toISOString();
const token = (r: Any) => r.body.manage_url.split('#manage=')[1] as string;
const live = async () => (await q(`select start_utc from call_booking.bookings where status = 'held' order by start_utc`)).map((x) => x.start_utc.toISOString());

test('a mistyped email address gets a code and nothing else: no link, and no way into the booking', async () => {
  const h = await hold();
  await send('request_code', { ...h, ...PERSON, email: 'stranger@example.com' });
  const [first] = await q('select manage_id from call_booking.bookings');
  now += 1000;
  await admin('settings_set', { email_texts: { code: { body: 'Code {code}, link {manage_url} {rebook_url}' } } }); // not even if the owner asks for it
  await send('request_code', { ...h, ...PERSON });
  for (const m of await outbox('code')) assert.ok(!/manage=|https?:/.test(m.body), m.body);
  const [last] = (await q('select body from call_booking.booking_outbox order by ctid desc limit 1'));
  const r = await send('verify_code', { ...h, code: /Code (\d{6})/.exec(last.body)![1] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [after] = await q('select manage_id from call_booking.bookings');
  assert.notEqual(after.manage_id, first.manage_id, 'the link is made only once the address is proven');
  const { manageToken } = await import('../supabase/functions/_shared/booking/crypto.ts');
  assert.equal((await send('manage_cancel', { manage_token: await manageToken(d.secret, first.manage_id) })).status, 404);
  assert.ok((await outbox('request_received'))[0].body.includes(`#manage=${token(r)}`));
});

test('one hold sends at most 3 codes, whatever the addresses', async () => {
  const h = await hold();
  const all = []; for (let i = 0; i < 5; i++) all.push(await send('request_code', { ...h, ...PERSON, email: `p${i}@example.com` }));
  assert.deepEqual(all.map((r) => code(r) ?? 'sent'), ['sent', 'sent', 'sent', 'TOO_MANY_CODES', 'TOO_MANY_CODES']);
  assert.equal((await outbox('code')).length, 3);
});

test('one inbox is one inbox: +tags and Gmail dots do not get round the limits, and mail goes to the address as typed', async () => {
  const typed = ['vic.tim@gmail.com', 'victim+1@gmail.com', 'v.i.c.t.i.m+2@googlemail.com', 'victim@gmail.com'];
  const got = []; for (let i = 0; i < 4; i++) got.push(code(await send('request_code', { ...await hold(slot(i, i % 2)), ...PERSON, email: typed[i] })) ?? 'sent');
  assert.deepEqual(got, ['sent', 'sent', 'sent', 'TOO_MANY_CODES']);
  assert.deepEqual((await outbox('code')).map((m) => m.to_email).sort(), typed.slice(0, 3).sort());
  const key = async (e: string) => (await q('select call_booking.email_key($1) as k', [e]))[0].k;
  assert.deepEqual(await Promise.all(['A.b+x@Example.com', '+x@example.com', 'a.b+c+d@gmail.com', 'ab@googlemail.com'].map(key)), ['a.b@example.com', '+x@example.com', 'ab@gmail.com', 'ab@gmail.com']);
});

test('+tags do not give more than 2 open requests, and an inbox gets 5 codes a day', async () => {
  await request(slot(0), { email: 'ana+1@example.com' }); await request(slot(1), { email: 'ana+2@example.com' });
  const h = await hold(slot(2)); await send('request_code', { ...h, ...PERSON, email: 'ana+3@example.com' });
  assert.equal(code(await send('verify_code', { ...h, code: await lastCode() })), 'TOO_MANY_REQUESTS');
  now += HOUR + 1;
  const g = await hold(slot(0, 1));
  assert.deepEqual([(await send('request_code', { ...g, ...PERSON })).status, (await send('request_code', { ...g, ...PERSON })).status, code(await send('request_code', { ...g, ...PERSON }))], [200, 200, 'TOO_MANY_CODES']);
  now += 2 * HOUR; assert.equal(code(await send('request_code', { ...await hold(slot(1, 1)), ...PERSON })), 'TOO_MANY_CODES');
  now += 24 * HOUR; assert.equal((await send('request_code', { ...await hold(slot(1, 2)), ...PERSON })).status, 200);
});

test('one network address gets 5 codes an hour and 10 a day', async () => {
  const from = { 'cf-connecting-ip': '10.7.7.7' }; let n = 0;
  const ask1 = async () => code(await send('request_code', { ...await hold(slot(n % 6, Math.floor(n / 6))), ...PERSON, email: `p${n++}@example.com` }, from)) ?? 'sent';
  const many = async (k: number) => { const out = []; for (let i = 0; i < k; i++) out.push(await ask1()); now += HOUR; return out; };
  assert.deepEqual(await many(6), [...Array(5).fill('sent'), 'RATE_LIMITED']);
  assert.deepEqual(await many(6), [...Array(5).fill('sent'), 'RATE_LIMITED']);
  assert.deepEqual(await many(1), ['RATE_LIMITED'], 'the day is used up');
});

test('codes can use 20 emails an hour and 60 a day; the other 40 stay for calls that already exist', async () => {
  const put = async (kind: string) => (await db('mail_reserve', { now: T0(), kind, to: 'x@example.com', subject: 's', body: 'b' })).blocked;
  for (let hour = 0; hour < 3; hour++) {
    for (let i = 0; i < 20; i++) assert.equal(await put('code'), false, `${hour}:${i}`);
    if (hour < 2) assert.equal(await put('code'), true, 'the hour is full');
    now += HOUR;
  }
  assert.equal(await put('code'), true, 'the day is full for codes');
  assert.equal((await admin('settings_get')).body.mail_cap_reached, true);
  for (let i = 0; i < 40; i++) assert.equal(await put('new_request'), false, String(i));
  assert.equal(await put('new_request'), true);
});

test('a booking can be moved 3 times with its link, and the link says when that is over', async () => {
  const b = await request(); let t = b.manage_token;
  for (let i = 1; i <= 3; i++) { ip++; t = token(await send('manage_rebook', { manage_token: t, start_utc: slot(i), tz: 'UTC' })); }
  assert.equal((await send('manage_get', { manage_token: t })).body.can_rebook, false);
  const r = await send('manage_rebook', { manage_token: t, start_utc: slot(5), tz: 'UTC' });
  assert.deepEqual([r.status, code(r)], [429, 'TOO_MANY_REQUESTS']);
  assert.equal((await outbox('request_received')).length, 4);
  assert.equal((await send('manage_cancel', { manage_token: t })).body.status, 'cancelled', 'cancelling still works');
});

test('new requests and moves together: 5 a day for one inbox, 6 a day for one network address', async () => {
  const b = await request(); let t = b.manage_token;
  for (let i = 1; i <= 3; i++) { ip++; t = token(await send('manage_rebook', { manage_token: t, start_utc: slot(i), tz: 'UTC' })); }
  const c = await request(slot(0, 1)); // the fifth
  assert.equal(code(await send('manage_rebook', { manage_token: c.manage_token, start_utc: slot(1, 1), tz: 'UTC' })), 'TOO_MANY_REQUESTS');
  await send('manage_cancel', { manage_token: c.manage_token });
  const h = await hold(slot(2, 1)); await send('request_code', { ...h, ...PERSON });
  assert.equal(code(await send('verify_code', { ...h, code: await lastCode() })), 'TOO_MANY_REQUESTS');

  const from = { 'cf-connecting-ip': '10.8.8.8' }; const links: string[] = [];
  for (let i = 0; i < 2; i++) links.push((await request(slot(i, 2), { email: `n${i}@example.com` })).manage_token);
  for (let i = 0; i < 6; i++) {
    links[i % 2] = token(await send('manage_rebook', { manage_token: links[i % 2], start_utc: slot(i, 3), tz: 'UTC' }, from));
  }
  const k = await request(slot(5, 2), { email: 'n9@example.com' });
  assert.equal(code(await send('manage_rebook', { manage_token: k.manage_token, start_utc: slot(4, 2), tz: 'UTC' }, from)), 'TOO_MANY_REQUESTS');
});

test('one browser holds one time: a new pick frees the one before, a refused pick keeps it', async () => {
  const from = { 'cf-connecting-ip': '10.5.5.5' }; const browser_token = 'b'.repeat(32);
  const pick = (start: string, headers: Any = from, extra: Any = { browser_token }) => send('hold', { start_utc: start, tz: 'UTC', ...extra }, headers);
  for (let i = 0; i < 4; i++) assert.equal((await pick(slot(i))).status, 200);
  assert.deepEqual(await live(), [slot(3)]);
  assert.equal((await pick(slot(3))).status, 200, 'the same time again is fine');
  await hold(slot(7));
  assert.equal(code(await pick(slot(7))), 'SLOT_TAKEN');
  assert.deepEqual(await live(), [slot(3), slot(7)]);
  assert.equal((await db('hold', { now: T0(), start_utc: slot(7), tz: 'UTC', token_hash: 'x', holder: 'nobody' })).error, 'SLOT_TAKEN');
  // The last place of a day counts as free for the browser that already has it.
  for (let i = 8; i < 12; i++) await hold(slot(i));
  assert.equal((await pick(slot(4))).status, 200); assert.equal((await live()).length, 6);
  // The same browser on another network.
  await pick(slot(0, 1), { 'cf-connecting-ip': '10.5.5.6' }); await pick(slot(1, 1), { 'cf-connecting-ip': '10.5.5.7' });
  assert.deepEqual((await live()).filter((x) => x < slot(6) || x > slot(0, 1).slice(0, 10)), [slot(1, 1)]);
  assert.equal((await pick(slot(2, 1), from, { browser_token: 'short' })).body.error.field, 'browser_token');
  // A request already sent is never touched by a new pick, and keeps nothing about the network or browser it came from.
  await pg.exec('truncate call_booking.bookings cascade');
  const b = await request(); await pick(slot(1), { 'cf-connecting-ip': `10.0.0.${ip}` });
  assert.equal(await statusOf(b.id), 'requested');
  assert.deepEqual((await q('select holder_hash, browser_hash from call_booking.bookings where id = $1', [b.id]))[0], { holder_hash: null, browser_hash: null });
});

test('people on one network never free each other\'s holds, and hold 3 times at once at most', async () => {
  const from = { 'cf-connecting-ip': '10.6.6.6' };
  const pick = async (start: string, who?: string) => { const r = await send('hold', { start_utc: start, tz: 'UTC', ...(who ? { browser_token: who.repeat(32) } : {}) }, from); return code(r) ?? 'held'; };
  assert.deepEqual([await pick(slot(0), 'a'), await pick(slot(1), 'b')], ['held', 'held']);
  assert.deepEqual(await live(), [slot(0), slot(1)], 'two people in one office');
  assert.equal(await pick(slot(0), 'b'), 'SLOT_TAKEN', 'a colleague\'s time is taken like any other');
  assert.equal(await pick(slot(2)), 'held', 'a page that sends no token frees nobody');
  assert.deepEqual([await pick(slot(3), 'c'), await pick(slot(3))], ['RATE_LIMITED', 'RATE_LIMITED']);
  assert.equal(await pick(slot(4), 'a'), 'held', 'changing one\'s own time still works when the network is full');
  assert.deepEqual(await live(), [slot(1), slot(2), slot(4)]);
  now += 10 * MINUTE;
  assert.equal(await pick(slot(3), 'c'), 'held', 'holds that ended do not count');
});

test('one home connection (an IPv6 /64) is one network', async () => {
  for (let i = 0; i < 12; i++) await send('hold', { start_utc: slot(i % 6, i % 5), tz: 'UTC', browser_token: `${i}`.padStart(32, '0') }, { 'cf-connecting-ip': `2001:db8:1:2:${i}::${i + 1}` });
  assert.equal((await live()).length, 3);
  await send('hold', { start_utc: slot(8), tz: 'UTC' }, { 'cf-connecting-ip': '2001:db8:1:3::1' });
  assert.equal((await live()).length, 4);
});

test('without a network address: one shared, strict limit, and strangers do not free each other\'s holds', async () => {
  const none = { 'cf-connecting-ip': undefined };
  const got = []; for (let i = 0; i < 5; i++) got.push(code(await send('hold', { start_utc: slot(i), tz: 'UTC' }, none)) ?? 'held');
  assert.deepEqual(got, ['held', 'held', 'held', 'RATE_LIMITED', 'RATE_LIMITED']);
  const track = []; for (let i = 0; i < 125; i++) track.push((await send('track', { event: 'button_click' }, none)).status);
  assert.deepEqual([track.filter((s) => s === 200).length, track.at(-1)], [120, 429]);
});

test('which network address counts: Cloudflare\'s header, else the last hop, never what the visitor could have typed', async () => {
  const who = (headers: Any) => visitorKey(d, new Request('https://fn.test/', { headers }));
  const one = await who({ 'cf-connecting-ip': '9.9.9.9' });
  assert.equal(await who({ 'cf-connecting-ip': '9.9.9.9', 'x-forwarded-for': '1.1.1.1', 'x-real-ip': '2.2.2.2' }), one);
  assert.equal(await who({ 'x-forwarded-for': '1.1.1.1, 9.9.9.9' }), one); assert.equal(await who({ 'x-forwarded-for': '3.3.3.3,9.9.9.9' }), one);
  assert.equal(await who({ 'cf-connecting-ip': '::ffff:9.9.9.9' }), one);
  for (const bad of [{}, { 'x-real-ip': '9.9.9.9' }, { 'cf-connecting-ip': 'hello' }, { 'cf-connecting-ip': '999.1.1.1' }, { 'cf-connecting-ip': '1::2::3' }, { 'x-forwarded-for': '9.9.9.9, ' }]) assert.equal(await who(bad), NO_ADDRESS, JSON.stringify(bad));
  assert.equal(await who({ 'cf-connecting-ip': '2001:DB8::1' }), await who({ 'cf-connecting-ip': '2001:0db8:0:0:ffff::9' }));
  assert.notEqual(await who({ 'cf-connecting-ip': '2001:db8::1' }), await who({ 'cf-connecting-ip': '2001:db8:0:1::1' }));
});

test('a call that has started can no longer be cancelled or moved by the visitor; the owner can still mark it', async () => {
  const b = await request(); await admin('accept', { booking_id: b.id });
  assert.equal((await admin('mark', { booking_id: b.id, outcome: 'done' })).status, 409, 'not before it starts');
  const r = await request(slot(1), { email: 'bo@example.com' });
  now = Date.parse(slot(1));
  for (const x of [b, r]) {
    assert.deepEqual((({ can_cancel, can_rebook }) => [can_cancel, can_rebook])((await send('manage_get', { manage_token: x.manage_token })).body), [false, false]);
    assert.equal((await send('manage_cancel', { manage_token: x.manage_token })).status, 409);
    assert.equal((await send('manage_rebook', { manage_token: x.manage_token, start_utc: slot(3, 1), tz: 'UTC' })).status, 409);
  }
  assert.equal((await q('select status from call_booking.fake_calendar_events'))[0].status, 'confirmed');
  assert.equal((await admin('mark', { booking_id: b.id, outcome: 'done' })).body.status, 'done');
});

test('an email that got stuck is tried again, later each time, and after 3 failures the owner sees a flag', async () => {
  const b = await request(); let sends = 0; let down = true;
  d.mail = { fake: true, send: async () => { sends++; if (down) throw new Error('down'); } };
  await q(`update call_booking.booking_outbox set status = 'queued' where kind = 'new_request'`); // the server stopped while sending
  const jobs = async () => (await admin('run_jobs')).body.emails_retried;
  now += 9 * MINUTE; assert.equal(await jobs(), 0, 'it may still be on its way');
  now += MINUTE; assert.equal(await jobs(), 1);
  now += 29 * MINUTE; assert.equal(await jobs(), 0, 'waits longer after the second try');
  assert.equal((await admin('google_status')).body.problem, undefined);
  now += MINUTE; assert.equal(await jobs(), 1);
  now += 3 * HOUR; assert.equal(await jobs(), 0); assert.equal(sends, 2);
  assert.match((await admin('google_status')).body.problem, /1 email could not be sent/);
  assert.equal((await admin('settings_get')).body.mails_not_sent, 1);
  // A late "it failed" never undoes "it was sent", so nothing is sent twice.
  down = false; const [m] = await outbox('request_received');
  await db('mail_done', { now: T0(), id: m.id, ok: false }); assert.equal((await outbox('request_received'))[0].status, 'sent');
  assert.equal(await statusOf(b.id), 'requested');
});

test('a move on a full day does not count the visitor\'s own call', async () => {
  const b = await request(); for (let i = 1; i < 6; i++) await hold(slot(i));
  assert.equal((await send('manage_rebook', { manage_token: b.manage_token, start_utc: slot(8), tz: 'UTC' })).status, 200);
});

// ---------------------------------------------------------------- rules that had no failing test
test('changing the address between the check of a code and the confirmation: the old code no longer counts', async () => {
  const h = await hold(); const { createHash } = await import('node:crypto');
  const keys = { now: T0(), hold_id: h.hold_id, token_hash: createHash('sha256').update(h.hold_token).digest('hex') };
  await send('request_code', { ...h, ...PERSON });
  const t = await db('code_attempt', keys); assert.ok(t.code_id);
  await db('issue_code', { ...keys, ...PERSON, email: 'victim@example.com', salt: 's', code_hash: 'h' });
  assert.equal((await db('confirm_request', { ...keys, code_id: t.code_id })).error, 'CODE_EXPIRED');
  // The same guard one step earlier: a code for another address is not even checked.
  await q(`update call_booking.bookings set email = 'other@example.com'`);
  assert.equal((await db('code_attempt', keys)).error, 'CODE_EXPIRED');
});

test('moving a call respects the 2 open requests and the 6 calls a day, in the database too', async () => {
  const a = await request(slot(0)); await admin('another_time', { booking_id: a.id });
  await request(slot(1)); await request(slot(2));
  assert.equal(code(await send('manage_rebook', { manage_token: a.manage_token, start_utc: slot(3), tz: 'UTC' })), 'TOO_MANY_REQUESTS');
  const b = await request(slot(0, 1), { email: 'bo@example.com' });
  for (let i = 3; i < 7; i++) await hold(slot(i)); // with the two requests: 6 on Monday
  assert.equal((await db('rebook', { now: T0(), manage_id: b.manage_token.slice(0, 36), start_utc: slot(9), tz: 'UTC', holder: 'h' })).error, 'SLOT_TAKEN');
});

test('two picks on the same day wait for each other: the day is locked while a hold is made', async () => {
  await pg.exec('begin');
  try {
    await q(`select call_booking.op_hold($1)`, [{ now: T0(), start_utc: MONDAY_NOON, tz: 'UTC', token_hash: 'x', holder: 'h' }]);
    const locked = async (key: string) => (await q(`select 1 from pg_locks where locktype = 'advisory' and granted
      and (classid::bigint << 32 | objid::bigint) = hashtextextended('call_booking:' || $1, 0)`, [key])).length;
    assert.deepEqual([await locked('day:2026-12-28'), await locked('holder:h'), await locked('day:2026-12-29')], [1, 1, 0]);
  } finally { await pg.exec('rollback'); }
});

test('the stored hash of a code needs the server secret, and only the service role may use the database door', async () => {
  const { codeHash } = await import('../supabase/functions/_shared/booking/crypto.ts');
  assert.notEqual(await codeHash('a'.repeat(40), 'salt', '123456'), await codeHash('b'.repeat(40), 'salt', '123456'));
  const may = async (role: string) => (await q(`select has_function_privilege($1, 'public.call_booking_rpc(text, jsonb)', 'execute') as ok`, [role]))[0].ok;
  assert.deepEqual([await may('anon'), await may('authenticated'), await may('service_role')], [false, false, true]);
});

// ---------------------------------------------------------------- the migration itself
test('the migration can run twice without losing anything, and its undo leaves no trace', async () => {
  const read = (p: string) => readFileSync(new URL(`../supabase/migrations/${p}`, import.meta.url), 'utf8');
  const file = '20261224010000_call_bookings.sql';
  const catalog = async (x: Any) => JSON.stringify([
    (await x.query(`select nspname, nspacl::text from pg_namespace where nspname !~ '^pg_t' order by 1`)).rows,
    (await x.query(`select n.nspname, c.relname, c.relkind, c.relacl::text from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') order by 1, 2`)).rows,
    (await x.query(`select n.nspname, p.oid::regprocedure::text as f, md5(p.prosrc) as src, p.proacl::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname not in ('pg_catalog', 'information_schema') order by 1, 2`)).rows,
    (await x.query(`select tgrelid::regclass::text as t, tgname from pg_trigger where not tgisinternal order by 1, 2`)).rows,
    (await x.query(`select typname, typnamespace::regnamespace::text as n from pg_type where typnamespace::regnamespace::text !~ '^pg_|information' order by 2, 1`)).rows,
  ]);
  let clean = '';
  const { db: other } = await freshDb({ pause: { before: '20261224010000', run: async (x: Any) => { clean = await catalog(x); } } } as Any);
  const once = await catalog(other);
  assert.notEqual(once, clean);
  await other.query(`update call_booking.booking_settings set max_per_day = 3`);
  await other.exec(read(file));
  assert.equal(await catalog(other), once);
  assert.equal((await other.query(`select max_per_day from call_booking.booking_settings`)).rows[0].max_per_day, 3);
  await other.exec(read(`undo/${file}`));
  assert.equal(await catalog(other), clean);
  await other.exec(read(`undo/${file}`)); await other.exec(read(file));
  assert.equal(await catalog(other), once);
});
