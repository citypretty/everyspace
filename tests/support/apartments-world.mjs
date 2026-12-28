// The LA County services answered from the repository's SYNTHETIC apartment fixtures (8 homes, 12 bedrooms, invented address and parcel), so a
// test can run the real lookup and the real core instead of a hand-written reply. Used by core and e2e tests alike.
import { readFileSync } from 'node:fs';

const fx = (n) => JSON.parse(readFileSync(new URL(`../../core/tests/fixtures/${n}`, import.meta.url), 'utf8'));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const STREET = '8800 Fixture Way';
/** The fixture address with whatever unit is typed after the street. */
export const typedAt = (unit = '') => `${STREET}${unit ? ` ${unit}` : ''}, Los Angeles, CA 90097`;

/** A house with a second home on one parcel (2 homes, 5 bedrooms, invented), or one condominium record that is Unit 1's own (2 bedrooms). */
const RECORDS = {
  adu: { file: 'synthetic-assessor-apartments.json', set: { UseCode: '0100', UseDescription: 'Single', Units1: 1, Bedrooms1: 3, Bathrooms1: 2, SQFTmain1: 1600, Units2: 1, Bedrooms2: 2, Bathrooms2: 1, SQFTmain2: 700, Units3: null, Bedrooms3: null, Bathrooms3: null, SQFTmain3: null } },
  house: { file: 'synthetic-assessor-apartments.json', set: { UseCode: '0100', UseDescription: 'Single', Units1: 1, Bedrooms1: 3, Bathrooms1: 2, SQFTmain1: 1600, Units2: null, Bedrooms2: null, Bathrooms2: null, SQFTmain2: null, Units3: null, Bedrooms3: null, Bathrooms3: null, SQFTmain3: null } },
  condo: { file: 'synthetic-assessor-condo-single.json', set: { SitusUnit: 'NO 1', SitusHouseNo: '8800', SitusStreet: 'FIXTURE WAY', SitusAddress: '8800 FIXTURE WAY   NO 1', SitusZIP: '90097-0001', SitusFullAddress: '8800 FIXTURE WAY NO 1 LOS ANGELES CA 90097', Bedrooms1: 2 } },
};

/** A fetch for that parcel. @param {string|null} recordUnit the unit label the assessor record itself carries, or null for none @param {'apartments'|'adu'|'house'|'condo'|'down'|'timeout'} [kind] 'down': no service answers; 'timeout': every request times out
 * @param {{identity?: boolean}} [o] identity: the shared identity's own parcel query is answered too, so the address is matched to that one parcel */
export function apartments(recordUnit = null, kind = 'apartments', { identity = false } = {}) {
  return async (url) => {
    if (kind === 'down') return json({}, 503);
    if (kind === 'timeout') throw new DOMException('The operation timed out.', 'TimeoutError');
    const u = String(url), d = decodeURIComponent(u);
    // the shared identity's parcel query is not answered (unless asked for), so the county lookup runs (as in core/tests/quick-scan.test.mjs)
    if (!identity && d.includes('LACounty_Parcel') && /outFields=AIN,APN,SitusHouseNo/.test(d)) return json({ error: { code: 503, message: 'not answered in this test' } });
    if (d.includes('CAMS_Locator')) return json(fx('providers/synthetic-cams-apartments.json'));
    if (d.includes('LACounty_Parcel')) {
      const rec = RECORDS[kind], r = fx(`providers/${rec?.file ?? 'synthetic-assessor-apartments.json'}`);
      if (rec) for (const f of r.features) Object.assign(f.attributes, rec.set);
      if (recordUnit) for (const f of r.features) f.attributes.SitusUnit = recordUnit;
      return json(r);
    }
    if (d.includes('LARIAC')) return json(fx('providers/synthetic-lariac-apartments.json'));
    if (d.includes('overpass')) return json(fx('parcel/overpass-no-features.json'));
    if (d.includes('nominatim')) return json([]);
    return json({}, 404);
  };
}
