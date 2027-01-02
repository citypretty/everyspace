// What each public page loads, and the Content-Security-Policy (CSP) that follows from it. No dependencies.
//
//   node scripts/csp-inventory.mjs          list every inline block and outside address per page, and check vercel.json (exit 1 if stale)
//   node scripts/csp-inventory.mjs --write  rewrite the policies inside vercel.json (run this after ANY edit to an inline <script> or <style>)
//   node scripts/csp-inventory.mjs --live   also open every page in a real browser (nothing leaves this computer) and list what it asked for
//
// Why it exists: the policy names every inline <script> and <style> by its fingerprint (sha256). Changing one character of such a block changes
// the fingerprint, and the browser would then report it (or, once enforced, refuse to run it). `npm test` fails when vercel.json is out of date.
//
// Today the policy is REPORT-ONLY: the browser notes what it would have refused and refuses nothing. To enforce it, see docs/move-to-vercel.md.
// The way it reads vercel.json patterns is our own small version of Vercel's, enough for the patterns used here (see compile()).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PARCEL_SERVICES } from '../core/data/parcel-services.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(ROOT, 'vercel.json');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// ------------------------------------------------------------------ the outside addresses each page may use
const SUPABASE = 'https://hnzcwfvxpfsyjpbebevp.supabase.co';
/** The only outside script a page may load, and only while its own HTML has the tag: once the page uses the copy in vendor/, this drops out by itself. */
const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js';
const LA_COUNTY = 'https://public.gis.lacounty.gov'; // address locator, assessor parcels, building outlines
const PHOTON = 'https://photon.komoot.io'; // address suggestions outside LA County
const HUD_RENTS = 'https://services.arcgis.com/VTyQ9soqVukalItT/'; // HUD fair market rents by ZIP code (estimator only)
const LA_CITY = 'https://data.lacity.org'; // City of Los Angeles building permits (estimator only)
const NAIP_PICTURE = 'https://imagery.nationalmap.gov'; // the aerial picture (an <img>; also fetched as a fallback)

/** The county and state parcel services the estimator may ask (core/providers/parcel-registry.js skips those with a caveat).
 *  Shared arcgis.com hosts are narrowed to the publishing organisation's folder. */
export function parcelSources() {
  const out = PARCEL_SERVICES.filter((s) => !s.caveat).map((s) => {
    const u = new URL(s.url);
    return u.hostname.endsWith('.arcgis.com') ? `${u.origin}/${u.pathname.split('/')[1]}/` : u.origin;
  });
  return [...new Set(out)].sort();
}
/** Everything an address scan can ask: the estimator, and "Add a property" in the Host Console. */
const scanSources = () => [...new Set([
  LA_COUNTY, PHOTON, NAIP_PICTURE,
  'https://nominatim.openstreetmap.org', 'https://overpass.private.coffee', // OpenStreetMap
  'https://caltrans-gis.dot.ca.gov', // bus and train stops in California
  'https://geo.fcc.gov', 'https://tigerweb.geo.census.gov', // which county a point is in
  'https://stac.overturemaps.org', 'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com', // building outlines, streets
  'https://planetarycomputer.microsoft.com', // the photo's pixels, for the yard reading
  ...parcelSources(),
])];

/** `match`: the vercel.json source pattern. Each address matches exactly one entry, so no page ever gets two policies. */
export const PAGES = [
  { id: 'home', file: 'index.html', match: '/(|index\\.html)', connect: () => [LA_COUNTY, PHOTON], form: true },
  { id: 'estimate', file: 'estimate/index.html', match: '/estimate/(|index\\.html)', connect: () => [SUPABASE, LA_CITY, HUD_RENTS, ...scanSources()], img: ['blob:', NAIP_PICTURE], form: true },
  { id: 'host', file: 'host/index.html', match: '/host/(|index\\.html)', connect: () => [SUPABASE, LA_CITY, HUD_RENTS, ...scanSources()], img: ['blob:', NAIP_PICTURE], form: true },
  { id: 'reset', file: 'host/reset/index.html', match: '/host/reset/(|index\\.html)', connect: () => [SUPABASE], form: true },
  { id: 'connected', file: 'host/connected/index.html', match: '/host/connected/(|index\\.html)', connect: () => [] },
];
/** Every other address: the "not found" page (shown at any unknown address), the old everyspace.html, and plain files. */
export const OTHER = { id: 'other', files: ['404.html', 'everyspace.html', 'booking/demo.html', 'booking/manage.html'], match: '/((?!(?:index\\.html|(?:estimate|host|host/reset|host/connected)/(?:index\\.html)?)?$).*)' };

