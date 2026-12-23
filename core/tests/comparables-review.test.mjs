// Checks for the findings of the 2026-12-23 review (B1 to B7).
import test from 'node:test';
import assert from 'node:assert/strict';
import { findComparables, summarize, validateEnvelope } from '../comparables/index.js';
import { sampleSubject, sampleHome, sampleHomes, SAMPLE_NOW } from '../comparables/fixtures/sample-homes.js';
import { distanceM } from '../geometry.js';

const find = (homes = sampleHomes(), subject = sampleSubject(), options = {}) => findComparables(subject, homes, { now: SAMPLE_NOW, allowFixtures: true, ...options });
const withObs = (homes, f) => homes.map((h) => ({ ...h, observations: h.observations.map(f) }));
const asking = (homes, options) => summarize(find(homes, sampleSubject(), options)).asking_price;
const reasonFor = (change) => find(withObs([sampleHome('x')], (o) => ({ ...o, ...change }))).details.excluded[0]?.observations[0].reason;
const eight = (changes = {}) => ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => sampleHome(id, changes));

test('B1: the envelope has exactly the contract keys and shapes', () => {
  const found = find();
  const outputs = [found, ...Object.values(summarize(found))];
  for (const out of outputs) {
    assert.deepEqual(Object.keys(out), ['envelope', 'details']);
    const e = out.envelope;
    assert.deepEqual(Object.keys(e), ['contract', 'result', 'status', 'scope', 'generated_at', 'data_as_of', 'sources', 'assumptions',
      'confidence', 'uncertainty', 'missing_inputs', 'warnings', 'calculation_version', 'error', 'next_actions']);
    assert.equal(e.contract, 'cp-contract/1.0');
    assert.deepEqual(Object.keys(e.scope), ['description', 'bbox']);
    assert.ok(['high', 'medium', 'low'].includes(e.confidence));
    assert.deepEqual(Object.keys(e.sources[0]), ['id', 'title', 'url', 'license', 'fetched_at']);
    assert.deepEqual(validateEnvelope(e), []);
  }
  const good = found.envelope;
  for (const wrong of [{ confidence: 0.5 }, { scope: 'here' }, { details: {} }, { error: 'no' }, { sources: [{ name: 'x' }] }]) {
    assert.notDeepEqual(validateEnvelope({ ...good, ...wrong }), [], JSON.stringify(wrong));
  }
});

test('B2: a bad setting is refused, never silently ignored', () => {
  const bad = {
    maxDistanceM: [NaN, Infinity, -1, 0, 'abc'],
    maxAgeDays: [NaN, Infinity, -1, 0, '30'],
    minScore: [NaN, -0.1, 1.1, 'abc'],
    maxComparables: [NaN, Infinity, -1, 0, 2.5],
  };
  for (const [name, values] of Object.entries(bad)) {
    for (const value of values) {
      assert.throws(() => find(sampleHomes(), sampleSubject(), { [name]: value }), new RegExp(`options\\.${name} must be`), `${name}=${value}`);
    }
  }
});

test('B3: one home under several records counts once', () => {
  const one = sampleHome('a');
  const counts = (homes) => {
    const found = find(homes);
    assert.equal(found.envelope.status, 'unavailable');
    assert.equal(summarize(found).asking_price.envelope.result.value, null);
    return found.details.comparables.length;
  };
  assert.equal(counts(['a', 'a ', 'A'].map((id) => ({ ...one, id }))), 0, 'same id written differently');
  assert.equal(counts(['a', 'b', 'c'].map((id) => ({ ...one, id }))), 1, 'same spot and size');
  const address = (id, text) => sampleHome(id, { address: text });
  assert.equal(counts([address('a', '1 Sample Rd.'), address('b', '1 sample rd'), address('c', ' 1  SAMPLE RD ')]), 1, 'same address');
  // a chain: a and b share an address, b and c share a spot
  const b = address('b', '1 Sample Rd');
  assert.equal(counts([address('a', '1 Sample Rd'), b, { ...b, id: 'c', address: undefined }]), 1, 'linked records');
  const self = find([sampleHome('elsewhere', { location: sampleSubject().location })]);
  assert.equal(self.details.excluded[0].reason, 'this is the home itself');
});

