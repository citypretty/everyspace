# Airbnb

Checked 2026-12-23. Official pages only. "search excerpt" means a search tool showed text from that official page but the page itself was not opened: confirm before relying on it.

**Possible for us: partly.** An owner can share calendars and download their own earnings. Everything else needs Airbnb approval as a software partner, and the API terms restrict products like ours.

## Official API
- Exists for organisations, not individuals. Airbnb chooses the permissions ("scopes") ([page](https://www.airbnb.com/help/article/3418), read 2026-12-23).
- Partners must sign an NDA and the API terms and pass a data security review ([page](https://www.airbnb.com/help/article/3418), read 2026-12-23).
- Hosts connect approved software to their account and can remove its access in Privacy settings ([page](https://airbnb.com/help/article/2348/what-are-the-ways-i-can-sync-listings-through-my-api-connected-software), read 2026-12-23). The Airbnb account connection is the other team's work; we do not design it here.
- Through connected software a host can sync all listing details, or only price and availability ([search excerpt](https://airbnb.com/help/article/2348/what-are-the-ways-i-can-sync-listings-through-my-api-connected-software)): not confirmed (page opened on 2026-12-23 does not say this).
- Bookings read or changed through the API: not confirmed.
- Messages and webhooks (automatic notices) in the API: not confirmed.

## Official export (calendar, CSV)
- Calendar in and out by .ics link. Imported calendars refresh every 3 hours, with a manual refresh ([page](https://www.airbnb.com/help/article/99), read 2026-12-23).
- Earnings CSV: Earnings > Export CSV, with gross earnings, host fee, cleaning fee and taxes withheld ([page](https://www.airbnb.com/help/article/3632), read 2026-12-23).

## Partner program
- "API Programs" and a Preferred Software Partner list exist ([page](https://news.airbnb.com/announcing-our-2025-preferred-software-partners), read 2026-12-23). Whether new applicants are accepted: not confirmed.
- Listings can be created through connected software ([page](https://airbnb.com/help/article/2346/how-do-i-create-listings-through-api-connected-software), read 2026-12-23).

## Public data
- No public data feed for third parties found: not confirmed. Public pages are visible but may not be collected by software (below).

## Limits on robots
- robots.txt: "Disallow: /calendar/" but "Allow: /calendar/ical/" ([page](https://www.airbnb.com/robots.txt), read 2026-12-23). Only the calendar links are open to software.
- Terms: "Do not use bots, crawlers, scrapers, or other automated means" to collect data ([page](https://www.airbnb.com/terms), read 2026-12-23). No automated reading of pages. Page dated 5 February 2026.

## Limits on business use
- API terms bar use "in a product or service that competes with or provides similar features" ([page](https://www.airbnb.com/help/article/3418), read 2026-12-23), unless partner terms say otherwise.
- They also bar analysing pricing data and building databases from API data; data must be deleted within 30 days after ending ([page](https://www.airbnb.com/help/article/3418), read 2026-12-23).
- API terms also bar earning money from the API or its data, unless partner terms say otherwise ([page](https://www.airbnb.com/help/article/3418), read 2026-12-23).
- Site content is licensed for personal, non-commercial use ([page](https://www.airbnb.com/terms), read 2026-12-23).

## Price fields
- In the owner's own CSV: earnings, gross earnings, host fee, cleaning fee, taxes ([page](https://www.airbnb.com/help/article/3632), read 2026-12-23).
- Nightly price through a public source: not confirmed. Calendar links are about blocked dates, not prices ([page](https://www.airbnb.com/help/article/99), read 2026-12-23).

## Coverage
- Country coverage of exports and partner programs: not confirmed.

## Paid prices or asking prices
- The owner's earnings CSV is real money received for their own bookings ([page](https://www.airbnb.com/help/article/3632), read 2026-12-23). Prices shown on listing pages are asking prices, and we may not collect them ([page](https://www.airbnb.com/terms), read 2026-12-23).
