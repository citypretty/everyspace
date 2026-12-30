// Los Angeles County lots with more than one home: each home is priced by its own building's assessor record (every record here is invented).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { laAssessor } from '../providers/la-assessor.js';
import { createRegistry } from '../providers/registry.js';
import { buildPropertyProfile } from '../property-profile.js';
import { withIdentity } from '../identity-profile.js';
import { resolveProperty } from '../property-identity.js';
import { zipRents } from '../providers/hud-safmr.js';
import { buildSpaces } from '../spaces.js';
import { encodePicks, readPicks, draftsFrom } from '../space-drafts.js';
import { ownerConfirmed } from '../provenance.js';
import { countyProfile } from '../../estimate/county-path.js';
import { withHtml } from '../../estimate/your-spaces.js';

const NOW = '2026-12-30T00:00:00.000Z', RING = [[-118.19, 34.11], [-118.1898, 34.11], [-118.1898, 34.1104], [-118.19, 34.1104], [-118.19, 34.11]];
const TWO = { UseCode: '0200', UseDescription: 'Two Units' }, THREE = { UseCode: '0300', UseDescription: 'Three Units (Any Combination)' }, ONE = { UseCode: '0100', UseDescription: 'Single' };
/** An assessor row: one [units, bedrooms, sq ft, year] per building. */
const row = (use, ...buildings) => ({ AIN: '9999000001', APN: '9999-000-001', SitusHouseNo: '9999', SitusDirection: '', SitusStreet: 'EXAMPLE AVE', SitusCity: 'LOS ANGELES CA', SitusZIP: '90042', SitusFullAddress: '9999 EXAMPLE AVE LOS ANGELES CA 90042', TaxRateCity: 'LOS ANGELES', UseType: 'Residential', 'Shape.STArea()': 7000, ...use,
  ...Object.fromEntries(buildings.flatMap(([u, b, s, y], i) => [[`Units${i + 1}`, u], [`Bedrooms${i + 1}`, b], [`SQFTmain${i + 1}`, s], [`YearBuilt${i + 1}`, y], [`Bathrooms${i + 1}`, 1]])) });
