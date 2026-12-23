// Speed benchmark: one command, repeatable, no dependencies beyond the Playwright the tests already use.
//
// (Where Playwright is not installed in the project, set NODE_PATH to a folder that has it.)
//   node scripts/bench.mjs                  all pages, phone (4x CPU, slow 4G) and desktop, 5 runs each; writes /tmp/es-speed-out/
//   node scripts/bench.mjs --baseline       same, and writes docs/speed-baseline.json and the table in docs/speed.md
//   node scripts/bench.mjs --profiles=phone-3g --only=home,host-in --runs=3
//   node scripts/bench.mjs --root=/tmp/es-speed-try     measure a changed copy of the site (what a fix would gain)
//
// The local server imitates GitHub Pages (HTTP/2, gzip, cache-control: max-age=600) on port 4215 (BENCH_PORT) with a
// throwaway self-signed certificate. NOTHING leaves this computer: every other host is mocked, with a modelled delay (see
// mockDelay), and a request with no mock is aborted and listed in the report. The sign-in library is a stub, so its transfer
// time is modelled but its parse/run cost is not measured. Numbers compare versions; they are not field data.
import http2 from 'node:http2';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isIdentityRequest, IDENTITY_UNAVAILABLE } from '../tests/support/browser.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? dflt;
const ROOT = path.resolve(arg('root', REPO));
const RUNS = Number(arg('runs', 5));
const PORT = Number(process.env.BENCH_PORT ?? 4215);
const BASELINE = process.argv.includes('--baseline');
const TRACE = !process.argv.includes('--no-trace');

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
// Network presets are the ones Chrome DevTools applies (latency in ms, throughput in bytes per second).
const PROFILES = {
  phone: { label: 'Phone, slow 4G, 4x CPU', context: PHONE, cpu: 4, net: { latency: 562.5, down: 180000, up: 84375 } },
  desktop: { label: 'Desktop, unthrottled', context: { viewport: { width: 1280, height: 800 } }, cpu: 1, net: { latency: 40, down: 1250000, up: 625000 } },
  'phone-3g': { label: 'Phone, 3G, 4x CPU', context: PHONE, cpu: 4, net: { latency: 2000, down: 50000, up: 50000 } },
};
const profiles = arg('profiles', 'phone,desktop').split(',');

// ---------------------------------------------------------------- local server
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
let served = [];
const zipped = new Map();
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-speed-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-keyout', `${certDir}/k.pem`, '-out', `${certDir}/c.pem`], { stdio: 'ignore' });
const server = http2.createSecureServer({ key: fs.readFileSync(`${certDir}/k.pem`), cert: fs.readFileSync(`${certDir}/c.pem`), allowHTTP1: true }, (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'https://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { served.push({ path: p, raw: 0, gz: 0, status: 404 }); res.writeHead(404); return res.end(); }
  if (!zipped.has(file)) { const raw = fs.readFileSync(file); zipped.set(file, { raw, gz: zlib.gzipSync(raw, { level: 6 }) }); }
  const { raw, gz } = zipped.get(file);
  served.push({ path: p, raw: raw.length, gz: gz.length, status: 200 });
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'content-encoding': 'gzip', 'content-length': gz.length, 'cache-control': 'max-age=600' });
  res.end(gz);
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
fs.rmSync(certDir, { recursive: true, force: true });
const ORIGIN = `https://127.0.0.1:${PORT}`;

// ---------------------------------------------------------------- mocked third parties
const fixture = (dir, name) => JSON.parse(fs.readFileSync(path.join(REPO, 'core/tests/fixtures', dir, name), 'utf8'));
const ADDRESS = '4321 Example Ave, Los Angeles, CA 90099'; // synthetic
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' };

