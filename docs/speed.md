# Speed

Run it again with one command (Node, the Playwright the tests already use, `openssl`; nothing leaves the computer):

    node scripts/bench.mjs              # results in /tmp/es-speed-out/ (speed.json, speed.md)
    node scripts/bench.mjs --baseline   # also rewrites docs/speed-baseline.json and the table below

`--root=<folder>` measures a changed copy of the site, so a fix can be tried before it is made. `--only`, `--profiles`, `--runs` narrow a run. Other hosts are mocked with a modelled delay and the sign-in library is a stub, so use these numbers to compare versions, not as what visitors get. The computer was shared and busy while measuring: **trust bytes and request counts exactly, times to roughly +/- 0.5 s** (desktop times move the most).

## Baseline

<!-- bench:start -->
Medians of 5 runs, commit 7920f78, 2026-12-23. Rows from "First paint" to "Load event" are the page load; for the address lookup, requests, bytes, long tasks and blocking time cover the lookup only (script, heap and trace rows include the page load). Trace rows are from one extra traced run. Computer load average while measuring: 13 to 31 on 8 cores (BUSY: times are inflated; bytes and request counts are not affected).

### Phone, slow 4G, 4x CPU

| | Home | Estimator, start screen | Estimator, address lookup | Host Console, signed out | Host Console, signed in |
|---|---|---|---|---|---|
| First paint (FCP) | 1.4 s | 3.5 s | 3.0 s | 3.1 s | 3.2 s |
| Largest paint (LCP) | 1.4 s | 3.5 s | 3.0 s | 3.2 s | 6.3 s |
| Main control visible | 1.4 s | 4.2 s | 4.0 s | 3.2 s | 6.3 s |
| Load event | 2.9 s | 5.0 s | 4.6 s | 3.2 s | 3.2 s |
| Lookup: property facts shown | n/a | n/a | 5.8 s | n/a | n/a |
| Lookup: map drawn | n/a | n/a | 5.7 s | n/a | n/a |
| Lookup: everything settled | n/a | n/a | 10.9 s | n/a | n/a |
| Time with a third party pending | 0.00 s | 0.00 s | 11.9 s | 2.4 s | 5.4 s |
| Requests (of which third party) | 15 (0) | 67 (0) | 10 (10) | 7 (1) | 30 (12) |
| Repeated requests | 0 | 0 | 0 | 0 | 0 |
| HTML KB raw / gzip | 10 / 3.8 | 12 / 4.1 | 0.0 / 0.0 | 275 / 80 | 275 / 80 |
| JS KB raw / gzip | 238 / 73 | 1267 / 405 | 0.0 / 0.0 | 6.2 / 3.0 | 155 / 52 |
| CSS KB raw / gzip | 39 / 9.6 | 51 / 13 | 0.0 / 0.0 | 29 / 7.9 | 29 / 7.9 |
| Image KB raw / gzip | 4.1 / 1.4 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 |
| Long tasks (longest) | 1 (50 ms) | 1 (112 ms) | 4 (260 ms) | 0 (0 ms) | 1 (91 ms) |
| Total blocking time | 0 ms | 62 ms | 409 ms | 0 ms | 41 ms |
| Layout shift (CLS) | 0 | 0 | 0 | 0 | 0 |
| Tap to next paint | 12 ms | 15 ms | 269 ms | 13 ms | 180 ms |
| Script / style+layout time | 14 / 60 ms | 114 / 125 ms | 338 / 620 ms | 28 / 65 ms | 149 / 124 ms |
| JS heap after GC, DOM nodes | 1.6 MB, 535 | 2.2 MB, 315 | 4.9 MB, 7544 | 1.6 MB, 108 | 1.9 MB, 901 |
| Parse HTML (trace) | 23 ms | 19 ms | 54 ms | 63 ms | 54 ms |
| Compile + run scripts (trace) | 1 + 27 ms | 3 + 159 ms | 8 + 126 ms | 16 + 65 ms | 11 + 59 ms |

### Desktop, unthrottled

| | Home | Estimator, start screen | Estimator, address lookup | Host Console, signed out | Host Console, signed in |
|---|---|---|---|---|---|
| First paint (FCP) | 0.19 s | 0.25 s | 0.35 s | 0.37 s | 0.46 s |
| Largest paint (LCP) | 0.19 s | 0.25 s | 0.35 s | 0.39 s | 1.5 s |
| Main control visible | 0.19 s | 0.55 s | 0.57 s | 0.37 s | 1.5 s |
| Load event | 0.35 s | 0.59 s | 0.63 s | 0.37 s | 0.44 s |
| Lookup: property facts shown | n/a | n/a | 2.4 s | n/a | n/a |
| Lookup: map drawn | n/a | n/a | 2.1 s | n/a | n/a |
| Lookup: everything settled | n/a | n/a | 5.3 s | n/a | n/a |
| Time with a third party pending | 0.00 s | 0.00 s | 6.7 s | 0.20 s | 0.57 s |
| Requests (of which third party) | 15 (0) | 67 (0) | 10 (10) | 7 (1) | 30 (12) |
| Repeated requests | 0 | 0 | 0 | 0 | 0 |
| HTML KB raw / gzip | 10 / 3.8 | 12 / 4.1 | 0.0 / 0.0 | 275 / 80 | 275 / 80 |
| JS KB raw / gzip | 238 / 73 | 1267 / 405 | 0.0 / 0.0 | 6.2 / 3.0 | 155 / 52 |
| CSS KB raw / gzip | 39 / 9.6 | 51 / 13 | 0.0 / 0.0 | 29 / 7.9 | 29 / 7.9 |
| Image KB raw / gzip | 4.1 / 1.4 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 | 0.0 / 0.0 |
| Long tasks (longest) | 0 (0 ms) | 0 (0 ms) | 1 (60 ms) | 0 (0 ms) | 1 (54 ms) |
| Total blocking time | 0 ms | 0 ms | 10 ms | 0 ms | 0 ms |
| Layout shift (CLS) | 0 | 0 | 0 | 0 | 0 |
| Tap to next paint | 14 ms | 13 ms | 95 ms | 6 ms | 58 ms |
| Script / style+layout time | 4 / 14 ms | 23 / 18 ms | 88 / 129 ms | 12 / 27 ms | 82 / 98 ms |
| JS heap after GC, DOM nodes | 1.6 MB, 535 | 2.1 MB, 315 | 4.9 MB, 7608 | 1.6 MB, 108 | 1.8 MB, 985 |
| Parse HTML (trace) | 2 ms | 4 ms | 29 ms | 17 ms | 92 ms |
| Compile + run scripts (trace) | 0 + 8 ms | 1 + 27 ms | 1 + 46 ms | 4 + 17 ms | 4 + 21 ms |
<!-- bench:end -->

