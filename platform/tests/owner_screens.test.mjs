// Owner screens (migration 20261219030000_owner_screens.sql), in an in-memory Postgres with made-up hosts only.
// Inbox: guest messages the host adds, reply drafts, "sent by me elsewhere"; a reply must answer a message at the same space;
// an approved AI-manager reply draft lands in the Inbox as a draft and nothing is sent. Prices: who set a price is recorded.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers/db.mjs';

const MAYA = '11111111-1111-1111-1111-111111111111';
const SAM = '22222222-2222-2222-2222-222222222222';
let db, one, room, yard, samRoom, inquiry;

async function as(user, fn) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false); select set_config('request.jwt.claims', '${JSON.stringify({ sub: user, role: 'authenticated' })}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`); }
}

before(async () => {
  ({ db, one } = await freshDb());
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"full_name":"Maya"}'), ($2, '{"full_name":"Sam"}')`, [MAYA, SAM]);
  const p = await one(`insert into public.properties (host_id, title) values ($1, 'Fictional house') returning id`, [MAYA]);
  room = (await one(`insert into public.spaces (property_id, category, title) values ($1, 'private_room', 'Room') returning id`, [p.id])).id;
  yard = (await one(`insert into public.spaces (property_id, category, title) values ($1, 'backyard', 'Yard') returning id`, [p.id])).id;
  const q = await one(`insert into public.properties (host_id, title) values ($1, 'Other host') returning id`, [SAM]);
  samRoom = (await one(`insert into public.spaces (property_id, category, title) values ($1, 'private_room', 'Room') returning id`, [q.id])).id;
});

test('the host adds a guest message without naming the organization (it is filled from the space)', async () => {
  inquiry = await as(MAYA, () => one(`insert into public.communications (space_id, channel_key, direction, body, status, guest_label)
    values ($1, 'airbnb', 'inbound', 'Is parking available? (fictional)', 'received', 'Fictional guest') returning id, org_id`, [room]));
  assert.ok(inquiry.org_id, 'org filled in');
});

test('a reply draft is kept, then marked sent elsewhere; nothing else changes', async () => {
  const draft = await as(MAYA, () => one(`insert into public.communications (space_id, channel_key, direction, body, status, reply_to)
    values ($1, 'airbnb', 'outbound', 'Yes, on the street. (fictional)', 'draft', $2) returning id`, [room, inquiry.id]));
  await as(MAYA, () => db.query(`update public.communications set status = 'sent_elsewhere', sent_at = now() where id = $1`, [draft.id]));
  assert.equal((await one('select status from public.communications where id = $1', [draft.id])).status, 'sent_elsewhere');
});

test('status must match direction: an inbound message cannot be a draft, a reply cannot be "received"', async () => {
  await as(MAYA, async () => {
    await assert.rejects(db.query(`insert into public.communications (space_id, direction, body, status) values ($1, 'inbound', 'x', 'draft')`, [room]), /status_direction/);
    await assert.rejects(db.query(`insert into public.communications (space_id, direction, body, status) values ($1, 'outbound', 'x', 'received')`, [room]), /status_direction/);
  });
});

test('a reply must answer a guest message at the same space, and never another host\'s', async () => {
  await as(MAYA, async () => {
    await assert.rejects(db.query(`insert into public.communications (space_id, direction, body, status, reply_to) values ($1, 'outbound', 'x', 'draft', $2)`, [yard, inquiry.id]), /same space/);
  });
  await as(SAM, async () => {
    await assert.rejects(db.query(`insert into public.communications (space_id, direction, body, status, reply_to) values ($1, 'outbound', 'x', 'draft', $2)`, [samRoom, inquiry.id]), /same space/);
    assert.equal((await db.query('select id from public.communications')).rows.length, 0, 'Sam sees none of Maya\'s messages');
  });
});

