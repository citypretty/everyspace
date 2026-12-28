// core/recheck.js: whether a record found again is a saved place's, and that every value saving the answer changes is listed. The records come from the real
// lookup (estimate/quick-scan.js) over the synthetic parcels of tests/support/apartments-world.mjs. Invented addresses only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MARKER_FIELDS, NEAR_M, SAME_SPOT_M, aboutAfterEdit, keepOffer, putRow, recheckPlan, recordIsPlace, rowDiff, sameAddress } from '../recheck.js';
import { stripUnit } from '../parcel.js';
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
  assert.deepEqual(recordIsPlace(saved(HERE), scan), { ok: true, reason: null });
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

test('after a change of address the match alone answers', async () => {
  const scan = await scanOf('house');
  assert.deepEqual(recordIsPlace(saved(HERE, { addressChanged: true }), scan), { ok: true, reason: null });
  assert.equal(recordIsPlace(saved({ lat: 34.176, lng: -118.562 }, { addressChanged: true }), scan).ok, true);
  assert.equal(recordIsPlace({ scope: 'whole_unsaid', lat: null, lng: null }, scan).ok, true);
});

const YARD = { key: 'backyard', label: 'Backyard', lowCents: 249700, highCents: 700100, rulesApplied: false, rulesCoverage: 'none', fromScan: true };
const NEW_YARD = { ...YARD, lowCents: 100000, highCents: 200000 };
const YARD_LINE = 'Backyard: $2,497 to $7,001 a year (local rules not applied), becomes $1,000 to $2,000 a year (local rules not applied)';
const texts = (p) => p.changes.map((x) => x.text);
const plan = (about, ideas, found) => recheckPlan({ address: typedAt(), about, ideas }, { ideas: [], source: 'one_home', ...found });

test('at the same address, one home or the whole lot: equal values add only the marker, different ones are listed', () => {
  const about = saved(HERE);
  for (const [scope, homes, source] of [['whole', 1, 'one_home'], ['whole', 8, 'host'], ['unit', null, 'record']]) {
    const p = plan(about, [YARD], { about: { ...about, scope, homes }, ideas: [YARD], source });
    const row = { address: typedAt(), about: { ...about, scope, homes }, ideas: [YARD] };
    assert.deepEqual(p, { after: row, keep: row, changes: [] });
    assert.deepEqual(texts(plan(about, [YARD], { about: { ...about, bedrooms: 9, scope, homes }, ideas: [YARD], source })), ['Bedrooms: 3, becomes 9']);
  }
});

for (const [what, about] of [['never marked', saved(HERE)], ['marked, no change of address noted', saved(HERE, { scope: 'whole', homes: 1 })]]) {
  test(`${what}, 12 Elm St edited to 14 Elm St: the other beds and figure are listed, and the saved row is untouched`, () => {
    const at = '12 Elm St, Los Angeles, CA', to = '14 Elm St, Los Angeles, CA';
    const before = { address: to, about: what === 'never marked' ? aboutAfterEdit(about, at, to) : about, ideas: [YARD] }, was = structuredClone(before);
    const p = recheckPlan(before, { about: { ...saved(HERE, { bedrooms: 5 }), scope: 'whole', homes: 1 }, ideas: [NEW_YARD], source: 'one_home' });
    assert.deepEqual(texts(p), ['Bedrooms: 3, becomes 5', YARD_LINE]);
    assert.deepEqual([p.after.about.bedrooms, p.after.ideas], [5, [NEW_YARD]]);
    assert.deepEqual(before, was);
  });
}

