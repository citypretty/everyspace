// A ZIP code that crosses the Los Angeles County line: the Los Angeles metro table's rent is for a home in that county only. For a home on the
// other side no figure anywhere is made from it. Fictional profiles; HUD's published rents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HUD_SAFMR_LA } from '../data/hud-safmr-la.js';
import { leasePrice } from '../lease-prices.js';
import { createProfile } from '../profile.js';
import { zipRents } from '../providers/hud-safmr.js';
import { draftsFrom } from '../space-drafts.js';
import { buildSpaces } from '../spaces.js';

const NOW = '2026-12-29T00:00:00Z', FX = JSON.parse(readFileSync(new URL('./fixtures/spaces-recorded.json', import.meta.url), 'utf8')).house;
const A = (v, tag = 'measured') => ({ value: v, tag, source: 'test', confidence: 0.9, retrievedAt: NOW });
const LA = '06037', ORANGE = '06059', CROSSING = { 90630: ORANGE, 90623: ORANGE, 90631: ORANGE, 91362: '06111', 93063: '06111', 91709: '06071' };
const home = (countyFips, zip, extra = {}) => ({ geometry: FX.geometry, history: {}, attributes: { ...FX.attributes, address: A(`1 Example St, Example City, CA ${zip}`), bedrooms: A(3), property_type: A('single_family'), units: A(1), parcel_id: A('X-1'),
  jurisdiction: A({ country: 'US', state: 'CA', countyFips, county: 'Example County', city: 'Example City' }), ...extra } });
const attributes = (...f) => ({ features: f.map((v) => ({ attributes: Object.fromEntries(v.map((x, i) => [`SAFMR_${i}BR`, x])) })) });
/** HUD's layer, doubled; `asked` keeps what was sent to it. */
const layer = (body, asked = []) => ({ now: NOW, fetch: async (u) => { asked.push(String(u)); return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }); } });
const HUD = [2350, 2410, 2840, 3860, 4600];
/** Every figure made from the ZIP's rents: the spaces, the totals, the additions, the lease's benchmark and the Host Console's drafts. */
const figures = (profile, rents, zip) => {
  const lives = [true, false].map((liveHere) => buildSpaces({ profile, geometry: profile.geometry, rents, zip, answers: { isHome: true, liveHere } }));
  return { lives, lease: leasePrice({ categoryKey: 'entire_home', stay: 'lease', unit: 'month' }, profile, NOW, { view: 'house', spaces: { rents, bedrooms: null } }),
    drafts: [true, false].map((liveHere) => draftsFrom({ profile, rents, picks: { picks: { home: 'lease', rooms: 'lease' }, said: { isHome: true }, owner: {} }, liveHere })) };
};
const rentUses = (r) => r.spaces.flatMap((s) => s.uses.filter((u) => u.id === 'lease' && ['home', 'rooms', 'guest_house', 'second_home', 'units'].includes(s.id)));
const HUD_WORDS = /Small Area Fair Market|huduser/;

test('a home in another county, in a ZIP the Los Angeles metro table also lists: no figure from it anywhere', async () => {
  for (const [zip, county] of Object.entries(CROSSING)) for (const body of [attributes(HUD_SAFMR_LA.rows[zip].split(' ').map(Number)), attributes(HUD), attributes(HUD, HUD), { features: [] }]) {
    const profile = home(county, zip), rents = await zipRents(zip, layer(body), profile);
    assert.deepEqual([rents.ok, rents.code, rents.byBeds], [false, 'other_area', undefined], zip);
    const f = figures(profile, rents, zip);
    for (const r of f.lives) {
      assert.ok(rentUses(r).length > 0 && rentUses(r).every((u) => u.monthly === null), zip);
      for (const id of ['adu', 'garage_home', 'jadu', 'bedroom']) assert.ok(!(r.additions.find((a) => a.id === id)?.addedMonthly > 0), `${zip} ${id}`);
      assert.doesNotMatch(JSON.stringify(r), HUD_WORDS, zip);
    }
    assert.equal(f.lease, null, zip);
    assert.deepEqual(f.drafts, [[], []], zip);
  }
});

