// Outside review of the owner screens (findings 1-4, 17 and 18), each reproduced here first, in an in-memory Postgres with
// made-up hosts only. Migration 20261219030000_owner_screens.sql holds the fixes.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers/db.mjs';

const MAYA = '11111111-1111-1111-1111-111111111111'; // owner of org A; also a manager in Sam's org B
const SAM = '22222222-2222-2222-2222-222222222222'; // owner of org B only
const OLI = '33333333-3333-3333-3333-333333333333'; // operator in org A (booking.write, no comms.write, no space.write)
let db, one, orgA, orgB, room, yard, samRoom, pair;

async function as(user, fn, extra = {}) {
  const claims = JSON.stringify({ sub: user, role: 'authenticated', ...extra });
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false); select set_config('request.jwt.claims', '${claims}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`); }
}
const asAgent = (user, fn) => as(user, fn, { everyspace_actor: 'agent' });
const base = async (space, cents) => one(`insert into public.pricing_rules (space_id, rule_type, unit, amount_cents) values ($1, 'base', 'night', $2) returning id`, [space, cents]);
const permit = (user, action, level, pct = null) => as(user, () => one('select public.agent_set_permission($1, $2, null, $3)', [action, level, pct]));
const propose = (user, action, space, payload, key) => as(user, () => one(`select public.agent_propose($1, $2, $3::jsonb, 'review test', '{}'::jsonb, $4) as r`, [action, space, JSON.stringify(payload), key])).then((x) => x.r);
const seasonal = async (space) => (await one(`select count(*)::int n from public.pricing_rules where space_id = $1 and rule_type = 'seasonal'`, [space])).n;

before(async () => {
  ({ db, one } = await freshDb());
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"full_name":"Maya"}'), ($2, '{"full_name":"Sam"}'), ($3, '{"full_name":"Oli"}')`, [MAYA, SAM, OLI]);
  orgA = (await one(`select id from public.organizations where created_by = $1`, [MAYA])).id;
  orgB = (await one(`select id from public.organizations where created_by = $1`, [SAM])).id;
  await db.query(`insert into public.memberships (org_id, user_id, role_key) values ($1, $2, 'manager'), ($3, $4, 'operator')`, [orgB, MAYA, orgA, OLI]);
  const p = await one(`insert into public.properties (host_id, title) values ($1, 'Fictional house') returning id`, [MAYA]);
  room = (await one(`insert into public.spaces (property_id, category, title) values ($1, 'private_room', 'Room') returning id`, [p.id])).id;
  yard = (await one(`insert into public.spaces (property_id, category, title) values ($1, 'backyard', 'Yard') returning id`, [p.id])).id;
  pair = (await one(`insert into public.spaces (property_id, category, title, quantity) values ($1, 'parking_spot', 'Two spots', 2) returning id`, [p.id])).id;
  const q = await one(`insert into public.properties (host_id, title) values ($1, 'Other host') returning id`, [SAM]);
  samRoom = (await one(`insert into public.spaces (property_id, category, title) values ($1, 'private_room', 'Room') returning id`, [q.id])).id;
  await as(MAYA, () => one('select public.agent_set_enabled(true)'));
  await as(OLI, () => one('select public.agent_set_enabled(true)'));
});

// ---------------------------------------------------------------- 1
test('review 1: a guest message with replies cannot be moved to another organization or space (no cross-organization cascade delete)', async () => {
  const m = await as(MAYA, () => one(`insert into public.communications (space_id, direction, body, status) values ($1, 'inbound', 'Guest (fictional)', 'received') returning id`, [room]));
  const r = await as(MAYA, () => one(`insert into public.communications (space_id, direction, body, status, reply_to) values ($1, 'outbound', 'Reply (fictional)', 'draft', $2) returning id`, [room, m.id]));
  await as(MAYA, () => assert.rejects(db.query(`update public.communications set org_id = $2, space_id = $3 where id = $1`, [m.id, orgB, samRoom]), /replies/));
  await as(MAYA, () => assert.rejects(db.query(`update public.communications set space_id = $2 where id = $1`, [m.id, yard]), /replies/));
  await as(MAYA, () => assert.rejects(db.query(`update public.communications set direction = 'outbound', status = null where id = $1`, [m.id]), /replies/));
  // Sam (org B only) can delete nothing of org A's
  await as(SAM, () => db.query('delete from public.communications where id = $1', [m.id]));
  assert.equal((await one('select count(*)::int n from public.communications where id in ($1, $2)', [m.id, r.id])).n, 2);
  // with no replies attached, a message may still be corrected to another space of the same organization
  const lone = await as(MAYA, () => one(`insert into public.communications (space_id, direction, body, status) values ($1, 'inbound', 'Lone (fictional)', 'received') returning id`, [room]));
  await as(MAYA, () => db.query(`update public.communications set space_id = $2 where id = $1`, [lone.id, yard]));
});

