// Small runner for the three journey tests. A step either passes, fails, or is a KNOWN failure tied to a bug id in
// docs/stranger-test.md: a known check that starts passing makes the run fail too, so the mark gets removed.
import { launchBrowser } from '../support/browser.mjs';
import { startWorld, loadBackend } from './world.mjs';

export async function journey(title, { viewport = { width: 390, height: 844 } } = {}, body) {
  if (!(await loadBackend())) { console.log(`SKIPPED ${title}: platform test packages are missing (cd platform && npm ci)`); return; }
  const world = await startWorld({ port: Number(process.env.JOURNEY_PORT || 0) });
  const browser = await launchBrowser();
  const failed = [];
  let ctx;
  try {
    ctx = await browser.newContext({ viewport });
    const net = await world.install(ctx);
    const page = await ctx.newPage();
    page.setDefaultTimeout(20000);
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('dialog', (d) => d.accept());
    const step = async (name, fn) => {
      if (failed.length) return console.log(`  --    ${name} (not run: an earlier step failed)`);
      try { await fn(); console.log(`  ok    ${name}`); } catch (e) { failed.push(name); console.log(`  FAIL  ${name}\n        ${String(e.message).replace(/\s+/g, ' ').slice(0, 600)}`); }
    };
    const known = async (bug, name, fn) => {
      if (failed.length) return console.log(`  --    ${name} (not run: an earlier step failed)`);
      try { await fn(); } catch (e) { return console.log(`  known ${bug}: ${name}\n        ${String(e.message).replace(/\s+/g, ' ').slice(0, 600)}`); }
      failed.push(name); console.log(`  FAIL  ${bug} looks fixed ("${name}" now passes): remove the known mark`);
    };
    console.log(title);
    await body({ world, page, ctx, net, step, known });
    await step('no script error on the way', async () => { if (pageErrors.length) throw new Error(pageErrors.join(' | ')); });
  } finally {
    await ctx?.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    await browser.close(); await world.close();
  }
  if (failed.length) process.exitCode = 1;
}
