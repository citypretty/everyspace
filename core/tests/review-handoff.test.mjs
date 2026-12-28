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

test('which part is yours: unsaid on a lot with several homes until something says, and a typed unit answers it', async () => {
  const { lotScope, WHOLE_LOT_LABEL } = await import('../handoff-summary.js');
  assert.match(WHOLE_LOT_LABEL, /^For the whole lot/);
  assert.deepEqual(lotScope({ units: 3, view: 'building' }), { unsaid: true, unit: null });
  assert.deepEqual(lotScope({ units: 3, view: 'building', typedUnit: '2' }), { unsaid: false, unit: '2' });
  for (const said of [{ ownership: 'multi_family' }, { wholeBuilding: true }, { unit: '1' }, { view: 'condo' }, { units: 1 }, { units: null }]) {
    assert.deepEqual(lotScope({ units: 3, view: 'building', typedUnit: '2', ...said }), { unsaid: false, unit: null }, JSON.stringify(said));
  }
});
