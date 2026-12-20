// estimate/quick-scan.js: the estimator's lookup behind one call, for the Host Console. SYNTHETIC fixtures only (invented addresses; each
// fixture has a `_fixture_note`), every request answered by an injected fetch: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scanProperty, summarizeScanProfile } from '../../estimate/quick-scan.js';
import { measureFromGeometry } from '../measure.js';
import { runCountyPath, settleProfile } from '../../estimate/county-path.js';
import { identifyOpportunities, defaultResourceCapacity } from '../opportunities.js';
import { legalIncomeView } from '../legal-income.js';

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

/** The LA County services answered from the fixtures; Overpass with no features; everything else (photo, Overture, Nominatim) "not here". */
function world(kind) {
  const files = FILES[kind];
  const calls = [];
  const f = async (url) => {
    const u = String(url); calls.push(u);
    const d = decodeURIComponent(u);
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
  const L = legalIncomeView(profile, { now: NOW, view: answers.view ?? null, residence: answers.residence ?? null, rulePlace: answers.rulePlace ?? '' });
  return { profile, geometry: outlines.geometry, L };
}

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
  const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW });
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
  const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW });
  const { profile, geometry } = await direct(SFR, 'sfr');
  assert.ok(geometry.parcel && geometry.buildings.length, 'the lookup supplied outlines');
  assert.deepEqual(r.profile, { ...profile, geometry });
  assert.deepEqual(summarizeScanProfile(r.profile, { type: r.type, now: NOW }), { profile: r.profile, facts: r.facts, ideas: r.ideas, income: r.income });
});

test('edited geometry values can rebuild facts and ranges, with the looked-up profile available for Reset', async () => {
  const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW });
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
  const L = legalIncomeView(changed.profile, { now: NOW, view: r.type });
  for (const idea of changed.ideas) {
    const row = L.main.ranking.find((x) => x.id === idea.key);
    assert.equal(idea.lowCents, row.status === 'estimated' ? row.netLowCentsPerYear : null, idea.key);
    assert.equal(idea.highCents, row.status === 'estimated' ? row.netHighCentsPerYear : null, idea.key);
  }
  assert.deepEqual(summarizeScanProfile(r.profile, { type: r.type, now: NOW }).facts, r.facts);
});

test('a measured zero usable front yard is shown, while missing usable front yard is left out', async () => {
  const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW });
  const { facts } = summarizeScanProfile(r.profile, { type: r.type, now: NOW, owner: { usable_front_yard_sqft: { value: 0 } } });
  assert.equal(facts.find((f) => f.key === 'usable_front_yard_sqft').text, '0 sq ft');
  const { usable_front_yard_sqft: _missing, ...attributes } = r.profile.attributes;
  assert.ok(!summarizeScanProfile({ ...r.profile, attributes }, { type: r.type, now: NOW }).facts.some((f) => f.key === 'usable_front_yard_sqft'));
});

test('a house: ideas are the estimator\'s legal net figures to the cent, easy first, then highest range, then label; no permit or building work', async () => {
  const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW });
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
    const r = await scanProperty(addr, { fetch: world(kind), now: NOW, ...extra });
    const { profile } = await direct(addr, kind, extra.unit ? { unit: extra.unit } : undefined);
    const known = profileNumbers(profile);
    for (const s of [...r.facts.map((f) => f.text), ...r.ideas.map((i) => i.why)]) for (const n of numbersIn(s)) assert.ok(known.has(n), `${kind}: ${n} in "${s}"`);
    for (const i of r.ideas) assert.ok(i.why === '' || /^[A-Z].*\.$/.test(i.why), i.why);
  }
});

test('an address the fixtures do not know: ok false, nothing invented', async () => {
  const steps = [];
  const r = await scanProperty(UNKNOWN, { fetch: world(null), now: NOW, onProgress: (s) => steps.push(s) });
  assert.deepEqual(r, { ok: false, needsUnit: null, address: UNKNOWN, parts: { street: '1 Nowhere Rd', city: 'Faketown', state: 'CA', zip: '90000' }, type: null, facts: [], ideas: [], profile: null });
  assert.deepEqual(steps.map((s) => `${s.key}:${s.done}`), ['address:false', 'address:true']);
  // a lookup whose every request fails is the same plain answer, never a throw
  const broken = await scanProperty(SFR, { fetch: async () => { throw new TypeError('network down'); }, now: NOW });
  assert.equal(broken.ok, false); assert.deepEqual(broken.facts, []); assert.deepEqual(broken.ideas, []); assert.equal(broken.type, null);
  assert.equal((await scanProperty('   ', { fetch: world('sfr'), now: NOW })).ok, false);
});

