// AI manager, first slice (migration 20261219010000_ai_manager.sql): every permission path, in an in-memory Postgres.
// Nothing consequential happens without the host's approval unless the host allowed that kind of action; a denied or
// unanswered proposal never executes; the pause stops everything; the audit log records every step and cannot be changed.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers/db.mjs';

const MAYA = '11111111-1111-1111-1111-111111111111';
const SAM = '22222222-2222-2222-2222-222222222222';
let db, one, room, samRoom, hold;

// run as a host's own session, or as a token minted for the agent (claim everyspace_actor = 'agent')
async function as(user, fn, { agent = false } = {}) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false); select set_config('request.jwt.claims', '${JSON.stringify({ sub: user, role: 'authenticated', ...(agent ? { everyspace_actor: 'agent' } : {}) })}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`); }
}
const propose = (action, payload = {}, { space = room, key = null } = {}) => one('select public.agent_propose($1, $2, $3::jsonb, $4, $5::jsonb, $6) as r', [action, space, JSON.stringify(payload), `test ${action}`, '{}', key]).then((x) => x.r);
const proposal = (id) => one('select status, decided_by, result from public.agent_proposals where id = $1', [id]);
const events = async (id) => (await db.query('select actor, event from public.agent_audit_log where proposal_id = $1 order by id', [id])).rows.map((r) => `${r.actor}:${r.event}`);

before(async () => {
  ({ db, one } = await freshDb());
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"full_name":"Maya"}'), ($2, '{"full_name":"Sam"}')`, [MAYA, SAM]);
  const p = await one(`insert into public.properties (host_id, title, city) values ($1, 'Fictional house', 'Los Angeles') returning id`, [MAYA]);
  room = (await one(`insert into public.spaces (property_id, category, title) values ($1, 'private_room', 'Room') returning id`, [p.id])).id;
  const q = await one(`insert into public.properties (host_id, title) values ($1, 'Other host') returning id`, [SAM]);
  samRoom = (await one(`insert into public.spaces (property_id, category, title) values ($1, 'private_room', 'Room') returning id`, [q.id])).id;
  await db.query(`insert into public.channel_listings (space_id, channel, status, booking_mode) values ($1, 'vrbo', 'live', 'request')`, [room]);
  // the host's own nightly price ($100): price suggestions are measured against it (owner_screens migration)
  await db.query(`insert into public.pricing_rules (space_id, rule_type, unit, amount_cents) values ($1, 'base', 'night', 10000)`, [room]);
  hold = await as(MAYA, async () => (await one(`select public.place_hold($1, 'vrbo', '2030-02-01T08:00Z', '2030-02-03T08:00Z', true, null, 'Fictional guest') as id`, [room])).id);
});

test('off by default: nothing can be proposed until the host turns the manager on', async () => {
  await as(MAYA, async () => {
    await assert.rejects(propose('reply_draft', { text: 'hi' }), /AI manager is off/);
  });
  assert.equal((await one('select count(*)::int n from public.agent_proposals')).n, 0);
});

test('the agent cannot turn itself on, change a permission, approve or resume', async () => {
  await as(MAYA, async () => {
    await assert.rejects(one('select public.agent_set_enabled(true)'), /Only the host/);
    await assert.rejects(one(`select public.agent_set_permission('price_change', 'allowed', null, 50)`), /Only the host/);
    await assert.rejects(one('select public.agent_set_paused(false)'), /Only the host/);
  }, { agent: true });
  await as(MAYA, () => one('select public.agent_set_enabled(true)'));
  const id = await as(MAYA, async () => (await propose('send_message', { text: 'hello' })).id, { agent: true });
  await as(MAYA, async () => { await assert.rejects(one('select public.agent_decide($1, true)', [id]), /Only the host/); }, { agent: true });
  assert.equal((await proposal(id)).status, 'pending');
});