const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const DAY = 86400000;
const TABLES = {
  profiles: [{ id: 'u-1', full_name: 'Test Host' }],
  properties: [{ id: 'p1', title: 'Maple House', address: '1 Maple', city: 'LA', timezone: 'America/Los_Angeles', created_at: iso(now - 100 * DAY) }],
  spaces: ['private_room', 'pool', 'studio'].map((category, i) => ({ id: `s${i + 1}`, property_id: 'p1', parent_space_id: null, category, title: ['Guest room', 'Pool', 'Studio'][i], quantity: 1, created_at: iso(now - (90 - i) * DAY) })),
  channel_listings: [['l1', 's1', 'airbnb'], ['l2', 's1', 'vrbo'], ['l3', 's3', 'booking_com']].map(([id, space_id, channel]) => ({ id, space_id, channel, status: 'live', booking_mode: 'request', url: null, created_at: iso(now - 50 * DAY) })),
  calendar_imports: [{ id: 'i1', space_id: 's1', channel: 'airbnb', url: 'https://calendar.example/1.ics', last_synced_at: iso(now - 600000), last_status: 'ok', last_error: null, event_count: 2 }],
  calendar_feeds: [{ id: 'f1', space_id: 's1', for_channel: 'airbnb', token: 'feedtok1', last_fetched_at: iso(now - 1e6) }],
  reservations: Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, space_id: `s${1 + (i % 3)}`, channel: 'airbnb', kind: 'booking', status: 'confirmed', starts_at: iso(now + i * 2 * DAY), ends_at: iso(now + (i * 2 + 1) * DAY), all_day: true, guest_name: 'Guest', summary: null, payout_cents: 10000 })),
  booking_holds: [], booking_alerts: [], conflicts: [], earnings_ledger: [],
};
/** Stand-in for supabase-js; its queries go through fetch() so requests are counted and delayed. */
const supabaseStub = (signedIn) => `window.supabase={createClient(url,key){const session=${signedIn ? "{access_token:'mock',user:{id:'u-1',email:'host@example.test'}}" : 'null'};
const h={apikey:key};const q=(t)=>{const p=new URLSearchParams();let single=false;const b=new Proxy({},{get(_,k){
if(k==='then')return(res,rej)=>fetch(url+'/rest/v1/'+t+'?'+p,{headers:h}).then(r=>r.json()).then(rows=>({data:single?(rows[0]??null):rows,error:null})).then(res,rej);
return(c,v)=>{if(k==='maybeSingle'||k==='single')single=true;else if(k==='select')p.set('select',c);else if(k==='eq'||k==='gte'||k==='is')p.set(c,k+'.'+v);return b;};}});return b;};
return{from:q,rpc:async()=>({data:null,error:null}),functions:{invoke:async()=>({data:null,error:null})},storage:{from:()=>({createSignedUrls:async()=>({data:[],error:null})})},
auth:{getSession:async()=>({data:{session}}),signOut:async()=>{},onAuthStateChange(f){setTimeout(()=>f('INITIAL_SESSION',session),0);return{data:{subscription:{unsubscribe(){}}}};}}};}};`;
const SUPABASE_JS_GZIP = 29274; // size of the real @supabase/supabase-js@2.45.4 UMD file, gzip, from cdn.jsdelivr.net

