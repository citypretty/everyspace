import crypto from 'node:crypto';
// The owner's whole journey in the real Host Console, in a real browser, against the local backend
// (platform/scripts/local-backend.mjs: this repo's migrations in an in-memory Postgres, the repo's own function handlers).
// Made-up people, properties, platforms and guests only. Nothing leaves this computer: every outside request is answered
// from synthetic fixtures or refused, and the run fails if any request tries to reach the internet.
//
//   cd platform && npm install && cd .. && node tests/local-backend/owner-journey.mjs
//   JOURNEY_SHOTS=<folder> saves a screenshot per step. JOURNEY_ONLY=<step prefix> stops after that step.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../support/browser.mjs';
import { startLocalBackend } from '../../platform/scripts/local-backend.mjs';
import { WORLD } from './world.mjs';
import { mockPhoto, PHOTO_REQUEST } from '../support/add-property-map.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.env.JOURNEY_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const PORT = Number(process.env.JOURNEY_PORT || 9982);

// Test-only credentials for the local stand-in, new for every run. They exist only inside this process's in-memory database,
// and are written to a gitignored file (platform/.local-backend/journey-seed.local.json) for anyone debugging a run.
const OWNER = { name: 'Fictional Owner', email: 'owner.journey@example.test', password: `jp-${crypto.randomBytes(6).toString('hex')}`, newPassword: `jp-${crypto.randomBytes(6).toString('hex')}` };
{ const dir = path.join(ROOT, 'platform/.local-backend'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'journey-seed.local.json'), `${JSON.stringify({ note: 'local test backend only; regenerated each run', ...OWNER }, null, 2)}\n`); }

const results = []; // { step, ok, note }
const record = (step, ok, note = '') => { results.push({ step, ok, note }); console.log(`${ok ? 'PASS' : 'FAIL'} ${step}${note ? ` — ${note}` : ''}`); };
async function step(name, fn) {
  try { const note = await fn(); record(name, true, typeof note === 'string' ? note : ''); return true; } catch (e) { record(name, false, String(e.message ?? e).split('\n')[0]); if (SHOTS && page) await page.screenshot({ path: path.join(SHOTS, `FAIL-${slug(name)}.png`), fullPage: true }).catch(() => {}); return false; }
}
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 70);
const shot = async (name) => { if (!SHOTS) return; await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const be = await startLocalBackend({ port: PORT, schema: process.env.JOURNEY_SCHEMA || 'full', confirmEmail: 'required', quiet: true });
const B = be.url;
const sql = async (s, params = []) => (await be.serviceQuery(s, params)).rows;
let current = WORLD.house; // the made-up property the county services describe right now
const external = [];

const browser = await launchBrowser();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const consoleErrors = [];
let page = await ctx.newPage();
page.setDefaultTimeout(15000);
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));
page.on('dialog', (d) => d.accept()); // "Remove …? This can't be undone." confirmations
const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
await ctx.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith(`${B}/`) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
  const d = decodeURIComponent(url);
  if (/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js/.test(url)) return route.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(path.join(ROOT, 'platform/node_modules/@supabase/supabase-js/dist/umd/supabase.js')) });
  if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  if (PHOTO_REQUEST.test(url)) return mockPhoto(route);
  if (d.includes('CAMS_Locator')) return route.fulfill(json(current.files[0]));
  if (d.includes('LACounty_Parcel')) return route.fulfill(json(current.files[1]));
  if (d.includes('LARIAC')) return route.fulfill(json(current.files[2]));
  external.push(url);
  return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }); // "not here": the scan carries on without it
});

const outbox = async () => (await fetch(`${B}/__local/outbox`)).json();
const host = (qs = '') => `${B}/host/?backend=local${qs}`;

const setCurrent = (w) => { current = w; };
async function done() {
  await browser.close(); await be.close();
  const outsideOk = external.every((u) => !/supabase\.co/.test(u));
  record('no request reached the hosted backend', outsideOk, outsideOk ? '' : external.filter((u) => /supabase\.co/.test(u)).join(' '));
  console.log(`\noutside requests answered "not here" (${external.length}): ${[...new Set(external.map((u) => new URL(u).host))].join(', ') || 'none'}`);
  console.log(`console errors (${consoleErrors.length}):\n  ${[...new Set(consoleErrors)].slice(0, 20).join('\n  ')}`);
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length} of ${results.length} steps passed`);
  if (process.env.JOURNEY_JSON) fs.writeFileSync(process.env.JOURNEY_JSON, JSON.stringify({ results, external, consoleErrors }, null, 2));
  process.exitCode = bad.length ? 1 : 0;
}

// ================================================================== the journey
try {
  await import('./journey-steps.mjs').then((m) => m.run({ page, step, shot, expect, sql, outbox, host, OWNER, B, be, WORLD, setCurrent, ctx }));
} finally { await done(); }
