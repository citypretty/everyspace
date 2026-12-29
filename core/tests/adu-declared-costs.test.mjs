// What ADUs were declared to cost on City of Los Angeles permits, beside the ADU suggestions of "Your spaces" (example homes, real totals table).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildSpaces } from '../spaces.js';
import { declaredCost, DECLARED_KIND } from '../adu-declared-costs.js';

const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'));
const { _credit, ...R } = read('./fixtures/spaces-recorded.json');
const TABLE = read('../data/adu-declared-costs.json');
const place = (city, countyFips = '06037', state = 'CA') => ({ jurisdiction: { value: { country: 'US', state, countyFips, city }, tag: 'measured' } });
const run = (zip, { change = {}, declared = TABLE, k = 'house' } = {}) => buildSpaces({ profile: { attributes: { ...R[k].attributes, ...change } }, geometry: R[k].geometry, rents: R[k].rents, city: R[k].city, answers: { isHome: true }, zip, declared });
const line = (r, id) => r.additions.find((a) => a.id === id).declared ?? null;
const ADUS = Object.keys(DECLARED_KIND);
/** A small invented table: every figure differs, so a wrong row shows. */
const MADE = { source: 'City of Los Angeles building permits', columns: TABLE.columns,
  city: { detached: [5000, 81000, 111000, 151000, 2020, 2026, 5000, 850, 1, 2, 3], garage: [4000, 21000, 31000, 41000, 2020, 2026, 4000, 400, 1, 2, 3], junior: [800, 11000, 16000, 26000, 2020, 2026, 90, 490, 1, 2, 3], conversion: [9, 1000, 1000, 1000, 2020, 2020, 0, null, null, null, null] },
  zips: { 90066: { detached: [214, 95000, 148000, 210000, 2020, 2026, 214, 1010, 1, 2, 3], garage: [77, 25000, 36000, 52000, 2021, 2026, 70, 400, 1, 2, 3] } } };

test('a City ZIP code with enough permits shows its own figures, and says they are what was declared', () => {
  assert.equal(line(run('90066', { declared: MADE }), 'adu'), 'New detached ADUs permitted in 90066 from 2020 to 2026 declared a median $148,000 (middle half $95,000 to $210,000; 214 permits; median size 1,010 sq ft). Declared on the permit, which is usually below the final cost. Source: City of Los Angeles building permits.');
  const [n, low, mid, high] = TABLE.zips['90066'].detached, said = line(run('90066'), 'adu'), usd = (x) => `$${(Math.round(x / 1000) * 1000).toLocaleString('en-US')}`;
  assert.ok(n >= 10 && said.includes('in 90066') && said.includes(`a median ${usd(mid)} (middle half ${usd(low)} to ${usd(high)}; ${n} permits`), said);
});

test('a detached ADU, a garage and a junior unit each use their own row', () => {
  const r = run('90066', { declared: MADE });
  assert.match(line(r, 'adu'), /^New detached ADUs .* \$148,000 /);
  assert.match(line(r, 'garage_home'), /^Garages turned into ADUs permitted in 90066 from 2021 to 2026 declared a median \$36,000 .*77 permits\)/);
  assert.match(line(r, 'jadu'), /^Junior ADUs .*across the whole City of Los Angeles .* \$16,000 /);
  for (const a of r.additions) if (!ADUS.includes(a.id)) assert.equal(a.declared, undefined, a.id);
});

test('a ZIP code with too few permits, or none known, shows the whole City and says so', () => {
  assert.equal(TABLE.zips['90077'].garage, undefined);
  const thin = line(run('90077'), 'garage_home');
  assert.match(thin, /across the whole City of Los Angeles/); assert.match(thin, /90077 has too few for a figure of its own\./);
  assert.ok(thin.includes(`${TABLE.city.garage[0].toLocaleString('en-US')} permits`));
  const none = line(run(null), 'adu');
  assert.match(none, /across the whole City of Los Angeles/); assert.doesNotMatch(none, /too few/);
});

test('outside the City of Los Angeles, or without the table, there is no line', () => {
  for (const change of [place('Culver City'), place(null), place('Irvine', '06059'), place('Los Angeles', '48453', 'TX')]) {
    const r = run('90066', { change });
    assert.ok(r.additions.length); assert.ok(r.additions.every((a) => a.declared === undefined), JSON.stringify(change));
  }
  assert.ok(run('90066', { declared: null }).additions.every((a) => a.declared === undefined));
  assert.equal(declaredCost({ ...MADE, city: { detached: [12, null, 5, 9, 2020, 2026] }, zips: {} }, 'adu', '90066'), null, 'half a row is no row');
});

