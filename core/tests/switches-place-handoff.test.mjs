// Page switches kept in the address bar (core/url-switches.js), the different-city refusal (core/place-check.js) and the hand-off
// summary for other apps (core/handoff-summary.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { keptSearch, switchOn, SWITCHES } from '../url-switches.js';
import { typedCity, matchedCity, cityConflict, outsideAreaText } from '../place-check.js';
import { buildSummary, encodeSummary, decodeSummary, compactSummary, SUMMARY_SCHEMA, MAX_SUMMARY_CHARS } from '../handoff-summary.js';
import { legalIncomeView } from '../legal-income.js';

test('switches: only known switches with their exact value survive; the address and every number are dropped', () => {
  assert.equal(keptSearch('?address=1%20Main%20St&listed=insideairbnb'), '?listed=insideairbnb');
  assert.equal(keptSearch('?feasible=1&listed=insideairbnb'), '?listed=insideairbnb&feasible=1');
  assert.equal(keptSearch('?listed=other&feasible=yes'), '');
  assert.equal(keptSearch('?priceCents=1&taxRate=0&platformFeeRate=0&unitsPerMonth=30&assume=x'), '', 'money and rule values never travel in the query');
  assert.equal(keptSearch('?feasible=1&feasible=1'), '', 'a repeated switch is not trusted');
  assert.equal(keptSearch(''), '');
  assert.equal(keptSearch(undefined), '');
  assert.equal(keptSearch('feasible=1'), '?feasible=1', 'with or without the question mark');
  assert.equal(switchOn('?listed=insideairbnb', 'listed'), true);
  assert.equal(switchOn('?listed=insideairbnbX', 'listed'), false, 'a malformed value is dropped: the default (off) applies');
  assert.equal(switchOn('?feasible=1', 'feasible'), true);
  // feasibility is on by default; listed Inside Airbnb prices are OFF by default (private testing only, docs/listed-prices-private-testing.md); '0' is the escape to the older page
  assert.equal(switchOn('', 'feasible'), true);
  assert.equal(switchOn('', 'listed'), false, 'listed prices are off unless asked for');
  assert.equal(switchOn('?listed=1', 'listed'), false, 'only the exact opt-in value turns them on');
  assert.equal(switchOn('?feasible=0', 'feasible'), false);
  assert.equal(switchOn('?listed=0', 'listed'), false);
  assert.equal(switchOn('?feasible=0&feasible=0', 'feasible'), true, 'a repeated switch is not trusted: the default applies');
  assert.equal(keptSearch('?feasible=0&listed=0&address=x'), '?listed=0&feasible=0', 'the escapes stay in the address bar');
  assert.deepEqual(Object.keys(SWITCHES).sort(), ['feasible', 'listed', 'spaces']);
  assert.equal(switchOn('', 'spaces'), true, 'Your spaces is on by default');
  assert.equal(switchOn('?spaces=0', 'spaces'), false);
  assert.equal(switchOn('?spaces=1', 'spaces'), true);
});

test('typed city: read from the comma parts, past a state and ZIP', () => {
  assert.equal(typedCity('100 W Example Ave, Santa Ana'), 'Santa Ana');
  assert.equal(typedCity('100 W Example Ave, Santa Ana, CA 92704'), 'Santa Ana');
  assert.equal(typedCity('100 W Example Ave, Santa Ana CA 92704'.replace(' CA', ', CA')), 'Santa Ana');
  assert.equal(typedCity('1 Main St, CA 90001'), null);
  assert.equal(typedCity('1 Main St'), null);
  assert.equal(typedCity('1 Main St, 90001'), null);
  assert.equal(typedCity('1 Main St, Los Angeles, California, USA'), 'Los Angeles');
  assert.equal(matchedCity('200 Sample Avenue, Los Angeles, CA, 90066'), 'Los Angeles');
  assert.equal(matchedCity('100 Santa Ana St, CA 90280'), null);
});

