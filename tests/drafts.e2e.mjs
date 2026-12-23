// Checks the unpublished pages in drafts/. No browser and no dependencies: node tests/drafts.e2e.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'drafts');
const pages = fs.readdirSync(dir).filter((f) => f.endsWith('.html')).sort();

test('all seven drafts are there', () => {
  assert.deepEqual(pages, ['contact.html', 'data-credits.html', 'examples.html', 'help.html', 'how-estimates-work.html', 'privacy.html', 'terms.html']);
});

for (const file of pages) {
  test(file, () => {
    const html = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.match(html, /DRAFT, not published/, 'banner');
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.equal(html.match(/<h1[\s>]/g)?.length, 1, 'one h1');
    assert.doesNotMatch(html, /<(script|iframe|form|img)\b/i, 'no script, frame, form or image');
    // Anything the browser loads by itself must be local. <a> links to sources are not requests.
    for (const [tag] of html.matchAll(/<(?!a[\s>])[a-z][^>]*\s(href|src|action)="(https?:)?\/\/[^>]*>/gi)) assert.fail(`external request: ${tag}`);
    for (const [, url] of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
      if (/^(https:|mailto:|data:)/.test(url)) continue;
      const [rel, hash] = url.split('#');
      let target = rel ? path.resolve(dir, rel) : path.join(dir, file);
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
      assert.ok(fs.existsSync(target), `broken link: ${url}`);
      if (hash) assert.match(fs.readFileSync(target, 'utf8'), new RegExp(`id="${hash}"`), `missing anchor: ${url}`);
    }
  });
}

test('drafts.css loads nothing from outside', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'drafts.css'), 'utf8'), /@import|url\(/);
});

test('privacy says what the team can see, and no live page links to a draft', () => {
  assert.ok(fs.readFileSync(path.join(dir, 'privacy.html'), 'utf8').includes('The EverySpace team can see your account email, the places and photos you add, and usage numbers.'));
  for (const f of ['index.html', 'estimate/index.html', 'host/index.html']) assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /drafts\//, f);
});
