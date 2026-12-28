// core/recheck.js: whether a record found again is a saved place's, and what saving the answer takes away. The records come from the real
// lookup (estimate/quick-scan.js) over the synthetic parcels of tests/support/apartments-world.mjs. Invented addresses only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NEAR_M, recheckPlan, recordIsPlace } from '../recheck.js';
import { answerScan, scanProperty } from '../../estimate/quick-scan.js';
import { apartments, typedAt } from '../../tests/support/apartments-world.mjs';

const HERE = { lat: 34.06, lng: -118.26 };
const scanOf = (kind, o = {}) => scanProperty(typedAt(), { fetch: apartments(null, kind, { identity: true, ...o }) });
const saved = (at, more = {}) => ({ type: 'house', bedrooms: 3, ...at, ...more });

test('a record is the place\'s only when matched to one parcel within 30 m of where it was saved', async () => {
  const scan = await scanOf('house');
  assert.equal(scan.identity.status, 'matched');
  assert.deepEqual(scan.profile.attributes.location.value, HERE);
  assert.equal(NEAR_M, 30);
  assert.deepEqual(recordIsPlace(saved(HERE), scan), { ok: true, moved: false, reason: null });
  const north = (m) => saved({ lat: HERE.lat + m / 111195, lng: HERE.lng });
  assert.equal(recordIsPlace(north(29), scan).ok, true);
  assert.equal(recordIsPlace(north(31), scan).ok, false);
  assert.equal(recordIsPlace(saved({ lat: 34.176, lng: -118.562 }), scan).ok, false, 'saved in another part of the city');
  assert.equal(recordIsPlace(null, scan).ok, false, 'no saved position to compare with');
  assert.equal(recordIsPlace(saved(HERE), { ...scan, profile: null }).ok, false);
});

test('not matched, or no answer: never the place\'s, whatever the position', async () => {
  const other = await scanOf('house', { identity: false }), down = await scanOf('down');
  for (const scan of [other, down, null]) assert.equal(recordIsPlace(saved(HERE), scan).ok, false);
  assert.equal(recordIsPlace(saved(HERE, { addressChanged: true }), other).ok, false);
});

test('after a change of address the match answers, and the old position only says whether it is another property', async () => {
  const scan = await scanOf('house');
  assert.deepEqual(recordIsPlace(saved(HERE, { addressChanged: true }), scan), { ok: true, moved: false, reason: null });
  assert.equal(recordIsPlace(saved({ lat: 34.176, lng: -118.562 }, { addressChanged: true }), scan).moved, true);
  assert.equal(recordIsPlace({ scope: 'whole_unsaid', lat: null, lng: null }, scan).ok, true);
});

const YARD = { key: 'backyard', label: 'Backyard', lowCents: 249700, highCents: 700100, rulesApplied: false, fromScan: true };
test('one home, or the whole lot: only the marker is added', () => {
  const about = saved(HERE);
  for (const [scope, homes, source] of [['whole', 1, 'one_home'], ['whole', 8, 'host'], ['unit', null, 'record']]) {
    const p = recheckPlan({ about, ideas: [YARD] }, { about: { ...about, bedrooms: 9, scope, homes }, ideas: [], source }, false);
    assert.deepEqual(p, { about: { ...about, scope, homes }, ideas: null, markerOnly: true, lost: [] });
  }
  assert.equal('addressChanged' in recheckPlan({ about: { ...about, addressChanged: true }, ideas: [] }, { about: { scope: 'whole', homes: 1 }, ideas: [], source: 'one_home' }, false).about, false);
});

test('one home of several: the lot\'s beds and yard figure are listed as lost, and the idea stays by name', async () => {
  const unit = answerScan(await scanOf('apartments'), 'unit');
  const beds = unit.facts.find((f) => f.key === 'bedrooms')?.value ?? null;
  const found = { about: { type: 'condo', bedrooms: beds, ...HERE, scope: 'unit', homes: 8 }, ideas: unit.ideas.filter((i) => i.lowCents !== null), source: unit.part.source };
  const p = recheckPlan({ about: saved(HERE, { bedrooms: 12 }), ideas: [YARD, { key: 'pool', label: 'Pool' }] }, found, false);
  assert.deepEqual(p.lost, [{ label: 'Bedrooms', was: 12, now: null }, { label: 'Backyard', was: [249700, 700100], now: null }]);
  assert.deepEqual(p.ideas, [{ key: 'backyard', label: 'Backyard' }, { key: 'pool', label: 'Pool' }]);
  assert.equal(p.about.bedrooms, null);
});

test('another property after a change of address: what the old one had is listed, a changed figure with its new one', () => {
  const now = { ...YARD, lowCents: 100000, highCents: 200000 };
  const p = recheckPlan({ about: saved(HERE, { addressChanged: true }), ideas: [YARD] }, { about: saved(HERE, { bedrooms: 2, scope: 'whole', homes: 1 }), ideas: [now], source: 'one_home' }, true);
  assert.deepEqual(p.lost, [{ label: 'Bedrooms', was: 3, now: 2 }, { label: 'Backyard', was: [249700, 700100], now: [100000, 200000] }]);
  assert.deepEqual(p.ideas, [now]);
});