test('typed city: a state without a comma or spelled out is not part of the city', () => {
  for (const [typed, city] of [['1 Main St, Saint Louis MO', 'Saint Louis'], ['1 Main St, Saint Louis MO 63101', 'Saint Louis'], ['1 Main St, Portland Oregon 97201', 'Portland'], ['1 Main St, Portland, Oregon 97201', 'Portland'],
    ['1 Main St, Portland, Oregon', 'Portland'], ['1 Main St, Charleston West Virginia', 'Charleston'], ['1 Main St, New York New York', 'New York'], ['1 Main St, New York, NY', 'New York'], ['1 Main St, Washington, DC', 'Washington'],
    ['1 Main St, Washington', 'Washington'], ['1 Main St, Mount Washington', 'Mount Washington'], ['1 Main St, Port Washington, NY', 'Port Washington'], ['1 Main St, West Virginia', 'West Virginia']]) assert.equal(typedCity(typed), city, typed);
  assert.equal(typedCity('1 Main St, Oregon 97201'), null);
  assert.equal(cityConflict('1 Main St, Saint Louis MO', '1 Main St, St Louis, MO 63101'), null);
  assert.equal(cityConflict('1 Main St, Portland Oregon 97201', '1 Main St, Portland, OR 97201'), null);
  assert.ok(cityConflict('1 Main St, Saint Louis MO', '1 Main St, Clayton, MO 63105'));
});

test('a match in another city is refused (the Santa Ana address once came back in South Gate)', () => {
  assert.deepEqual(cityConflict('100 W Example Ave, Santa Ana', '100 Santa Ana St, CA 90280'), { typed: 'Santa Ana', matched: null });
  assert.deepEqual(cityConflict('100 W Example Ave, Santa Ana', '100 Santa Ana St, South Gate, CA 90280'), { typed: 'Santa Ana', matched: 'South Gate' });
  assert.equal(cityConflict('100 W Example Ave, Santa Ana', '100 West Example Avenue, Santa Ana, CA 92704'), null);
  assert.equal(cityConflict('200 Sample Ave, Los Angeles, CA 90066', '200 Sample Avenue, Los Angeles, CA, 90066'), null);
  assert.equal(cityConflict('1 Main St', '1 Main St, Anywhere, CA 90000'), null, 'no city typed: nothing to compare');
  assert.equal(cityConflict('1 main st, santa ana', '1 Main St, SANTA ANA, CA'), null, 'case and spacing do not matter');
});

test('the one alias: "Los Angeles" for a county community, only in LA County and only with the same street', () => {
  assert.equal(cityConflict('300 Shore Ave, Los Angeles, CA 90291', '300 Shore Ave, Venice, CA 90291', { countyFips: '06037', sameStreet: true }), null);
  assert.ok(cityConflict('300 Shore Ave, Los Angeles, CA 90291', '300 Shore Ave, Venice, CA 90291', { countyFips: '06037', sameStreet: false }));
  assert.ok(cityConflict('300 Shore Ave, Los Angeles', '300 Shore Ave, Venice, CA', { countyFips: '06059', sameStreet: true }));
  assert.ok(cityConflict('300 Shore Ave, Venice', '300 Shore Ave, Los Angeles, CA', { countyFips: '06037', sameStreet: true }), 'the alias goes one way only');
  assert.equal(cityConflict('1 Main St, Santa Ana', '1 Main St', { sameStreet: true }), null, 'a match naming no city is accepted only with the same street');
});

test('the refusal sentence says "outside the area on file" and names both places', () => {
  const t = outsideAreaText({ typed: 'Santa Ana', matched: 'South Gate' }, '100 Santa Ana St, South Gate, CA 90280');
  assert.match(t, /^Outside the area on file/);
  assert.match(t, /South Gate/);
  assert.match(t, /Santa Ana/);
});

const NOW = '2026-12-19T00:00:00Z';
const SV = (value, tag = 'measured') => ({ value, tag, source: 'test', retrievedAt: null, confidence: 0.9 });
const LA = { country: 'US', state: 'CA', countyFips: '06037', county: 'Los Angeles County', city: 'Los Angeles' };
const HOUSE = { attributes: { jurisdiction: SV(LA), property_type: SV('single_family'), units: SV(1), bedrooms: SV(3), back_yard_sqft: SV(2111, 'estimated'), yard_area_sqft: SV(4403, 'estimated'), apn: SV('4250-000-000'), address: SV('1 Test St, Los Angeles, CA 90066') }, history: {} };

