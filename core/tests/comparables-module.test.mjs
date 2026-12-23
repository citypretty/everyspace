import test from 'node:test';
import assert from 'node:assert/strict';
import { findComparables, summarize, validateEnvelope, KINDS } from '../comparables/index.js';
import { sampleSubject, sampleHome, sampleHomes, SAMPLE_NOW } from '../comparables/fixtures/sample-homes.js';

const now = SAMPLE_NOW;
const find = (homes = sampleHomes(), subject = sampleSubject(), options = {}) => findComparables(subject, homes, { now, ...options });
const scoreOf = (changes, subjectChanges = {}) => find([sampleHome('x', changes)], { ...sampleSubject(), ...subjectChanges }, { minScore: 0 }).details.comparables[0].score;
const withObs = (homes, f) => homes.map((h) => ({ ...h, observations: h.observations.map(f) }));

test('ranking is by score, with a reason for every factor', () => {
  const homes = [
    sampleHome('weak', { bedrooms: 1, propertyType: 'apartment' }),
    sampleHome('best'),
    sampleHome('middle', { bedrooms: 2 }),
  ];
  const found = find(homes);
  assert.deepEqual(found.details.comparables.map((c) => c.id), ['best', 'middle', 'weak']);
  for (const c of found.details.comparables) {
    assert.equal(c.factors.length, 10);
    assert.ok(c.factors.every((f) => f.note));
  }
});

test('each factor lowers the score when it differs', () => {
  const base = scoreOf({});
  const changes = {
    distance: { location: { lat: 10.05, lng: 10 } },
    neighborhood: { neighborhood: 'Elsewhere' },
    propertyType: { propertyType: 'apartment' },
    size: { sizeSqft: 700 },
    bedrooms: { bedrooms: 2 },
    amenities: { amenities: ['pool'] },
    guests: { guests: 2 },
    localRules: { rules: { shortTermRental: 'permit_required' } },
    dataQuality: { dataQuality: 0.1 },
  };
  for (const [name, change] of Object.entries(changes)) assert.ok(scoreOf(change) < base, name);
});

test('a missing attribute stays missing and is not filled in', () => {
  const c = find([sampleHome('x', { sizeSqft: undefined, guests: null })]).details.comparables[0];
  assert.equal(c.factors.find((f) => f.factor === 'size').score, null);
  assert.equal(c.factors.find((f) => f.factor === 'guests').score, null);
  assert.ok(c.coverage < 1);
});

test('stay length, season and local rules decide what may be used', () => {
  const monthly = find(sampleHomes(), { ...sampleSubject(), stayType: 'monthly' });
  assert.equal(monthly.status, 'unavailable');
  assert.equal(monthly.details.excluded[0].observations[0].reason, 'different or unknown stay length (nightly / monthly)');

  const summer = { ...sampleSubject(), season: 'summer' };
  const seasoned = (season) => withObs(sampleHomes(), (o) => ({ ...o, season }));
  assert.equal(find(seasoned('winter'), summer).status, 'unavailable');
  assert.ok(find(seasoned('summer'), summer).details.comparables[0].score > find(sampleHomes(), summer).details.comparables[0].score);
  assert.match(summarize(find(sampleHomes(), summer)).asking_price.warnings.join(' '), /season/);

  const banned = sampleHomes().map((h) => ({ ...h, rules: { shortTermRental: 'not_allowed' } }));
  assert.equal(find(banned).status, 'unavailable');
  for (const [rule, status] of [['not_allowed', 'unsupported'], ['permit_required', 'requires_authorization']]) {
    const out = find(sampleHomes(), { ...sampleSubject(), rules: { shortTermRental: rule } });
    assert.equal(out.status, status);
    assert.equal(summarize(out).booked_price.status, status);
    assert.deepEqual(validateEnvelope(summarize(out).booked_price), []);
  }
});

