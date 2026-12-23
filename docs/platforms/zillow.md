# Zillow (long-term rentals)

Checked 2026-12-23. Official pages only. "search excerpt" means a search tool showed text from that official page but the page itself was not opened: confirm before relying on it.

**Possible for us: partly.** An owner lists by hand. A listing feed is possible only after Zillow approves us; data access is restricted.

## Official API
- Rental listing feed (XML) for property managers and their software, approval required, free, about 4 to 6 weeks of testing ([page](https://www.zillowgroup.com/developers/api/rentals/rentals-feed-integrations/), read 2026-12-23).
- A separate Lead API sends renter inquiries to some management systems ([page](https://www.zillowgroup.com/developers/api/rentals/rentals-feed-integrations/), read 2026-12-23).
- Public Records and Zestimate data APIs are invite or request only (see ../zillow.md; ([page](https://www.zillowgroup.com/developers/api/public-data/public-records-api/), read 2026-11-27, not re-read)).

## Official export (calendar, CSV)
- iCal calendar in or out: not confirmed; nothing found in [Rental Manager](https://www.zillow.com/rental-manager/) search results, 2026-12-23.
- Payment data export: an earlier search excerpt of the [help page](https://help.zillowrentalmanager.com/hc/en-us/articles/360000595727-How-do-I-export-my-payment-data) said it is not supported: not confirmed (page could not be opened on 2026-12-23).
- Free research CSVs of area rents and values, credit required ([page](https://www.zillowgroup.com/developers/api/public-data/real-estate-metrics/), read 2026-11-27, not re-read).

## Partner program
- Submit a request to the Rentals Integrations team and be approved before building ([page](https://www.zillowgroup.com/developers/api/rentals/rentals-feed-integrations/), read 2026-12-23).

## Public data
- Area-level research files only ([page](https://www.zillowgroup.com/developers/api/public-data/real-estate-metrics/), read 2026-11-27, not re-read).

## Limits on robots
- robots.txt says site use is "governed by our Terms of Use" ([page](https://www.zillow.com/robots.txt), read 2026-12-23).
- Terms bar automated queries, including scraping, spiders and bypassing CAPTCHAs ([search excerpt](https://www.zillow.com/corporate/terms-of-use/)): not confirmed (page could not be opened on 2026-12-23). The terms page refused us (403).

## Limits on business use
- Data API: "You may not retain any copies of the Zillow Data." ([page](https://www.zillowgroup.com/developers/terms/), read 2026-12-23)
- No access to the data in bulk for your users ([page](https://www.zillowgroup.com/developers/terms/), read 2026-12-23).
- "not to provide a service for other businesses": Property Details API only, terms section 14 ([page](https://www.zillowgroup.com/developers/terms/), read 2026-12-23).

## Price fields
- Feed carries pricing and availability that we send ([page](https://www.zillowgroup.com/developers/api/rentals/rentals-feed-integrations/), read 2026-12-23).
- Listing is free for the first listing, then $9.99 a week per extra active one ([search excerpt](https://www.zillow.com/rental-manager/)): not confirmed (page could not be opened on 2026-12-23).

## Coverage
- Country coverage: not confirmed ([page](https://www.zillowgroup.com/developers/api/rentals/rentals-feed-integrations/), read 2026-12-23).

## Paid prices or asking prices
- Listings and research rents are asking prices ([search excerpt](https://www.zillow.com/rental-manager/price-my-rental/)): not confirmed (page could not be opened on 2026-12-23). Signed lease prices: not confirmed.
