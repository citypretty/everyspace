# Workability review (2026-12-18)

Goal: make EverySpace smoother and easier for agents and people to work on without changing anything a visitor sees. This file is the measurements, the findings and the ranked plan. The code map is `CODE-MAP.md`. Branch `chore/workability`; nothing was pushed or deployed.

**Measurement caveat.** The laptop was shared with other agents' browser suites the whole time (load average 11 to 33). Wall-clock times below are real but inflated and noisy; byte counts and request counts are exact. Playwright was not installed here (README says it "is already installed", true only on the owner's machine). It was installed outside the repo (`playwright@1.63`, matching the cached Chromium 1243) and found through `NODE_PATH`; no file in the repo changed for that.

## 1. Tests

| check | before | after |
|---|---|---|
| `npm test` (core unit tests) | 750 pass, 0 fail; 6.1 s (one quiet run); later runs 5.4 to 7.8 s | 751 pass, 0 fail (750 plus the new preload-list test); 5.4 to 7.8 s (5 runs before the new test) |
| Node warnings printed by `npm test` | 44 `MODULE_TYPELESS_PACKAGE_JSON` | 0 |
| `npm run e2e` (17 files) | 16 pass, 1 fail (`lot-map`), 1252 s wall (466 s CPU) | all 17 pass, 847 s wall (14 m 7 s) in `npm run check`; the machine was calmer |
| quick check | none; `npm run e2e home` worked but nobody knew | `npm run smoke`: unit tests + home, navigation, sign-in: 16 s, passes |

Browser test files in the first full run (seconds, inflated by the shared machine; second figure is a later re-run of the same file on a calmer machine where I have one): address-suggest 68, condo-building 23 (13.6), estimate 77 (36), home 11 (2.0), host-add-property 54, host-familiar 16, host-listings 55, host-nav 116, host-photos 16, host-places 55, host 1.9, **lot-map 525**, navigation 33 (3.3), property-confirm 41 (35), questions 97 (72), signin 4.8 (4.2), speed 58 (50). `lot-map.e2e.mjs` alone is 42% of the first run (8 m 34 s when run alone, 7 m 46 s in the last full run).

**Flakiness found**
- `tests/lot-map.e2e.mjs`: failed in 2 of 3 full runs (passed in the third, 466 s), each time one scenario (a different one each time) where `page.click('#address-submit')` times out because an address-suggestion `<li role="option">` covers the button ("subtree intercepts pointer events"). In both failing runs 65 of 66 scenarios passed. The test sequence leaves the suggestion list open; either the test should close it (Escape) or the list should not cover the button. Not changed (see plan item 1: it needs a decision on which side is wrong).
- `core/tests/aerial-yard.test.mjs` "roads and the photo run in parallel": asserted a wall-clock time under 600 ms and failed once at 714 ms when the machine was busy. Fixed: the limit is 1000 ms (serial would be 1200 ms), so it still proves the lookups run in parallel.
- `tests/speed.e2e.mjs` also asserts wall-clock budgets (2.5 s, 4 s, 8 s); it passed every time here but is the next likeliest to flake on a slow machine.

## 2. Page weight and load path (headless Chromium, local static server, external hosts blocked)

Exact bytes (uncompressed, gzip in brackets; gzip is what GitHub Pages sends) and requests, cold load:

