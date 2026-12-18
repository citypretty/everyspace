# Code map (for agents and people)

Read this before changing code. It says what lives where, how an address becomes an estimate, how to run the tests, how to add a provider, and the traps. It was written from the code on 2026-12-18; where it and the code disagree, the code wins (and please fix this file). Status and decisions live in `STATE.md`; the repo's own rules are the "Hard rules" in `STATE.md`.

There is no build step. Pages are plain HTML plus ES modules served as they are by GitHub Pages. Every link is relative so the site works at `/everyspace/` and at a domain root (a test checks this).

## What lives where

| path | what it is | runs in |
|---|---|---|
| `index.html`, `home.css` | Homepage: one address box. Submits to `estimate/#address=...`. Loads `estimate/app.css` (shared look) and `estimate/address-suggest.js`. | browser |
| `404.html`, `everyspace.html`, `.nojekyll` | Not-found page; redirect to the separate demo repo; Pages switch. | browser |
| `estimate/` | The public income estimator (no sign-in, nothing stored). `index.html` is a shell; `app.js` is UI and glue only. | browser |
| `host/` | The Host Console (signed in, live Supabase backend). `index.html` is one large file with an inline script; the add-property panel, setup guide and photo panel are modules loaded on demand. | browser |
| `core/` | Domain logic: pure functions, zero dependencies, no clock, no network except through an injected `fetch`. Also runs in Node (tests) and Deno (edge functions). | all |
| `core/providers/` | One file per outside data source (county services, Overture, Photon, ...) plus the registry. | browser, Node |
| `core/data/` | Planning defaults, categories, fees, rules, parcel-service list, comparable-listing figures. Each entry carries its source and a verified flag. | all |
| `core/tests/` | Unit tests (`node:test`, `*.test.mjs`) and recorded fixtures (`fixtures/`). | Node |
| `tests/` | Browser tests (`*.e2e.mjs`, Playwright with Chromium), one runner (`run-e2e.mjs`) and helpers in `tests/support/`. | Node + Chromium |
| `scripts/` | Offline tools: accuracy runs, comparable-listing data rebuild. Not part of the site. | Node |
| `platform/` | Supabase backend: migrations, Deno edge functions, its own tests and `package.json`. Separate from the root project. | Postgres, Deno |
| `docs/` | Method, audits, decisions. Start at `STATE.md`. | n/a |
| `.github/workflows/` | Only the monthly comparable-listing refresh (opens a pull request; never pushes to main). No workflow runs the tests. | GitHub |

## Data flow: from an address to an estimate

1. **Type.** `index.html` (or the box in `estimate/`) calls `attachAddressSuggest` (`estimate/address-suggest.js`) for suggestions while typing (county address service first, Photon elsewhere). A chosen suggestion carries coordinates. Submitting goes to `estimate/#address=<text>[&lat&lng&precision&source]`; `estimate/app.js` reads the fragment once and clears it.
2. **Look up.** Only after an explicit submit, `app.js` calls `runCountyPath(typed, ctx)` in `estimate/county-path.js` (and `runOlderPath` only if that cannot answer). It decides the route: LA County addresses use the county locator, assessor records and LARIAC outlines; other US addresses take the "nationwide path" (FCC/TIGERweb county, Overture outlines, the county parcel service if it answers within 4 s). It returns one of `{kind:'ok'|'confirm'|'unit'|'fallback'}`; slow parts (building outlines, pool and transit from Overpass) arrive later as `pending` promises, each capped by a timeout and never rejecting.
3. **Assemble.** `core/property-profile.js` `buildPropertyProfile(query, ctx)` asks the providers from the registry (`core/providers/browser.js` `createBrowserRegistry()` is the one the pages use) and merges their answers into one profile. Every value is a `Sourced` object (`core/provenance.js`, `core/types.js`): value, tag (`measured`, `estimated`, `owner-confirmed`, `unavailable`), source, date, confidence. `core/yard.js`, `core/measure.js`, `core/usable-yard.js`, `core/roof.js`, `core/building-size.js`, `core/transit.js` and `core/aerial.js` derive yards, roof, floors and so on.
4. **Own the facts.** `core/profile.js` keeps each attribute with its history. Owner corrections (`applyOwnerCorrection`) always win; `estimate/questions.js` and `estimate/lot-map.js` collect them.
5. **Ideas.** `core/opportunities.js` `identifyOpportunities(profile, {now})` lists the ways the space could earn, checked against local rules in `core/regulatory.js` (data in `core/data/jurisdictions.js`; most rules are marked unverified).
6. **Numbers.** `core/revenue.js` `defaultInputs` then `withOverrides` (owner values) then `estimateOpportunity` give conservative, baseline and optimistic figures in whole cents, with confidence capped while inputs are planning defaults (`docs/revenue-method.md`). `core/optimizer.js` `optimize` picks the best combination (shared yard or driveway is not summed twice). `core/value-cards.js` adds "what comparable listings ask" from `core/data/feature-values-la.js`.
7. **Show.** `estimate/app.js` renders everything; it should contain no arithmetic of its own (a test checks the page equals `core/`). `core/site-counts.js` sends one anonymous count per estimate (space-type keys only, never the address) and only on the live https site.

