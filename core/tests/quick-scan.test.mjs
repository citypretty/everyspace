// estimate/quick-scan.js: the estimator's lookup behind one call, for the Host Console. SYNTHETIC fixtures only (invented addresses; each
// fixture has a `_fixture_note`), every request answered by an injected fetch: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scanProperty, summarizeScanProfile } from '../../estimate/quick-scan.js';
import { measureFromGeometry } from '../measure.js';
import { NOT_CHECKED } from '../provenance.js';
import { runCountyPath, settleProfile, mergeProfile } from '../../estimate/county-path.js';
import { identifyOpportunities, defaultResourceCapacity } from '../opportunities.js';
import { legalIncomeView } from '../legal-income.js';
import { priceInputs } from '../price-inputs.js';
import { askingInputs, loadAskingLib } from '../asking-inputs.js';
/** the fictional table (core/tests/fixtures/asking-prices-fictional.js): the real aggregates are not in the repository */
const FICTIONAL = './tests/fixtures/asking-prices-fictional.js', FICTIONAL_CENTRES = './tests/fixtures/feature-values-fictional.js';
/** a scan with listed asking prices opted in, from the fictional table (the default scan has them OFF: see the tests at the end of this file) */
const scanListed = (address, deps = {}) => scanProperty(address, { listedPrices: true, askingSource: FICTIONAL, centresSource: FICTIONAL_CENTRES, ...deps });
/** The estimator's default (feasibility) selection, with the listed asking prices when given. */
const feasOpts = (profile, view, asking = null) => ({ assumptions: {}, demand: {}, ...priceInputs({ profile, now: NOW, view, asking }) });

const NOW = '2026-11-27T12:00:00Z';
const SFR = '4321 Example Ave, Los Angeles, CA 90099';
const CONDO = '7700 Sample Ct, Los Angeles, CA 90098';
const BLDG = '8800 Fixture Way, Los Angeles, CA 90097';
const UNKNOWN = '1 Nowhere Rd, Faketown, CA 90000';
const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const FILES = {
  sfr: ['synthetic-cams-sfr.json', 'synthetic-assessor-sfr.json', 'synthetic-lariac-sfr.json'],
  condo: ['synthetic-cams-condo.json', 'synthetic-assessor-condo-complex.json', 'synthetic-lariac-condo.json'],
  building: ['synthetic-cams-apartments.json', 'synthetic-assessor-apartments.json', 'synthetic-lariac-apartments.json'],
};
const FACT_ORDER = ['lot_area_sqft', 'living_area_sqft', 'bedrooms', 'bathrooms', 'year_built', 'driveway_area_sqft', 'front_yard_sqft', 'usable_front_yard_sqft', 'back_yard_sqft', 'usable_yard_sqft', 'roof_area_sqft', 'pool_present'];
const STEP_KEYS = ['address', 'lot', 'buildings', 'photo', 'ideas'];

/** The county parcel layer's answer to identity queries, when a test sets one. */
let identityLayer = null;
/** The LA County services answered from the fixtures; Overpass with no features; everything else (photo, Overture, Nominatim) "not here". */
function world(kind) {
  const files = FILES[kind];
  const calls = [];
  const f = async (url) => {
    const u = String(url); calls.push(u);
    const d = decodeURIComponent(u);
    // the shared identity's parcel queries (core/property-identity.js): 'not answered' here unless a test gives a layer, so these
    // scenarios run on the county lookup as before and the result says the parcel was not checked
    if (d.includes('LACounty_Parcel') && /outFields=AIN,APN,SitusHouseNo/.test(d)) return identityLayer ? json(identityLayer(new URL(u).searchParams)) : json({ error: { code: 503, message: 'not answered in this test' } });
    if (d.includes('CAMS_Locator')) return files ? json(fx(`providers/${files[0]}`)) : json({ candidates: [] });
    if (files && d.includes('LACounty_Parcel')) return json(fx(`providers/${files[1]}`));
    if (files && d.includes('LARIAC')) return json(fx(`providers/${files[2]}`));
    if (d.includes('overpass')) return json(fx('parcel/overpass-no-features.json'));
    if (d.includes('nominatim')) return json([]);
    return json({}, 404);
  };
  f.calls = calls;
  return f;
}

/** The same figures straight from /core: the lookup settled, then the one legal-income pipeline the estimator page calls too. */
async function direct(address, kind, queryOpts, answers = {}) {
  const c = await runCountyPath(address, { fetch: world(kind), now: NOW, ...(queryOpts ? { queryOpts } : {}) });
  assert.equal(c.kind, 'ok');
  const profile = await settleProfile(c);
  const outlines = await c.pending.find((part) => part.part === 'buildings').promise;
  const view = answers.view ?? null;
  const asking = answers.asking === false ? null : askingInputs(profile, { view }, await loadAskingLib(FICTIONAL, FICTIONAL_CENTRES)).asking;
  const L = legalIncomeView(profile, { now: NOW, view, residence: answers.residence ?? null, rulePlace: answers.rulePlace ?? '', feasibility: feasOpts(profile, view, asking) });
  return { profile, geometry: outlines.geometry, L };
}

