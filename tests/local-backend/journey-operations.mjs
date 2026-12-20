// Journey part 4: the owner screens (Inbox guest messages, dates kept on the Calendar, Money: prices, expenses, payouts and
// earnings), the AI manager on its own tab with its approvals, then deleting a property and the account. Everything goes
// through the real screens; only the first two guest messages are seeded (as if pasted earlier). Nothing is ever sent.
export async function runOperations(J) {
  const { page, step, shot, expect, sql, api } = J;
  const room = J.room;
  const owner = async () => (await sql(`select id from auth.users limit 1`))[0].id;
  J.agentCall = async (p, body) => {
    const r = await fetch(`${J.B}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: 'local-anon-key', authorization: `Bearer ${J.be.tokenFor(await owner(), { everyspace_actor: 'agent' })}` }, body: JSON.stringify(body) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* empty */ }
    return { status: r.status, body: j };
  };
  const gotoAccount = async () => { await page.locator('header [data-tab="account"]').click(); await page.waitForSelector('#delete-account'); await page.waitForTimeout(300); };
  const gotoManager = async () => { await page.locator('.tabs [data-tab="manager"]').click(); await page.waitForSelector('#ai h2'); await page.waitForTimeout(600); };
  const proposals = (action) => sql(`select id, status, decided_by, result, payload from public.agent_proposals where action = $1 order by created_at`, [action]);
  const prices = () => sql(`select rule_type, amount_cents, starts_on::text, ends_on::text from public.pricing_rules where space_id = $1 order by created_at`, [room]);

  const tab = async (name) => { await page.locator(`.tabs button`, { hasText: name }).first().click(); await page.waitForTimeout(400); };
  const money = async (part) => { await tab('Money'); await page.locator(`[data-act="money"][data-v="${part}"]`).click(); await page.waitForTimeout(300); };
  const dlgOpen = () => page.locator('dialog[open]');
  const sentSomething = async () => ({ mail: (await (await fetch(`${J.B}/__local/outbox`)).json()).length, calls: J.be.calls.length });

  // ---------------------------------------------------------------- Inbox: guest messages (nothing is ever sent)
  await step('4a two fictional guest messages are on file (seeded as if pasted); the Inbox shows both as "Needs a reply" and the tab has a dot', async () => {
    for (const [ch, who, body] of [['airbnb', 'Ana (fictional)', 'Hi! Is parking available near the room? (fictional guest)'], ['vrbo', 'Ben (fictional)', 'Can we check in at 2pm? (fictional guest)']]) {
      const r = await api('/rest/v1/communications', { space_id: room, channel_key: ch, direction: 'inbound', status: 'received', guest_label: who, body });
      expect(r.status === 201, `message not stored: ${r.status} ${r.body?.message ?? ''}`);
    }
    await page.reload(); await page.waitForSelector('.tabs');
    await tab('Inbox'); // guest messages load on the first visit to Inbox or Money
    await page.locator('[data-threads] .thread').first().waitFor();
    expect(await page.locator('.tabs [data-tab="requests"] .dot').count() === 1, 'no dot on the Inbox tab');
    const states = await page.locator('[data-threads] .thread').evaluateAll((els) => els.map((x) => x.dataset.state));
    expect(states.length === 2 && states.every((x) => x === 'needs_reply'), states.join());
    expect(await page.getByText('Can we check in at 2pm?').count() === 1, 'message text not shown');
    await shot('30-inbox');
  });

  await step('4b the owner adds a guest message through the screen (pasted from a direct text)', async () => {
    await page.locator('[data-act="addmsg"]').click();
    await dlgOpen().locator('select[name="space_id"]').selectOption(room);
    await dlgOpen().locator('select[name="channel"]').selectOption('direct');
    await dlgOpen().locator('input[name="guest"]').fill('Cy (fictional)');
    await dlgOpen().locator('textarea[name="body"]').fill('Is the room free the first week of June? (fictional guest)');
    await dlgOpen().getByRole('button', { name: 'Add message' }).click();
    await page.getByText('the first week of June?').waitFor();
    const n = (await sql(`select count(*)::int n from public.communications where direction = 'inbound' and space_id = $1`, [room]))[0].n;
    expect(n === 3, `${n} inbound messages`);
  });

  await step('4c reply to Ana: "Save draft" keeps it as a draft; "I sent this on Airbnb myself" marks it; nothing is sent by Everyspace', async () => {
    const before = await sentSomething();
    const ana = (await sql(`select id from public.communications where guest_label = 'Ana (fictional)'`))[0].id;
    const t = page.locator(`[data-thread="${ana}"]`);
    await t.locator('textarea[name="body"]').fill('Yes, there is free street parking right outside. (fictional reply)');
    await t.getByRole('button', { name: 'Save draft' }).click();
    await page.locator(`[data-thread="${ana}"][data-state="draft"]`).waitFor();
    let rows = await sql(`select status, direction, reply_to::text from public.communications where reply_to = $1`, [ana]);
    expect(rows.length === 1 && rows[0].status === 'draft' && rows[0].direction === 'outbound', JSON.stringify(rows));
    await page.locator(`[data-thread="${ana}"]`).getByRole('button', { name: 'I sent this on Airbnb myself' }).click();
    await page.locator(`[data-thread="${ana}"][data-state="answered"]`).waitFor();
    rows = await sql(`select status from public.communications where reply_to = $1`, [ana]);
    expect(rows.length === 1 && rows[0].status === 'sent_elsewhere', JSON.stringify(rows));
    expect(await page.locator(`[data-thread="${ana}"] .reply`).count() === 1, 'the reply is not shown');
    const after = await sentSomething();
    expect(after.mail === before.mail && after.calls === before.calls, `something was sent: ${JSON.stringify({ before, after })}`);
    await shot('31-inbox-replied');
  });

  // ---------------------------------------------------------------- Calendar: dates the owner keeps
  await step('4d Calendar: "Keep dates for myself" over the Feb 20–21 hold says "Not free" and cannot be saved', async () => {
    await tab('Calendar');
    await page.locator('#calSpace').selectOption(room); await page.waitForTimeout(300);
    expect(await page.locator('#keep [data-owner-hold]').count() >= 1, 'the hold from 3j is not listed as kept for you');
    await page.locator('#keep [data-act="keepdates"]').click();
    await dlgOpen().locator('input[name="from"]').fill('2027-02-21');
    await dlgOpen().locator('input[name="to"]').fill('2027-02-22');
    await page.waitForFunction(() => /Not free|Free\./.test(document.querySelector('#keepCheck')?.textContent ?? ''));
    const text = await page.locator('#keepCheck').textContent();
    expect(/Not free/.test(text) && /already keep/.test(text), text);
    expect(await dlgOpen().getByRole('button', { name: 'Keep these dates' }).isDisabled(), 'the save button is enabled over a conflict');
    await shot('32-keep-not-free');
    return text.trim();
  });

  await step('4e Calendar: free dates (Jun 10–12) say "Free"; keeping them stores an owner hold shown as "Kept for you"; removing it frees them', async () => {
    await dlgOpen().locator('input[name="from"]').fill('2027-06-10');
    await dlgOpen().locator('input[name="to"]').fill('2027-06-12');
    await page.waitForFunction(() => /^\s*Free\./.test(document.querySelector('#keepCheck')?.textContent ?? ''));
    const what = (await dlgOpen().locator('[data-keep-what]').textContent()).replace(/\s+/g, ' ');
    expect(/calendar link will show these dates as closed/.test(what) && !/Nothing is changed on other sites/.test(what), `the dialog does not say subscribed calendars close the dates: ${what}`);
    await dlgOpen().locator('input[name="note"]').fill('Family visit (fictional)');
    await dlgOpen().getByRole('button', { name: 'Keep these dates' }).click();
    await page.waitForSelector('dialog[open]', { state: 'detached' }).catch(() => {});
    await page.locator('#keep [data-owner-hold]', { hasText: 'Jun 10' }).waitFor();
    const r = await sql(`select id, kind, status, all_day, starts_at::text from public.reservations where space_id = $1 and kind = 'owner_block' and status = 'confirmed' and starts_at > '2027-06-01'`, [room]);
    expect(r.length === 1 && r[0].all_day, JSON.stringify(r));
    const q = await api('/functions/v1/booking-guard', { action: 'hold', space_id: room, channel: 'vrbo', start: '2027-06-11', end: '2027-06-13' });
    expect(q.status === 409, `a request over the kept dates answered ${q.status}`);
    await shot('33-kept');
    await page.locator(`#keep [data-act="unkeep"][data-id="${r[0].id}"]`).click(); await page.waitForTimeout(900);
    const s2 = (await sql(`select status from public.reservations where id = $1`, [r[0].id]))[0].status;
    expect(s2 === 'cancelled', `status ${s2}`);
    expect(await page.locator('#keep [data-owner-hold]', { hasText: 'Jun 10' }).count() === 0, 'still listed');
  });

  await step('4e2 review 18: a space with 2 units: keeping dates says it closes both, and is refused while one unit is booked; kept dates close both', async () => {
    const sp = await api('/rest/v1/spaces', { property_id: J.house.id, category: 'parking_spot', title: 'Two spots (fictional)', quantity: 2 });
    expect(sp.status === 201, `space not added: ${sp.status}`);
    const two = sp.body[0].id;
    const booked = await api('/rest/v1/rpc/create_booking', { p_space: two, p_starts: '2027-07-01T08:00:00Z', p_ends: '2027-07-03T08:00:00Z', p_kind: 'booking', p_channel: 'direct' });
    expect(booked.status === 200, `booking ${booked.status}`);
    try {
      await page.reload(); await page.waitForSelector('.tabs');
      await tab('Calendar'); await page.locator('#calSpace').selectOption(two); await page.waitForTimeout(300);
      await page.locator('#keep [data-act="keepdates"]').click();
      expect(/All 2 units/.test(await dlgOpen().locator('[data-keep-what]').textContent()), 'the dialog does not say both units close');
      await dlgOpen().locator('input[name="from"]').fill('2027-07-02');
      await dlgOpen().locator('input[name="to"]').fill('2027-07-02');
      await page.waitForFunction(() => /Not free|Free\./.test(document.querySelector('#keepCheck')?.textContent ?? ''));
      const busy = await page.locator('#keepCheck').textContent();
      expect(/Not free/.test(busy), `one unit booked, yet: ${busy}`);
      await dlgOpen().locator('input[name="from"]').fill('2027-07-10');
      await dlgOpen().locator('input[name="to"]').fill('2027-07-11');
      await page.waitForFunction(() => /^\s*Free\./.test(document.querySelector('#keepCheck')?.textContent ?? ''));
      expect(/closes all 2 units/.test(await page.locator('#keepCheck').textContent()), 'the free text does not say all units close');
      await shot('33b-keep-two-units');
      await dlgOpen().getByRole('button', { name: 'Keep these dates' }).click();
      await page.locator('#keep [data-owner-hold]', { hasText: 'Jul 10' }).waitFor();
      const c = await api('/rest/v1/rpc/availability_conflicts', { p_space: two, p_starts: '2027-07-10T08:00:00Z', p_ends: '2027-07-11T08:00:00Z' });
      expect(c.status === 200 && c.body.length > 0, `the second unit is still bookable over kept dates: ${JSON.stringify(c.body)}`);
      const b2 = await api('/rest/v1/rpc/create_booking', { p_space: two, p_starts: '2027-07-10T08:00:00Z', p_ends: '2027-07-11T08:00:00Z', p_kind: 'booking', p_channel: 'direct' });
      expect(b2.status >= 400, `a booking was taken over kept dates: ${b2.status}`);
    } finally {
      await J.be.serviceQuery(`delete from public.spaces where id = $1`, [two]);
      await page.reload(); await page.waitForSelector('.tabs');
    }
  });

  // ---------------------------------------------------------------- Money: prices, expenses, payouts, earnings
  await step('4f Prices: the room\'s nightly price is set by hand ($130, then $120); history keeps both; the screen says sites are not changed', async () => {
    await money('prices');
    const card = page.locator(`[data-price-space="${room}"]`);
    await card.waitFor();
    expect(await page.getByText('Update it on Airbnb yourself; Everyspace does not change other sites.').count() === 1, 'no "not pushed" banner');
    const night = card.locator('[data-market="night"]');
    expect((await night.locator('[data-current]').textContent()).trim() === 'Not set', 'a price shows before one was set');
    for (const v of ['130', '120']) { await night.locator('input[name="price"]').fill(v); await night.getByRole('button', { name: 'Save price' }).click(); await page.waitForTimeout(700); }
    expect((await page.locator(`[data-price-space="${room}"] [data-market="night"] [data-current]`).textContent()).trim() === '$120', 'current price');
    const pr = await prices();
    expect(pr.length === 2 && pr[1].amount_cents === 12000 && pr[1].rule_type === 'base', JSON.stringify(pr));
    await page.locator(`[data-price-space="${room}"] [data-market="night"] [data-history] summary`).click();
    expect(await page.locator(`[data-price-space="${room}"] [data-market="night"] [data-history] li`).count() === 2, 'history');
    const ref = await page.locator(`[data-price-space="${room}"] [data-market="night"] [data-ref]`).first();
    const refText = (await ref.count()) ? (await ref.textContent()).replace(/\s+/g, ' ').trim() : 'none shown';
    if (/\$/.test(refText)) expect(/Listed asking price, not earnings/.test(refText) && /Inside Airbnb/.test(refText), refText);
    await shot('34-prices');
    return `reference: ${refText.slice(0, 220)}`;
  });

  await step('4g Expenses: one added by hand, two pasted as CSV (a bad row is named and skipped)', async () => {
    await money('expenses');
    await page.locator('[data-act="addexpense"]').click();
    await dlgOpen().locator('select[name="for"]').selectOption(`s:${room}`);
    await dlgOpen().locator('select[name="category"]').selectOption('cleaning');
    await dlgOpen().locator('input[name="amount"]').fill('85');
    await dlgOpen().locator('input[name="day"]').fill('2027-01-14');
    await dlgOpen().getByRole('button', { name: 'Add expense' }).click();
    await page.locator('[data-expense]').first().waitFor();
    await page.locator('[data-act="pastecsv"][data-kind="expenses"]').click();
    const placeTitle = (await sql(`select title from public.properties where id = $1`, [J.house.id]))[0].title;
    await dlgOpen().locator('textarea[name="csv"]').fill(`date,amount,category,place,note\n2027-01-15,23.00,supplies,${placeTitle},soap (fictional)\n2027-01-16,abc,supplies,${placeTitle},\n2027-02-02,40,repairs,${placeTitle},hinge (fictional)`);
    await page.waitForSelector('[data-csv-ready]');
    const prev = (await page.locator('#csvPreview').textContent()).replace(/\s+/g, ' ');
    expect(/2 rows are ready/.test(prev) && /Together \$63/.test(prev) && /Row 3: the amount/.test(prev), prev);
    await dlgOpen().getByRole('button', { name: 'Add 2 rows' }).click();
    await page.waitForTimeout(900);
    const sum = (await sql(`select count(*)::int n, sum(amount_cents)::int s from public.expenses where property_id = $1`, [J.house.id]))[0];
    expect(sum.n === 3 && sum.s === 14800, JSON.stringify(sum));
    await shot('35-expenses');
  });

  await step('4h Payouts: one by hand (Airbnb), one pasted; Earnings shows gross, fees, costs and net per space for January 2027', async () => {
    await money('earnings');
    expect(await page.locator('[data-nopayout]', { hasText: 'Calendar links carry dates, not payouts' }).count() === 1, 'no "calendar links carry no payouts" note');
    await page.locator('[data-act="addpayout"]').click();
    await dlgOpen().locator('select[name="space_id"]').selectOption(room);
    await dlgOpen().locator('select[name="channel"]').selectOption('airbnb');
    await dlgOpen().locator('input[name="day"]').fill('2027-01-20');
    await dlgOpen().locator('input[name="gross"]').fill('500');
    await dlgOpen().locator('input[name="fee"]').fill('15');
    await dlgOpen().locator('input[name="cleaning"]').fill('60');
    await dlgOpen().locator('input[name="tax"]').fill('40');
    await dlgOpen().getByRole('button', { name: 'Add payout' }).click();
    await page.locator('[data-month="2027-01"]').waitFor();
    const roomTitle = (await sql(`select title from public.spaces where id = $1`, [room]))[0].title;
    await page.locator('[data-act="pastecsv"][data-kind="payouts"]').click();
    // review 12: a column called only "payout" is refused (gross or net?), and a broken quote refuses the paste
    await dlgOpen().locator('textarea[name="csv"]').fill(`date,space,payout,gross,fee\n2027-01-25,${roomTitle},290,300,9`);
    await page.waitForSelector('[data-csv-ready]');
    let prev = (await page.locator('#csvPreview').textContent()).replace(/\s+/g, ' ');
    expect(/0 rows are ready/.test(prev) && /gross.*net/.test(prev), prev);
    expect(await dlgOpen().locator('button[type=submit]').isDisabled(), 'an ambiguous paste can be added');
    await dlgOpen().locator('textarea[name="csv"]').fill(`date,space,gross,fee\n2027-01-25,${roomTitle},"300,9`);
    await page.waitForFunction(() => /not closed/.test(document.querySelector('#csvPreview')?.textContent ?? ''));
    await dlgOpen().locator('textarea[name="csv"]').fill(`date,space,site,gross,fee\n2027-01-25,${roomTitle},Vrbo,300,9`);
    await page.waitForFunction(() => /1 row is ready/.test(document.querySelector('#csvPreview')?.textContent ?? ''));
    prev = (await page.locator('#csvPreview').textContent()).replace(/\s+/g, ' ');
    expect(/Together \$300 gross .*\$291 net/.test(prev), prev);
    await dlgOpen().getByRole('button', { name: 'Add 1 row' }).click(); await page.waitForTimeout(900);
    const jan = page.locator('[data-month="2027-01"]');
    const net = (await jan.locator('[data-net]').textContent()).trim();
    // Jan: gross 800, site fees 24, cleaning+tax 100, expenses 85 (room) + 23 (whole place) = 108; net 568
    expect(net === '$568', `January net ${net}`);
    expect(await jan.locator('[data-mrow]', { hasText: 'Shared costs' }).count() === 1, 'no shared-costs row for the whole-place expense');
    const feb = (await page.locator('[data-month="2027-02"] [data-net]').textContent()).trim();
    expect(feb === '-$40', `February net ${feb}`);
    await shot('36-earnings');
    return `January net ${net}; February ${feb}`;
  });

  await step('4i Earnings export: the totals CSV downloads with the same figures', async () => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-act="exportcsv"][data-kind="totals"]').click()]);
    const fs = await import('node:fs');
    const text = fs.readFileSync(await dl.path(), 'utf8');
    expect(/^month,space,gross/.test(text) && /2027-01,.*,800\.00,24\.00,100\.00,85\.00,591\.00/.test(text) && /Shared costs/.test(text), text.slice(0, 400));
    return dl.suggestedFilename();
  });

  await step('4i1 review 11: 2,001 expenses of $100 in one month (more than the 1,000-row server cap) all count: $200,100, nothing marked incomplete', async () => {
    await J.be.serviceQuery(`insert into public.expenses (org_id, property_id, category, amount_cents, incurred_on, note)
      select p.org_id, p.id, 'other', 10000, '2026-11-15', 'bulk (fictional)' from public.properties p, generate_series(1, 2001) where p.id = $1`, [J.house.id]);
    try {
      await page.reload(); await page.waitForSelector('.tabs');
      await money('earnings');
      const nov = page.locator('[data-month="2026-11"]');
      await nov.waitFor();
      const kpis = (await nov.locator('.money-kpis').textContent()).replace(/\s+/g, ' ');
      expect(/Your expenses\s*\$200,100/.test(kpis), `November: ${kpis}`);
      expect(await page.locator('[data-incomplete], [data-incomplete-month]').count() === 0, 'marked incomplete');
      expect(await page.locator('[data-act="exportcsv"]').count() === 2, 'downloads missing');
      await money('expenses');
      const total = (await page.locator('[data-expense-total]').textContent()).replace(/\s+/g, ' ');
      expect(/2,004 expenses entered, \$200,248/.test(total), total);
      expect(await page.locator('[data-expense]').count() === 200 && await page.locator('[data-expenses-shown]').count() === 1, 'the long list is not shortened with a note');
      await shot('36b-many-expenses');
      return kpis.trim();
    } finally {
      await J.be.serviceQuery(`delete from public.expenses where note = 'bulk (fictional)'`);
      await page.reload(); await page.waitForSelector('.tabs');
    }
  });

  await step('4i2 phone 390x844: Inbox, Calendar, Money and Manager fit (no sideways scroll), the bottom bar has six 44 px tabs beside Add, every field has a label, dialogs work by keyboard, little layout shift on load', async () => {
    const vp = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    const notes = [];
    try {
      const fits = async (what) => { const w = await page.evaluate(() => document.documentElement.scrollWidth); expect(w <= 390, `${what}: page is ${w}px wide`); };
      const unlabeled = () => page.evaluate(() => [...document.querySelectorAll('main input:not([type=hidden]), main select, main textarea, dialog[open] input:not([type=hidden]), dialog[open] select, dialog[open] textarea')]
        .filter((el) => !(el.labels?.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'))).map((el) => el.name || el.id || el.tagName));
      const bar = await page.evaluate(() => {
        const r = (el) => el.getBoundingClientRect();
        const add = r(document.querySelector('.addbtn'));
        const tabs = [...document.querySelectorAll('.tabs button')].map((b) => ({ k: b.dataset.tab, w: r(b).width, h: r(b).height, l: r(b).left, ri: r(b).right }));
        return { add: { l: add.left, r: add.right }, tabs };
      });
      expect(bar.tabs.length === 6 && bar.tabs.every((t) => t.w >= 44 && t.h >= 44), JSON.stringify(bar.tabs.map((t) => [t.k, Math.round(t.w), Math.round(t.h)])));
      expect(bar.tabs.every((t) => t.ri <= bar.add.l + 1 || t.l >= bar.add.r - 1), 'a tab sits under the Add button');
      for (const [name, go, shotName] of [['Inbox', () => tab('Inbox'), 'p-inbox'], ['Calendar', () => tab('Calendar'), 'p-calendar'], ['Earnings', () => money('earnings'), 'p-money-earnings'],
        ['Expenses', () => money('expenses'), 'p-money-expenses'], ['Prices', () => money('prices'), 'p-money-prices'], ['Manager', () => tab('Manager'), 'p-manager']]) {
        await go(); await fits(name);
        const u = await unlabeled(); expect(!u.length, `${name}: fields without a label: ${u.join(', ')}`);
        await shot(shotName);
      }
      // dialogs: opened from the keyboard, every field labelled, Escape closes and gives focus back
      await tab('Inbox');
      for (const [act, title] of [['addmsg', 'Add a guest message']]) {
        await page.locator(`main [data-act="${act}"]`).focus(); await page.keyboard.press('Enter');
        await dlgOpen().getByRole('heading', { name: title }).waitFor();
        const inside = await page.evaluate(() => Boolean(document.activeElement?.closest('dialog[open]')));
        expect(inside, 'focus did not move into the dialog');
        const u = await unlabeled(); expect(!u.length, `${title}: ${u.join(', ')}`);
        await fits(title); await shot('p-dialog-add-message');
        await page.keyboard.press('Escape'); await page.waitForTimeout(300);
        const back = await page.evaluate((a) => document.activeElement?.dataset?.act === a, act);
        expect(back, 'focus did not return to the button');
      }
      for (const [part, act, title, file] of [['expenses', 'addexpense', 'Add an expense', 'p-dialog-expense'], ['earnings', 'addpayout', 'Add a payout', 'p-dialog-payout'], ['expenses', 'pastecsv', 'Paste expenses', 'p-dialog-paste']]) {
        await money(part); await page.locator(`main [data-act="${act}"]`).first().click();
        await dlgOpen().getByRole('heading', { name: title }).waitFor();
        const u = await unlabeled(); expect(!u.length, `${title}: ${u.join(', ')}`);
        await fits(title); await shot(file); await page.keyboard.press('Escape'); await page.waitForTimeout(200);
      }
      // layout shift while the console loads (on Money, the screen with the most loaded content)
      await page.reload(); await page.locator('.tabs').waitFor(); await page.waitForTimeout(2500);
      const cls = await page.evaluate(() => new Promise((res) => { let v = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) v += e.value; }).observe({ type: 'layout-shift', buffered: true }); setTimeout(() => res(v), 300); }));
      notes.push(`layout shift on load ${cls.toFixed(3)}`);
      expect(cls < 0.1, `layout shift ${cls}`);
    } finally { await page.setViewportSize(vp); }
    return notes.join('; ');
  });

  await step('4j AI manager (its own Manager tab): OFF by default; nothing can be suggested while it is off', async () => {
    await gotoManager();
    expect(await page.locator('#ai .chip', { hasText: 'Off' }).count() === 1, 'not shown as Off');
    const r = await api('/rest/v1/rpc/agent_propose', { p_action: 'reply_draft', p_space: room, p_payload: { text: 'x' }, p_reason: 'test' });
    expect(r.status >= 400 && /off/i.test(r.body?.message ?? ''), `a proposal was accepted while off: ${r.status}`);
    await shot('40-ai-off');
  });

  await step('4k permissions: price changes allowed up to 5%; sending messages set to never; spending stays never', async () => {
    await page.locator('select[name="level-price_change"]').selectOption('allowed');
    await page.locator('input[name="limit-price_change"]').fill('5');
    await page.locator('select[name="level-send_message"]').selectOption('never');
    await page.locator('form[data-form="aiperm"] button[type="submit"]').click(); await page.waitForTimeout(800);
    const p = await sql(`select action, level, limit_pct::int from public.agent_permissions order by action`);
    expect(JSON.stringify(p) === JSON.stringify([{ action: 'price_change', level: 'allowed', limit_pct: 5 }, { action: 'send_message', level: 'never', limit_pct: null }]), JSON.stringify(p));
  });

  await step('4l turn it on and ask for suggestions: reply drafts for the two unanswered guests (not Ana), a 10% price cut (over the 5% limit, so it waits)', async () => {
    await page.locator('[data-act="aitoggle"]').click(); await page.waitForTimeout(800);
    await page.locator('[data-act="aicheck"]').click(); await page.waitForTimeout(1500);
    const kinds = (await sql(`select action, status from public.agent_proposals order by action`)).map((r) => `${r.action}:${r.status}`);
    expect(kinds.includes('reply_draft:pending'), kinds.join(', '));
    expect(kinds.includes('price_change:pending'), `price change should wait (10% > 5%): ${kinds.join(', ')}`);
    expect(!kinds.some((k) => /send_message|spend_money/.test(k)), 'the rules proposed sending or spending');
    expect((await prices()).length === 2, 'a price changed without approval');
    const drafts = await proposals('reply_draft');
    const ana = (await sql(`select id::text from public.communications where guest_label = 'Ana (fictional)'`))[0].id;
    expect(drafts.length === 2 && !drafts.some((d) => d.payload?.message_id === ana), `reply drafts: ${JSON.stringify(drafts.map((d) => d.payload?.message_id))}`);
    await shot('41-ai-suggestions');
    return kinds.join(', ');
  });

  await step('4m asking again adds nothing twice', async () => {
    const before = (await sql(`select count(*)::int n from public.agent_proposals`))[0].n;
    await page.locator('[data-act="aicheck"]').click(); await page.waitForTimeout(1200);
    const after = (await sql(`select count(*)::int n from public.agent_proposals`))[0].n;
    expect(before === after, `${before} -> ${after}`);
  });

  await step('4n the suggested replies show in the Inbox: approving Ben\'s saves it as a DRAFT there (not sent); rejecting Cy\'s stores nothing', async () => {
    const before = await sentSomething();
    const ben = (await sql(`select id::text from public.communications where guest_label = 'Ben (fictional)'`))[0].id;
    const cy = (await sql(`select id::text from public.communications where guest_label = 'Cy (fictional)'`))[0].id;
    const drafts = await proposals('reply_draft');
    const forBen = drafts.find((d) => d.payload?.message_id === ben), forCy = drafts.find((d) => d.payload?.message_id === cy);
    expect(forBen && forCy, 'no suggestion for each');
    await tab('Inbox');
    expect(await page.locator(`[data-thread="${ben}"] [data-ai-reply]`).count() === 1, 'the suggestion is not shown in the Inbox');
    await page.locator(`[data-thread="${ben}"] [data-act="aidecide"][data-v="yes"]`).click(); await page.waitForTimeout(1000);
    const rows = await sql(`select status, direction from public.communications where reply_to = $1`, [ben]);
    expect(rows.length === 1 && rows[0].status === 'draft', JSON.stringify(rows));
    expect(await page.locator(`[data-thread="${ben}"][data-state="draft"]`).count() === 1, 'not shown as a draft');
    const p = (await proposals('reply_draft')).find((d) => d.id === forBen.id);
    expect(p.status === 'executed' && p.result?.sent === false, JSON.stringify(p.result));
    await shot('42-inbox-ai-draft');
    const msgsBefore = (await sql(`select count(*)::int n from public.communications`))[0].n;
    await gotoManager();
    await page.locator(`[data-act="aidecide"][data-id="${forCy.id}"][data-v="no"]`).click(); await page.waitForTimeout(800);
    expect((await proposals('reply_draft')).find((d) => d.id === forCy.id).status === 'rejected', 'not rejected');
    expect((await sql(`select count(*)::int n from public.communications`))[0].n === msgsBefore, 'a message was stored');
    const after = await sentSomething();
    expect(after.mail === before.mail, 'an email went out');
  });

  await step('4o the price suggestion shows on Money → Prices; pause everything, then approve it: approved but NOT carried out while paused', async () => {
    await money('prices');
    expect(await page.locator(`[data-price-space="${room}"] [data-ai-price]`).count() === 1, 'the price suggestion is not on the Prices screen');
    await gotoManager();
    await page.locator('[data-act="aipause"]').click(); await page.waitForTimeout(800);
    const id = (await proposals('price_change'))[0].id;
    await page.locator(`[data-act="aidecide"][data-id="${id}"][data-v="yes"]`).click(); await page.waitForTimeout(800);
    expect((await proposals('price_change'))[0].status === 'approved', 'status');
    expect((await prices()).length === 2, 'price changed while paused');
    await shot('43-ai-paused');
  });

  await step('4p resume: the approved price is stored for those nights only, marked as set by the manager, and listed on Prices', async () => {
    await page.locator('[data-act="aipause"]').click(); await page.waitForTimeout(1200);
    const p = await proposals('price_change');
    expect(p[0].status === 'executed', `status ${p[0].status}`);
    const pr = await prices();
    expect(pr.length === 3 && pr[2].amount_cents === 10800 && pr[2].rule_type === 'seasonal', JSON.stringify(pr));
    const by = (await sql(`select set_by from public.pricing_rules where space_id = $1 and rule_type = 'seasonal'`, [room]))[0].set_by;
    expect(by === 'manager', `set_by ${by}`);
    await money('prices');
    expect(await page.locator(`[data-price-space="${room}"] [data-market="night"]`).getByText('set by the AI manager (approved)').count() >= 1, 'not shown as the manager\'s price');
    await shot('44-prices-after-ai');
    return p[0].result?.note;
  });

  await step('4q an unanswered suggestion expires and can no longer be approved', async () => {
    const pending = (await sql(`select id from public.agent_proposals where status = 'pending' limit 1`))[0];
    expect(pending, 'no pending proposal to age');
    // age it with the local test backend's own database (no product path can do this)
    await J.be.serviceQuery(`update public.agent_proposals set expires_at = now() - interval '1 minute' where id = $1`, [pending.id]);
    const r = await api('/rest/v1/rpc/agent_decide', { p_proposal: pending.id, p_approve: true });
    expect(r.status === 200 && r.body === 'expired', `answered ${r.status} ${JSON.stringify(r.body)}`);
    const tasks = (await sql(`select count(*)::int n from public.maintenance_tasks`))[0].n;
    return `expired; maintenance tasks stored: ${tasks}`;
  });

  await step('4r a token minted for the agent cannot approve, change permissions or resume', async () => {
    const r = await J.agentCall('/rest/v1/rpc/agent_set_permission', { p_action: 'send_message', p_level: 'allowed' });
    expect(r.status >= 400, `agent changed a permission: ${r.status}`);
    const q = await J.agentCall('/rest/v1/rpc/agent_propose', { p_action: 'send_message', p_space: room, p_payload: { text: 'hi' }, p_reason: 'agent test' });
    expect(q.status === 200 && q.body?.status === 'blocked', `send_message set to never was not blocked: ${JSON.stringify(q.body)}`);
    // review 2: no direct writes; review 17: a malformed suggestion is refused by the database
    const w1 = await J.agentCall('/rest/v1/pricing_rules', { space_id: room, rule_type: 'base', unit: 'night', amount_cents: 1, set_by: 'manager' });
    const w2 = await J.agentCall('/rest/v1/communications', { space_id: room, direction: 'outbound', status: 'draft', body: 'x' });
    expect(w1.status >= 400 && w2.status >= 400, `the agent wrote directly: ${w1.status} ${w2.status}`);
    const h = await api('/rest/v1/pricing_rules', { space_id: room, rule_type: 'base', unit: 'night', amount_cents: 1, set_by: 'manager' });
    expect(h.status >= 400, `the host could mark a price as the manager's: ${h.status}`);
    const bad = await J.agentCall('/rest/v1/rpc/agent_propose', { p_action: 'price_change', p_space: room, p_payload: { new_cents: 9000, starts_on: '<img src=x onerror=alert(1)>', ends_on: '2027-01-01' }, p_reason: 'agent test' });
    expect(bad.status >= 400, `a malformed suggestion was stored: ${bad.status}`);
    expect((await sql(`select count(*)::int n from public.pricing_rules where amount_cents = 1`))[0].n === 0, 'a one-cent price was stored');
  });

  await step('4r2 review 17: a suggestion holding markup (put straight into the test database, past every check) is shown as text, never run', async () => {
    const owner0 = (await sql(`select id from auth.users limit 1`))[0].id;
    await J.be.serviceQuery(`insert into public.agent_proposals (host_id, space_id, action, payload, reason, status)
      values ($1, $2, 'price_change', $3::jsonb, 'test (fictional)', 'pending')`, [owner0, room, JSON.stringify({ unit: 'night', old_cents: 12000, new_cents: 11000, change_pct: -8.333, starts_on: '<img src=x onerror="window.__xss=1">', ends_on: '<b>bold</b>' })]);
    await page.reload(); await page.waitForSelector('.tabs');
    await gotoManager();
    await money('prices');
    await page.waitForTimeout(600);
    const ran = await page.evaluate(() => window.__xss === 1 || Boolean(document.querySelector('[data-ai-price] img, #ai img, [data-ai-price] b + b')));
    expect(!ran, 'markup in a suggestion was run or drawn');
    expect(await page.getByText('<img src=x', { exact: false }).count() >= 1, 'the payload text is not shown as text');
    await J.be.serviceQuery(`delete from public.agent_proposals where reason = 'test (fictional)'`);
  });

  await step('4s the activity log lists every suggestion, decision and action, and cannot be edited', async () => {
    await gotoManager();
    await page.locator('[data-ai-log] summary').click();
    const events = (await sql(`select event from public.agent_audit_log order by id`)).map((r) => r.event);
    for (const e of ['permission_set', 'manager_on', 'proposed', 'rejected', 'paused', 'approved', 'resumed', 'executed', 'expired', 'blocked_by_permission']) expect(events.includes(e), `missing ${e}`);
    const r = await api('/rest/v1/agent_audit_log?id=gt.0', { event: 'x' }, 'PATCH');
    expect(r.status >= 400, `log edited: ${r.status}`);
    await shot('45-ai-log');
    return `${events.length} entries`;
  });

  // ---------------------------------------------------------------- deleting
  await step('4t delete a property (the ADU house) from Listings: its spaces and everything under them are gone', async () => {
    const id = J.aduPlace.id;
    const before = (await sql(`select count(*)::int n from public.spaces where property_id = $1`, [id]))[0].n;
    await page.getByRole('button', { name: 'Listings' }).first().click(); await page.waitForTimeout(400);
    await page.locator(`#place-${id} [data-act="delplace"]`).click(); await page.waitForTimeout(1200);
    const left = (await sql(`select (select count(*)::int from public.properties where id = $1) p, (select count(*)::int from public.spaces where property_id = $1) s`, [id]))[0];
    expect(before > 0 && left.p === 0 && left.s === 0, JSON.stringify({ before, left }));
  });

  await step('4u delete the account: refused without typing DELETE; then every record of the owner is gone and the login no longer works', async () => {
    const uid = (await sql(`select id from auth.users`))[0].id;
    await gotoAccount();
    await page.locator('[data-act="delaccount"]').click();
    await page.locator('dialog[open] input[name="confirm"]').fill('delete');
    await page.locator('dialog[open] button[type="submit"]').click(); await page.waitForTimeout(400);
    expect(/DELETE/.test(await page.locator('#delMsg').textContent()), 'no refusal message');
    expect((await sql(`select count(*)::int n from auth.users`))[0].n === 1, 'deleted without confirmation');
    await shot('46-delete-account');
    await page.locator('dialog[open] input[name="confirm"]').fill('DELETE');
    await page.locator('dialog[open] button[type="submit"]').click();
    await page.waitForSelector('#authForm', { timeout: 15000 });
    await shot('47-account-deleted');
    const tables = ['profiles', 'properties', 'spaces', 'channel_listings', 'calendar_imports', 'calendar_feeds', 'reservations', 'booking_holds', 'booking_alerts', 'conflicts',
      'pricing_rules', 'expenses', 'revenue_entries', 'communications', 'maintenance_tasks', 'organizations', 'memberships', 'agent_settings', 'agent_permissions', 'agent_proposals', 'agent_audit_log'];
    const left = {};
    for (const t of tables) { const n = (await sql(`select count(*)::int n from public.${t}`))[0].n; if (n) left[t] = n; }
    const acct = (await sql(`select count(*)::int n from local_auth.accounts`))[0].n;
    expect(!Object.keys(left).length && acct === 0, `left behind: ${JSON.stringify(left)} accounts ${acct}`);
    const r = await fetch(`${J.B}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: 'local-anon-key' }, body: JSON.stringify({ email: J.OWNER.email, password: J.OWNER.newPassword }) });
    expect(r.status === 400, `the old login still works: ${r.status}`);
    expect(J.be.calls.includes('delete-account'), 'the delete-account function was not called');
    return `user ${uid.slice(0, 8)}… gone; 0 rows left in ${tables.length} tables`;
  });
}