/** Addresses that appear in the pages' code but are only links, credits or keyed services the browser never calls. Anything found in the
 *  code that is neither allowed above nor listed here is reported as unknown, so a new data source cannot be forgotten. */
const NOT_LOADED = new Set(['www.w3.org', 'citypretty.github.io', 'city-pretty-phi.vercel.app', 'milessilverman.github.io', 'www.milessilverman.com', 'overturemaps.org',
  'geocoding.geo.census.gov', // server-side only: it does not answer browsers (BROWSER_GEOCODERS leaves it out)
  'api.rentcast.io', 'solar.googleapis.com', // server-side only: they need a key (core/providers/browser.js leaves them out)
  'www.vrbo.com', // a link the owner may open
  'YOUR-PROJECT-REF.supabase.co', // placeholder in booking/api.js until the call booking server exists; give the booking pages their own policy entry then
  'developer.mozilla.org', // a link inside the text of the supabase-js library
]);

// ------------------------------------------------------------------ reading the pages
export const sha256 = (text) => `'sha256-${crypto.createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/** Inline <script> and <style> blocks, outside files, inline handlers and style="" attributes written in a page's HTML. */
export function readHtml(file) {
  const html = read(file).replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  const scripts = [], styles = [], external = [];
  let markup = '';
  let at = 0;
  // one pass, so a "<style" or "<script" written inside a script's text is not mistaken for a tag
  for (const m of html.matchAll(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
    markup += html.slice(at, m.index); at = m.index + m[0].length;
    const src = /\bsrc\s*=\s*"([^"]*)"/i.exec(m[2])?.[1];
    if (m[1].toLowerCase() === 'style') styles.push(m[3]); else if (src) external.push(src); else scripts.push(m[3]);
  }
  markup += html.slice(at);
  return { scripts, styles, external, handlers: markup.match(/<[^>]*\son[a-z]+\s*=/gi) ?? [], styleAttrs: (html.match(/\sstyle\s*=\s*["'`]/gi) ?? []).length };
}

/** Every same-site script a page can load, following import statements and import() calls. */
export function reachableScripts(file) {
  const seen = new Set(); const missing = new Set();
  const imports = (text) => [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+\.js)['"]/g), ...text.matchAll(/['"](\.{1,2}\/core\/[^'"]+\.js)['"]/g)].map((m) => m[1]);
  const noComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
  const visit = (spec, from) => {
    const f = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    if (seen.has(f) || missing.has(f)) return;
    if (!fs.existsSync(path.join(ROOT, f))) { missing.add(f); return; } // the opt-in price tables are not published
    seen.add(f);
    for (const s of imports(noComments(read(f)))) visit(s, f);
  };
  const page = readHtml(file);
  for (const s of page.external) if (s.startsWith('.')) visit(s, file);
  for (const t of page.scripts) for (const s of imports(noComments(t))) visit(s, file);
  return { files: [...seen].sort(), missing: [...missing].sort(), noComments };
}

/** The name an address is compared by: its host, plus the publisher's folder on the shared arcgis.com hosts. */
const hostKey = (url) => { const m = /^https?:\/\/([^/]+)\/?([^/?]*)/.exec(url); return m[1].endsWith('.arcgis.com') ? `${m[1]}/${m[2]}` : m[1]; };