test('12 Elm to 14 Elm, same kind and bedrooms: the other figure is listed, never kept under "nothing changed"', () => {
  const marked = saved(HERE, { scope: 'whole', homes: 1 }), about = aboutAfterEdit(marked, '12 Elm St, Los Angeles, CA', '14 Elm St, Los Angeles, CA');
  const p = plan(about, [YARD], { about: marked, ideas: [NEW_YARD] });
  assert.deepEqual(texts(p), [YARD_LINE]);
  assert.deepEqual(p.after.ideas, [NEW_YARD]);
  assert.deepEqual(p.after.about, marked);
  assert.deepEqual(texts(plan(about, [YARD], { about: marked })), ['Backyard: $2,497 to $7,001 a year (local rules not applied), removed (the idea stays, without a figure)']);
  assert.deepEqual(plan(about, [YARD], { about: marked, ideas: [YARD] }).changes, [], 'the same values on the new record: nothing to list');
});

test('condo Unit 1 to Unit 2, same kind and bedrooms: the other figure is listed', () => {
  const marked = saved(HERE, { type: 'condo', scope: 'unit', homes: null }), about = aboutAfterEdit(marked, '9 Elm St Unit 1, Los Angeles, CA', '9 Elm St Unit 2, Los Angeles, CA');
  assert.equal(about.addressChanged, true);
  assert.deepEqual(texts(plan(about, [YARD], { about: marked, ideas: [NEW_YARD], source: 'record' })), [YARD_LINE]);
});

test('values that were not saved before are listed too: bedrooms, a figure for a named idea, a new idea, a position', () => {
  const unit = saved(HERE, { type: 'condo', bedrooms: null, scope: 'unit', homes: 8 }), found = { ...unit, bedrooms: 2 };
  assert.deepEqual(texts(plan(unit, [], { about: found, source: 'typed' })), ['Bedrooms: 2, added']);
  assert.deepEqual(texts(plan(found, [{ key: 'backyard', label: 'Backyard' }], { about: found, ideas: [NEW_YARD], source: 'typed' })), ['Backyard: no figure, becomes $1,000 to $2,000 a year (local rules not applied)']);
  assert.deepEqual(texts(plan(found, [], { about: found, ideas: [NEW_YARD], source: 'typed' })), ['Backyard: $1,000 to $2,000 a year (local rules not applied), added as an idea']);
  assert.deepEqual(texts(plan({ ...found, lat: 34.0601 }, [], { about: found, source: 'typed' })), ['Map position: 34.0601, -118.26, becomes 34.06, -118.26']);
  assert.deepEqual(texts(plan({ ...found, lat: null, lng: null }, [], { about: found, source: 'typed' })), ['Map position: 34.06, -118.26, added']);
});

test('one home of several: the lot\'s beds and yard figure are listed, and the idea stays by name', async () => {
  const unit = answerScan(await scanOf('apartments'), 'unit');
  const beds = unit.facts.find((f) => f.key === 'bedrooms')?.value ?? null;
  const p = plan(saved(HERE, { bedrooms: 12 }), [YARD, { key: 'pool', label: 'Pool' }], { about: { type: 'condo', bedrooms: beds, ...HERE, scope: 'unit', homes: 8 }, ideas: unit.ideas.filter((i) => i.lowCents !== null), source: unit.part.source });
  assert.deepEqual(texts(p), ['Kind of home: House, becomes Condo', 'Bedrooms: 12, removed', 'Backyard: $2,497 to $7,001 a year (local rules not applied), removed (the idea stays, without a figure)']);
  assert.deepEqual(p.after.ideas, [{ key: 'backyard', label: 'Backyard' }, { key: 'pool', label: 'Pool' }]);
});

test('a part or a count the host already had is listed when it is replaced; a count the record does not give is kept', () => {
  const about = saved(HERE, { scope: 'whole', homes: 8 });
  assert.deepEqual(texts(plan(about, [], { about: { ...about, homes: 1 } })), ['Homes on the lot: 8, becomes 1']);
  const same = plan(about, [], { about: { ...about, homes: null }, source: 'homes_unknown' });
  assert.deepEqual([same.after.about, same.changes], [about, []]);
  const p = plan({ ...about, scope: 'unit' }, [YARD], { about: { ...about, bedrooms: 12 }, source: 'host' });
  assert.deepEqual(texts(p), ['Bedrooms: 3, becomes 12', 'Your part: One home, becomes The whole lot', 'Backyard: $2,497 to $7,001 a year (local rules not applied), removed (the idea stays, without a figure)']);
});

