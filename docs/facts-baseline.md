# Facts baseline: 20 real addresses (measured 2026-12-23)

`node scripts/facts-baseline.mjs` runs the existing lookup (estimate/quick-scan.js) and estimate code on 20 public addresses and prints the tables below. No price logic was changed.

## The result
- **Before: 20 of 20 addresses have a money figure within 5% of another address. 19 of 20 have every figure within 5% of another.** The exception is the one unincorporated house.
- Backyard is **one value ($4,896 a year) at all 18 addresses that show it**, on lots from 4,480 to 22,853 sq ft. Garden plot is one value ($225) at all 18.
- Private room has **3 values across 19 addresses** ($5,026, $7,604, $8,518). They follow the local rules of the place, not the house.
- **Nightly or monthly price, and how often it is rented, are built-in defaults at 20 of 20 addresses.**
- **After adding the pool fact: still 20 of 20 and 19 of 20.** Three houses (the only ones with a recorded pool) gain a pool option, and all three get the same $6,528.

## Why they are the same, in order
1. **The estimate does not read property facts.** `core/revenue.js` says it: "no profile attribute is a revenue input today". Price and volume come from the space type alone (the one exception, garage storage priced by garage area, never applied: no garage is known at any of the 20). New facts alone cannot fix this. The other team's engine has to use them.
2. **No local price or demand figure** (`priceCents`, `unitsPerMonth`: default at 20/20). No free source with clear reuse terms for nightly rates was found. Options: the owner's own number, or a licensed data provider. HUD Fair Market Rents (already in core/data/hud-fmr-la.js) are an area rent benchmark, not a nightly rate.
3. **Size facts we already have and do not use**: living area (20/20), bedrooms (19/20), lot size (18/20; the 2 condos share theirs). These are the cheapest to use.
4. **Garage and parking: known at 0/20.** No free per-property layer found. LA City permit text may mention garages (not tested). Otherwise ask the owner.
5. **Zoning: known at 0/20.** It decides what is allowed more than what it pays. Free: LA City zoning layer, LA County zoning for unincorporated land.
6. **Pool: 0/20 before, 3/20 after** (LA County Assessor use code). Code 0 is not proof of no pool. LA City permits could add more.
7. **ADU: 3/20, all "possible"** (a second record on the county file). LA City building permits have `ADU_CHANGED` and `JUNIOR_ADU` fields.

## Covering the whole country
Everything above that comes from the LA County Assessor or LA City stops at the county or city line. Outside, the code has building outlines (Overture Maps) and tries county parcel services, whose fields and terms differ and are mostly unverified. There is no free national record of bedrooms, bathrooms, pool or garage that we verified. National coverage needs either one adapter and licence check per county (about 3,100 counties), or a paid records provider (the RentCast adapter exists, needs a key, unverified).

## Limits of this measurement
- 20 addresses chosen by use type from the assessor layer, not at random; several are on the same streets (ZIP 91304, Culver City 90230).
- "Within 5%" compares the yearly net of the same option at two addresses.
- Slow services change results. On the first pass, building outlines arrived too late at 2 addresses and their yard options vanished; the tables use the cached answers that did arrive.
- The OpenStreetMap pool and transit service (Overpass) answered 502 or 429 several times, so "pool before = 0" may be a little low.
- A value marked `~` is estimated, `-` is unavailable. No unavailable fact is filled with a default.
- The pool fact lives in core/facts/ only. The estimator page does not use it yet.
- About 225 live requests in total (181 in the run, the rest choosing addresses and probing sources). Answers are cached under .cache/ (not committed).

## Tables
opened 20/20; with at least one money figure 20
BEFORE: 20/20 have a figure within 5% of another address; 19/20 have EVERY figure within 5% of another
AFTER:  20/20; 19/20

| space type | addresses | within 5% of another | different values | after: addresses / within 5% |
|---|---|---|---|---|
| backyard | 18 | 18 | 1 | 18 / 18 |
| garden_plot | 18 | 18 | 1 | 18 / 18 |
| pool | 0 | 0 | 0 | 3 / 3 |
| private_room | 19 | 18 | 3 | 19 / 18 |

