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

// The pages load the sign-in library from vendor/ (docs/vendor.md). The suites stand in for it by answering its old CDN address, so a
// request for the vendored file is handed to the suite's own handler under that address. The integrity attribute is taken out of
// the page on its way to the browser, because a stand-in can never match it. A suite that wants the real file passes { realSignIn: true } to newContext.
const CDN_SIGNIN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';
const isVendoredSignIn = (url) => /\/vendor\/supabase-js\/[^/]+\/supabase\.min\.js$/.test(new URL(url).pathname);
const matches = (match, url) => (match instanceof RegExp ? match.test(url) : typeof match === 'function' ? match(new URL(url)) : match === '**/*');
const asCdn = (r) => {
  const request = new Proxy(r.request(), { get: (t, k) => (k === 'url' ? () => CDN_SIGNIN : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  return new Proxy(r, { get: (t, k) => (k === 'request' ? () => request : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
};
const isSignInPage = (r) => r.request().resourceType() === 'document' && /\/host\/(reset\/)?(index\.html)?$/.test(new URL(r.request().url()).pathname);
const withoutIntegrity = async (r) => {
  try { const response = await r.fetch(); await r.fulfill({ response, body: (await response.text()).replace(/ integrity="[^"]*"/g, '') }); }
  catch { await r.abort().catch(() => {}); } // the page was closed or left meanwhile
};
const servedWithoutIntegrity = (r) => new Proxy(r, { get: (t, k) => (k === 'continue' || k === 'fallback' ? () => withoutIntegrity(t) : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
const noIdentity = (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: IDENTITY_UNAVAILABLE });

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

export const launchBrowser = async () => {
  const browser = await loadPlaywright()[browserName].launch();
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (opts = {}) => {
    const { identity = false, spaces = false, stops = false, census = false, realSignIn = false, ...rest } = opts ?? {};
    const ctx = await newContext(rest);
    const suites = []; // the suites' own context and page handlers, oldest first
    const wrap = (target) => {
      const route = target.route.bind(target);
      target.route = (match, handler, o) => {
        suites.push({ match, handler });
        return route(match, (r, req) => {
          const url = r.request().url();
          if (!identity && isIdentityRequest(url)) return noIdentity(r);
          if (!stops && isStopsRequest(url)) return stopsUnavailable(r);
          if (!census && isCensusRequest(url)) return censusAnswer(r);
          if (!spaces && isSpacesRequest(url)) return spacesNothing(r);
          if (!realSignIn && isVendoredSignIn(url)) return handler(asCdn(r), req);
          if (!realSignIn && isSignInPage(r)) return handler(servedWithoutIntegrity(r), req);
          return handler(r, req);
        }, o);
      };
      return route;
    };
    const route = wrap(ctx);
    const newPage = ctx.newPage.bind(ctx);
    ctx.newPage = async () => { const page = await newPage(); wrap(page); return page; };
    // a suite that installs no route at all still must not reach the county layer
    if (!identity) await route(isIdentityRequest, noIdentity);
    if (!stops) await route(isStopsRequest, stopsUnavailable); // nor the transit-stop service
    if (!realSignIn) {
      await route((u) => isVendoredSignIn(u.href), (r) => { const own = suites.findLast((x) => matches(x.match, CDN_SIGNIN)); return own ? own.handler(asCdn(r), r.request()) : r.continue(); });
      await route((u) => /\/host\//.test(u.pathname), (r) => (isSignInPage(r) ? withoutIntegrity(r) : r.fallback()));
    }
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
