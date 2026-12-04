import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannexPilotError, readChannexInventory, readChannexPilot, reconcileChannexInventory } from '../supabase/functions/_shared/providers/channex.ts';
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

const inventoryMapping = { propertyId: mapping.propertyId, roomTypeId: mapping.roomTypeId, ratePlanId: uuid(5), from: '2026-12-01', through: '2026-12-03' };
const link = (type: string, id: string) => ({ data: { type, id } });
const propertyLink = link('property', mapping.propertyId);
const roomLink = link('room_type', mapping.roomTypeId);
const inventoryResponses = {
  [`properties/${mapping.propertyId}`]: { data: { ...propertyLink.data, attributes: { title: 'Test home', timezone: 'America/Los_Angeles', email: 'owner@example.test' } } },
  [`room_types/${mapping.roomTypeId}`]: { data: { ...roomLink.data, relationships: { property: propertyLink }, attributes: { title: 'Test space', count_of_rooms: 1 } } },
  [`rate_plans/${inventoryMapping.ratePlanId}`]: { data: { type: 'rate_plan', id: inventoryMapping.ratePlanId, relationships: { property: propertyLink, room_type: roomLink }, attributes: { title: 'Nightly', currency: 'USD' } } },
  availability: { data: { [mapping.roomTypeId]: { '2026-12-01': 0, '2026-12-02': -1 }, [uuid(91)]: { '2026-12-03': 9 } } },
  restrictions: { data: { [inventoryMapping.ratePlanId]: {
    '2026-12-01': { rate: '0.00', stop_sell: false, max_availability: null, min_stay_arrival: 2 },
    '2026-12-02': { rate: '125.50', stop_sell: true, max_stay: 0 },
    '2026-12-03': { rate: 9, stop_sell: 'false', closed_to_departure: false },
  } } },
};

const expectedInventory = {
  propertyId: inventoryMapping.propertyId, roomTypeId: inventoryMapping.roomTypeId, ratePlanId: inventoryMapping.ratePlanId, currency: 'USD',
  dates: [
    { date: '2026-12-01', unitsAvailable: 0, rateAndRestrictions: { rate: '0', stop_sell: false, max_availability: null } },
    { date: '2026-12-02', unitsAvailable: -1, rateAndRestrictions: { rate: '0125.500' } },
    { date: '2026-12-03', rateAndRestrictions: { closed_to_departure: false } },
  ],
};
const inventoryFetch: typeof fetch = async (input, init) => {
  assert.equal(init?.method, 'GET');
  const path = new URL(String(input)).pathname.replace('/api/v1/', '');
  return Response.json(inventoryResponses[path]);
};

test('reconciliation compares the supplied fields and keeps zero, false, null and decimal rates meaningful', async () => {
  const result = await reconcileChannexInventory(inventoryMapping, key, expectedInventory, inventoryFetch);
  assert.deepEqual(result, { source: 'channex_staging', currency: { expected: 'USD', observed: 'USD' }, passed: true, compared: 7, ratesSkipped: 0, differences: [] });
});

test('reconciliation distinguishes different values, unknown observations, and unsupported currency comparisons', async () => {
  const dates = structuredClone(expectedInventory.dates);
  dates[0].unitsAvailable = 1;
  dates[2].unitsAvailable = 0;
  const result = await reconcileChannexInventory(inventoryMapping, key, { ...expectedInventory, dates }, inventoryFetch);
  assert.equal(result.passed, false);
  assert.deepEqual(result.differences, [
    { date: '2026-12-01', field: 'unitsAvailable', state: 'different', expected: 1, observed: 0 },
    { date: '2026-12-03', field: 'unitsAvailable', state: 'missing', expected: 0 },
  ]);
  const otherCurrency = await reconcileChannexInventory(inventoryMapping, key, { ...expectedInventory, currency: 'EUR' }, inventoryFetch);
  assert.equal(otherCurrency.passed, false);
  assert.equal(otherCurrency.ratesSkipped, 2);
  assert.equal(otherCurrency.compared, 5);
  assert.deepEqual(otherCurrency.differences, []);
});

test('reconciliation rejects invalid, incomplete, duplicated and mis-scoped expectations before fetching', async () => {
  const untouched = async () => assert.fail('unexpected live request');
  const dates = expectedInventory.dates;
  for (const expected of [
    { ...expectedInventory, roomTypeId: uuid(42) },
    { ...expectedInventory, dates: dates.slice(1) },
    { ...expectedInventory, dates: [dates[0], dates[0], dates[2]] },
    { ...expectedInventory, dates: [{ date: dates[0].date }, ...dates.slice(1)] },
    { ...expectedInventory, dates: [{ ...dates[0], rateAndRestrictions: { tax: 25 } }, ...dates.slice(1)] },
  ]) await assert.rejects(reconcileChannexInventory(inventoryMapping, key, expected, untouched), { code: 'configuration' });
});

