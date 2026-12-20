// Outside review finding #8: the paths that do not go through the shared identity (the county locator path when the identity service did
// not answer, the whole-building path, the older path) never apply a city's rules from the POSTAL city. They take the assessor record's
// tax-rate city when the record carries it, else they mark the local rules unknown. SYNTHETIC fixtures only (invented addresses).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runCountyPath, settleProfile } from '../../estimate/county-path.js';
import { withRulesJurisdiction, agreedRulesFrom } from '../identity-profile.js';
import { placeName } from '../feasibility.js';
import { sourced } from '../provenance.js';
import { createProfile, setAttribute } from '../profile.js';
import { resolveAddress, BROWSER_GEOCODERS } from '../parcel.js';

const NOW = '2026-12-19T12:00:00Z';
const SFR = '4321 Example Ave, Los Angeles, CA 90099';
const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The synthetic house, its assessor record edited by `edit`. */
function world(edit) {
  const assessor = fx('providers/synthetic-assessor-sfr.json');
  for (const f of assessor.features) edit(f.attributes);
  return async (url) => {
    const d = decodeURIComponent(String(url));
    if (d.includes('CAMS_Locator')) return json(fx('providers/synthetic-cams-sfr.json'));
    if (d.includes('LACounty_Parcel')) return json(assessor);
    if (d.includes('LARIAC')) return json(fx('providers/synthetic-lariac-sfr.json'));
    if (d.includes('overpass')) return json(fx('parcel/overpass-no-features.json'));
    return json({}, 404);
  };
}
const jurOf = (p) => p.attributes.jurisdiction?.value ?? null;

test('#8 county path without the identity: postal city Los Angeles, tax-rate area unincorporated -> unincorporated rules, never the City of LA', async () => {
  const c = await runCountyPath(SFR, { fetch: world((a) => { a.SitusCity = 'LOS ANGELES CA'; a.TaxRateCity = 'UNINCORPORATED'; }), now: NOW });
  assert.equal(c.kind, 'ok');
  const p = await settleProfile(c);
  assert.equal(jurOf(p).unincorporated, true);
  assert.equal(jurOf(p).city, undefined);
  assert.equal(placeName(p), 'unincorporated Los Angeles County');
});

test('#8 county path without the identity: tax-rate city on the record is the rules city, not the postal city', async () => {
  const c = await runCountyPath(SFR, { fetch: world((a) => { a.SitusCity = 'LOS ANGELES CA'; a.TaxRateCity = 'EXAMPLETON'; }), now: NOW });
  const p = await settleProfile(c);
  assert.equal(jurOf(p).city, 'Exampleton');
  assert.equal(placeName(p), 'the City of Exampleton');
});

test('#8 county path without the identity and no tax-rate city on the record: local rules unknown, never the postal city', async () => {
  const c = await runCountyPath(SFR, { fetch: world((a) => { delete a.TaxRateCity; }), now: NOW });
  const p = await settleProfile(c);
  assert.equal(placeName(p), null);
  assert.equal(jurOf(p).countyFips, '06037');
  assert.equal(jurOf(p).city, undefined);
  assert.match(p.attributes.jurisdiction.note ?? '', /not read from the county record/);
});

test('#8 older path: a postal city from the geocoder inside Los Angeles County is never the rules city', () => {
  let p = createProfile();
  p = setAttribute(p, 'jurisdiction', sourced({ country: 'US', state: 'CA', city: 'Los Angeles', county: 'Los Angeles County' }, { tag: 'measured', source: 'OpenStreetMap Nominatim', confidence: 0.65, retrievedAt: NOW }));
  const q = withRulesJurisdiction(p, { now: NOW });
  assert.equal(placeName(q), null);
  assert.equal(jurOf(q).city, undefined);
  // outside Los Angeles County nothing is changed (no local rules are on file there anyway)
  let o = setAttribute(createProfile(), 'jurisdiction', sourced({ country: 'US', state: 'OR', city: 'Portland', county: 'Multnomah County' }, { tag: 'measured', source: 'OpenStreetMap Nominatim', confidence: 0.65, retrievedAt: NOW }));
  assert.equal(jurOf(withRulesJurisdiction(o, { now: NOW })).city, 'Portland');
});

test('#8 whole condominium complex: the rules city only when every unit record agrees', () => {
  const c = (city) => ({ parcelId: '9990006001', city });
  assert.equal(agreedRulesFrom([c('Los Angeles'), c('Los Angeles')]), '9990006001');
  assert.equal(agreedRulesFrom([c('Los Angeles'), c('Exampleton')]), null);
  assert.equal(agreedRulesFrom([]), null);
});

test('#8 older path (core resolveAddress): the assessor tax-rate city decides; none on the record -> local rules unknown, never the geocoder city', async () => {
  const nominatim = fx('parcel/nominatim-la.json');
  const layer = (edit) => { const b = fx('parcel/arcgis-la-parcel.json'); for (const f of b.features) edit(f.attributes); return b; };
  const run = (edit) => resolveAddress('99999 Venice Blvd, Los Angeles, CA 90034', { now: NOW, geocoders: BROWSER_GEOCODERS, sleep: async () => {}, nowMs: () => Date.now(),
    fetch: async (url) => { const d = decodeURIComponent(String(url)); if (d.includes('nominatim')) return json(nominatim); if (d.includes('LACounty_Parcel')) return json(layer(edit)); if (d.includes('overpass')) return json(fx('parcel/overpass-no-features.json')); return json({}, 404); } });
  const un = await run((a) => { a.TaxRateCity = 'UNINCORPORATED'; });
  assert.equal(placeName(un.profile), 'unincorporated Los Angeles County');
  assert.equal(un.profile.attributes.jurisdiction.value.postalCity, 'Los Angeles');
  const none = await run((a) => { delete a.TaxRateCity; });
  assert.equal(placeName(none.profile), null);
  assert.equal(none.profile.attributes.jurisdiction.value.countyFips, '06037');
});