function summaryFor(profile) {
  const v = legalIncomeView(profile, { now: NOW, view: 'house', feasibility: {} });
  return buildSummary({ profile, address: '1 Test St, Los Angeles, CA 90066', residence: 'yes', feasibility: v.main.feasibility, ranking: v.main.ranking, opps: v.main.opps, now: NOW, netLo: 1, netHi: 2, grossLo: 3, grossHi: 4 });
}

test('summary: schema, address, parcel, per-option status, ranges, assumptions, sources and confidence', () => {
  const s = summaryFor(HOUSE);
  assert.equal(s.schema, SUMMARY_SCHEMA);
  assert.equal(s.parcelId, '4250-000-000');
  assert.equal(s.address, '1 Test St, Los Angeles, CA 90066');
  assert.deepEqual(s.realisticNet.centsPerYear, { low: 1, high: 2 });
  assert.deepEqual(s.grossPotential.centsPerYear, { low: 3, high: 4 });
  const room = s.options.find((o) => o.id === 'private_room');
  assert.equal(room.feasible, 'yes');
  assert.equal(room.legal.status, 'allowed');
  assert.ok(room.netCentsPerYear.low <= room.netCentsPerYear.high);
  assert.ok(room.grossCentsPerYear.high >= room.netCentsPerYear.high);
  assert.ok(room.assumptions.some((a) => a.key === 'priceCents' && a.assumed));
  assert.ok(room.sources.length > 0 && room.sources.every((u) => /^https:\/\//.test(u)));
  assert.ok(['low', 'medium', 'high'].includes(room.confidence));
  assert.equal(s.options.find((o) => o.id === 'backyard').feasible, 'unknown');
  assert.equal(s.property.units.value, 1);
});

test('summary carries no personal data and survives the link encoding', () => {
  const s = summaryFor(HOUSE);
  const text = JSON.stringify(s);
  assert.doesNotMatch(text, /@|owner_?name|email|phone|listing_?url|airbnb\.com\/rooms|token/i);
  // a link carries the compact form (the full one is copied or downloaded)
  const enc = encodeSummary(compactSummary(s));
  assert.match(enc, /^[A-Za-z0-9_-]+$/);
  assert.ok(enc.length < MAX_SUMMARY_CHARS);
  assert.deepEqual(decodeSummary(enc), compactSummary(s));
  assert.doesNotMatch(JSON.stringify(compactSummary(s)), /@|owner_?name|email|phone|listing_?url|airbnb\.com\/rooms|token/i);
  assert.equal(decodeSummary('not json!'), null);
  assert.equal(decodeSummary(encodeSummary({ schema: 'other', options: [] })), null);
  assert.equal(decodeSummary('A'.repeat(MAX_SUMMARY_CHARS + 1)), null);
});

test('hand-off: property key, ownership scope, reopen link and each option\'s price basis', async () => {
  const { reopenLink, scopeWord } = await import('../handoff-summary.js');
  const { whichPart } = await import('../lot-scope.js');
  const withKey = { attributes: { ...HOUSE.attributes, property_key: { ...SV('lac-ain:9990001001'), hidden: true } }, history: {} };
  const v = legalIncomeView(withKey, { now: NOW, view: 'house', feasibility: {} });
  const s = buildSummary({ profile: withKey, address: '1 Test St, Los Angeles, CA 90066', residence: 'yes', feasibility: v.main.feasibility, ranking: v.main.ranking, opps: v.main.opps, now: NOW, ownership: 'house' });
  assert.equal(s.propertyKey, 'lac-ain:9990001001');
  assert.equal(s.ownershipScope, 'whole');
  assert.deepEqual(s.rulesPlace, { city: 'Los Angeles', unincorporated: false, county: 'Los Angeles County' });
  const u = new URL(s.reopenLink);
  assert.equal(u.searchParams.get('parcel'), 'lac-ain:9990001001');
  assert.equal(u.searchParams.get('scope'), 'whole');
  assert.equal(new URLSearchParams(u.hash.slice(1)).get('address'), '1 Test St, Los Angeles, CA 90066');
  for (const o of s.options) if (o.assumptions.some((x) => x.key === 'priceCents')) assert.ok(['default assumption', 'listed asking price', 'area rent', 'commercial comparison', 'owner'].includes(o.priceBasis), o.id);
  assert.equal(scopeWord(whichPart({ homes: 3, answer: { scope: 'unit' } }), 'condo'), 'unit');
  assert.equal(scopeWord(whichPart({ homes: 1 }), null), null);
  assert.equal(scopeWord(whichPart({ homes: 3 }), 'building'), null, 'unsaid');
  assert.equal(reopenLink({ propertyKey: null, address: 'x', scope: null }), null);
  assert.equal(new URL(reopenLink({ propertyKey: 'lac-ain:9990001002', address: '2 Test St', scope: 'unit', unit: '4' })).searchParams.get('unit'), '4');
  assert.equal(buildSummary({ profile: HOUSE, address: 'x', residence: 'yes', feasibility: v.main.feasibility, ranking: [], opps: [], now: NOW }).reopenLink, null);
});

test('url: scope and unit are kept only in their exact forms and read back strictly', async () => {
  const { scopeFrom } = await import('../url-switches.js');
  assert.equal(keptSearch('?feasible=1&scope=unit&unit=4B&price=9'), '?feasible=1&scope=unit&unit=4B');
  assert.equal(keptSearch('?scope=whole&unit=4'), '?scope=whole');
  assert.equal(keptSearch('?scope=all'), '');
  assert.equal(keptSearch('?scope=unit&unit=<x>'), '?scope=unit');
  assert.equal(keptSearch('?scope=unit&scope=whole'), '');
  assert.deepEqual(scopeFrom('scope=unit&unit=12'), { scope: 'unit', unit: '12' });
  assert.equal(scopeFrom('feasible=1'), null);
});

test('compact summary: same schema, fits the 16,000-character link, sources by id in one table; City Pretty link', async () => {
  const { compactSummary, cityPrettyLink, COMPACT_FORM_VERSION } = await import('../handoff-summary.js');
  const withKey = { attributes: { ...HOUSE.attributes, property_key: { ...SV('lac-ain:9990001001'), hidden: true } }, history: {} };
  const v = legalIncomeView(withKey, { now: NOW, view: 'house', feasibility: {} });
  const full = buildSummary({ profile: withKey, address: '1 Test St, Los Angeles, CA 90066', residence: 'yes', feasibility: v.main.feasibility, ranking: v.main.ranking, opps: v.main.opps, now: NOW, ownership: 'house', linkScope: { scope: 'whole', unit: null } });
  // make it big: long prose on every option, as the live page has
  for (const o of full.options) { o.assumptions = o.assumptions.map((x) => ({ ...x, source: 'x'.repeat(900) })); o.sources = [...o.sources, 'https://example.org/a', 'https://example.org/b']; }
  assert.ok(encodeSummary(full).length > MAX_SUMMARY_CHARS, 'the full form is over the link limit in this test');
  const c = compactSummary(full);
  assert.equal(c.schema, SUMMARY_SCHEMA);
  assert.equal(c.form, 'compact');
  assert.equal(c.formVersion, COMPACT_FORM_VERSION);
  assert.ok(encodeSummary(c).length <= MAX_SUMMARY_CHARS);
  assert.deepEqual(decodeSummary(encodeSummary(c)).options.map((o) => o.id), c.options.map((o) => o.id));
  for (const o of c.options) for (const id of o.sourceIds) assert.match(c.sourceTable[id], /^https:\/\//);
  assert.equal(c.propertyKey, 'lac-ain:9990001001');
  assert.deepEqual(c.ownershipScopeFromLink, { scope: 'whole', unit: null });
  assert.equal(c.options.every((o) => !('assumptions' in o)), true);
  const link = cityPrettyLink(full);
  assert.match(link, /^https:\/\/city-pretty-phi\.vercel\.app\/#es=[A-Za-z0-9_-]+$/);
  assert.equal(MAX_SUMMARY_CHARS, 16000);
});
