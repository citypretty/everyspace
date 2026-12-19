// Made-up properties for the owner journey against the local backend. The LA County services the address scan asks are
// answered from SYNTHETIC records (core/tests/fixtures/providers, invented addresses); a few are varied here (a lot with a
// second dwelling, a 34-unit building). Nothing here describes a real property.
import { readFileSync } from 'node:fs';

const FX = new URL('../../core/tests/fixtures/', import.meta.url);
const fx = (n) => JSON.parse(readFileSync(new URL(n, FX), 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));

function retarget(cams, assessor, lariac, { from, to, zip }) {
  const swap = (s) => (typeof s === 'string' ? s.replaceAll(from, to).replaceAll(from.toUpperCase(), to.toUpperCase()) : s);
  const walk = (o) => { if (Array.isArray(o)) return o.map(walk); if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, walk(v)])); return swap(o); };
  const out = [walk(cams), walk(assessor), walk(lariac)];
  if (zip) for (const x of out) JSON.stringify(x);
  return out;
}

const sfr = [fx('providers/synthetic-cams-sfr.json'), fx('providers/synthetic-assessor-sfr.json'), fx('providers/synthetic-lariac-sfr.json')];
const condo = [fx('providers/synthetic-cams-condo.json'), fx('providers/synthetic-assessor-condo-complex.json'), fx('providers/synthetic-lariac-condo.json')];
const apts = [fx('providers/synthetic-cams-apartments.json'), fx('providers/synthetic-assessor-apartments.json'), fx('providers/synthetic-lariac-apartments.json')];

// A house with a second dwelling on the lot: the assessor record says two units.
const adu = retarget(...clone(sfr), { from: '4321 Example Ave', to: '4325 Example Ave' });
for (const f of adu[1].features) Object.assign(f.attributes, { UseDescription: 'Two Units', Units1: 2, UseCode: '0200', UseCodeDescChar1: 'Residential', UseCodeDescChar2: 'Two Units' });

// A 34-unit apartment building.
const big = retarget(...clone(apts), { from: '8800 Fixture Way', to: '8820 Fixture Way' });
for (const f of big[1].features) Object.assign(f.attributes, { Units1: 34, SQFTmain1: 30600, Bedrooms1: 51 });

export const WORLD = {
  house: { address: '4321 Example Ave, Los Angeles, CA 90099', files: sfr },
  houseWithAdu: { address: '4325 Example Ave, Los Angeles, CA 90099', files: adu },
  condoUnit: { address: '7700 Sample Ct, Los Angeles, CA 90098', files: condo },
  building34: { address: '8820 Fixture Way, Los Angeles, CA 90097', files: big },
};

/** Which made-up property a county request is about (by the address or point in it); the house when it cannot tell. */
export function worldFor(url) {
  const d = decodeURIComponent(url).toLowerCase();
  if (d.includes('4325')) return WORLD.houseWithAdu;
  if (d.includes('7700') || d.includes('sample')) return WORLD.condoUnit;
  if (d.includes('8820') || d.includes('fixture')) return WORLD.building34;
  return null;
}
