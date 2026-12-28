# Report for the other team (2026-12-28)

Branch to look at: `swarm/es-integration`. It is your main at 447ece7 plus our pieces. Nothing here is on main.

## What is inside
- Host Console fixes and the sign-in library served from our own site (`vendor/supabase-js/`).
- Small demo player on the home page (`tour/`), sample data only.
- "Book a 15-minute call" button and window (`booking/`). The server behind it does not exist yet, so the address in `booking/api.js` is a placeholder.
- "Continue with Google" button, switched off (`GOOGLE_SIGNIN_ENABLED = false`).
- First visit guide in the Host Console (`host/first-visit.js`, `host/first-visit.css`).
- Home page: parts of the lot drawing show a name, a published figure and its source (`home/house-parts.js`). The figures are read from your data files. We changed none of them.
- `vercel.json` with security headers. The content policy is report-only, so it blocks nothing.

## Where we touched your files
- `index.html`, `host/index.html`, `estimate/index.html`: added tags only (mount points, links, scripts). Your lines are kept as you wrote them.
- `tests/home.e2e.mjs`, `tests/host-nav.e2e.mjs`, `tests/support/browser.mjs`: joined with your changes.

## For you, from the phone check at 390 px
No page scrolls sideways. 43 small findings on your pages: buttons under 44 px (`.btn` is 39 high, `.btn.sm` is 32 high, top links 32 high) and 11 px labels in the Host Console bottom bar. Full table: branch `swarm/es-fe5-phone`, file `docs/phone-pass.md`.

## Tests
`npm test`: 1056 pass, 0 fail on this branch. Browser tests: booking, first-visit, home, host-nav, house-parts, lot-map, navigation and tour pass. `csp.e2e.mjs` fails on this branch (report-only policy, cause not yet read).
