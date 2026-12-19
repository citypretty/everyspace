# Default prices: where each one comes from

Written 2026-12-19. **Every price the estimator starts with is a built-in default assumption, not from local data.** It is not an estimate of the market, and the interface says so ("Default assumption — not from local data") until the owner enters a number of their own. No figure was invented to fill a gap: where the repo has no usable sourced figure, the price stays a default and this page says what source would fix it.

## Where they live
- Prices: `core/data/assumptions.js` `TYPICAL` (lines 29-66), dollars per term, copied from the old demo's table with no citation. `defaultPrice()` (line 84) picks the term for the option's unit (hour, day or night, week, month; yearly infrastructure rents are divided by 12). Label: `DEFAULT_SOURCE` (line 23). Confidence 0.2.
- Bookings per month: `core/data/assumptions.js` `VOLUMES` (from line 129), from the old demo's quiz defaults. Confidence 0.15.
- Used by `core/revenue.js` `defaultInputs()` (price at line 219). A 30+ day stay or a 12-month lease of a living space has **no** default rent: the owner must enter it.
- Listing-site fees (not prices; also unverified): `core/data/platform-fees.js` lines 24-45, `verified: false` except Craigslist and Facebook.
- Taxes, fees and night caps are **not** defaults: they come from verified rules in `core/data/jurisdictions.js`, each with a source and a check date.

## Inventory of default prices (dollars; hour, day or night, week, month, or year for infrastructure)

### Whole home, unit, ADU, room

| option key | `assumptions.js` line | default terms |
|---|---|---|
| `entire_home` | 29 | daily $180, weekly $1100, monthly $3500, lease $3200 |
| `apartment_unit` | 30 | daily $120, monthly $2000, lease $1850 |
| `adu` | 31 | daily $110, weekly $650, monthly $1800, lease $1700 |
| `private_room` | 32 | daily $70, weekly $420, monthly $1100, lease $1000 |

**Sourced figure in the repo:** Inside Airbnb Los Angeles (snapshot 2026-09-14, CC BY 4.0, licence recorded in `docs/comparables.md`): **asking** nightly rates, **entire homes only**. Not used as a default price: an asking rate is not a booked rate, there is no room-only or monthly-rent figure (the build script keeps entire homes only), and whether to use that scraped data for income figures is the owner's open decision. It does feed the "Worth adding" cards.

**What would fix it:** A booked (not asking) nightly and monthly rate for the neighbourhood from a source whose terms allow showing it to owners, or the owner's own booking history. `docs/comparables.md` records that AirDNA, Key Data and standard PriceLabs terms forbid showing their data; Mashvisor and the PriceLabs estimator API are paid and need an owner decision.

### Parking (spot, RV, lot, EV charging, dock)

| option key | `assumptions.js` line | default terms |
|---|---|---|
| `parking_spot` | 40 | hourly $4, daily $15, weekly $70, monthly $130, lease $120 |
| `rv_parking` | 41 | weekly $70, monthly $220, lease $200 |
| `lot_parking` | 57 | hourly $4, daily $15, monthly $90 |
| `ev_charging` | 42 | hourly $5, daily $25, monthly $120 |
| `dock_slip` | 43 | daily $40, weekly $220, monthly $350, lease $320 |

**Sourced figure in the repo:** `core/providers/la-city-parking-lots.js` returns LADOT's HourlyCost and DailyCost for **city-owned lots** (public data; terms recorded in `docs/neighborhood-data.md`). It is not wired to any price, and a municipal lot is not a driveway, so it is not used as a default. No monthly, RV, dock or EV-charging rate is in the repo.

**What would fix it:** A local rate survey for private parking (for example the prices on neighbourhood parking-listing sites, read by the owner), or the owner's own quote.

### Storage (garage, attic, basement, warehouse)

| option key | `assumptions.js` line | default terms |
|---|---|---|
| `garage_storage` | 44 | weekly $25, monthly $90, lease $80 |
| `attic_storage` | 45 | monthly $50, lease $45 |
| `basement_storage` | 46 | weekly $20, monthly $60, lease $55 |
| `warehouse_storage` | 58 | monthly $45, lease $40 |

