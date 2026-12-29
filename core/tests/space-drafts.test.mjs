// From "Your spaces" to draft listings (core/space-drafts.js, core/draft-details.js), on the invented example homes of spaces-recorded.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSpaces } from '../spaces.js';
import { encodePicks, readPicks, draftsFrom, MAX_PICKS_CHARS } from '../space-drafts.js';
import { alreadyThere, detailsFrom, DRAFT_NOTE, keepOrigin, priceNote, rivalThere, savedPlace } from '../draft-details.js';
import { ownerConfirmed } from '../provenance.js';

const { _credit, ...R } = JSON.parse(readFileSync(new URL('./fixtures/spaces-recorded.json', import.meta.url), 'utf8'));
/** The estimator's card, its link text, and what the Host Console drafts from its own lookup of the same home. */
function carry(k, { answers = {}, change = {}, city = R[k].city, rents = R[k].rents, liveHere = null, hostChange = {} } = {}) {
  const attributes = { ...R[k].attributes, ...change }, geometry = R[k].geometry;
  const card = buildSpaces({ profile: { attributes }, geometry, rents: R[k].rents, city, answers });
  const text = encodePicks(card, answers, { attributes }), picks = readPicks(text);
  return { card, text, drafts: draftsFrom({ profile: { attributes: { ...R[k].attributes, ...hostChange } }, geometry, rents, city, picks, liveHere }) };
}
const by = (ds, id) => ds.find((d) => d.space === id);
const total = (ds) => ds.reduce((t, d) => t + d.price * d.quantity, 0);

test('each picked space becomes one draft with its kind, name, size and the same money as the card', () => {
  const { card, drafts } = carry('house');
  assert.deepEqual(drafts.map((d) => [d.space, d.type, d.title, d.quantity]), [['rooms', 'private_room', 'Spare bedroom', 2], ['garage', 'garage', 'Back building', 1]]);
  assert.equal(by(drafts, 'rooms').price, Math.round(4000 / 3), 'the price of one room, not of both');
  assert.equal(by(drafts, 'garage').sqft, card.spaces.find((s) => s.id === 'garage').sqft); assert.ok(by(drafts, 'garage').sqft > 0);
  assert.equal(by(drafts, 'rooms').sqft, null, 'no record gives the size of a room');
  assert.match(by(drafts, 'garage').mark, /inferred/);
  for (const k of Object.keys(R)) {
    const c = carry(k);
    assert.equal(total(c.drafts), c.card.best.total, k);
    for (const d of c.drafts) assert.ok(d.price > 0 && d.sources.length && d.sources.every((s) => s.text && /^https:/.test(s.url)), `${k} ${d.space}`);
  }
});

test('the link names spaces and the owner\'s answers, never a figure, and is read strictly', () => {
  const { text, card } = carry('house', { answers: { liveHere: true, bedrooms: 4 } });
  assert.deepEqual(JSON.parse(text), { v: 1, picks: { rooms: 'lease', garage: 'storage' }, said: { liveHere: true, bedrooms: 4 }, owner: {} });
  for (const u of Object.values(card.best.picks)) assert.ok(!text.includes(String(u.monthly)));
  for (const bad of ['', null, 'x', '{}', '[]', '{"v":2,"picks":{"garage":"storage"}}', '{"v":1,"picks":{"garage":"nightly","yard":"events","__proto__":"lease"}}', `{"v":1,"picks":{"garage":"storage"},"x":"${'a'.repeat(MAX_PICKS_CHARS)}"}`]) assert.equal(readPicks(bad), null, String(bad).slice(0, 40));
  assert.deepEqual(readPicks('{"v":1,"picks":{"garage":"storage"},"said":{"bedrooms":1e9,"garage":"yes","price":1,"backBuilding":"x"},"owner":{"adu_area_sqft":-1,"rent":9}}'), { picks: { garage: 'storage' }, said: {}, owner: {} });
});

test('a space with no price is left out, never drafted with a made-up one', () => {
  const { card, text, drafts } = carry('house', { answers: { pool: true } });
  assert.ok(card.best.unpriced.includes('pool') && card.best.unpriced.includes('backyard'));
  assert.ok(!/pool"?:"hourly|yard/.test(text));
  assert.deepEqual(drafts.map((d) => d.space), ['rooms', 'garage']);
  assert.deepEqual(carry('house', { rents: { ok: false } }).drafts.map((d) => d.space), ['garage'], 'no rent here: no room draft');
  assert.deepEqual(draftsFrom({ profile: { attributes: R.house.attributes }, geometry: R.house.geometry, rents: R.house.rents, picks: { picks: { yard: 'events' }, said: {}, owner: {} } }), []);
});

test('a space the owner left out is not drafted', () => {
  assert.deepEqual(carry('house', { answers: { use: { garage: 'none' } } }).drafts.map((d) => d.space), ['rooms']);
});

const REC = { tag: 'estimated', source: 'LA County Assessor' }, ROLL = { tag: 'measured', source: 'LA County Assessor' };
const second = { use_code: { ...ROLL, value: '0100', method: 'assessor roll 2026' }, units: { ...ROLL, value: 2 }, bedrooms: { ...ROLL, value: 4 }, living_area_sqft: { ...ROLL, value: R.house.attributes.living_area_sqft.value + 600 },
  adu_present: { ...REC, value: true, method: 'second living-area record on the county record (record 2)' }, adu_area_sqft: { ...REC, value: 600, method: 'living area of the second improvement record (SQFTmain2)' }, adu_bedrooms: { ...REC, value: 1, method: 'bedrooms of the second improvement record (Bedrooms2)' } };