// ---------------------------------------------------------------- 2
test('review 2: an agent session cannot write prices, messages, tasks or money rows directly', async () => {
  await asAgent(MAYA, async () => {
    await assert.rejects(db.query(`insert into public.pricing_rules (space_id, rule_type, unit, amount_cents, set_by) values ($1, 'base', 'night', 1, 'manager')`, [room]), /manager can only act through/);
    await assert.rejects(db.query(`insert into public.pricing_rules (space_id, rule_type, unit, amount_cents) values ($1, 'base', 'night', 1)`, [room]), /manager can only act through/);
    await assert.rejects(db.query(`insert into public.communications (space_id, direction, body, status) values ($1, 'outbound', 'x', 'draft')`, [room]), /manager can only act through/);
    await assert.rejects(db.query(`insert into public.expenses (property_id, category, amount_cents, incurred_on) select property_id, 'other', 1, '2027-01-01' from public.spaces where id = $1`, [room]), /manager can only act through/);
  });
  assert.equal((await one(`select count(*)::int n from public.pricing_rules where amount_cents = 1`)).n, 0);
});

test('review 2: "set by the manager" can only come from an approved proposal (not typed by the host, not edited in later)', async () => {
  await as(MAYA, async () => {
    await assert.rejects(db.query(`insert into public.pricing_rules (space_id, rule_type, unit, amount_cents, set_by) values ($1, 'base', 'night', 5000, 'manager')`, [room]), /approved suggestion/);
    const own = await one(`insert into public.pricing_rules (space_id, rule_type, unit, amount_cents) values ($1, 'base', 'night', 5000) returning id`, [room]);
    await assert.rejects(db.query(`update public.pricing_rules set set_by = 'manager' where id = $1`, [own.id]), /approved suggestion/);
    await assert.rejects(db.query(`insert into public.communications (space_id, direction, body, status, proposal_id) values ($1, 'outbound', 'x', 'draft', gen_random_uuid())`, [room]), /approved suggestion/);
    await db.query('delete from public.pricing_rules where id = $1', [own.id]);
  });
});

// ---------------------------------------------------------------- 3
test('review 3: an operator (booking.write only) cannot get a reply draft or a price stored through the manager', async () => {
  const m = await as(MAYA, () => one(`insert into public.communications (space_id, direction, body, status) values ($1, 'inbound', 'Hello (fictional)', 'received') returning id`, [room]));
  const before = (await one(`select count(*)::int n from public.communications where reply_to = $1`, [m.id])).n;
  const p = await propose(OLI, 'reply_draft', room, { message_id: m.id, text: 'Operator reply (fictional)' }, 'rev3:reply');
  const st = await as(OLI, () => one('select public.agent_decide($1, true) as s', [p.id]));
  assert.equal((await one(`select count(*)::int n from public.communications where reply_to = $1`, [m.id])).n, before, `a draft was stored (${st.s})`);
  await base(room, 10000);
  const q = await propose(OLI, 'price_change', room, { unit: 'night', new_cents: 9500, starts_on: '2030-01-01', ends_on: '2030-01-02' }, 'rev3:price');
  await as(OLI, () => one('select public.agent_decide($1, true)', [q.id]));
  assert.equal(await seasonal(room), 0, 'a price was stored for an operator');
});

test('review 3: a reply suggestion for one space cannot attach to a message at another space', async () => {
  const m = await as(MAYA, () => one(`insert into public.communications (space_id, direction, body, status) values ($1, 'inbound', 'At the room (fictional)', 'received') returning id`, [room]));
  const p = await propose(MAYA, 'reply_draft', yard, { message_id: m.id, text: 'wrong space' }, 'rev3:space');
  await as(MAYA, () => one('select public.agent_decide($1, true)', [p.id]));
  assert.equal((await one(`select count(*)::int n from public.communications where reply_to = $1`, [m.id])).n, 0);
});

// ---------------------------------------------------------------- 4
test('review 4: the price limit is worked out by the database from the current price ($99 -> $89 is 10.1%, over a 10% limit)', async () => {
  await db.query(`delete from public.pricing_rules where space_id = $1`, [yard]);
  await one(`insert into public.pricing_rules (space_id, rule_type, unit, amount_cents) values ($1, 'base', 'night', 9900) returning id`, [yard]);
  await permit(MAYA, 'price_change', 'allowed', 10);
  const p = await propose(MAYA, 'price_change', yard, { unit: 'night', change_pct: -10, old_cents: 9900, new_cents: 8900, starts_on: '2030-02-01', ends_on: '2030-02-03' }, 'rev4:over');
  assert.equal(p.status, 'pending', 'ran without approval');
  assert.equal(await seasonal(yard), 0);
  const row = await one('select payload from public.agent_proposals where id = $1', [p.id]);
  assert.equal(row.payload.old_cents, 9900); assert.equal(Number(row.payload.change_pct), -10.101);
  // within the limit (exactly 10%): runs
  const ok = await propose(MAYA, 'price_change', yard, { unit: 'night', change_pct: -1, old_cents: 1, new_cents: 8910, starts_on: '2030-02-05', ends_on: '2030-02-06' }, 'rev4:in');
  assert.equal(ok.status, 'executed');
  const set = await one(`select set_by, proposal_id from public.pricing_rules where space_id = $1 and rule_type = 'seasonal'`, [yard]);
  assert.deepEqual(set, { set_by: 'manager', proposal_id: ok.id });
});

