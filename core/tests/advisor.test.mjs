import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advise } from '../advisor.js';

// 2026-11-25 is a Wednesday. 10:00 in Los Angeles (PST, UTC-8). First Friday on or after today: Nov 27.
const NOW = '2026-11-25T18:00:00Z';
const BIG = { maxItems: 100 };

function deepFreeze(o) { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; }

/** Local midnight (PST) of a YYYY-MM-DD in the winter weeks the tests use. */
const mid = (d) => `${d}T08:00:00Z`;
const day = (n) => new Date(Date.UTC(2026, 10, 25) + n * 86400000).toISOString().slice(0, 10); // day(0) = Nov 25

function base(extra = {}) {
  return {
    now: NOW,
    properties: [{ id: 'p1', title: 'Maple House', timezone: 'America/Los_Angeles' }],
    spaces: [{ id: 's1', property_id: 'p1', parent_space_id: null, category: 'private_room', title: 'Guest room', quantity: 1 }],
    listings: [{ id: 'l1', space_id: 's1', channel: 'airbnb', status: 'live', booking_mode: 'request' }],
    imports: [{ space_id: 's1', channel: 'airbnb', last_synced_at: '2026-11-25T17:00:00Z', last_status: 'ok', last_error: null }],
    feeds: [{ space_id: 's1', for_channel: 'airbnb', last_fetched_at: '2026-11-25T16:00:00Z' }],
    reservations: [],
    ...extra,
  };
}
const res = (space, from, to, kind = 'booking', channel = 'airbnb') => ({ space_id: space, channel, kind, status: 'confirmed', starts_at: mid(from), ends_at: mid(to), all_day: true });

/** Every call goes through here: checks title length, the no-dollar rule and that nothing is mutated. */
function run(input, opts = BIG) {
  const frozen = deepFreeze(structuredClone(input));
  const out = advise(frozen, opts);
  const money = (input.ideas ?? []).some((i) => i && Number.isFinite(i.lowCents) && Number.isFinite(i.highCents));
  const ids = new Set();
  for (const s of out) {
    assert.ok(s.title.length <= 70, `title too long: ${s.title}`);
    assert.ok(!ids.has(s.id), `duplicate id ${s.id}`); ids.add(s.id);
    assert.ok(!/!/.test(s.title + s.detail), 'no exclamation marks');
    assert.ok(!/will earn/i.test(s.title + s.detail));
    if (!money) assert.ok(!(s.title + s.detail).includes('$'), `unexpected $ in ${s.title} / ${s.detail}`);
  }
  return out;
}
const kinds = (out, k) => out.filter((s) => s.kind === k);
const gaps = (overrides) => kinds(run(base({ reservations: [res('s1', day(1), day(3)), res('s1', day(5), day(6))], ...overrides })), 'calendar-gap');

test('a short nightly gap uses exclusive checkout dates and ranks by the host’s draft gross', () => {
  const [gap] = gaps({
    drafts: { s1: { unit: 'night', price: '125.50' } },
    reservations: [res('s1', day(1), day(2)), res('s1', day(3), day(4)), res('s1', day(6), day(7))],
  });
  assert.equal(gap.facts.start, '2026-11-29T08:00:00.000Z');
  assert.equal(gap.facts.end, '2026-12-01T08:00:00.000Z');
  assert.equal(gap.facts.grossCents, 25100);
  assert.equal(gap.action.type, 'open-calendar');
  assert.equal(gap.action.month, '2026-11');
  assert.equal(gaps({})[0].facts.grossCents, null);
});

test('the planner reserves buffer at each end before applying the host’s minimum and costs', () => {
  const reservations = [res('s1', day(1), day(3)), res('s1', day(7), day(8))];
  const draft = { unit: 'night', price: '125.50', gapRules: { unit: 'night', minimum: '2', buffer: '1', fee: '10', cost: '40' } };
  const forRules = (updates) => gaps({ reservations, drafts: { s1: { ...draft, gapRules: { ...draft.gapRules, ...updates } } } });
  const [gap] = forRules({});
  assert.equal(gap.facts.start, new Date(mid(day(4))).toISOString());
  assert.equal(gap.facts.end, new Date(mid(day(6))).toISOString());
  assert.equal(gap.facts.duration, 2);
  assert.equal(gap.facts.grossCents, 25100);
  assert.equal(gap.facts.netCents, 18590);
  assert.equal(forRules({ minimum: '3' }).length, 0);
  assert.equal(forRules({ cost: '225.90' }).length, 0);
  assert.equal(forRules({ cost: '' })[0].facts.netCents, null);
  assert.equal(forRules({ cost: '0', fee: '0' })[0].facts.netCents, 25100);
});

