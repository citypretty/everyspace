// The LA County services answered from the repository's SYNTHETIC apartment fixtures (8 homes, 12 bedrooms, invented address and parcel), so a
// test can run the real lookup and the real core instead of a hand-written reply. Used by core and e2e tests alike.
import { readFileSync } from 'node:fs';

const fx = (n) => JSON.parse(readFileSync(new URL(`../../core/tests/fixtures/${n}`, import.meta.url), 'utf8'));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const STREET = '8800 Fixture Way';
/** The fixture address with whatever unit is typed after the street. */
export const typedAt = (unit = '') => `${STREET}${unit ? ` ${unit}` : ''}, Los Angeles, CA 90097`;

/** A fetch for that parcel. @param {string|null} recordUnit the unit label the assessor record itself carries, or null for none */
export function apartments(recordUnit = null) {
  return async (url) => {
    const u = String(url), d = decodeURIComponent(u);
    // the shared identity's parcel query is not answered, so the county lookup runs (as in core/tests/quick-scan.test.mjs)
    if (d.includes('LACounty_Parcel') && /outFields=AIN,APN,SitusHouseNo/.test(d)) return json({ error: { code: 503, message: 'not answered in this test' } });
    if (d.includes('CAMS_Locator')) return json(fx('providers/synthetic-cams-apartments.json'));
    if (d.includes('LACounty_Parcel')) {
      const r = fx('providers/synthetic-assessor-apartments.json');
      if (recordUnit) for (const f of r.features) f.attributes.SitusUnit = recordUnit;
      return json(r);
    }
    if (d.includes('LARIAC')) return json(fx('providers/synthetic-lariac-apartments.json'));
    if (d.includes('overpass')) return json(fx('parcel/overpass-no-features.json'));
    if (d.includes('nominatim')) return json([]);
    return json({}, 404);
  };
}