/** What a mocked host answers: {body, type, status, serverMs (thinking time), wire (bytes to charge for transfer)}. */
function mock(url, signedIn) {
  const u = new URL(url);
  const dec = decodeURIComponent(url);
  const json = (body, serverMs, status = 200) => ({ status, type: 'application/json', body: JSON.stringify(body), serverMs });
  if (isIdentityRequest(url)) return { status: 200, type: 'application/json', body: IDENTITY_UNAVAILABLE, serverMs: 600 };
  if (u.hostname === 'cdn.jsdelivr.net' && u.pathname.includes('supabase-js')) return { status: 200, type: 'application/javascript', body: supabaseStub(signedIn), serverMs: 20, wire: SUPABASE_JS_GZIP };
  // A stored, unexpired session needs no sign-in request in supabase-js, so the stub makes none.
  if (u.hostname.endsWith('.supabase.co')) {
    const t = u.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1];
    return { ...json(TABLES[t] ?? [], 150), preflight: true };
  }
  if (u.hostname.includes('overpass')) return json(fixture('parcel', 'overpass-la.json'), 3000);
  if (u.hostname === 'public.gis.lacounty.gov') {
    if (dec.includes('CAMS_Locator') && dec.includes('maxLocations=20')) return json({}, 500);
    if (dec.includes('CAMS_Locator') && dec.includes('/suggest')) return json(fixture('providers', 'la-cams-suggest.json'), 300);
    if (dec.includes('CAMS_Locator')) return json(fixture('providers', 'synthetic-cams-sfr.json'), 500);
    if (dec.includes('LACounty_Parcel')) return json(fixture('providers', 'synthetic-assessor-sfr.json'), 700);
    if (dec.includes('LARIAC')) return json(fixture('providers', 'synthetic-lariac-sfr.json'), 900);
  }
  if (u.hostname === 'nominatim.openstreetmap.org') return json(fixture('parcel', 'nominatim-la.json'), 400);
  if (u.hostname === 'photon.komoot.io') return json({ features: [] }, 300);
  if (u.hostname === 'imagery.nationalmap.gov' && /export|exportImage/i.test(u.pathname)) return { status: 200, type: 'image/png', body: PIXEL, serverMs: 800, wire: 150000 };
  if (/(^|\.)(geo\.fcc\.gov|tigerweb\.geo\.census\.gov|stac\.overturemaps\.org|amazonaws\.com|imagery\.nationalmap\.gov|planetarycomputer\.microsoft\.com)$/.test(u.hostname)) return json({}, 300, 404);
  return null;
}
/** A new host costs DNS + TCP + TLS (3 round trips), every request one more, plus the server's time and the transfer. */
function mockDelay(net, a, url, hosts) {
  const host = new URL(url).host;
  const first = !hosts.has(host);
  hosts.add(host);
  return net.latency * (1 + (first ? 3 : 0) + (a.preflight ? 1 : 0)) + a.serverMs + ((a.wire ?? Buffer.byteLength(a.body)) / net.down) * 1000;
}

// ---------------------------------------------------------------- scenarios
const paintAfter = (page, fn, a) => page.evaluate(async ([src, x]) => {
  const t0 = performance.now();
  (0, eval)(src)(x);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return performance.now() - t0;
}, [String(fn), a]);
const SCENARIOS = {
  home: { name: 'Home', path: '/', ready: '#address', interact: (page) => paintAfter(page, () => { const i = document.getElementById('address'); i.focus(); i.value = '4321 Ex'; i.dispatchEvent(new Event('input', { bubbles: true })); }) },
  estimate: { name: 'Estimator, start screen', path: '/estimate/', ready: '#address[role="combobox"]', interact: (page) => paintAfter(page, () => { const i = document.getElementById('address'); i.focus(); i.value = '4321 Ex'; i.dispatchEvent(new Event('input', { bubbles: true })); }) },
  'estimate-flow': { name: 'Estimator, address lookup', path: '/estimate/', ready: '#address[role="combobox"]', flow: true },
  'host-out': { name: 'Host Console, signed out', path: '/host/index.html', ready: '#app input[type="email"]', interact: (page) => paintAfter(page, () => document.querySelector('#app input[type="email"]').focus()) },
  'host-in': { name: 'Host Console, signed in', path: '/host/index.html', ready: '#app .tabs', signedIn: true, interact: (page) => paintAfter(page, () => document.querySelector('button[data-tab="calendar"]').click()) },
};
const only = arg('only', Object.keys(SCENARIOS).join(',')).split(',');