test('a possible second home is drafted only once the owner confirms it', () => {
  const open = carry('house', { change: second, hostChange: second });
  assert.ok(open.card.spaces.some((s) => s.id === 'second_home' && s.notCounted)); assert.equal(by(open.drafts, 'second_home'), undefined);
  assert.deepEqual(draftsFrom({ profile: { attributes: { ...R.house.attributes, ...second } }, geometry: R.house.geometry, rents: R.house.rents, picks: { picks: { second_home: 'lease' }, said: {}, owner: {} } }), [], 'a link cannot ask for it either');
  const yes = carry('house', { change: { ...second, adu_present: ownerConfirmed(true, { at: '2026-12-28T00:00:00.000Z' }) }, hostChange: second });
  assert.deepEqual([by(yes.drafts, 'second_home').type, by(yes.drafts, 'second_home').title, by(yes.drafts, 'second_home').sqft], ['adu', 'Second home', 600]);
  assert.match(by(yes.drafts, 'second_home').mark, /inferred/); assert.equal(total(yes.drafts), yes.card.best.total);
});

test('spaces that cannot run together are never both drafted, whatever the link says', () => {
  const both = (picks, said = {}) => draftsFrom({ profile: { attributes: R.house.attributes }, geometry: R.house.geometry, rents: R.house.rents, city: R.house.city, picks: { picks, said, owner: {} } }).map((d) => d.space);
  assert.deepEqual(both({ rooms: 'lease', home: 'lease' }), ['rooms']);
  assert.deepEqual(both({ rooms: 'lease', home: 'lease' }, { liveHere: false }), ['home']);
  const blocked = both({ garage: 'parking', driveway: 'parking' }, { driveway: true });
  assert.ok(blocked.length === 1, `a back garage is not rented for cars behind a rented driveway (${blocked})`);
  assert.deepEqual(carry('house', { liveHere: false }).drafts.map((d) => d.space), ['home', 'garage'], 'the answer changed on arrival: the whole home, not the rooms');
});

test('a later visit does not draft the other half of a pair the place already has', () => {
  const home = by(carry('house', { liveHere: false }).drafts, 'home'), rooms = by(carry('house').drafts, 'rooms'), garage = by(carry('house').drafts, 'garage');
  assert.equal(rivalThere(home, [{ category: 'other', from: 'rooms' }]), true); assert.equal(rivalThere(home, [{ category: 'private_room', from: null }]), true);
  assert.equal(rivalThere(rooms, [{ category: 'entire_home', from: null }]), true); assert.equal(rivalThere(garage, [{ category: 'private_room', from: 'rooms' }]), false);
  assert.equal(rivalThere({ space: 'driveway', notWith: [] }, [{ category: 'parking_spot', from: 'garage', notWith: ['driveway'] }]), true);
});

test('the details carry the figure\'s source and its assumed or inferred mark until the host changes something', () => {
  const d = by(carry('house').drafts, 'garage'), saved = detailsFrom(d, 'p1');
  assert.equal(DRAFT_NOTE, 'Draft from your estimate \u2014 review before publishing');
  assert.deepEqual([saved.headline, saved.price, saved.unit, saved.estimate.place, saved.estimate.space], ['Back building', String(d.price), 'month', 'p1', 'garage']);
  assert.match(saved.description, /^About [\d,]+ sq ft\.$/);
  assert.match(priceNote(saved), /^Suggested price from your estimate \(inferred.*\)\. Source: Public Storage/);
  const { estimate, ...form } = saved;
  assert.equal(keepOrigin(saved, form).estimate.reviewed, undefined, 'opening it is not reviewing it');
  const edited = keepOrigin(saved, { ...form, price: '300' });
  assert.equal(edited.estimate.reviewed, true); assert.equal(priceNote(edited), ''); assert.equal(edited.price, '300');
  assert.deepEqual(keepOrigin({}, form), form);
});

test('a second visit finds the place and every space it already has', () => {
  const places = [{ id: 'p1', address: '200 Example St', city: 'Los Angeles', postal_code: '90012' }, { id: 'p2', address: '200 Example St Unit 4', city: 'Los Angeles', postal_code: '90012' }];
  assert.equal(savedPlace(places, { address: '200 EXAMPLE ST.', city: 'Los Angeles', postal_code: '90012-1234' }).id, 'p1');
  assert.equal(savedPlace(places, { address: '200 Example St #4', city: 'Los Angeles', postal_code: '90012' }), null);
  assert.equal(savedPlace(places, { address: '200 Example St', city: 'Los Angeles', postal_code: '90013' }), null);
  assert.equal(savedPlace(places, { address: '' }), null);
  const want = carry('house').drafts.map((d) => ({ ref: d.space, type: d.type, title: d.title, draft: d }));
  assert.deepEqual([...alreadyThere(want, [])], []);
  assert.deepEqual([...alreadyThere(want, [{ id: 'a', category: 'other', title: 'Workshop, renamed', from: 'garage' }, { id: 'b', category: 'private_room', title: 'Blue room', from: null }])], [['garage', 'a'], ['rooms', 'b']]);
  const two = [{ ref: 'x', type: 'parking_spot', title: 'Driveway parking', draft: { space: 'driveway' } }, { ref: 'y', type: 'parking_spot', title: 'Garage parking', draft: { space: 'garage' } }];
  assert.deepEqual([...alreadyThere(two, [{ id: 'a', category: 'parking_spot', title: 'Garage parking', from: 'garage' }])], [['y', 'a']], 'one space there answers for one, not for both');
});
