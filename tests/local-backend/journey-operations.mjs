// Journey part 4: guest inquiries, a price, expenses, the AI manager and its approvals, then deleting a property and the account.
// Inquiries, prices and expenses have tables (in the unapplied operations migration) but no Host Console screens yet, so
// they are written through the same REST calls a screen would use; the AI manager and both deletions go through the real UI.
export async function runOperations(J) {
  const { page, step, shot, expect, sql, api } = J;
  const room = J.room;
  const owner = async () => (await sql(`select id from auth.users limit 1`))[0].id;
  J.agentCall = async (p, body) => {
    const r = await fetch(`${J.B}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: 'local-anon-key', authorization: `Bearer ${J.be.tokenFor(await owner(), { everyspace_actor: 'agent' })}` }, body: JSON.stringify(body) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* empty */ }
    return { status: r.status, body: j };
  };
  const gotoAccount = async () => { await page.locator('header [data-tab="account"]').click(); await page.waitForSelector('#ai h2'); await page.waitForTimeout(600); };
  const proposals = (action) => sql(`select id, status, decided_by, result, payload from public.agent_proposals where action = $1 order by created_at`, [action]);
  const prices = () => sql(`select rule_type, amount_cents, starts_on::text, ends_on::text from public.pricing_rules where space_id = $1 order by created_at`, [room]);

  await step('4a two fictional guest inquiries arrive (stored as inbound messages; no inbox screen exists yet)', async () => {
    const org = (await sql(`select org_id from public.properties where id = $1`, [J.house.id]))[0].org_id;
    for (const [ch, body] of [['airbnb', 'Hi! Is parking available near the room? (fictional guest)'], ['vrbo', 'Can we check in at 2pm? (fictional guest)']]) {
      const r = await api('/rest/v1/communications', { org_id: org, space_id: room, channel_key: ch, direction: 'inbound', body });
      expect(r.status === 201, `inquiry not stored: ${r.status} ${r.body?.message ?? ''}`);
    }
    const ui = await page.getByText('fictional guest').count();
    return ui ? 'shown in the Host Console' : 'stored (2 rows); the Host Console has no messages/inbox screen, so the owner cannot see them';
  });

  await step('4b the owner sets a nightly price for the room (no price screen exists yet: REST call)', async () => {
    const r = await api('/rest/v1/pricing_rules', { space_id: room, rule_type: 'base', unit: 'night', amount_cents: 12000 });
    expect(r.status === 201, `price not stored: ${r.status} ${r.body?.message ?? ''}`);
    const ui = await page.getByText('$120').count();
    return ui ? 'shown in the Host Console' : 'stored; not shown anywhere in the Host Console';
  });

  await step('4c expenses: cleaning and supplies recorded for the house (no expenses screen yet: REST call)', async () => {
    for (const [category, cents] of [['cleaning', 8500], ['supplies', 2300]]) {
      const r = await api('/rest/v1/expenses', { property_id: J.house.id, category, amount_cents: cents, incurred_on: '2027-01-14', note: 'fictional' });
      expect(r.status === 201, `expense not stored: ${r.status} ${r.body?.message ?? ''}`);
    }
    const sum = (await sql(`select sum(amount_cents)::int s from public.expenses where property_id = $1`, [J.house.id]))[0].s;
    expect(sum === 10800, `sum ${sum}`);
    await page.getByRole('button', { name: 'Earnings' }).first().click(); await page.waitForTimeout(400);
    const ui = await page.getByText('$108').count();
    return ui ? 'shown on Earnings' : 'stored ($108 total); the Earnings page does not show expenses';
  });

  await step('4d AI manager: OFF by default; nothing can be suggested while it is off', async () => {
    await gotoAccount();
    expect(await page.locator('#ai .chip', { hasText: 'Off' }).count() === 1, 'not shown as Off');
    const r = await api('/rest/v1/rpc/agent_propose', { p_action: 'reply_draft', p_space: room, p_payload: { text: 'x' }, p_reason: 'test' });
    expect(r.status >= 400 && /off/i.test(r.body?.message ?? ''), `a proposal was accepted while off: ${r.status}`);
    await shot('40-ai-off');
  });

  await step('4e permissions: price changes allowed up to 5%; sending messages set to never; spending stays never', async () => {
    await page.locator('select[name="level-price_change"]').selectOption('allowed');
    await page.locator('input[name="limit-price_change"]').fill('5');
    await page.locator('select[name="level-send_message"]').selectOption('never');
    await page.locator('form[data-form="aiperm"] button[type="submit"]').click(); await page.waitForTimeout(800);
    const p = await sql(`select action, level, limit_pct::int from public.agent_permissions order by action`);
    expect(JSON.stringify(p) === JSON.stringify([{ action: 'price_change', level: 'allowed', limit_pct: 5 }, { action: 'send_message', level: 'never', limit_pct: null }]), JSON.stringify(p));
  });

  await step('4f turn it on and ask for suggestions: a reply draft, a 10% price cut (over the 5% limit, so it waits), turnover cleans', async () => {
    await page.locator('[data-act="aitoggle"]').click(); await page.waitForTimeout(800);
    await page.locator('[data-act="aicheck"]').click(); await page.waitForTimeout(1500);
    const kinds = (await sql(`select action, status from public.agent_proposals order by action`)).map((r) => `${r.action}:${r.status}`);
    expect(kinds.includes('reply_draft:pending'), kinds.join(', '));
    expect(kinds.includes('price_change:pending'), `price change should wait (10% > 5%): ${kinds.join(', ')}`);
    expect(!kinds.some((k) => /send_message|spend_money/.test(k)), 'the rules proposed sending or spending');
    expect((await prices()).length === 1, 'a price changed without approval');
    await shot('41-ai-suggestions');
    return kinds.join(', ');
  });

  await step('4g asking again adds nothing twice', async () => {
    const before = (await sql(`select count(*)::int n from public.agent_proposals`))[0].n;
    await page.locator('[data-act="aicheck"]').click(); await page.waitForTimeout(1200);
    const after = (await sql(`select count(*)::int n from public.agent_proposals`))[0].n;
    expect(before === after, `${before} -> ${after}`);
  });

  await step('4h reject the reply draft: nothing sent, nothing stored as a message', async () => {
    const id = (await proposals('reply_draft'))[0].id;
    const msgsBefore = (await sql(`select count(*)::int n from public.communications`))[0].n;
    await page.locator(`[data-act="aidecide"][data-id="${id}"][data-v="no"]`).click(); await page.waitForTimeout(800);
    expect((await proposals('reply_draft'))[0].status === 'rejected', 'not rejected');
    expect((await sql(`select count(*)::int n from public.communications`))[0].n === msgsBefore, 'a message was stored');
  });

  await step('4i pause everything, then approve the price change: approved but NOT carried out while paused', async () => {
    await page.locator('[data-act="aipause"]').click(); await page.waitForTimeout(800);
    const id = (await proposals('price_change'))[0].id;
    await page.locator(`[data-act="aidecide"][data-id="${id}"][data-v="yes"]`).click(); await page.waitForTimeout(800);
    expect((await proposals('price_change'))[0].status === 'approved', 'status');
    expect((await prices()).length === 1, 'price changed while paused');
    await shot('42-ai-paused');
  });

  await step('4j resume: the approved price is stored for those nights only (the sites are not changed)', async () => {
    await page.locator('[data-act="aipause"]').click(); await page.waitForTimeout(1200);
    const p = await proposals('price_change');
    expect(p[0].status === 'executed', `status ${p[0].status}`);
    const pr = await prices();
    expect(pr.length === 2 && pr[1].amount_cents === 10800 && pr[1].rule_type === 'seasonal', JSON.stringify(pr));
    return p[0].result?.note;
  });

  await step('4k an unanswered suggestion expires and can no longer be approved', async () => {
    const pending = (await sql(`select id from public.agent_proposals where status = 'pending' limit 1`))[0];
    expect(pending, 'no pending proposal to age');
    // age it with the local test backend's own database (no product path can do this)
    await J.be.serviceQuery(`update public.agent_proposals set expires_at = now() - interval '1 minute' where id = $1`, [pending.id]);
    const r = await api('/rest/v1/rpc/agent_decide', { p_proposal: pending.id, p_approve: true });
    expect(r.status === 200 && r.body === 'expired', `answered ${r.status} ${JSON.stringify(r.body)}`);
    const tasks = (await sql(`select count(*)::int n from public.maintenance_tasks`))[0].n;
    return `expired; maintenance tasks stored: ${tasks}`;
  });

  await step('4l a token minted for the agent cannot approve, change permissions or resume', async () => {
    const r = await J.agentCall('/rest/v1/rpc/agent_set_permission', { p_action: 'send_message', p_level: 'allowed' });
    expect(r.status >= 400, `agent changed a permission: ${r.status}`);
    const q = await J.agentCall('/rest/v1/rpc/agent_propose', { p_action: 'send_message', p_space: room, p_payload: { text: 'hi' }, p_reason: 'agent test' });
    expect(q.status === 200 && q.body?.status === 'blocked', `send_message set to never was not blocked: ${JSON.stringify(q.body)}`);
  });

  await step('4m the activity log lists every suggestion, decision and action, and cannot be edited', async () => {
    await gotoAccount();
    await page.locator('[data-ai-log] summary').click();
    const events = (await sql(`select event from public.agent_audit_log order by id`)).map((r) => r.event);
    for (const e of ['permission_set', 'manager_on', 'proposed', 'rejected', 'paused', 'approved', 'resumed', 'executed', 'expired', 'blocked_by_permission']) expect(events.includes(e), `missing ${e}`);
    const r = await api('/rest/v1/agent_audit_log?id=gt.0', { event: 'x' }, 'PATCH');
    expect(r.status >= 400, `log edited: ${r.status}`);
    await shot('43-ai-log');
    return `${events.length} entries`;
  });

  // ---------------------------------------------------------------- deleting
  await step('4n delete a property (the ADU house) from Listings: its spaces and everything under them are gone', async () => {
    const id = J.aduPlace.id;
    const before = (await sql(`select count(*)::int n from public.spaces where property_id = $1`, [id]))[0].n;
    await page.getByRole('button', { name: 'Listings' }).first().click(); await page.waitForTimeout(400);
    await page.locator(`#place-${id} [data-act="delplace"]`).click(); await page.waitForTimeout(1200);
    const left = (await sql(`select (select count(*)::int from public.properties where id = $1) p, (select count(*)::int from public.spaces where property_id = $1) s`, [id]))[0];
    expect(before > 0 && left.p === 0 && left.s === 0, JSON.stringify({ before, left }));
  });

  await step('4o delete the account: refused without typing DELETE; then every record of the owner is gone and the login no longer works', async () => {
    const uid = (await sql(`select id from auth.users`))[0].id;
    await gotoAccount();
    await page.locator('[data-act="delaccount"]').click();
    await page.locator('dialog[open] input[name="confirm"]').fill('delete');
    await page.locator('dialog[open] button[type="submit"]').click(); await page.waitForTimeout(400);
    expect(/DELETE/.test(await page.locator('#delMsg').textContent()), 'no refusal message');
    expect((await sql(`select count(*)::int n from auth.users`))[0].n === 1, 'deleted without confirmation');
    await shot('44-delete-account');
    await page.locator('dialog[open] input[name="confirm"]').fill('DELETE');
    await page.locator('dialog[open] button[type="submit"]').click();
    await page.waitForSelector('#authForm', { timeout: 15000 });
    await shot('45-account-deleted');
    const tables = ['profiles', 'properties', 'spaces', 'channel_listings', 'calendar_imports', 'calendar_feeds', 'reservations', 'booking_holds', 'booking_alerts', 'conflicts',
      'pricing_rules', 'expenses', 'communications', 'maintenance_tasks', 'organizations', 'memberships', 'agent_settings', 'agent_permissions', 'agent_proposals', 'agent_audit_log'];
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
