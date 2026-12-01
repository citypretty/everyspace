import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('the insurance notice says the same thing on the homepage, the estimator and the Host Console', () => {
  const fromFooter = (html) => /<p id="insurance-note">([^<]+)<\/p>/.exec(html)?.[1];
  const home = fromFooter(read('index.html')), estimator = fromFooter(read('estimate/index.html'));
  const consoleNote = /const INSURANCE_NOTE = "([^"]+)";/.exec(read('host/index.html'))?.[1];
  assert.ok(home && home.length > 200, 'the homepage has it');
  assert.equal(estimator, home);
  assert.equal(consoleNote, home);
  // what it must say, and must not: Everyspace insures nothing; protection is the booking site's own, under its terms; no promise about what any site covers
  assert.match(home, /^Everyspace does not provide insurance and is not a party to your bookings\./);
  assert.match(home, /that site's own programme, under that site's terms, and from your own insurance/);
  assert.match(home, /Everyspace does not cover damage, injury or loss\./);
  assert.doesNotMatch(home, /will (pay|cover)|is covered|covers you|guarantee|up to \$/i, 'it makes no promise about what any site pays');
});

test('the two AI features are told the same: Everyspace insures nothing and they must not describe what a site covers', () => {
  const assistant = read('platform/supabase/functions/_shared/assistant.ts'), optimizer = read('platform/supabase/functions/_shared/optimizer.ts');
  assert.match(assistant, /Everyspace does not provide insurance and is not a party to any booking/);
  assert.match(assistant, /never describe what a site's programme covers/);
  assert.match(optimizer, /Everyspace provides no insurance and is not a party to any booking/);
});