**Sourced figure in the repo:** None. `docs/neighborhood-data.md` ("Questions With No Official Open Source") records that no official open dataset exists for storage.

**What would fix it:** Monthly per-unit rates of local self-storage, read from public listings by the owner or from a source whose terms allow showing them.

### Hourly or daily spaces (backyard, camp, pool, workspace, film, kitchen, court, meeting room)

| option key | `assumptions.js` line | default terms |
|---|---|---|
| `backyard` | 33 | hourly $30, daily $150 |
| `yard_campsite` | 34 | daily $30, weekly $180 |
| `pool` | 35 | hourly $40 |
| `workspace` | 36 | hourly $15, daily $80, monthly $400 |
| `film_location` | 37 | hourly $150, daily $900 |
| `kitchen` | 38 | hourly $25, daily $150, monthly $900 |
| `sport_court` | 39 | hourly $20 |
| `meeting_room` | 59 | hourly $35, daily $220 |

**Sourced figure in the repo:** None.

**What would fix it:** Published host rates on the sites that list these spaces, under terms that allow showing them, or the owner's own quote. (`docs/local-rules.md` also leaves the legality of pool and backyard rentals open.)

### Land and small leases (garden, beehive, pasture)

| option key | `assumptions.js` line | default terms |
|---|---|---|
| `garden_plot` | 47 | monthly $25, lease $20 |
| `beehive_site` | 48 | monthly $15, lease $12 |
| `pasture` | 49 | monthly $120, lease $100 |

**Sourced figure in the repo:** None.

**What would fix it:** Local lease rates from the owner's own enquiry.

### Infrastructure and commercial leases (solar, battery, charger, telecom, fleet parking, signage, parcel locker)

| option key | `assumptions.js` line | default terms |
|---|---|---|
| `rooftop_solar` | 50 | infrastructure $1000 |
| `battery_site` | 51 | infrastructure $600 |
| `charger_site` | 52 | infrastructure $1500 |
| `telecom_site` | 53 | infrastructure $3500 |
| `fleet_parking` | 54 | monthly $180, lease $160 |
| `signage` | 55 | lease $400, infrastructure $4200 |
| `parcel_locker` | 56 | lease $75, infrastructure $900 |

**Sourced figure in the repo:** None.

**What would fix it:** A written offer from the company that would lease the site.

### Gear (ATV, snowmobile, kayak, boat, jet ski, e-bike, camper)

| option key | `assumptions.js` line | default terms |
|---|---|---|
| `atv` | 60 | hourly $45, daily $225, weekly $1000 |
| `snowmobile` | 61 | hourly $60, daily $275, weekly $1200 |
| `kayak` | 62 | hourly $15, daily $45, weekly $180 |
| `boat` | 63 | hourly $95, daily $450 |
| `jet_ski` | 64 | hourly $85, daily $350 |
| `ebike` | 65 | hourly $12, daily $50, weekly $220 |
| `camper` | 66 | daily $110, weekly $650 |

**Sourced figure in the repo:** None.

**What would fix it:** Published rental rates on the sites that list gear, under terms that allow showing them, or the owner's own price.

## What was searched
The repo's data (`core/data/`, `core/providers/`, recorded fixtures under `core/tests/fixtures/`) and docs (`docs/comparables.md`, `docs/neighborhood-data.md`, `docs/feature-values.md`, `docs/costs.md`). The only sourced price-like data found: (1) Inside Airbnb asking rates for entire homes; (2) LADOT city-owned lot hourly and daily costs. Neither is a price for a parking spot, storage space or room that an owner could rent out, so neither is used as a default.

## What the interface does
- The price and bookings rows of "Assumptions and sources" show the chip **Default assumption** and the source **Default assumption — not from local data** until the owner enters a number (then **You confirmed**).
- The confidence note says "price and bookings are default assumptions, not from local data".
- The Host Console's "How this net is worked out" lists "Default assumptions (not from local data)".
- `core/tests/default-prices.test.mjs` fails if a default price carries any other source label, or if an option with a default price is missing from this page.