test('B4: distances are right east-west and at high latitude', () => {
  const laToSf = distanceM({ lat: 34.0522, lng: -118.2437 }, { lat: 37.7749, lng: -122.4194 });
  assert.ok(Math.abs(laToSf - 559100) < 100, String(laToSf));
  const oneDegreeAt60 = distanceM({ lat: 60, lng: 10 }, { lat: 60, lng: 11 });
  assert.ok(Math.abs(oneDegreeAt60 - 55600) < 50, String(oneDegreeAt60));
});

test('B4: a wrong unit or a future date is refused', () => {
  assert.equal(reasonFor({ unit: 'per_week' }), 'wrong or missing unit');
  assert.equal(reasonFor({ unit: undefined }), 'wrong or missing unit');
  assert.equal(reasonFor({ observedAt: '2026-02-01' }), 'dated in the future');
});

test('B4: undated figures count as the oldest allowed', () => {
  const dated = (observedAt) => asking(withObs(eight(), (o) => ({ ...o, observedAt })));
  const undated = dated(undefined);
  const oldest = dated('2024-01-16'); // 730 days before SAMPLE_NOW
  assert.equal(undated.details.confidence_score, oldest.details.confidence_score);
  assert.ok(undated.details.confidence_score < dated('2026-01-14').details.confidence_score);
  assert.equal(undated.envelope.data_as_of, null);
  assert.match(undated.envelope.warnings.join(' '), /no date/);
});

test('B4: the "far" and "data quality" terms of confidence have exact values', () => {
  // confidence = count/(count+3) x (1 - far/2) x (1 - age/2) x (0.5 + quality/2) x mean similarity
  const check = (changes) => {
    const out = find(eight(changes));
    const similarity = out.details.comparables.reduce((s, c) => s + c.score, 0) / 8;
    const far = out.details.comparables.map((c) => (c.distanceM === null ? 1 : c.distanceM / 8000)).sort((a, b) => a - b);
    const age = 45 / 730;
    const quality = changes.dataQuality ?? 0.8;
    const expected = (8 / 11) * (1 - (far[3] + far[4]) / 4) * (1 - age / 2) * (0.5 + quality / 2) * similarity;
    const actual = summarize(out).asking_price.details.confidence_score;
    assert.ok(Math.abs(actual - expected) <= 0.0006, `${actual} is not ${expected}`);
  };
  check({});
  check({ location: undefined }); // no location: counted as the farthest (below)
  check({ dataQuality: 0.1 });
  const spread = eight().map((h) => ({ ...h, location: { lat: 10.05, lng: h.location.lng } }));
  const out = find(spread);
  assert.equal(asking(spread).details.confidence_score, 0.329);
  assert.equal(out.envelope.confidence, 'high');
  assert.equal(asking(spread).envelope.confidence, 'low');
  assert.equal(asking(eight({ dataQuality: 0.1 })).details.confidence_score, 0.341);
});

test('B5: invented sample data gives no price unless asked for', () => {
  const found = findComparables(sampleSubject(), sampleHomes(), { now: SAMPLE_NOW });
  assert.equal(found.envelope.status, 'unavailable');
  assert.match(found.details.excluded[0].observations[0].reason, /allowFixtures/);
  assert.equal(summarize(found).asking_price.envelope.result.value, null);
});

test('B6: the blocked source is refused however it is spelled', () => {
  for (const name of ['Inside Airbnb', 'Inside.Airbnb', 'inside%20airbnb', 'INSIDE\u200bAIRBNB', 'in_side-air/bnb']) {
    assert.equal(reasonFor({ source: { name, type: 'licensed' } }), 'source not allowed', name);
  }
  assert.equal(reasonFor({ source: { name: 'Feed', type: 'licensed', url: 'https://insideairbnb.com/get%' } }), 'source not allowed');
});

test('B7: impossible coordinates are refused', () => {
  for (const location of [{ lat: 370.005, lng: 10 }, { lat: 10.005, lng: 370 }]) {
    assert.equal(find([sampleHome('x', { location })]).details.excluded[0].reason, 'impossible coordinates');
    assert.deepEqual(find(sampleHomes(), { ...sampleSubject(), location }).envelope.missing_inputs, ['subject.location']);
  }
});
