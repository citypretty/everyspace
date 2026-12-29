// What ADUs were declared to cost on City of Los Angeles permits, beside the ADU suggestions of "Your spaces" (example homes, real totals table).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
