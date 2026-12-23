# EverySpace stranger test (card ST-1, brief 8.3), 2026-12-23

## In short
The three main jobs work: get an estimate, sign up and add a place with a space, link calendars and see a double booking stopped or flagged. No blocker found. The worst problems are privacy (address in the web address, sign-in token in history), one wrong suggestion for flat owners, and the Back button.

## What was tested, and what was not
- Tested: the local copy of this branch, Chromium 1255 (Playwright 1.65.2), 390x844, 412x915, 768x1024, 1280x720, 1920x1080, plus one slow run (400 ms, 400 kbit/s, outside answers delayed 2 s). Made-up backend and recorded/synthetic sources only.
- The live pages (home, estimate, host signed out) were opened once each at 390x844: visible text identical to local.
- **Not tested: WebKit and Firefox.** Playwright's builds of them are not installed on this Mac, and downloading needs approval. After `npx playwright install webkit firefox`, run the commands below with `E2E_BROWSER=webkit` or `firefox`.
- Not exercised: photo upload, the AI chat, address suggestion lists (mocked empty), dragging the lot outline, a real email link.
- Outside links were not contacted, except one public ordinance PDF (answered 200).
- Caveat: the backend is a stand-in. Sign-in behaviour (ST-02) uses the same supabase-js library as the live site but was not checked against the real service.

## Run it again
```
cd platform && npm ci && cd ..                      # once
export NODE_PATH=~/.claude/skills/gstack/node_modules   # where Playwright is on this Mac
node tests/run-e2e.mjs journey                      # the three journeys
node scripts/stranger-sweep.mjs                     # every screen; about 8 minutes; port 4212
```
`run-e2e.mjs` now also picks up the three journey files. Without `platform/node_modules` they print SKIPPED and pass.

Shots folder (S below): `/Users/solalchasques/everyspace-redesign/workstream/shots/stranger/`. Raw data: `S/sweep.json`.
"Other team" = money engine or Airbnb connection. No finding below is in the Airbnb connection.

## Top 10

### ST-01 · major · The address goes into the web address if the button is pressed early
- Page: `/estimate/`
- Steps: open it on a slow connection (or block `estimate/app.js`), type an address, press "Find my property" before the script arrives.
- Expected: nothing is sent, or the page says it is still loading. The page promises the address is not saved.
- Actual: the browser loads `/estimate/?address=99999+Venice+Blvd…&listing=`. The web server receives the address (and any listing link), it stays in history, the box comes back empty and no message appears. If the script never arrives, every press does this silently.
- Proof: `S/bug-early-submit-1.png`, `-2.png`, `S/bug-no-script-1.png`, `-2.png`. Reproduced 2/2 delayed and 2/2 blocked. Known-failing check in `tests/journey-estimate.e2e.mjs`.
- Likely cause: `estimate/index.html:123` is a plain form with named fields and no `action`; the only guard is added by the module (`estimate/app.js:514`). The home form (`index.html`, `action="estimate/" method="get"`) does the same with JavaScript off.
- Fix: a tiny inline script right after the form that calls `preventDefault()` and says "Still loading…", or keep the button disabled until the module enables it (with a noscript/load-error message). Other team: no.

### ST-02 · major · Browser Back shows the sign-in tokens again
- Page: `/host/` after the confirmation email link
- Steps: create an account, open the emailed link, open the Money tab, press Back.
- Expected: no token in the address bar or history.
- Actual: `/host/#access_token=…&refresh_token=…&type=signup` returns. Anyone using that browser can read or copy it from history.
- Proof: repro log `D back -> … token in address bar: true`, 2/2, also 5/5 viewports in `sweep.json` (note `browser-back-inside-console`). Known-failing check in `tests/journey-signup-place.e2e.mjs`.
- Likely cause: `host/index.html:485` creates the client in the default (implicit) mode; supabase-js then sets `location.hash=""`, which adds a history entry and keeps the old one.
- Fix: do what the reset page does (`host/reset/index.html:103`, `detectSessionInUrl:false`): read the hash, `history.replaceState` it away, then `setSession`. Or move to PKCE. Other team: no.