test('every ZIP code and suggestion reads whole: no gap in the words, and always "declared on the permit"', () => {
  for (const zip of [null, '00000', ...Object.keys(TABLE.zips)]) for (const id of ADUS) {
    const t = declaredCost(TABLE, id, zip);
    assert.match(t, /declared a median \$[\d,]+ \(middle half \$[\d,]+ to \$[\d,]+; [\d,]+ permits/); assert.match(t, /Declared on the permit, which is usually below the final cost\./);
    assert.doesNotMatch(t, /undefined|NaN|null|\$0\b|quote|pays? back/i);
  }
});

test('the table holds totals only: no figure of a ZIP code from fewer than ten permits, quartiles in order', () => {
  assert.equal(TABLE.minPermits, 10);
  const rows = [...Object.values(TABLE.city), ...Object.values(TABLE.zips).flatMap((z) => Object.values(z))];
  for (const [n, low, mid, high, from, to, sized, ...size] of rows) {
    assert.ok(n >= 10 && low > 0 && low <= mid && mid <= high && from >= 2020 && from <= to && to <= 2026 && sized <= n);
    assert.ok(sized >= 10 ? size.every((x) => x > 0) : size.every((x) => x === null));
  }
  assert.ok(Object.keys(TABLE.zips).every((z) => /^9\d{4}$/.test(z)));
});

test('the line changes no total, cost or payback', () => {
  const plain = ({ additions, ...r }) => ({ ...r, additions: additions.map(({ declared, ...a }) => a) });
  for (const k of Object.keys(R)) assert.deepEqual(plain(run('90066', { k })), plain(run('90066', { k, declared: null })), k);
  const r = run('90066');
  assert.deepEqual([r.best.total, r.best.low, r.best.high, r.withAdditions.total], [3231, 3231, 3231, 8723], 'recorded from 35a18c7');
});

/** What the build script's rule says of invented descriptions: true = other work besides the one ADU, so the permit is left out. */
const otherWork = (rows) => JSON.parse(execFileSync('python3', ['-I', '-c', `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("build", sys.argv[1]); b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b)
print(json.dumps([b.other_work(k, b.words(t)) for k, t in json.loads(sys.argv[2])]))`, fileURLToPath(new URL('../../scripts/build-adu-declared-costs.py', import.meta.url)), JSON.stringify(rows)], { encoding: 'utf8' }));

test('a permit that also covers other work is left out of its kind, and a plain one stays (invented descriptions)', () => {
  const HOUSE = ['and remodel the existing single family dwelling', 'and addition to (E) single family dwelling', 'and convert den to a study for main house', 'and convert (E) SFD to duplex', 'with new dwelling unit per SB9'];
  const NEW = ['and new 2-car garage', 'and new carport', 'and new rec room'];
  const cases = {
    detached: { plain: ['New detached accessory dwelling unit', '(N) 2-story A.D.U. with covered porch and roof deck'],
      other: ['with attached 2-car garage', 'over new 3 car garge', 'and carport', 'with attached rec room', 'and recreation room', 'with storage room', 'and workshop', 'and pool house'].map((x) => `New detached ADU ${x}`) },
    garage: { plain: ['Convert (E) detached garage to ADU', 'Convert attached garage of (E) SFD into new accessory dwelling unit, no structural work'], other: [...HOUSE, ...NEW].map((x) => `Convert (E) garage to ADU ${x}`) },
    conversion: { plain: ['Convert (E) rec room to ADU', 'Convert portion of (E) duplex to accessory dwelling unit'], other: [...HOUSE, ...NEW].map((x) => `Convert (E) basement to ADU ${x}`) },
    addition: { plain: ["10' x 12' addition to and convert (E) garage to ADU", 'Attached ADU addition to (E) 1-story SFD'], other: [...HOUSE, ...NEW].map((x) => `Add 200 sf to (E) garage and convert to ADU ${x}`) },
    junior: { plain: ['Convert portion of (E) SFD to JADU', 'Convert (E) bedroom and bathroom into junior accessory dwelling unit. No structural changes'],
      other: [...[...HOUSE, 'and new kitchen for main house', 'and add a bathroom', 'and create new bedroom'].map((x) => `Convert portion of (E) SFD to JADU ${x}`),
        'Whole house remodel and JADU conversion', 'Convert (E) duplex to SFD with JADU', 'Convert (E) JADU to living space', 'Remove JADU and convert back to bedroom', 'Convert JADU into ADU'] },
  };
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(TABLE.kinds).sort());
  const rows = Object.entries(cases).flatMap(([k, c]) => [...c.plain.map((t) => [k, t, false]), ...c.other.map((t) => [k, t, true])]);
  const said = otherWork(rows.map(([k, t]) => [k, t]));
  assert.deepEqual(rows.map(([k, t], i) => [k, t, said[i]]), rows);
});

test('a misspelled garage is read as a garage, so it is never a junior unit made from part of the house', () => {
  const words = (t) => execFileSync('python3', ['-I', '-c', 'import importlib.util, sys; sys.dont_write_bytecode = True; s = importlib.util.spec_from_file_location("b", sys.argv[1]); b = importlib.util.module_from_spec(s); s.loader.exec_module(b); print(b.words(sys.argv[2]))', fileURLToPath(new URL('../../scripts/build-adu-declared-costs.py', import.meta.url)), t], { encoding: 'utf8' });
  assert.match(words('Convert (E) attached garrage, garaege, garge, det. gar to JADU'), /ATTACHED GARAGE, GARAGE, GARAGE, DET\. GARAGE TO/);
});

test('the table says what was left out and how many', () => {
  for (const k of Object.keys(TABLE.kinds)) { assert.match(TABLE.kinds[k], /other work are left out/); assert.ok(TABLE.rows.otherWorkToo[k] > 0, k); }
});

test('cost and payback are as at 35a18c7: the declared median of junior units alone does not make payback look faster', () => {
  const r = run('90066'), of = (id) => r.additions.find((a) => a.id === id);
  assert.deepEqual(['adu', 'garage_home', 'jadu'].map((id) => [of(id).cost.low, of(id).cost.high, of(id).payback.low.toFixed(3), of(id).payback.high.toFixed(3)]),
    [[100800, 200000, '3.294', '6.536'], [40000, 200000, '1.679', '8.396'], [40000, 75000, '3.483', '6.531']], 'recorded from 35a18c7');
  assert.deepEqual([r.withAdditions.costLow, r.withAdditions.costHigh], [180800, 475000], 'recorded from 35a18c7');
  assert.match(of('jadu').cost.note, /^low end: an earlier, broader permit-declared figure/);
  assert.match(of('jadu').declared, /declared a median \$20,000 /);
});
