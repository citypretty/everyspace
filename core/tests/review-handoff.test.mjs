// Outside review finding #16: hand-off identity and scope round-trip. Malformed, duplicate or contradictory parcel and scope parameters
// are refused with a reason (never silently dropped or the first one taken); the unit label round-trips; "whole" on a house with its ADU
// keeps the house. Fictional parcel numbers and addresses only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkIdentity } from '../url-switches.js';
import { buildSummary, ownChoiceForScope } from '../handoff-summary.js';

const NOW = '2026-12-19T00:00:00Z';
const A = (v, tag = 'measured') => ({ value: v, tag, source: 'test', confidence: 0.9, retrievedAt: NOW });

test('#16 a malformed parcel in the link is refused with a reason, never dropped to continue by address', () => {
  const r = linkIdentity('?parcel=lac-ain:123', '#address=100%20Sample%20Ave');
  assert.equal(r.parcel, null);
  assert.match(r.error, /parcel/i);
  assert.match(r.error, /lac-ain:123/);
});

test('#16 duplicate or contradictory parcel numbers (query, fragment or both) are refused', () => {
  assert.match(linkIdentity('?parcel=9990001001&parcel=9990001002', '').error, /more than one/i);
  assert.match(linkIdentity('?parcel=9990001001', '#parcel=9990001002&address=x').error, /more than one/i);
  assert.match(linkIdentity('?parcel=9990001001&parcel=9990001001', '').error, /more than one/i);
});

test('#16 a valid parcel, scope and unit are read once; a contradictory or malformed scope is refused', () => {
  assert.deepEqual(linkIdentity('?feasible=1&parcel=lac-ain:9990001001&scope=unit&unit=2', '#address=x'), { parcel: '9990001001', scope: 'unit', unit: '2', error: null });
  assert.deepEqual(linkIdentity('', '#address=x&parcel=9990-001-001'), { parcel: '9990001001', scope: null, unit: null, error: null });
  assert.match(linkIdentity('?scope=whole', '#scope=unit').error, /scope/);
  assert.match(linkIdentity('?scope=everything', '').error, /scope/);
  assert.match(linkIdentity('?scope=unit&unit=<b>', '').error, /unit/);
  assert.match(linkIdentity('?scope=whole&unit=2', '').error, /unit/);
  assert.deepEqual(linkIdentity('', ''), { parcel: null, scope: null, unit: null, error: null });
});

test('#16 the unit label typed by the owner (profile unit_label) is in the summary when S.unit is empty', () => {
  const profile = { attributes: { unit_label: A('4B', 'owner-confirmed'), property_key: { ...A('lac-ain:9990006002'), hidden: true } }, history: {} };
  const s = buildSummary({ profile, address: '7700 Sample Ct, Los Angeles, CA 91304', residence: 'yes', feasibility: { assessments: [] }, ranking: [], opps: [], now: NOW, ownership: 'condo', unit: null });
  assert.equal(s.unit, '4B');
  assert.match(s.reopenLink, /scope=unit&unit=4B/);
});

test('#16 "whole" on a house with its ADU keeps the house (single_family), as the page\'s own button does; a building stays a building', () => {
  const houseAdu = { attributes: { units: A(2), property_type: A('single_family', 'estimated'), adu_present: A(true, 'estimated'), adu_area_sqft: A(450, 'estimated') }, history: {} };
  const duplex = { attributes: { units: A(2), property_type: A('multi_family') }, history: {} };
  assert.equal(ownChoiceForScope('whole', houseAdu), 'single_family');
  assert.equal(ownChoiceForScope('whole', duplex), 'multi_family');
  assert.equal(ownChoiceForScope('unit', houseAdu), 'condo');
  assert.equal(ownChoiceForScope('nonsense', duplex), null);
});

