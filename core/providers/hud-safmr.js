// @ts-check
// HUD Small Area Fair Market Rents by ZIP, dollars a month for 0 to 4 bedrooms. A ZIP of the Los Angeles metro's FY2027 table kept in this
// repository (core/data/hud-safmr-la.js): that table, unless the lookup says the home is in another county. Any other ZIP: HUD's own public map layer (FY2026), asked
// once per ZIP. US government work.
// HUD sets a rent per ZIP AND metro area. The table also lists ZIPs that cross the county line, and its rent is not that of a home on the other
// side. The layer's answer does not say which metro area it is for, so such a ZIP has no rent there: neither the table's nor the layer's.
import { HUD_SAFMR_LA } from '../data/hud-safmr-la.js';
import { knownOutsideLaCounty } from '../price-coverage.js';
import { callJson, qs, fail } from './util.js';

export const HUD_LAYER_URL = 'https://services.arcgis.com/VTyQ9soqVukalItT/arcgis/rest/services/HUD_PDR_Small_Area_Fair_Market_Rents/FeatureServer/1';

/**
 * @param {string} zip @param {any} deps @param {any} profile the home's; when its county is known and is not Los Angeles, the metro table is not used
 * @returns {Promise<any>} {ok, zip, byBeds:number[5], source, url, laMetro?:true} laMetro: from the Los Angeles metro table;
 *   or {ok:false, code}: 'other_area' = HUD has rents for this ZIP, but none that is known to be for this home's metro area
 */
export async function zipRents(zip, deps, profile) {
  const z = String(zip ?? '').slice(0, 5);
  if (!/^\d{5}$/.test(z)) return fail('no ZIP code', 'bad_query');
  const row = /** @type {Record<string,string>} */ (HUD_SAFMR_LA.rows)[z];
  if (row && knownOutsideLaCounty(profile)) return fail(`ZIP ${z} is in the Los Angeles metro table and the home is in another county`, 'other_area');
  if (row) return { ok: true, zip: z, byBeds: row.split(' ').map(Number), source: `${HUD_SAFMR_LA.dataset}, ZIP ${z}`, url: HUD_SAFMR_LA.sourceUrl, laMetro: true };
  const r = await callJson(`${HUD_LAYER_URL}/query?` + qs({ where: `ID='${z}'`, outFields: 'ID,SAFMR_0BR,SAFMR_1BR,SAFMR_2BR,SAFMR_3BR,SAFMR_4BR', returnGeometry: 'false', f: 'json' }), deps);
  if (!r.ok) return r;
  if (new Set(r.json?.features?.map((f) => JSON.stringify([0, 1, 2, 3, 4].map((n) => Number(f.attributes?.[`SAFMR_${n}BR`]))))).size > 1) return fail(`HUD has more than one rent for ZIP ${z}`, 'other_area');
  const a = r.json?.features?.[0]?.attributes;
  const byBeds = [0, 1, 2, 3, 4].map((n) => Number(a?.[`SAFMR_${n}BR`]));
  if (!a || !byBeds.every((v) => Number.isFinite(v) && v > 0)) return fail(`HUD has no rent for ZIP ${z}`, 'no_match');
  return { ok: true, zip: z, byBeds, source: `HUD Small Area Fair Market Rents FY2026, ZIP ${z}`, url: HUD_LAYER_URL };
}
