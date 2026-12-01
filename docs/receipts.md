# Receipts: photograph, read, keep, add up

Written 2026-12-01. The page and the function are in the repository. **The function `receipt-read` is not deployed**, so on the live site the host types each receipt by hand until it is. Nothing on the live project was changed for this work (the storage bucket already existed).

This is bookkeeping. It is **not tax advice and not tax-return preparation**, and no wording in the page may say or suggest otherwise. The page says, under its heading: "For your own records and your accountant. Everyspace does not give tax advice or file returns."

## What a host sees
On the **Earnings** tab, under its own heading **Receipts**:
1. **Add a receipt.** On a phone this offers the camera or a file. JPEG, PNG and WebP work everywhere; HEIC only where the browser can decode it (Safari), otherwise the host is told to use a JPEG, PNG or WebP photo.
2. The photo is shrunk in the page (longest side 1,024 px, JPEG, the same `shrinkInBrowser` the photos panel uses) and sent to the reader. The reader's suggestion fills **vendor, date, total, tax and category**.
3. Where the rule below says so, the form is marked **Check this**, says why ("The total could not be read."), and shows a box: "I have checked these details against the receipt".
4. The host can change every field and choose which place the receipt is for. What the host types always wins, including over an answer from the reader that arrives after they started typing.
5. **Save receipt** stores two files. A save needs a total and a date; the page says which is missing.
6. Below: the chosen **year** with the number of receipts and their total, how many are **left to check**, a **total per category** and (when receipts have places) per place, the receipts newest first with **Change** / **Check it** and **Remove** (which asks "Remove this receipt and its photo?" first), and **Download the year as a spreadsheet (CSV)**.

When the reader is not switched on (the function answers 404 or 503) the form opens empty and says: "The receipt reader isn't switched on yet. Type the details from the receipt yourself." Saving, the list, the totals and the spreadsheet all work without the reader.

## Where the logic lives
| file | job |
|---|---|
| `core/receipts.js` | the fixed categories, making a read safe (`normalizeReceipt`), the check-this rule, owner-over-reader (`applyEdits`), the record, the year's totals (`summarizeYear`), the spreadsheet (`toCsv`). Pure: no network, no clock |
| `host/receipts.js`, `host/receipts.css` | the store (state) and the panel (DOM). The reader and every storage call are passed in as functions |
| `host/index.html` | loads the two modules with the other helpers, mounts the panel on the Earnings tab, and passes in `callFn('receipt-read', ...)` and `sb.storage.from('receipts')` |
| `platform/supabase/functions/receipt-read/`, `_shared/receipt.ts` | asks Claude what is printed on one receipt |

## The categories
Fourteen, fixed, in this order: Advertising · Auto and travel · Cleaning and maintenance · Commissions · Insurance · Legal and other professional fees · Management fees · Mortgage interest · Other interest · Repairs · Supplies · Taxes · Utilities · Other.

They are the expense lines of IRS Schedule E (Form 1040), Part I, lines 5 to 17 and 19, so an accountant finds each total under a name they already use. Line 18 (depreciation) is left out because it is worked out, not read from a receipt. The page does not mention the form, and never says what belongs on which line: the reader's category is shown as "Suggested from the photo: you or your accountant decide." The function carries the same list; `platform/tests/receipt.test.ts` fails if the two lists, or the rules for any field, drift apart.