test('review 4: no current price, no automatic change; a price changed since the suggestion needs a fresh look', async () => {
  const none = await propose(MAYA, 'price_change', room, { unit: 'night', new_cents: 100, starts_on: '2030-03-01', ends_on: '2030-03-02' }, 'rev4:none');
  assert.equal(none.status, 'pending', 'ran with no base price to compare with');
  await db.query(`delete from public.pricing_rules where space_id = $1`, [room]);
  await base(room, 20000);
  await permit(MAYA, 'price_change', 'ask');
  const p = await propose(MAYA, 'price_change', room, { unit: 'night', new_cents: 18000, starts_on: '2030-03-05', ends_on: '2030-03-06' }, 'rev4:moved');
  await base(room, 30000); // the host changes the price before deciding
  const st = await as(MAYA, () => one('select public.agent_decide($1, true) as s', [p.id]));
  assert.equal(st.s, 'failed');
  assert.match((await one('select result from public.agent_proposals where id = $1', [p.id])).result.note, /price changed/);
  assert.equal(await seasonal(room), 0);
  // allowed by policy while paused, then the limit is lowered before resuming: it waits for the host instead of running
  await permit(MAYA, 'price_change', 'allowed', 10);
  await as(MAYA, () => one('select public.agent_set_paused(true)'));
  const q = await propose(MAYA, 'price_change', room, { unit: 'night', new_cents: 28000, starts_on: '2030-03-10', ends_on: '2030-03-11' }, 'rev4:paused');
  assert.equal(q.status, 'approved');
  await permit(MAYA, 'price_change', 'allowed', 5);
  await as(MAYA, () => one('select public.agent_set_paused(false)'));
  await as(MAYA, () => one('select public.agent_run_approved()'));
  assert.equal((await one('select status from public.agent_proposals where id = $1', [q.id])).status, 'pending');
  assert.equal(await seasonal(room), 0);
});

// ---------------------------------------------------------------- 17
test('review 17: suggestion payloads are checked by the database (dates, amounts, units, message ids)', async () => {
  const bad = [
    ['price_change', { unit: 'night', new_cents: 9000, starts_on: '<b>x</b>', ends_on: '2030-01-02' }],
    ['price_change', { unit: 'night', new_cents: 9000, starts_on: '2030-01-05', ends_on: '2030-01-02' }],
    ['price_change', { unit: 'night', new_cents: 90.5, starts_on: '2030-01-01', ends_on: '2030-01-02' }],
    ['price_change', { unit: 'fortnight', new_cents: 9000, starts_on: '2030-01-01', ends_on: '2030-01-02' }],
    ['price_change', { unit: 'night', new_cents: 0, starts_on: '2030-01-01', ends_on: '2030-01-02' }],
    ['reply_draft', { message_id: 'not-a-uuid', text: 'x' }],
    ['cleaning_task', { title: 'Clean', due_at: 'soon<script>' }],
    ['spend_money', { amount_cents: -5 }],
  ];
  for (const [i, [action, payload]] of bad.entries()) {
    await assert.rejects(propose(MAYA, action, room, payload, `rev17:${i}`), /suggestion/i, JSON.stringify(payload));
  }
});

// ---------------------------------------------------------------- 18
test('review 18: dates the owner keeps close every unit of a space (quantity 2), and are refused while a unit is booked', async () => {
  const at = (d) => `2030-05-${d}T08:00:00Z`;
  await as(MAYA, () => one(`select public.create_booking($1, $2, $3, 'owner_block', 'everyspace', null, null, null, true, 'Keep (fictional)')`, [pair, at('10'), at('12')]));
  const c = await as(MAYA, () => db.query('select kind from public.availability_conflicts($1, $2, $3)', [pair, at('10'), at('11')]));
  assert.ok(c.rows.length > 0, 'one owner hold left the second unit bookable');
  await as(MAYA, () => one(`select public.create_booking($1, $2, $3, 'booking', 'direct')`, [pair, at('20'), at('22')]));
  const pre = await as(MAYA, () => db.query('select kind from public.owner_hold_conflicts($1, $2, $3)', [pair, at('21'), at('23')]));
  assert.ok(pre.rows.length > 0, 'the check before keeping dates said free while a unit is booked');
  await as(MAYA, () => assert.rejects(db.query(`select public.create_booking($1, $2, $3, 'owner_block', 'everyspace', null, null, null, true, null)`, [pair, at('21'), at('23')]), /not available/));
  // a booking of one unit next to a free unit still works
  await as(MAYA, () => one(`select public.create_booking($1, $2, $3, 'booking', 'direct')`, [pair, at('20'), at('22')]));
});