| page | requests | total | JS | CSS | what loads |
|---|---|---|---|---|---|
| `/` homepage | 7 | 81 KB (25.6) | 33 KB | 35 KB | `index.html`, `estimate/app.css` (31 KB, the estimator's whole stylesheet), `home.css` (4.5 KB), SVG, `address-suggest.js`, `unit-adapter.js`, `site-counts.js` |
| `/estimate/` | 53 | 1,040 KB (329) | 987 KB | 47 KB | `index.html`, 2 CSS, `app.js` and its 48 static imports, in 5 import levels (1, 16, 22, 9, 1 modules) |
| `/host/` | 4 + CDN | 228 KB (66) plus supabase-js from jsDelivr (blocked in the test, not measured) | 0 external files (inline script, 205 KB page) | 28 KB | `index.html`, 3 CSS files loaded eagerly; helper modules load on demand after sign-in |
| `/404.html` | 1 | 4.3 KB (1.8) | 0 | 0 | one file |

Timings at no added latency are tiny on localhost (`/estimate/`: DOMContentLoaded 51 ms, load 54 ms, first paint 40 ms). To see the module waterfall I added 60 ms per request:

| `/estimate/` at 60 ms per request | DOMContentLoaded | load | first paint |
|---|---|---|---|
| HTTP/1.1, before | 688 ms | 757 ms | 160 ms |
| HTTP/1.1, with preload | 680 ms | 746 ms | 176 ms (no gain: 6 connections cap it) |
| **HTTP/2 (what GitHub Pages uses), before** | **442 ms** | **507 ms** | 164 ms |
| **HTTP/2, with preload** | **172 ms** | **236 ms** | 170 ms |

(median of 7 to 9 loads, run twice with the same result). The visitor sees the same first paint; the form and script are ready about 270 ms sooner on a 60 ms-per-request connection, because the 48 modules are requested at once instead of five levels deep. On a real network the gain scales with round-trip time. Not measured: a real phone, real GitHub Pages latency, cache-warm loads.

## 3. Findings

**Duplicated code.** The estimator's math is not duplicated (page equals `core/`, tested). Duplicated small helpers: HTML-escape `esc` in 5 files (`estimate/app.js`, `estimate/questions.js`, `estimate/lot-map.js`, `host/index.html`, `host/setup-guide.js`), `geomOf` in 5 (`aerial`, `usable-yard`, `driveway`, `lot-estimate`, `yard`; `yard.js` differs: it lacks the `.polygon` branch), `polysOf` in 4, `isNum` in 4, `mainCentroid` and `outerRing` in 2 each. 14 modules are ports of City Pretty or StreetForge code (`core/roof.js`, `transit.js`, `building-size.js`, `parcel.js`, `aerial.js`, `lot-estimate.js`, `providers/{pmtiles,parcel-registry,overture-buildings,overture-roads,county-lookup,naip-aerial}.js`, `data/parcel-services.js`). Each is a re-implementation with its own tests, not a vendored copy, so a fix in either project does not reach the other. Their header comments cite private-repo file paths and line numbers (`/home/user/.../city-pretty/...`, `streetforge2d.html:13598`) in a public repository: the owner should decide whether those pointers stay. Licence question A3 in `STATE.md` is still open.

**Dead and unwired files.** A reachability scan of `core/`, `estimate/`, `host/` and `assets/` found no file that nothing uses, so nothing was deleted. Four modules are used only by tests (not imported by any page): `core/feature-value.js` (comparables, described in `docs/comparables.md`), `core/near-you.js` with its `la-*` and `caltrans` providers (`docs/neighborhood-data.md`), `core/providers/google-places.js` (needs a key), `core/availability.js` (mirror of the database rules, used by a parity test). All are documented and tested, so they are unwired features, not dead. `tests/support/preview-add-property-photo.mjs` is a manual preview tool that nothing calls.

**Stale or misleading docs (fixed here unless noted).** README and `STATE.md` test counts (257 and 539 versus 750 now); e2e file count and duration (13 files, 13 min versus 17 files, about 21 min); `architecture.md` described `index.html` as the demo app; `risks.md` item 9 called a 1.4 MB frontend a risk (that file left the repo on 2026-11-27). **Not fixed (needs the owner):** README "New on this branch, NOT yet applied to the live project" and `platform/README.md` "This branch is NOT applied" are branch-era wording on `main`; whether the migrations are now applied cannot be verified from here. `docs/audit.md` is a dated snapshot with its own counts (257); treat it as history. `STATE.md` says "max ~150 lines" and is 149; adding to it needs trimming. There is no CLAUDE.md or AGENTS.md in this repo (by the owner's rule none is added to the public repo), so `STATE.md` "Hard rules" plus `CODE-MAP.md` are the agent entry points.

**What makes a change risky.**
- `host/index.html` is 205 KB with one inline script and untyped globals; its on-demand imports swallow errors (`.catch(() => null)`).
- Largest modules: `estimate/lot-map.js` 132 KB, `estimate/app.js` 104 KB, `core/property-profile.js` 76 KB, `core/parcel.js` 61 KB, `core/yard.js` 41 KB.
- The browser suite is the only guard for the pages and takes about 21 minutes; no CI runs any test (the only workflow is the monthly data refresh), so a pull request is checked only if someone runs it.
- Two provider registries (`createBrowserRegistry` for the pages, `createDefaultRegistry` for server and tests) must be kept in step by hand.
- supabase-js is loaded from a CDN with no integrity hash in a render-blocking head script (known, in `STATE.md`).
- `package.json` claims no dependencies but the e2e suite needs Playwright; on a fresh machine it fails with "Cannot find module 'playwright'".
- `tests/speed.e2e.mjs` writes screenshots to a hard-coded `/tmp/claude-0/...` path from an earlier machine.
- The anonymous-count code (`core/site-counts.js`) contains the project URL and the public anon key; this is by design (row-level security) but it is why the privacy wording on the pages is tested.

## 4. Ranked improvements

Gain and risk are for agents/people unless a visitor-facing effect is stated. Status: **done** (commit on this branch) or **planned** (not changed).

| # | change | gain | risk | effort | status |
|---|---|---|---|---|---|
| 1 | Fix the `lot-map` flake: close the suggestion list before clicking submit, or stop the list covering the button (check whether a real visitor can hit it on a short viewport first) | High: the longest file failed in 2 of 3 full runs | Low if test-only; Medium if the page changes | S | planned |
| 2 | Add a GitHub Actions workflow running `npm test` and `npm run smoke` on pull requests (installs Playwright in CI) | High: first automatic guard | Low (no site change); needs the owner's yes for a new workflow on the public repo | S | planned |
| 3 | `docs/CODE-MAP.md`, fix stale docs, `npm run smoke`, `npm run serve` | High for agents | None | S | **done** |
| 4 | `"type": "module"` in `package.json` | Medium: no warnings (44 per run) so real output is readable; no measurable speed change | Low (no CommonJS `.js` in the repo; all tests pass) | XS | **done** |
| 5 | `modulepreload` for the estimator's 48 modules, kept honest by a unit test | Medium for visitors: ready 270 ms sooner at 60 ms per request over HTTP/2; same bytes, same first paint | Low: hints only, same requests; a stale list fails a test | S | **done** |
| 6 | Relax the wall-clock assertion in the aerial parallel test | Low-medium | None | XS | **done** |
| 7 | Run browser test files in parallel in `run-e2e.mjs` (2 to 4 workers) and split `lot-map.e2e.mjs`; target under 8 minutes | High | Medium: each file starts its own server, but CPU contention could trip the wall-clock assertions in `speed.e2e.mjs` and others; keep `speed` serial | M | planned |
| 8 | Move the duplicated helpers (`esc`, `geomOf`, `polysOf`, `isNum`, `outerRing`, `mainCentroid`) into one `core/` util with tests | Medium | Medium: `yard.js`'s `geomOf` differs; `esc` is used in inline `host/index.html` | M | planned |
| 9 | Self-host or pin supabase-js with an integrity hash; make the head script non-blocking | Medium (security and first paint on the console) | Medium: sign-in timing depends on `window.supabase`; needs `host*.e2e` and `signin.e2e` | S | planned |
| 10 | Split the homepage's CSS: it loads the estimator's 31 KB `app.css` for a page that needs a small part | Medium (about 25 KB less on the first page) | Medium: easy to change the look; needs screenshot comparison at phone and desktop widths | M | planned |
| 11 | Load `host/add-property.css` and `setup-guide.css` only when those panels open | Low-medium (17 KB) | Medium: a flash of unstyled content if late | S | planned |
| 12 | Split `host/index.html`'s inline script into modules, then split `lot-map.js` and `app.js` | High over time | High: the largest regression surface; do one piece per change | L | planned |
| 13 | Replace prose test counts in README and STATE with commands only; add `engines` (Node 20+) | Medium: stops the counts drifting again | None | XS | planned |
| 14 | Share the City Pretty and StreetForge ports through the `common` repo, with the licence settled | Medium-high long term | Medium: cross-project, licence A3 | L | planned (owner) |
| 15 | Decide the unwired modules (`near-you`, `feature-value`, `google-places`): wire them, or move them under a clearly named folder | Medium: removes "is this live?" doubt | Low | S | planned (owner) |
| 16 | Remove the `/tmp/claude-0/...` screenshot path in `tests/speed.e2e.mjs`; declare Playwright as a dev dependency or document install | Low-medium | Low (a dev dependency changes the "no dependencies" claim: owner's call) | XS | planned |
| 17 | Fix branch-era wording in README and `platform/README.md` once the live state of the migrations is confirmed by the owner | Medium (misleads agents about what is live) | None | XS | planned (owner) |

## 5. Result (final run, after all changes, 2026-12-18)

| command | result |
|---|---|
| `npm test` | 751 tests, 751 pass, 0 fail |
| `npm run smoke` | passes (unit tests plus home, navigation, sign-in); 16 s on the shared machine |
| `npm run check` | 751 unit tests pass, then all 17 browser files pass; 14 m 7 s wall |
| Not run | `platform/` tests (separate `npm install`, not touched by this work), WebKit and Firefox runs |