/** Runs inside the page before anything else. */
function observers() {
  const m = (window.__m = { lcp: 0, fcp: 0, cls: 0, long: [], mapAt: 0, ready: 0, selector: null });
  const watch = (type, fn) => { try { new PerformanceObserver((l) => l.getEntries().forEach(fn)).observe({ type, buffered: true }); } catch { /* unsupported */ } };
  watch('largest-contentful-paint', (e) => { m.lcp = e.startTime; });
  watch('paint', (e) => { if (e.name === 'first-contentful-paint') m.fcp = e.startTime; });
  watch('layout-shift', (e) => { if (!e.hadRecentInput) m.cls += e.value; });
  watch('longtask', (e) => m.long.push([e.startTime, e.duration]));
  new MutationObserver(() => {
    if (!m.mapAt && document.querySelector('#lot-map:not([hidden]) svg')) m.mapAt = performance.now();
    if (!m.ready && window.__ready && document.querySelector(window.__ready)) m.ready = performance.now();
  }).observe(document, { subtree: true, childList: true, attributes: true });
}

/** Wait until nothing has been in flight for `quiet` ms. */
async function idle(page, inflight, quiet = 1500, max = 90000) {
  const end = Date.now() + max;
  let since = Date.now();
  while (Date.now() < end) {
    if (inflight.size) since = Date.now();
    else if (Date.now() - since >= quiet) return;
    await page.waitForTimeout(100);
  }
}
const overlapMs = (spans) => { let total = 0, to = 0; for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) { if (b > to) { total += b - Math.max(a, to); to = b; } } return total; };