### ST-03 · major · Owner of one flat is offered the whole building's backyard and garden; unit number lost
- Page: `/host/` → Add listing
- Steps: scan "8820 Fixture Way Unit 12, Los Angeles, CA 90097" (made-up 34-unit building).
- Expected: only things one flat owner controls; "Unit 12" kept in the address.
- Actual: offers Backyard and Garden bed space; the unit is dropped.
- Proof: `S/FAIL-2k-…png`; `node tests/local-backend/owner-journey.mjs` step 2k failed 2/2.
- Likely cause: the typed unit is read (`host/add-property.js:328`) but not carried into the scan unless picked (`:340`); options treated as a whole property (`core/opportunities.js`).
- Fix: keep a typed unit, set scope to "unit", hide shared-ground options for that scope. **Other team: yes (core/opportunities.js, money engine)**; the address part is not.

### ST-04 · major · Back and reload do not work inside the Host Console
- Page: `/host/`
- Steps: from the home page open the Host Console, go to Money, press Back. Or open Calendar and reload.
- Expected: Back returns to the previous tab; reload stays on Calendar.
- Actual: Back leaves the console (to the page before it, or to the token address of ST-02); on sign-up, Back also leaves instead of returning to Sign in; reload lands on Today.
- Proof: repro log lines C, D, E (2/2); journey 2 known check.
- Likely cause: tabs and sign-in views change `S.tab` / `S.authMode` with no `history` entry (`host/index.html:624`, `:868`). The estimator already does this right (`estimate/app.js:1871`).
- Fix: put the tab in the hash, `pushState` on change, listen for `popstate`. Other team: no.

### ST-05 · major · 34-unit building gets the same ideas as a house
- Page: `/host/` → Add listing
- Steps: scan "8820 Fixture Way, Los Angeles, CA 90097", answer "whole building".
- Expected: options counted in units.
- Actual: Backyard, one Private room (using all "51 bedrooms"), Garden bed: same as a house.
- Proof: `S/FAIL-2h-…png`; owner-journey step 2h failed 2/2.
- Likely cause: `core/opportunities.js:123` offers `apartment_unit` only for `type === 'multi_family'` with an owner-given count.
- Fix: in the whole-building case ask "how many units could you offer?". **Other team: yes (money engine).**

### ST-06 · major · The estimator is slow to start on a weak connection
- Page: `/estimate/`
- Steps: 400 ms / 400 kbit/s, open the page.
- Expected: usable in a few seconds, or says it is loading.
- Actual: the form shows at 1.5 s but the page finished loading at 29.7 s (67 files, 1.36 MB from the local server, which does not compress; all code gzips to about 0.49 MB, so expect roughly 10 s or more on the live site). Pressing the button in that window triggers ST-01.
- Proof: `S/slow-estimate-1500ms-390x844-slow.png`; `sweep.json` `slow-estimate-load-ms: 29696`; seen over 20 s in both full sweeps.
- Likely cause: `estimate/app.js` (179 kB), `lot-map.js` (133 kB) and core modules all load up front.
- Fix: load lot-map and earnings modules when needed; add `modulepreload`; show a loading line. Other team: partly (core/revenue.js is one of the files).

### ST-07 · minor · Double-booking warning has nothing to press, and Calendar opens on another listing
- Page: `/host/` Today and Calendar
- Steps: link two calendars to the private room, add an overlapping stay, sync, read the red card, open Calendar.
- Expected: a button that opens the clash.
- Actual: no button or link on the card; Calendar opens on "Backyard" (empty).
- Proof: `S/bug-calendar-default-1.png`, `-2.png`; repro `buttons/links = 0`, `opens on: Backyard` 2/2.
- Likely cause: `host/index.html:999-1001` (card), `:1174` (`?? S.spaces[0]`).
- Fix: "See the dates" button that sets `S.calSpace` and month; default to a listing with a clash. Other team: no.