test('the planner ranks known net values ahead of higher gross prices', () => {
  const original = base();
  const [space] = original.spaces;
  const input = {
    properties: [...original.properties, { ...original.properties[0], id: 'p2' }],
    spaces: [space, { ...space, id: 's2', property_id: 'p2' }],
    listings: [...original.listings, { ...original.listings[0], id: 'l2', space_id: 's2' }],
    imports: [...original.imports, { ...original.imports[0], space_id: 's2' }],
    reservations: ['s1', 's2'].flatMap((id) => [res(id, day(1), day(3)), res(id, day(5), day(6))]),
    drafts: {
      s1: { unit: 'night', price: '100', gapRules: { unit: 'night', fee: '0', cost: '0' } },
      s2: { unit: 'night', price: '150', gapRules: { unit: 'night', fee: '50', cost: '10' } },
    },
  };
  assert.deepEqual(gaps(input).map((gap) => [gap.spaceId, gap.facts.grossCents, gap.facts.netCents]), [['s1', 20000, 20000], ['s2', 30000, 14000]]);
});

test('calendar gaps require fresh successful imports for active listings at the place', () => {
  const original = base();
  const [connection] = original.imports;
  for (const state of [
    { imports: [] },
    { imports: [{ ...connection, last_status: 'error' }] },
    { imports: [{ ...connection, last_synced_at: '2026-11-25T14:59:59Z' }] },
    { imports: [{ ...connection, last_synced_at: '2026-11-25T19:00:00Z' }] },
    { calendarTruncated: true },
    { spaces: [...original.spaces, { id: 'pool', property_id: 'p1' }],
      listings: [...original.listings, { space_id: 'pool', status: 'pending', channel: 'swimply' }] },
  ]) assert.deepEqual(gaps(state), []);
});

test('active holds and blocks across a place suppress a gap, expired holds and cancellations do not', () => {
  const spaces = [...base().spaces, { id: 'pool', property_id: 'p1' }, { id: 'elsewhere', property_id: 'p2' }];
  const hold = { ...res('pool', day(3), day(4)), status: 'safe', expires_at: '2026-11-25T20:00:00Z' };
  assert.equal(gaps({ spaces, holds: [hold] }).length, 0);
  assert.equal(gaps({ spaces, holds: [{ ...hold, space_id: 'elsewhere' }] }).length, 1);
  assert.equal(gaps({ spaces, holds: [{ ...hold, expires_at: NOW }] }).length, 1);
  const anchors = [res('s1', day(1), day(3)), res('s1', day(5), day(6))];
  const block = res('pool', day(4), day(5), 'owner_block');
  assert.equal(gaps({ spaces, reservations: [...anchors, block] }).length, 0);
  assert.equal(gaps({ spaces, reservations: [...anchors, { ...block, status: 'cancelled' }] }).length, 1);
});

test('hourly gaps require timed bookings on the same local day and exclude timed blocks', () => {
  const timed = (start, end) => ({ space_id: 's1', kind: 'booking', all_day: false, starts_at: start, ends_at: end });
  const spaces = [{ ...base().spaces[0], category: 'pool' }];
  const first = timed('2026-11-27T20:00:00Z', '2026-11-27T22:00:00Z');
  const second = timed('2026-11-28T00:30:00Z', '2026-11-28T02:00:00Z');
  const [gap] = gaps({ spaces, reservations: [second, first], drafts: { s1: { unit: 'hour', price: 45 } } });
  assert.equal(gap.facts.duration, 2.5);
  assert.equal(gap.facts.grossCents, 11250);
  assert.equal(gap.facts.firstDay, '2026-11-27');
  const draft = { unit: 'hour', price: 45, gapRules: { unit: 'hour', minimum: '1.25', buffer: '0.5' } };
  const [withBuffer] = gaps({ reservations: [first, second], drafts: { s1: draft } });
  assert.equal(withBuffer.facts.start, '2026-11-27T22:30:00.000Z');
  assert.equal(withBuffer.facts.duration, 1.5);
  const block = { ...timed('2026-11-27T23:00:00Z', '2026-11-27T23:30:00Z'), kind: 'block' };
  assert.equal(gaps({ spaces, reservations: [first, second, block] }).length, 0);
  assert.equal(gaps({ spaces, reservations: [first, { ...second, all_day: true }] }).length, 0);
  assert.equal(gaps({ spaces, reservations: [first, second], drafts: { s1: { unit: 'month', price: 45 } } }).length, 0);
  assert.equal(gaps({ spaces: [{ ...spaces[0], quantity: 2 }], reservations: [first, second] }).length, 0);
});