| # | type | lot_sqft | building_sqft | year_built | bedrooms | bathrooms | units | buildings | pool | garage_parking | adu | zoning | property_type | driveway_sqft |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | LA small house | 6930 | 612 | 1948 | 1 | 1 | 1 | 2 | - | - | - | - | single_family~ | 184~ |
| 2 | LA big lot | 22853 | 2654 | 1970 | 4 | 2 | 1 | 1 | - | - | - | - | single_family~ | 1360~ |
| 3 | LA house with pool | 9012 | 1639 | 1972 | 3 | 2 | 1 | 1 | yes | - | - | - | single_family~ | 1545~ |
| 4 | LA house, 2 buildings on record | 6871 | 2342 | 1951 | 5 | 4 | 2 | 2 | - | - | yes~ | - | single_family~ | - |
| 5 | LA house, 2 buildings on record | 6534 | 1646 | 1931 | 4 | 3 | 2 | 2 | - | - | yes~ | - | single_family~ | 1093~ |
| 6 | LA duplex | 4480 | 1476 | 1922 | 4 | 2 | 2 | 2 | - | - | yes~ | - | multi_family~ | - |
| 7 | LA apartment building | 12880 | 9212 | - | 20 | 20 | 20 | 1 | - | - | - | - | multi_family~ | - |
| 8 | LA condo | - | 1424 | 1979 | 3 | 3 | - | 12 | - | - | - | - | condo~ | - |
| 9 | LA house | 5077 | 1439 | 1937 | 2 | 2 | 1 | 1 | - | - | - | - | single_family~ | 367~ |
| 10 | Culver house | 5105 | 1486 | 1948 | 3 | 2 | 1 | 2 | - | - | - | - | single_family~ | 763~ |
| 11 | Culver house with pool | 5920 | 1054 | 1948 | 2 | 1 | 1 | 2 | yes | - | - | - | single_family~ | - |
| 12 | Culver duplex | 7437 | 1665 | 1948 | 4 | 2 | 2 | 2 | - | - | - | - | multi_family~ | 556~ |
| 13 | Culver apartment building | 21389 | 33427 | 1968 | 56 | 52 | 25 | 1 | - | - | - | - | multi_family~ | 1401~ |
| 14 | Culver condo | - | 1074 | 1969 | 2 | 2 | - | 5 | - | - | - | - | condo~ | - |
| 15 | Santa Monica house | 4651 | 1040 | 1942 | 2 | 1 | 1 | 2 | - | - | - | - | single_family~ | 381~ |
| 16 | Inglewood house | 6491 | 1307 | 1945 | 2 | 1 | 1 | 2 | - | - | - | - | single_family~ | - |
| 17 | West Hollywood house | 5999 | 1760 | 1931 | - | - | 1 | 2 | - | - | - | - | single_family~ | 1204~ |
| 18 | Beverly Hills house with pool | 7014 | 4176 | 2015 | 5 | 5 | 1 | 2 | yes | - | - | - | single_family~ | - |
| 19 | Unincorporated house | 9284 | 2173 | 2019 | 3 | 3 | 1 | 1 | - | - | - | - | single_family~ | - |
| 20 | LA small house | 7500 | 1346 | 1914 | 2 | 2 | 1 | 1 | - | - | - | - | single_family~ | - |

| fact | known before | known after | unavailable after |
|---|---|---|---|
| lot_sqft | 18 | 18 | 2 |
| building_sqft | 20 | 20 | 0 |
| year_built | 19 | 19 | 1 |
| bedrooms | 19 | 19 | 1 |
| bathrooms | 19 | 19 | 1 |
| units | 18 | 18 | 2 |
| buildings | 20 | 20 | 0 |
| pool | 0 | 3 | 17 |
| garage_parking | 0 | 0 | 20 |
| adu | 3 | 3 | 17 |
| zoning | 0 | 0 | 20 |
| property_type | 20 | 20 | 0 |
| driveway_sqft | 10 | 10 | 10 |