test('the same ZIP in Los Angeles County: the metro table, nothing asked of HUD, and every figure is there', async () => {
  for (const zip of Object.keys(CROSSING)) {
    const asked = [], profile = home(LA, zip), rents = await zipRents(zip, layer(attributes(HUD), asked), profile);
    assert.deepEqual(rents, { ok: true, zip, byBeds: HUD_SAFMR_LA.rows[zip].split(' ').map(Number), source: `HUD Small Area Fair Market Rents FY2027, ZIP ${zip}`, url: HUD_SAFMR_LA.sourceUrl, laMetro: true });
    assert.deepEqual(asked, []);
    const [living, away] = figures(profile, rents, zip).lives;
    assert.equal(away.spaces.find((s) => s.id === 'home').uses.find((u) => u.id === 'lease').monthly, rents.byBeds[3], zip);
    assert.ok(living.spaces.find((s) => s.id === 'rooms').uses[0].monthly > 0, zip);
    for (const id of ['adu', 'garage_home', 'jadu', 'bedroom']) assert.ok(living.additions.find((x) => x.id === id).addedMonthly > 0, `${zip} ${id}`);
  }
  const rents = await zipRents('90630', layer({}), home(LA, '90630'));
  assert.equal(rents.byBeds[3], 4210);
});

test('all 474 ZIPs of the table: used in Los Angeles County with or without a parcel and where the county is not known, and refused for another county', async () => {
  const zips = Object.keys(HUD_SAFMR_LA.rows), off = { ...layer({}), fetch: async () => { throw new Error('not asked'); } }, gone = { value: null, tag: 'unavailable' };
  assert.equal(zips.length, 474);
  for (const zip of zips) {
    assert.deepEqual((await zipRents(zip, off, home(LA, zip))).byBeds, HUD_SAFMR_LA.rows[zip].split(' ').map(Number), zip);
    assert.equal((await zipRents(zip, off, home(ORANGE, zip))).ok, false, zip);
  }
  const want = HUD_SAFMR_LA.rows['90630'].split(' ').map(Number);
  for (const [why, p] of Object.entries({ 'no profile': undefined, 'empty profile': createProfile(), 'no parcel': home(LA, '90630', { parcel_id: gone }), 'no county': home(LA, '90630', { jurisdiction: gone }), 'a county the owner typed': home(LA, '90630', { jurisdiction: A({ countyFips: ORANGE }, 'owner-confirmed') }) }))
    assert.deepEqual((await zipRents('90630', off, p)).byBeds, want, why);
  assert.equal((await zipRents('90630', off, home(ORANGE, '90630', { parcel_id: gone }))).code, 'other_area');
});

test('a Los Angeles home with no parcel on file: a whole condominium building, and details added by hand, keep their rent', async () => {
  const off = { ...layer({}), fetch: async () => { throw new Error('not asked'); } }, gone = { value: null, tag: 'unavailable' };
  const condo = home(LA, '90012', { parcel_id: gone, units: A(12), property_type: A('multi_family'), bedrooms: A(24) });
  const lease = async (profile, id) => buildSpaces({ profile, geometry: profile.geometry ?? null, rents: await zipRents('90012', off, profile), zip: '90012', answers: { isHome: true, liveHere: false } })
    .spaces.find((s) => s.id === id).uses.find((u) => u.id === 'lease').monthly;
  assert.equal(await lease(condo, 'one_home'), 3150);
  assert.equal(await lease(createProfile(), 'home'), 4000);
});

test('any other ZIP: HUD\'s own layer as before; two rents for one ZIP are none, since the answer does not say which area each is for', async () => {
  for (const p of [home(ORANGE, '92701'), home(ORANGE, '92701', { parcel_id: { value: null, tag: 'unavailable' } }), undefined]) {
    const asked = [], r = await zipRents('92701', layer(attributes(HUD), asked), p);
    assert.deepEqual(r, { ok: true, zip: '92701', byBeds: HUD, source: 'HUD Small Area Fair Market Rents FY2026, ZIP 92701', url: 'https://services.arcgis.com/VTyQ9soqVukalItT/arcgis/rest/services/HUD_PDR_Small_Area_Fair_Market_Rents/FeatureServer/1' });
    assert.equal(asked.length, 1);
  }
  assert.equal((await zipRents('92701', layer(attributes(HUD, [2000, 2100, 2500, 3300, 4000])), home(ORANGE, '92701'))).code, 'other_area');
  assert.deepEqual((await zipRents('92701', layer(attributes(HUD, HUD)), home(ORANGE, '92701'))).byBeds, HUD, 'two identical rows are one answer');
  assert.equal((await zipRents('92701', layer({ features: [] }), home(ORANGE, '92701'))).code, 'no_match');
});

test('the pages hand the home over with its ZIP, and the footer names both lease sources and where each is used', () => {
  const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  assert.match(read('estimate/your-spaces.js'), /zipRents\(zip, deps, profile\)/);
  assert.match(read('host/index.html'), /R\.zipRents\(.*, deps, res\.profile\)/);
  assert.ok(read('estimate/index.html').includes('12-month lease figures: in Los Angeles County, HUD Fair Market Rents FY2027 for the Los Angeles metro area; elsewhere, HUD Small Area Fair Market Rents FY2026 for the home\'s ZIP code ('));
});
