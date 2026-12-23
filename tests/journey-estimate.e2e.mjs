// Stranger journey 1: type an address on the home page and get an estimate, on a phone. Made-up property, mocked sources.
// Run: node tests/journey-estimate.e2e.mjs      (needs: cd platform && npm ci)
import assert from 'node:assert/strict';
import { journey } from './journeys/harness.mjs';
import { VENICE, SPRING } from './journeys/world.mjs';

await journey('Journey 1: estimate an address', {}, async ({ world, page, step, known }) => {
  const look = async (address) => {
    await page.goto(`${world.url}/`);
    await page.locator('#address').fill(address);
    await page.getByRole('button', { name: 'Find my property' }).click();
  };
  await step('the home page takes the address to the estimator', async () => {
    await look(VENICE);
    await page.waitForURL(/\/estimate\//);
    await page.locator('#next-earn-top').waitFor();
    assert.match(await page.locator('body').innerText(), /99999 Venice/i);
  });
  await step('"see what it could earn" shows a yearly range', async () => {
    await page.locator('#next-earn-top').click();
    const t = await page.locator('#earn-headline').innerText();
    assert.match(t, /\$[\d,]+ to \$[\d,]+\s+a year/);
    assert.ok(Number(await page.locator('#earn-headline').getAttribute('data-low-cents')) > 0, 'a positive low figure');
  });
  await step('browser Back returns to the property, Forward to the figure', async () => {
    await page.goBack(); await page.locator('#next-earn-top').waitFor();
    await page.goForward(); await page.locator('#earn-headline').waitFor();
  });
  await step('a second address that matches several lots asks which one, then carries on', async () => {
    await look(SPRING);
    await page.getByRole('button', { name: 'This is mine' }).first().click();
    await page.locator('#next-earn-top').click();
    await page.locator('#earn-headline, #earn-headline-other').first().waitFor();
  });
  await known('ST-01', 'if the script has not arrived, pressing the button keeps the address out of the web address', async () => {
    await page.route(/\/estimate\/app\.js$/, (r) => r.abort());
    await page.goto(`${world.url}/estimate/`);
    await page.locator('#address').fill(VENICE);
    await page.locator('#address-submit').click(); await page.waitForTimeout(1000);
    const url = page.url(); await page.unroute(/\/estimate\/app\.js$/);
    assert.ok(!url.includes('address='), `the page went to ${url.replace(world.url, '')}`);
  });
});