/** Hosts written in a page's code (comments left out) with the service-call shape: a query endpoint or an API address. */
export function hostsInCode(file) {
  const { files, noComments } = reachableScripts(file);
  const found = new Map();
  const note = (text, where) => { for (const m of text.matchAll(/\bhttps?:\/\/([A-Za-z0-9.-]+\.[a-z]{2,})([^\s'"`)]*)/g)) { const k = hostKey(m[0]); if (!found.has(k)) found.set(k, { where, sample: m[0] }); } };
  for (const f of files) if (!f.startsWith('core/data/')) note(noComments(read(f)), f); // core/data holds citations; the parcel list is read as data
  for (const t of readHtml(file).scripts) note(noComments(t), file);
  return found;
}
const callShaped = (url) => /\/(rest|api|arcgis|geocoder|search|resource|v1|tiles|catalog\.json|interpreter)\b/i.test(url);

/** Addresses in the code that look like a service call and are not in the page's policy. */
export function unknownHosts(p) {
  const allowed = new Set([...p.connect(), ...(p.img ?? [])].filter((s) => s.startsWith('https:')).map(hostKey));
  // the home page only uses the address box; the rest of the shared code is loaded but never called there (checked in the browser test)
  if (p.id === 'home') for (const s of [LA_CITY, HUD_RENTS, ...scanSources()]) allowed.add(hostKey(s));
  if (p.id === 'home') allowed.add(hostKey(SUPABASE));
  return [...hostsInCode(p.file)].filter(([h, v]) => !allowed.has(h) && !NOT_LOADED.has(h) && callShaped(v.sample)).map(([h, v]) => `${h} (${v.where})`);
}

// ------------------------------------------------------------------ the policies
/** @param {any} p an entry of PAGES or OTHER @param {string[]} [extraFiles] more HTML files whose inline blocks are allowed (tests only) */
export function policyFor(p, extraFiles = []) {
  const files = [...(p.files ?? [p.file]), ...extraFiles];
  const html = files.map(readHtml);
  const scripts = [...new Set(html.flatMap((h) => h.scripts.map(sha256)))], styles = [...new Set(html.flatMap((h) => h.styles.map(sha256)))];
  const page = p.id !== 'other';
  return [
    "default-src 'none'",
    `script-src ${[...(page ? ["'self'"] : []), ...(html.some((h) => h.external.includes(SUPABASE_JS)) ? [SUPABASE_JS] : []), ...scripts].join(' ')}`,
    "script-src-attr 'none'",
    // Three style lines. Browsers that know the -elem/-attr lines (all current ones) use those: style BLOCKS only by fingerprint, style="" allowed.
    // Older ones only read style-src, which ignores fingerprints on purpose: one fingerprint there would switch 'unsafe-inline' off.
    ...(page ? ["style-src 'self' 'unsafe-inline'"] : [`style-src ${styles.join(' ')}`]),
    ...(page ? [`style-src-elem ${["'self'", ...styles].join(' ')}`, "style-src-attr 'unsafe-inline'"] : []),
    `img-src ${["'self'", 'data:', ...(p.img ?? [])].join(' ')}`,
    ...(page ? [`connect-src ${["'self'", ...p.connect()].join(' ')}`] : []),
    `form-action ${p.form ? "'self'" : "'none'"}`,
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** false: browsers only report what the policy would refuse. true: they refuse it. After changing this, run --write. */
export const ENFORCE = false;
const NAMES = ['Content-Security-Policy-Report-Only', 'Content-Security-Policy'];
export const cspName = (enforce = ENFORCE) => NAMES[Number(enforce)];
/** vercel.json with today's policies in it. Everything else in the file is kept as written by hand. */
export function withPolicies(config, enforce = ENFORCE) {
  const c = structuredClone(config);
  for (const p of [...PAGES, OTHER]) {
    let rule = c.headers.find((r) => r.source === p.match);
    if (!rule) c.headers.push(rule = { source: p.match, headers: [] });
    rule.headers = [...rule.headers.filter((h) => !NAMES.includes(h.key)), { key: cspName(enforce), value: policyFor(p) }];
  }
  const known = new Set([...PAGES, OTHER].map((p) => p.match));
  const stray = c.headers.filter((r) => !known.has(r.source) && r.headers.some((h) => NAMES.includes(h.key)));
  if (stray.length) throw new Error(`vercel.json has a policy this script does not know: ${stray.map((r) => r.source).join(', ')}`);
  return c;
}
export const loadConfig = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
export const isCurrent = (config = loadConfig()) => JSON.stringify(withPolicies(config)) === JSON.stringify(config);

// ------------------------------------------------------------------ applying vercel.json locally
/** Our patterns are plain text plus (regular expression) groups: text is matched exactly, and the whole address must match. No :names. */
export function compile(source) {
  let out = '', depth = 0;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (depth && c === '\\') { out += c + source[++i]; continue; }
    if (c === '(') depth++;
    if (!depth && /[:*+?{}]/.test(c)) throw new Error(`pattern not supported by this helper: ${source}`);
    out += depth ? c : c.replace(/[.^$|[\]\\]/g, '\\$&');
    if (c === ')') depth--;
  }
  return new RegExp(`^${out}$`);
}
/** The headers for one address. Throws when two rules set the same header: Vercel's docs do not say which would win. */
export function headersFor(pathname, config) {
  const out = {};
  for (const r of config.headers) if (compile(r.source).test(pathname)) for (const h of r.headers) {
    if (h.key.toLowerCase() in out) throw new Error(`${pathname}: ${h.key} is set by two rules`);
    out[h.key.toLowerCase()] = h.value;
  }
  return out;
}
export function redirectFor(pathname, config) {
  const r = config.redirects.find((x) => compile(x.source).test(pathname));
  return r ? { location: r.destination, status: r.statusCode ?? (r.permanent === false ? 307 : 308) } : null;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
/** The site as Vercel would serve it: files from the root of the repository, redirects and headers from vercel.json, 404.html for the rest. */
export function startServer({ port = 0, config = loadConfig() } = {}) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    let p; try { p = decodeURIComponent(u.pathname); } catch { res.writeHead(400); return res.end(); }
    for (const [k, v] of Object.entries(headersFor(p, config))) res.setHeader(k, v);
    const to = redirectFor(p, config);
    if (to) { res.writeHead(to.status, { location: to.location + u.search }); return res.end(); }
    let f = path.join(ROOT, p);
    if (f.startsWith(ROOT) && fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    const ok = f.startsWith(ROOT + path.sep) && fs.existsSync(f);
    if (!ok) f = path.join(ROOT, '404.html');
    res.writeHead(ok ? 200 : 404, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(f));
  });
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })); });
}

