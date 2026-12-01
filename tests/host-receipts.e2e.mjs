// Host Console receipts panel e2e (host/receipts.js, mounted by tests/support/receipts.html with fake deps). Chromium via Playwright.
// The fake reader and the fake storage are functions in the test page; nothing here reaches a real service, and any outside request fails the run.
// Run: node tests/host-receipts.e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './support/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const PAGE = '/tests/support/receipts.html';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const png = (name) => ({ name, mimeType: 'image/png', buffer: PNG });

const browser = await launchBrowser();
const failures = []; let passed = 0;
async function scenario(name, fn, { viewport = { width: 1280, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await ctx.newPage(); page.setDefaultTimeout(10000);
  const rec = { external: [], consoleErrors: [], pageErrors: [] };
  page.on('console', (m) => { if (m.type() === 'error') rec.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => rec.pageErrors.push(String(e)));
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(`${ORIGIN}/`) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    rec.external.push(url); return route.abort('failed');
  });
  try {
    await fn(page, rec);
    assert.deepEqual(rec.consoleErrors, [], 'console errors'); assert.deepEqual(rec.pageErrors, [], 'uncaught page errors'); assert.deepEqual(rec.external, [], 'outside requests');
    passed++; console.log(`  ok   ${name}`);
  } catch (e) { failures.push(`${name}: ${e.stack ?? e}`); console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`); }
  finally { await ctx.close(); }
}
const open = async (page, qs = '') => {
  await page.goto(`${ORIGIN}${PAGE}${qs ? `?${qs}` : ''}`); await page.waitForFunction(() => window.__ready === true);
  await page.waitForFunction(() => ['ready', 'error'].includes(window.__store.info.list));
};
const R = (name) => `[data-rc=${name}]`;
const add = async (page, file = png('IMG_0042.png')) => { await page.setInputFiles(R('file'), file); };
/** A photo was chosen and the reader has answered (or was found to be off). */
const read = async (page, file) => { await add(page, file); await page.waitForFunction(() => window.__store.draft && !window.__store.draft.reading); };
const values = (page) => page.evaluate(() => Object.fromEntries(['vendor', 'date', 'total', 'tax', 'category', 'place'].map((k) => [k, document.querySelector(`[data-rc=${k}]`)?.value ?? null])));
const calls = (page) => page.evaluate(() => window.__calls);
const text = async (page, name) => (await page.locator(R(name)).innerText()).replace(/\s+/g, ' ').trim();
const save = async (page) => { await page.click(R('save')); await page.waitForFunction(() => !window.__store.draft); };
const tableRows = (page, name) => page.locator(`${R(name)} tbody tr, ${R(name)} tfoot tr`).evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
const listed = (page) => page.locator('.rc-item').evaluateAll((els) => els.map((li) => [li.querySelector('[data-rc=vendor]').textContent, li.querySelector('.rc-meta').textContent, li.querySelector('[data-rc=amount]').textContent, li.dataset.state]));
const GOOD_FIELDS = { vendor: 'Harbor Hardware & Supply', date: '2026-11-14', total: '70.00', tax: '6.07', category: 'repairs', place: 'p1' };

await scenario('starts with a button, how it works, a privacy line, and an empty year', async (page) => {
  await open(page);
  assert.equal(await page.locator(`${R('file')} + label`).innerText(), 'Add a receipt');
  assert.match(await text(page, 'privacy'), /^To read a receipt, Everyspace sends a smaller copy of the photo to Claude, a service made by Anthropic\. The photo and the details you save are kept in a private folder of your account that other hosts cannot open\.$/);
  assert.equal(await page.locator(R('form')).count(), 0);
  assert.equal(await text(page, 'empty'), 'No receipts for 2026 yet.');
  assert.equal(await page.locator(R('csv')).count(), 0, 'nothing to download yet');
  assert.deepEqual((await calls(page)).list, [{ folder: 'u-1', limit: 100, offset: 0 }], "the list is read from the host's own folder");
  const accept = (await page.locator(R('file')).getAttribute('accept')).split(',');
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', '.heic', '.heif']) assert.ok(accept.includes(type), type);
  assert.equal(await page.locator(R('file')).getAttribute('capture'), null, 'a phone offers the camera or a file');
  assert.equal(await page.locator(R('file')).getAttribute('multiple'), null, 'one receipt at a time');
});

await scenario('add a receipt: the suggestion fills every field; only a shrunk JPEG without the file name goes to the reader', async (page) => {
  await open(page);
  await read(page);
  assert.deepEqual(await values(page), GOOD_FIELDS);
  assert.equal(await text(page, 'badge'), 'Suggested from the photo');
  assert.match(await text(page, 'why'), /These details were read from the photo\. Change anything that is not right\./);
  assert.equal(await page.locator(R('checked')).isVisible(), false, 'a sure read asks for no tick');
  assert.match(await text(page, 'hint-category'), /^Fixing something that broke.*Suggested from the photo: you or your accountant decide\.$/);
  const c = await calls(page);
  assert.equal(c.read.length, 1);
  assert.deepEqual(c.read[0].keys, ['data', 'media_type']); assert.equal(c.read[0].media_type, 'image/jpeg'); assert.ok(c.read[0].bytes > 10);
  assert.ok(!JSON.stringify(c).includes('IMG_0042'), 'the file name never leaves');
  assert.match(await page.locator(R('photo')).getAttribute('src'), /^data:image\/jpeg;base64,/);
  assert.equal(await page.locator(R('photo')).getAttribute('alt'), 'The receipt you added');
  assert.deepEqual(c.upload, [], 'nothing is stored until Save');
  assert.equal(await page.locator('.rc-bar').isVisible(), false, 'one receipt at a time: Add waits for this one');
});

await scenario('check this: an unsure read is marked, says why, and asks the host to tick that they checked', async (page) => {
  await open(page, 'reader=unsure');
  await read(page);
  assert.equal(await text(page, 'badge'), 'Check this');
  assert.equal(await page.locator(R('form')).getAttribute('data-state'), 'check');
  assert.match(await text(page, 'why'), /^The reader was not sure about this receipt\. Compare every detail with the photo before you save\.$/);
  assert.equal(await page.locator('.rc-tick').innerText(), 'I have checked these details against the receipt');
  assert.equal(await page.locator(R('checked')).isChecked(), false);
  assert.deepEqual(await values(page), { vendor: 'Shield Home Insurance', date: '2026-12-05', total: '1289.00', tax: '', category: 'insurance', place: 'p1' });
  // saved without the tick: it is kept, and still counted as one to check
  await save(page);
  assert.equal(await text(page, 'tocheck'), '1 receipt to check. Open each one and compare it with its photo.');
  assert.deepEqual(await page.locator(`.rc-item ${R('check')}`).allInnerTexts(), ['Check this']);
  assert.equal(JSON.parse((await calls(page)).upload[1].text).checked, false);
});

await scenario('check this: a read with no total and no date says so at each field, and cannot be saved until they are typed', async (page) => {
  await open(page, 'reader=nototal');
  await read(page);
  assert.equal(await text(page, 'badge'), 'Check this');
  assert.match(await text(page, 'why'), /The reader was not sure about this receipt\. The total could not be read\. The date could not be read\./);
  assert.equal(await text(page, 'hint-total'), 'Not read. Type it from the receipt.');
  assert.equal(await text(page, 'hint-date'), 'Not read. Type it from the receipt.');
  assert.deepEqual(await values(page), { vendor: 'ACME Appliance Repair', date: '', total: '', tax: '11.10', category: 'repairs', place: 'p1' });
  await page.click(R('save'));
  assert.equal(await text(page, 'form-error'), 'Add the total before saving.');
  await page.fill(R('total'), 'two eighty');
  await page.click(R('save'));
  assert.equal(await text(page, 'form-error'), 'The total should be a plain amount, like 70.00.');
  await page.fill(R('total'), '$281.10');
  assert.equal(await page.locator(R('hint-total')).isVisible(), false, 'the note goes once the host has typed the total');
  await page.click(R('save'));
  assert.equal(await text(page, 'form-error'), 'Add the date, so this receipt goes in the right year.');
  await page.fill(R('tax'), '300');
  await page.fill(R('date'), '2026-11-18');
  await page.click(R('save'));
  assert.equal(await text(page, 'form-error'), 'The tax is larger than the total. Check both.');
  assert.deepEqual((await calls(page)).upload, [], 'nothing was stored while the form was not right');
  await page.fill(R('tax'), '11.10');
  await page.check(R('checked'));
  await save(page);
  const rec = JSON.parse((await calls(page)).upload[1].text);
  assert.deepEqual([rec.total, rec.date, rec.tax, rec.checked, rec.read.total, rec.read.date, rec.read.confidence], [281.1, '2026-11-18', 11.1, true, null, null, 0.3]);
  assert.equal(await text(page, 'tocheck'), 'Nothing left to check.');
});

await scenario("the owner's edits always win: typed while the receipt is still being read, a field is never written over", async (page) => {
  await open(page, 'reader=slow');
  await add(page);
  await page.waitForSelector(R('form'));
  assert.equal(await text(page, 'badge'), 'Reading…');
  assert.match(await text(page, 'why'), /You can start typing; what you type is kept\./);
  await page.fill(R('vendor'), 'My own name for it');
  await page.fill(R('total'), '71.25');
  await page.evaluate(() => window.__release());
  await page.waitForFunction(() => !window.__store.draft.reading);
  assert.deepEqual(await values(page), { vendor: 'My own name for it', date: '2026-11-14', total: '71.25', tax: '6.07', category: 'repairs', place: 'p1' }, 'the reader fills only what the host left alone');
  await page.fill(R('tax'), '');
  await page.selectOption(R('category'), 'supplies');
  assert.match(await text(page, 'hint-category'), /^Things that get used up or replaced: soap, paper goods, linens, light bulbs\.$/, "the host's own category is not called a suggestion");
  await save(page);
  const rec = JSON.parse((await calls(page)).upload[1].text);
  assert.deepEqual([rec.vendor, rec.total, rec.tax, rec.category], ['My own name for it', 71.25, null, 'supplies']);
  assert.deepEqual([rec.read.vendor, rec.read.total, rec.read.tax, rec.read.category], ['Harbor Hardware & Supply', 70, 6.07, 'repairs'], 'what the reader said is kept beside it, unused');
});

await scenario("Save stores two files under the host's own folder: the JPEG, then the record", async (page) => {
  await open(page, 'places=two');
  await read(page);
  assert.equal((await values(page)).place, '', 'with more than one place none is assumed');
  await page.selectOption(R('place'), 'p2');
  await save(page);
  const up = (await calls(page)).upload;
  assert.deepEqual(up.map((u) => [u.path, u.contentType, u.upsert, u.blobType]), [['u-1/newreceipt1.jpg', 'image/jpeg', true, 'image/jpeg'], ['u-1/newreceipt1.json', 'application/json', true, 'application/json']]);
  assert.match(up[0].text, /^jpeg:ffd8:\d+$/, 'the photo really is a JPEG');
  assert.deepEqual(JSON.parse(up[1].text), { v: 1, id: 'newreceipt1', vendor: 'Harbor Hardware & Supply', date: '2026-11-14', total: 70, tax: 6.07, category: 'repairs', place_id: 'p2', place: 'Pool house', checked: false,
    read: { vendor: 'Harbor Hardware & Supply', date: '2026-11-14', total: 70, tax: 6.07, category: 'repairs', confidence: 0.93 }, added_at: '2026-12-01T12:00:00.000Z' });
  assert.equal(await text(page, 'status'), 'Receipt saved.');
  assert.equal(await page.locator(R('form')).count(), 0);
  assert.deepEqual(await listed(page), [['Harbor Hardware & Supply', 'Nov 14, 2026 · Repairs · Pool house', '$70.00', 'ok']]);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.rc), 'file', 'the focus goes back to Add a receipt');
});

await scenario('the list for a year: totals by category and by place, what is left to check, and other years', async (page) => {
  await open(page, 'seed=1&places=two');
  assert.equal(await text(page, 'summary'), '2026: 3 receipts, $840.00 in total.');
  assert.equal(await text(page, 'tocheck'), '1 receipt to check. Open each one and compare it with its photo.');
  assert.deepEqual(await tableRows(page, 'totals'), [['Cleaning and maintenance', '1', '$460.00'], ['Repairs', '1', '$70.00'], ['Supplies', '1', '$310.00'], ['All', '3', '$840.00']]);
  assert.deepEqual(await tableRows(page, 'places'), [['Maple House', '2', '$530.00'], ['Pool house', '1', '$310.00'], ['All', '3', '$840.00']]);
  assert.deepEqual((await listed(page)).map((r) => [r[0], r[2], r[3]]), [['Sparkle Cleaning Co.', '$460.00', 'ok'], ['=HYPERLINK("http://x.test","Harbor, Hardware")', '$70.00', 'ok'], ['Bulk Club Warehouse', '$310.00', 'check']], 'newest first');
  assert.equal(await text(page, 'skipped'), '1 saved receipt could not be read and is not shown.');
  assert.deepEqual(await page.locator(`${R('year')} option`).allInnerTexts(), ['2026', '2025']);
  await page.selectOption(R('year'), '2025');
  assert.equal(await text(page, 'summary'), '2025: 1 receipt, $206.85 in total.');
  assert.equal(await text(page, 'tocheck'), 'Nothing left to check.');
  assert.deepEqual(await tableRows(page, 'totals'), [['Utilities', '1', '$206.85'], ['All', '1', '$206.85']]);
  assert.equal(await page.locator(R('places')).count(), 0, 'no place table when no receipt has a place');
  const c = await calls(page);
  assert.deepEqual(c.download.sort(), ['u-1/aaaaaaaa01.json', 'u-1/aaaaaaaa02.json', 'u-1/aaaaaaaa03.json', 'u-1/aaaaaaaa04.json', 'u-1/bbbbbbbb01.json'], 'only records are read, never the photos or other files');
});

await scenario('download the year as a spreadsheet: one row a receipt, and a vendor that looks like a formula stays text', async (page) => {
  await open(page, 'seed=1&places=two');
  assert.equal(await page.locator(R('csv')).innerText(), 'Download the year as a spreadsheet (CSV)');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(R('csv'))]);
  assert.equal(dl.suggestedFilename(), 'everyspace-receipts-2026.csv');
  const body = fs.readFileSync(await dl.path(), 'utf8');
  assert.equal(body.charCodeAt(0), 0xfeff, 'marked so spreadsheet programs read accented names');
  assert.deepEqual(body.slice(1).split('\r\n'), [
    'Date,Vendor,Category,Total,Tax,Place,Needs a check,Photo file',
    '2026-11-08,Bulk Club Warehouse,Supplies,310.00,23.60,Pool house,yes,aaaaaaaa02.jpg',
    `2026-11-14,"'=HYPERLINK(""http://x.test"",""Harbor, Hardware"")",Repairs,70.00,6.07,Maple House,,aaaaaaaa04.jpg`,
    '2026-11-29,Sparkle Cleaning Co.,Cleaning and maintenance,460.00,,Maple House,,aaaaaaaa01.jpg',
    '',
  ]);
  await page.selectOption(R('year'), '2025');
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click(R('csv'))]);
  assert.equal(dl2.suggestedFilename(), 'everyspace-receipts-2025.csv');
  assert.match(fs.readFileSync(await dl2.path(), 'utf8'), /\r\n2025-12-01,City Water & Power,Utilities,206\.85,10\.05,,,aaaaaaaa03\.jpg\r\n$/);
});

await scenario('remove asks first; "Keep it" keeps it, "Yes, remove" removes both files', async (page) => {
  await open(page, 'seed=1&places=two');
  const item = page.locator('.rc-item[data-receipt=aaaaaaaa01]');
  assert.equal(await item.locator(R('remove')).getAttribute('aria-label'), 'Remove Sparkle Cleaning Co., Nov 29, 2026');
  await item.locator(R('remove')).click();
  assert.equal(await item.locator(R('confirm')).innerText(), 'Remove this receipt and its photo?');
  assert.deepEqual((await calls(page)).remove, [], 'nothing is removed on the first press');
  await item.locator(R('remove-no')).click();
  assert.equal(await item.locator(R('confirm')).count(), 0);
  assert.equal(await page.locator('.rc-item').count(), 3);
  await item.locator(R('remove')).click();
  await item.locator(R('remove-yes')).click();
  await page.waitForFunction(() => document.querySelectorAll('.rc-item').length === 2);
  assert.deepEqual((await calls(page)).remove, [['u-1/aaaaaaaa01.jpg', 'u-1/aaaaaaaa01.json']]);
  assert.equal(await text(page, 'status'), 'Receipt removed.');
  assert.equal(await text(page, 'summary'), '2026: 2 receipts, $380.00 in total.');
  assert.equal(await page.evaluate(() => window.__files.has('u-1/aaaaaaaa01.json') || window.__files.has('u-1/aaaaaaaa01.jpg')), false);
});

await scenario('a remove that fails leaves the receipt and says so', async (page) => {
  await open(page, 'seed=1&remove=fail');
  await page.locator(`.rc-item[data-receipt=aaaaaaaa01] ${R('remove')}`).click();
  await page.locator(`.rc-item[data-receipt=aaaaaaaa01] ${R('remove-yes')}`).click();
  await page.waitForFunction(() => /could not be removed/.test(document.querySelector('[data-rc=status]').textContent));
  assert.equal(await text(page, 'status'), 'The receipt could not be removed. Try again.');
  assert.equal(await page.locator('.rc-item').count(), 3);
});

await scenario('reader not switched on: said plainly; the host types every field and saves', async (page) => {
  await open(page, 'reader=off');
  await read(page);
  assert.equal(await text(page, 'why'), "The receipt reader isn't switched on yet. Type the details from the receipt yourself.");
  assert.equal(await page.locator(R('reader')).isVisible(), false, 'said once: in the form while a receipt is open');
  assert.equal(await text(page, 'badge'), 'Typed by you');
  assert.deepEqual(await values(page), { vendor: '', date: '', total: '', tax: '', category: '', place: 'p1' });
  assert.equal(await page.locator(R('checked')).isVisible(), false, 'nothing of a reader to check');
  await page.fill(R('vendor'), "Mike's Plumbing");
  await page.fill(R('date'), '2026-11-03');
  await page.fill(R('total'), '85');
  await page.selectOption(R('category'), 'repairs');
  await save(page);
  const up = (await calls(page)).upload;
  assert.deepEqual(up.map((u) => u.path), ['u-1/newreceipt1.jpg', 'u-1/newreceipt1.json']);
  const rec = JSON.parse(up[1].text);
  assert.deepEqual([rec.vendor, rec.date, rec.total, rec.tax, rec.category, rec.read, rec.checked], ["Mike's Plumbing", '2026-11-03', 85, null, 'repairs', null, false]);
  assert.deepEqual(await listed(page), [["Mike's Plumbing", 'Nov 3, 2026 · Repairs · Maple House', '$85.00', 'ok']]);
  assert.equal(await text(page, 'tocheck'), 'Nothing left to check.', 'a receipt the host typed needs no check');
  assert.equal(await text(page, 'reader'), "The receipt reader isn't switched on yet. Type the details from the receipt yourself.", 'once the form is closed the line stays above the list');
});

await scenario('a failed or crashing reader leaves the photo and the form, says so, and never an error page', async (page) => {
  for (const [mode, re] of [['error', /^The receipt reader is not available right now\. Type the details from the receipt yourself\.$/], ['throws', /^The receipt could not be read this time\. Type the details from the receipt yourself\.$/]]) {
    await open(page, `reader=${mode}`);
    await read(page);
    assert.match(await text(page, 'why'), re);
    assert.equal(await text(page, 'badge'), 'Typed by you');
    assert.equal(await page.locator(R('photo')).isVisible(), true);
    assert.equal(await page.locator(R('reader')).isVisible(), false, 'a reader that failed once is not called switched off');
  }
});

await scenario('a failing upload leaves the form filled and says so; pressing Save again finishes it', async (page) => {
  await open(page, 'upload=failonce');
  await read(page);
  await page.fill(R('vendor'), 'Harbor Hardware');
  await page.click(R('save'));
  await page.waitForFunction(() => document.querySelector('[data-rc=form-error]').textContent !== '');
  assert.equal(await text(page, 'form-error'), 'The receipt could not be saved. What you entered is still here. Check your connection and press Save again.');
  assert.deepEqual(await values(page), { ...GOOD_FIELDS, vendor: 'Harbor Hardware' });
  assert.equal(await page.locator(R('photo')).isVisible(), true);
  assert.equal(await page.locator('.rc-item').count(), 0, 'nothing is listed as saved');
  assert.equal(await page.locator(R('save')).isEnabled(), true);
  await save(page);
  assert.deepEqual((await calls(page)).upload.map((u) => u.path), ['u-1/newreceipt1.jpg', 'u-1/newreceipt1.jpg', 'u-1/newreceipt1.json'], 'the same receipt id is used again, so nothing is left behind twice');
  assert.deepEqual(await listed(page), [['Harbor Hardware', 'Nov 14, 2026 · Repairs · Maple House', '$70.00', 'ok']]);
});

await scenario('the photo went up but the record did not: Save again sends only the record; Cancel takes the photo back out', async (page) => {
  await open(page, 'upload=failrecord');
  await read(page);
  await page.click(R('save'));
  await page.waitForFunction(() => document.querySelector('[data-rc=form-error]').textContent !== '');
  await save(page);
  assert.deepEqual((await calls(page)).upload.map((u) => u.path), ['u-1/newreceipt1.jpg', 'u-1/newreceipt1.json', 'u-1/newreceipt1.json']);
  await open(page, 'upload=failrecord');
  await read(page);
  await page.click(R('save'));
  await page.waitForFunction(() => document.querySelector('[data-rc=form-error]').textContent !== '');
  await page.click(R('cancel'));
  await page.waitForFunction(() => window.__calls.remove.length === 1);
  assert.deepEqual((await calls(page)).remove, [['u-1/newreceipt1.jpg']], 'a photo with no record is not left in the folder');
  assert.equal(await page.locator(R('form')).count(), 0);
});

await scenario('cancel closes the form and stores nothing', async (page) => {
  await open(page);
  await read(page);
  await page.click(R('cancel'));
  assert.equal(await page.locator(R('form')).count(), 0);
  const c = await calls(page);
  assert.deepEqual([c.upload, c.remove], [[], []]);
  assert.equal(await page.locator('.rc-bar').isVisible(), true);
  await read(page);
  assert.deepEqual(await values(page), GOOD_FIELDS, 'the next receipt starts clean');
});

await scenario('markup in a vendor name is shown as text, in the form, in the list and after a reload; an unknown category is dropped', async (page) => {
  await open(page, 'reader=markup');
  await read(page);
  const v = await values(page);
  assert.equal(v.vendor, '<img src=x onerror=window.__x=1><b>Bold & Sons</b>');
  assert.equal(v.category, '', 'a category that is not on the list is not kept');
  await save(page);
  assert.equal((await listed(page))[0][0], '<img src=x onerror=window.__x=1><b>Bold & Sons</b>');
  assert.equal(await page.locator('.rc img[src=x], .rc-item b').count(), 0);
  assert.equal(await page.evaluate(() => window.__x), undefined);
  assert.ok(!(await calls(page)).upload[1].text.includes('claim it all'), 'nothing but the six fields is kept from the reader');
  assert.deepEqual(await tableRows(page, 'totals'), [['No category', '1', '$55.34'], ['All', '1', '$55.34']]);
  await page.locator(R('edit')).click();
  await page.waitForSelector(R('form'));
  assert.equal((await values(page)).vendor, '<img src=x onerror=window.__x=1><b>Bold & Sons</b>');
  assert.equal(await page.evaluate(() => window.__x), undefined);
});

await scenario('check a saved receipt later: its photo is fetched, the tick is saved, and only the record is written again', async (page) => {
  await open(page, 'seed=1&places=two');
  const item = page.locator('.rc-item[data-receipt=aaaaaaaa02]');
  assert.equal(await item.locator(R('edit')).innerText(), 'Check it');
  assert.equal(await item.locator(R('edit')).getAttribute('aria-label'), 'Check Bulk Club Warehouse, Nov 8, 2026');
  await item.locator(R('edit')).click();
  await page.waitForFunction(() => document.querySelector('[data-rc=photo]')?.src.startsWith('blob:'));
  assert.equal(await page.locator('.rc-title').innerText(), 'Change this receipt');
  assert.equal(await text(page, 'badge'), 'Check this');
  assert.deepEqual(await values(page), { vendor: 'Bulk Club Warehouse', date: '2026-11-08', total: '310.00', tax: '23.60', category: 'supplies', place: 'p2' });
  assert.ok((await calls(page)).download.includes('u-1/aaaaaaaa02.jpg'));
  await page.fill(R('total'), '319.00');
  await page.check(R('checked'));
  assert.equal(await page.locator(R('save')).innerText(), 'Save changes');
  await save(page);
  const up = (await calls(page)).upload;
  assert.deepEqual(up.map((u) => u.path), ['u-1/aaaaaaaa02.json'], 'the photo is not sent again');
  const rec = JSON.parse(up[0].text);
  assert.deepEqual([rec.total, rec.checked, rec.read.total, rec.place_id, rec.place], [319, true, 310, 'p2', 'Pool house']);
  assert.equal(await text(page, 'status'), 'Receipt updated.');
  assert.equal(await text(page, 'tocheck'), 'Nothing left to check.');
  assert.equal(await text(page, 'summary'), '2026: 3 receipts, $849.00 in total.');
  assert.equal(await page.locator('.rc-item[data-receipt=aaaaaaaa01]').locator(R('edit')).innerText(), 'Change');
});

await scenario('a date in another year moves the receipt to that year, and the list follows it', async (page) => {
  await open(page);
  await read(page);
  await page.fill(R('date'), '2025-12-30');
  await save(page);
  assert.equal(await page.locator(R('year')).inputValue(), '2025');
  assert.equal(await text(page, 'summary'), '2025: 1 receipt, $70.00 in total.');
  await page.selectOption(R('year'), '2026');
  assert.equal(await text(page, 'empty'), 'No receipts for 2026 yet.');
});

await scenario('saved receipts that cannot be loaded: said plainly, with a way to try again; adding still works', async (page) => {
  await open(page, 'seed=1&list=failonce');
  assert.match(await text(page, 'load-error'), /^Your saved receipts could not be loaded\. ?Try again$/);
  assert.equal(await page.locator('.rc-item').count(), 0);
  assert.equal(await page.locator('.rc-bar').isVisible(), true);
  await page.click(R('retry'));
  await page.waitForFunction(() => document.querySelectorAll('.rc-item').length === 3);
  assert.equal(await page.locator(R('load-error')).count(), 0);
});

await scenario('more receipts than one page of the folder listing are all loaded', async (page) => {
  await open(page);
  await page.evaluate(async () => {
    for (let i = 0; i < 130; i++) { const id = `many${String(i).padStart(6, '0')}`; window.__files.set(`u-1/${id}.json`, { type: 'application/json', text: JSON.stringify({ vendor: `Shop ${i}`, date: '2026-05-05', total: 1.1, category: 'supplies' }) }); }
    await window.__store.load();
  });
  await page.waitForFunction(() => document.querySelectorAll('.rc-item').length === 130);
  assert.deepEqual((await calls(page)).list.slice(-2), [{ folder: 'u-1', limit: 100, offset: 0 }, { folder: 'u-1', limit: 100, offset: 100 }]);
  assert.equal(await text(page, 'summary'), '2026: 130 receipts, $143.00 in total.');
});

await scenario('wrong file types and oversized files are refused with a reason, and nothing is sent', async (page) => {
  await open(page);
  await add(page, { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') });
  await page.waitForFunction(() => /notes\.pdf/.test(document.querySelector('[data-rc=status]').textContent));
  assert.equal(await text(page, 'status'), 'notes.pdf: use a JPEG, PNG or WebP photo');
  assert.equal(await page.locator(R('form')).count(), 0);
  await add(page, { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') });
  await page.waitForFunction(() => /broken\.jpg/.test(document.querySelector('[data-rc=status]').textContent));
  assert.equal(await text(page, 'status'), 'broken.jpg: use a JPEG, PNG or WebP photo');
  await add(page, { name: 'huge.png', mimeType: 'image/png', buffer: Buffer.alloc(20 * 1024 * 1024 + 1) });
  await page.waitForFunction(() => /huge\.png/.test(document.querySelector('[data-rc=status]').textContent));
  assert.equal(await text(page, 'status'), 'huge.png: larger than 20 MB');
  assert.deepEqual((await calls(page)).read, []);
  await read(page);
  assert.equal(await text(page, 'status'), '', 'the refusal is cleared once a photo is taken');
});

await scenario('HEIC is accepted where the browser can decode it (the reader and the folder get a JPEG), and refused where it cannot', async (page) => {
  await page.addInitScript(() => {
    const decode = window.createImageBitmap.bind(window);
    window.__heifDecodes = [];
    window.createImageBitmap = (blob) => {
      if (['image/heic', 'image/heif'].includes(blob.type) && blob.size > 20) { window.__heifDecodes.push(blob.type); return decode(blob.slice(0, blob.size, 'image/png')); }
      return decode(blob);
    };
  });
  await open(page);
  await add(page, { name: 'broken.heic', mimeType: 'image/heic', buffer: Buffer.from('unreadable') });
  await page.waitForFunction(() => /broken\.heic/.test(document.querySelector('[data-rc=status]').textContent));
  assert.equal(await text(page, 'status'), 'broken.heic: use a JPEG, PNG or WebP photo');
  assert.equal(await page.locator(R('form')).count(), 0);
  await read(page, { ...png('IMG_7001.heic'), mimeType: 'image/heic' });
  assert.deepEqual(await page.evaluate(() => window.__heifDecodes), ['image/heic']);
  assert.equal((await calls(page)).read[0].media_type, 'image/jpeg');
  await save(page);
  assert.deepEqual((await calls(page)).upload.map((u) => [u.path, u.contentType]), [['u-1/newreceipt1.jpg', 'image/jpeg'], ['u-1/newreceipt1.json', 'application/json']]);
});

await scenario('no place yet: the place choice is not shown and the receipt saves without one', async (page) => {
  await open(page, 'places=none');
  await read(page);
  assert.equal(await page.locator(R('place')).isVisible(), false);
  await save(page);
  const rec = JSON.parse((await calls(page)).upload[1].text);
  assert.deepEqual([rec.place_id, rec.place], [null, '']);
  assert.equal(await page.locator(R('places')).count(), 0);
});

await scenario('plain words: nothing in the panel reads as tax advice, and there are no exclamation marks', async (page) => {
  const seen = [];
  for (const qs of ['seed=1&places=two', 'reader=unsure', 'reader=nototal', 'reader=off', 'reader=error']) {
    await open(page, qs);
    await read(page);
    seen.push(await page.locator('.rc').innerText());
    seen.push(...await page.locator(`${R('category')} option`).allInnerTexts());
    for (const id of await page.locator(`${R('category')} option`).evaluateAll((os) => os.map((o) => o.value).filter(Boolean))) { await page.selectOption(R('category'), id); seen.push(await text(page, 'hint-category')); }
  }
  const all = seen.join('\n');
  assert.doesNotMatch(all, /!/, 'no exclamation marks');
  assert.doesNotMatch(all, /deduct|write[- ]?off|tax[- ]?(free|saving|return|advice|break)|you (can|may|should|must) claim|claim (it|this|them)|\bIRS\b|Schedule E|file (your|a) return|audit|\bOCR\b|JSON|upload|bucket|\bAI\b/i);
  assert.match(all, /you or your accountant decide/);
});

await scenario('keyboard only: add, correct, save, then remove, without a pointer', async (page) => {
  await open(page, 'reader=unsure');
  await page.locator(R('file')).focus();
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.rc-pick')).outlineStyle !== 'none'), true, 'the Add button shows where the focus is');
  await read(page);
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'rc-title', 'the focus moves to the new form');
  await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement?.dataset.rc), 'vendor');
  await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement?.dataset.rc), 'date');
  await page.locator(R('total')).focus();
  await page.keyboard.press('Control+a'); await page.keyboard.type('1309');
  await page.locator(R('category')).focus(); await page.keyboard.press('ArrowDown');
  await page.locator(R('checked')).focus(); await page.keyboard.press('Space');
  assert.equal(await page.locator(R('checked')).isChecked(), true);
  await page.locator(R('vendor')).focus(); await page.keyboard.press('Enter'); // Enter in a field saves
  await page.waitForFunction(() => !window.__store.draft);
  const rec = JSON.parse((await calls(page)).upload[1].text);
  assert.deepEqual([rec.total, rec.checked], [1309, true]);
  assert.ok(['insurance', 'legal_professional'].includes(rec.category), 'the category is whatever the arrow key left chosen');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.rc), 'file');
  await page.locator(R('remove')).focus(); await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.rc), 'remove-no', 'the safe answer has the focus');
  await page.keyboard.press('Shift+Tab'); assert.equal(await page.evaluate(() => document.activeElement?.dataset.rc), 'remove-yes');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.rc-item').length === 0);
  assert.deepEqual((await calls(page)).remove, [['u-1/newreceipt1.jpg', 'u-1/newreceipt1.json']]);
});

await scenario('every field has a label, and messages are announced', async (page) => {
  await open(page, 'reader=nototal&seed=1');
  await read(page);
  const unlabelled = await page.evaluate(() => [...document.querySelectorAll('.rc input, .rc select')].filter((el) => !(el.labels?.length) && !el.getAttribute('aria-label')).map((el) => el.dataset.rc));
  assert.deepEqual(unlabelled, []);
  assert.equal(await page.locator(R('status')).getAttribute('role'), 'status');
  assert.equal(await page.locator(R('form-error')).getAttribute('role'), 'alert');
  assert.equal(await page.locator(R('total')).getAttribute('aria-describedby'), await page.locator(R('hint-total')).getAttribute('id'));
  assert.equal(await page.locator(R('form')).getAttribute('aria-labelledby'), await page.locator('.rc-title').getAttribute('id'));
  assert.equal(await page.locator(`${R('totals')} caption`).innerText(), 'Totals by category, 2026');
});

for (const width of [320, 390]) {
  await scenario(`${width} px wide: no sideways scroll and 44 px tap targets, with the form open and with the list`, async (page) => {
    const measure = () => page.evaluate(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      small: [...document.querySelectorAll('.rc button, .rc select, .rc input:not(.rc-file):not([type=checkbox]), .rc .rc-pick, .rc .rc-tick')].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height < 43.5).map((e) => e.dataset.rc || e.className),
      wide: [...document.querySelectorAll('.rc *')].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).map((e) => e.dataset.rc || e.className) }));
    await open(page, 'seed=1&places=two&reader=nototal');
    let m = await measure();
    assert.ok(m.over <= 0, `the list scrolls sideways by ${m.over}`); assert.deepEqual(m.small, []); assert.deepEqual(m.wide, []);
    await page.locator(`.rc-item[data-receipt=aaaaaaaa04] ${R('remove')}`).click(); // the confirm row, on the longest vendor name
    m = await measure();
    assert.ok(m.over <= 0, `the confirm row scrolls sideways by ${m.over}`); assert.deepEqual(m.small, []); assert.deepEqual(m.wide, []);
    await read(page);
    await page.click(R('save')); // shows the longest message too
    m = await measure();
    assert.ok(m.over <= 0, `the form scrolls sideways by ${m.over}`); assert.deepEqual(m.small, []); assert.deepEqual(m.wide, []);
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/receipts-${width}.png`, fullPage: true }); // for a person to look at; never asserted on
  }, { viewport: { width, height: 800 } });
}

if (process.env.SHOT_DIR) {
  await scenario('(pictures for a person to look at)', async (page) => {
    await open(page, 'seed=1&places=two&reader=unsure');
    await page.screenshot({ path: `${process.env.SHOT_DIR}/receipts-list.png`, fullPage: true });
    await read(page);
    await page.screenshot({ path: `${process.env.SHOT_DIR}/receipts-form.png`, fullPage: true });
  });
}

await browser.close(); server.close();
console.log(`\n${passed} scenario(s) passed, ${failures.length} failure(s)`);
if (failures.length) { console.error(failures.join('\n\n')); process.exit(1); }