The Host Console reuses the same pieces through `estimate/quick-scan.js` (one address box inside "Add a property") and `core/advisor.js`, `core/listing-kit.js`, `core/setup-plan.js` (suggestions, listing text, set-up steps). It talks to Supabase from the browser with the public anon key; row-level security does the access control.

## Run the tests

From the repo root (Node 20 or newer; no install step; there are no dependencies):

| command | what | time (2026-12-18, one laptop) |
|---|---|---|
| `npm test` | all `core/` unit tests, 751 tests | about 6 s |
| `npm run smoke` | unit tests plus the homepage and navigation browser tests | about 16 s |
| `npm run e2e` | every `tests/*.e2e.mjs` in turn (17 files) | 14 to 21 min (`lot-map` alone 8 to 9 min) |
| `node tests/run-e2e.mjs home signin` | only files whose name contains a word | varies |
| `node tests/<name>.e2e.mjs` | one browser file | varies |
| `npm run check` | `npm test` then `npm run e2e` | 14 to 21 min |
| `cd platform && npm install && npm test` | backend tests (in-memory Postgres) | not measured here |

Browser tests need Playwright with Chromium. They look for the `playwright` package normally, then in the global npm folder. If it is missing, install it somewhere outside the repo and point `NODE_PATH` at its `node_modules`. `E2E_BROWSER=webkit|firefox` switches engine. Every test mocks the network: an external host that is not mocked is aborted and fails the run, so tests never reach a real service.

To look at a page yourself: `npm run serve` prints a local address on a free port; stop it with Ctrl+C or by its process id.

## How to add a data provider

A provider is a plain object (contract in `core/providers/types.js`): `id`, `label`, `kind` (`records`, `footprint`, `address`, `street`, `aerial`, ...), `coverage`, `needsKey`, `role`, `priority`, `retentionDays`, `licenseNote`, and a `lookup` or `resolve` that takes injected `{fetch, now}` and returns `{ok:true, ...Sourced values}` or `{ok:false, code, reason}`.

1. Copy the closest file in `core/providers/` (for example `la-assessor.js` for records, `overture-roads.js` for a keyless footprint-like source). Return `unavailable(reason)` for anything you cannot supply, never 0. Tag guesses `estimated` with confidence 0.2 or lower.
2. If the source is a county or state parcel service, add its entry to `core/data/parcel-services.js` instead of writing code.
3. Register it: browser pages use `createBrowserRegistry()` in `core/providers/browser.js`; the server and tests use `createDefaultRegistry()` in `core/providers/registry.js`. These are two separate lists. Add it to the one you mean, and to both if both should have it.
4. Record a real response (or a clearly labelled synthetic one) under `core/tests/fixtures/providers/` and test it in `core/tests/` with a fake `fetch`. Never call the live service from a test.
5. If the browser will call it, the service must send CORS headers; confirm from a browser, not from a script. Add its host to the mocks in the browser tests that exercise it, and to the privacy line on the pages (`index.html`, `estimate/index.html`) if visitors' text goes to a new host.
6. Keys: no secret may appear in the repo or the frontend. Keyed providers run server-side only; see `docs/property-data.md` and the "Keys needed" table in `STATE.md`.

## Pitfalls

- **Do not guess numbers.** A figure without a source is `estimated` with confidence 0.2 or lower; missing is `unavailable`. Owner values always win. These are the repo's hard rules (`STATE.md`).
- **`now` and `fetch` are injected.** Do not call `Date.now()` or global `fetch` inside `core/`.
- **Two registries** (above) and **two Supabase facts**: production project `hnzcwfvxpfsyjpbebevp` is live. Never write to it or deploy without the owner's approval. Do not edit `platform/supabase/migrations/20261116*`.
- **Docs drift.** Some documents describe the repo as it was on an earlier date (`docs/audit.md`, `docs/risks.md`, parts of `README.md` and `STATE.md`). Test counts and file counts in prose go stale first; the commands above are the truth. `docs/WORKABILITY.md` lists known stale spots.
- **`host/index.html` is about 205 KB with one inline script**, loaded after a CDN script with no integrity hash. Edits there are risky; run the `host*.e2e.mjs` files and `signin.e2e.mjs` after any change. Its helper modules are imported on demand and a failed import is tolerated (`.catch(() => null)`), so a typo in one can fail silently in the page and only a test notices.
- **Static import lists are real network.** `estimate/index.html` preloads the modules `estimate/app.js` imports; adding a static import means updating that list (a unit test fails if they differ).
- **Browser tests are slow and a few are timing-sensitive.** `lot-map.e2e.mjs` takes about 9 minutes and has failed in 2 of 3 full runs with a suggestion list covering the submit button. Re-run a failing file alone before assuming a regression.
- **`tests/speed.e2e.mjs` writes screenshots to a fixed path under `/tmp`** that exists only on one earlier machine; it creates the folder, so it works, but the path is not yours.
- **Relative links only.** The site is served under `/everyspace/` on one address and at a domain root on another.
- **Privacy wording is tested.** `index.html` and `estimate/index.html` state which hosts receive the visitor's text; change the wording together with the code that sends data.
- **No scraping, no sign-ups, no paid services, no contact with providers** from this repo's automation (`STATE.md`).
