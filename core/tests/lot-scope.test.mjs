// core/lot-scope.js: the one decision of which part of a parcel is the host's, and that each core consumer shows exactly it. Invented
// addresses and parcels only. The estimator page and the Host Console panel are checked in a browser: tests/which-part.e2e.mjs, tests/host-places.e2e.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whichPart, partOf, viewOfPart, addressForPart, oneUnit, typedUnitOf } from '../lot-scope.js';
import { stripUnit } from '../parcel.js';
import { buildSummary } from '../handoff-summary.js';
import { unitOfBuildingRecord, SHARED_LOT_KEYS } from '../identity-profile.js';
import { addressWithUnit, answerScan, scanProperty, summarizeScanProfile } from '../../estimate/quick-scan.js';
import { apartments, typedAt } from '../../tests/support/apartments-world.mjs';

const NOW = '2026-11-27T12:00:00Z';
const ONE = { scope: 'unit' }, NAMED = { scope: 'unit', unit: '5' }, WHOLE = { scope: 'whole' };
const OPEN = ['whole_unsaid', null, 'none'], ALL = ['whole_said', null, 'host'];
// homes, the record's own unit, typed, answer -> scope, unit, source
const TABLE = [
  [1, null, null, null, ['whole_said', null, 'one_home']],
  [1, null, '2', null, ['unit', '2', 'typed']],
  [1, '2', null, null, ['unit', '2', 'record']],
  [1, '2', '2', null, ['unit', '2', 'record']],
  [1, '2', null, ONE, ['unit', '2', 'host']],
  [1, null, null, WHOLE, ALL],
  // a record that is one unit's own never answers for another unit, typed or answered
  [1, '1', 'Apt 99', null, ['unit_not_found', '99', 'typed']],
  [null, '1', 'Apt 99', null, ['unit_not_found', '99', 'typed']], // a condominium record states no number of homes
  [1, '1', 'Apt 99', ONE, ['unit_not_found', '99', 'host']],
  [1, '1', null, NAMED, ['unit_not_found', '5', 'host']],
  [1, '5', 'Apt 99', NAMED, ['unit', '5', 'host']], // corrected to the unit on record
  [1, '1', '#01', null, ['unit', '1', 'record']],
  // the same unit written another way is the same unit; another unit still is not
  [1, '1A', '01A', null, ['unit', '1A', 'record']],
  [1, '01A', '1A', null, ['unit', '01A', 'record']],
  [1, 'PH1', 'Penthouse 1', null, ['unit', 'PH1', 'record']],
  [1, 'PH 1', 'PH1', null, ['unit', 'PH 1', 'record']],
  [1, 'PENTHOUSE 1', 'PH 1', null, ['unit', 'PENTHOUSE 1', 'record']],
  [8, 'PH 1', 'Penthouse 1', null, ['unit', 'PH 1', 'typed']],
  [1, 'A', '1A', null, ['unit_not_found', '1A', 'typed']],
  [1, '1A', 'A', null, ['unit_not_found', 'A', 'typed']],
  [1, 'PH1', 'PH2', null, ['unit_not_found', 'PH2', 'typed']],
  [1, '1', 'PH1', null, ['unit_not_found', 'PH1', 'typed']],
  [1, '1', 'Apt 99', WHOLE, ALL],
  [null, null, null, null, ['whole_said', null, 'homes_unknown']],
  ...[2, 3, 8].flatMap((homes) => [
    [homes, null, null, null, OPEN],
    [homes, null, '2', null, OPEN], // the record lists no units
    [homes, null, '1, 2', null, OPEN],
    [homes, '2', null, null, OPEN], // the record's own label is not the host's word
    [homes, '2', 'Unit 2', null, ['unit', '2', 'typed']],
    [homes, '2', '#02', null, ['unit', '2', 'typed']],
    [homes, '2', 'Unit 3', null, OPEN],
    [homes, '2', 'Unit 2 and 3', null, OPEN],
    [homes, null, null, ONE, ['unit', null, 'host']],
    [homes, '2', null, ONE, ['unit', null, 'host']], // never the record's label
    [homes, null, '3', ONE, ['unit', '3', 'host']],
    [homes, '2', '3', ONE, ['unit', '3', 'host']],
    [homes, '2', '1, 2', ONE, ['unit', null, 'host']], // several typed: no unit is taken
    [homes, '2', '3', NAMED, ['unit', '5', 'host']],
    [homes, '2', '2', WHOLE, ALL],
    [homes, null, null, WHOLE, ALL],
  ]),
];

