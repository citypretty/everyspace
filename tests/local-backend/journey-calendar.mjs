// Journey part 3: listings (kept local), two made-up platforms' calendars, and every double-booking case we could think of.
// Platform calendars are served by the local backend's /__local/ical (never fetched from the internet).
const ICS = (events) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//fictional//EN\r\n${events.map((e) => [
  'BEGIN:VEVENT', `UID:${e.uid}`, e.allDay === false ? `DTSTART:${e.start}` : `DTSTART;VALUE=DATE:${e.start.replaceAll('-', '')}`,
  e.allDay === false ? `DTEND:${e.end}` : `DTEND;VALUE=DATE:${e.end.replaceAll('-', '')}`, `SUMMARY:${e.summary ?? 'Reserved'}`, 'END:VEVENT'].join('\r\n')).join('\r\n')}\r\nEND:VCALENDAR\r\n`;
const AIRBNB = 'https://ical.example.com/fictional/airbnb-room.ics';
const VRBO = 'https://ical.example.com/fictional/vrbo-room.ics';

export async function runCalendar(J) {
  const { page, step, shot, expect, sql, B } = J;
  const feed = async (url, events) => { const r = await fetch(`${B}/__local/ical`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, body: ICS(events) }) }); expect(r.ok, 'feed not set'); };
  const token = () => page.evaluate(() => { const k = Object.keys(localStorage).find((x) => /^sb-.*-auth-token$/.test(x)); return k ? JSON.parse(localStorage.getItem(k)).access_token : null; });
  const api = async (p, body, method = 'POST') => {
    const r = await fetch(`${B}${p}`, { method, headers: { 'content-type': 'application/json', apikey: 'local-anon-key', authorization: `Bearer ${await token()}`, prefer: 'return=representation' }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* empty */ }
    return { status: r.status, body: j };
  };
  J.api = api; J.token = token; J.feed = feed; J.ICS = ICS;
  const room = J.house.id && (await sql(`select id from public.spaces where property_id = $1 and category = 'private_room'`, [J.house.id]))[0].id;
  const yard = (await sql(`select id from public.spaces where property_id = $1 and category = 'backyard'`, [J.house.id]))[0].id;
  J.room = room; J.yard = yard;
  const res = () => sql(`select channel, external_uid, status, kind, starts_at, ends_at from public.reservations where space_id = $1 order by starts_at, channel`, [room]);
  const openConflicts = async () => (await sql(`select count(*)::int n from public.conflicts where resolved_at is null and space_id = $1`, [room]))[0].n;

  async function gotoListings() { await page.getByRole('button', { name: 'Listings' }).first().click(); await page.waitForTimeout(300); }
  async function addSite(spaceId, channelLabel, instant) {
    await gotoListings();
    await page.locator(`#space-${spaceId} [data-act="addsite"]`).click();
    await page.locator('dialog[open] select[name="channel"]').selectOption({ label: channelLabel });
    if (instant) await page.locator('dialog[open] input[name="mode"][value="instant"]').check();
    await page.locator('dialog[open] button[type="submit"]').click();
    await page.waitForTimeout(800);
    if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
  }
  async function connect(channelLabel, url) {
    await gotoListings();
    const input = page.locator(`#space-${room}`).getByLabel(`${channelLabel} calendar link`).first();
    if (!(await input.isVisible())) { await page.locator('details', { has: input }).locator('summary').first().click(); }
    await input.fill(url);
    await input.press('Enter');
    await page.waitForTimeout(1500);
  }
  const syncNow = async () => { await page.getByRole('button', { name: 'Today' }).first().click(); await page.getByRole('button', { name: 'Sync calendars now' }).click(); await page.waitForTimeout(1500); };

  // ---------------------------------------------------------------- listings (local records only; nothing is published)
  await step('3a the room gets two made-up platforms: Airbnb takes instant bookings, Vrbo takes requests', async () => {
    await addSite(room, 'Airbnb', true);
    await addSite(room, 'Vrbo', false);
    const l = await sql(`select channel, booking_mode from public.channel_listings where space_id = $1 order by channel`, [room]);
    expect(JSON.stringify(l) === JSON.stringify([{ channel: 'airbnb', booking_mode: 'instant' }, { channel: 'vrbo', booking_mode: 'request' }]), JSON.stringify(l));
    const feeds = await sql(`select for_channel from public.calendar_feeds where space_id = $1 order by 1`, [room]);
    expect(feeds.length === 2, `outgoing calendar links made: ${feeds.length}`);
    await shot('20-two-sites');
  });
  await step('3b only one site can take instant bookings for the room (the second is refused)', async () => {
    const r = await api('/rest/v1/channel_listings', { space_id: room, channel: 'booking_com', status: 'live', booking_mode: 'instant' });
    expect(r.status >= 400, `a second instant site was accepted (status ${r.status})`);
    return `refused with ${r.status}: ${r.body?.message ?? ''}`;
  });

  // ---------------------------------------------------------------- reservations from both platforms
  await feed(AIRBNB, [{ uid: 'A1@fictional', start: '2027-01-10', end: '2027-01-13' }, { uid: 'A2@fictional', start: '2027-03-13', end: '2027-03-16' }]);
  await feed(VRBO, [{ uid: 'V1@fictional', start: '2027-01-13', end: '2027-01-15' }, { uid: 'V2@fictional', start: '2027-01-20', end: '2027-01-22' }]);
  await step('3c connecting both calendars imports four stays; Jan 13 check-out/check-in on two sites is NOT a conflict', async () => {
    await connect('Airbnb', AIRBNB);
    await connect('Vrbo', VRBO);
    const r = await res();
    expect(r.filter((x) => x.status === 'confirmed').length === 4, `imported: ${JSON.stringify(r.map((x) => x.external_uid))}`);
    expect((await openConflicts()) === 0, `${await openConflicts()} conflicts for a same-day turnover`);
    const a2 = r.find((x) => x.external_uid === 'A2@fictional');
    // nights of Mar 13-16 2027 cross the change to daylight time (Mar 14): local midnights are 08:00Z before and 07:00Z after
    expect(new Date(a2.starts_at).toISOString() === '2027-03-13T08:00:00.000Z' && new Date(a2.ends_at).toISOString() === '2027-03-16T07:00:00.000Z', `DST stay stored as ${new Date(a2.starts_at).toISOString()} – ${new Date(a2.ends_at).toISOString()}`);
    await shot('21-connected');
  });
  await step('3d an overlapping Vrbo stay appears: flagged as a double booking on Today', async () => {
    await feed(VRBO, [{ uid: 'V1@fictional', start: '2027-01-13', end: '2027-01-15' }, { uid: 'V2@fictional', start: '2027-01-20', end: '2027-01-22' }, { uid: 'V3@fictional', start: '2027-01-11', end: '2027-01-12' }]);
    await syncNow();
    expect((await openConflicts()) === 1, `${await openConflicts()} open conflicts`);
    const t = await page.locator('main').innerText();
    await shot('22-conflict');
    expect(/double|both|conflict|overlap/i.test(t), 'no warning on Today');
  });
  await step('3e the Vrbo guest cancels (stay gone from the feed): the conflict clears', async () => {
    await feed(VRBO, [{ uid: 'V1@fictional', start: '2027-01-13', end: '2027-01-15' }, { uid: 'V2@fictional', start: '2027-01-20', end: '2027-01-22' }]);
    await syncNow();
    const v3 = (await res()).find((x) => x.external_uid === 'V3@fictional');
    expect(v3?.status === 'cancelled', `V3 is ${v3?.status}`);
    expect((await openConflicts()) === 0, `${await openConflicts()} open conflicts`);
  });

  // ---------------------------------------------------------------- requests through "Safe to accept?"
  async function request({ site = 'Vrbo', start, end, guest = 'Fictional Guest' }) {
    await page.getByRole('button', { name: 'Today' }).first().click();
    await page.getByRole('button', { name: 'New request' }).click();
    await page.locator('dialog[open] select[name="space_id"]').selectOption({ label: 'Private room' });
    await page.locator('dialog[open] select[name="channel"]').selectOption({ label: site });
    await page.locator('dialog[open] input[name="start"]').fill(start);
    await page.locator('dialog[open] input[name="end"]').fill(end);
    await page.locator('dialog[open] input[name="guest"]').fill(guest);
    await page.locator('dialog[open] button[type="submit"]').click();
    await page.waitForTimeout(1500);
    const msg = (await page.locator('dialog[open] #holdMsg').textContent().catch(() => '')) || '';
    if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
    return { msg: msg.trim(), text: (await page.locator('main').innerText()).replace(/\s+/g, ' ') };
  }
  await step('3f a Vrbo request for nights already booked on Airbnb is refused before anything is held', async () => {
    const before = (await sql(`select count(*)::int n from public.booking_holds`))[0].n;
    const r = await request({ start: '2027-01-11', end: '2027-01-13' });
    const after = (await sql(`select count(*)::int n from public.booking_holds`))[0].n;
    await shot('23-request-taken');
    expect(after === before, 'a hold was created');
    expect(/taken|decline/i.test(r.msg + r.text), `message: ${r.msg || r.text.slice(0, 200)}`);
  });
  await step('3g a Vrbo request for free nights: held, then "close these nights on Airbnb" (the instant site)', async () => {
    const r = await request({ start: '2027-02-01', end: '2027-02-04' });
    await shot('24-request-close-dates');
    const h = (await sql(`select id, status from public.booking_holds where starts_at = '2027-02-01T08:00:00Z'`))[0];
    expect(h?.status === 'holding', `hold: ${JSON.stringify(h)}`);
    expect(/close/i.test(r.text) && /Airbnb/.test(r.text), `verdict: ${r.text.slice(0, 300)}`);
    J.febHold = h.id;
  });
  await step('3h the host closes those nights on Airbnb; "Check again" says safe to accept', async () => {
    await feed(AIRBNB, [{ uid: 'A1@fictional', start: '2027-01-10', end: '2027-01-13' }, { uid: 'A2@fictional', start: '2027-03-13', end: '2027-03-16' }, { uid: 'B1@fictional', start: '2027-02-01', end: '2027-02-04', summary: 'Airbnb (Not available)' }]);
    await page.getByRole('button', { name: /Check again/ }).first().click();
    await page.waitForTimeout(1500);
    const h = (await sql(`select status from public.booking_holds where id = $1`, [J.febHold]))[0];
    await shot('25-safe-to-accept');
    expect(h.status === 'safe', `hold is ${h.status}`);
    expect(/Safe to accept/i.test(await page.locator('main').innerText()), 'no "Safe to accept" on screen');
  });
  await step('3i race: two requests for the same nights sent at the same moment; exactly one is held', async () => {
    const body = (g) => ({ action: 'hold', space_id: room, channel: 'vrbo', start: '2027-02-10', end: '2027-02-12', guest: g });
    const [a, b] = await Promise.all([api('/functions/v1/booking-guard', body('Fictional A')), api('/functions/v1/booking-guard', body('Fictional B'))]);
    const held = (await sql(`select count(*)::int n from public.booking_holds where starts_at = '2027-02-10T08:00:00Z' and status in ('holding','safe')`))[0].n;
    expect(held === 1, `${held} holds for the same nights (answers ${a.status}, ${b.status})`);
    return `answers ${a.status} and ${b.status}`;
  });
  await step('3j an owner hold (dates the owner keeps for themself) blocks a request for overlapping nights', async () => {
    const r = await api('/rest/v1/rpc/create_booking', { p_space: room, p_starts: '2027-02-20T08:00:00Z', p_ends: '2027-02-22T08:00:00Z', p_kind: 'owner_block', p_summary: 'Owner hold' });
    expect(r.status === 200, `owner hold refused: ${r.status} ${JSON.stringify(r.body)}`);
    const q = await api('/functions/v1/booking-guard', { action: 'hold', space_id: room, channel: 'vrbo', start: '2027-02-21', end: '2027-02-23' });
    expect(q.status === 409, `request over the owner hold answered ${q.status}: ${q.body?.message}`);
    return 'works through the database function only: the Host Console has no "block these dates" control (no create_booking / owner_block call in host/index.html)';
  });
  await step('3k back-to-back: a request starting the day an Airbnb stay ends is allowed (held)', async () => {
    const q = await api('/functions/v1/booking-guard', { action: 'hold', space_id: room, channel: 'vrbo', start: '2027-01-15', end: '2027-01-17' });
    expect(q.status === 200 && q.body?.hold_id, `answered ${q.status}: ${q.body?.message}`);
    await api('/functions/v1/booking-guard', { action: 'release', hold_id: q.body.hold_id });
  });
  await step('3l cancelled, then rebooked: after Airbnb stay A1 is cancelled, its nights can be requested again', async () => {
    await feed(AIRBNB, [{ uid: 'A2@fictional', start: '2027-03-13', end: '2027-03-16' }, { uid: 'B1@fictional', start: '2027-02-01', end: '2027-02-04', summary: 'Airbnb (Not available)' }]);
    await syncNow();
    const a1 = (await res()).find((x) => x.external_uid === 'A1@fictional');
    expect(a1?.status === 'cancelled', `A1 is ${a1?.status}`);
    const q = await api('/functions/v1/booking-guard', { action: 'hold', space_id: room, channel: 'vrbo', start: '2027-01-10', end: '2027-01-12' });
    expect(q.status === 200 && q.body?.hold_id, `answered ${q.status}: ${q.body?.message}`);
    J.rebookHold = q.body.hold_id;
  });
  await step('3m daylight-saving night: a request for Mar 14-15 2027 overlaps the Airbnb stay and is refused', async () => {
    const q = await api('/functions/v1/booking-guard', { action: 'hold', space_id: room, channel: 'vrbo', start: '2027-03-14', end: '2027-03-15' });
    expect(q.status === 409, `answered ${q.status}: ${q.body?.message}`);
    const q2 = await api('/functions/v1/booking-guard', { action: 'hold', space_id: room, channel: 'vrbo', start: '2027-03-16', end: '2027-03-17' });
    expect(q2.status === 200, `the night after check-out answered ${q2.status}: ${q2.body?.message}`);
    await api('/functions/v1/booking-guard', { action: 'release', hold_id: q2.body.hold_id });
  });
  await step('3n hourly backyard on the daylight-saving morning: 1–4 AM is 2 real hours, and 4–6 AM right after is allowed', async () => {
    const a = await api('/rest/v1/rpc/create_booking', { p_space: yard, p_starts: '2027-03-14T09:00:00Z', p_ends: '2027-03-14T11:00:00Z', p_channel: 'direct', p_summary: 'Fictional yard booking' });
    expect(a.status === 200, `first: ${a.status} ${a.body?.message}`);
    const b = await api('/rest/v1/rpc/create_booking', { p_space: yard, p_starts: '2027-03-14T11:00:00Z', p_ends: '2027-03-14T13:00:00Z', p_channel: 'direct' });
    expect(b.status === 200, `back-to-back: ${b.status} ${b.body?.message}`);
    const c = await api('/rest/v1/rpc/create_booking', { p_space: yard, p_starts: '2027-03-14T10:30:00Z', p_ends: '2027-03-14T11:30:00Z', p_channel: 'direct' });
    expect(c.status === 409, `overlap answered ${c.status}`);
  });
  await step('3o the Everyspace link given to Vrbo shows the Airbnb nights as busy, with no guest names', async () => {
    const t = (await sql(`select token from public.calendar_feeds where space_id = $1 and for_channel = 'vrbo'`, [room]))[0].token;
    const r = await fetch(`${B}/functions/v1/calendar-feed/${t}.ics`);
    const body = await r.text();
    expect(r.status === 200 && /BEGIN:VCALENDAR/.test(body), `status ${r.status}`);
    expect(/20270313/.test(body) && !/Fictional|Guest/i.test(body), 'Airbnb stay missing or a name leaked');
    expect(/20270220|20270221/.test(body), 'the owner hold is not shown as busy to Vrbo');
  });
  await step('3p a whole-home stay blocks a room inside it (family rule) even across platforms', async () => {
    const home = await api('/rest/v1/spaces?select=id', { property_id: J.house.id, title: 'Whole home', category: 'entire_home', quantity: 1 });
    const homeId = home.body?.[0]?.id; expect(homeId, `whole home not added: ${home.status}`);
    const up = await api(`/rest/v1/spaces?id=eq.${room}`, { parent_space_id: homeId }, 'PATCH');
    expect(up.status < 300, `room not moved inside: ${up.status} ${up.body?.message}`);
    const b = await api('/rest/v1/rpc/create_booking', { p_space: homeId, p_starts: '2027-01-20T08:00:00Z', p_ends: '2027-01-21T08:00:00Z', p_channel: 'direct' });
    expect(b.status === 409, `whole-home booking over a room stay answered ${b.status}`);
  });

  if (process.env.JOURNEY_ONLY === '3') return;
  const { runOperations } = await import('./journey-operations.mjs');
  await runOperations(J);
}
