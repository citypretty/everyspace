// 500 seeded variants of the example homes, and every example home as it is, none with an owner's word on a second home: used to hold the
// totals to what commit 1201308 gave (fixtures/spaces-1201308.json, written by running this same function on that commit's code).
/** @param {any} R the example homes @param {any} buildSpaces @param {any} laCityFacts */
export async function variantResults(R, buildSpaces, laCityFacts) {
  let s = 20261228;
  const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const of = (list) => list[Math.floor(rnd() * list.length)];
  const REC = { tag: 'estimated', source: 'LA County Assessor' }, ROLL = { tag: 'measured', source: 'LA County Assessor' };
  const one = async (k, change, geometry, answers, rows) => {
    const city = rows === null ? R[k].city : await laCityFacts({ apn: '0000-000-002' }, { fetch: async (u) => new Response(JSON.stringify(rows[/resource\/([\w-]+)\.json/.exec(u)[1]] ?? []), { status: 200, headers: { 'content-type': 'application/json' } }) });
    const r = buildSpaces({ profile: { attributes: { ...R[k].attributes, ...change } }, geometry, rents: R[k].rents, city, answers });
    return `${r.best.total} ${r.withAdditions.total} ${Object.entries(r.best.picks).map(([id, u]) => `${id}:${u.id}:${u.monthly}`).sort().join(' ')}`;
  };
  const out = [];
  for (const k of Object.keys(R)) out.push(await one(k, {}, R[k].geometry, {}, null));
  for (let i = 0; i < 500; i++) {
    const k = of(['house', 'house', ...Object.keys(R)]), geometry = structuredClone(R[k].geometry), sqft = of([120, 219, 220, 300, 440, 600, 900, 1500]), beds = of([null, 0, 1, 2]), estimate = rnd() < 0.8;
    const lot = of(['as is', 'as is', 'two more', 'one only']);
    if (geometry?.buildings?.length && lot === 'two more') geometry.buildings.push(structuredClone(geometry.buildings[0]));
    if (geometry?.buildings?.length && lot === 'one only') geometry.buildings = geometry.buildings.slice(-1);
    const change = !estimate ? {} : { units: { value: of([1, 2, 3]), ...ROLL }, bedrooms: { value: 3 + (beds ?? 0), ...ROLL }, living_area_sqft: { value: 1400 + sqft, ...ROLL }, use_code: { value: '0100', ...ROLL, method: 'assessor roll 2026' },
      property_type: { value: of(['single_family', 'multi_family']), ...REC }, adu_present: { ...REC, value: true, method: 'second living-area record on the county record (record 2)' },
      adu_area_sqft: { ...REC, value: sqft, method: 'living area of the second improvement record (SQFTmain2)' }, ...(beds === null ? {} : { adu_bedrooms: { ...REC, value: beds, method: 'bedrooms of the second improvement record (Bedrooms2)' } }) };
    const answers = of([{}, {}, { isHome: true }, { liveHere: false }, { garage: true }, { garage: false }, { bedrooms: 2 }, { driveway: true }]);
    const adu = { permit_nbr: 'n', adu_changed: '1', square_footage: of(['0', '300', '440', '700', '1300']), issue_date: '2021-02-03', status_desc: of(['CofO Issued', 'Permit Finaled', 'Issued']), permit_type: 'Bldg-New', work_desc: of(['NEW DETACHED ADU', 'CONVERT GARAGE TO ADU', 'NEW ADU, GARAGE TO REMAIN']) };
    // later work that leaves the ADU where it is, and a permit of before 2020
    const later = { permit_nbr: 'l', adu_changed: '0', issue_date: '2023-02-03', status_desc: 'Permit Finaled', permit_type: 'Bldg-Alter/Repair', work_desc: of(['RE-ROOF', 'REMOVE ADU KITCHEN WALL', 'NEW DETACHED GARAGE', 'DEMOLISH PATIO COVER', 'INTERIOR DEMOLITION OF SFD', 'DEMOLISH (E) SFD, ADU TO REMAIN']) };
    const older = { permit_nbr: 'q', issue_date: '2018-05-06', status_desc: of(['Permit Finaled', 'Issued']), permit_type: 'Bldg-Alter/Repair', work_desc: 'CONVERT GARAGE TO ADU' };
    const rows = { 'pi9x-tg5x': [...(rnd() < 0.6 ? [adu] : []), ...(rnd() < 0.4 ? [later] : [])], 'dyxf-7hc4': rnd() < 0.5 ? [older] : [] };
    out.push(await one(k, change, geometry, answers, rows));
  }
  return out;
}
