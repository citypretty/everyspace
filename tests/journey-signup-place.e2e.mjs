// Stranger journey 2: create an account, confirm it, add a first place and then one more space, on a phone.
// Run: node tests/journey-signup-place.e2e.mjs      (needs: cd platform && npm ci)
import assert from 'node:assert/strict';
import { journey } from './journeys/harness.mjs';

await journey('Journey 2: sign up, first place, first space', {}, async ({ world, page, step, known }) => {
  const owner = world.owner('journey.two');
  const rows = async (sql) => (await world.be.serviceQuery(sql)).rows;
  await step('sign up, open the emailed link, arrive in the console', async () => { await world.signUp(page, owner); });
  await known('ST-02', 'the sign-in token does not come back with browser Back', async () => {
    await page.waitForTimeout(800);
    await page.goBack(); await page.waitForTimeout(800);
    const leaked = /refresh_token=/.test(page.url());
    await page.goto(`${world.url}/host/?backend=local`);
    assert.equal(leaked, false, 'the address bar shows access_token and refresh_token again');
  });
  await step('add a place by address with two spaces', async () => {
    await world.addPlace(page);
    assert.deepEqual((await rows('select address from public.properties')).map((r) => r.address), ['4321 Example Ave']);
    assert.deepEqual((await rows('select category from public.spaces order by 1')).map((r) => r.category).sort(), ['backyard', 'private_room']);
  });
  await step('add one more space (a garage) and see it under Listings', async () => {
    await world.addSpace(page, 'Journey garage');
    assert.equal((await rows("select count(*)::int n from public.spaces where title = 'Journey garage'"))[0].n, 1);
  });
  await step('a reload keeps the person signed in with their place', async () => {
    await page.reload();
    await page.getByRole('heading', { name: /Hi Fictional|Today/ }).waitFor();
  });
  await known('ST-04', 'browser Back from Money stays inside the Host Console', async () => {
    await page.goto(`${world.url}/`); // something to fall back to, as a visitor from the home page would have
    await page.goto(`${world.url}/host/?backend=local`);
    await page.locator('[data-tab="earnings"]:visible').first().click();
    await page.goBack(); await page.waitForTimeout(1000);
    assert.match(new URL(page.url()).pathname, /^\/host\//, `Back went to ${new URL(page.url()).pathname}`);
  });
});