## What the numbers say

- **Phone, slow 4G is where it hurts.** Host Console signed in shows the host's data after 6.3 s; the estimator's address box works after 4.2 s; a lookup takes 5.8 s to show facts and 10.9 s to settle. Desktop is under 1.5 s everywhere except the lookup.
- **Fine already:** layout shift 0, no repeated requests, memory 5 MB at most, no images to speak of.
- **`host/index.html` parse cost is small:** 281 KB raw (80 KB gzip), about 60 ms to parse and 75 ms to compile and run on the slowed CPU. Its cost is the download and what blocks it, so splitting the file is not ranked.
- **Third-party hosts.** Home and estimator start: none (typing an address asks `public.gis.lacounty.gov` or `photon.komoot.io`). Los Angeles lookup: `public.gis.lacounty.gov`, `overpass-api.de`, `overpass.kumi.systems`, `stac.overturemaps.org`, `planetarycomputer.microsoft.com`, `imagery.nationalmap.gov`. Elsewhere in the US the county's own server is asked (list in `core/data/parcel-services.js`). Host Console: `cdn.jsdelivr.net`, `hnzcwfvxpfsyjpbebevp.supabase.co`.
- **Biggest files (raw / gzip KB):** `host/index.html` 275 / 80, `estimate/app.js` 175 / 53, `estimate/lot-map.js` 130 / 41, `core/property-profile.js` 76 / 23, `core/parcel.js` 62 / 19, `core/yard.js` 40 / 13.

## Fixes, ranked (phone first, then cost)

"Measured" means tried with `--root` on a changed copy, phone profile, 3 runs. "Estimate" means worked out from bytes or round trips and not tried. The other team (Miles) owns the money engine, the Airbnb connection and migrations; **none of these fixes touch them**.

| # | Fix | Expected gain (phone) | Files | Risk | Other team's file? |
|---|---|---|---|---|---|
| 1 | Host Console: move the two `<script src>` tags from `<head>` to just before the inline script, so the page paints before the sign-in library arrives | Measured: first paint 3.1 to 1.4 s (signed in and out). The form itself still waits for the library | `host/index.html` | Low | No. One writer at a time (AC-1) |
| 2 | Home: `modulepreload` the 10 modules behind the address box, which now load one level at a time | Measured: modules finished 4.1 to 2.4 s, so suggestions work 1.7 s sooner | `index.html`, a test like `core/tests/estimate-modulepreload.test.mjs` | Low | No |
| 3 | Host Console: serve the pinned `supabase-js` 2.45.4 (MIT) from our own site, so no second server has to be contacted | Estimate: up to 1.7 s before the sign-in form and data | new `host/vendor/`, `host/index.html` | Low. Updates become manual | No |
| 4 | Host Console: `<link rel="preconnect">` to Supabase (with `crossorigin`), so the connection opens while the page loads | Estimate: up to 1.7 s off the 6.3 s signed-in wait (not modelled by the bench) | `host/index.html` | Very low | No |
| 5 | Estimator: make the address box work before the whole estimator has arrived (small first script for typing and suggestions, then the rest) | Estimate: box usable near 2.5 s instead of 4.2 s | `estimate/index.html`, `estimate/app.js`, the preload test | Medium: early submit must not be lost | Shared: they edit estimator wording |
| 6 | Estimator: load `lot-map`, `context-map` and `questions` only when a lookup starts | Estimate: 51 KB less gzip at start, about 0.3 s plus parse time | `estimate/app.js`, the preload test | Medium | Shared |
| 7 | Publish the site with comments and indentation removed | Estimate: estimator start code 415 to 268 KB gzip (-35%), about 0.8 s; `host/index.html` only -9 KB | a publish step (new script and workflow) | Medium: the site has no build step today, so this is an owner decision | Changes how their work is published too |
| 8 | Estimator: stop the 66 preloads crowding out the stylesheet (`fetchpriority="low"` on them) | Measured small: first paint 3.0 to 2.7 s (the local server ignores priority, so a real host may do better) | `estimate/index.html` | Low | Shared |
| 9 | Address lookup: draw the property screen and map fewer times as late answers arrive | Estimate: tap on Next under 100 ms (now 160 to 270 ms) and less blocking (150 to 400 ms). Profile first | `estimate/app.js`, `estimate/lot-map.js` | Medium | Shared |
| 10 | Host Console: `modulepreload` the helper modules that load after the data | Estimate: final screen about 0.8 s sooner | `host/index.html` | Low | No |

Gains do not simply add up: 1, 3 and 4 overlap, and so do 5, 6 and 7.