test('reconciliation command returns success or mismatch without printing private provider fields', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'channex-expected-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'expected.json');
  const stub = Buffer.from(`globalThis.fetch = async (url) => Response.json((${JSON.stringify(inventoryResponses)})[new URL(String(url)).pathname.replace('/api/v1/', '')]);`).toString('base64');
  const run = () => spawnSync(process.execPath, ['--import', `data:text/javascript;base64,${stub}`, 'scripts/channex-pilot.ts', '--reconcile', path], {
    encoding: 'utf8', env: {
      ...process.env, CHANNEX_STAGING_API_KEY: key, CHANNEX_PILOT_PROPERTY_ID: inventoryMapping.propertyId,
      CHANNEX_PILOT_ROOM_TYPE_ID: inventoryMapping.roomTypeId, CHANNEX_PILOT_RATE_PLAN_ID: inventoryMapping.ratePlanId,
      CHANNEX_PILOT_FROM: inventoryMapping.from, CHANNEX_PILOT_THROUGH: inventoryMapping.through,
    },
  });
  writeFileSync(path, JSON.stringify(expectedInventory));
  const success = run();
  assert.equal(success.status, 0, success.stderr);
  assert.equal(JSON.parse(success.stdout).passed, true);
  assert.doesNotMatch(success.stdout, /owner@example|local-test-key|Test home/);
  writeFileSync(path, JSON.stringify({ ...expectedInventory, currency: 'EUR' }));
  const mismatch = run();
  assert.equal(mismatch.status, 2, mismatch.stderr);
  assert.equal(JSON.parse(mismatch.stdout).passed, false);
  writeFileSync(path, '{}');
  assert.equal(run().status, 1);
});

test('inventory reads the mapped property, room and plan, then preserves observed values and gaps by date', async () => {
  const calls: string[] = [];
  const result = await readChannexInventory(inventoryMapping, key, async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/v1/', '');
    calls.push(path);
    assert.equal(url.origin, 'https://staging.channex.io');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('user-api-key'), key);
    if (path === 'availability' || path === 'restrictions') {
      assert.equal(url.searchParams.get('filter[property_id]'), mapping.propertyId);
      assert.equal(url.searchParams.get('filter[date][gte]'), inventoryMapping.from);
      assert.equal(url.searchParams.get('filter[date][lte]'), inventoryMapping.through);
    }
    if (path === 'restrictions') assert.ok(url.searchParams.get('filter[restrictions]')?.split(',').includes('rate'));
    return Response.json(inventoryResponses[path]);
  });
  assert.deepEqual(calls, Object.keys(inventoryResponses));
  assert.deepEqual(result.metadata, { propertyTitle: 'Test home', propertyTimeZone: 'America/Los_Angeles', roomTitle: 'Test space', roomCount: 1, ratePlanTitle: 'Nightly', currency: 'USD' });
  assert.deepEqual(result.missingMetadata, []);
  assert.deepEqual(result.dates, [
    { date: '2026-12-01', unitsAvailable: 0, rateAndRestrictions: { rate: '0.00', stop_sell: false, max_availability: null, min_stay_arrival: 2 } },
    { date: '2026-12-02', unitsAvailable: -1, rateAndRestrictions: { rate: '125.50', stop_sell: true, max_stay: 0 } },
    { date: '2026-12-03', unitsAvailable: null, rateAndRestrictions: { closed_to_departure: false } },
  ]);
  assert.equal(result.missing.unitsAvailable, 1);
  assert.equal(result.missing.rate, 1);
  assert.equal(result.missing.stop_sell, 1);
});

test('inventory treats empty data as unavailable and rejects cross-property mappings and invalid dates', async () => {
  const fake = (override: Record<string, unknown>) => async (input: RequestInfo | URL) => {
    const replies = { ...inventoryResponses, ...override };
    return Response.json(replies[new URL(String(input)).pathname.replace('/api/v1/', '')]);
  };
  const empty = await readChannexInventory(inventoryMapping, key, fake({ availability: { data: {} }, restrictions: { data: {} } }));
  assert.equal(empty.missing.unitsAvailable, 3);
  assert.equal(empty.missing.rate, 3);
  assert.ok(empty.dates.every((d) => d.unitsAvailable === null));
  const path = `rate_plans/${inventoryMapping.ratePlanId}`;
  const plan = inventoryResponses[path];
  const wrongPlan = { data: { ...plan.data, relationships: { ...plan.data.relationships, room_type: link('room_type', uuid(6)) } } };
  await assert.rejects(readChannexInventory(inventoryMapping, key, fake({ [path]: wrongPlan })), { code: 'scope' });
  await assert.rejects(readChannexInventory({ ...inventoryMapping, through: '2027-01-01' }, key, async () => assert.fail('unexpected request')), { code: 'configuration' });
  await assert.rejects(readChannexInventory({ ...inventoryMapping, from: '2026-11-31' }, key, async () => assert.fail('unexpected request')), { code: 'configuration' });
});

test('inventory command reports incomplete field coverage without returning private fields', () => {
  const fixture = JSON.stringify(inventoryResponses);
  const stub = Buffer.from(`globalThis.fetch = async (input) => Response.json((${fixture})[new URL(input).pathname.slice(8)])`).toString('base64');
  const cli = spawnSync(process.execPath, ['--import', `data:text/javascript;base64,${stub}`, 'scripts/channex-pilot.ts', '--inventory'], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', env: {
      ...process.env, CHANNEX_STAGING_API_KEY: key, CHANNEX_PILOT_PROPERTY_ID: inventoryMapping.propertyId,
      CHANNEX_PILOT_ROOM_TYPE_ID: inventoryMapping.roomTypeId, CHANNEX_PILOT_RATE_PLAN_ID: inventoryMapping.ratePlanId,
      CHANNEX_PILOT_FROM: inventoryMapping.from, CHANNEX_PILOT_THROUGH: inventoryMapping.through,
    },
  });
  assert.equal(cli.status, 2, cli.stderr);
  assert.equal(cli.stderr, '');
  const output = JSON.parse(cli.stdout);
  assert.equal(output.source, 'channex_staging');
  assert.equal(output.dates.length, 3);
  assert.equal(output.missing.rate, 1);
  assert.ok(!cli.stdout.includes('owner@example.test'));
});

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
