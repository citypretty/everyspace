import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { ChannexPilotError, readChannexPilot } from '../supabase/functions/_shared/providers/channex.ts';
import { as, freshDb } from './helpers/db.mjs';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mapping = { propertyId: uuid(1), roomTypeId: uuid(2), spaceId: uuid(3), channel: 'booking_com', timeZone: 'America/Los_Angeles' };
const key = 'local-test-key';
const bookingId = uuid(4);
const room = { room_type_id: mapping.roomTypeId, checkin_date: '2026-03-07', checkout_date: '2026-03-09' };

function revision(n: number, overrides: Record<string, unknown> = {}) {
  return { type: 'booking_revision', id: uuid(n), attributes: {
    id: uuid(n), booking_id: bookingId, property_id: mapping.propertyId, ota_name: 'Booking.com', status: 'new', rooms: [room],
    amount: '250.00', customer: { mail: 'guest@example.test' }, guarantee: { cardholder_name: 'Test guest' },
    ...overrides,
  } };
}
const feed = (data: unknown[], total = data.length) => async () => Response.json({ data, meta: { total } });

test('requests one ordered staging page for the authorized property and maps nightly UTC boundaries', async () => {
  const result = await readChannexPilot(mapping, key, async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://staging.channex.io');
    assert.equal(url.pathname, '/api/v1/booking_revisions/feed');
    assert.equal(url.searchParams.get('filter[property_id]'), mapping.propertyId);
    assert.equal(url.searchParams.get('order[inserted_at]'), 'asc');
    assert.equal(url.searchParams.get('pagination[page]'), '1');
    assert.equal(url.searchParams.get('pagination[limit]'), '25');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('user-api-key'), key);
    assert.ok(!url.href.includes(key));
    return Response.json({ data: [revision(101)], meta: { total: 31 } });
  });

  assert.deepEqual(result, { scanned: 1, more: true, rejected: {}, revisions: [{
    revisionId: uuid(101), change: 'new', spaceId: mapping.spaceId, channel: 'booking_com', reservation: {
      external_uid: `channex:${bookingId}`, starts_at: '2026-03-07T08:00:00.000Z', ends_at: '2026-03-09T07:00:00.000Z',
      all_day: true, kind: 'booking', status: 'confirmed',
    },
  }] });
});

test('changes and cancellations preserve the booking UID and remain distinct revisions', async () => {
  const move = { ...room, checkout_date: '2026-03-10' };
  const result = await readChannexPilot(mapping, key, feed([
    revision(101), revision(102, { ota_name: 'BookingCom', status: 'modified', rooms: [move] }),
    revision(103, { status: 'cancelled', rooms: [move] }),
  ]));
  assert.deepEqual(result.revisions.map((r) => [r.revisionId, r.change, r.reservation.external_uid, r.reservation.status]), [
    [uuid(101), 'new', `channex:${bookingId}`, 'confirmed'],
    [uuid(102), 'modified', `channex:${bookingId}`, 'confirmed'],
    [uuid(103), 'cancelled', `channex:${bookingId}`, 'cancelled'],
  ]);
  assert.equal(result.revisions[1].reservation.ends_at, '2026-03-10T07:00:00.000Z');
  assert.equal(result.more, false);
});

test('the existing import RPC can apply a mapped nightly booking, its modification and cancellation', async () => {
  const { db, one } = await freshDb();
  try {
    const owner = uuid(10);
    await db.query('insert into auth.users (id) values ($1)', [owner]);
    const property = await one("insert into public.properties (host_id, title) values ($1, 'Channex pilot') returning id", [owner]);
    await db.query("insert into public.spaces (id, property_id, category, title) values ($1, $2, 'entire_home', 'Pilot home')", [mapping.spaceId, property.id]);
    const moved = { ...room, checkout_date: '2026-03-10' };
    const { revisions } = await readChannexPilot(mapping, key, feed([
      revision(101), revision(102, { status: 'modified', rooms: [moved] }), revision(103, { status: 'cancelled', rooms: [moved] }),
    ]));

    // Apply in revision order. The import RPC rejects a batch containing the same booking more than once.
    for (const r of revisions) await as(db, owner, () => one(
      "select public.import_reservations($1, $2, $3::jsonb, 'api')", [r.spaceId, r.channel, JSON.stringify([r.reservation])],
    ));

    const { rows } = await db.query('select external_uid, source, status, ends_at, all_day, payout_cents from public.reservations where space_id = $1', [mapping.spaceId]);
    assert.deepEqual(rows, [{ external_uid: `channex:${bookingId}`, source: 'api', status: 'cancelled', ends_at: new Date('2026-03-10T07:00:00Z'), all_day: true, payout_cents: null }]);
  } finally { await db.close(); }
});