// ------------------------------------------------------------------ the live look
/** Open every page and list what the browser asked for, by kind. Outside addresses are recorded and answered "not here". */
async function live() {
  const { launchBrowser } = await import('../tests/support/browser.mjs');
  const { server, origin } = await startServer();
  const browser = await launchBrowser();
  try {
    const visits = ['/', '/estimate/', '/estimate/#address=200%20Sample%20Ave%2C%20Los%20Angeles%2C%20CA%2090066&lat=34.01&lng=-118.43&precision=rooftop&source=Photon',
      '/estimate/#address=100%20Example%20St%2C%20Dallas%2C%20TX%2075201&lat=32.78&lng=-96.8&precision=rooftop&source=Photon', '/host/', '/host/reset/', '/host/connected/', '/no-such-page', '/everyspace.html'];
    for (const v of visits) {
      const ctx = await browser.newContext(); const page = await ctx.newPage(); const seen = new Set();
      await ctx.route('**/*', (route) => { const r = route.request(); const url = r.url();
        if (url.startsWith(origin)) { seen.add(`${r.resourceType()} (this site)`); return route.continue(); }
        if (/^(data|blob):/.test(url)) { seen.add(`${r.resourceType()} ${url.split(':')[0]}:`); return route.continue(); }
        seen.add(`${r.resourceType()} ${new URL(url).origin}`);
        return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '{}' }); });
      await page.goto(origin + v, { waitUntil: 'load' }).catch(() => {});
      await page.waitForTimeout(v.includes('#') ? 9000 : 1500);
      console.log(`\nlive ${v.split('&')[0]}`); for (const s of [...seen].sort()) console.log(`  ${s}`);
      await ctx.close();
    }
  } finally { await browser.close(); server.close(); }
}

// ------------------------------------------------------------------ command line
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  let bad = 0;
  for (const p of [...PAGES, OTHER]) {
    for (const f of p.files ?? [p.file]) {
      const h = readHtml(f);
      console.log(`${f}: ${h.scripts.length} inline script(s), ${h.styles.length} inline style block(s), ${h.styleAttrs} style="" in the file, ${h.handlers.length} inline event handler(s), outside scripts: ${h.external.filter((s) => /^https?:/.test(s)).join(', ') || 'none'}`);
      if (h.handlers.length) { bad++; console.log(`  NOT ALLOWED by the policy: ${h.handlers.join(' ')}`); }
    }
    if (!p.connect) continue;
    const g = reachableScripts(p.file);
    console.log(`  ${g.files.length} script files; ${p.connect().length} outside data source(s) allowed; policy ${policyFor(p).length} characters`);
    const unknown = unknownHosts(p);
    if (unknown.length) { bad++; console.log(`  UNKNOWN address in the code (allow it in PAGES, or list it in NOT_LOADED): ${unknown.join(', ')}`); }
  }
  if (process.argv.includes('--write')) { fs.writeFileSync(CONFIG, `${JSON.stringify(withPolicies(loadConfig()), null, 2)}\n`); console.log('vercel.json: policies rewritten'); }
  else if (isCurrent()) console.log('vercel.json: up to date');
  else { bad++; console.log('vercel.json: OUT OF DATE. Run: node scripts/csp-inventory.mjs --write'); }
  if (process.argv.includes('--live')) await live();
  // While nothing is enforced, a build (--write) is not stopped by an address missing from the list. The plain check and `npm test` still fail.
  process.exitCode = bad && (ENFORCE || !process.argv.includes('--write')) ? 1 : 0;
}