test('which part is yours: unsaid on a lot with several homes until something says, and a typed unit answers it only when the lookup lists it', async () => {
  const { WHOLE_LOT_LABEL } = await import('../handoff-summary.js');
  const { whichPart } = await import('../lot-scope.js');
  const open = { scope: 'whole_unsaid', unit: null, source: 'none' };
  assert.match(WHOLE_LOT_LABEL, /^For the whole lot/);
  assert.deepEqual(whichPart({ homes: 3 }), open);
  assert.deepEqual(whichPart({ homes: 3, typedUnit: 'Apt 2', listedUnits: ['1', '2', '3'] }), { scope: 'unit', unit: '2', source: 'typed' });
  assert.deepEqual(whichPart({ homes: 3, typedUnit: '99', listedUnits: ['1', '2', '3'] }), open);
  assert.deepEqual(whichPart({ homes: 3, typedUnit: '2' }), open, 'nothing lists it');
  // a record of 3 homes that itself reads as a condominium: the record's kind is not the host's word
  assert.deepEqual(whichPart({ homes: 3, recordIsUnit: true, typedUnit: '2' }), open);
  const { partOf } = await import('../lot-scope.js');
  assert.deepEqual(partOf({ attributes: { units: A(3), property_type: A('condo') } }, { address: '400 N Example Ave Unit 2, Los Angeles, CA 90027' }), open);
  for (const said of [{ answer: { scope: 'whole' } }, { answer: { scope: 'unit', unit: '1' } }, { answer: { scope: 'unit' } }, { homes: 1 }, { homes: null }]) {
    assert.notEqual(whichPart({ homes: 3, typedUnit: '2', ...said }).scope, 'whole_unsaid', JSON.stringify(said));
  }
});

test('no hand-off payload can be built for a lot with several homes while the owner has not said which part is theirs', async () => {
  const { cityPrettyLink } = await import('../handoff-summary.js');
  const profile = { attributes: { units: A(3), property_type: A('multi_family'), property_key: { ...A('lac-ain:9990002002'), hidden: true } }, history: {} };
  const make = (ownership) => buildSummary({ profile, address: '400 N Example Ave, Los Angeles, CA 90027', residence: 'yes', feasibility: { assessments: [] }, ranking: [], opps: [], now: NOW, netLo: 100, netHi: 200, grossLo: 300, grossHi: 400, ownership });
  assert.equal(make(null), null);
  assert.equal(cityPrettyLink(make(null)), null);
  assert.equal(make('building').ownershipScope, 'whole');
  assert.match(cityPrettyLink(make('building')), /#es=/);
});

test('a monthly total over several homes says what it counts until the whole lot is said to be the owner\'s', async () => {
  const { homesTotalLabel, WHOLE_LOT_LABEL } = await import('../handoff-summary.js');
  assert.equal(homesTotalLabel({ homes: 3, keepsOne: false, wholeSaid: false }), WHOLE_LOT_LABEL);
  assert.match(homesTotalLabel({ homes: 3, keepsOne: true, wholeSaid: false }), /^For the whole lot except one home, left out as the one you live in/);
  assert.equal(homesTotalLabel({ homes: 3, keepsOne: true, wholeSaid: true }), null);
  assert.equal(homesTotalLabel({ homes: 1, keepsOne: true, wholeSaid: false }), null);
});

test('"Unit 1 and 2" is not one unit', async () => {
  const { namesSeveralUnits } = await import('../handoff-summary.js');
  const { partInputs } = await import('../lot-scope.js');
  for (const u of ['Unit 1 and 2', 'Apt 1 & 2', 'Unit 1 and Unit 2', '#1, 2', 'Unit K-3 or K-4']) assert.equal(namesSeveralUnits(`400 N Example Ave ${u}, Los Angeles, CA 90027`), true, u);
  for (const u of ['Unit 2', '#2', 'Apt K-303', '']) assert.equal(namesSeveralUnits(`400 N Example Ave ${u}, Los Angeles, CA 90027`), false, u);
  const p = { attributes: { units: A(3), unit_label: A('1', 'owner-confirmed') } };
  assert.equal(partInputs(p, '400 N Example Ave Unit 1 and 2, Los Angeles, CA 90027').typedUnit, null);
});