test('"The whole lot" with a private room ruled out and the beds corrected: keeping the saved values saves only the answer', async () => {
  const whole = answerScan(await scanOf('apartments'), 'whole'), ideas = whole.ideas.filter((i) => i.lowCents !== null).map(({ key, label, lowCents, highCents }) => ({ key, label, lowCents, highCents, rulesApplied: false, rulesCoverage: 'none', fromScan: true }));
  const room = ideas.find((i) => i.key === 'private_room'), beds = whole.facts.find((f) => f.key === 'bedrooms').value;
  assert.ok(room && beds !== 4, 'the record offers the room and gives another count of beds');
  for (const mark of [{}, { scope: 'whole_unsaid', homes: 8 }]) {
    const about = saved(HERE, { bedrooms: 4, photo: { yardSqft: 400, corrected: true }, ...mark }), mine = [YARD, { key: 'pool', label: 'My pool' }], was = JSON.stringify([about, mine]);
    const p = plan(about, mine, { about: { type: 'house', bedrooms: beds, ...HERE, scope: 'whole', homes: 8 }, ideas, source: 'host' });
    assert.deepEqual(p.keep, { address: typedAt(), about: { ...about, scope: 'whole', homes: 8 }, ideas: mine });
    // a removed idea is kept as nothing at all, so it is listed as any idea that is not saved now
    assert.ok(texts(p).includes(`Bedrooms: 4, becomes ${beds}`));
    assert.equal(texts(p).filter((t) => t.startsWith(`${room.label}: `) && t.endsWith(', added as an idea')).length, 1);
    assert.ok(p.after.ideas.some((i) => i.key === 'private_room'));
    assert.equal(JSON.stringify([about, mine]), was);
  }
});

test('the saved values can be kept only at the address they were saved for; a part already said is left as it was, with its count', () => {
  const marked = saved(HERE, { scope: 'whole', homes: 8 }), A = '12 Elm St, Los Angeles, CA 90097';
  const found = { about: { ...marked, bedrooms: 5, homes: 1 }, ideas: [NEW_YARD] };
  assert.equal(plan(aboutAfterEdit(marked, A, '14 Elm St, Los Angeles, CA 90097'), [YARD], found).keep, null);
  for (const same of ['12 Elm Street, Los Angeles, CA 90097-0001', '12 Elm St, Los Angeles, CA']) { const about = aboutAfterEdit(marked, A, same); assert.deepEqual(plan(about, [YARD], found).keep, { address: typedAt(), about, ideas: [YARD] }); }
  assert.equal(plan(marked, [YARD], { about: { ...found.about, scope: 'unit', homes: 8 }, source: 'host' }).keep, null, 'the whole lot\'s values are not one home\'s');
  assert.deepEqual(plan(marked, [YARD], { ...found, address: typedAt('Unit 1') }).keep.address, typedAt(), 'a unit named now goes into the address only with the values found');
});

test('"One home" on a lot: the lot\'s beds and figure cannot be kept as that home\'s, unless the record is one home\'s own', () => {
  const lot = saved(HERE, { bedrooms: 12 }), one = { type: 'condo', bedrooms: null, ...HERE, scope: 'unit', homes: 8 };
  for (const mark of [{}, { scope: 'whole', homes: 8 }, { scope: 'whole_unsaid', homes: 8 }]) for (const source of ['host', 'typed']) {
    const p = plan({ ...lot, ...mark }, [YARD], { about: one, source }), offer = keepOffer({ address: typedAt(), about: { ...lot, ...mark } }, { about: one, source });
    assert.equal(p.keep, null, `${JSON.stringify(mark)} ${source}`);
    assert.deepEqual(offer, { ok: false, note: 'The saved values may be the whole lot’s, so they cannot be kept for one home on it.', earlier: null });
  }
  const unit = { ...lot, bedrooms: 2, scope: 'unit', homes: 8 };
  assert.deepEqual(plan(unit, [YARD], { about: one, source: 'host' }).keep.about, unit, 'already said to be one home');
  assert.deepEqual(plan(lot, [YARD], { about: one, source: 'record' }).keep.about, { ...lot, scope: 'unit', homes: 8 });
});

