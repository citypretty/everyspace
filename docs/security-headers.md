# Security headers

A web server can send a page together with rules the browser must obey. `vercel.json` holds those rules. They work only when
Vercel serves the site: GitHub Pages cannot send them and ignores this file.

## After you edit a page

Each inline `<script>` and `<style>` block is allowed by its fingerprint. If you change even one character of such a block in
`index.html`, `estimate/index.html`, `host/index.html`, `host/reset/index.html`, `404.html` or `everyspace.html`, run:

```
node scripts/csp-inventory.mjs --write
node tests/csp.e2e.mjs
```

**If you skip this, the edited block stops working on Vercel.** On the Host Console that means a blank page. The same goes for
a new outside data source: add it to `PAGES` in `scripts/csp-inventory.mjs`, then run the two commands. New county parcel
services in `core/data/parcel-services.js` are picked up by `--write` on their own.

`npm test` does not run this check. `npm run e2e` does.

## What each header does

| Header | Value | Why |
|---|---|---|
| Content-Security-Policy | one per page, enforced | lists the only scripts, styles, pictures and outside services the page may use |
| Strict-Transport-Security | two years, with subdomains | browsers always use https |
| X-Content-Type-Options | `nosniff` | a file is never treated as another type |
| X-Frame-Options, `frame-ancestors` | `DENY`, `'none'` | nobody can show our pages inside theirs |
| Referrer-Policy | `strict-origin-when-cross-origin`; `no-referrer` under `/host/` | other sites see our site name at most, and nothing from the Host Console |
| Permissions-Policy | camera, microphone, location, payment and USB off | no page uses them |
| Cross-Origin-Opener-Policy | `same-origin` | a window from another site cannot hold on to ours |
| Cache-Control | `no-cache`; `/assets/` one day | see below |

`no-cache` means "keep a copy, but ask if it is still current". Script and style files have no version in their name, so a long
cache could mix an old script with a new page. `/assets/` has no version in its names either, so it gets one day.

## The policy is enforced now

A report-only stage was not needed. Each page gets its own list:

| Page | Scripts | Outside services |
|---|---|---|
| Home | own files, 3 inline blocks | LA County, Photon (address suggestions) |
| Estimator | own files, 1 inline block | 118: Supabase, LA County, OpenStreetMap, FCC, Census TIGERweb, Overture, the aerial photo, county and state parcel services |
| Host Console | own files, 1 inline block, the exact supabase-js file | the same 118, because "Add a property" runs the same lookup |
| Reset password | own files, 2 inline blocks, the exact supabase-js file | Supabase |
| Not found, `everyspace.html` | the 2 inline blocks of `404.html` | none |

No page allows `'unsafe-inline'` or `'unsafe-eval'` for scripts. Shared `arcgis.com` servers are limited to the publishing
organisation's folder. The site has no frames, workers, web fonts or inline event handlers, so all of those are refused.

## What is still loose, and the page change that would fix it

1. **`style=""` attributes are allowed** (`style-src-attr 'unsafe-inline'`). To remove this, move them to CSS classes: about 215 in
   `host/index.html`, and more in `estimate/app.js`, `host/setup-guide.js` and `host/reset/index.html`.
2. **supabase-js comes from jsDelivr with no integrity check.** Add `integrity="sha384-…" crossorigin="anonymous"` to the tag in
   `host/index.html` and `host/reset/index.html`, or keep a copy of the file in this repository.
3. **118 outside services are allowed in the estimator and Host Console.** The untested county services are most of them.
   Dropping them from the estimator (`tryUnverifiedParcelServices` in `estimate/county-path.js`) would cut the list to 12.
4. **The whole repository is published,** including `docs/`, `tests/` and `platform/`, as on GitHub Pages today. A `.vercelignore`
   file would leave them out.

## How it is tested

`tests/csp.e2e.mjs` serves the site with the headers from `vercel.json` and opens every page. It also reruns the site's browser
tests for the main flows with the headers on (`CSP_FULL=1` reruns all of them). Any violation fails the run. It then plants a
script, an event handler, an outside script and an outside request, and checks that all four are refused.

Not tested:

- A real Vercel deployment. The test reads the `vercel.json` patterns with a small copy of Vercel's rules.
- The real supabase-js file and real outside services. Both are replaced by stand-ins.
- Violations in Safari or Firefox during the rerun flows. Those reports are read from Chromium only.

`vercel.json` was checked against Vercel's [configuration page](https://vercel.com/docs/project-configuration/vercel-json) and
[schema](https://openapi.vercel.sh/vercel.json) on 2026-12-23. The docs do not say which rule wins when two set the same header,
so no address here gets the same header twice, and the test checks that.
