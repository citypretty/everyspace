import test from 'node:test';
import assert from 'node:assert/strict';
import { RULES, findConflicts, makeSite } from '../spatial/conflicts.js';
import { editDimensions } from '../spatial/edits.js';
import { proj, sampleBookings, sampleLot } from '../../lab/spaces3d/sample-lot.js';

const lot = sampleLot();
const run = (rule, ids, bookings = [], objects = lot) => RULES[rule](makeSite(objects, ids, bookings));
const relink = (id, relations) => lot.map((o) => (o.id === id ? { ...o, relations } : o));

test('nothing ticked, or one quiet part, gives no clash', () => {
  assert.deepEqual(findConflicts(lot, []), []);
  assert.deepEqual(findConflicts(lot, ['garage']), []);
  assert.deepEqual(findConflicts([], []), []);
});

test('shared entrance', () => {
  const [c] = run('shared_entrance', ['house', 'adu']);
  assert.deepEqual(c.objects, ['house', 'adu', 'gate']);
  assert.match(c.text, /House and ADU all come in by the Entrance gate/);
  assert.deepEqual(run('shared_entrance', ['house', 'garage']), []); // the garage has its own way in
});

test('shared amenity: two users, or rented out while in use', () => {
  assert.match(run('shared_amenity', ['house', 'adu'])[0].text, /would all use the Pool/);
  assert.match(run('shared_amenity', ['house', 'pool'])[0].text, /You rent out the Pool, but guests of House use it too/);
  assert.deepEqual(run('shared_amenity', ['house']), []);
  assert.deepEqual(run('shared_amenity', ['pool', 'garage']), []);
});

test('parking: too few spots, a rented spot is not free, a blocked driveway', () => {
  assert.deepEqual(run('parking', ['house']), []); // 2 cars, 2 spots
  assert.match(run('parking', ['house', 'adu'])[0].text, /about 3 parking spots\. You have 2 free/);
  assert.match(run('parking', ['adu', 'driveway'])[0].text, /about 1 parking spot\. You have 0 free/);
  const blocked = (ids) => run('parking', ids).filter((c) => c.title === 'Blocked driveway');
  assert.match(blocked(['garage', 'spot_1'])[0].text, /Parking spot 1 blocks the way to the Garage/);
  assert.equal(blocked(['garage', 'house']).length, 1); // the second car has only the blocking spot
  assert.equal(blocked(['garage', 'adu']).length, 0); // one car fits on spot 2
});

test('privacy: recorded view, or very close', () => {
  assert.match(run('privacy', ['house', 'pool'])[0].text, /House looks onto the Pool/);
  assert.match(run('privacy', ['adu', 'yard'])[0].text, /ADU is about 2 ft from the Yard/);
  assert.deepEqual(run('privacy', ['adu', 'pool']), []);
  assert.deepEqual(run('privacy', ['garage', 'yard']), []);
});

test('two bookings at once on ground that overlaps', () => {
  const b = sampleBookings();
  assert.match(run('double_booking', ['yard', 'event_area'], b)[0].text, /share ground and are both booked/);
  assert.deepEqual(run('double_booking', ['yard'], b), []); // the other part is not ticked
  const at = (object_id, start, end) => ({ id: start + object_id, object_id, start: `2027-05-01T${start}`, end: `2027-05-01T${end}` });
  assert.match(run('double_booking', ['adu'], [at('adu', '10:00', '12:00'), at('adu', '11:00', '13:00')])[0].text, /ADU is booked twice/);
  assert.deepEqual(run('double_booking', ['adu'], [at('adu', '10:00', '12:00'), at('adu', '12:00', '13:00')]), []); // back to back
  assert.deepEqual(run('double_booking', ['adu', 'pool'], [at('adu', '10:00', '12:00'), at('pool', '10:00', '12:00')]), []);
});

test('access limits: only through another rented part', () => {
  const [c] = run('access', ['yard', 'shed']);
  assert.deepEqual(c.objects, ['shed', 'yard']);
  assert.match(c.text, /only reach the Storage shed through the Yard/);
  assert.deepEqual(run('access', ['shed']), []);
  assert.deepEqual(run('access', ['yard', 'event_area']), []); // same ground: the overlap rule says it
  const two = relink('shed', [{ type: 'access_via', target: 'yard' }, { type: 'access_via', target: 'driveway' }]);
  assert.deepEqual(run('access', ['yard', 'shed'], [], two), []); // a second way in is open
  assert.deepEqual(run('access', ['yard', 'driveway', 'shed'], [], two)[0].objects, ['shed', 'driveway', 'yard']); // lot order
  assert.equal(run('access', ['shed'], [], relink('shed', []))[0].level, 'check');
});

test('overlapping areas: two rentals on one ground, and sizes that do not fit', () => {
  assert.match(run('overlap', ['yard', 'event_area'])[0].text, /cover the same ground \(about 452 sq ft\)/);
  assert.deepEqual(run('overlap', ['yard', 'pool']), []);
  const wide = lot.map((o) => (o.id === 'adu' ? editDimensions(o, { width_m: 12 }, 'T', proj) : o));
  const [c] = run('overlap', ['adu'], [], wide);
  assert.equal(c.level, 'check');
  assert.match(c.text, /ADU and the Yard overlap/);
});

test('an imagined part is called imagined in every sentence, and conflicts come before checks', () => {
  const all = findConflicts(lot, lot.filter((o) => o.keys.rentable).map((o) => o.id), sampleBookings());
  assert.deepEqual(new Set(all.map((c) => c.rule)), new Set(Object.keys(RULES)));
  for (const c of all) {
    assert.ok(!/(Event area|EV charger)(?! \(imagined\))/.test(c.title + c.text), c.text);
    assert.ok(!/undefined|NaN/.test(c.title + c.text), c.text);
  }
  const levels = all.map((c) => c.level);
  assert.deepEqual(levels, [...levels].sort().reverse());
});