test('never marked, 12 Elm edited to 14 Elm, 16.6 m away: 12 Elm\'s values cannot be kept; within 5 m they can, with a line about the address', () => {
  assert.equal(SAME_SPOT_M, 5);
  const A = '12 Elm St, Los Angeles, CA', B = '14 Elm St, Los Angeles, CA', north = (m) => ({ lat: HERE.lat + m / 111195, lng: HERE.lng });
  const found = (m) => ({ about: saved(north(m), { bedrooms: 5, scope: 'whole', homes: 1 }), ideas: [NEW_YARD], source: 'one_home' });
  const row = (about) => ({ address: B, about, ideas: [YARD] }), mine = aboutAfterEdit(saved(HERE), A, B);
  assert.equal(recordIsPlace(mine, { identity: { status: 'matched' }, profile: { attributes: { location: { value: north(16.6) } } } }).ok, true, 'inside the 30 m guard');
  for (const m of [16.6, 5.1]) {
    assert.equal(recheckPlan(row(mine), found(m)).keep, null, `${m} m`);
    assert.match(keepOffer(row(mine), found(m)).note, /^The record found is not at the exact spot where this place was saved\./);
  }
  for (const m of [0, 4.9]) {
    assert.deepEqual(recheckPlan(row(mine), found(m)).keep.ideas, [YARD], `${m} m`);
    assert.equal(keepOffer(row(mine), found(m)).earlier, 'If you changed the address since saving, these are the earlier address’s.');
  }
  const marked = row(saved(HERE, { scope: 'whole', homes: 1 }));
  assert.ok(recheckPlan(marked, found(16.6)).keep, 'a marked place notes an address edit itself');
  assert.equal(keepOffer(marked, found(16.6)).earlier, null);
});

test('a unit chosen in this step is not saved by keeping, and that is said', () => {
  const unit = saved(HERE, { type: 'condo', scope: 'unit', homes: 8 }), before = { address: typedAt('Unit 99'), about: unit, ideas: [YARD] };
  const found = { address: typedAt('Unit 1'), about: { ...unit, bedrooms: 2 }, ideas: [], source: 'host' };
  assert.deepEqual(keepOffer(before, found), { ok: true, note: 'Keeps your saved values; the unit you just chose is not saved.', earlier: null });
  assert.equal(recheckPlan(before, found).keep.address, before.address);
  assert.match(keepOffer(before, { ...found, address: before.address }).note, /^“Keep my saved values” only notes which part/);
});

test('local rules, a unit the host names now, and fields this file has no words for are listed as well', () => {
  const about = { ...saved(HERE), addressChanged: true }, to = saved(HERE, { scope: 'whole', homes: 1 });
  assert.deepEqual(texts(plan(about, [{ ...YARD, rulesApplied: true, rulesCoverage: 'full' }], { about: to, ideas: [YARD] })), ['Backyard: $2,497 to $7,001 a year (local rules applied), becomes $2,497 to $7,001 a year (local rules not applied)']);
  assert.deepEqual(texts(plan(about, [YARD], { about: to, ideas: [{ ...YARD, rulesCoverage: 'full' }] })), ['Backyard, local rules on file: none, becomes full']);
  assert.deepEqual(texts(plan(about, [YARD], { about: to, ideas: [{ ...YARD, lowCents: 249710 }] })), ['Backyard: $2,497.00 to $7,001.00 a year (local rules not applied), becomes $2,497.10 to $7,001.00 a year (local rules not applied)']);
  assert.deepEqual(texts(plan(about, [], { about: { ...to, stories: 2 } })), ['about, stories: 2, added']);
  assert.deepEqual(texts(plan(about, [], { address: typedAt('Unit 1'), about: to })), [`Address: ${typedAt()}, becomes ${typedAt('Unit 1')}`]);
});