test('a repeated clock hour is excluded from hourly gaps', () => {
  const now = '2026-10-31T18:00:00Z';
  const spaces = [{ ...base().spaces[0], category: 'pool' }];
  const imports = [{ ...base().imports[0], last_synced_at: now }];
  const reservations = [
    { ...res('s1', day(1), day(2)), all_day: false, starts_at: '2026-11-01T07:30:00Z', ends_at: '2026-11-01T08:30:00Z' },
    { ...res('s1', day(1), day(2)), all_day: false, starts_at: '2026-11-01T09:30:00Z', ends_at: '2026-11-01T10:30:00Z' },
  ];
  assert.deepEqual(gaps({ now, spaces, imports, reservations }), []);
});

test('empty or missing arrays give []', () => {
  assert.deepEqual(advise({ now: NOW }), []);
  assert.deepEqual(advise({ now: NOW, properties: [], spaces: [] }), []);
  assert.deepEqual(advise(undefined), []);
});

test('a fully set up space with a busy calendar gives nothing but calendar advice', () => {
  const out = run(base({ reservations: [res('s1', day(1), day(3)), res('s1', day(3), day(6))] }));
  assert.deepEqual(out.filter((s) => s.priority < 3), []);
});

test('sync-error', () => {
  const input = base({ imports: [{ space_id: 's1', channel: 'airbnb', last_synced_at: '2026-11-01T00:00:00Z', last_status: 'error', last_error: 'HTTP 404' }], siteNames: { airbnb: 'Airbnb' } });
  const out = run(input);
  const [s] = kinds(out, 'sync-error');
  assert.equal(s.priority, 1);
  assert.equal(s.title, 'Everyspace can\'t read Airbnb\'s calendar for “Guest room”.');
  assert.equal(s.action.type, 'connect-calendar');
  assert.equal(s.action.spaceId, 's1');
  assert.equal(kinds(out, 'stale-sync').length, 0, 'an error is not also reported as stale');
});