test(`whichPart: ${TABLE.length} rows`, () => {
  assert.ok(TABLE.length >= 25);
  for (const [homes, recordUnit, typedUnit, answer, [scope, unit, source]] of TABLE) {
    assert.deepEqual(whichPart({ homes, recordUnit, typedUnit, answer }), { scope, unit, source }, JSON.stringify({ homes, recordUnit, typedUnit, answer }));
  }
  // other units the lookup lists count as the record's too; one that is not among them does not
  assert.deepEqual(whichPart({ homes: 8, listedUnits: ['1', '4B'], typedUnit: '4 b' }), { scope: 'unit', unit: '4B', source: 'typed' });
  assert.equal(whichPart({ homes: 8, listedUnits: ['1', '4B'], typedUnit: '9' }).scope, 'whole_unsaid');
});

test('a penthouse typed in an address is read whole, in any of its spellings', () => {
  for (const t of ['Penthouse 1', 'PH 1', 'PH1', 'PH-1', '#PH 1', 'Unit PH 1', 'Unit Penthouse 1']) {
    assert.deepEqual(stripUnit(typedAt(t)), { address: typedAt(), unit: 'PH1' }, t);
  }
  for (const t of ['PH 1', 'Penthouse 1', 'Unit PH1']) assert.deepEqual(stripUnit(typedAt().replace(',', `, ${t},`)), { address: typedAt(), unit: 'PH1' }, t);
  assert.equal(stripUnit(typedAt('Penthouse A')).unit, 'PHA');
  assert.equal(typedUnitOf(typedAt('Penthouse 1 and 2')), null);
  assert.equal(typedUnitOf(typedAt('01A')), null, 'no designator, no unit');
  assert.equal(stripUnit('100 Penthouse Dr, Los Angeles, CA 90097').unit, null);
});

test('several units typed are not one unit', () => {
  for (const t of ['1, 2', '1 and 2', '#1, 2', 'Unit 1 & 2', 'Apt 1 or Apt 2', '', null]) assert.equal(oneUnit(t), null, String(t));
  assert.equal(oneUnit('Unit 4B'), '4B');
});

test('the view and the address follow the part: never condo unless one unit, never the record\'s unit unless it is the host\'s', () => {
  const [open, two, all] = [{ homes: 8 }, { homes: 8, recordUnit: '2', typedUnit: '2' }, { homes: 8, answer: WHOLE }].map(whichPart);
  assert.deepEqual([open, two, all].map((p) => viewOfPart(p, { record: 'condo' })), ['building', 'condo', 'building']);
  assert.equal(viewOfPart(whichPart({ homes: 2, answer: WHOLE }), { said: 'house', record: 'building' }), 'house');
  assert.equal(viewOfPart(whichPart({ homes: 1 }), { record: null }), null);
  const onRecord = '400 N Example Ave Unit 2, Los Angeles, CA 90027', plain = '400 N Example Ave, Los Angeles, CA 90027';
  assert.deepEqual([open, two, all].map((p) => addressForPart(p, 8, onRecord)), [plain, onRecord, plain]);
});

// ---- the consumers, on the reviewers' fixture: 8 homes, 12 bedrooms, the assessor record's own unit "2"
const m = (value, tag = 'measured') => ({ value, tag, source: 'Fixture county', confidence: 0.9, retrievedAt: NOW });
const EIGHT = { attributes: { units: m(8), unit_label: m('2'), property_type: m('multi_family'), bedrooms: m(12), living_area_sqft: m(7200), lot_area_sqft: m(21631), back_yard_sqft: m(5408), driveway_area_sqft: m(900), garage_present: m(true), pool_present: m(true), property_key: m('lac-ain:9990002002') }, history: {} };
const CASES = [['none', '', null], ['matching', 'Unit 2', null], ['non-matching', 'Unit 3', null], ['several', '#1, 2', null], ['one unit', 'Unit 3', ONE], ['whole', 'Unit 2', WHOLE]];