test('summarizes rejections for unsupported or malformed rows and refuses a different property', async () => {
  const data = [
    revision(101), revision(101), null,
    revision(102, { ota_name: 'Airbnb' }),
    revision(103, { rooms: [{ ...room, room_type_id: null }] }),
    revision(104, { rooms: [room, room] }),
    revision(105, { rooms: [{ ...room, checkin_date: '2026-02-29' }] }),
    revision(106, { rooms: [{ ...room, checkout_date: room.checkin_date }] }),
    revision(107, { status: 'modified', rooms: [{ ...room, is_cancelled: true }] }),
  ];
  const result = await readChannexPilot(mapping, key, feed(data));
  assert.equal(result.revisions.length, 1);
  assert.deepEqual(result.rejected, { revision_duplicate: 1, revision_shape: 2, channel_mismatch: 1, room_unmapped: 2, dates_invalid: 2 });
  await assert.rejects(readChannexPilot(mapping, key, feed([revision(107, { property_id: uuid(99) })])), { code: 'scope' });
});

test('reports unavailable pagination, rate limits and payload errors without leaking upstream data', async () => {
  const blank = await readChannexPilot(mapping, key, feed([]));
  assert.deepEqual(blank, { scanned: 0, more: false, revisions: [], rejected: {} });
  const noTotal = await readChannexPilot(mapping, key, async () => Response.json({ data: [] }));
  assert.equal(noTotal.more, null);
  await assert.rejects(readChannexPilot(mapping, key, async () => new Response(key, { status: 429, headers: { 'retry-after': '18' } })),
    { name: 'ChannexPilotError', code: 'http', status: 429, retryAfterSeconds: 18, message: 'Channex staging returned HTTP 429.' });
  await assert.rejects(readChannexPilot(mapping, key, async () => new Response(key)), { code: 'payload' });
  await assert.rejects(readChannexPilot(mapping, key, async () => new Response('a'.repeat(3_000_001))), { code: 'payload' });
  await assert.rejects(readChannexPilot(mapping, key, async () => { throw new Error(key); }),
    { code: 'network', message: 'Could not reach the Channex staging feed.' });
});

test('rejects invalid configuration before fetch and the local command prints a safe error', async () => {
  await assert.rejects(readChannexPilot({ ...mapping, timeZone: 'Pacific/Nowhere' }, key, async () => assert.fail('unexpected request')),
    (e) => e instanceof ChannexPilotError && e.code === 'configuration');
  const cli = spawnSync(process.execPath, ['scripts/channex-pilot.ts'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, CHANNEX_STAGING_API_KEY: '', CHANNEX_PILOT_PROPERTY_ID: '' }, encoding: 'utf8',
  });
  assert.equal(cli.status, 1, cli.stderr);
  assert.equal(cli.stdout, '');
  assert.equal(JSON.parse(cli.stderr).code, 'configuration');
});

test('the command reports only aggregate counts and flags an incomplete review', () => {
  const body = JSON.stringify({ data: [revision(101)], meta: { total: 2 } });
  const stub = Buffer.from(`globalThis.fetch = async () => Response.json(${body})`).toString('base64');
  const cli = spawnSync(process.execPath, ['--import', `data:text/javascript;base64,${stub}`, 'scripts/channex-pilot.ts'], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', env: {
      ...process.env, CHANNEX_STAGING_API_KEY: key, CHANNEX_PILOT_PROPERTY_ID: mapping.propertyId,
      CHANNEX_PILOT_ROOM_TYPE_ID: mapping.roomTypeId, EVERYSPACE_PILOT_SPACE_ID: mapping.spaceId,
      CHANNEX_PILOT_CHANNEL: mapping.channel, CHANNEX_PILOT_TIME_ZONE: mapping.timeZone,
    },
  });
  assert.equal(cli.status, 2, cli.stderr);
  assert.equal(cli.stderr, '');
  assert.deepEqual(JSON.parse(cli.stdout), { scanned: 1, more: true, accepted: { new: 1, modified: 0, cancelled: 0 }, rejected: {} });
});
