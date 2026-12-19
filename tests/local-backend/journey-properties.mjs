// Journey part 2: four made-up properties added through the real "Add listing" panel, what each is offered, and what is saved.
export async function runProperties(J) {
  const { page, step, shot, expect, sql, WORLD, setCurrent } = J;
  let inDialog = false;
  const root = () => (inDialog ? page.locator('dialog[open] [data-add-panel]') : page.locator('[data-add-slot]'));
  J.offers = {};

  async function newProperty() {
    await page.getByRole('button', { name: 'Add listing' }).first().click();
    const pick = page.locator('dialog[open]').getByText('A new property');
    await page.waitForTimeout(300);
    if (await pick.count()) await pick.click();
  }
  async function openAndScan(world, name) {
    setCurrent(world);
    if (!(await page.locator('[data-add-slot] [data-ap]').count()) && !(await page.locator('dialog[open] [data-add-panel]').count())) await newProperty();
    await page.waitForSelector('[data-add-slot] [data-ap], dialog[open] [data-add-panel] [data-ap]');
    inDialog = (await page.locator('dialog[open] [data-add-panel]').count()) > 0;
    const change = root().getByRole('button', { name: 'Change address' });
    if (await change.count()) await change.click();
    const box = root().getByLabel('Where is it?');
    await box.waitFor();
    await box.fill(world.address);
    await root().getByRole('button', { name: 'Scan my property' }).click();
    await settle(name);
  }
  async function settle(name) {
    await page.waitForFunction(() => { const h = document.querySelector('[data-ap="heading"]'); return h && !/Scanning|Looking|Finding/.test(h.textContent); }, null, { timeout: 30000 });
    await page.waitForTimeout(900);
    await shot(`10-scan-${name}`);
  }
  const ideas = () => root().locator('[data-ap="idea"]').evaluateAll((els) => els.map((c) => ({ name: c.querySelector('.ap-idea-name')?.textContent.trim(), money: (c.querySelector('[data-ap="income"]')?.textContent ?? '').trim() })));
  const live = (label) => root().getByRole('radio', { name: label }).check();
  const tick = (name) => root().getByRole('checkbox', { name, exact: true }).check();
  async function addProperty(name) {
    await root().getByRole('button', { name: 'Add property' }).click();
    await page.waitForFunction(() => !document.querySelector('dialog[open] [data-add-panel]') && !document.querySelector('[data-add-slot] [data-ap="heading"]'), null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(800);
    await shot(`11-added-${name}`);
  }
  const placeRows = async (street) => sql(`select p.id, p.title, p.address, p.timezone, coalesce(json_agg(json_build_object('category', s.category, 'title', s.title, 'quantity', s.quantity, 'parent', s.parent_space_id is not null) order by s.created_at) filter (where s.id is not null), '[]') spaces
    from public.properties p left join public.spaces s on s.property_id = p.id where p.address = $1 group by p.id`, [street]);

  // ---------------------------------------------------------------- the single-family house: the owner lives there
  await step('2a single-family house: scan, "I live here", tick a room and the backyard, add', async () => {
    await openAndScan(WORLD.house, 'house');
    await live('Yes, it is my primary residence');
    await page.waitForTimeout(500);
    J.offers.house = await ideas();
    await tick('Private room'); await tick('Backyard');
    await addProperty('house');
    const rows = await placeRows('4321 Example Ave');
    expect(rows.length === 1, `${rows.length} places saved`);
    const kinds = rows[0].spaces.map((s) => s.category).sort().join(',');
    expect(kinds === 'backyard,private_room', `spaces saved: ${kinds}`);
    J.house = rows[0];
    return `offered: ${J.offers.house.map((i) => `${i.name}${i.money ? ` (${i.money})` : ''}`).join('; ')}`;
  });

  // ---------------------------------------------------------------- the house with a second dwelling (the assessor says 2 units)
  await step('2b house with an ADU: is the ADU found from the records, before the owner says so?', async () => {
    await openAndScan(WORLD.houseWithAdu, 'house-with-adu');
    const offered = await ideas();
    J.offers.adu = offered;
    expect(offered.some((i) => /guest house|adu/i.test(i.name)), `no ADU idea from the records; offered: ${offered.map((i) => i.name).join('; ')}`);
  });
  await step('2c house with an ADU: the owner marks the second building as "ADU / guest house"; an ADU option appears', async () => {
    const sel = root().locator('select').filter({ has: page.locator('option', { hasText: 'ADU / guest house' }) }).first();
    await sel.selectOption({ label: 'ADU / guest house' });
    await page.waitForTimeout(1200);
    const offered = await ideas();
    J.offers.aduMarked = offered;
    await shot('10-scan-house-with-adu-marked');
    expect(offered.some((i) => /guest house|adu/i.test(i.name)), `still no ADU idea; offered: ${offered.map((i) => i.name).join('; ')}`);
  });
  await step('2d house with an ADU: add it with the guest house (or the whole home if no ADU option exists)', async () => {
    await live('Yes, it is my primary residence');
    const offered = await ideas();
    const adu = offered.find((i) => /guest house|adu/i.test(i.name));
    await tick(adu ? adu.name : 'Private room');
    await addProperty('house-with-adu');
    const rows = await placeRows('4325 Example Ave');
    expect(rows.length === 1, `${rows.length} places`);
    J.aduPlace = rows[0];
    return `spaces saved: ${rows[0].spaces.map((s) => s.category).join(',')}`;
  });

  // ---------------------------------------------------------------- one unit in a condominium building
  await step('2e one unit in a 12-home building: the unit picker asks which one; unit 2 is chosen', async () => {
    await openAndScan(WORLD.condoUnit, 'condo-unit-picker');
    await root().getByText('Which one is yours?').first().waitFor();
    await root().getByRole('button', { name: 'Unit 2', exact: true }).click();
    await settle('condo-unit');
    await live('No, an investment or second home');
    await page.waitForTimeout(500);
    J.offers.condo = await ideas();
    return `offered (not living there): ${J.offers.condo.map((i) => `${i.name}${i.money ? ` (${i.money})` : ''}`).join('; ')}`;
  });
  await step('2f one unit: short stays are not offered to a non-resident; add it for 30+ day furnished stays', async () => {
    const short = J.offers.condo.filter((i) => /room|home/i.test(i.name) && !/30\+|lease/i.test(i.name) && /\$/.test(i.money));
    expect(!short.length, `short-stay money shown to a non-resident: ${short.map((i) => i.name).join('; ')}`);
    const furnished = J.offers.condo.find((i) => /30\+ day/.test(i.name));
    expect(furnished, 'no 30+ day option');
    await tick(furnished.name);
    await addProperty('condo-unit');
    const rows = await sql(`select p.id, p.address from public.properties p where p.address like '7700 Sample Ct%'`);
    expect(rows.length === 1, `${rows.length} places`);
    J.condoPlace = rows[0];
    expect(/unit|#|\b2\b/i.test(rows[0].address ?? ''), `saved as "${rows[0].address}": the unit number is not kept, so two units of one building cannot be told apart`);
    return `saved as "${rows[0].address}"`;
  });

  // ---------------------------------------------------------------- a 34-unit apartment building
  await step('2g 34-unit building: the scan asks whether the owner holds one unit or the whole building', async () => {
    await openAndScan(WORLD.building34, 'building-34');
    const t = await root().innerText();
    J.offers.building = await ideas();
    expect(/whole building|one unit|which one is yours/i.test(t), `no question about what the owner holds; heading: ${(await root().locator('[data-ap="heading"]').textContent()).trim()}`);
  });
  await step('2h 34-unit building, whole building: the options differ from a single house (units, not one room)', async () => {
    const same = JSON.stringify(J.offers.building.map((i) => [i.name, i.money])) === JSON.stringify(J.offers.house.map((i) => [i.name, i.money]));
    const facts = (await root().innerText()).replace(/\s+/g, ' ');
    expect(!same && J.offers.building.some((i) => /apartment|unit/i.test(i.name)), `same kinds of options as a house: ${J.offers.building.map((i) => `${i.name}${i.money ? ` (${i.money})` : ''}`).join('; ')}${/51 bedrooms/.test(facts) ? ' — and "The records show 51 bedrooms" is used for one private room' : ''}`);
  });
  await step('2i 34-unit building: add it (whole building) with a 12-month lease idea', async () => {
    await live('No, an investment or second home');
    const lease = (await ideas()).find((i) => /12-month lease/.test(i.name));
    if (lease) await tick(lease.name);
    await addProperty('building-34');
    const rows = await placeRows('8820 Fixture Way');
    expect(rows.length === 1, `${rows.length} places`);
    J.building = rows[0];
    return `spaces saved: ${rows[0].spaces.map((s) => `${s.category}×${s.quantity}`).join(',')}`;
  });
  await step('2j 34-unit building: the owner can record 34 apartment units as one space with quantity 34', async () => {
    await page.getByRole('button', { name: 'Listings' }).first().click();
    const card = page.locator('.place', { hasText: '8820 Fixture Way' }).first();
    await card.getByRole('button', { name: 'Add a space' }).click();
    const kinds = (await page.locator('dialog[open] label.kind').allTextContents()).map((x) => x.trim());
    await page.locator('dialog[open] input[name="category"][value="other"]').check();
    await page.locator('dialog[open] input[name="title"]').fill('Apartments (34 units)');
    const q = page.locator('dialog[open] input[name="quantity"]');
    if (await q.count()) await q.fill('34');
    await page.locator('dialog[open] button[type="submit"]').click();
    await page.waitForTimeout(800);
    const rows = await placeRows('8820 Fixture Way');
    const s = rows[0].spaces.find((x) => x.title === 'Apartments (34 units)');
    expect(s && s.quantity === 34, `saved: ${JSON.stringify(s)}`);
    J.building = rows[0];
    return `space kinds on offer: ${kinds.join(', ')} (no "apartment unit" kind; saved as "Other" × 34)`;
  });
  await step('2k one unit of the 34-unit building (a second owner view): does the scan treat it as a unit?', async () => {
    setCurrent(WORLD.building34); inDialog = true;
    await newProperty();
    const box = root().getByLabel('Where is it?'); await box.waitFor();
    await box.fill(`${WORLD.building34.address.replace(',', ' Unit 12,')}`);
    await root().getByRole('button', { name: 'Scan my property' }).click();
    await settle('building-34-unit-12');
    const t = (await root().innerText()).replace(/\s+/g, ' ');
    const offered = await ideas();
    J.offers.buildingUnit = offered;
    await page.keyboard.press('Escape');
    const problems = [/51 bedrooms/.test(t) ? '"The records show 51 bedrooms" (the whole building) for one unit' : '', offered.some((i) => /backyard|garden/i.test(i.name)) ? 'the building\'s backyard and garden offered to the owner of one unit' : '', !/unit 12/i.test(t) ? 'the unit number was dropped from the address' : ''].filter(Boolean);
    expect(!problems.length, problems.join('; ') + ` — offered: ${offered.map((i) => i.name).join('; ')}`);
    return `heading "${t.slice(0, 80)}"; offered: ${offered.map((i) => `${i.name}${i.money ? ` (${i.money})` : ''}`).join('; ')}${/51 bedrooms/.test(t) ? ' — "51 bedrooms" (the whole building) shown for one unit' : ''}`;
  });

  if (process.env.JOURNEY_ONLY === '2') return;
  const { runCalendar } = await import('./journey-calendar.mjs');
  await runCalendar(J);
}