test('hand-off summary: exactly the function\'s scope; nothing while unsaid; no lot figure for one unit', () => {
  for (const [name, unit, answer] of CASES) {
    const address = typedAt(unit), part = partOf(EIGHT, { address, answer });
    const ownership = answer === ONE ? 'condo' : answer === WHOLE ? 'building' : null;
    const s = buildSummary({ profile: EIGHT, address, residence: 'yes', feasibility: { assessments: [] }, ranking: [], opps: [], now: NOW, netLo: 1, netHi: 2, ownership });
    if (part.scope === 'whole_unsaid') { assert.equal(s, null, name); continue; }
    assert.deepEqual([s.ownershipScope, s.unit], [part.scope === 'unit' ? 'unit' : 'whole', part.unit], name);
    const lot = [s.property.bedrooms, s.property.lotAreaSqft, s.property.backYardSqft, s.property.drivewaySqft, s.property.garage, s.property.pool];
    if (part.scope === 'unit') assert.deepEqual(lot, [null, null, null, null, null, null], name); else assert.ok(lot.every(Boolean), name);
  }
});

test('identity profile: one unit of a record with several homes keeps no total and no shared space, label or not; any other scope changes nothing', () => {
  for (const [name, unit, answer] of CASES) {
    const part = partOf(EIGHT, { address: typedAt(unit), answer }), out = unitOfBuildingRecord(EIGHT, EIGHT.attributes, part);
    if (part.scope !== 'unit') { assert.equal(out, EIGHT, name); continue; }
    for (const k of ['bedrooms', 'living_area_sqft', ...SHARED_LOT_KEYS.filter((x) => EIGHT.attributes[x])]) assert.equal(out.attributes[k].tag, 'unavailable', `${name}: ${k}`);
    assert.match(out.attributes.back_yard_sqft.note, /^Shared with the other homes \u2014 not counted/);
  }
  const own = { ...EIGHT, attributes: { ...EIGHT.attributes, bedrooms: m(1, 'owner-confirmed'), garage_present: m(true, 'owner-confirmed') } };
  const kept = unitOfBuildingRecord(own, EIGHT.attributes, { scope: 'unit' }).attributes;
  assert.deepEqual([kept.bedrooms.value, kept.garage_present.value], [1, true], 'what the host said about their own unit stays');
});

const LOT_FACTS = ['bedrooms', 'bathrooms', 'living_area_sqft', 'lot_area_sqft', 'back_yard_sqft', 'usable_yard_sqft', 'front_yard_sqft', 'driveway_area_sqft'];
const scan = (unit, deps = {}, label = '2') => scanProperty(typedAt(unit), { fetch: apartments(label), now: NOW, ...deps });
/** Nothing of the whole lot is offered as the unit's. */
function onlyTheUnit(r, name) {
  assert.equal(r.type, 'condo', name); assert.equal(r.lot, undefined, name);
  assert.deepEqual(r.facts.filter((f) => LOT_FACTS.includes(f.key)), [], name);
  assert.deepEqual(r.ideas.filter((i) => i.lowCents !== null || /yard|garden|parking|private_room/.test(i.key)).map((i) => i.key), [], name);
  assert.match(r.shared.label, /^Shared with the other homes/, name);
}

test('blocker 1: "Unit 3", or no unit, on the 8-home parcel whose record carries unit "2" stays open, as the whole lot', async () => {
  for (const unit of ['', 'Unit 3', '#1, 2']) {
    const r = await scan(unit);
    assert.deepEqual(r.part, { scope: 'whole_unsaid', unit: null, source: 'none' }, unit);
    assert.equal(r.type, 'building', unit); assert.equal(r.lot.homes, 8, unit); assert.equal(r.identity.scope, null, unit);
  }
  assert.equal((await scan('#1, 2')).lot.several, true);
});

test('blocker 2: "Unit 2" on that parcel is the unit: no beds, yard or private-room income of the whole lot, also after a recount', async () => {
  const r = await scan('Unit 2');
  assert.deepEqual(r.part, { scope: 'unit', unit: '2', source: 'typed' });
  onlyTheUnit(r, 'typed');
  onlyTheUnit({ ...r, ...summarizeScanProfile(r.profile, { type: r.type, part: r.part, now: NOW }) }, 'recounted');
});

const adu = (deps = {}, unit = '') => scanProperty(typedAt(unit), { fetch: apartments(null, 'adu'), now: NOW, ...deps });
const condo = (unit, deps = {}) => scanProperty(typedAt(unit), { fetch: apartments(null, 'condo'), now: NOW, ...deps });

