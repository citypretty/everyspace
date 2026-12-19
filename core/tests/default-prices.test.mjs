// Every default price is labelled "Default assumption — not from local data" (never an estimate of the market), and docs/default-prices.md lists them all.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TYPICAL, DEFAULT_SOURCE, defaultPrice } from '../data/assumptions.js';

test('every default price carries the default-assumption label, never a market or sourced one', () => {
  assert.equal(DEFAULT_SOURCE, 'Default assumption — not from local data');
  const units = ['hour', 'day', 'night', 'week', 'month'];
  let n = 0;
  for (const k of Object.keys(TYPICAL)) for (const u of units) {
    const p = defaultPrice(k, u);
    if (!p) continue;
    n++;
    assert.equal(p.source, DEFAULT_SOURCE, `${k}/${u}`);
    assert.ok(p.confidence <= 0.2, `${k}/${u} confidence`);
  }
  assert.ok(n > 60);
});

test('docs/default-prices.md lists every option that has a default price, with its line in assumptions.js', () => {
  const doc = fs.readFileSync(new URL('../../docs/default-prices.md', import.meta.url), 'utf8');
  const src = fs.readFileSync(new URL('../data/assumptions.js', import.meta.url), 'utf8').split('\n');
  for (const k of Object.keys(TYPICAL)) {
    const line = src.findIndex((l, i) => i >= 27 && l.trim().startsWith(`${k}:`)) + 1;
    assert.match(doc, new RegExp(`\\| \`${k}\` \\| ${line} \\|`), `${k} at line ${line}`);
  }
});