## Where the files live, and who can open them
There is **no database table** for receipts. Each receipt is two files in the Storage bucket `receipts` (migration `20261201010000_receipts_bucket.sql`, already on the live project):
- `<user id>/<receipt id>.jpg`: the shrunk photo.
- `<user id>/<receipt id>.json`: the record: vendor, date, total, tax, category, the place (id and its name when saved), whether the host has checked it, what the reader said (kept beside the host's own words, unused), and when it was added.

The list is built by listing the host's folder (100 names at a time) and reading each `.json` file. Photos are fetched only when the host opens a receipt.

Privacy of the bucket:
- It is **private**: no file has a public address.
- A signed-in host can read, add, change and remove only files under the folder named after their own user id (four row-level policies in the migration). Another host cannot list or open them.
- Only `image/jpeg` and `application/json`, at most 3 MB a file.
- People who administer the Supabase project (the service key, the dashboard) can open any file, as with every other table. That is the owner, not other hosts.
- When the reader is switched on, the shrunk photo is sent to the Claude API to be read. A receipt can carry a home address, a name or the last digits of a card. The function stores nothing and logs only status codes and token counts, never a photo, a vendor, an amount or a date. What Anthropic keeps is under its own terms; the page says the photo is sent, and the site's privacy policy should say so too.

## The check-this rule, and why
A read is marked **Check this** when any of these is true (`checkReasons` in `core/receipts.js`):
- the reader's confidence is **under 0.7**;
- it gave **no total**;
- it gave **no date**.

Why 0.7: in an earlier trial two wrong totals came back with confidence 0.3 to 0.5. In the trial below every wrong total or date came with 0.4 to 0.6, and the reader is told in its instructions to answer under 0.7 whenever part of the total or date is blurred, cut off, covered or could be read two ways. **The margin is thin**: across all 198 reads the highest confidence on a wrong total or date was 0.6 and the lowest on an unmarked read was 0.72. Do not raise or lower the line without a new measurement.

A saved receipt keeps counting as "to check" until the host ticks the box (or while it has no total or no date). A receipt typed by hand with a total and a date never needs a check. A wrong **category** is not caught by this rule.

Other guards, in the page and again in the function: a total is never negative, never zero and never above $1,000,000 (it becomes empty and the host types it); a tax larger than the total is dropped; a date must be a real day from 2000 to 2100; a category not on the list is dropped; the vendor is plain text of at most 80 characters and is always shown as text. In the spreadsheet a cell that starts with `=`, `+`, `-` or `@` gets a leading apostrophe, so it cannot run as a formula.

## Measured accuracy (2026-12-01), and its limits
The function's own `handle` was run through a temporary relay to the real Claude API (`claude-haiku-5-5`, effort low), on 33 **drawn** receipt images: 17 clean ones (a hardware store, a cleaner's invoice, a utility bill, two restaurants, a handwritten note, a blurred invoice, a 30-line store receipt, one in Spanish, insurance, advertising, a manager's statement, an appliance repair, linens, a city permit, a crumpled photo look, one with a discount and change) and 16 made worse on purpose (6 shrunk to 200 px wide, 6 blurred, rotated and noisy, 4 with the total covered). Each image went through the page's `shrinkInBrowser` first. The right answers were written before any call.

Final instructions, 2 runs an image, 66 reads (right / left empty / wrong):

| Images | Reads | Vendor | Date | Total | Tax | Category | All five right | Under 0.7 |
|---|---:|---|---|---|---|---|---:|---:|
| Clean | 34 | 34 / 0 / 0 | 34 / 0 / 0 | 34 / 0 / 0 | 34 / 0 / 0 | 34 / 0 / 0 | 34 | 2 |
| 200 px wide | 12 | 12 / 0 / 0 | 7 / 2 / 3 | 9 / 3 / 0 | 10 / 1 / 1 | 12 / 0 / 0 | 6 | 8 |
| Blurred, rotated, noisy | 12 | 8 / 4 / 0 | 0 / 12 / 0 | 0 / 12 / 0 | 4 / 8 / 0 | 8 / 4 / 0 | 0 | 12 |
| Total covered | 8 | 8 / 0 / 0 | 8 / 0 / 0 | 4 / 4 / 0 | 8 / 0 / 0 | 8 / 0 / 0 | 4 | 8 |
| **All** | **66** | 62 / 4 / 0 | 49 / 14 / 3 | 47 / 19 / 0 | 56 / 9 / 1 | 62 / 4 / 0 | **44** | **30** |

- **30 of 66 reads fell under 0.7**, and the same 30 were the ones marked Check this (no read had a missing total or date with confidence of 0.7 or more).
- **Wrong totals or dates that were not marked: 0.** The 3 wrong dates (all on 200 px images: 2025 for 2026 twice, the 9th for the 5th once) came with confidence 0.5 to 0.6.
- **8 reads were marked although every field was right** (the blurred invoice twice, and six reads of covered or 200 px images the reader got right anyway, all at 0.5 to 0.6). That is the cost of the line: the host is asked to look at some receipts that were fine.
- The four "covered" reads that still gave the right total did so because the same figure is printed twice on those drawings.
- Cost: about 1,270 tokens in and 200 out a read, **$0.00023 a read** at list price ($0.10 and $0.50 per million), about 1.4 seconds.

Before that, 132 reads (4 an image) with one sentence different in the instructions: the same pattern (11 reads with a wrong total or date, 5 of them totals, all on the 200 px images, all under 0.7, none unmarked; clean images 68 of 68 on vendor, date, total and tax), but the hardware-store receipt was called "Other" in 3 of 4 reads, each time with confidence 0.93 or more. The note for "Other" had named "a general store with mixed goods"; that phrase was removed and the table above is the run after it. **So the category column was measured on images the instructions were adjusted against, and is not a fair test.** Across all 198 reads: 5 wrong totals and 10 wrong dates in 14 reads, every one marked.

**Limits. Read these before trusting the numbers.**
- **Drawn receipts are easier than real ones.** They are screen-sharp text on a flat white page, 200 to 660 px wide, never shrunk. A phone photo of thermal paper has glare, folds, fading, a tilted camera and a background, and a long receipt shrunk to 1,024 px on its long side loses its small print. **No real receipt has been read.** Expect lower accuracy and more receipts marked.
- 17 different receipts is a small set, all in dollars, one not in English. No receipt had two dates, two totals on different pages, a refund, or a foreign currency.
- The reader is not deterministic: the same image gave different answers on different runs, which is why the table counts reads.
- Whether a receipt is an expense of the rental at all is never judged. A restaurant bill is read like any other.
- The hourly limit (40 a host) is counted in memory in each running copy of the function, so it is a brake, not a guarantee.

## Deploying the function (not done)
1. `ANTHROPIC_API_KEY` is already saved as a function secret on the project (it serves `photo-tag`). Optional settings: `RECEIPT_READ_MODEL` (default `claude-haiku-5-5`), `RECEIPT_READ_HOURLY_LIMIT` (default 40 receipts a host an hour).
2. Make the one-file bundle: `node platform/scripts/bundle-function.mjs receipt-read > index.ts`, and deploy it as `receipt-read` with the login check on (`verify_jwt = true`, as `platform/supabase/config.toml` says). `platform/tests/receipt.test.ts` builds this bundle, imports it and checks it answers like the source.
3. Check from outside, as for `photo-tag`: the preflight answers 204, a call with no login is refused, a call with only the public key gets "Sign in first."
4. Then, signed in as a host, add one real receipt on the Earnings tab and compare every field with the paper.
5. To switch it off: delete the function. The page goes back to "isn't switched on yet" and typing by hand.

## Not built
- **No tax advice**, no saying what may be claimed, no estimate of tax owed or saved.
- **No return preparation or filing**, and no forming of an LLC or any other company. Those need a licensed partner.
- **No mileage log.** "Auto and travel" takes receipts (fuel, parking, tolls) only.
- No depreciation, no income side (earnings are a separate part of the tab and are not joined to receipts), no bank or card feed, no PDF receipts, no receipt of more than one photo, no currency but dollars.
- No sharing with an accountant other than the downloaded spreadsheet. The spreadsheet names each photo file but does not carry the photos.
- No index file: opening the tab reads one small file per receipt (six at a time). Fine for hundreds; it will want an index for thousands.
- The kept photo is the shrunk copy. For a long receipt it may not be readable enough to stand in for the paper, so the host should keep the original.
- A photo whose record failed to save and whose form was then closed by leaving the page stays in the folder unused (pressing Cancel removes it).

## Not verified
- A real receipt, and a real phone camera.
- The live bucket with a real login: the storage calls are tested against a stand-in that copies the bucket's rules (own folder only, JPEG or JSON, 3 MB), not against Supabase itself.
- Safari and Firefox. Neither Playwright WebKit nor Firefox is installed on the machine this was built on, so every browser test ran in Chromium only. `E2E_BROWSER=webkit node tests/host-receipts.e2e.mjs` (and `firefox`) is the first thing to run where they are installed.
- A real HEIC file (the test simulates the decoder).

## Tests
- `core/tests/receipts.test.mjs`: the categories, every field rule, the check-this rule, owner over reader, totals in whole cents, safe spreadsheet cells.
- `platform/tests/receipt.test.ts`: the function with a mocked network (login, limits, bad bodies, upstream trouble, what is logged), the list and field rules against `core/receipts.js`, and the deploy bundle.
- `tests/host-receipts.e2e.mjs` with `tests/support/receipts.html`: the panel with a fake reader and a fake folder.
- `tests/host-places.e2e.mjs`, section 12: the panel on the Earnings tab of the real page with the mocked backend, which now has the storage endpoints.
- `tests/run-e2e.mjs` finds `*.e2e.mjs` files when it runs, so the new file needed no entry.
