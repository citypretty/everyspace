// estimate/index.html lists a <link rel="modulepreload"> for every module estimate/app.js imports statically (directly or
// through other modules), so the browser fetches the whole graph at once instead of one level at a time. This test keeps
// that list equal to the real import graph: add or remove a static import and it tells you to update the page.
// Dynamic import() calls are not preloaded on purpose (they are loaded only when needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PAGE = path.join(ROOT, 'estimate/index.html');
const STATIC_IMPORT = /^\s*(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|^\s*import\s*['"](\.[^'"]+)['"]/gm;

function staticGraph(entry) {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(STATIC_IMPORT)) walk(path.normalize(path.join(path.dirname(file), m[1] ?? m[2])));
  };
  walk(entry);
  return seen;
}

test('estimate/index.html preloads exactly the modules estimate/app.js imports statically', () => {
  const html = fs.readFileSync(PAGE, 'utf8');
  const listed = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => path.normalize(path.join(path.dirname(PAGE), m[1])));
  const needed = staticGraph(path.join(ROOT, 'estimate/app.js'));
  needed.delete(path.join(ROOT, 'estimate/app.js')); // the page's own <script type="module"> already fetches it
  assert.equal(new Set(listed).size, listed.length, 'a module is listed twice');
  const missing = [...needed].filter((f) => !listed.includes(f)).map((f) => path.relative(ROOT, f));
  const extra = listed.filter((f) => !needed.has(f)).map((f) => path.relative(ROOT, f));
  assert.deepEqual({ missing, extra }, { missing: [], extra: [] }, 'update the modulepreload list in estimate/index.html');
});