test('site name falls back to the channel key', () => {
  const out = run(base({ imports: [{ space_id: 's1', channel: 'airbnb', last_synced_at: null, last_status: 'error' }] }));
  assert.match(kinds(out, 'sync-error')[0].title, /airbnb's calendar/);
});

test('no-calendar', () => {
  const out = run(base({ imports: [] }));
  const [s] = kinds(out, 'no-calendar');
  assert.equal(s.priority, 1);
  assert.equal(s.action.type, 'connect-calendar');
  assert.equal(s.action.channel, 'airbnb');
  // a listing that is not live is not asked for a calendar
  assert.equal(kinds(run(base({ imports: [], listings: [{ id: 'l1', space_id: 's1', channel: 'airbnb', status: 'paused', booking_mode: 'request' }] })), 'no-calendar').length, 0);
  // pending counts as live
  assert.equal(kinds(run(base({ imports: [], listings: [{ id: 'l1', space_id: 's1', channel: 'airbnb', status: 'pending', booking_mode: 'request' }] })), 'no-calendar').length, 1);
});

test('feed-not-read', () => {
  const out = run(base({ feeds: [{ space_id: 's1', for_channel: 'vrbo', last_fetched_at: null }], siteNames: { vrbo: 'Vrbo' } }));
  const [s] = kinds(out, 'feed-not-read');
  assert.equal(s.priority, 2);
  assert.equal(s.title, 'Vrbo has not read Everyspace\'s link for “Guest room” yet.');
  assert.equal(kinds(run(base()), 'feed-not-read').length, 0);
});

test('stale-sync: 24 hours is fine, more than 24 hours is not', () => {
  const at = (iso) => base({ imports: [{ space_id: 's1', channel: 'airbnb', last_synced_at: iso, last_status: 'ok' }] });
  assert.equal(kinds(run(at('2026-11-24T18:00:00Z')), 'stale-sync').length, 0);
  const out = run(at('2026-11-24T17:59:00Z'));
  assert.equal(kinds(out, 'stale-sync').length, 1);
  assert.equal(kinds(out, 'stale-sync')[0].facts.hoursSinceSync, 24);
  assert.match(kinds(run(at('2026-11-20T00:00:00Z')), 'stale-sync')[0].detail, /5 days ago/);
  assert.equal(kinds(run(at('not a date')), 'stale-sync').length, 0);
});

test('no-site', () => {
  const out = run(base({ listings: [] }));
  const [s] = kinds(out, 'no-site');
  assert.equal(s.priority, 2);
  assert.equal(s.action.type, 'add-site');
  assert.equal(kinds(run(base()), 'no-site').length, 0);
});

test('no-space', () => {
  const out = run(base({ spaces: [], listings: [], imports: [], feeds: [] }));
  const [s] = kinds(out, 'no-space');
  assert.equal(s.placeId, 'p1');
  assert.equal(s.spaceId, null);
  assert.equal(s.action.type, 'add-space');
});

test('idea-not-added: matching, money, limit of 3 and order', () => {
  const ideas = [
    { placeId: 'p1', key: 'private_room', label: 'Private room', lowCents: 100000, highCents: 200000 }, // already a space
    { placeId: 'p1', key: 'pool', label: 'Pool', lowCents: 120000, highCents: 340050 },
    { placeId: 'p1', key: 'rv_parking', label: 'RV parking', lowCents: 50000, highCents: 90000 },
    { placeId: 'p1', key: 'mystery', label: 'Mystery', lowCents: null, highCents: null }, // never matches
    { placeId: 'p1', key: 'workspace', label: 'Workspace', highCents: 10000 }, // only one number
    { placeId: 'p1', key: 'adu', label: 'Backyard unit', lowCents: 1000000, highCents: 2500000 },
  ];
  const out = kinds(run(base({ ideas })), 'idea-not-added');
  assert.deepEqual(out.map((s) => s.facts.ideaKey), ['adu', 'pool', 'rv_parking']);
  assert.equal(out[0].title, 'Add “Backyard unit” at Maple House');
  assert.equal(out[0].detail.startsWith('Your estimate put it at about $10,000 to $25,000 a year.'), true);
  assert.match(out[1].detail, /\$1,200 to \$3,401 a year/);
  assert.equal(out[0].action.type, 'create-listing');
  assert.equal(out[0].action.ideaKey, 'adu');
  // without both numbers, no money
  const solo = kinds(run(base({ ideas: [ideas[3], ideas[4]] })), 'idea-not-added');
  assert.equal(solo.length, 2);
  assert.ok(solo.every((s) => !s.detail.includes('$')));
});

test('idea-not-added: a space with the mapped category satisfies the idea', () => {
  const sp = (id, category) => ({ id, property_id: 'p1', parent_space_id: null, category, title: id, quantity: 1 });
  const ideas = [
    { placeId: 'p1', key: 'yard_campsite', label: 'Campsite' },
    { placeId: 'p1', key: 'lot_parking', label: 'Lot parking' },
    { placeId: 'p1', key: 'basement_storage', label: 'Basement' },
    { placeId: 'p1', key: 'workspace', label: 'Workspace' },
  ];
  const input = base({ spaces: [sp('a', 'backyard'), sp('b', 'parking_spot'), sp('c', 'storage')], listings: [], imports: [], feeds: [], ideas });
  assert.deepEqual(kinds(run(input), 'idea-not-added').map((s) => s.facts.ideaKey), ['workspace']);
  // a space in another place does not count
  const other = base({ properties: [{ id: 'p1', title: 'A', timezone: 'UTC' }, { id: 'p2', title: 'B', timezone: 'UTC' }], spaces: [{ ...sp('a', 'backyard'), property_id: 'p2' }], listings: [], imports: [], feeds: [], ideas: [ideas[0]] });
  assert.equal(kinds(run(other), 'idea-not-added').length, 1);
});

test('open-weekend: nearest open weekend and how many of 4', () => {
  // four booked nights Mon-Thu so the calendar is not "mostly open"; every weekend is open
  const quiet = base({ reservations: [res('s1', day(5), day(9))] });
  const [s] = kinds(run(quiet), 'open-weekend');
  assert.equal(s.priority, 3);
  assert.equal(s.title, '“Guest room” is open the weekend of Nov 27–29');
  assert.match(s.detail, /open 4 of the next 4 weekends/);
  // a Friday night booking closes the first weekend
  const fri = base({ reservations: [res('s1', day(5), day(9)), res('s1', day(2), day(3))] });
  const o = kinds(run(fri), 'open-weekend')[0];
  assert.equal(o.title, '“Guest room” is open the weekend of Dec 4–6');
  assert.match(o.detail, /open 3 of the next 4 weekends/);
  // a Saturday-only owner block closes it too
  const sat = base({ reservations: [res('s1', day(5), day(9)), res('s1', day(3), day(4), 'owner_block')] });
  assert.match(kinds(run(sat), 'open-weekend')[0].title, /Dec 4–6/);
});

test('open-weekend: month crossing and starting on a Friday', () => {
  const input = { ...base({ now: '2026-10-30T19:00:00Z', reservations: [{ space_id: 's1', kind: 'booking', starts_at: '2026-11-03T08:00:00Z', ends_at: '2026-11-07T08:00:00Z', all_day: true }] }) };
  assert.equal(kinds(run(input), 'open-weekend')[0].title, '“Guest room” is open the weekend of Oct 30–Nov 1');
});

test('open-weekend: no advice when every weekend is closed, and none for mostly-open', () => {
  const closed = base({ reservations: [res('s1', day(2), day(4)), res('s1', day(9), day(11)), res('s1', day(16), day(18)), res('s1', day(23), day(25)), res('s1', day(4), day(8))] });
  assert.equal(kinds(run(closed), 'open-weekend').length, 0);
  const empty = run(base());
  assert.equal(kinds(empty, 'open-weekend').length, 0);
  assert.equal(kinds(empty, 'mostly-open').length, 1);
});

test('open-weekend and the calendar kinds need a live listing and an ok import', () => {
  const quiet = [res('s1', day(5), day(9))];
  assert.equal(kinds(run(base({ reservations: quiet, imports: [{ space_id: 's1', channel: 'airbnb', last_synced_at: NOW, last_status: 'error' }] })), 'open-weekend').length, 0);
  assert.equal(kinds(run(base({ reservations: quiet, listings: [] })), 'open-weekend').length, 0);
  assert.equal(kinds(run(base({ reservations: quiet, imports: [] })), 'open-weekend').length, 0);
  assert.equal(kinds(run(base({ imports: [{ space_id: 's1', channel: 'airbnb', last_synced_at: NOW, last_status: 'error' }] })), 'mostly-open').length, 0);
});

test('mostly-booked: 23 nights no, 24 nights yes', () => {
  // Nov 25 through Dec 24 are the next 30 nights; booking from today for n nights
  const nights = (n) => base({ reservations: [res('s1', day(0), day(n))] });
  assert.equal(kinds(run(nights(23)), 'mostly-booked').length, 0);
  const [s] = kinds(run(nights(24)), 'mostly-booked');
  assert.equal(s.title, '“Guest room” is booked 24 of the next 30 nights.');
  assert.match(s.detail, /room to charge more\. Everyspace has no price data for your area, so try a small change and watch\.$/);
  assert.equal(s.facts.bookedNights, 24);
  assert.equal(kinds(run(nights(30)), 'mostly-booked')[0].title, '“Guest room” is booked 30 of the next 30 nights.');
});

test('mostly-booked ignores owner blocks and site blocks', () => {
  const out = run(base({ reservations: [res('s1', day(0), day(26), 'owner_block'), res('s1', day(0), day(26), 'block')] }));
  assert.equal(kinds(out, 'mostly-booked').length, 0);
});

test('mostly-open: 3 booked nights yes, 4 no', () => {
  const [s] = kinds(run(base({ reservations: [res('s1', day(5), day(8))] })), 'mostly-open');
  assert.equal(s.title, '“Guest room” has 3 booked nights in the next 30.');
  assert.equal(s.detail, 'Check that the dates are open on every site it is listed on.');
  assert.equal(kinds(run(base({ reservations: [res('s1', day(5), day(9))] })), 'mostly-open').length, 0);
  assert.equal(kinds(run(base({ reservations: [res('s1', day(5), day(6))] })), 'mostly-open')[0].title, '“Guest room” has 1 booked night in the next 30.');
});

test('busy-day: 7 vs 8 bookings and 39% vs 40%', () => {
  // Fridays: Nov 27, Dec 4, ... all stay-ins start on the dates given
  const fri = (i) => day(2 + 7 * i); // Fridays from Nov 27
  const other = (i) => day(3 + 7 * i + (i % 5)); // Sat..Wed spread
  const make = (nFri, others) => {
    const rs = [];
    for (let i = 0; i < nFri; i++) rs.push(res('s1', fri(i), day(2 + 7 * i + 1)));
    others.forEach((o) => rs.push(res('s1', o, `${new Date(Date.parse(`${o}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)}`)));
    return base({ reservations: rs });
  };
  // 7 bookings: 5 Fridays is not enough bookings
  assert.equal(kinds(run(make(5, [day(3), day(4)])), 'busy-day').length, 0);
  // 8 bookings, 4 on Fridays = 50%
  const [s] = kinds(run(make(4, [day(3), day(4), day(5), day(6)])), 'busy-day');
  assert.equal(s.title, '4 of your 8 bookings of “Guest room” start on a Friday.');
  assert.equal(s.facts.weekday, 'Friday');
  // 10 bookings, 4 Fridays = 40% yes
  const forty = [day(3), day(4), day(5), day(6), day(10), day(11)];
  assert.equal(kinds(run(make(4, forty)), 'busy-day').length, 1);
  // 13 bookings, 5 Fridays = 38% no (the others are spread, at most 2 per weekday)
  const spread = [day(3), day(10), day(4), day(11), day(5), day(12), day(6), day(13)];
  assert.equal(kinds(run(make(5, spread)), 'busy-day').length, 0);
  // 13 bookings with 6 Fridays = 46% yes
  const spread7 = [day(3), day(10), day(4), day(11), day(5), day(12), day(6)];
  assert.equal(kinds(run(make(6, spread7)), 'busy-day').length, 1);
  // other kinds of rows do not count
  const blocks = base({ reservations: Array.from({ length: 9 }, (_, i) => res('s1', day(2 + 7 * i), day(3 + 7 * i), 'block')) });
  assert.equal(kinds(run(blocks), 'busy-day').length, 0);
});

test('busy-day uses the property time zone: Friday in Los Angeles, Saturday in UTC', () => {
  // 19:00 PST on a Friday is 03:00 UTC on the Saturday
  const fridayEvening = (i) => ({ space_id: 's1', kind: 'booking', starts_at: new Date(Date.UTC(2026, 11, 5 + 7 * i, 3)).toISOString(), ends_at: new Date(Date.UTC(2026, 11, 5 + 7 * i, 5)).toISOString(), all_day: false });
  const weekdays = [1, 2, 3, 6].map((d) => ({ space_id: 's1', kind: 'booking', starts_at: new Date(Date.UTC(2026, 10, 30 + d, 20)).toISOString(), ends_at: new Date(Date.UTC(2026, 10, 30 + d, 22)).toISOString(), all_day: false }));
  const input = base({ reservations: [...[0, 1, 2, 3, 4].map(fridayEvening), ...weekdays] });
  const [s] = kinds(run(input), 'busy-day');
  assert.equal(s.title, '5 of your 9 bookings of “Guest room” start on a Friday.');
  // the same data in UTC is Saturday evening
  const utc = base({ properties: [{ id: 'p1', title: 'Maple House', timezone: 'UTC' }], reservations: input.reservations });
  assert.match(kinds(run(utc), 'busy-day')[0].title, /start on a Saturday/);
});

test('an invalid time zone falls back to Los Angeles', () => {
  const a = run(base({ reservations: [res('s1', day(5), day(9))] }));
  const b = run(base({ properties: [{ id: 'p1', title: 'Maple House', timezone: 'Mars/Olympus' }], reservations: [res('s1', day(5), day(9))] }));
  assert.deepEqual(a, b);
});

test('parent and child spaces block each other', () => {
  const spaces = [
    { id: 'home', property_id: 'p1', parent_space_id: null, category: 'entire_home', title: 'Whole home', quantity: 1 },
    { id: 'room', property_id: 'p1', parent_space_id: 'home', category: 'private_room', title: 'Guest room', quantity: 1 },
    { id: 'other', property_id: 'p1', parent_space_id: 'home', category: 'private_room', title: 'Den', quantity: 1 },
  ];
  const listings = [{ id: 'l', space_id: 'room', channel: 'airbnb', status: 'live', booking_mode: 'request' }];
  const imports = [{ space_id: 'room', channel: 'airbnb', last_synced_at: NOW, last_status: 'ok' }];
  const feeds = [{ space_id: 'room', for_channel: 'airbnb', last_fetched_at: NOW }];
  // the whole home is booked for 24 nights: the room is mostly booked
  const out = run(base({ spaces, listings, imports, feeds, reservations: [res('home', day(0), day(24))] }));
  assert.equal(kinds(out, 'mostly-booked').filter((s) => s.spaceId === 'room').length, 1);
  // the reverse: the room is booked and the whole home is listed
  const rev = run(base({
    spaces, feeds: [], imports: [{ space_id: 'home', channel: 'airbnb', last_synced_at: NOW, last_status: 'ok' }],
    listings: [{ id: 'l', space_id: 'home', channel: 'airbnb', status: 'live', booking_mode: 'request' }],
    reservations: [res('room', day(0), day(25))],
  }));
  assert.equal(kinds(rev, 'mostly-booked').filter((s) => s.spaceId === 'home').length, 1);
  // a sibling does not block
  const sib = run(base({ spaces, listings, imports, feeds, reservations: [res('other', day(0), day(25))] }));
  assert.equal(kinds(sib, 'mostly-booked').length, 0);
});

test('quantity: booked only when that many reservations overlap', () => {
  const spaces = [{ id: 's1', property_id: 'p1', parent_space_id: null, category: 'parking_spot', title: 'Parking', quantity: 2 }];
  const one = base({ spaces, reservations: [res('s1', day(0), day(30))] });
  assert.equal(kinds(run(one), 'mostly-booked').length, 0);
  assert.equal(kinds(run(one), 'mostly-open')[0].facts.bookedNights, 0);
  const two = base({ spaces, reservations: [res('s1', day(0), day(30)), res('s1', day(0), day(30), 'booking', 'vrbo')] });
  assert.equal(kinds(run(two), 'mostly-booked').length, 1);
  // with one of two taken, the weekends are still open
  const oneWeek = base({ spaces, reservations: [res('s1', day(0), day(30)), res('s1', day(5), day(9))] });
  assert.equal(kinds(run(oneWeek), 'open-weekend')[0].title, '“Parking” has no bookings the weekend of Nov 27–29');
});

test('sorting, maxItems and unique ids', () => {
  const input = base({
    listings: [], imports: [{ space_id: 's1', channel: 'airbnb', last_synced_at: null, last_status: 'error' }],
    feeds: [{ space_id: 's1', for_channel: 'airbnb', last_fetched_at: null }],
    ideas: [{ placeId: 'p1', key: 'pool', label: 'Pool', lowCents: 1, highCents: 2 }],
  });
  const all = run(input);
  assert.deepEqual(all.map((s) => s.kind), ['sync-error', 'feed-not-read', 'no-site', 'idea-not-added']);
  assert.equal(run(input, { maxItems: 2 }).length, 2);
  assert.equal(run(input, { maxItems: 0 }).length, 0);
  assert.equal(advise(input).length, all.length, 'default maxItems is 8');
  const many = base({ spaces: Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, property_id: 'p1', parent_space_id: null, category: 'storage', title: `Space ${i}`, quantity: 1 })), listings: [], imports: [], feeds: [] });
  assert.equal(advise(many).length, 8);
  assert.equal(advise(many, { maxItems: 3 }).length, 3);
  assert.equal(new Set(run(many).map((s) => s.id)).size, 12);
});

test('horizonDays changes the window', () => {
  const [s] = kinds(run(base({ reservations: [res('s1', day(0), day(10))] }), { maxItems: 50, horizonDays: 10 }), 'mostly-booked');
  assert.equal(s.title, '“Guest room” is booked 10 of the next 10 nights.');
});

test('bad rows are skipped and never throw', () => {
  const input = base({
    reservations: [
      { space_id: 's1', kind: 'booking', starts_at: 'garbage', ends_at: null },
      { space_id: 's1', kind: 'booking', starts_at: '2026-12-02T00:00:00Z', ends_at: '2026-12-01T00:00:00Z' },
      null,
      { kind: 'booking' },
    ],
    imports: [{ space_id: 's1', channel: 'airbnb', last_synced_at: 'nope', last_status: 'ok' }, null],
    ideas: [null, { placeId: 'nope', key: 'pool', label: 'Pool' }, { placeId: 'p1' }],
  });
  assert.doesNotThrow(() => run(input));
  assert.deepEqual(advise({ now: 'garbage', properties: [{ id: 'p', title: 'x' }] }), []);
});

test('long names are shortened so titles stay within 70 characters', () => {
  const long = 'A very long name for a guest room that keeps going and going and going until it is silly';
  const input = base({
    spaces: [{ id: 's1', property_id: 'p1', parent_space_id: null, category: 'private_room', title: long, quantity: 1 }],
    imports: [{ space_id: 's1', channel: 'airbnb', last_synced_at: null, last_status: 'error' }],
    feeds: [{ space_id: 's1', for_channel: 'airbnb', last_fetched_at: null }],
    siteNames: { airbnb: 'Airbnb' },
  });
  const out = run(input);
  assert.ok(out.length >= 2);
  assert.ok(out.every((s) => s.title.length <= 70));
});

test('determinism and no mutation', () => {
  const input = deepFreeze(base({
    reservations: [res('s1', day(5), day(9)), res('s1', day(2), day(3))],
    ideas: [{ placeId: 'p1', key: 'pool', label: 'Pool', lowCents: 100000, highCents: 300000 }],
    feeds: [{ space_id: 's1', for_channel: 'vrbo', last_fetched_at: null }],
  }));
  const a = advise(input, BIG), b = advise(input, BIG);
  assert.deepEqual(a, b);
  assert.ok(a.length >= 3);
});

test('no $ appears unless an idea carried both numbers', () => {
  const noMoney = run(base({ ideas: [{ placeId: 'p1', key: 'pool', label: 'Pool', lowCents: 5, highCents: null }], reservations: [res('s1', day(5), day(9))] }));
  assert.ok(noMoney.every((s) => !(s.title + s.detail + JSON.stringify(s.facts)).includes('$')));
});

// ---- spaces rented by the hour or day (a pool, a yard, parking): the calendar shows a day has a booking, not how much of it
test('a space not rented by the night is worded in days, and its weekend is Saturday and Sunday', () => {
  const now = '2026-12-01T18:00:00Z'; // Tuesday; the first Friday is Dec 4
  const base = {
    now, properties: [{ id: 'p1', title: 'Maple House', timezone: 'America/Los_Angeles' }],
    spaces: [{ id: 'pool', property_id: 'p1', parent_space_id: null, category: 'pool', title: 'Pool', quantity: 1 }],
    listings: [{ id: 'l1', space_id: 'pool', channel: 'swimply', status: 'live', booking_mode: 'request' }],
    imports: [{ space_id: 'pool', channel: 'swimply', last_synced_at: '2026-12-01T17:30:00Z', last_status: 'ok', last_error: null }],
    feeds: [],
  };
  const hours = (day, from, to) => ({ space_id: 'pool', channel: 'swimply', kind: 'booking', status: 'confirmed', starts_at: `2026-12-${day}T${from}:00:00Z`, ends_at: `2026-12-${day}T${to}:00:00Z`, all_day: false });
  // two hours on each of five days, including Friday Dec 4 (so that weekend's Saturday and Sunday are still free)
  const some = advise({ ...base, reservations: ['04', '08', '09', '10', '15'].map((d) => hours(d, 20, 22)) });
  const weekend = some.find((x) => x.kind === 'open-weekend');
  assert.equal(weekend.title, '“Pool” has no bookings the weekend of Dec 4–6');
  assert.match(weekend.detail, /^It has no bookings on 4 of the next 4 weekends, counting Saturday and Sunday\.$/);
  // a Saturday booking takes that weekend away for a pool
  const sat = advise({ ...base, reservations: ['05', '08', '09', '10', '15'].map((d) => hours(d, 20, 22)) }).find((x) => x.kind === 'open-weekend');
  assert.equal(sat.title, '“Pool” has no bookings the weekend of Dec 11–13');
  // few days with a booking: said in days, never "nights"
  const quiet = advise({ ...base, reservations: [hours('08', 20, 22)] }).find((x) => x.kind === 'mostly-open');
  assert.equal(quiet.title, '“Pool” has a booking on 1 of the next 30 days.');
  // a booking on most days: no hint about price, because hours are not known
  const busy = advise({ ...base, reservations: Array.from({ length: 26 }, (_, i) => hours(String(i + 2).padStart(2, '0'), 20, 22)) }).find((x) => x.kind === 'mostly-booked');
  assert.equal(busy.title, '“Pool” has a booking on 26 of the next 30 days.');
  assert.doesNotMatch(busy.detail, /charge|price/);
  for (const list of [some, [quiet], [busy]]) for (const x of list) assert.doesNotMatch(`${x.title} ${x.detail}`, /night/);
});

test('an idea with no matching kind of space counts as added once a space at that place carries its name', () => {
  const base = { now: '2026-12-01T18:00:00Z', properties: [{ id: 'p1', title: 'Maple House', timezone: 'America/Los_Angeles' }, { id: 'p2', title: 'Elm', timezone: 'America/Los_Angeles' }],
    listings: [], imports: [], feeds: [], reservations: [], ideas: [{ placeId: 'p1', key: 'garden_plot', label: 'Garden bed space', lowCents: 11500, highCents: 32200 }] };
  const has = (spaces) => advise({ ...base, spaces }).some((x) => x.kind === 'idea-not-added');
  assert.equal(has([]), true);
  assert.equal(has([{ id: 's1', property_id: 'p1', parent_space_id: null, category: 'other', title: ' garden bed SPACE ', quantity: 1 }]), false, 'same name, any case');
  assert.equal(has([{ id: 's1', property_id: 'p2', parent_space_id: null, category: 'other', title: 'Garden bed space', quantity: 1 }]), true, 'a space at another place does not count');
  assert.equal(has([{ id: 's1', property_id: 'p1', parent_space_id: null, category: 'other', title: 'Kayaks', quantity: 1 }]), true);
});