### ST-08 · minor · Many buttons are smaller than a 44 px finger target
- Page: all, 390x844
- Steps: open the earnings page or the console; measure.
- Expected: 44 px in each direction.
- Actual: "Forgot your password?" 16 px high; question dots 9x9; Yes/No 36; small buttons 32; top links 22-32. The earnings page has the most.
- Proof: `sweep.json` `tap` lists (every viewport, both sweeps); `S/public-venice-earn-390x844.png`.
- Likely cause: `estimate/app.css:141` (`.btn.sm` 32 px), `:244` (`.yn-b` 36 px), `estimate/questions.css:11`, `host/index.html:109`.
- Fix: 44 px minimum on touch screens (`@media (pointer: coarse)`). Other team: no.

### ST-09 · minor · Signed out on reload with no explanation
- Page: `/host/`
- Steps: sign in, let the stored session become invalid, reload.
- Expected: "Your session ended. Please sign in again."
- Actual: the plain Sign in screen. (While the page is open the message does appear: good.)
- Proof: `S/host-expired-session-390x844.png`; `sweep.json` `expired-session-reload`, 5/5 viewports, both sweeps.
- Likely cause: `host/index.html:2935` only notifies when a user was already loaded.
- Fix: remember "was signed in" in storage and show the line. Other team: no.

### ST-10 · minor · A broken calendar link does not say what to do
- Page: `/host/` Listings
- Steps: paste an `.ics` link that answers 404.
- Expected: "That link did not open. Copy it again from Airbnb."
- Actual: "Everyspace couldn't read this calendar link. It will try again." Trying again will not fix a wrong link.
- Proof: `S/host-broken-calendar-link-390x844.png` (all viewports, both sweeps).
- Likely cause: `platform/supabase/functions/_shared/sync.ts:139`, `host/index.html:565`.
- Fix: separate "not found / refused" from "temporarily unreachable". Other team: no.

## Also seen (minor)
- **ST-11** Text under 12 px: scenario table headers 10 px (`estimate/app.css:270`), check headings 11.5 px (`:563`), phone tab labels 11 px (`host/index.html:82`), calendar days 11 px. `sweep.json` `tiny`.
- **ST-12** "200 S Spring St" lists many parcels, several all named "Property with no street address"; a person cannot tell them apart (`estimate/app.js:721`). `S/public-spring-which-one-390x844.png`. Recorded county data.
- **ST-13** When the county does not answer, the same sentence shows twice, red and amber (`estimate/app.js:44`, `:396`). `S/fail-providers-blocked-390x844.png`.
- **ST-14** Records saying "Two Units" do not suggest an ADU (owner-journey step 2b, 2/2). Other team: yes (money engine).
- **ST-15** The phone earnings page shows several different yearly ranges at once (net, upper estimate, a struck-through one); a stranger may not know which to believe. A judgement, not a defect. Money engine wording/logic.

## Checked and fine
- No sideways overflow on any screen at any size. No image without alt, no field without a label, no broken local link, no script errors on the normal paths.
- Every Tab stop walked (home, estimate, earnings, sign-in/up/reset, Today, Listings, add-listing dialog; 390 and 1280) showed a focus ring.
- 404 pages (top level and nested) show "That page isn't here" with working links.
- County down or hanging: clear message, "Try again", manual entry, within 20 s. Sign-in library blocked, sign-in service down, data down: clear messages. Slow data shows "Loading…".
- Expired or used email link: clear message with a new-link form.
- Back/Forward between property and earnings works. Reload on the estimator clears everything, as the page says it will.
- `/everyspace.html` redirects to the older demo on another GitHub Pages site (intended by the file's own text).