test('pool and bus stops: with the official sources and the map server all unable to answer, "could not check", and never over a value', async () => {
  // a use code that says nothing about a pool; the Caltrans stop layer answers 404 in this world
  const base = world('sfr'), down = async (u, i) => {
    if (String(u).includes('overpass')) return json({}, 429);
    const r = await base(u, i);
    return new Response((await r.text()).replace(/("UseCode"\s*:\s*)"\w+"/g, '$1"010C"'), { status: r.status });
  };
  const c = await runCountyPath(SFR, { fetch: down, now: NOW }), at = (await settleProfile(c)).attributes;
  for (const k of ['pool_present', 'transit_distance_m']) assert.deepEqual([at[k].value, at[k].tag, at[k].note], [null, 'unavailable', NOT_CHECKED], k);
  const kept = mergeProfile({ attributes: { pool_present: { value: true, tag: 'estimated', source: 'x' } }, history: {} }, { pool_present: at.pool_present }, {}, NOW);
  assert.equal(kept.attributes.pool_present.value, true);
});

test('pool and bus stop: a pool on the county record and a Caltrans stop do not wait for a silent map server', async () => {
  const base = world('sfr');
  const f = async (u, i) => {
    if (String(u).includes('overpass')) return new Promise((_r, reject) => i.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    if (String(u).includes('CA_Transit_Stops')) { const [x, y] = new URL(u).searchParams.get('geometry').split(',').map(Number); return json({ features: [{ attributes: { stop_name: 'EXAMPLE STOP', agency: 'Example Transit' }, geometry: { x, y: y + 0.001 } }] }); }
    const r = await base(u, i);
    return new Response((await r.text()).replace(/("UseCode"\s*:\s*)"\w+"/g, '$1"0101"'), { status: r.status });
  };
  const c = await runCountyPath(SFR, { fetch: f, now: NOW, extrasCapMs: 3000 }), t = Date.now();
  const { attrs } = await c.pending.find((p) => p.part === 'extras').promise;
  assert.ok(Date.now() - t < 1500);
  assert.equal(attrs.transit_distance_m.source, 'Caltrans California Transit Stops');
  assert.equal(attrs.pool_present.source, 'LA County Assessor use code');
});

/** Every number written in a text ("2,800", "1.5"), as numbers. */
const numbersIn = (t) => (String(t).match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((s) => Number(s.replace(/,/g, '')));
/** Every finite number in the profile's attribute values (looking inside objects), rounded the way the texts show them. */
function profileNumbers(profile) {
  const out = new Set();
  const walk = (v) => { if (typeof v === 'number' && Number.isFinite(v)) out.add(Math.round(v * 100) / 100); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  for (const a of Object.values(profile.attributes)) if (a && a.tag !== 'unavailable') walk(a.value);
  return out;
}

test('a house: facts in the stated order, no side yard, estimated texts start with "about", only looked-up values', async () => {
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  const { profile } = await direct(SFR, 'sfr');
  assert.equal(r.ok, true); assert.equal(r.needsUnit, null); assert.equal(r.type, 'house');
  assert.equal(r.address, '4321 Example Ave, Los Angeles, CA, 90099');
  assert.deepEqual(r.parts, { street: '4321 Example Ave', city: 'Los Angeles', state: 'CA', zip: '90099' });
  const keys = r.facts.map((f) => f.key);
  assert.deepEqual(keys, FACT_ORDER.filter((k) => keys.includes(k)), 'stated order');
  assert.ok(['lot_area_sqft', 'living_area_sqft', 'bedrooms', 'bathrooms', 'year_built', 'front_yard_sqft', 'back_yard_sqft', 'roof_area_sqft'].every((k) => keys.includes(k)), keys.join());
  assert.ok(!keys.includes('side_yard_sqft'));
  assert.ok(r.facts.every((f) => !/side/i.test(f.key) && !/side/i.test(f.label)));
  for (const f of r.facts) {
    const a = profile.attributes[f.key];
    assert.ok(a && a.tag !== 'unavailable' && a.value !== null, f.key);
    assert.equal(f.value, a.value, f.key); assert.equal(f.tag, a.tag, f.key); assert.equal(f.source, a.source, f.key);
    assert.notEqual(f.value, 0, f.key);
    if (f.tag === 'estimated' && typeof f.value === 'number') assert.match(f.text, /^about /, f.key); else assert.doesNotMatch(f.text, /^about /, f.key);
    assert.equal(f.unit, /_sqft$/.test(f.key) ? 'sqft' : null, f.key);
  }
  assert.deepEqual(r.facts.find((f) => f.key === 'living_area_sqft'), { key: 'living_area_sqft', label: 'Home size', value: 2800, unit: 'sqft', text: '2,800 sq ft', tag: 'measured', source: profile.attributes.living_area_sqft.source });
  assert.equal(r.facts.find((f) => f.key === 'bedrooms').text, '3');
  assert.ok(r.facts.some((f) => f.tag === 'estimated'), 'the fixture has estimated values to check');
  assert.equal(r.facts.find((f) => f.key === 'front_yard_sqft').label, 'Front yard (with driveway)');
  assert.equal(r.facts.find((f) => f.key === 'usable_front_yard_sqft').label, 'Usable front yard');
});

test('a scan returns the settled profile and the measured geometry for the photo', async () => {
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  const { profile, geometry } = await direct(SFR, 'sfr');
  assert.ok(geometry.parcel && geometry.buildings.length, 'the lookup supplied outlines');
  // the listed asking prices the scan found ride with the profile (the same rule as the estimator page: core/asking-inputs.js)
  assert.deepEqual(r.profile, { ...profile, geometry, asking: askingInputs(profile, { view: 'house' }, await loadAskingLib(FICTIONAL, FICTIONAL_CENTRES)).asking });
  assert.deepEqual(summarizeScanProfile(r.profile, { type: r.type, now: NOW }), { profile: r.profile, facts: r.facts, ideas: r.ideas, income: r.income });
});

test('edited geometry values can rebuild facts and ranges, with the looked-up profile available for Reset', async () => {
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  const edited = structuredClone(r.profile.geometry);
  const ring = edited.parcel.coordinates[0];
  ring[1][0] -= 0.00003;
  const measurements = measureFromGeometry(edited, { now: NOW });
  const owner = { lot_area_sqft: { value: measurements.lot_area_sqft, unit: 'sqft' } };
  const changed = summarizeScanProfile(r.profile, { type: r.type, owner, now: NOW });
  const fact = (scan, key) => scan.facts.find((f) => f.key === key);
  assert.notEqual(fact(changed, 'lot_area_sqft').value, fact(r, 'lot_area_sqft').value);
  assert.equal(fact(changed, 'lot_area_sqft').value, measurements.lot_area_sqft);
  assert.equal(fact(changed, 'lot_area_sqft').tag, 'owner-confirmed');
  assert.equal(changed.profile.geometry, r.profile.geometry);
  assert.deepEqual(fact(changed, 'bedrooms'), fact(r, 'bedrooms'));
  const L = legalIncomeView(changed.profile, { now: NOW, view: r.type, feasibility: feasOpts(changed.profile, r.type, r.profile.asking) });
  for (const idea of changed.ideas) {
    const row = L.main.ranking.find((x) => x.id === idea.key);
    assert.equal(idea.lowCents, row.status === 'estimated' ? row.netLowCentsPerYear : null, idea.key);
    assert.equal(idea.highCents, row.status === 'estimated' ? row.netHighCentsPerYear : null, idea.key);
  }
  assert.deepEqual(summarizeScanProfile(r.profile, { type: r.type, now: NOW }).facts, r.facts);
});

test('a measured zero usable front yard is shown, while missing usable front yard is left out', async () => {
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  const { facts } = summarizeScanProfile(r.profile, { type: r.type, now: NOW, owner: { usable_front_yard_sqft: { value: 0 } } });
  assert.equal(facts.find((f) => f.key === 'usable_front_yard_sqft').text, '0 sq ft');
  const { usable_front_yard_sqft: _missing, ...attributes } = r.profile.attributes;
  assert.ok(!summarizeScanProfile({ ...r.profile, attributes }, { type: r.type, now: NOW }).facts.some((f) => f.key === 'usable_front_yard_sqft'));
});

test('a house: ideas are the estimator\'s legal net figures to the cent, easy first, then highest range, then label; no permit or building work', async () => {
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  const { L } = await direct(SFR, 'sfr', undefined, { view: 'house' });
  const invest = new Set(L.main.opt.investments);
  assert.ok(invest.size >= 1, 'the fixture has permit / building-work ideas (entire home, rooftop solar) to leave out');
  const expected = L.main.opps.filter((o) => !invest.has(o.id));
  assert.deepEqual(r.ideas.map((i) => i.key).sort(), expected.map((o) => o.id).sort());
  for (const i of r.ideas) {
    const row = L.main.ranking.find((x) => x.id === i.key);
    assert.equal(i.lowCents, row.status === 'estimated' ? row.netLowCentsPerYear : null, i.key);
    assert.equal(i.highCents, row.status === 'estimated' ? row.netHighCentsPerYear : null, i.key);
    const o = L.main.opps.find((x) => x.id === i.key);
    assert.equal(i.basis, o.basis); assert.equal(i.label, o.label); assert.equal(i.easy, o.basis === 'existing' || o.basis === 'setup');
    assert.ok(!['permit', 'construction'].includes(i.basis), i.key);
    assert.ok(!invest.has(i.key), i.key);
  }
  assert.ok(r.ideas.filter((i) => i.highCents !== null).length >= 2 && r.ideas.every((i) => i.highCents === null || Number.isInteger(i.highCents)));
  for (let k = 1; k < r.ideas.length; k++) {
    const a = r.ideas[k - 1], b = r.ideas[k];
    const np = (x) => (x.net?.status === 'not_permitted' ? 1 : 0);
    const ok = (a.easy && !b.easy) || (a.easy === b.easy && (np(a) < np(b) || (np(a) === np(b) && ((a.highCents ?? -Infinity) > (b.highCents ?? -Infinity) || ((a.highCents ?? -Infinity) === (b.highCents ?? -Infinity) && a.label <= b.label)))));
    assert.ok(ok, `${a.key} before ${b.key}`);
  }
  assert.equal(r.ideas.find((i) => i.key === 'private_room').why, 'The records show 3 bedrooms.');
});

test('no number appears in any why or text that is not in the profile', async () => {
  for (const [addr, kind, extra] of [[SFR, 'sfr', {}], [BLDG, 'building', {}], [CONDO, 'condo', { unit: '18' }]]) {
    const r = await scanListed(addr, { fetch: world(kind), now: NOW, ...extra });
    const { profile } = await direct(addr, kind, extra.unit ? { unit: extra.unit } : undefined);
    const known = profileNumbers(profile);
    for (const s of [...r.facts.map((f) => f.text), ...r.ideas.map((i) => i.why)]) for (const n of numbersIn(s)) assert.ok(known.has(n), `${kind}: ${n} in "${s}"`);
    for (const i of r.ideas) assert.ok(i.why === '' || /^[A-Z].*\.$/.test(i.why), i.why);
  }
});

test('an address the fixtures do not know: ok false, nothing invented', async () => {
  const steps = [];
  const r = await scanListed(UNKNOWN, { fetch: world(null), now: NOW, onProgress: (s) => steps.push(s) });
  // the parcel layer did not answer the identity question here: said so (not checked), and the older lookup found nothing either
  assert.deepEqual(r, { ok: false, needsUnit: null, address: UNKNOWN, parts: { street: '1 Nowhere Rd', city: 'Faketown', state: 'CA', zip: '90000' }, type: null, facts: [], ideas: [], profile: null,
    identity: { status: 'not_checked', code: 'service_error', key: null, reason: 'The county parcel service did not answer (service error: not answered in this test). Nothing is assumed.', scope: null, candidates: [] } });
  assert.deepEqual(steps.map((s) => `${s.key}:${s.done}`), ['address:false', 'address:true']);
  // a lookup whose every request fails is the same plain answer, never a throw
  const broken = await scanListed(SFR, { fetch: async () => { throw new TypeError('network down'); }, now: NOW });
  assert.equal(broken.ok, false); assert.deepEqual(broken.facts, []); assert.deepEqual(broken.ideas, []); assert.equal(broken.type, null);
  assert.equal((await scanListed('   ', { fetch: world('sfr'), now: NOW })).ok, false);
});

test('an address with several homes: needsUnit; a second call with the unit returns that condo', async () => {
  const f = world('condo');
  const r = await scanListed(CONDO, { fetch: f, now: NOW });
  assert.equal(r.ok, true); assert.equal(r.type, null); assert.deepEqual(r.facts, []); assert.deepEqual(r.ideas, []);
  assert.equal(r.profile, null, 'there is no selected unit yet');
  assert.equal(r.needsUnit.unitCount, 12);
  assert.deepEqual(r.needsUnit.units.map((u) => u.unit), ['1', '2', '2B', '3', '4', '5', '6', '7', '9', '10', '11', '18']);
  assert.equal(r.needsUnit.units[0].label, 'Unit 1');
  assert.ok(!f.calls.some((u) => /LARIAC|planetarycomputer|overturemaps/.test(u)), 'nothing beyond the locator and the county record is asked');
  const c = await scanListed(CONDO, { fetch: world('condo'), now: NOW, unit: r.needsUnit.units.at(-1).unit });
  assert.equal(c.ok, true); assert.equal(c.needsUnit, null); assert.equal(c.type, 'condo');
  assert.deepEqual(c.facts.map((x) => [x.key, x.value]), [['living_area_sqft', 980], ['bedrooms', 1], ['bathrooms', 1], ['year_built', 1982]]);
  assert.ok(!c.facts.some((x) => ['lot_area_sqft', 'front_yard_sqft', 'back_yard_sqft', 'roof_area_sqft', 'driveway_area_sqft'].includes(x.key)), 'shared facts are not the owner\'s');
  assert.equal(c.ideas.find((i) => i.key === 'private_room')?.why, 'The records show 1 bedroom.');
  // a unit typed in the address works the same way
  const typed = await scanListed('7700 Sample Ct Apt 18, Los Angeles, CA 90098', { fetch: world('condo'), now: NOW });
  assert.deepEqual(typed.facts, c.facts); assert.equal(typed.type, 'condo');
  // "the whole building" instead: the estimator's county path asks the county for the summed record (no single parcel number)
  const whole = await scanListed(CONDO, { fetch: world('condo'), now: NOW, ownerType: 'building' });
  // defect D7 fixed: the whole building is the unit records added up on the shared lot (it used to hand over to the older path and come back empty)
  assert.equal(whole.needsUnit, null); assert.equal(whole.ok, true); assert.equal(whole.type, 'building');
  const wf = Object.fromEntries(whole.facts.map((x) => [x.key, x.value]));
  assert.ok(wf.living_area_sqft > 980 && wf.bedrooms > 1, 'sums of the unit records, not one unit');
});

test('ownerType: what the owner says they own decides the type', async () => {
  const b = await scanListed(BLDG, { fetch: world('building'), now: NOW, ownerType: 'building' });
  assert.equal(b.ok, true); assert.equal(b.type, 'building');
  const h = await scanListed(SFR, { fetch: world('sfr'), now: NOW, ownerType: 'house', unit: '4' });
  assert.equal(h.type, 'house', 'a house owner\'s unit is ignored, as on the estimator page');
});

test('an apartment building: the unit option that needs a permit is not listed', async () => {
  const r = await scanListed(BLDG, { fetch: world('building'), now: NOW });
  assert.equal(r.type, 'building');
  assert.ok(!r.ideas.some((i) => i.key === 'apartment_unit' || i.key === 'entire_home'));
  assert.ok(r.ideas.every((i) => !['permit', 'construction'].includes(i.basis)));
});

test('onProgress: the five steps in order, each started then ended once, with owner words', async () => {
  const steps = [];
  await scanListed(SFR, { fetch: world('sfr'), now: NOW, onProgress: (s) => steps.push({ ...s }) });
  assert.deepEqual(steps.map((s) => s.key), STEP_KEYS.flatMap((k) => [k, k]));
  assert.deepEqual(steps.map((s) => s.done), STEP_KEYS.flatMap(() => [false, true]));
  assert.deepEqual([...new Set(steps.map((s) => s.label))], ['Finding the address', 'Reading the lot', 'Measuring the house and yard', 'Looking at the photo', 'Working out what could earn']);
  const unit = [];
  await scanListed(CONDO, { fetch: world('condo'), now: NOW, onProgress: (s) => unit.push(`${s.key}:${s.done}`) });
  assert.deepEqual(unit, ['address:false', 'address:true', 'lot:false', 'lot:true']);
  // a throwing listener does not break the scan
  assert.equal((await scanListed(SFR, { fetch: world('sfr'), now: NOW, onProgress: () => { throw new Error('ui'); } })).ok, true);
});

test('abort: an aborted signal rejects with the abort error, before or during the scan', async () => {
  const pre = new AbortController(); pre.abort();
  await assert.rejects(scanListed(SFR, { fetch: world('sfr'), now: NOW, signal: pre.signal }), (e) => e.name === 'AbortError');
  const ctl = new AbortController();
  const base = world('sfr');
  const slow = async (u, init) => { if (String(u).includes('LACounty_Parcel')) ctl.abort(); return base(u, init); };
  await assert.rejects(scanListed(SFR, { fetch: slow, now: NOW, signal: ctl.signal }), (e) => e.name === 'AbortError');
  const own = new AbortController();
  const p = scanListed(SFR, { fetch: async (u, i) => { own.abort(new Error('stop')); return base(u, i); }, now: NOW, signal: own.signal });
  await assert.rejects(p, /stop/);
});

test('deterministic: the same inputs give deep-equal results', async () => {
  for (const [addr, kind, extra] of [[SFR, 'sfr', {}], [CONDO, 'condo', {}], [CONDO, 'condo', { unit: '2B' }], [BLDG, 'building', {}], [UNKNOWN, null, {}]]) {
    const a = await scanListed(addr, { fetch: world(kind), now: NOW, ...extra });
    const b = await scanListed(addr, { fetch: world(kind), now: NOW, ...extra });
    assert.deepEqual(a, b, `${addr} ${JSON.stringify(extra)}`);
    const { profile, ...result } = a;
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result, 'existing fields are plain data');
    assert.deepEqual(structuredClone(profile), profile, 'the photo profile, including its mask, is cloneable');
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The quick scan and the estimator share one legal net-income pipeline (core/legal-income.js legalIncomeView)
// ---------------------------------------------------------------------------------------------------------------------

test('the estimator page and the quick scan both call legalIncomeView, and neither rebuilds the estimate itself', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  for (const file of ['../../estimate/app.js', '../../estimate/quick-scan.js']) {
    const src = read(file);
    assert.match(src, /legalIncomeView\(/, file);
    assert.doesNotMatch(src, /legalCase\(|estimateOpportunity\(|defaultInputs\(|\boptimize\(/, `${file} must not compute figures on its own`);
  }
});

for (const residence of [null, 'yes', 'no']) {
  test(`identical figures, quick scan vs estimator pipeline, for the same inputs (Do you live here? ${residence ?? 'skipped'})`, async () => {
    const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
    const q = summarizeScanProfile(r.profile, { type: r.type, now: NOW, residence });
    const { L } = await direct(SFR, 'sfr', undefined, { view: 'house', residence });
    const invest = new Set(L.main.opt.investments);
    const shown = L.main.opps.filter((o) => !invest.has(o.id));
    assert.deepEqual(q.ideas.map((i) => i.key).sort(), shown.map((o) => o.id).sort());
    const otherRows = L.other ? new Map(L.other.ranking.map((x) => [x.id, x])) : null;
    for (const i of q.ideas) {
      const row = L.main.ranking.find((x) => x.id === i.key);
      assert.equal(i.net.status, row.status, i.key);
      assert.equal(i.lowCents, row.status === 'estimated' ? row.netLowCentsPerYear : null, i.key);
      assert.equal(i.highCents, row.status === 'estimated' ? row.netHighCentsPerYear : null, i.key);
      assert.equal(i.net.netCents, row.netCentsPerYear, i.key);
      assert.equal(i.net.grossCents, row.grossCentsPerYear, i.key);
      assert.deepEqual(i.net.deductions.map((d) => [d.kind, d.cents, d.subtracted]), row.deductions.map((d) => [d.kind, d.cents, d.subtracted]), i.key);
      assert.equal(i.net.cap?.value ?? null, row.cap?.value ?? null, i.key);
      assert.equal(i.net.cap?.nights ?? null, row.cap?.nights ?? null, i.key);
      assert.equal(i.net.notPermitted?.reason ?? null, row.notPermitted?.reason ?? null, i.key);
      const alt = otherRows?.get(i.key);
      assert.equal(i.net.ifNotLiving?.status ?? null, alt?.status ?? null, i.key);
      if (alt?.status === 'estimated') assert.equal(i.net.ifNotLiving.netCents, alt.netCentsPerYear);
    }
    assert.equal(q.income.residence, residence);
  });
}

test('a house in the City of Los Angeles: night cap, occupancy tax, fees and "not permitted" come through with their sources', async () => {
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  const both = summarizeScanProfile(r.profile, { type: r.type, now: NOW });
  const yes = summarizeScanProfile(r.profile, { type: r.type, now: NOW, residence: 'yes' });
  const no = summarizeScanProfile(r.profile, { type: r.type, now: NOW, residence: 'no' });
  assert.equal(both.income.residenceMatters, true);
  assert.deepEqual(both.income.places, ['City of Los Angeles']);
  const room = (x) => x.ideas.find((i) => i.key === 'private_room');
  // answered yes: a net with each deduction named and sourced
  const kinds = room(yes).net.deductions.map((d) => d.kind);
  for (const k of ['listing_fee', 'occupancy_tax', 'registration', 'per_night_fee']) assert.ok(kinds.includes(k), `${k} is taken off`);
  assert.ok(room(yes).net.cap === null || room(yes).net.cap.value === 120, 'the verified City of LA cap, when it binds');
  for (const d of room(yes).net.deductions.filter((d) => d.kind !== 'listing_fee')) assert.ok(d.source && d.sourceUrl, `${d.kind} cites its rule`);
  assert.ok(room(yes).net.netCents < room(yes).net.grossCents);
  // answered no: not permitted, with the rule and no figure
  assert.equal(room(no).net.status, 'not_permitted');
  assert.equal(room(no).lowCents, null); assert.equal(room(no).highCents, null);
  assert.match(room(no).net.notPermitted.reason, /do not live here/i);
  assert.ok(room(no).net.notPermitted.source);
  assert.ok(no.ideas.at(-1).net.status === 'not_permitted' || no.ideas.every((i) => i.net.status !== 'not_permitted'), 'not permitted options sort after the figures');
  // skipped: the "you live here" figures with the other case beside them
  assert.equal(room(both).net.status, 'estimated');
  assert.equal(room(both).net.ifNotLiving.status, 'not_permitted');
  assert.equal(room(both).highCents, room(yes).highCents);
});

test('stay-length options: 30+ days and a 12-month lease carry none of the short-stay caps, taxes or fees, and no invented rent', async () => {
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  const q = summarizeScanProfile(r.profile, { type: r.type, now: NOW, residence: 'yes' });
  const long = q.ideas.filter((i) => i.stay === 'mid' || i.stay === 'lease');
  assert.ok(long.length >= 2, long.map((i) => i.key).join());
  for (const i of long) {
    assert.equal(i.net.cap, null, i.key);
    assert.ok(i.net.deductions.every((d) => d.kind !== 'occupancy_tax' && d.kind !== 'registration'), `${i.key}: no short-stay tax or registration`);
    if (i.stay === 'lease') {
      // a 12-month lease has no sourced price (HUD rent is a benchmark only): no figure
      assert.equal(i.net.status, 'needs_input', `${i.key}: no sourced rent for a lease`);
      assert.equal(i.lowCents, null); assert.equal(i.highCents, null);
    }
  }
});

test('the place of rules the owner chooses is used only when the lookup found none', async () => {
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  assert.equal(r.income.askPlace, false, 'the lookup found the City of Los Angeles');
  const withChoice = summarizeScanProfile(r.profile, { type: r.type, now: NOW, rulePlace: 'us-ca-los-county-uninc' });
  assert.deepEqual(withChoice.income.places, ['City of Los Angeles'], 'a looked-up place always wins');
  // a profile with no place: choosing one applies its rules; not choosing applies none and says so
  const { jurisdiction: _j, ...attributes } = r.profile.attributes;
  const bare = { ...r.profile, attributes };
  const none = summarizeScanProfile(bare, { type: r.type, now: NOW });
  assert.equal(none.income.askPlace, true); assert.deepEqual(none.income.places, []);
  assert.ok(none.ideas.every((i) => !i.net || i.net.deductions.every((d) => d.kind === 'listing_fee' || d.kind === 'cleaning' || d.kind === 'utilities') ), 'no local tax, fee or cap is applied without a place');
  const chosen = summarizeScanProfile(bare, { type: r.type, now: NOW, rulePlace: 'us-ca-los-angeles', residence: 'yes' });
  assert.deepEqual(chosen.income.places, ['City of Los Angeles']);
  const { L } = await direct(SFR, 'sfr', undefined, { view: 'house', residence: 'yes', rulePlace: 'us-ca-los-angeles' });
  assert.equal(chosen.ideas.find((i) => i.key === 'private_room').net.netCents, L.main.ranking.find((x) => x.id === 'private_room').netCentsPerYear);
});

// ---- the Host Console's quick scan uses the estimator's identity and default feasibility (baseline rerun item 3a) -------------------
/** A fictional parcel layer answering identity queries from the same synthetic records (no geometry: a square around the record's point). */
function layerFrom(files) {
  const recs = files.map((n) => fx(`providers/${n}`).features[0].attributes);
  const sq = [[[-118.30, 34.00], [-118.299, 34.00], [-118.299, 34.001], [-118.30, 34.001], [-118.30, 34.00]]];
  return (p) => {
    const w = p.get('where') ?? ''; let hits = []; let m;
    if ((m = /AIN='(\d+)'/.exec(w))) hits = recs.filter((a) => String(a.AIN) === m[1]);
    else if ((m = /^SitusHouseNo='(\d+)' AND SitusStreet LIKE '([A-Z0-9 ]+)%'$/.exec(w))) hits = recs.filter((a) => String(a.SitusHouseNo) === m[1] && String(a.SitusStreet).startsWith(m[2]));
    return p.get('returnCountOnly') ? { count: hits.length } : { features: hits.map((a) => ({ attributes: a, ...(p.get('returnGeometry') === 'true' ? { geometry: { rings: sq } } : {}) })) };
  };
}

test('quick scan: one parcel at the address is opened by the shared identity, and its key is carried', async () => {
  identityLayer = layerFrom(['synthetic-assessor-sfr.json', 'synthetic-assessor-apartments.json']);
  try {
    const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
    assert.equal(r.ok, true);
    assert.equal(r.identity.status, 'matched');
    assert.equal(r.identity.key, 'lac-ain:9999999999');
    // every idea says whether it is feasible, as the estimator's default page does; the realistic net is the feasible options only
    assert.ok(r.ideas.length && r.ideas.every((i) => ['yes', 'no', 'unknown'].includes(i.feasible) && typeof i.feasibleWhy === 'string'));
    assert.equal(r.income.pricesSourced, true, 'the listed asking prices were used');
  } finally { identityLayer = null; }
});

test('quick scan: an address the identity cannot match exactly is never opened; the reason goes back', async () => {
  identityLayer = layerFrom(['synthetic-assessor-sfr.json']);
  try {
    // another house number on the same street: the identity offers nothing exact, so nothing is scanned
    const r = await scanListed('4323 Example Ave, Los Angeles, CA 90099', { fetch: world('sfr'), now: NOW });
    assert.equal(r.ok, false);
    assert.notEqual(r.identity.status, 'matched');
    assert.ok(r.identity.reason);
    assert.deepEqual(r.ideas, []);
  } finally { identityLayer = null; }
});

test('quick scan: a building with several homes never shows "entire home"; the realistic net is feasible options only', async () => {
  const r = await scanListed(BLDG, { fetch: world('building'), now: NOW, ownerType: 'building' });
  assert.equal(r.ok, true);
  assert.ok(!r.ideas.some((i) => i.key === 'entire_home'), r.ideas.map((i) => i.key).join());
  assert.ok(r.income.removed.some((x) => /entire home/i.test(x.reason)));
  assert.equal(r.identity.status, 'not_checked', 'the parcel layer did not answer here: said, not assumed');
  assert.equal(r.identity.scope, 'whole');
});

// ---- review of the default-feasible change (codex-review-es-default-feasible), fictional fixtures ----------------------------------
test('review #1: scope=unit from the estimator is applied: one unit of a building record never shows the building totals as the unit', async () => {
  identityLayer = layerFrom(['synthetic-assessor-apartments.json']);
  try {
    const r = await scanListed(BLDG, { fetch: world('building'), now: NOW, parcel: 'lac-ain:9993000000', scope: 'unit' });
    assert.equal(r.ok, true);
    assert.equal(r.identity.scope, 'unit');
    assert.equal(r.type, 'condo', 'one unit, as the estimator shows it');
    const f = (k) => r.facts.find((x) => x.key === k);
    assert.ok(!f('living_area_sqft') || f('living_area_sqft').value !== 7200, 'the building total 7,200 sq ft is not the unit');
    assert.ok(!f('bedrooms') || f('bedrooms').value !== 12, 'the building total 12 bedrooms is not the unit');
  } finally { identityLayer = null; }
});

test('review #2: the identity service down never opens a property in another city, nor another parcel than the one handed over', async () => {
  // the county locator (fixture) knows the Los Angeles house; the owner typed Santa Ana
  const r = await scanListed('4321 Example Ave, Santa Ana, CA', { fetch: world('sfr'), now: NOW });
  assert.equal(r.ok, false, 'nothing is opened');
  assert.equal(r.identity.status, 'not_checked');
  assert.match(r.identity.reason ?? '', /Santa Ana|not an address in/i);
  // a parcel number handed over that the fallback cannot confirm: not opened either
  const p = await scanListed(SFR, { fetch: world('sfr'), now: NOW, parcel: 'lac-ain:9991111111' });
  assert.equal(p.ok, false);
  assert.match(p.identity.reason ?? '', /9991111111/);
});

test('review #3: a handed-over unit that differs from the unit typed asks; it never replaces the typed unit', async () => {
  identityLayer = layerFrom(['synthetic-assessor-condo-complex.json']);
  try {
    const r = await scanListed('7700 Sample Ct Unit 2, Los Angeles, CA 90098', { fetch: world('condo'), now: NOW, parcel: 'lac-ain:9990000000', scope: 'unit', handUnit: '1' });
    assert.notEqual(r.identity.status, 'matched');
    assert.equal(r.ok === true && r.needsUnit === null, false, 'not opened as an exact match');
  } finally { identityLayer = null; }
});

test('review #13: the records of a matched parcel cannot be read: not shown as an exact match, the reason goes back', async () => {
  identityLayer = layerFrom(['synthetic-assessor-sfr.json']);
  const base = world('sfr');
  // the identity answers; every other county request (the records read) times out
  const f = async (url, init) => { const d = decodeURIComponent(String(url)); if (/outFields=AIN,APN,SitusHouseNo/.test(d)) return base(url, init); if (/lacounty\.gov/.test(d)) throw new Error('timeout'); return base(url, init); };
  try {
    const r = await scanListed(SFR, { fetch: f, now: NOW });
    assert.equal(r.ok, false);
    assert.notEqual(r.identity.status, 'matched', 'a failed records read is not an exact match');
    assert.match(r.identity.reason ?? '', /could not be read/);
  } finally { identityLayer = null; }
});

test('review #15: "prices sourced" is true only when a listed price was actually used, not when the table merely loaded', async () => {
  const { summarizeScanProfile: sum } = await import('../../estimate/quick-scan.js');
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  const empty = sum(r.profile, { type: r.type, now: NOW, asking: { short: {}, monthly: {} } });
  assert.equal(empty.income.pricesSourced, false, 'empty price tables: nothing sourced');
});

test('review #10: a listed price in use is labelled as sourced (Inside Airbnb, listed asking price, not earnings), never as a default', async () => {
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  const withPrice = r.ideas.filter((i) => i.net?.sourced?.some((s) => s.what === 'price'));
  assert.ok(withPrice.length, `some idea is priced from a listed price (${r.ideas.map((i) => i.key).join(', ')})`);
  for (const i of withPrice) {
    assert.ok(!i.net.defaults.includes('price'), `${i.key}: the price is not listed among the defaults`);
    const s = i.net.sourced.find((x) => x.what === 'price');
    assert.match(s.source, /Inside Airbnb/); assert.match(s.source, /CC BY 4\.0/); assert.match(s.note, /listed asking price, not earnings/i);
  }
  // an idea on the built-in price still says so
  const plain = r.ideas.find((i) => i.net?.status === 'estimated' && !i.net.sourced?.some((s) => s.what === 'price'));
  if (plain) assert.ok(plain.net.defaults.includes('price'), plain.key);
});

test('listed prices are OFF by default: a plain scan reads no aggregate table and prices nothing from listed asking prices', async () => {
  const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW, askingSource: './tests/fixtures/does-not-exist.js' });
  assert.equal(r.ok, true);
  assert.equal(r.profile.asking ?? null, null, 'no asking prices ride with the profile');
  assert.equal(r.income.pricesSourced, false);
  assert.doesNotMatch(JSON.stringify(r), /Inside Airbnb|listed asking price/i);
});

test('opted in but the aggregate file is absent: a plain scan with no listed prices, no error', async () => {
  const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW, listedPrices: true, askingSource: './tests/fixtures/does-not-exist.js' });
  assert.equal(r.ok, true);
  assert.equal(r.profile.asking ?? null, null);
  assert.equal(r.income.pricesSourced, false);
});

test('opted in with the (fictional) table: listed prices are used', async () => {
  const r = await scanListed(SFR, { fetch: world('sfr'), now: NOW });
  assert.equal(r.income.pricesSourced, true);
});

// Which part is yours (core/handoff-summary.js lotScope, the estimator's rule): a typed unit on a lot with several homes
const TYPED_BLDG = '8800 Fixture Way Unit 2, Los Angeles, CA 90097';
/** the apartment fixtures, with the assessor record naming `unit` as its own */
const listing = (unit) => { const base = world('building'); return async (u, i) => { const r = await base(u, i); return new Response((await r.text()).replace(/("UseCode"\s*:)/g, `"SitusUnit":"${unit}",$1`), { status: r.status }); }; };

test('which part: "Unit 2" on a lot with several homes whose record lists no unit 2 is not an answer: whole-lot figures, said so', async () => {
  const r = await scanListed(TYPED_BLDG, { fetch: world('building'), now: NOW });
  assert.equal(r.ok, true); assert.equal(r.type, 'building', 'not read as one unit');
  assert.equal(r.lot.label, 'For the whole lot \u2014 tell us which part is yours to narrow it');
  assert.ok(r.lot.homes >= 2); assert.equal(r.lot.typed, '2'); assert.deepEqual(r.lot.listed, []); assert.equal(r.lot.whole, 'building');
  // the host's answer closes the question, either way
  const unit = await scanListed(TYPED_BLDG, { fetch: world('building'), now: NOW, ownerType: 'condo', unit: '2' });
  assert.equal(unit.type, 'condo'); assert.equal(unit.lot, undefined);
  const whole = await scanListed(TYPED_BLDG, { fetch: world('building'), now: NOW, ownerType: 'building' });
  assert.equal(whole.type, 'building'); assert.equal(whole.lot, undefined);
});

test('which part: a typed unit the record lists is the answer', async () => {
  const r = await scanListed(TYPED_BLDG, { fetch: listing('2'), now: NOW });
  assert.equal(r.type, 'condo'); assert.equal(r.lot, undefined);
});

test('which part: a real condo with its unit typed is unchanged', async () => {
  const r = await scanListed('7700 Sample Ct Apt 18, Los Angeles, CA 90098', { fetch: world('condo'), now: NOW });
  assert.equal(r.type, 'condo'); assert.equal(r.lot, undefined);
});
