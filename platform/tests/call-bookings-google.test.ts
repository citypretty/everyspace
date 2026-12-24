// The real Google calendar, mailbox and connect flow against a pretend Google: real handlers, real SQL (PGlite), every fetch mocked.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { freshDb } from './helpers/db.mjs';
import * as pub from '../supabase/functions/booking/index.ts';
import * as adm from '../supabase/functions/booking-admin/index.ts';
import * as con from '../supabase/functions/booking-google-connect/index.ts';
import type { Deps } from '../supabase/functions/_shared/booking/core.ts';
import { escapeHtml } from '../supabase/functions/_shared/booking/emails.ts';
import { base64, open, readKeys, seal } from '../supabase/functions/_shared/booking/google/crypto.ts';
import { encodeSubject, mime } from '../supabase/functions/_shared/booking/google/gmail.ts';
import { googleBackend, googleFromEnv } from '../supabase/functions/_shared/booking/google/index.ts';
import { SCOPE, SCOPES, accessToken } from '../supabase/functions/_shared/booking/google/oauth.ts';
import type { Google } from '../supabase/functions/_shared/booking/google/oauth.ts';
import { openSlots } from '../supabase/functions/_shared/booking/slots.ts';

type Any = any; // deno-lint-ignore-line no-explicit-any
const SERVICE = 'service-key-for-tests-only';
const OWNER = 'owner@example.com';
const KEY = base64(new Uint8Array(32).fill(7));
const REDIRECT = 'https://ref.supabase.test/functions/v1/booking-google-connect/callback';
const NOW = Date.parse('2026-12-28T05:00:00Z'); // Sunday 9 PM in Los Angeles
const NOON = '2026-12-28T20:00:00.000Z';
const SLOT2 = '2026-12-28T20:15:00.000Z';
const REFRESH = 'refresh-token-very-private';

let pg: Any; let now = NOW; let logs: string[] = []; let d: Deps; let g: Google; let world: Any;
const q = async (sql: string, args: unknown[] = []): Promise<Any[]> => (await pg.query(sql, args)).rows;
const db = (op: string, args: Any = {}) => pg.transaction(async (tx: Any) => {
  await tx.exec('set local role service_role');
  return (await tx.query('select public.call_booking_rpc($1, $2) as r', [op, args])).rows[0].r;
});