async function run(browser, profile, sc, traced) {
  const ctx = await browser.newContext({ ...profile.context, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(90000);
  const requests = [], third = [], spans = [], unmocked = [], errors = [], hosts = new Set(), inflight = new Set();
  page.on('request', (r) => { if (!r.url().startsWith('data:')) { requests.push(`${r.method()} ${r.url()}`); inflight.add(r); } });
  page.on('requestfinished', (r) => inflight.delete(r));
  page.on('requestfailed', (r) => inflight.delete(r));
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.addInitScript(`window.__ready = ${JSON.stringify(sc.ready)};`);
  await page.addInitScript(observers);
  await ctx.route((u) => !u.href.startsWith(ORIGIN), async (route) => {
    const url = route.request().url();
    const a = mock(url, sc.signedIn);
    if (!a) { unmocked.push(url); return route.abort('failed'); }
    third.push({ host: new URL(url).host, url });
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, mockDelay(profile.net, a, url, hosts)));
    spans.push([t0, Date.now()]);
    await route.fulfill({ status: a.status, contentType: a.type, headers: CORS, body: a.body }).catch(() => {});
  });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: profile.net.latency, downloadThroughput: profile.net.down, uploadThroughput: profile.net.up });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  await cdp.send('Performance.enable');
  served = [];
  if (traced) await browser.startTracing(page, { categories: ['devtools.timeline', 'v8', 'v8.execute', 'blink', 'disabled-by-default-devtools.timeline'] });

  await page.goto(ORIGIN + sc.path, { waitUntil: 'load' });
  await page.locator(sc.ready).first().waitFor();
  await idle(page, inflight);
  const load = await page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0];
    const m = window.__m;
    return { fcp: m.fcp, lcp: m.lcp, dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd, ready: m.ready, cls: m.cls, longTasks: m.long.length, longest: Math.max(0, ...m.long.map((l) => l[1])), tbt: m.long.reduce((s, [t, d]) => s + (t >= m.fcp ? Math.max(0, d - 50) : 0), 0) };
  });
  load.ready = Math.max(load.ready, load.fcp); // in the DOM is not on screen
  const waterfall = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => [Math.round(e.startTime), Math.round(e.responseEnd), e.renderBlockingStatus === 'blocking' ? 'B' : '-', e.name]));
  const out = { ...load, thirdWaitMs: overlapMs(spans.slice()) };

  if (sc.flow) {
    // The address lookup, timed from the submit.
    served = []; requests.length = 0; third.length = 0; spans.length = 0;
    await page.locator(sc.ready).fill(ADDRESS);
    await page.evaluate(() => { window.__m.long.length = 0; document.getElementById('address-form').addEventListener('submit', () => { window.__t0 = performance.now(); }, { capture: true, once: true }); });
    await page.click('#address-submit');
    const since = () => page.evaluate(() => performance.now() - window.__t0);
    await page.locator('#facts .fact').first().waitFor();
    out.factsMs = await since();
    await page.waitForFunction(() => document.getElementById('progress').hidden && !document.querySelector('.fact[data-state="loading"]'));
    out.settledMs = await since();
    await idle(page, inflight);
    Object.assign(out, await page.evaluate(() => ({
      mapMs: window.__m.mapAt ? window.__m.mapAt - window.__t0 : null,
      longTasks: window.__m.long.length, longest: Math.max(0, ...window.__m.long.map((l) => l[1])), tbt: window.__m.long.reduce((s, l) => s + Math.max(0, l[1] - 50), 0),
    })));
    out.thirdWaitMs = overlapMs(spans.slice());
    out.interactMs = await paintAfter(page, () => document.getElementById('next-earn').click());
  }

  // Everything counted for this phase (page load, or the lookup for the flow scenario).
  const files = served.slice(), reqs = requests.slice(), others = third.slice();
  const seen = new Map();
  for (const r of reqs) seen.set(r, (seen.get(r) ?? 0) + 1);
  const bytes = {};
  for (const f of files) { const k = { '.html': 'html', '.js': 'js', '.css': 'css', '.svg': 'img', '.png': 'img' }[path.extname(f.path)] ?? 'other'; bytes[k] ??= { raw: 0, gz: 0, n: 0 }; bytes[k].raw += f.raw; bytes[k].gz += f.gz; bytes[k].n++; }
  Object.assign(out, {
    requests: reqs.length, localFiles: files.length, localRaw: files.reduce((s, f) => s + f.raw, 0), localGz: files.reduce((s, f) => s + f.gz, 0),
    thirdRequests: others.length, duplicates: [...seen.values()].reduce((s, n) => s + n - 1, 0),
  });
  for (const k of ['html', 'js', 'css', 'img']) { out[`${k}Raw`] = bytes[k]?.raw ?? 0; out[`${k}Gz`] = bytes[k]?.gz ?? 0; }

  if (!sc.flow) out.interactMs = await sc.interact(page);
  if (traced) out.trace = summarizeTrace(JSON.parse((await browser.stopTracing()).toString()));
  const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  await cdp.send('HeapProfiler.collectGarbage');
  const after = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  Object.assign(out, { heapMB: after.JSHeapUsedSize / 1048576, nodes: after.Nodes, scriptMs: metrics.ScriptDuration * 1000, styleLayoutMs: (metrics.LayoutDuration + metrics.RecalcStyleDuration) * 1000, taskMs: metrics.TaskDuration * 1000 });

  const detail = {
    files: files.map((f) => ({ path: f.path, raw: f.raw, gz: f.gz, status: f.status })).sort((a, b) => b.gz - a.gz),
    thirdHosts: [...new Set(others.map((t) => t.host))].map((h) => ({ host: h, requests: others.filter((t) => t.host === h).length })),
    duplicateUrls: [...seen].filter(([, n]) => n > 1).map(([u, n]) => `${n}x ${u.replace(ORIGIN, '').slice(0, 160)}`),
    unmocked: [...new Set(unmocked.map((u) => new URL(u).host))], errors,
    waterfall: waterfall.sort((a, b) => a[0] - b[0]).map(([a, b, k, u]) => `${a}-${b} ${k} ${u.replace(ORIGIN, '').slice(0, 100)}`),
  };
  await ctx.close();
  return { out, detail };
}