/** Every value by its path, worked out here and not by core/recheck.js. */
const flat = (v, path = '', out = {}) => {
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) flat(x, `${path}/${Array.isArray(v) ? x?.key ?? x?.id ?? k : k}`, out);
  else if (v !== null && v !== undefined) out[path] = v;
  return out;
};
test('1500 made-up places: the fields the write changes are exactly the fields listed', () => {
  let seed = 20261228;
  const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = (...xs) => xs[Math.floor(rnd() * xs.length)];
  const idea = (key) => { const base = { key, label: pick(key, `My ${key}`) }; if (rnd() < 0.3) return base; const low = pick(100000, 249700, 249750), rules = pick([true, 'full'], [false, 'none'], [false, 'no_rule_on_file']);
    return { ...base, lowCents: low, highCents: low + pick(100000, 450400), rulesApplied: rules[0], rulesCoverage: rules[1], fromScan: true }; };
  const ideas = () => ['backyard', 'pool', 'garage_storage', 'entire_home--30plus'].filter(() => rnd() < 0.5).map(idea);
  const home = () => ({ type: pick('house', 'condo', null), bedrooms: pick(null, 0, 2, 3, 12), lat: pick(null, 34.06, 34.06, 34.06002, 34.06015), lng: pick(null, -118.26, -118.26, -118.2601) });
  const spaces = () => ['s1', 's2'].filter(() => rnd() < 0.5).map((id) => ({ id, title: pick('Whole home', 'Yard') }));
  const photo = () => (rnd() < 0.3 ? { photo: { yardSqft: pick(400, 900), corrected: true } } : {}), listings = () => (rnd() < 0.3 ? { listings: [{ id: 'l1', channel: pick('airbnb', 'vrbo') }] } : {});
  let quiet = 0, listed = 0, kept = 0, refused = 0;
  for (let n = 0; n < 1500; n++) {
    const mark = pick(null, null, { scope: 'unit', homes: pick(null, 8) }, { scope: 'whole', homes: pick(1, 8) }, { scope: 'whole_unsaid', homes: 8 });
    let about = rnd() < 0.1 ? null : { ...home(), ...photo(), ...listings(), ...(rnd() < 0.3 ? { spaces: spaces() } : {}), ...mark };
    if (about?.scope && rnd() < 0.5) about = aboutAfterEdit(about, '12 Elm St, Los Angeles, CA', '14 Elm St, Los Angeles, CA');
    const before = { address: '14 Elm St', about, ideas: ideas() }, scope = pick('unit', 'whole');
    const found = { address: pick('14 Elm St', '14 Elm St', '14 Elm St Unit 2'), about: { ...(rnd() < 0.4 && about ? { type: about.type, bedrooms: about.bedrooms, lat: about.lat, lng: about.lng } : home()), scope, homes: pick(null, 1, 8) },
      ideas: rnd() < 0.3 ? before.ideas.filter((x) => x.fromScan) : ideas().filter((x) => x.fromScan), source: pick('host', 'typed', 'record', 'one_home') };
    const input = JSON.stringify([before, found]), p = recheckPlan(before, found);
    assert.equal(JSON.stringify([before, found]), input, 'the saved row is not touched by working out the plan');
    // the write itself, into stores that hold another place too, read back as the page would
    const other = { about: { p2: home() }, ideas: { p2: [idea('pool')] } }, stores = { about: { ...other.about, ...(about ? { p1: about } : {}) }, ideas: { ...other.ideas, ...(before.ideas.length ? { p1: before.ideas } : {}) } };
    const wrote = JSON.parse(JSON.stringify(putRow(stores, 'p1', p.after)));
    assert.deepEqual([wrote.about.p2, wrote.ideas.p2], [other.about.p2, other.ideas.p2]);
    const row = { address: p.after.address, about: wrote.about.p1 ?? null, ideas: wrote.ideas.p1 ?? [] };
    assert.deepEqual(flat(row), flat(p.after), 'what is stored is exactly `after`');
    const a = flat(before), b = flat(row), had = about?.was?.about ?? about, said = ['unit', 'whole'].includes(had?.scope);
    const changed = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k] && !MARKER_FIELDS.includes(k.split('/')[2]));
    if (said) for (const k of ['scope', 'homes']) if ((had[k] ?? null) !== (row.about?.[k] ?? null)) changed.push(`/about/${k}`);
    const paths = p.changes.flatMap((x) => x.paths.map((q) => `/${q.join('/')}`));
    assert.deepEqual([...paths].sort(), changed.sort(), input);
    assert.equal(rowDiff(before, row).length, paths.length);
    for (const x of p.changes) { assert.ok(x.text.trim() && !/undefined|NaN|\[object|null/.test(x.text), x.text); const m = /^[^:]+: (.*), becomes (.*)$/.exec(x.text); if (m) assert.notEqual(m[1], m[2], x.text); }
    if (about?.addressChanged) for (const i of row.ideas) assert.ok(!i.lowCents || found.ideas.some((f) => f.key === i.key && f.lowCents === i.lowCents && f.highCents === i.highCents), 'no figure of the earlier address is left');
    // the three answers, each written into the stores and read back
    const read = (o) => ({ about: o.about.p1 ?? null, ideas: o.ideas.p1 ?? [] }), saving = (r) => JSON.parse(JSON.stringify(putRow(stores, 'p1', r))), bare = (o) => JSON.stringify(Object.entries(o ?? {}).filter(([k]) => !MARKER_FIELDS.includes(k)));
    assert.deepEqual(read(stores), { about: before.about, ideas: before.ideas }, 'Cancel: the saved row');
    assert.deepEqual({ address: p.after.address, ...read(wrote) }, JSON.parse(JSON.stringify(p.after)), 'Use these values: exactly `after`');
    const metres = (x, y) => ([x?.lat, x?.lng, y.lat, y.lng].every(Number.isFinite) ? Math.hypot(x.lat - y.lat, (x.lng - y.lng) * Math.cos(34.06 * Math.PI / 180)) * 111195 : Infinity);
    const lotAsHome = scope === 'unit' && about?.scope !== 'unit' && found.source !== 'record', elsewhere = !about?.scope && metres(about, found.about) > 5;
    assert.equal(p.keep === null, about?.addressChanged === true || lotAsHome || elsewhere, input);
    const offer = keepOffer(before, found);
    assert.equal(offer.ok, p.keep !== null);
    assert.equal(offer.earlier !== null, offer.ok && !about?.scope);
    assert.equal(/the unit you just chose is not saved/.test(offer.note), offer.ok && found.address !== before.address);
    if (p.keep) {
      const w = saving(p.keep), r = read(w);
      assert.equal(p.keep.address, before.address);
      assert.equal(JSON.stringify(r.ideas), JSON.stringify(before.ideas));
      assert.equal(bare(r.about), bare(before.about), 'Keep my saved values: nothing but the answer differs');
      assert.equal(r.about.scope, scope);
      if (about?.scope === scope) assert.deepEqual(r.about, about);
      assert.deepEqual([w.about.p2, w.ideas.p2], [other.about.p2, other.ideas.p2]);
      if (paths.length) kept++;
    } else refused++;
    // an idea that is not saved now, also one taken off earlier, comes in only with its own line
    for (const i of row.ideas) if (!before.ideas.some((x) => x.key === i.key)) assert.equal(p.changes.filter((x) => x.text.startsWith(`${i.label}: `) && x.text.endsWith(', added as an idea')).length, 1, input);
    if (paths.length) listed++; else quiet++;
  }
  assert.ok(kept > 200 && refused > 20, `kept ${kept}, not offered ${refused}`);
  assert.ok(quiet > 20 && listed > 200, `both kinds are met (${quiet} with nothing to list, ${listed} with a list)`);
});

