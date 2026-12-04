import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_HANDOFF_BYTES, readCityPrettyHandoff } from '../city-pretty-handoff.js';
import { lookupLaHandoffAddress } from '../providers/la-assessor.js';
import { countyAddress, countyParcel, handoff } from './fixtures/city-pretty-handoff.mjs';

const point = { lat: 34.0537, lng: -118.2427 };
const ain = '0123456789';
const read = (file) => readCityPrettyHandoff(JSON.stringify(file));

test('reads an Everyspace file with the Python exporter IDs and preserves leading zeroes', async () => {
  assert.deepEqual(await read(handoff), { ain, point, siteId: handoff.site_id, releaseId: handoff.source_release.id });
});

test('rejects edited payloads, unsupported releases, unsafe sizes, and other destinations or match states', async () => {
  await assert.rejects(read({ ...handoff, intervention_candidate: 'Changed' }), /changed since/);
  await assert.rejects(read({ ...handoff, handoff_id: '0'.repeat(24) }), /changed since/);
  await assert.rejects(read({ ...handoff, source_release: { ...handoff.source_release, manifest_sha256: '0'.repeat(64) } }), /not supported/);
  await assert.rejects(read({ ...handoff, destination: { product: 'streetforge', purpose: 'site-context' } }), /one confirmed Everyspace parcel/);
  await assert.rejects(read({ ...handoff, parcel_match: { ...handoff.parcel_match, status: 'ambiguous' } }), /one confirmed/);
  await assert.rejects(read({ ...handoff, geometry: { type: 'Point', coordinates: [0, 0] } }), /one confirmed/);
  await assert.rejects(read({ ...handoff, unexpected: true }), /one confirmed/);
  await assert.rejects(readCityPrettyHandoff('!'), /valid JSON/);
  await assert.rejects(readCityPrettyHandoff('é'.repeat(MAX_HANDOFF_BYTES)), /smaller than/);
});

test('requests only one exact parcel number and returns the normalized county address', async () => {
  const result = await lookupLaHandoffAddress(ain, point, { fetch: async (url) => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('where'), `AIN='${ain}'`);
    assert.equal(params.get('geometry'), null);
    assert.equal(params.get('outFields'), 'AIN,SitusHouseNo,SitusAddress,SitusUnit,SitusCity,SitusZIP');
    return Response.json({ features: [countyParcel] });
  } });
  assert.deepEqual(result, { ok: true, address: countyAddress });
});

test('withholds an address when the live parcel or its geometry cannot confirm the file', async () => {
  const lookup = (body, pt = point) => lookupLaHandoffAddress(ain, pt, { fetch: async () => Response.json(body) });
  assert.equal((await lookup({ features: [countyParcel] }, { lat: 0, lng: 0 })).code, 'no_match');
  assert.equal((await lookup({ features: [countyParcel, countyParcel] })).code, 'no_match');
  assert.equal((await lookup({ features: [{ ...countyParcel, geometry: { rings: 'bad' } }] })).code, 'no_match');
  assert.equal((await lookup({ features: [{ ...countyParcel, attributes: { AIN: ain } }] })).code, 'no_address');
  assert.equal((await lookup({ error: { code: 500 } })).code, 'unavailable');
  let requested = false;
  const invalid = await lookupLaHandoffAddress("' OR 1=1", point, { fetch: async () => { requested = true; } });
  assert.equal(invalid.code, 'bad_query');
  assert.equal(requested, false);
});
