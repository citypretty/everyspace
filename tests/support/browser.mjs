// Set E2E_BROWSER to chromium, webkit, or firefox before running npm run e2e.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  try { return require('playwright'); } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    const globalModules = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
    return createRequire(path.join(globalModules, 'package.json'))('playwright');
  }
}

export const browserName = process.env.E2E_BROWSER || 'chromium';
if (!['chromium', 'webkit', 'firefox'].includes(browserName)) {
  throw new Error(`Unknown E2E_BROWSER "${browserName}". Use chromium, webkit, or firefox.`);
}

// The estimator asks the county parcel layer to resolve every address first (core/property-identity.js). Suites written before that
// mock the older lookups only; for them the resolver's own requests (a fixed outFields list, never '*') get the layer's own error
// answer, so the page takes its documented fallback (the older lookup). A suite that tests the resolver passes { identity: true } to
// newContext and answers those requests itself.
export function isIdentityRequest(url) {
  try {
    const u = new URL(url);
    return u.hostname === 'public.gis.lacounty.gov' && u.pathname.includes('/LACounty_Parcel/MapServer/0/query') && (u.searchParams.get('outFields') ?? '').startsWith('AIN,APN,SitusHouseNo');
  } catch { return false; }
}
export const IDENTITY_UNAVAILABLE = JSON.stringify({ error: { code: 503, message: 'parcel identity not mocked in this suite' } });

export const launchBrowser = async () => {
  const browser = await loadPlaywright()[browserName].launch();
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (opts = {}) => {
    const { identity = false, ...rest } = opts ?? {};
    const ctx = await newContext(rest);
    if (identity) return ctx;
    const route = ctx.route.bind(ctx);
    ctx.route = (match, handler, o) => route(match, (r, req) => (isIdentityRequest(r.request().url())
      ? r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: IDENTITY_UNAVAILABLE })
      : handler(r, req)), o);
    const newPage = ctx.newPage.bind(ctx);
    ctx.newPage = async () => { const page = await newPage(); const pr = page.route.bind(page);
      page.route = (match, handler, o) => pr(match, (r, req) => (isIdentityRequest(r.request().url())
        ? r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: IDENTITY_UNAVAILABLE }) : handler(r, req)), o);
      return page; };
    // a suite that installs no route at all still must not reach the county layer
    await route(isIdentityRequest, (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: IDENTITY_UNAVAILABLE }));
    return ctx;
  };
  return browser;
};

// Safari uses Option–Tab to visit links and controls with its default keyboard settings.
export const tabKey = (backwards = false) =>
  `${browserName === 'webkit' ? 'Alt+' : ''}${backwards ? 'Shift+' : ''}Tab`;

// Verify the downloads themselves. Some engines do not log an aborted module
// request to the console, even though loading the module failed.
export async function blockHostHelpers(page) {
  const modules = ['/core/advisor.js', '/core/data/channel-capabilities.js', '/core/listing-kit.js'];
  const failed = [];
  page.on('requestfailed', (request) => failed.push(new URL(request.url()).pathname));
  await page.route((url) => modules.some((file) => url.pathname.endsWith(file)), (route) => route.abort());
  return {
    failed,
    // Every blocked module failed, and nothing else did. A module may fail more than once: other helper modules import it too.
    allFailed: () => failed.every((url) => modules.some((file) => url.endsWith(file))) && modules.every((file) => failed.some((url) => url.endsWith(file))),
  };
}