test('the same address written another way is the same address; another ZIP, unit, number or street is not', () => {
  const a = '100 North Sample Way, Los Angeles, CA';
  for (const b of ['100 N Sample Way, Los Angeles, CA', `${a} 90097`, `${a} 90097-0001`, '100 n. sample way,  los angeles, ca 90097']) assert.ok(sameAddress(a, b) && sameAddress(b, a), b);
  assert.ok(sameAddress(`${a} 90097`, `${a} 90097-0001`));
  assert.ok(sameAddress('5 Sample Street, Los Angeles', '5 Sample St, Los Angeles') && sameAddress('5 Sample Avenue', '5 Sample Ave') && sameAddress('5 Sample Ave Unit 4', '5 Sample Avenue #4'));
  for (const b of [`${a} 90098`, '100 N Sample Wy, Los Angeles, CA 90097', '102 N Sample Way, Los Angeles, CA', '100 S Sample Way, Los Angeles, CA', '100 N Sample St, Los Angeles, CA', '100 N Sample Way Unit 2, Los Angeles, CA', '']) assert.equal(sameAddress(`${a} 90097`, b), false, b);
});

test('an edited address: no marker, nothing is touched; a marker comes off for another address and is back at the earlier one', () => {
  const A = '400 N Example Ave, Los Angeles, CA 90097', B = typedAt(), plain = saved(HERE), marked = saved(HERE, { scope: 'whole', homes: 1 });
  assert.equal(aboutAfterEdit(plain, A, B), plain);
  assert.equal(aboutAfterEdit(null, A, B), null);
  assert.deepEqual(aboutAfterEdit(marked, A, '400 North Example Avenue, Los Angeles, CA 90097-0001'), marked);
  const off = aboutAfterEdit(marked, A, B);
  assert.deepEqual(off, { ...plain, addressChanged: true, was: { address: A, about: marked } });
  assert.deepEqual(aboutAfterEdit(off, B, '1 Other St'), off);
  assert.deepEqual(aboutAfterEdit(off, '1 Other St', '400 N Example Avenue, Los Angeles, CA 90097'), marked);
  assert.deepEqual(aboutAfterEdit(off, '1 Other St', '400 N Example Avenue, Los Angeles, CA'), { ...marked, at: A });
});