test('default "ask me": sending a message, changing a price, accepting a booking wait for the host', async () => {
  await as(MAYA, async () => {
    for (const [action, payload] of [['send_message', { text: 'x' }], ['price_change', { new_cents: 9500, starts_on: '2030-01-10', ends_on: '2030-01-11' }], ['accept_booking', { hold_id: hold }], ['cleaning_task', { title: 'Clean' }]]) {
      const r = await propose(action, payload);
      assert.equal(r.status, 'pending', action);
      const p = await proposal(r.id);
      assert.equal(p.result, null, `${action} did nothing yet`);
    }
  });
  assert.equal((await one(`select count(*)::int n from public.pricing_rules where rule_type = 'seasonal'`)).n, 0, 'no price was stored');
  assert.equal((await one('select count(*)::int n from public.maintenance_tasks')).n, 0, 'no task was added');
});

test('a rejected proposal never executes, and cannot be approved afterwards', async () => {
  await as(MAYA, async () => {
    const r = await propose('price_change', { change_pct: -10, new_cents: 9000, starts_on: '2030-01-01', ends_on: '2030-01-05' }, { key: 'reject-me' });
    assert.equal(await one('select public.agent_decide($1, false) as s', [r.id]).then((x) => x.s), 'rejected');
    await assert.rejects(one('select public.agent_decide($1, true)', [r.id]), /rejected and cannot be decided/);
    assert.deepEqual(await events(r.id), ['host:proposed', 'host:rejected']);
    // the same suggestion is not offered again
    assert.equal((await propose('price_change', { new_cents: 9000, starts_on: '2030-01-01', ends_on: '2030-01-05' }, { key: 'reject-me' })).status, 'duplicate');
  });
  assert.equal((await one(`select count(*)::int n from public.pricing_rules where rule_type = 'seasonal'`)).n, 0);
});

test('an unanswered proposal never executes: it expires', async () => {
  const id = await as(MAYA, async () => (await propose('price_change', { new_cents: 9700, starts_on: '2030-01-20', ends_on: '2030-01-21' })).id);
  await db.query(`update public.agent_proposals set expires_at = now() - interval '1 minute' where id = $1`, [id]);
  await as(MAYA, async () => {
    assert.equal((await one('select public.agent_decide($1, true) as s', [id])).s, 'expired', 'approving too late does nothing');
  });
  assert.equal((await proposal(id)).status, 'expired');
  assert.ok((await events(id)).includes('system:expired'));
  assert.equal((await one(`select count(*)::int n from public.pricing_rules where rule_type = 'seasonal'`)).n, 0);
});

test('approved by the host: a price change is stored (and says the sites must be changed by hand)', async () => {
  await as(MAYA, async () => {
    const r = await propose('price_change', { change_pct: -8, new_cents: 9200, unit: 'night', starts_on: '2030-03-01', ends_on: '2030-03-07' });
    assert.equal((await one('select public.agent_decide($1, true) as s', [r.id])).s, 'executed');
    const p = await proposal(r.id);
    assert.equal(p.decided_by, 'host'); assert.match(p.result.note, /Change it on each site too/);
    assert.deepEqual(await events(r.id), ['host:proposed', 'host:approved', 'host:executed']);
  });
  assert.equal((await one(`select amount_cents::int a from public.pricing_rules where space_id = $1 and rule_type = 'seasonal'`, [room])).a, 9200);
});

test('"never": a blocked action is recorded and cannot be approved', async () => {
  await as(MAYA, async () => {
    const r = await propose('spend_money', { amount_cents: 500 }); // spending defaults to never
    assert.equal(r.status, 'blocked');
    await assert.rejects(one('select public.agent_decide($1, true)', [r.id]), /blocked and cannot be decided/);
    assert.deepEqual(await events(r.id), ['host:proposed', 'system:blocked_by_permission']);
    await one(`select public.agent_set_permission('decline_booking', 'never')`);
    assert.equal((await propose('decline_booking', { hold_id: hold })).status, 'blocked');
  });
  assert.equal((await one('select status from public.booking_holds where id = $1', [hold])).status, 'holding', 'the request was not declined');
});

