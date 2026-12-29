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

// "Your spaces" is on by default and asks two public services of its own (city permits for the parcel, HUD rents by ZIP). A suite that does
// not test it gets "nothing on file" from both; one that does passes { spaces: true } to newContext and answers them itself.
export function isSpacesRequest(url) {
  try {
    const u = new URL(url);
    return (u.hostname === 'data.lacity.org' && u.pathname.endsWith('/pi9x-tg5x.json') && (u.searchParams.get('$select') ?? '').startsWith('permit_nbr,issue_date,status_desc,adu_changed')) ||
      (u.hostname === 'data.lacity.org' && (u.searchParams.get('$select') ?? '') === 'permit_nbr,issue_date,status_desc,permit_type,permit_sub_type,work_desc') || // pool permits
      (u.hostname === 'services.arcgis.com' && u.pathname.includes('/HUD_PDR_Small_Area_Fair_Market_Rents/'));
  } catch { return false; }
}
const spacesNothing = (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: r.request().url().includes('data.lacity.org') ? '[]' : '{"features":[]}' });

// The nearest bus or train stop is asked of Caltrans first (core/providers/caltrans-transit-stops.js). Unless a suite passes
// { stops: true } to newContext and answers it itself, the layer answers with its own error body, so the stop comes from the map
// fallback that the suite already mocks (nothing is logged: the HTTP status is 200).
export function isStopsRequest(url) {
  try {
    const u = new URL(url);
    return u.hostname === 'caltrans-gis.dot.ca.gov' && u.pathname.includes('/CA_Transit_Stops/');
  } catch { return false; }
}
const stopsUnavailable = (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"error":{"code":503,"message":"transit stops not mocked in this suite"}}' });

// An address outside Los Angeles County that the address search does not hold is asked of the Census Bureau geocoder (core/census-address.js),
// whose answer is a script. A suite that does not test it gets "no match"; one that does passes { census: true } to newContext.
export const isCensusRequest = (url) => { try { return new URL(url).hostname === 'geocoding.geo.census.gov'; } catch { return false; } };
export const censusAnswer = (r, answer = { result: { addressMatches: [] } }) => r.fulfill({ status: 200, contentType: 'application/javascript', body: `/**/${new URL(r.request().url()).searchParams.get('callback')}(${JSON.stringify(answer)});` });

/** The visible text of a part of the page without the "Your spaces" card, for suites about the rest of the page (the card has its own suite). */
export const textBesidesSpaces = async (page, sel = 'main') => (await page.locator(sel).innerText()).replace(await page.evaluate(() => document.getElementById('your-spaces')?.innerText || '\u0000'), '');

/** Answer the matching requests first, whatever the suite routes on the context or its pages. */
function wrapRoutes(ctx, match, answer) {
  const wrap = (o) => { const route = o.route.bind(o); o.route = (m, handler, opts) => route(m, (r, req) => (match(r.request().url()) ? answer(r) : handler(r, req)), opts); return o; };
  wrap(ctx);
  const newPage = ctx.newPage.bind(ctx);
  ctx.newPage = async () => wrap(await newPage());
}

export const launchBrowser = async () => {
  const browser = await loadPlaywright()[browserName].launch();
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (opts = {}) => {
    const { identity = false, spaces = false, stops = false, census = false, ...rest } = opts ?? {};
    const ctx = await newContext(rest);
    if (!stops) {
      wrapRoutes(ctx, isStopsRequest, stopsUnavailable);
      await ctx.route(isStopsRequest, stopsUnavailable); // a suite that installs no route at all still must not reach the service
    }
    if (!census) wrapRoutes(ctx, isCensusRequest, (r) => censusAnswer(r));
    if (!spaces) wrapRoutes(ctx, isSpacesRequest, spacesNothing);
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
