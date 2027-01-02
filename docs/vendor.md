# Vendored files

Other people's code that we serve from our own site instead of from a CDN, so no other server can change what our pages run.

## supabase-js (sign-in and database client)

| | |
|---|---|
| File | `vendor/supabase-js/2.50.0/supabase.min.js` (120,193 bytes, unchanged from the source) |
| Package | `@supabase/supabase-js` 2.50.0 (contains `@supabase/auth-js` 2.70.0) |
| Source | https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.50.0/dist/umd/supabase.min.js |
| Downloaded | 2026-12-23 |
| License | MIT, text in `vendor/supabase-js/2.50.0/LICENSE` |
| sha384 | `sha384-jP+y6mxch/vbLrNpx4basfv6ciZQuHwdRHgZGa6Mhja0Xm4p87ok2OQavTrRIGxH` |
| Used by | `host/index.html`, `host/reset/index.html` |

Why 2.50.0 and not the earlier 2.45.4: 2.41.1 to 2.49.10 carry a low-severity advisory in auth-js (GHSA-8r88-6cj9-9fh5), fixed from 2.50.0.
The edge functions and `platform/` still name 2.45.4; they are separate and were not changed.

There is no fallback to a CDN on purpose. If the file is missing or does not match its hash, the page says part of it could not be downloaded.

### Updating it

1. Put the new version's UMD file and LICENSE in a new `vendor/supabase-js/<version>/` folder. Never edit the file.
2. Get its hash: `openssl dgst -sha384 -binary <file> | openssl base64 -A`
3. Change the address and `integrity` in both pages, and this table.
4. Run `npm test` and `npm run e2e`. `tests/st-fixes.e2e.mjs` signs in with the real file; the other suites use a stand-in for it (`tests/support/browser.mjs`).