test('"allowed up to a limit": inside the limit it runs at once, over the limit it waits for the host', async () => {
  await as(MAYA, async () => {
    await one(`select public.agent_set_permission('price_change', 'allowed', null, 10)`);
    const small = await propose('price_change', { change_pct: -5, new_cents: 9500, starts_on: '2030-04-01', ends_on: '2030-04-02' });
    assert.equal(small.status, 'executed');
    assert.equal((await proposal(small.id)).decided_by, 'policy');
    assert.deepEqual(await events(small.id), ['host:proposed', 'system:approved_by_policy', 'system:executed']);
    const big = await propose('price_change', { new_cents: 7500, starts_on: '2030-04-03', ends_on: '2030-04-04' });
    assert.equal(big.status, 'pending');
    assert.ok((await events(big.id)).includes('system:over_limit_needs_approval'));
    // no hourly price of the host's to measure against: cannot be checked against the limit
    const none = await propose('price_change', { unit: 'hour', new_cents: 7500, starts_on: '2030-04-05', ends_on: '2030-04-05' });
    assert.equal(none.status, 'pending');
  });
});

test('spending: "allowed" needs a limit; even when allowed and approved, nothing is spent in this version', async () => {
  await as(MAYA, async () => {
    await assert.rejects(one(`select public.agent_set_permission('spend_money', 'allowed')`), /Set a limit/);
    await one(`select public.agent_set_permission('spend_money', 'allowed', 2000)`);
    const over = await propose('spend_money', { amount_cents: 5000 });
    assert.equal(over.status, 'pending');
    const under = await propose('spend_money', { amount_cents: 1500 });
    assert.equal(under.status, 'failed');
    assert.match((await proposal(under.id)).result.note, /cannot spend money/);
  });
});

test('sending a message: approved, but no channel exists, so it is recorded as not sent', async () => {
  await as(MAYA, async () => {
    const r = await propose('send_message', { text: 'Your check-in code is on the way.' });
    assert.equal((await one('select public.agent_decide($1, true) as s', [r.id])).s, 'failed');
    assert.equal((await proposal(r.id)).result.sent, false);
  });
});

test('accepting a booking: only when the guard has cleared the dates; otherwise nothing is accepted', async () => {
  await as(MAYA, async () => {
    const early = await propose('accept_booking', { hold_id: hold });
    assert.equal((await one('select public.agent_decide($1, true) as s', [early.id])).s, 'failed', 'the hold is not safe yet');
  });
  await one('select public.mark_hold_safe($1)', [hold]);
  await as(MAYA, async () => {
    const r = await propose('accept_booking', { hold_id: hold });
    assert.equal((await one('select public.agent_decide($1, true) as s', [r.id])).s, 'executed');
    assert.match((await proposal(r.id)).result.note, /Accept it on the site/);
  });
});

test('the pause: nothing executes, not even what is allowed or approved; resuming runs what was approved', async () => {
  await as(MAYA, () => one('select public.agent_set_paused(true)'), { agent: true }); // the agent may pause itself
  let id;
  await as(MAYA, async () => {
    const allowed = await propose('price_change', { change_pct: -2, new_cents: 9800, starts_on: '2030-05-01', ends_on: '2030-05-02' });
    assert.equal(allowed.status, 'approved', 'approved by policy but held by the pause');
    id = allowed.id;
    const r = await propose('cleaning_task', { title: 'Clean after the fictional stay', due_at: '2030-02-03T19:00:00Z' });
    assert.equal((await one('select public.agent_decide($1, true) as s', [r.id])).s, 'approved');
  });
  assert.equal((await one(`select count(*)::int n from public.pricing_rules where starts_on = '2030-05-01'`)).n, 0);
  assert.equal((await one('select count(*)::int n from public.maintenance_tasks')).n, 0);
  assert.ok((await events(id)).includes('system:not_executed_paused'));
  await as(MAYA, async () => {
    await one('select public.agent_set_paused(false)');
    assert.equal((await one('select public.agent_run_approved() as n')).n, 2);
  });
  assert.equal((await one(`select count(*)::int n from public.pricing_rules where starts_on = '2030-05-01'`)).n, 1);
  assert.equal((await one('select count(*)::int n from public.maintenance_tasks')).n, 1);
});

