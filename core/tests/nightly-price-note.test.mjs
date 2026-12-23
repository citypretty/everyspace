import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultInputs } from '../revenue.js';

// A built-in nightly starting price is not data: the note next to it must say so in plain words.
const PLAIN = /No licensed local nightly-rate data is on file: this is a built-in starting number, not data/;

test('a built-in nightly price says plainly that it is not data', () => {
  for (const categoryKey of ['entire_home', 'private_room', 'adu', 'apartment_unit']) {
    const i = defaultInputs({ categoryKey, unit: 'night' }, null);
    if (i.priceCents.tag === 'unavailable') continue; // no built-in number, nothing to label
    assert.match(i.priceCents.note, PLAIN, categoryKey);
    assert.match(i.priceCents.note, /Enter your own rate/);
  }
});

test('the note appears on at least one nightly stay category', () => {
  const i = defaultInputs({ categoryKey: 'entire_home', unit: 'night' }, null);
  assert.notEqual(i.priceCents.tag, 'unavailable');
  assert.match(i.priceCents.note, PLAIN);
});

test('other prices keep their existing wording', () => {
  const i = defaultInputs({ categoryKey: 'pool', unit: 'hour' }, null);
  if (i.priceCents.tag !== 'unavailable') assert.doesNotMatch(i.priceCents.note, /nightly/);
});
