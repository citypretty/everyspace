# Phone pass, 390 x 844

Script: `node tests/phone-pass.mjs` (serves the site on 127.0.0.1, refuses every other address). `PHONE_SHOTS=<folder>` sets where the full-page screenshots go. The signed-in Host Console is measured only when `platform/node_modules` exists (local test backend, made-up account).

Measured: sideways scroll, buttons, button-like links and fields under 44 px in height or width, text under 12 px.

## Result

- No view scrolls sideways.
- Our own pieces (booking button and window, demo player, booking/demo.html, manage page): nothing found, so no CSS was changed.
- 43 findings (36 small targets, 7 labels under 12 px), all on the other team's pages. A control seen at two widths counts twice.

## For the other team

| page | problem | size found | fix |
|---|---|---|---|
| home | top links "Estimate" and "Host Console" (`.topnav a`) | 74x32, 103x32 | `min-height: 44px` on phones |
| estimate | "Start over" link (`a.console`) | 81x32 | `min-height: 44px` |
| estimate | address and listing fields (`#address`, `#listing-link`) | 328x43 | `min-height: 44px` |
| estimate | "Find my property", "Skip and enter details myself" (`.btn`) | 145x39, 213x39 | `.btn { min-height: 44px }` |
| host, sign in and create account | "Estimate a property" (`a.btn.sm`) | 147x32 | `.btn.sm { min-height: 44px }` |
| host, signed in, header | "Estimate a property", "Account", "Sign out" (`.btn.sm`) | 134x32, 67x32, 67x32 | same `.btn.sm` rule |
| host, bottom bar | labels Today, Calendar, Listings, Add, Inbox, Money, Manager | 11px text | `font-size: .75rem` |
| host, today | "Sync calendars now", "New request", "Add listing" (`.btn`) | 39 high; small "Add listing" 32 high | `min-height: 44px` on `.btn` and `.btn.sm` |
| host, today | five reservation filters (`button.fchip`) | 40 high | `min-height: 44px` |
| host, calendar and requests | "Go to Listings", "Add a guest message" (`.btn`) | 39 high | `.btn` rule above |
| host, requests | "How this keeps double bookings from happening" (`details.more > summary`) | 358x20 | `min-height: 44px` and vertical padding |
| host, earnings | Earnings, Expenses, Prices switch (`.seg.subnav button`) | 38 high | `min-height: 44px` |
| host, earnings | "Add a payout", "Paste payouts (CSV)" (`.btn`) | 39 high | `.btn` rule above |
| host, manager | permission menus and number fields (`td > select`, `td > input`) | 40 high | `min-height: 44px` |
| host, manager and account | "Turn on", "Save permissions", "Open the Manager" (`.btn.sm`) | 32 high | `.btn.sm` rule above |
| host, account | "Delete my account…" (`.btn.danger`) | 168x39 | `.btn` rule above |

## Not covered

- The estimate results screens (they need the public map services, which the script refuses). Only the first screen of estimate/ was measured.
- The mock screens inside the demo player are a picture of the app, so their drawn buttons are not counted as tap targets. Their text was measured.
- Host Console with data in it (the test account is empty), and pop-up panels there.
- Plain text links inside sentences or lists.