test('turning the manager off stops new proposals', async () => {
  await as(MAYA, async () => {
    await one('select public.agent_set_enabled(false)');
    await assert.rejects(propose('reply_draft', { text: 'x' }), /AI manager is off/);
    await one('select public.agent_set_enabled(true)');
  });
});

test('hosts are kept apart: no proposals on another host\'s space, no reading or deciding theirs', async () => {
  await as(SAM, () => one('select public.agent_set_enabled(true)'));
  await as(SAM, async () => {
    await assert.rejects(propose('price_change', { new_cents: 9900, starts_on: '2030-06-01', ends_on: '2030-06-02' }, { space: room }), /Space not found/);
    assert.equal((await one('select count(*)::int n from public.agent_proposals')).n, 0, 'Sam sees none of Maya\'s');
    assert.equal((await one('select count(*)::int n from public.agent_audit_log')).n, 1, 'only his own "manager on"');
    const mayas = (await db.query(`select id from public.agent_proposals limit 1`)).rows;
    assert.equal(mayas.length, 0);
  });
  const anyMaya = (await one(`select id from public.agent_proposals where host_id = $1 and status = 'pending' limit 1`, [MAYA])).id;
  await as(SAM, async () => { await assert.rejects(one('select public.agent_decide($1, true)', [anyMaya]), /not found/); });
  assert.equal((await proposal(anyMaya)).status, 'pending');
});

test('the audit log: read by its host, never changed or deleted by anyone signed in; no direct writes to the queue', async () => {
  await as(MAYA, async () => {
    assert.ok((await one('select count(*)::int n from public.agent_audit_log')).n > 10);
    await assert.rejects(db.query(`update public.agent_audit_log set event = 'x'`), /permission denied/);
    await assert.rejects(db.query(`delete from public.agent_audit_log`), /permission denied/);
    await assert.rejects(db.query(`insert into public.agent_audit_log (host_id, actor, event) values ($1, 'host', 'fake')`, [MAYA]), /permission denied/);
    await assert.rejects(db.query(`update public.agent_proposals set status = 'approved'`), /permission denied/);
    await assert.rejects(db.query(`insert into public.agent_permissions (host_id, action, level) values ($1, 'send_message', 'allowed')`, [MAYA]), /permission denied/);
    await assert.rejects(db.query(`select public.agent_execute(gen_random_uuid(), 'host')`), /permission denied/);
  });
  await assert.rejects(db.query(`update public.agent_audit_log set event = 'x'`), /cannot be changed/, 'not even the table owner can edit it');
  await db.exec(`set role anon`);
  await assert.rejects(db.query(`select public.agent_propose('reply_draft', null, '{}'::jsonb, 'x')`), /permission denied/);
  await db.exec('reset role');
});

test('deleting the host\'s account removes their manager records, audit log included', async () => {
  await db.query('delete from auth.users where id = $1', [SAM]);
  for (const t of ['agent_settings', 'agent_permissions', 'agent_proposals', 'agent_audit_log']) {
    assert.equal((await one(`select count(*)::int n from public.${t} where host_id = $1`, [SAM])).n, 0, t);
  }
  assert.ok((await one(`select count(*)::int n from public.agent_audit_log where host_id = $1`, [MAYA])).n > 0, 'the other host keeps theirs');
});

test('deleting an account also removes its personal organization and the records kept on it (regression)', async () => {
  const LEE = '33333333-3333-3333-3333-333333333333';
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"full_name":"Lee"}')`, [LEE]);
  const org = (await one(`select id from public.organizations where created_by = $1 and kind = 'personal'`, [LEE])).id;
  await db.query(`insert into public.expenses (org_id, category, amount_cents, incurred_on) values ($1, 'insurance', 100, '2030-01-01')`, [org]);
  await db.query('delete from auth.users where id = $1', [LEE]);
  assert.equal((await one('select count(*)::int n from public.organizations where id = $1', [org])).n, 0);
  assert.equal((await one('select count(*)::int n from public.expenses where org_id = $1', [org])).n, 0);
});