/** The whole way: the layer's answer, the lookup, the shared identity, HUD's rents for ZIP 90042 (1: 2410, 2: 2970, 3: 3770, 4: 4220). */
async function lot(a, { answers = {}, change = {}, geometry = null, rentsOk = true } = {}) {
  const fetch = async () => new Response(JSON.stringify({ features: [{ attributes: a, geometry: { rings: [RING] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  const pj = await buildPropertyProfile({ address: '9999 Example Ave, Los Angeles, CA 90042', lat: 34.1102, lng: -118.1899 }, { registry: createRegistry().register(laAssessor), fetch, now: NOW });
  const id = await resolveProperty({ parcel: '9999000001' }, { fetch, now: NOW });
  const p = withIdentity(countyProfile(pj, NOW), id.property, NOW), profile = { ...p, attributes: { ...p.attributes, ...change } };
  const rents = rentsOk ? await zipRents('90042', {}, profile) : { ok: false };
  const r = buildSpaces({ profile, geometry, rents, city: null, answers });
  return { r, at: profile.attributes, fields: pj.fields, units: r.spaces.find((s) => s.id === 'units'), second: r.spaces.find((s) => s.id === 'second_home'), drafts: () => draftsFrom({ profile, geometry, rents, picks: readPicks(encodePicks(r, answers, profile)) }) };
}
const AWAY = { answers: { liveHere: false } };
const D31 = row(TWO, [1, 3, 1400, '1948'], [1, 1, 600, '1960']), D22 = row(TWO, [1, 2, 1000, '1948'], [1, 2, 1000, '1948']), T421 = row(THREE, [1, 4, 1800, '1948'], [1, 2, 900, '1950'], [1, 1, 500, '1960']);
const D3x = row(TWO, [1, 3, 1400, '1948'], [1, 0, 600, '1960']), B2 = row(TWO, [2, 4, 2000, '1948']), T3B2 = row(THREE, [1, 3, 1400, '1948'], [2, 4, 1500, '1960']);

test('the lookup keeps each building\'s own record beside the totals', async () => {
  const { at, fields } = await lot(D31);
  assert.deepEqual([at.bedrooms.value, at.units.value, at.living_area_sqft.value], [4, 2, 2000], 'the totals stay');
  assert.deepEqual(at.building_records.value, [{ building: 1, units: 1, beds: 3, sqft: 1400, year: 1948 }, { building: 2, units: 1, beds: 1, sqft: 600, year: 1960 }]);
  assert.equal(at.building_records.hidden, true); assert.match(fields.building_records.source, /Assessor/);
  for (const a of [row(ONE, [1, 3, 1400, '1948']), row(ONE, [1, 3, 1400, '1948'], [null, 1, 500, '1960'])]) { const one = await lot(a); assert.ok(!('building_records' in one.at) && !('building_records' in one.fields)); }
});

test('a 3-bedroom and a 1-bedroom home: each at its own rent, and the total both ways', async () => {
  const { r, units } = await lot(D31);
  assert.match(units.detail, /^2 homes on record: 3-bedroom \$3,770; 1-bedroom \$2,410; you keep one$/); assert.equal(units.tag, null);
  assert.deepEqual(r.best.livesIn, [{ home: 'the 3-bedroom', total: 2410 }, { home: 'the 1-bedroom', total: 3770 }]);
  assert.deepEqual([r.best.total, units.uses[0].monthly, units.uses[0].most], [2410, 2410, 3770]);
  const lines = units.uses[0].sources.map((s) => s.text);
  assert.ok(lines.some((t) => /^Assessor record of building 1: 1 home, 3 bedrooms, 1,400 sq ft, built 1948/.test(t)) && lines.some((t) => /^Assessor record of building 2: 1 home, 1 bedroom, 600 sq ft, built 1960/.test(t)));
  assert.ok(units.uses[0].sources.every((s) => /^https:/.test(s.url)));
  const away = await lot(D31, AWAY);
  assert.deepEqual([away.r.best.total, away.r.best.livesIn, away.units.label], [3770 + 2410, undefined, '2 homes to rent']);
});

test('two alike: the same figures as before, and one total', async () => {
  const { r, units } = await lot(D22);
  assert.deepEqual([r.best.total, r.best.livesIn, units.uses[0].each, (await lot(D22, AWAY)).r.best.total], [2970, undefined, 2970, 5940]);
  assert.match(units.detail, /^2 homes on record: 2-bedroom \$2,970 each; you keep one$/);
});

test('three homes of 4, 2 and 1 bedrooms', async () => {
  const { r } = await lot(T421);
  assert.deepEqual(r.best.livesIn, [{ home: 'the 4-bedroom', total: 5380 }, { home: 'the 2-bedroom', total: 6630 }, { home: 'the 1-bedroom', total: 7190 }]);
  assert.equal((await lot(T421, AWAY)).r.best.total, 9600);
});

const B4_2 = row(THREE, [1, 4, 1800, '1948'], [2, 2, 1100, '1960']), B1_6 = row(THREE, [1, 1, 500, '1948'], [2, 6, 2400, '1960']);
const NONE = 'bedrooms assumed \u2014 not on record for this building';

test('a building with no bedroom count: the low assumption, said and tagged, never the lot\'s average', async () => {
  const live = await lot(D3x), x = await lot(D3x, AWAY);
  assert.deepEqual([x.r.best.total, x.units.tag], [3770 + 2410, NONE]);
  assert.equal(x.units.detail, `2 homes on record: 3-bedroom $3,770; 1 home in Building 2 \u2014 600 sq ft $2,410, ${NONE}`);
  assert.match(x.units.basis, /, 1 assumed where that record gives none$/);
  assert.deepEqual(live.r.best.livesIn, [{ home: 'the 3-bedroom', total: 2410 }, { home: 'the home in Building 2 \u2014 600 sq ft', total: 3770 }]);
  assert.deepEqual(x.drafts().map((d) => [d.title, d.price, d.mark]), [['3-bedroom home to rent', 3770, null], ['Home to rent', 2410, NONE]]);
  assert.match((await lot(row(TWO, [1, 3, 1400, '1948'], [1, 0, 0, '1960']), AWAY)).units.detail, /1 home in Building 2 \$2,410, /, 'no size on record, none shown');
});

test('a building of several homes with a count: that building\'s own average, never the lot\'s', async () => {
  const a = await lot(B4_2, AWAY), b = await lot(B1_6, AWAY);
  assert.deepEqual([a.r.best.total, a.units.tag], [4220 + 2 * 2410, null]);
  assert.match(a.units.detail, /2 homes in Building 2 \u2014 1,100 sq ft \$2,410 each, this building's average \(2 bedrooms across 2 homes on record\)$/);
  assert.deepEqual([b.r.best.total, b.units.tag], [2410 + 2 * 3770, null]);
  assert.match(b.units.detail, /\$3,770 each, this building's average \(6 bedrooms across 2 homes on record\)$/);
  const t = await lot(T3B2, AWAY);
  assert.equal(t.r.best.total, 3770 + 2 * 2970);
  assert.match(t.units.detail, /this building's average \(4 bedrooms across 2 homes on record\)/);
  assert.equal((await lot(row(THREE, [1, 3, 1400, '1948'], [2, 3, 1500, '1960']))).units.tag, 'bedrooms averaged', '3 across 2 is not exact');
  const two = await lot(B2);
  assert.deepEqual([two.r.best.total, two.r.best.livesIn, (await lot(B2, AWAY)).r.best.total], [2970, undefined, 5940], 'one building of two homes: the figures stay');
  assert.equal(two.units.detail, "2 homes on record: 2 homes in Building 1 \u2014 2,000 sq ft $2,970 each, this building's average (4 bedrooms across 2 homes on record); you keep one");
});

test('the "Up to" line names the home it assumes you live in', async () => {
  const line = async (a) => { const { r } = await lot(a); return withHtml({ ...r, withAdditions: { ids: ['x'], added: 100, total: r.best.total + 100, costLow: 1, costHigh: 2 }, additions: [{ id: 'x', cost: {} }] }); };
  assert.match(await line(D31), /a month<\/strong> if you live in the 1-bedroom home \([^)]*if you live in the 3-bedroom home\)/);
  assert.match(await line(D3x), /a month<\/strong> if you live in the home in Building 2 \u2014 600 sq ft \(/);
});

test('a second home on record is not also a "Possible second home"; one the record counts no home in still is', async () => {
  for (const a of [D31, D22, D3x]) for (const answers of [{}, { liveHere: false }, { bedrooms: 2 }]) assert.equal((await lot(a, { answers })).second, undefined);
  assert.match((await lot(row(TWO, [2, 3, 1400, '1948'], [0, 1, 600, '1960']))).second.label, /^Possible second home/);
  assert.match((await lot(row(ONE, [1, 3, 1400, '1948'], [0, 1, 600, '1960']))).second.label, /^Possible second home/);
});

test('the owner\'s own word still decides, and a confirmed second home gives the total both ways too', async () => {
  assert.equal((await lot(D31, { answers: { bedrooms: 2 } })).r.best.total, 2970);
  assert.equal((await lot(D31, { change: { bedrooms: ownerConfirmed(6, { at: NOW }) } })).r.best.total, 3770, 'their total is averaged, as before');
  const yes = await lot(D31, { change: { adu_present: ownerConfirmed(true, { at: NOW }) } });
  assert.match(yes.second.label, /^Second home on the lot/); assert.equal(yes.units, undefined);
  assert.deepEqual(yes.r.best.livesIn, [{ home: 'the 3-bedroom', total: 2410 }, { home: 'the 1-bedroom', total: 3770 }]);
});

test('records that do not add up to the count on file change nothing; no rents, no figures', async () => {
  const off = await lot(D31, { change: { units: { value: 3, tag: 'measured', source: 'Another source' } } });
  assert.match(off.units.detail, /about 1 bedroom each/); assert.equal(off.r.best.livesIn, undefined);
  const none = await lot(D31, { rentsOk: false });
  assert.deepEqual([none.r.best.total, none.units.uses[0].monthly, none.r.best.livesIn], [0, null, undefined]); assert.doesNotMatch(none.units.detail, /\$/);
});

test('draft listings: one for each size of home, at its own rent, adding up to the card\'s total', async () => {
  const live = await lot(D31), away = await lot(D31, AWAY), big = await lot(T3B2, AWAY);
  assert.deepEqual(live.drafts().map((d) => [d.title, d.price, d.mark]), [['1-bedroom home to rent', 2410, 'if you live in the 3-bedroom']]);
  assert.deepEqual(away.drafts().map((d) => [d.space, d.title, d.price, d.mark]), [['units-1', '3-bedroom home to rent', 3770, null], ['units-2', '1-bedroom home to rent', 2410, null]]);
  assert.deepEqual(big.drafts().map((d) => [d.title, d.quantity, d.price, d.mark]), [['3-bedroom home to rent', 1, 3770, null], ['Home to rent', 2, 2970, null]]);
  for (const x of [live, away, big]) assert.equal(x.drafts().reduce((t, d) => t + d.price * d.quantity, 0), x.r.best.total);
});

test('with a garage and additions, every total for the home lived in moves by the same rent', async () => {
  const R = JSON.parse(readFileSync(new URL('./fixtures/spaces-recorded.json', import.meta.url), 'utf8'));
  const { r } = await lot(D31, { geometry: R.duplex.geometry });
  assert.equal(r.best.livesIn[0].total, r.best.total); assert.equal(r.best.livesIn[1].total - r.best.livesIn[0].total, 3770 - 2410);
});