test('one condominium record, "Unit 1": "Apt 99" does not open it; no bed or figure of Unit 1; Unit 1 itself still opens', async () => {
  for (const [unit, deps] of [['Apt 99', {}], ['', { unit: '99' }], ['', { scope: 'unit', handUnit: '99' }], ['Apt 99', { ownerType: 'condo' }], ['Apt 1', { unit: '99' }]]) {
    const r = await condo(unit, deps), name = JSON.stringify([unit, deps]);
    assert.equal(r.identity.code, 'unit_not_found', name); assert.match(r.identity.reason, /^Unit 99 was not found at this address\./, name);
    assert.deepEqual([r.facts, r.ideas, r.profile, r.type, r.part], [[], [], null, null, undefined], name);
    assert.deepEqual(r.needsUnit, { units: [{ unit: '1', label: 'Unit 1' }], unitCount: 1, missed: { unit: '99', address: typedAt('Unit 99') } }, name);
  }
  for (const [unit, deps] of [['', {}], ['Apt 1', {}], ['Apt 99', { unit: '1' }]]) {
    const r = await condo(unit, deps);
    assert.deepEqual([r.part.scope, r.part.unit, r.facts.find((f) => f.key === 'bedrooms').value], ['unit', '1', 2]);
  }
});

test('one condominium record, another unit typed: no hand-off summary, and never the lot\'s or a house\'s view', () => {
  const rec = { attributes: { unit_label: m('1'), property_type: m('condo'), bedrooms: m(2) }, history: {} }, address = typedAt('Apt 99'), part = partOf(rec, { address });
  assert.equal(part.scope, 'unit_not_found');
  assert.equal(viewOfPart(part, { record: 'condo' }), 'condo');
  assert.equal(buildSummary({ profile: rec, address, residence: 'yes', feasibility: { assessments: [] }, ranking: [], opps: [], now: NOW }), null);
});

test('the open question answered from the scan already made is the same as scanning again with that answer', async () => {
  for (const [open, again] of [[await adu(), adu], [await scan('Unit 3'), (d) => scan('Unit 3', d)]]) {
    assert.equal(open.part.scope, 'whole_unsaid');
    for (const [said, deps] of [['whole', { ownerType: open.lot.whole }], ['unit', { ownerType: 'condo' }]]) {
      const a = answerScan(open, said, { now: NOW }), b = await again(deps);
      for (const k of ['type', 'part', 'facts', 'ideas', 'shared', 'lot']) assert.deepEqual(a[k], b[k], `${said}: ${k}`);
      assert.equal(a.identity.scope, b.identity.scope, said);
    }
  }
  const one = answerScan(await adu(), 'unit', { now: NOW });
  onlyTheUnit(one, 'one home of a house with a second home');
  const all = answerScan(await adu(), 'whole', { now: NOW });
  assert.equal(all.facts.find((f) => f.key === 'bedrooms').value, 5); assert.ok(all.ideas.some((i) => i.lowCents > 0));
});

test('addressWithUnit: added, kept, or put in place of another', () => {
  assert.equal(addressWithUnit(typedAt(), '3'), typedAt('Unit 3'));
  assert.equal(addressWithUnit(typedAt('Apt 3'), '3'), typedAt('Apt 3'));
  assert.equal(addressWithUnit(typedAt('Apt 99'), '1'), typedAt('Unit 1'));
  assert.equal(addressWithUnit('1 No Name Rd', '2'), '1 No Name Rd Unit 2');
});

test('quick scan: every way to say one unit gives the same unit view; whole stays whole, record label or not', async () => {
  for (const label of ['2', null]) {
    for (const [name, unit, deps, want] of [['pressed', 'Unit 3', { ownerType: 'condo', unit: '3' }, '3'], ['pressed, no unit', '', { ownerType: 'condo' }, null], ['handed over', '', { scope: 'unit', handUnit: '3' }, '3'], ['picked', '', { unit: '3' }, '3'], ['several typed', '#1, 2', { ownerType: 'condo' }, null]]) {
      const r = await scan(unit, deps, label);
      assert.deepEqual(r.part, { scope: 'unit', unit: want, source: 'host' }, name);
      onlyTheUnit(r, name);
    }
    for (const deps of [{ ownerType: 'building' }, { scope: 'whole' }]) {
      const r = await scan('Unit 2', deps, label);
      assert.deepEqual([r.part.scope, r.type, r.lot, r.shared], ['whole_said', 'building', undefined, undefined]);
      assert.equal(r.facts.find((f) => f.key === 'bedrooms').value, 12);
    }
  }
});