| estimate input | addresses using a default | fixed table | sourced | missing (left out) |
|---|---|---|---|---|
| priceCents | 20 | 0 | 0 | 0 |
| unitsPerMonth | 20 | 0 | 0 | 0 |
| capacityUnitsPerMonth | 0 | 20 | 0 | 0 |
| bookingsPerMonth | 0 | 0 | 0 | 20 |
| platformFeeRate | 0 | 20 | 0 | 18 |
| cleaningCentsPerBooking | 0 | 0 | 0 | 20 |
| utilitiesCentsPerMonth | 0 | 0 | 0 | 20 |
| insuranceCentsPerMonth | 0 | 0 | 0 | 20 |
| taxRate | 0 | 0 | 11 | 19 |
| permitCentsPerYear | 0 | 0 | 11 | 19 |
| upfrontCents | 0 | 0 | 0 | 20 |
| seasonality | 20 | 0 | 0 | 0 |

| # | address | yearly net per option (before) | change with the pool fact |
|---|---|---|---|
| 1 | 8808 CHATLAKE DR, LOS ANGELES, CA 91304 | backyard $4,896, private_room $5,026, garden_plot $225 |  |
| 2 | 8857 MOORCROFT AVE, LOS ANGELES, CA 91304 | backyard $4,896, private_room $5,026, garden_plot $225 |  |
| 3 | 8312 KENTLAND AVE, LOS ANGELES, CA 91304 | backyard $4,896, private_room $5,026, garden_plot $225 | +pool $6,528 (assessor code records a pool) |
| 4 | 15016 KITTRIDGE ST, LOS ANGELES, CA 91405 | backyard $4,896, private_room $5,026, garden_plot $225 |  |
| 5 | 6637 TYRONE AVE, LOS ANGELES, CA 91405 | backyard $4,896, private_room $5,026, garden_plot $225 |  |
| 6 | 2440 EXPOSITION PL, LOS ANGELES, CA 90018 | backyard $4,896, private_room $5,026, garden_plot $225 |  |
| 7 | 4100 ROSEWOOD AVE, LOS ANGELES, CA 90004 | backyard $4,896, private_room $5,026, garden_plot $225 |  |
| 8 | 8227 MASON AVE UNIT C, LOS ANGELES, CA 91306 | private_room $5,026 |  |
| 9 | 1829 S COCHRAN AVE, LOS ANGELES, CA 90019 | backyard $4,896, private_room $5,026, garden_plot $225 |  |
| 10 | 10711 FLAXTON ST, CULVER CITY, CA 90230 | private_room $8,518, backyard $4,896, garden_plot $225 |  |
| 11 | 10781 FLAXTON ST, CULVER CITY, CA 90230 | private_room $8,518, backyard $4,896, garden_plot $225 | +pool $6,528 (assessor code records a pool) |
| 12 | 10788 GALVIN ST, CULVER CITY, CA 90230 | private_room $8,518, backyard $4,896, garden_plot $225 |  |
| 13 | 6175 CANTERBURY DR, CULVER CITY, CA 90230 | private_room $8,518, backyard $4,896, garden_plot $225 |  |
| 14 | 6250 BUCKINGHAM PKWY UNIT 107, CULVER CITY, CA 90230 | private_room $8,518 |  |
| 15 | 3312 MONTANA AVE, SANTA MONICA, CA 90403 | private_room $8,518, backyard $4,896, garden_plot $225 |  |
| 16 | 501 W 64TH PL, INGLEWOOD, CA 90302 | private_room $8,518, backyard $4,896, garden_plot $225 |  |
| 17 | 146 N LA PEER DR, WEST HOLLYWOOD, CA 90048 | backyard $4,896, garden_plot $225 |  |
| 18 | 217 S LINDEN DR, BEVERLY HILLS, CA 90212 | private_room $8,518, backyard $4,896, garden_plot $225 | +pool $6,528 (assessor code records a pool) |
| 19 | 9304 FRANKLIN ST, LOS ANGELES, CA 91311 | private_room $7,604, backyard $4,896, garden_plot $225 |  |
| 20 | 3207 AMETHYST ST, LOS ANGELES, CA 90032 | backyard $4,896, private_room $5,026, garden_plot $225 |  |