test('the four kinds are never merged', () => {
  const s = summarize(find());
  assert.deepEqual(Object.keys(s), [...KINDS]);
  assert.equal(s.asking_price.result.value, 200);
  assert.equal(s.booked_price.result.value, 180);
  assert.equal(s.assumed_occupancy.result.value, 0.5);
  assert.equal(s.assumed_occupancy.status, 'assumed');
  assert.equal(s.assumed_occupancy.result.currency, null);
  assert.equal(s.real_income.result.value, 2400);
  assert.equal(s.real_income.result.unit, 'per_month');
  for (const k of KINDS) assert.equal(s[k].scope.kind, k);
  assert.deepEqual([s.asking_price.uncertainty.low, s.asking_price.uncertainty.high], [190, 220]);

  const askingOnly = sampleHomes().map((h) => ({ ...h, observations: h.observations.slice(0, 1) }));
  const only = summarize(find(askingOnly));
  assert.equal(only.asking_price.status, 'estimated');
  for (const k of KINDS.slice(1)) {
    assert.equal(only[k].status, 'unavailable');
    assert.equal(only[k].result.value, null);
  }
});

test('fewer than 3 usable comparables is unavailable and says what is missing', () => {
  const found = find(sampleHomes().slice(0, 2));
  assert.equal(found.status, 'unavailable');
  assert.match(found.missing_inputs[0], /have 2/);
  const s = summarize(found);
  assert.equal(s.asking_price.result.value, null);
  assert.match(s.asking_price.missing_inputs[0], /asking_price \(have 2\)/);
});

test('a subject with missing inputs gets no default', () => {
  const found = find(sampleHomes(), { ...sampleSubject(), bedrooms: undefined, stayType: undefined });
  assert.equal(found.status, 'unavailable');
  assert.deepEqual(found.missing_inputs, ['subject.bedrooms', 'subject.stayType']);
  assert.deepEqual(summarize(found).real_income.missing_inputs, found.missing_inputs);
});

test('confidence drops when comparables are few, far, old or low quality', () => {
  const conf = (homes) => summarize(find(homes)).asking_price.confidence;
  const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => sampleHome(id));
  const base = conf(many);
  assert.ok(conf(many.slice(0, 3)) < base, 'few');
  assert.ok(conf(many.map((h) => ({ ...h, location: { lat: 10.05, lng: 10 } }))) < base, 'far');
  assert.ok(conf(withObs(many, (o) => ({ ...o, observedAt: '2024-03-01' }))) < base, 'old');
  assert.ok(conf(many.map((h) => ({ ...h, dataQuality: 0.1 }))) < base, 'low quality');
  assert.ok(base <= 0.9);
});

test('disallowed, unsourced, too old, far or duplicated data is left out', () => {
  const bad = [
    withObs([sampleHome('ia')], (o) => ({ ...o, source: { name: 'Inside Airbnb', type: 'licensed' } }))[0],
    withObs([sampleHome('nosource')], (o) => ({ ...o, source: undefined }))[0],
    withObs([sampleHome('old')], (o) => ({ ...o, observedAt: '2020-01-01' }))[0],
    sampleHome('far', { location: { lat: 11, lng: 10 } }),
    sampleHome('twice'), sampleHome('twice'),
    sampleHome('sample-subject'),
  ];
  const found = find(bad);
  assert.equal(found.details.comparables.length, 0);
  assert.equal(found.details.excluded.length, bad.length);
  assert.deepEqual(found.sources, []);
});

test('currencies are not mixed or converted', () => {
  const homes = sampleHomes();
  homes[0].observations[0].currency = 'EUR';
  const s = summarize(find(homes));
  assert.equal(s.asking_price.status, 'unsupported');
  assert.equal(s.asking_price.result.value, null);
  assert.equal(s.booked_price.status, 'estimated');
});

test('every output is a valid envelope', () => {
  for (const found of [find(), find([]), find(sampleHomes(), {})]) {
    for (const e of [found, ...Object.values(summarize(found))]) assert.deepEqual(validateEnvelope(e), []);
  }
  assert.notDeepEqual(validateEnvelope({ ...find(), status: 'sure' }), []);
});

test('same input, same output, whatever the order; the input is not changed', () => {
  const homes = sampleHomes();
  const copy = structuredClone(homes);
  const a = find(homes);
  const b = find([...homes].reverse());
  assert.deepEqual(a, b);
  assert.deepEqual(summarize(a), summarize(b));
  assert.deepEqual(homes, copy);
  assert.throws(() => findComparables(sampleSubject(), homes, {}), /options.now/);
});
