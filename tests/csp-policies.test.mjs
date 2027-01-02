// vercel.json must hold today's policies: fails when a page's inline script or style, or an outside address, changed without
// `npm run build:headers`. Quick and without a browser, so it is part of `npm test`. The browser checks are in csp.e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { OTHER, PAGES, ROOT, cspName, isCurrent, loadConfig, unknownHosts } from '../scripts/csp-inventory.mjs';

const config = loadConfig();

test('vercel.json matches the pages (if not: npm run build:headers)', () => assert.ok(isCurrent(config)));

test('a changed fingerprint is noticed', () => {
  const stale = structuredClone(config);
  const h = stale.headers.find((r) => r.source === PAGES[0].match).headers.find((x) => x.key === cspName());
  h.value = h.value.replace(/'sha256-./, "'sha256-_");
  assert.equal(isCurrent(stale), false);
});

test('every published page has its place in the policy list', () => {
  const pages = execFileSync('git', ['ls-files', '*.html'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => f && !f.startsWith('tests/'));
  assert.deepEqual(pages.sort(), [...PAGES.map((p) => p.file), ...OTHER.files].sort());
});

test('every service address in the code is allowed or listed as not loaded', () => {
  for (const p of PAGES) assert.deepEqual(unknownHosts(p), [], p.file);
});

test('every Vercel build rewrites the policies', () => assert.equal(config.buildCommand, 'npm run build:headers'));
