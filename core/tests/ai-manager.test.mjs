import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposeActions, outcome, defaultLevel, ACTIONS } from '../ai-manager.js';

const now = '2030-06-10T18:00:00Z';
const spaces = [{ id: 's1', title: 'Garden room' }, { id: 's2', title: 'Backyard' }];

test('defaults: everything asks, spending is never', () => {
  for (const a of ACTIONS) assert.equal(outcome([], { action: a, payload: {} }), a === 'spend_money' ? 'blocked' : 'asks', a);
  assert.equal(defaultLevel('spend_money'), 'never');
});

test('permission paths: never blocks, ask asks, allowed runs only inside its limit', () => {
  assert.equal(outcome([{ action: 'send_message', level: 'never' }], { action: 'send_message' }), 'blocked');
  assert.equal(outcome([{ action: 'send_message', level: 'allowed' }], { action: 'send_message' }), 'runs');
  const price = [{ action: 'price_change', level: 'allowed', limit_pct: 10 }];
  assert.equal(outcome(price, { action: 'price_change', payload: { old_cents: 10000, new_cents: 9000 } }), 'runs');
  assert.equal(outcome(price, { action: 'price_change', payload: { old_cents: 10000, new_cents: 11500 } }), 'asks');
  assert.equal(outcome(price, { action: 'price_change', payload: {} }), 'asks', 'no current price cannot be checked');
  // review 4: the stated percentage is never trusted; $99 -> $89 is 10.1%, over a 10% limit
  assert.equal(outcome(price, { action: 'price_change', payload: { change_pct: -10, old_cents: 9900, new_cents: 8900 } }), 'asks');
  assert.equal(outcome(price, { action: 'price_change', payload: { change_pct: -10 } }), 'asks');
  const spend = [{ action: 'spend_money', level: 'allowed', limit_cents: 2000 }];
  assert.equal(outcome(spend, { action: 'spend_money', payload: { amount_cents: 2000 } }), 'runs');
  assert.equal(outcome(spend, { action: 'spend_money', payload: { amount_cents: 2001 } }), 'asks');
  assert.equal(outcome([{ action: 'spend_money', level: 'allowed' }], { action: 'spend_money', payload: { amount_cents: 1 } }), 'asks', 'no limit set');
});

test('an unanswered guest message gets a reply DRAFT; an answered one does not', () => {
  const out = proposeActions({ now, spaces, messages: [
    { id: 'm1', space_id: 's1', thread: 't1', direction: 'inbound', created_at: '2030-06-10T10:00:00Z' },
    { id: 'm2', space_id: 's2', thread: 't2', direction: 'inbound', created_at: '2030-06-10T09:00:00Z' },
    { id: 'm3', space_id: 's2', thread: 't2', direction: 'outbound', created_at: '2030-06-10T09:30:00Z' },
  ] });
  assert.deepEqual(out.map((p) => [p.action, p.key]), [['reply_draft', 'reply:m1']]);
  assert.match(out[0].payload.text, /Garden room/);
  assert.doesNotMatch(out[0].payload.text, /\$|\d/, 'no figures in free text');
});

test('requests: a cleared one is proposed for acceptance, a clashing one for declining, a plain hold waits', () => {
  const out = proposeActions({ now, spaces,
    reservations: [{ id: 'r1', space_id: 's1', channel: 'airbnb', starts_at: '2030-07-01T08:00Z', ends_at: '2030-07-04T08:00Z', status: 'confirmed', kind: 'booking' }],
    holds: [
      { id: 'h1', space_id: 's1', status: 'safe', starts_at: '2030-07-10T08:00Z', ends_at: '2030-07-12T08:00Z', expires_at: '2030-06-11T00:00Z' },
      { id: 'h2', space_id: 's1', status: 'holding', starts_at: '2030-07-03T08:00Z', ends_at: '2030-07-05T08:00Z', expires_at: '2030-06-11T00:00Z' },
      { id: 'h3', space_id: 's1', status: 'holding', starts_at: '2030-08-01T08:00Z', ends_at: '2030-08-02T08:00Z', expires_at: '2030-06-11T00:00Z' },
      { id: 'h4', space_id: 's1', status: 'safe', starts_at: '2030-09-01T08:00Z', ends_at: '2030-09-02T08:00Z', expires_at: '2030-06-10T17:00Z' },
    ] });
  assert.deepEqual(out.map((p) => p.key).sort(), ['accept:h1', 'decline:h2']);
});

test('back-to-back is not a clash; a cancelled booking or an import block does not clash', () => {
  const out = proposeActions({ now, spaces,
    reservations: [
      { id: 'r1', space_id: 's1', starts_at: '2030-07-01T08:00Z', ends_at: '2030-07-04T08:00Z', status: 'confirmed', kind: 'booking' },
      { id: 'r2', space_id: 's1', starts_at: '2030-07-04T08:00Z', ends_at: '2030-07-06T08:00Z', status: 'cancelled', kind: 'booking' },
    ],
    holds: [{ id: 'h1', space_id: 's1', status: 'safe', starts_at: '2030-07-04T08:00Z', ends_at: '2030-07-06T08:00Z', expires_at: '2030-06-11T00:00Z' }] });
  assert.deepEqual(out.map((p) => p.key), ['accept:h1']);
});

test('a turnover clean for each stay ending in the next 7 days, due at check-out', () => {
  const out = proposeActions({ now, spaces, reservations: [
    { id: 'r1', space_id: 's1', starts_at: '2030-06-08T23:00Z', ends_at: '2030-06-12T18:00Z', status: 'confirmed', kind: 'booking' },
    { id: 'r2', space_id: 's1', starts_at: '2030-06-20T23:00Z', ends_at: '2030-06-25T18:00Z', status: 'confirmed', kind: 'booking' },
    { id: 'r3', space_id: 's1', starts_at: '2030-06-01T23:00Z', ends_at: '2030-06-05T18:00Z', status: 'confirmed', kind: 'booking' },
  ] });
  assert.deepEqual(out.map((p) => [p.action, p.payload.due_at]), [['cleaning_task', '2030-06-12T18:00:00.000Z']]);
});

test('price: only with the host\'s own nightly price and at least 3 open nights; 10% off those nights only', () => {
  const prices = [{ space_id: 's1', unit: 'night', rule_type: 'base', amount_cents: 15000 }, { space_id: 's2', unit: 'hour', rule_type: 'base', amount_cents: 4000 }];
  const out = proposeActions({ now, spaces, prices });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].payload, { unit: 'night', change_pct: -10, old_cents: 15000, new_cents: 13500, starts_on: '2030-06-11', ends_on: '2030-06-17' });
  const busy = proposeActions({ now, spaces, prices, reservations: [{ id: 'r', space_id: 's1', starts_at: '2030-06-11T00:00Z', ends_at: '2030-06-16T00:00Z', status: 'confirmed', kind: 'booking' }] });
  assert.equal(busy.filter((p) => p.action === 'price_change').length, 0, 'only 2 open nights');
  assert.equal(proposeActions({ now, spaces }).length, 0, 'no price, no proposal');
});

test('the rules never propose sending a message or spending money', () => {
  const out = proposeActions({ now, spaces, messages: [{ id: 'm', space_id: 's1', direction: 'inbound', created_at: now }],
    prices: [{ space_id: 's1', unit: 'night', rule_type: 'base', amount_cents: 10000 }] });
  assert.ok(out.every((p) => !['send_message', 'spend_money'].includes(p.action)));
  assert.ok(out.every((p) => p.key && p.reason));
});
