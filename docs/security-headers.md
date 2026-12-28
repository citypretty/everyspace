# Security headers

A web server can send a page together with rules the browser must obey. `vercel.json` holds those rules. They work only when
Vercel serves the site: GitHub Pages cannot send them and ignores this file.

## After you edit a page

Each inline `<script>` and `<style>` block is allowed by its fingerprint. If you change even one character of such a block in
`index.html`, `estimate/index.html`, `host/index.html`, `host/reset/index.html`, `host/connected/index.html`, `404.html` or `everyspace.html`, run:

```
npm run build:headers
node tests/csp.e2e.mjs
```

**If you skip this, `npm test` fails.** Nothing breaks for visitors while the policy is report-only. Once it is enforced, the edited
block would stop working, and on the Host Console that means a blank page. The same goes for a new outside data source: add it to `PAGES` in `scripts/csp-inventory.mjs`, then run the two commands. New county parcel
services in `core/data/parcel-services.js` are picked up on their own.

Every Vercel build also runs `npm run build:headers`. Do not rely on it alone: we have not confirmed that Vercel reads `vercel.json`
again after the build. Commit the updated file.

## What each header does

| Header | Value | Why |
|---|---|---|
| Content-Security-Policy-Report-Only | one per page, **report-only: blocks nothing yet** | lists the only scripts, styles, pictures and outside services the page may use |
| Strict-Transport-Security | two years, with subdomains | browsers always use https |
| X-Content-Type-Options | `nosniff` | a file is never treated as another type |
| X-Frame-Options, `frame-ancestors` | `DENY`, `'none'` | nobody can show our pages inside theirs |
| Referrer-Policy | `strict-origin-when-cross-origin`; `no-referrer` under `/host/` | other sites see our site name at most, and nothing from the Host Console |
| Permissions-Policy | camera, microphone, location, payment and USB off | no page uses them |
| Cross-Origin-Opener-Policy | `same-origin` | a window from another site cannot hold on to ours |
| Cache-Control | `no-cache`; `/assets/` one day | see below |

`no-cache` means "keep a copy, but ask if it is still current". Script and style files have no version in their name, so a long
cache could mix an old script with a new page. `/assets/` has no version in its names either, so it gets one day.

## The policy is report-only for now

Every other header in the table is enforced. `move-to-vercel.md` says how to switch the policy on. Each page gets its own list:

| Page | Scripts | Outside services |
|---|---|---|
| Home | own files, 3 inline blocks | LA County, Photon (address suggestions) |
| Estimator | own files, 1 inline block | 120: Supabase, LA County, City of Los Angeles permits, HUD rents, Caltrans stops, OpenStreetMap, FCC, Census TIGERweb, Overture, the aerial photo, county and state parcel services |
| Host Console | own files, 1 inline block, the exact supabase-js file | the same without the city permits and HUD rents (118), because "Add a property" runs the same lookup |
| Reset password | own files, 2 inline blocks, the exact supabase-js file | Supabase |
| Connection return page | own files, 2 inline blocks | none |
| Not found, `everyspace.html` | the 2 inline blocks of `404.html` | none |

No page allows `'unsafe-inline'` or `'unsafe-eval'` for scripts. Shared `arcgis.com` servers are limited to the publishing
organisation's folder. The site has no frames, workers, web fonts or inline event handlers, so all of those are reported now, and refused once the policy is enforced.

## What is still loose, and the page change that would fix it

1. **`style=""` attributes are allowed** (`style-src-attr 'unsafe-inline'`). To remove this, move them to CSS classes: about 215 in
   `host/index.html`, and more in `estimate/app.js`, `host/setup-guide.js` and `host/reset/index.html`.
2. **supabase-js comes from jsDelivr with no integrity check.** Another branch serves a copy from `vendor/supabase-js/`. The script allows
   the jsDelivr file only while a page's own HTML loads it, so after that merge `npm run build:headers` removes it.
3. **About 120 outside services are allowed in the estimator and Host Console.** The untested county services are most of them.
   Dropping them from the estimator (`tryUnverifiedParcelServices` in `estimate/county-path.js`) would leave only a dozen or so.
4. **The whole repository is published,** including `docs/`, `tests/` and `platform/`, as on GitHub Pages today. A `.vercelignore`
   file would leave them out.

## How it is tested

`tests/csp.e2e.mjs` serves the site with the headers from `vercel.json` and opens every page. It also reruns the site's browser
tests for the main flows with the headers on (`CSP_FULL=1` reruns all of them). Any violation report fails the run. It then plants
a script, an event handler, an outside script and an outside request. All four must be reported in today's mode, and refused when the
same policy is enforced. `npm test` checks that the fingerprints match the pages (`tests/csp-policies.test.mjs`).

Not tested:

- A real Vercel deployment. The test reads the `vercel.json` patterns with a small copy of Vercel's rules.
- The real supabase-js file and real outside services. Both are replaced by stand-ins.
- Violations in Safari or Firefox during the rerun flows. Those reports are read from Chromium only.

`vercel.json` was checked against Vercel's [configuration page](https://vercel.com/docs/project-configuration/vercel-json) and
[schema](https://openapi.vercel.sh/vercel.json) on 2026-12-23. The docs do not say which rule wins when two set the same header,
so no address here gets the same header twice, and the test checks that.