test('a ZIP left out and another one typed later is another address; the earlier one is the same place again', () => {
  const at = (zip) => `12 Elm St, Los Angeles, CA${zip ? ` ${zip}` : ''}`, marked = saved(HERE, { scope: 'whole', homes: 1 });
  const blank = aboutAfterEdit(marked, at('90001'), at(''));
  assert.deepEqual(blank, { ...marked, at: at('90001') }, 'the marker stays, with the ZIP it was for');
  const other = aboutAfterEdit(blank, at(''), at('90099'));
  assert.deepEqual(other, { ...saved(HERE), addressChanged: true, was: { address: at('90001'), about: marked } });
  assert.deepEqual(aboutAfterEdit(blank, at(''), at('90001')), marked);
  assert.deepEqual(aboutAfterEdit(other, at('90099'), at('90001')), marked);
  const again = aboutAfterEdit(other, at('90099'), at(''));
  assert.deepEqual(again, blank);
  assert.equal(aboutAfterEdit(again, at(''), at('90099')).addressChanged, true);
  assert.equal(aboutAfterEdit(plan(blank, [], { about: marked }).after.about, at(''), at('90099')).addressChanged, true, 'also after a check in between');
});

test('"WY" is a state, not a street type: the unit before a city is still read', () => {
  assert.equal(stripUnit('100 Broadway Unit 2 Cheyenne WY 82001').unit, '2');
});
