// Stranger journey 3: link two made-up sites' calendars to one room and see a double booking prevented, then caught.
// Run: node tests/journey-calendar-clash.e2e.mjs      (needs: cd platform && npm ci)
import assert from 'node:assert/strict';
import { journey } from './journeys/harness.mjs';

await journey('Journey 3: link calendars, a clash is avoided', {}, async ({ world, page, step }) => {
  const owner = world.owner('journey.three');
  const rows = async (sql, p) => (await world.be.serviceQuery(sql, p)).rows;
  const open = async () => (await rows('select count(*)::int n from public.conflicts where resolved_at is null'))[0].n;
  await step('set up: account, place, private room', async () => { await world.signUp(page, owner); await world.addPlace(page); });
  await step('link both calendars; the link given to Vrbo shows the Airbnb nights as busy', async () => {
    await world.linkCalendarsWithClash(page, { owner: 'journey3', afterConnect: async () => {
      assert.equal(await open(), 0, 'two separate stays are not a clash');
      const [{ token }] = await rows("select token from public.calendar_feeds where for_channel = 'vrbo'");
      const body = await (await fetch(`${world.url}/functions/v1/calendar-feed/${token}.ics`)).text();
      assert.match(body, new RegExp(world.day(20).replaceAll('-', '')), 'the Airbnb stay is missing from the link Vrbo reads');
    } });
  });
  await step('an overlapping Vrbo stay is flagged as a clash on Today', async () => {
    assert.equal(await open(), 1, 'one open conflict');
    await page.waitForFunction(() => /double|both|overlap|clash/i.test(document.querySelector('main')?.innerText ?? ''));
  });
  await step('a new request for nights already taken is refused', async () => {
    await page.getByRole('button', { name: 'New request' }).click();
    const d = page.locator('dialog[open]');
    await d.locator('select[name="space_id"]').selectOption({ label: 'Private room' });
    await d.locator('select[name="channel"]').selectOption({ label: 'Vrbo' });
    await d.locator('input[name="start"]').fill(world.day(20));
    await d.locator('input[name="end"]').fill(world.day(22));
    await d.locator('input[name="guest"]').fill('Fictional Guest');
    await d.locator('button[type="submit"]').click();
    await page.waitForTimeout(2000);
    assert.equal((await rows('select count(*)::int n from public.booking_holds'))[0].n, 0, 'nights already booked were held');
    assert.match(await page.locator('body').innerText(), /taken|decline|already/i);
  });
});