// ---------------------------------------------------------------- the pretend Google
const reply = (status: number, body?: unknown, headers: Any = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
const reason = (status: number, r: string) => reply(status, { error: { code: status, errors: [{ reason: r }] } });
const jwt = (claims: Any) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const meet = (id: string) => ({ createRequest: { status: { statusCode: 'success' } }, entryPoints: [{ entryPointType: 'phone', uri: 'tel:+1' }, { entryPointType: 'video', uri: `https://meet.google.com/${id.slice(-10)}` }] });

/** Answers one request. world.next holds answers to give first: { 'POST /freeBusy': [Response, 'lost', ...] }. */
const fakeFetch = async (input: Any, init: Any = {}) => {
  const url = new URL(String(input)); const { method = 'GET' } = init;
  const isForm = String(init.headers?.['content-type']).includes('urlencoded');
  const body = !init.body ? null : isForm ? Object.fromEntries(new URLSearchParams(init.body)) : JSON.parse(init.body);
  world.calls.push({ method, url: url.href, path: url.pathname, q: Object.fromEntries(url.searchParams), body, auth: init.headers?.authorization });
  const planned = Object.entries(world.next).find(([k]) => { const [m, end] = k.split(' '); return m === method && url.pathname.includes(end); })?.[1] as Any[];
  if (planned?.length) { const x = planned.shift(); if (x === 'lost') throw new TypeError('network'); if (x) return x; }
  if (url.pathname === '/token') {
    if (world.dead) return reply(400, { error: 'invalid_grant', error_description: 'secret words' });
    if (body.grant_type === 'refresh_token') return body.refresh_token === REFRESH ? reply(200, { access_token: `at-${++world.n}`, expires_in: 3600 }) : reply(400, { error: 'invalid_grant' });
    return reply(200, { access_token: 'at-x', expires_in: 3600, refresh_token: REFRESH, scope: world.scope, id_token: jwt(world.claims) });
  }
  if (url.pathname === '/revoke') return reply(200, {});
  if (url.pathname.endsWith('/freeBusy')) return reply(200, { calendars: { primary: { busy: world.busy } } });
  if (url.pathname.endsWith('/messages/send')) { world.mails.push(Buffer.from(body.raw, 'base64url').toString()); return reply(200, { id: 'm' }); }
  const id = url.pathname.split('/events/')[1];
  if (method === 'POST') {
    if (world.events[body.id]) return reason(409, 'duplicate');
    world.events[body.id] = { ...body, status: 'confirmed', conferenceData: meet(body.id) };
    return reply(200, world.events[body.id]);
  }
  if (!world.events[id]) return reply(404, {});
  if (method === 'GET') return reply(200, world.events[id]);
  if (method === 'PATCH') { Object.assign(world.events[id], body, body.conferenceData ? { conferenceData: meet(id) } : {}); return reply(200, world.events[id]); }
  if (world.events[id].status === 'cancelled') return reply(410, {});
  world.events[id].status = 'cancelled';
  return reply(204);
};
const calls = (method: string, end: string) => world.calls.filter((c: Any) => c.method === method && c.path.includes(end));

// ---------------------------------------------------------------- our side
const post = async (fn: Any, action: string, body: Any = {}, headers: Any = {}) => {
  const res = await fn.handle(new Request('https://fn.test/x', { method: 'POST', headers, body: JSON.stringify({ action, ...body }) }), d);
  return { status: res.status, body: JSON.parse(await res.text()) as Any };
};
let keys = 0;
const visitor = (action: string, body: Any = {}) => post(pub, action, body, { origin: 'http://localhost:4210' });
const admin = (action: string, body: Any = {}) => post(adm, action, { admin_email: OWNER, idempotency_key: `key-${String(++keys).padStart(8, '0')}`, ...body }, { authorization: `Bearer ${SERVICE}` });
const connect = (action: string, body: Any = { admin_email: OWNER }) => post(con, action, body, { authorization: `Bearer ${SERVICE}` });
const comeBack = (query: Any) => con.handle(new Request(`https://fn.test/booking-google-connect/callback?${new URLSearchParams(query)}`), d);

const start = async () => {
  const url = new URL((await connect('start')).body.authorize_url);
  world.claims = { iss: 'https://accounts.google.com', aud: 'client-id', exp: now / 1000 + 3600, email: OWNER, email_verified: true, nonce: url.searchParams.get('nonce') };
  return url;
};
const connectAll = async () => {
  const url = await start();
  const res = await comeBack({ state: url.searchParams.get('state'), code: 'one-time' });
  assert.equal(res.status, 200, await res.text()); world.calls = [];
};
/** A request waiting for the owner's answer, made directly so that each test looks at Google only. */
const waiting = async (start_utc = NOON, first_name = 'Ana') => (await q(`with b as (insert into call_booking.bookings (status, start_utc, visitor_tz, hold_expires_at)
  values ('held', $1, 'Europe/Paris', now()) returning id) select id from b`, [start_utc]).then(async ([b]) => {
  await q(`update call_booking.bookings set status = 'requested', requested_at = $2, first_name = $3, last_name = 'Test', email = 'ana@example.com', role = 'host' where id = $1`, [b.id, new Date(now).toISOString(), first_name]);
  return b;
})).id as string;
const eventId = (id: string) => `es${id.replaceAll('-', '')}`;

before(async () => { ({ db: pg } = await freshDb()); await pg.exec('alter table auth.users add column email text'); });
beforeEach(async () => {
  now = NOW; logs = [];
  world = { calls: [], next: {}, events: {}, busy: [], mails: [], n: 0, dead: false, scope: `openid https://www.googleapis.com/auth/userinfo.email ${Object.values(SCOPE).join(' ')}`, claims: {} };
  await pg.exec(`truncate call_booking.bookings, call_booking.booking_email_codes, call_booking.booking_outbox, call_booking.booking_events, call_booking.booking_rate_limits,
    call_booking.booking_admin_log, call_booking.booking_admin_replies, call_booking.google_connection, call_booking.google_connect_states;
    delete from call_booking.booking_settings; insert into call_booking.booking_settings (owner_emails, contact_email) values ('{owner@example.com}', 'contact@example.com')`);
  g = { cfg: { clientId: 'client-id', clientSecret: 'client-secret', keys: KEY, account: OWNER, redirectUri: REDIRECT, guests: [] }, db, now: () => now, log: (c) => { logs.push(c); }, fetch: fakeFetch as Any, sleep: async (ms) => { now += ms; } };
  const google = googleBackend(g);
  d = { db, now: () => now, log: (c) => { logs.push(c); }, google, calendar: google.calendar, mail: google.mail, secret: 's'.repeat(40), serviceKey: SERVICE, managePage: 'https://site.test/call/' };
});

// ---------------------------------------------------------------- connecting
test('the permission page: exact address, least permissions, PKCE, and a one-time state kept only as a hash', async () => {
  const url = await start(); const p = Object.fromEntries(url.searchParams);
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual(p.scope.split(' '), ['openid', 'email', 'https://www.googleapis.com/auth/calendar.freebusy', 'https://www.googleapis.com/auth/calendar.events.owned', 'https://www.googleapis.com/auth/gmail.send']);
  assert.deepEqual([p.client_id, p.redirect_uri, p.response_type, p.access_type, p.prompt, p.login_hint, p.code_challenge_method], ['client-id', REDIRECT, 'code', 'offline', 'consent', OWNER, 'S256']);
  assert.match(p.state, /^[0-9a-f]{64}$/); assert.match(p.code_challenge, /^[A-Za-z0-9_-]{43}$/);
  const [row] = await q('select * from call_booking.google_connect_states');
  assert.equal(row.state_hash, createHash('sha256').update(p.state).digest('hex'));

  await comeBack({ state: p.state, code: 'one-time' });
  const sent = calls('POST', '/token')[0].body;
  assert.equal(createHash('sha256').update(sent.code_verifier).digest('base64url'), p.code_challenge, 'the verifier fits the challenge');
  assert.deepEqual([sent.grant_type, sent.code, sent.redirect_uri, sent.client_id, sent.client_secret], ['authorization_code', 'one-time', REDIRECT, 'client-id', 'client-secret']);
});

test('connecting keeps the permission encrypted, and never an access token; the state works once', async () => {
  const url = await start(); const back = { state: url.searchParams.get('state'), code: 'one-time' };
  assert.equal((await comeBack(back)).status, 200);
  const [row] = await q('select * from call_booking.google_connection');
  const stored = Buffer.from(row.refresh_token_encrypted);
  assert.ok(!stored.includes(REFRESH)); assert.ok(!/refresh-token|at-x/.test(JSON.stringify(row)));
  const sealed = { token_hex: stored.toString('hex'), token_key_id: row.token_key_id };
  assert.equal(await open(readKeys(KEY)!, sealed, `google_connection:${OWNER}`), REFRESH);
  assert.equal(await open(readKeys(KEY)!, sealed, 'google_connection:other@example.com'), null, 'bound to its account');
  assert.deepEqual((await admin('google_status')).body.connected, true);
  const again = await comeBack(back); assert.equal(again.status, 400); assert.match(await again.text(), /already used or is older/);
  assert.deepEqual((await q('select action, outcome from call_booking.booking_admin_log where action like $1 order by id', ['google_connect%'])).map((x) => [x.action, x.outcome]), [['google_connect_start', 'ok'], ['google_connect', 'connected']]);
});

test('a wrong account, a missing tick, a no, an old link and a forged token are all refused and change nothing', async () => {
  await connectAll();
  const before = await q('select * from call_booking.google_connection');
  const attempt = async (change: (u: URL) => Any) => {
    const url = await start(); const extra = change(url) ?? {};
    const text = await (await comeBack({ state: url.searchParams.get('state'), code: 'c', ...extra })).text();
    assert.deepEqual(await q('select * from call_booking.google_connection'), before); return text;
  };
  assert.match(await attempt(() => { world.claims.email = 'stranger@example.com'; }), /not the Google account/);
  assert.equal(calls('POST', '/revoke').length, 1, 'what the wrong account allowed is given back');
  for (const bad of [{ email_verified: false }, { aud: 'someone-else' }, { nonce: 'x' }, { nonce: undefined }, { exp: 1 }, { iss: 'https://evil.test' }]) assert.match(await attempt(() => { Object.assign(world.claims, bad); }), /did not finish/);
  assert.match(await attempt(() => ({ error: 'access_denied' })), /permission was not given/);
  assert.match(await attempt(() => { now += 10 * 60_000; }), /older than 10 minutes/);
  assert.match(await attempt(() => ({ state: 'f'.repeat(64) })), /older than 10 minutes/);
  world.scope = world.scope.replace(SCOPE.send, '');
  assert.match(await attempt(() => {}), /not ticked/);
  assert.equal(calls('POST', '/revoke').length, 1, 'the right account keeps its working connection');
});

test('only the admin server may start, disconnect or check; the owner lands back in the admin page', async () => {
  for (const headers of [{}, { authorization: 'Bearer wrong-key-wrong-key-wrong' }]) assert.equal((await post(con, 'start', { admin_email: OWNER }, headers)).status, 401);
  assert.equal((await connect('start', {})).status, 400);
  assert.equal((await con.handle(new Request('https://fn.test/booking-google-connect/other'), d)).status, 401);
  d.adminPage = 'https://admin.test/calls?tab=settings';
  const res = await comeBack({ state: 'nope' });
  assert.deepEqual([res.status, res.headers.get('location'), res.headers.get('referrer-policy')], [303, 'https://admin.test/calls?tab=settings&google=link_expired', 'no-referrer']);
  d.google = null; assert.equal((await connect('start')).status, 503);
});

test('disconnecting gives the permission back to Google and wipes it here, also when Google does not answer', async () => {
  await connectAll();
  assert.deepEqual((await connect('disconnect')).body, { connected: false, revoked: true });
  assert.equal(calls('POST', '/revoke')[0].body.token, REFRESH);
  assert.equal((await q('select * from call_booking.google_connection')).length, 0);
  assert.match((await admin('google_status')).body.problem, /not connected yet/);
  await connectAll(); world.next = { 'POST /revoke': ['lost', 'lost', 'lost', 'lost'] };
  assert.deepEqual((await connect('disconnect')).body, { connected: false, revoked: false });
  assert.equal((await q('select * from call_booking.google_connection')).length, 0);
});

// ---------------------------------------------------------------- keys and tokens
test('encryption: a new nonce each time, a changed byte is noticed, and an old key still opens while it is listed', async () => {
  const old = readKeys(KEY)!; const other = base64(new Uint8Array(32).fill(9));
  const [a, b] = [await seal(old, 'secret', 'x'), await seal(old, 'secret', 'x')];
  assert.notEqual(a.token_hex, b.token_hex);
  assert.equal(await open(old, { ...a, token_hex: a.token_hex.slice(0, -2) + (a.token_hex.endsWith('00') ? '11' : '00') }, 'x'), null);
  assert.equal(await open(readKeys(`${other},${KEY}`)!, a, 'x'), 'secret'); assert.equal(await open(readKeys(other)!, a, 'x'), null);
  for (const bad of ['', 'short', `${KEY},`, base64(new Uint8Array(16))]) assert.equal(readKeys(bad), null, bad);
});

test('an access token is reused until it is about to end, then refreshed; a 401 asks for a new one once', async () => {
  await connectAll();
  const auth = async () => { await d.calendar.freeBusy(NOON, SLOT2); return calls('POST', '/freeBusy').at(-1).auth; };
  assert.equal(await auth(), 'Bearer at-1'); assert.equal(await auth(), 'Bearer at-1');
  assert.deepEqual(calls('POST', '/token')[0].body, { client_id: 'client-id', client_secret: 'client-secret', grant_type: 'refresh_token', refresh_token: REFRESH });
  now += 59 * 60_000 + 1; assert.equal(await auth(), 'Bearer at-2');
  world.next = { 'POST /freeBusy': [reply(401, {})] }; assert.equal(await auth(), 'Bearer at-3');
  assert.ok(!/at-|refresh-token/.test(JSON.stringify(logs)));
});

test('permission gone: red flag, one alert, visitors see the contact address, and connecting again repairs it', async () => {
  await connectAll();
  await d.calendar.freeBusy(NOON, SLOT2); // an access token that still works for a while
  world.dead = true;
  assert.equal((await connect('health', {})).body.connected, false);
  assert.equal(world.mails.length, 1); assert.match(world.mails[0], /To: owner@example\.com/);
  const slots = (await visitor('slots', { tz: 'UTC' })).body;
  assert.deepEqual([slots.unavailable, slots.contact_email, slots.days], [true, 'contact@example.com', []]);
  assert.match((await admin('google_status')).body.problem, /Press "Connect Google" again/);
  const asked = calls('POST', '/token').length;
  await visitor('slots', { tz: 'UTC' }); assert.equal(calls('POST', '/token').length, asked, 'a dead permission is not tried again and again');
  assert.equal((await q(`select status from call_booking.booking_outbox where kind = 'google_alert'`)).length, 1);
  assert.ok(!JSON.stringify([logs, slots]).includes('secret words'));
  world.dead = false; await connectAll();
  assert.ok((await visitor('slots', { tz: 'UTC' })).body.days.length);
});

test('permission gone with no access token left: the alert is tried and kept as failed; a wrong client secret is not "gone"', async () => {
  await connectAll(); world.dead = true;
  await assert.rejects(d.calendar.freeBusy(NOON, SLOT2), /google_revoked/);
  assert.deepEqual((await q(`select status from call_booking.booking_outbox where kind = 'google_alert'`)).map((x) => x.status), ['failed']);
  world.dead = false; await connectAll();
  world.next = { 'POST /token': [reply(401, { error: 'invalid_client' })] };
  assert.match((await connect('health', {})).body.problem, /client id or the client secret/);
  assert.equal((await connect('health', {})).body.connected, true);
  g.cfg.keys = base64(new Uint8Array(32).fill(1)); g.cache = undefined;
  assert.match((await connect('health', {})).body.problem, /cannot be opened/);
  g.cfg.account = 'new@example.com'; await assert.rejects(accessToken(g), /google_not_connected/);
});

// ---------------------------------------------------------------- busy times
test('busy times: asked in UTC for the main calendar, understood across the clock change, and never guessed', async () => {
  await connectAll();
  // Los Angeles goes from -08:00 to -07:00 on Sunday, March 14, 2027. Both days: busy 12:00 to 12:30 on the wall clock.
  world.busy = [{ start: '2027-03-12T12:00:00-08:00', end: '2027-03-12T12:30:00-08:00' }, { start: '2027-03-15T12:00:00-07:00', end: '2027-03-15T12:30:00-07:00' }];
  const busy = await d.calendar.freeBusy('2027-03-12T00:00:00.000Z', '2027-03-17T00:00:00.000Z');
  assert.deepEqual(busy.map((b) => b.start), ['2027-03-12T20:00:00.000Z', '2027-03-15T19:00:00.000Z']);
  assert.deepEqual(calls('POST', '/freeBusy')[0].body, { timeMin: '2027-03-12T00:00:00.000Z', timeMax: '2027-03-17T00:00:00.000Z', timeZone: 'UTC', items: [{ id: 'primary' }] });
  const s = { ...(await db('settings_get', {})), window_working_days: 2 };
  assert.deepEqual(openSlots(s, Date.parse('2027-03-12T06:00:00Z'), busy, []).filter((_, i) => i % 10 === 0).map((x) => new Date(x.start).toISOString()), ['2027-03-12T20:30:00.000Z', '2027-03-15T19:30:00.000Z']);

  for (const bad of [{ calendars: { primary: { errors: [{ reason: 'notFound' }] } } }, { calendars: {} }, {}]) {
    world.next = { 'POST /freeBusy': [reply(200, bad)] };
    await assert.rejects(d.calendar.freeBusy(NOON, SLOT2), /google_refused/);
  }
  world.busy = []; world.calls = [];
  await d.calendar.freeBusy('2027-01-01T00:00:00Z', '2027-03-20T00:00:00Z');
  const asked = calls('POST', '/freeBusy').map((c: Any) => c.body);
  assert.equal(asked.length, 3); assert.equal(asked[0].timeMax, asked[1].timeMin); assert.equal(asked[2].timeMax, '2027-03-20T00:00:00.000Z');
});

// ---------------------------------------------------------------- the event
test('accepting sends exactly this event and gives back the Meet link', async () => {
  await connectAll(); g.cfg.guests = ['second@example.com'];
  const id = await waiting(NOON, '<b>Zoë</b>');
  const r = await admin('accept', { booking_id: id, email_text: 'See you <a href="https://evil.test">here</a> & soon' });
  assert.deepEqual([r.status, r.body.status], [200, 'accepted']); assert.match(r.body.meet_url, /^https:\/\/meet\.google\.com\//);
  const [made] = calls('POST', '/events'); const { description, ...rest } = made.body;
  assert.equal(made.path, '/calendar/v3/calendars/primary/events'); assert.deepEqual(made.q, { conferenceDataVersion: '1', sendUpdates: 'all' });
  assert.deepEqual(rest, {
    id: eventId(id), summary: 'EverySpace call: <b>Zoë</b>', start: { dateTime: NOON }, end: { dateTime: SLOT2 },
    attendees: [{ email: 'ana@example.com' }, { email: 'second@example.com' }], guestsCanInviteOthers: false,
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] },
    conferenceData: { createRequest: { requestId: eventId(id), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
  });
  assert.match(rest.id, /^[a-v0-9]{5,1024}$/, 'letters and digits Google allows');
  assert.ok(description.startsWith('See you &lt;a href=&quot;https://evil.test&quot;&gt;here&lt;/a&gt; &amp; soon\n\nChange or cancel: https://site.test/call/#manage='));
});

test('what a visitor typed reaches the calendar description as plain text, escaped exactly like in our emails', async () => {
  await connectAll(); const name = `<a href="https://evil.test" onclick='x()'>Ana</a> & co`;
  await admin('accept', { booking_id: await waiting(NOON, name) });
  const { description } = calls('POST', '/events')[0].body;
  assert.ok(description.startsWith(`Hi ${escapeHtml(name)},\n`), description); assert.ok(!/[<>"']/.test(description));
});

test('a retry never makes a second event: after a lost answer, and after Google failed', async () => {
  await connectAll();
  const e = { event_id: 'es0123456789', start_utc: NOON, end_utc: SLOT2, title: 't', description: 'd', attendee: 'ana@example.com' };
  const real = fakeFetch; let lose = true;
  g.fetch = (async (u: Any, i: Any) => { const r = await real(u, i); if (lose && i.method === 'POST' && String(u).includes('/events')) { lose = false; throw new TypeError('lost'); } return r; }) as Any;
  assert.match((await d.calendar.createEvent(e)).meet_url, /^https:\/\/meet/);
  assert.equal(calls('POST', '/events').length, 2); assert.equal(calls('PATCH', '/events').length, 0, 'no second email'); assert.equal(Object.keys(world.events).length, 1);
  await d.calendar.createEvent({ ...e, start_utc: SLOT2, end_utc: '2026-12-28T20:30:00.000Z' });
  assert.equal(world.events.es0123456789.start.dateTime, SLOT2); assert.ok(!('conferenceData' in calls('PATCH', '/events')[0].body), 'moved, with the same link');
  world.events.es0123456789.status = 'cancelled'; await d.calendar.createEvent(e); assert.equal(world.events.es0123456789.status, 'confirmed');

  const id = await waiting(); world.next = { 'POST /events': [1, 2, 3, 4].map(() => reply(503, {})) };
  const failed = await admin('accept', { booking_id: id });
  assert.equal(failed.body.error.code, 'GOOGLE_FAILED');
  assert.equal((await q('select status from call_booking.bookings where id = $1', [id]))[0].status, 'requested');
  assert.equal((await admin('accept', { booking_id: id })).body.status, 'accepted');
});

test('trying again next to another call: our own event is not mistaken for a clash', async () => {
  await connectAll(); const id = await waiting();
  await q('update call_booking.bookings set calendar_maybe = true where id = $1', [id]);
  world.busy = [{ start: NOON, end: '2026-12-28T20:30:00Z' }]; // Google joined our 12:00 event with the 12:15 one
  assert.equal((await admin('accept', { booking_id: id })).body.status, 'accepted');
});

test('the Meet link: waited for, asked for again if Google failed to make it, and only a real Meet address counts', async () => {
  await connectAll();
  const e = { event_id: 'esabc12', start_utc: NOON, end_utc: SLOT2, title: 't', description: 'd', attendee: 'ana@example.com' };
  const event = (statusCode: string, uri?: string) => reply(200, { id: e.event_id, start: { dateTime: NOON }, status: 'confirmed', conferenceData: { createRequest: { status: { statusCode } }, entryPoints: uri ? [{ entryPointType: 'video', uri }] : [] } });
  world.next = { 'POST /events': [event('pending')], 'GET /events': [event('pending'), event('success', 'https://meet.google.com/abc-defg-hij')] };
  assert.equal((await d.calendar.createEvent(e)).meet_url, 'https://meet.google.com/abc-defg-hij');
  world.next = { 'POST /events': [event('failure')] }; await assert.rejects(d.calendar.createEvent(e), /google_refused/);
  world.next = { 'POST /events': [event('success', 'https://evil.test/x')], 'GET /events': [1, 2, 3, 4].map(() => event('success', 'https://evil.test/x')) };
  await assert.rejects(d.calendar.createEvent(e), /google_refused/);
  world.events.esabc12 = { id: 'esabc12', start: { dateTime: NOON }, status: 'confirmed', conferenceData: { createRequest: { status: { statusCode: 'failure' } } } }; world.next = {}; world.calls = [];
  assert.match((await d.calendar.createEvent(e)).meet_url, /^https:\/\/meet\.google\.com/);
  assert.notEqual(calls('PATCH', '/events')[0].body.conferenceData.createRequest.requestId, 'esabc12', 'Google ignores a used request id');
});

test('moving and cancelling tell the guests; an event that is already gone is fine', async () => {
  await connectAll(); const id = await waiting(); await admin('accept', { booking_id: id });
  assert.equal((await admin('move', { booking_id: id, start_utc: SLOT2 })).body.start_utc, SLOT2);
  const [patch] = calls('PATCH', '/events');
  assert.deepEqual([patch.path.split('/').pop(), patch.q, patch.body], [eventId(id), { conferenceDataVersion: '1', sendUpdates: 'all' }, { start: { dateTime: SLOT2 }, end: { dateTime: '2026-12-28T20:30:00.000Z' } }]);
  assert.equal((await admin('cancel', { booking_id: id })).body.status, 'cancelled');
  assert.deepEqual(calls('DELETE', '/events')[0].q, { sendUpdates: 'all' });
  await d.calendar.cancelEvent(eventId(id)); await d.calendar.cancelEvent('esneverwas');
  world.next = { 'DELETE /events': [reply(403, {})] }; await assert.rejects(d.calendar.cancelEvent('esx1234'), /google_refused/);
});

// ---------------------------------------------------------------- patience
test('429, 5xx and rate-limit 403 are tried again with growing pauses, then given up; other answers are not', async () => {
  await connectAll(); const pauses: number[] = []; g.sleep = async (ms) => { pauses.push(ms); now += ms; };
  const ask = () => d.calendar.freeBusy(NOON, SLOT2);
  world.next = { 'POST /freeBusy': [reply(429, {}), reason(403, 'rateLimitExceeded'), 'lost'] };
  assert.deepEqual(await ask(), []); assert.equal(calls('POST', '/freeBusy').length, 4);
  assert.ok(pauses[0] >= 500 && pauses[1] >= 1000 && pauses[2] >= 2000 && pauses[2] < 2500, String(pauses));
  world.next = { 'POST /freeBusy': Array.from({ length: 9 }, () => reply(500, {})) }; world.calls = [];
  await assert.rejects(ask(), /google_down/); assert.equal(calls('POST', '/freeBusy').length, 4);
  world.next = { 'POST /freeBusy': [reply(429, {}, { 'retry-after': '60' })] }; world.calls = [];
  await assert.rejects(ask(), /google_down/); assert.equal(calls('POST', '/freeBusy').length, 1, 'nobody waits a minute');
  world.next = { 'POST /freeBusy': [reason(403, 'accessNotConfigured')] }; world.calls = [];
  await assert.rejects(ask(), /google_refused/); assert.equal(calls('POST', '/freeBusy').length, 1);
  world.next = { 'POST /messages/send': ['lost'] };
  await assert.rejects(d.mail.send({ to: 'ana@example.com', subject: 's', text: 't', html: 'h' }), /google_down/);
  assert.equal(calls('POST', '/messages/send').length, 1, 'an email that may have left is not sent again at once');
});

// ---------------------------------------------------------------- emails
const words = (header: string) => header.split('\r\n ').map((w) => Buffer.from(/^=\?UTF-8\?B\?(.+)\?=$/.exec(w)![1], 'base64').toString());

test('emails: correct headers, accents and emoji survive, both versions are there', async () => {
  await connectAll();
  const text = 'Bonjour Zoë 👋\nLigne 2'; const html = '<p>Zoë</p>';
  await d.mail.send({ to: 'ana@example.com', subject: 'Appel : Zoë 👋', text, html });
  const [head, ...rest] = world.mails[0].split('\r\n\r\n');
  assert.match(head, /^From: EverySpace <owner@example\.com>\r\nTo: ana@example\.com\r\nSubject: =\?UTF-8\?B\?.+\?=\r\nMIME-Version: 1\.0\r\nContent-Type: multipart\/alternative; boundary="es-[0-9a-f]{32}"$/);
  assert.equal(words(/Subject: (.*)/.exec(head)![1])[0], 'Appel : Zoë 👋');
  const body = (i: number) => Buffer.from(rest[i + 1].split('\r\n--')[0].replace(/\r\n/g, ''), 'base64').toString();
  assert.deepEqual([body(0), body(1)], [text.replace('\n', '\r\n'), html]);
  const long = `${'é'.repeat(70)}👋${'x'.repeat(60)}`; const coded = encodeSubject(long);
  assert.equal(words(coded).join(''), long); assert.ok(coded.split('\r\n ').every((w) => w.length <= 75));
  assert.equal(encodeSubject('Plain subject'), 'Plain subject'); assert.match(encodeSubject('=?UTF-8?B?eA==?='), /^=\?UTF-8\?B\?PT9V/);
});

test('emails: nothing can be slipped into a header', () => {
  const mail = { to: 'ana@example.com', subject: 'Hi\r\nBcc: evil@example.com\n\nBody', text: 't', html: 'h' };
  const head = mime(OWNER, mail).split('\r\n\r\n')[0];
  assert.ok(!/^Bcc/mi.test(head)); assert.match(head, /Subject: Hi Bcc: evil@example\.com Body\r\n/);
  for (const to of ['a@example.com\r\nBcc: b@example.com', 'a@example.com, b@example.com', 'Ana <a@example.com>', '']) assert.throws(() => mime(OWNER, { ...mail, to }));
});

// ---------------------------------------------------------------- wiring
test('the secrets: all or nothing', async () => {
  const good: Any = { SUPABASE_URL: 'https://ref.supabase.test', BOOKING_GOOGLE_CLIENT_ID: 'i', BOOKING_GOOGLE_CLIENT_SECRET: 's', BOOKING_GOOGLE_ACCOUNT: 'Owner@Example.com', BOOKING_GOOGLE_TOKEN_KEY: KEY };
  const make = (change: Any = {}) => googleFromEnv((k) => ({ ...good, ...change })[k] ?? '', g);
  assert.deepEqual([make()!.google.cfg.redirectUri, make()!.google.cfg.account, make()!.google.cfg.guests], [REDIRECT, OWNER, []]);
  assert.deepEqual(make({ BOOKING_EXTRA_GUESTS: 'a@example.com, b@example.com' })!.google.cfg.guests, ['a@example.com', 'b@example.com']);
  for (const bad of [{ BOOKING_GOOGLE_CLIENT_ID: '' }, { BOOKING_GOOGLE_CLIENT_SECRET: '' }, { BOOKING_GOOGLE_ACCOUNT: 'nope' }, { BOOKING_GOOGLE_TOKEN_KEY: 'short' }, { BOOKING_EXTRA_GUESTS: 'nope' }, { SUPABASE_URL: 'http://x.test' }]) assert.equal(make(bad), null, JSON.stringify(bad));
  assert.equal(SCOPES.length, 5);
});