test('deleting a guest message removes its replies too', async () => {
  const m = await as(MAYA, () => one(`insert into public.communications (space_id, direction, body, status) values ($1, 'inbound', 'temp', 'received') returning id`, [yard]));
  await as(MAYA, () => db.query(`insert into public.communications (space_id, direction, body, status, reply_to) values ($1, 'outbound', 'r', 'draft', $2)`, [yard, m.id]));
  await as(MAYA, () => db.query('delete from public.communications where id = $1', [m.id]));
  assert.equal((await one('select count(*)::int n from public.communications where reply_to = $1 or id = $1', [m.id])).n, 0);
});

test('an approved AI reply draft is saved as a draft in the Inbox, attached to the message; nothing is sent', async () => {
  await as(MAYA, () => one('select public.agent_set_enabled(true)'));
  const r = await as(MAYA, () => one(`select public.agent_propose('reply_draft', $1, $2::jsonb, 'A guest wrote.', '{}'::jsonb, 'reply:t1') as r`, [room, JSON.stringify({ message_id: inquiry.id, text: 'Thanks, checking. (fictional)' })]));
  assert.equal(r.r.status, 'pending');
  const before = (await one(`select count(*)::int n from public.communications where status = 'draft'`)).n;
  assert.equal(await as(MAYA, () => one('select public.agent_decide($1, true) as s', [r.r.id])).then((x) => x.s), 'executed');
  const d = await one(`select body, status, reply_to, direction from public.communications where status = 'draft' order by created_at desc limit 1`);
  assert.equal((await one(`select count(*)::int n from public.communications where status = 'draft'`)).n, before + 1);
  assert.deepEqual(d, { body: 'Thanks, checking. (fictional)', status: 'draft', reply_to: inquiry.id, direction: 'outbound' });
  const p = await one('select result from public.agent_proposals where id = $1', [r.r.id]);
  assert.equal(p.result.sent, false); assert.match(p.result.note, /Nothing was sent/);
});

test('a reply draft whose message is not the host\'s is not saved anywhere', async () => {
  const other = await as(SAM, () => one(`insert into public.communications (space_id, direction, body, status) values ($1, 'inbound', 'Another host''s guest', 'received') returning id`, [samRoom]));
  const r = await as(MAYA, () => one(`select public.agent_propose('reply_draft', $1, $2::jsonb, 'x', '{}'::jsonb, 'reply:t2') as r`, [room, JSON.stringify({ message_id: other.id, text: 'nope' })]));
  await as(MAYA, () => one('select public.agent_decide($1, true)', [r.r.id]));
  assert.equal((await one(`select count(*)::int n from public.communications where body = 'nope'`)).n, 0);
});

test('prices: the owner\'s price is set_by owner; an approved manager price is set_by manager', async () => {
  await as(MAYA, () => db.query(`insert into public.pricing_rules (space_id, rule_type, unit, amount_cents, note) values ($1, 'base', 'night', 12000, 'fictional')`, [room]));
  const r = await as(MAYA, () => one(`select public.agent_propose('price_change', $1, $2::jsonb, 'Open nights.', '{}'::jsonb, 'price:t1') as r`, [room, JSON.stringify({ unit: 'night', change_pct: -10, old_cents: 12000, new_cents: 10800, starts_on: '2030-03-01', ends_on: '2030-03-05' })]));
  await as(MAYA, () => one('select public.agent_decide($1, true)', [r.r.id]));
  const rows = (await db.query('select rule_type, amount_cents::int, set_by from public.pricing_rules where space_id = $1 order by created_at', [room])).rows;
  assert.deepEqual(rows, [{ rule_type: 'base', amount_cents: 12000, set_by: 'owner' }, { rule_type: 'seasonal', amount_cents: 10800, set_by: 'manager' }]);
  await as(MAYA, async () => { await assert.rejects(db.query(`insert into public.pricing_rules (space_id, rule_type, unit, amount_cents, set_by) values ($1, 'base', 'night', 1, 'robot')`, [room]), /check/); });
});