/** Main-thread time (ms, includes the CPU slow-down) spent in the named Chrome trace events. */
function summarizeTrace(trace) {
  const events = trace.traceEvents ?? trace;
  const main = new Set(events.filter((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map((e) => `${e.pid}:${e.tid}`));
  const want = { ParseHTML: 'parseHtml', EvaluateScript: 'evaluateScript', 'v8.evaluateModule': 'evaluateModule', 'v8.compile': 'compileScript', 'v8.compileModule': 'compileModule', ParseAuthorStyleSheet: 'parseCss', Layout: 'layout', UpdateLayoutTree: 'style' };
  const out = {};
  for (const e of events) if (e.ph === 'X' && want[e.name] && main.has(`${e.pid}:${e.tid}`)) out[want[e.name]] = (out[want[e.name]] ?? 0) + (e.dur ?? 0) / 1000;
  return out;
}

// ---------------------------------------------------------------- run everything, one browser at a time
const median = (xs) => { const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (k, v) => (v === null ? null : k === 'cls' ? Math.round(v * 1000) / 1000 : k === 'heapMB' ? Math.round(v * 10) / 10 : Math.round(v));
const { chromium } = createRequire(import.meta.url)('playwright');
const loadAvg = () => Math.round(os.loadavg()[0]);
const loads = [loadAvg()];
const report = { date: new Date().toISOString().slice(0, 10), commit: execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD']).toString().trim(), root: ROOT === REPO ? 'repository' : ROOT, runs: RUNS, profiles: {}, };
for (const pk of profiles) {
  const profile = PROFILES[pk];
  report.profiles[pk] = { label: profile.label, net: profile.net, cpu: profile.cpu, scenarios: {} };
  for (const sk of only) {
    const sc = SCENARIOS[sk];
    const browser = await chromium.launch();
    const results = [];
    let trace = null;
    for (let i = 0; i < RUNS; i++) results.push(await run(browser, profile, sc, false));
    if (TRACE) trace = (await run(browser, profile, sc, true)).out.trace; // separate run: tracing itself slows the page
    await browser.close();
    loads.push(loadAvg());
    const med = {};
    for (const k of Object.keys(results[0].out)) med[k] = round(k, median(results.map((r) => r.out[k])));
    if (trace) med.trace = Object.fromEntries(Object.entries(trace).map(([k, v]) => [k, Math.round(v)]));
    report.profiles[pk].scenarios[sk] = { name: sc.name, median: med, ...results[0].detail, unmocked: [...new Set(results.flatMap((r) => r.detail.unmocked))], errors: [...new Set(results.flatMap((r) => r.detail.errors))] };
    console.log(`${pk.padEnd(9)} ${sk.padEnd(14)} ready ${med.ready} ms, lcp ${med.lcp} ms, ${med.localFiles} files ${Math.round(med.localGz / 1024)} KB gz${sc.flow ? `, facts ${med.factsMs} ms, settled ${med.settledMs} ms` : ''}`);
  }
}
server.close();

// ---------------------------------------------------------------- markdown table
report.load = { cores: os.cpus().length, min: Math.min(...loads), max: Math.max(...loads) };
const kb = (b) => (b / 1024).toFixed(b < 10240 ? 1 : 0);
const sec = (ms) => (ms === null || ms === undefined ? 'n/a' : `${(ms / 1000).toFixed(ms < 995 ? 2 : 1)} s`);
const ROWS = [
  ['First paint (FCP)', (m) => sec(m.fcp)], ['Largest paint (LCP)', (m) => sec(m.lcp)], ['Main control visible', (m) => sec(m.ready)], ['Load event', (m) => sec(m.load)],
  ['Lookup: property facts shown', (m) => sec(m.factsMs)], ['Lookup: map drawn', (m) => sec(m.mapMs)], ['Lookup: everything settled', (m) => sec(m.settledMs)],
  ['Time with a third party pending', (m) => sec(m.thirdWaitMs)],
  ['Requests (of which third party)', (m) => `${m.requests} (${m.thirdRequests})`], ['Repeated requests', (m) => `${m.duplicates}`],
  ['HTML KB raw / gzip', (m) => `${kb(m.htmlRaw)} / ${kb(m.htmlGz)}`], ['JS KB raw / gzip', (m) => `${kb(m.jsRaw)} / ${kb(m.jsGz)}`], ['CSS KB raw / gzip', (m) => `${kb(m.cssRaw)} / ${kb(m.cssGz)}`], ['Image KB raw / gzip', (m) => `${kb(m.imgRaw)} / ${kb(m.imgGz)}`],
  ['Long tasks (longest)', (m) => `${m.longTasks} (${m.longest} ms)`], ['Total blocking time', (m) => `${m.tbt} ms`], ['Layout shift (CLS)', (m) => `${m.cls}`], ['Tap to next paint', (m) => `${m.interactMs} ms`],
  ['Script / style+layout time', (m) => `${m.scriptMs} / ${m.styleLayoutMs} ms`], ['JS heap after GC, DOM nodes', (m) => `${m.heapMB} MB, ${m.nodes}`],
  ['Parse HTML (trace)', (m) => `${m.trace?.parseHtml ?? 0} ms`], ['Compile + run scripts (trace)', (m) => `${(m.trace?.compileScript ?? 0) + (m.trace?.compileModule ?? 0)} + ${(m.trace?.evaluateScript ?? 0) + (m.trace?.evaluateModule ?? 0)} ms`],
];
let md = `Medians of ${RUNS} runs, commit ${report.commit}, ${report.date}. Rows from "First paint" to "Load event" are the page load; for the address lookup, requests, bytes, long tasks and blocking time cover the lookup only (script, heap and trace rows include the page load). Trace rows are from one extra traced run. Computer load average while measuring: ${report.load.min} to ${report.load.max} on ${report.load.cores} cores${report.load.max > report.load.cores ? ' (BUSY: times are inflated; bytes and request counts are not affected)' : ''}.\n`;
for (const p of Object.values(report.profiles)) {
  const list = Object.values(p.scenarios);
  md += `\n### ${p.label}\n\n| | ${list.map((s) => s.name).join(' | ')} |\n|---|${list.map(() => '---').join('|')}|\n`;
  for (const [label, f] of ROWS) md += `| ${label} | ${list.map((s) => f(s.median)).join(' | ')} |\n`;
}
const problems = Object.entries(report.profiles).flatMap(([p, v]) => Object.entries(v.scenarios).flatMap(([s, r]) => [...r.unmocked.map((h) => `${p}/${s}: no mock for ${h}`), ...r.errors.map((e) => `${p}/${s}: ${e}`)]));
if (problems.length) md += `\nProblems during the run:\n${problems.map((x) => `- ${x}`).join('\n')}\n`;

const outDir = '/tmp/es-speed-out';
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(`${outDir}/speed.json`, JSON.stringify(report, null, 1));
fs.writeFileSync(`${outDir}/speed.md`, md);
if (BASELINE && ROOT === REPO) {
  fs.writeFileSync(path.join(REPO, 'docs/speed-baseline.json'), `${JSON.stringify(report, null, 1)}\n`);
  const doc = path.join(REPO, 'docs/speed.md');
  const [START, END] = ['<!-- bench:start -->', '<!-- bench:end -->'];
  const cur = fs.existsSync(doc) ? fs.readFileSync(doc, 'utf8') : `# Speed\n\n${START}\n${END}\n`;
  fs.writeFileSync(doc, cur.replace(new RegExp(`${START}[\\s\\S]*${END}`), () => `${START}\n${md}${END}`));
}
console.log(`\n${problems.length ? `${problems.length} problem(s), see the report. ` : ''}written ${outDir}/speed.json and speed.md`);
process.exit(0);