test('an address with several homes: needsUnit; a second call with the unit returns that condo', async () => {
  const f = world('condo');
  const r = await scanProperty(CONDO, { fetch: f, now: NOW });
  assert.equal(r.ok, true); assert.equal(r.type, null); assert.deepEqual(r.facts, []); assert.deepEqual(r.ideas, []);
  assert.equal(r.profile, null, 'there is no selected unit yet');
  assert.equal(r.needsUnit.unitCount, 12);
  assert.deepEqual(r.needsUnit.units.map((u) => u.unit), ['1', '2', '2B', '3', '4', '5', '6', '7', '9', '10', '11', '18']);
  assert.equal(r.needsUnit.units[0].label, 'Unit 1');
  assert.ok(!f.calls.some((u) => /LARIAC|planetarycomputer|overturemaps/.test(u)), 'nothing beyond the locator and the county record is asked');
  const c = await scanProperty(CONDO, { fetch: world('condo'), now: NOW, unit: r.needsUnit.units.at(-1).unit });
  assert.equal(c.ok, true); assert.equal(c.needsUnit, null); assert.equal(c.type, 'condo');
  assert.deepEqual(c.facts.map((x) => [x.key, x.value]), [['living_area_sqft', 980], ['bedrooms', 1], ['bathrooms', 1], ['year_built', 1982]]);
  assert.ok(!c.facts.some((x) => ['lot_area_sqft', 'front_yard_sqft', 'back_yard_sqft', 'roof_area_sqft', 'driveway_area_sqft'].includes(x.key)), 'shared facts are not the owner\'s');
  assert.equal(c.ideas.find((i) => i.key === 'private_room')?.why, 'The records show 1 bedroom.');
  // a unit typed in the address works the same way
  const typed = await scanProperty('7700 Sample Ct Apt 18, Los Angeles, CA 90098', { fetch: world('condo'), now: NOW });
  assert.deepEqual(typed.facts, c.facts); assert.equal(typed.type, 'condo');
  // "the whole building" instead: the estimator's county path asks the county for the summed record (no single parcel number)
  const whole = await scanProperty(CONDO, { fetch: world('condo'), now: NOW, ownerType: 'building' });
  // defect D7 fixed: the whole building is the unit records added up on the shared lot (it used to hand over to the older path and come back empty)
  assert.equal(whole.needsUnit, null); assert.equal(whole.ok, true); assert.equal(whole.type, 'building');
  const wf = Object.fromEntries(whole.facts.map((x) => [x.key, x.value]));
  assert.ok(wf.living_area_sqft > 980 && wf.bedrooms > 1, 'sums of the unit records, not one unit');
});

test('ownerType: what the owner says they own decides the type', async () => {
  const b = await scanProperty(BLDG, { fetch: world('building'), now: NOW, ownerType: 'building' });
  assert.equal(b.ok, true); assert.equal(b.type, 'building');
  const h = await scanProperty(SFR, { fetch: world('sfr'), now: NOW, ownerType: 'house', unit: '4' });
  assert.equal(h.type, 'house', 'a house owner\'s unit is ignored, as on the estimator page');
});

test('an apartment building: the unit option that needs a permit is not listed', async () => {
  const r = await scanProperty(BLDG, { fetch: world('building'), now: NOW });
  assert.equal(r.type, 'building');
  assert.ok(!r.ideas.some((i) => i.key === 'apartment_unit' || i.key === 'entire_home'));
  assert.ok(r.ideas.every((i) => !['permit', 'construction'].includes(i.basis)));
});

test('onProgress: the five steps in order, each started then ended once, with owner words', async () => {
  const steps = [];
  await scanProperty(SFR, { fetch: world('sfr'), now: NOW, onProgress: (s) => steps.push({ ...s }) });
  assert.deepEqual(steps.map((s) => s.key), STEP_KEYS.flatMap((k) => [k, k]));
  assert.deepEqual(steps.map((s) => s.done), STEP_KEYS.flatMap(() => [false, true]));
  assert.deepEqual([...new Set(steps.map((s) => s.label))], ['Finding the address', 'Reading the lot', 'Measuring the house and yard', 'Looking at the photo', 'Working out what could earn']);
  const unit = [];
  await scanProperty(CONDO, { fetch: world('condo'), now: NOW, onProgress: (s) => unit.push(`${s.key}:${s.done}`) });
  assert.deepEqual(unit, ['address:false', 'address:true', 'lot:false', 'lot:true']);
  // a throwing listener does not break the scan
  assert.equal((await scanProperty(SFR, { fetch: world('sfr'), now: NOW, onProgress: () => { throw new Error('ui'); } })).ok, true);
});

test('abort: an aborted signal rejects with the abort error, before or during the scan', async () => {
  const pre = new AbortController(); pre.abort();
  await assert.rejects(scanProperty(SFR, { fetch: world('sfr'), now: NOW, signal: pre.signal }), (e) => e.name === 'AbortError');
  const ctl = new AbortController();
  const base = world('sfr');
  const slow = async (u, init) => { if (String(u).includes('LACounty_Parcel')) ctl.abort(); return base(u, init); };
  await assert.rejects(scanProperty(SFR, { fetch: slow, now: NOW, signal: ctl.signal }), (e) => e.name === 'AbortError');
  const own = new AbortController();
  const p = scanProperty(SFR, { fetch: async (u, i) => { own.abort(new Error('stop')); return base(u, i); }, now: NOW, signal: own.signal });
  await assert.rejects(p, /stop/);
});

test('deterministic: the same inputs give deep-equal results', async () => {
  for (const [addr, kind, extra] of [[SFR, 'sfr', {}], [CONDO, 'condo', {}], [CONDO, 'condo', { unit: '2B' }], [BLDG, 'building', {}], [UNKNOWN, null, {}]]) {
    const a = await scanProperty(addr, { fetch: world(kind), now: NOW, ...extra });
    const b = await scanProperty(addr, { fetch: world(kind), now: NOW, ...extra });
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
    const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW });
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
  const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW });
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
  const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW });
  const q = summarizeScanProfile(r.profile, { type: r.type, now: NOW, residence: 'yes' });
  const long = q.ideas.filter((i) => i.stay === 'mid' || i.stay === 'lease');
  assert.ok(long.length >= 2, long.map((i) => i.key).join());
  for (const i of long) {
    assert.deepEqual(i.net.deductions, [], i.key); assert.equal(i.net.cap, null, i.key);
    assert.equal(i.net.status, 'needs_input', `${i.key}: no sourced monthly rent is on file`);
    assert.equal(i.lowCents, null); assert.equal(i.highCents, null);
  }
});

test('the place of rules the owner chooses is used only when the lookup found none', async () => {
  const r = await scanProperty(SFR, { fetch: world('sfr'), now: NOW });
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
