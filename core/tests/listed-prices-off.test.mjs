// Listed asking prices (Inside Airbnb aggregates) are OFF by default, need an explicit opt-in AND the aggregate file, and the file is not in the repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { switchOn, ON_BY_DEFAULT } from '../url-switches.js';
import { askingInputs, loadAskingLib } from '../asking-inputs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('the listed-prices switch is off by default and on only for the exact opt-in value', () => {
  assert.equal(ON_BY_DEFAULT.listed, false);
  assert.equal(switchOn('', 'listed'), false);
  assert.equal(switchOn('?address=x', 'listed'), false);
  assert.equal(switchOn('?listed=0', 'listed'), false);
  assert.equal(switchOn('?listed=insideairbnb', 'listed'), true);
});

test('the repository tree holds no aggregate data file, and git ignores its path', () => {
  // (a private-testing copy may exist in a local checkout: it is git-ignored, so only what git tracks is checked)
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  assert.doesNotMatch(tracked, /asking-prices-la\.js/);
  for (const f of tracked.split('\n').filter((x) => /^core\/(data|tests\/fixtures)\//.test(x))) {
    if (/asking-prices-fictional\.js$/.test(f)) continue; // the invented test fixture
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, f), 'utf8').slice(0, 6000), /ASKING_PRICES_LA\b/, `${f} must not hold the asking-price tables`);
  }
  assert.match(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /^core\/data\/asking-prices-la\.js$/m);
});

test('no aggregate file: loadAskingLib answers null (no throw) and nothing is matched', async () => {
  assert.equal(await loadAskingLib(), null);
  assert.equal(await loadAskingLib('./tests/fixtures/not-a-table.js'), null);
  assert.deepEqual(askingInputs({ attributes: {} }, {}, null), { asking: { short: {}, monthly: {} }, demand: {} });
});

test('the pages only read the aggregate file behind the opt-in switch', () => {
  const app = fs.readFileSync(path.join(ROOT, 'estimate/app.js'), 'utf8');
  assert.match(app, /if \(!\(listedPricesOn\(\) && feasibleOn\(\)\)/, 'the estimator gates its load on the switch');
  assert.match(app, /if \(!slot \|\| !listedPricesOn\(\)/, 'the card is gated on the switch');
  const host = fs.readFileSync(path.join(ROOT, 'host/index.html'), 'utf8');
  assert.match(host, /LISTED_PRICES \? \['..\/core\/asking-prices\.js', '..\/core\/data\/asking-prices-la\.js'\] : \[null, null\]/);
  const scan = fs.readFileSync(path.join(ROOT, 'estimate/quick-scan.js'), 'utf8');
  assert.match(scan, /if \(deps\.listedPrices === true\)/);
});
